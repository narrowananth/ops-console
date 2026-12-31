import { readdir, readFile, writeFile } from 'node:fs/promises';
import { type AddressInfo, createServer, type Server as TcpServer } from 'node:net';
import path from 'node:path';
import { type Server, WS_PROTOCOL, type WsEvent } from '@ops-console/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ConnectionsModule } from '../src/connections/connections.module';
import { ConnectionsService } from '../src/connections/connections.service';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ServersModule } from '../src/servers/servers.module';
import { type AgentDaemon, api, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeKeychain } from './fakes/keychain';
import { FakeProbe } from './fakes/probe';
import { hasSshd, type Sshd, startSshd } from './fakes/sshd';
import { tempDir } from './helpers';

/** The Servers feature against a real `sshd` and this machine's own `ssh`. */
describe.skipIf(!hasSshd)('Servers over SSH', () => {
  let machine: Sshd;
  const running: AgentDaemon[] = [];
  const listeners: TcpServer[] = [];
  beforeAll(async () => {
    machine = await startSshd();
  });
  afterAll(() => machine.stop());
  afterEach(async () => {
    for (const daemon of running.splice(0)) await daemon.stop();
    for (const listener of listeners.splice(0)) listener.close();
  });

  async function start(options: { dataDir?: string; keychain?: FakeKeychain } = {}) {
    // A space, as the console's data folder on macOS has one.
    const dataDir = options.dataDir ?? (await tempDir('ops console-'));
    const userConfig = path.join(await tempDir(), 'config');
    await writeFile(
      userConfig,
      `Host shop-alias\n  HostName 127.0.0.1\n  Port ${machine.port}\n  User ${machine.user}\n`,
    );
    const tester = new FakeConnectionTester();
    const daemon = await startAgentDaemon({
      ...options,
      dataDir,
      modules: [
        ServersModule.forRoot({ ssh: { userConfig } }),
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
        ConnectionsModule.forRoot({ tester, launchDir: '/opt/ops-console/app/launch' }),
      ],
    });
    running.push(daemon);
    return { daemon, http: api(daemon), tester, keychain: daemon.keychain as FakeKeychain, dataDir };
  }
  type Ctx = Awaited<ReturnType<typeof start>>;

  const shop = () => ({
    name: 'shop',
    address: '127.0.0.1',
    port: machine.port,
    user: machine.user,
    auth: 'key_file',
    key_path: machine.key.path,
  });

  const one = async (ctx: Ctx, id: string): Promise<Server> =>
    (await ctx.http.get('/servers')).body.data.find((server: Server) => server.id === id);

  /** A Server whose fingerprint is trusted. */
  async function trusted(ctx: Ctx, body: object = shop()): Promise<Server> {
    const added = await ctx.http.post('/servers', body);
    expect(added.status).toBe(201);
    const { id, seen_fingerprint } = added.body.data;
    const answer = await ctx.http.post(`/servers/${id}/trust`, { fingerprint: seen_fingerprint });
    expect(answer.status).toBe(200);
    return answer.body.data;
  }

  it('shows the fingerprint first, and signs in once it is trusted', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const added = await ctx.http.post('/servers', shop());
    expect(added.body.data).toMatchObject({
      name: 'shop',
      access: 'write',
      status: 'auth',
      status_detail: 'Trust its fingerprint first',
      fingerprint: null,
      seen_fingerprint: expect.stringMatching(/^SHA256:/),
      overview: null,
    });
    const { id, seen_fingerprint } = added.body.data;
    const early = await ctx.http.post(`/servers/${id}/containers/shop-app/actions`, { action: 'stop' });
    expect(early.body.error).toEqual({
      code: 'host_key_untrusted',
      message: `shop: Trust its fingerprint first: ${seen_fingerprint}`,
    });
    const wrong = await ctx.http.post(`/servers/${id}/trust`, { fingerprint: 'SHA256:other' });
    expect(wrong.status).toBe(409);

    const answer = await ctx.http.post(`/servers/${id}/trust`, { fingerprint: seen_fingerprint });
    expect(answer.body.data).toMatchObject({
      status: 'ok',
      status_detail: null,
      fingerprint: seen_fingerprint,
      seen_fingerprint: null,
    });
    const { overview } = answer.body.data as Server;
    expect(overview?.system).toBeTruthy();
    expect(overview?.cpus).toBeGreaterThan(0);
    expect(overview?.cpu_percent).not.toBeNull();
    expect(overview?.load).toHaveLength(3);
    expect(overview?.memory?.total).toBeGreaterThan(overview?.memory?.used ?? 0);
    expect(overview?.disks.map((disk) => disk.mount)).toContain('/');
    expect(overview?.specification?.kernel).toMatch(/^(Linux|Darwin) /);
    expect(overview?.engine).toBe('docker');
    expect(
      overview?.containers.map(({ name, state, database, memory }) => ({ name, state, database, memory })),
    ).toEqual([
      { name: 'shop-app', state: 'running', database: null, memory: 12.5 * 2 ** 20 },
      { name: 'shop-db', state: 'running', database: 'postgres', memory: 12.5 * 2 ** 20 },
      { name: 'shop-cache', state: 'exited', database: 'redis', memory: null },
    ]);
    const of = (name: string) => (events as WsEvent[]).filter((event) => event.event === name);
    await until(
      () => of('server.checked').length,
      (count) => count >= 2,
      'both checks',
    );
    expect(of('server.checked').map((event) => (event.data as { status: string }).status)).toEqual(['auth', 'ok']);
    close();
  });

  it('takes a pasted key and a locked one, and leaves neither on disk nor in an answer', async () => {
    const ctx = await start();
    const { key_path, ...rest } = shop();
    const pasted = await trusted(ctx, { ...rest, auth: 'key', secret: machine.key.text.trimEnd() });
    expect(pasted).toMatchObject({ status: 'ok', secret_stored: true, passphrase_stored: false });
    expect(ctx.keychain.values.get(`server:${pasted.id}`)).toBe(machine.key.text.trimEnd());
    expect(JSON.stringify(pasted)).not.toContain('PRIVATE KEY');
    expect((await readdir(path.join(ctx.dataDir, 'servers', pasted.id))).sort()).toEqual([
      'config',
      'known_hosts',
      'server.json',
    ]);

    const { passphrase } = machine.lockedKey;
    const locked = { ...shop(), name: 'locked', key_path: machine.lockedKey.path };
    expect(await trusted(ctx, { ...locked, passphrase })).toMatchObject({ status: 'ok', passphrase_stored: true });
    const wrong = await trusted(ctx, { ...locked, name: 'wrong', passphrase: 'not it' });
    expect(wrong).toMatchObject({ status: 'auth' });
    expect(wrong.status_detail).toMatch(/refused the sign-in|private key cannot be used/);
  });

  it('reaches a Host of the SSH config, with its port and user', async () => {
    const ctx = await start();
    const server = await trusted(ctx, {
      name: 'alias',
      address: 'shop-alias',
      auth: 'key_file',
      key_path: machine.key.path,
    });
    expect(server).toMatchObject({ status: 'ok', port: null, user: null });
  });

  it('refuses a changed fingerprint until the new one is trusted', async () => {
    const ctx = await start();
    const server = await trusted(ctx);
    await machine.stop();
    machine.newHostKey();
    await machine.start();
    // The signed-in connection may outlive the listener; a new address of the same Server signs in again.
    await ctx.http.patch(`/servers/${server.id}`, { key_path: machine.lockedKey.path });
    const changed = (await ctx.http.patch(`/servers/${server.id}`, { key_path: machine.key.path })).body.data as Server;
    expect(changed).toMatchObject({ status: 'auth', fingerprint: server.fingerprint });
    expect(changed.seen_fingerprint).toMatch(/^SHA256:/);
    expect(changed.seen_fingerprint).not.toBe(server.fingerprint);
    expect(changed.status_detail).toContain(
      `You trusted ${server.fingerprint}, and it shows ${changed.seen_fingerprint}.`,
    );
    const refused = await ctx.http.post(`/servers/${server.id}/terminals`, { kind: 'shell' });
    expect(refused.body.error.code).toBe('host_key_changed');

    const again = await ctx.http.post(`/servers/${server.id}/trust`, { fingerprint: changed.seen_fingerprint });
    expect(again.body.data).toMatchObject({
      status: 'ok',
      fingerprint: changed.seen_fingerprint,
      seen_fingerprint: null,
    });
  });

  it('starts, stops and restarts a container, and says what the engine refused', async () => {
    const ctx = await start();
    const { id } = await trusted(ctx);
    const act = (name: string, action: string) =>
      ctx.http.post(`/servers/${id}/containers/${name}/actions`, { action });
    const stateOf = (server: Server) => server.overview?.containers.find((one) => one.name === 'shop-app')?.state;
    expect(stateOf((await act('shop-app', 'stop')).body.data)).toBe('exited');
    expect(stateOf((await act('shop-app', 'start')).body.data)).toBe('running');
    expect((await act('shop-app', 'restart')).status).toBe(200);
    expect(await machine.calls()).toEqual(
      expect.arrayContaining(['stop shop-app', 'start shop-app', 'restart shop-app']),
    );
    const before = (await machine.calls()).length;
    for (const name of ['gone', encodeURIComponent('$(touch x)')]) {
      const missing = await act(name, 'stop');
      expect(missing.status).toBe(404);
      expect(missing.body.error.message).toBe(`shop has no container ${decodeURIComponent(name)}`);
    }
    // Only the plain name reached the machine.
    expect((await machine.calls()).slice(before)).toEqual(['stop gone']);
  });

  it('keeps the last overview of a Server that went away, until it answers again', async () => {
    const ctx = await start();
    const server = await trusted(ctx);
    await ctx.http.patch(`/servers/${server.id}`, { access: 'read' });
    await machine.stop();
    // Signs in again: the shared connection would outlive the listener.
    const gone = (await ctx.http.patch(`/servers/${server.id}`, { passphrase: 'x' })).body.data as Server;
    await machine.start();
    expect(gone).toMatchObject({
      status: 'fail',
      access: 'read',
      status_detail: expect.stringMatching(/nothing accepts SSH on this port.*Tried 3 times\.$/),
    });
    expect(gone.overview).toEqual(server.overview);

    await ctx.http.patch(`/servers/${server.id}`, { auth: 'key_file', key_path: machine.key.path });
    expect((await ctx.http.post(`/servers/${server.id}/checks`)).body.data.status).toBe('ok');
  });

  /** A database on the machine: answers `hello` with its name. */
  async function database(): Promise<number> {
    const listener = createServer((socket) => socket.on('data', (data) => socket.end(`db got ${data}`)));
    listeners.push(listener);
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    return (listener.address() as AddressInfo).port;
  }

  const ask = async (port: number): Promise<string> => {
    const { connect } = await import('node:net');
    return new Promise((resolve, reject) => {
      let text = '';
      const socket = connect(port, '127.0.0.1', () => socket.write('hello'));
      socket.on('data', (data) => {
        text += data;
      });
      socket.once('close', () => resolve(text));
      socket.once('error', reject);
    });
  };

  it('connects a database in a container with the sign-in the container has', async () => {
    const ctx = await start();
    const { id } = await trusted(ctx);
    const port = await database();
    await writeFile(
      path.join(machine.docker, 'network'),
      JSON.stringify({ Ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: String(port) }] }, Networks: {} }),
    );
    await writeFile(
      path.join(machine.docker, 'config'),
      JSON.stringify({ Env: ['POSTGRES_USER=shop', 'POSTGRES_PASSWORD=container-secret', 'POSTGRES_DB=orders'] }),
    );
    const listed = await ctx.http.get(`/servers/${id}/databases`);
    expect(listed.body.data[0]).toEqual({
      container: 'shop-db',
      type: 'postgres',
      image: 'postgres:16',
      running: true,
      port: 5432,
      user: 'shop',
      database: 'orders',
      password_found: true,
      connection: null,
    });
    expect(JSON.stringify(listed.body)).not.toContain('container-secret');

    const made = await ctx.http.post(`/servers/${id}/connections`, {
      type: 'postgres',
      name: 'pg-shop',
      container: 'shop-db',
    });
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({
      name: 'pg-shop',
      server_id: id,
      container: 'shop-db',
      access: 'read',
      secret_stored: true,
      config: { host: '127.0.0.1', port: 5432, user: 'shop', database: 'orders' },
    });
    await ctx.daemon.app.get(ConnectionsService).settled();
    expect(ctx.keychain.values.get(`connection:${made.body.data.id}`)).toBe('container-secret');

    // The check goes through a door that reaches the container's published port, and closes with it.
    const launch = ctx.tester.runs[0]?.launch;
    expect(JSON.stringify(launch?.env)).toContain('{{door_port}}');
    const door = await launch?.door?.();
    expect(await ask(door?.port ?? 0)).toBe('db got hello');
    expect(door?.problem()).toBeNull();
    await door?.close();
    await expect(ask(door?.port ?? 0)).rejects.toThrow('ECONNREFUSED');

    expect((await ctx.http.get(`/servers/${id}/databases`)).body.data[0].connection).toBe('pg-shop');
    const kept = await ctx.http.delete(`/servers/${id}`);
    expect(kept.status).toBe(409);
    expect(kept.body.error).toEqual({
      code: 'server_in_use',
      message: 'shop was not deleted: the Connections pg-shop go through it. Delete them first.',
    });
  });

  it('leaves out a container that was removed since the last check', async () => {
    const ctx = await start();
    const { id } = await trusted(ctx);
    await writeFile(path.join(machine.docker, 'config'), '{}');
    const containers = path.join(machine.docker, 'containers');
    const before = await readFile(containers, 'utf8');
    await writeFile(containers, before.replace(/^shop-db .*\n/m, ''));
    const listed = await ctx.http.get(`/servers/${id}/databases`);
    await writeFile(containers, before);
    expect(listed.body.data.map((one: { container: string }) => one.container)).toEqual(['shop-cache']);
  });

  it('says why a door reached no database', async () => {
    const ctx = await start();
    const { id } = await trusted(ctx);
    const body = { type: 'postgres', name: 'pg-shop', secret: 'pw', config: { port: 1, user: 'a', database: 'b' } };
    await ctx.http.post(`/servers/${id}/connections`, body);
    const door = await ctx.tester.runs[0]?.launch.door?.();
    expect(await ask(door?.port ?? 0)).toBe('');
    expect(door?.problem()).toBe('Nothing answers at 127.0.0.1:1 on the Server.');
    await door?.close();

    await writeFile(path.join(machine.docker, 'network'), '{}');
    await writeFile(path.join(machine.docker, 'config'), '{}');
    const cache = await ctx.http.post(`/servers/${id}/connections`, {
      type: 'redis',
      name: 'cache',
      container: 'shop-cache',
    });
    expect(cache.body).toMatchObject({ data: { container: 'shop-cache' } });
    await expect(ctx.tester.runs.find((run) => run.type === 'redis')?.launch.door?.()).rejects.toThrow(
      'The container shop-cache is not running.',
    );
  });

  it('opens a shell that another viewer picks up, and follows a log until nobody reads it', async () => {
    const ctx = await start();
    const { id } = await trusted(ctx);
    const view = async (terminal: string) => {
      const socket = new WebSocket(`${ctx.daemon.url.replace('http', 'ws')}/server-terminals/${terminal}`, [
        WS_PROTOCOL,
        ctx.daemon.token,
      ]);
      ctx.daemon.sockets.add(socket);
      let text = '';
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === 'output') text += message.data;
      });
      await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      return {
        socket,
        shows: (what: string) =>
          until(
            () => text,
            (seen) => seen.includes(what),
            what,
          ),
      };
    };
    const terminals = async () => (await ctx.http.get(`/servers/${id}/terminals`)).body.data;

    const shell = (await ctx.http.post(`/servers/${id}/terminals`, { kind: 'shell' })).body.data;
    const first = await view(shell.id);
    first.socket.send(JSON.stringify({ type: 'input', data: 'echo "sum $((40 + 2))"\r' }));
    await first.shows('sum 42');
    first.socket.close();
    const second = await view(shell.id);
    await second.shows('sum 42');
    expect(await terminals()).toHaveLength(1);
    expect((await ctx.http.delete(`/server-terminals/${shell.id}`)).status).toBe(204);
    expect(await terminals()).toEqual([]);

    const logs = (
      await ctx.http.post(`/servers/${id}/terminals`, {
        kind: 'logs',
        target: { kind: 'container', name: 'shop-app' },
      })
    ).body.data;
    const reader = await view(logs.id);
    await reader.shows('ready on 8080');
    reader.socket.close();
    await until(terminals, (all) => all.length === 0, 'the log to end');
  });

  it('comes back after a restart, and deletes everything it kept of a Server', async () => {
    const ctx = await start();
    const { key_path, ...rest } = shop();
    const { id } = await trusted(ctx, { ...rest, auth: 'key', secret: machine.key.text });
    await ctx.daemon.stop();
    running.length = 0;
    const next = await start({ dataDir: ctx.dataDir, keychain: ctx.keychain });
    expect((await next.http.post(`/servers/${id}/checks`)).body.data).toMatchObject({
      status: 'ok',
      secret_stored: true,
    });
    expect((await next.http.delete(`/servers/${id}`)).status).toBe(204);
    expect(await one(next, id)).toBeUndefined();
    expect([...next.keychain.values.keys()].filter((key) => key.startsWith('server'))).toEqual([]);
    expect(await readdir(path.join(ctx.dataDir, 'servers'))).toEqual(['askpass']);
    expect(await readFile(path.join(ctx.dataDir, 'servers', 'askpass'), 'utf8')).not.toContain('PRIVATE');
  });
});
