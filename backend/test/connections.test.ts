import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessLevel, FirebaseService, HealthStatus, type WsEvent } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionsModule } from '../src/connections/connections.module';
import { ConnectionsService } from '../src/connections/connections.service';
import { launchFor } from '../src/connections/launch';
import type { Keychain } from '../src/keychain/keychain';
import { splitCommand } from '../src/mcp/command-line';
import { materialize, runMcpExec } from '../src/mcp/launcher';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { McpServersService } from '../src/mcp/mcp-servers.service';
import { NpmPackages } from '../src/mcp/npm-packages';
import { onDemandPlaces } from '../src/mcp/on-demand';
import { ResolvingKeychain, resolvingKeychain, SecretResolver } from '../src/secrets/secret-references';
import { type AgentDaemon, api, listen, signIn, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeKeychain } from './fakes/keychain';
import { fakeNpm } from './fakes/npm';
import { FakeProbe } from './fakes/probe';
import { fakeProgram, tempDir } from './helpers';

const LAUNCHER = '/opt/ops-console/bin/ops-console';
const LAUNCH_DIR = path.resolve(import.meta.dirname, '../launch');
const READ_ONLY_PG = path.join(LAUNCH_DIR, 'dbhub-readonly.toml');
const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

type Ctx = {
  daemon: AgentDaemon;
  tester: FakeConnectionTester;
  probe: FakeProbe;
  keychain: FakeKeychain;
  dirs: string[];
};
type Row = Record<string, unknown> & { id: string; name: string; status: string };

async function start(options: { dataDir?: string; keychain?: Keychain; op?: string } = {}): Promise<Ctx> {
  const tester = new FakeConnectionTester();
  const probe = new FakeProbe();
  const daemon = await startAgentDaemon({
    ...options,
    modules: [
      McpServersModule.forRoot({ probe, launcher: LAUNCHER }),
      ConnectionsModule.forRoot({ tester, launchDir: LAUNCH_DIR }),
    ],
  });
  running.push(daemon);
  const added = await api(daemon).post('/agent-accounts');
  const second = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(second, 'second@example.com', 'pro');
  await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  return { daemon, tester, probe, keychain: daemon.keychain as FakeKeychain, dirs: [daemon.home, second] };
}

const PG = {
  name: 'pg-orders',
  type: 'postgres',
  config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
  secret: 'hunter2-secret',
};

async function registered(configDir: string): Promise<Record<string, { command?: string; args?: string[] }>> {
  try {
    return JSON.parse(await readFile(path.join(configDir, '.claude.json'), 'utf8')).mcpServers ?? {};
  } catch {
    return {};
  }
}

/** Claude Code registrations run after the response; this waits for them. */
const settled = (ctx: Ctx) => ctx.daemon.app.get(ConnectionsService).settled();
const list = async (ctx: Ctx): Promise<Row[]> => (await api(ctx.daemon).get('/connections')).body.data;
const checks = (events: WsEvent[]) =>
  events.flatMap((event) =>
    event.event === 'connection.checked' && event.data.target === 'connection' ? [event.data] : [],
  );

describe('creating', () => {
  it('stores the fields, keeps the secret in the Keychain and registers a read-only server in every account', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const created = await api(ctx.daemon).post('/connections', PG);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: 'pg-orders',
      access: 'read',
      secret_stored: true,
      config: { host: 'db.example.com', port: 5432 },
    });
    await settled(ctx);
    for (const dir of ctx.dirs) {
      expect((await registered(dir))['pg-orders']).toMatchObject({
        command: LAUNCHER,
        args: [
          'mcp-exec',
          'pg-orders',
          '--',
          'npx',
          '-y',
          '@bytebase/dbhub@latest',
          '--transport',
          'stdio',
          '--config',
          READ_ONLY_PG,
        ],
      });
    }
    expect(ctx.keychain.values.get(`connection:${created.body.data.id}`)).toBe('hunter2-secret');
    expect(JSON.parse(ctx.keychain.values.get('mcp:pg-orders') ?? '{}').DSN).toContain('hunter2-secret');
    await until(
      () => checks(events),
      (found) => found.length > 0,
      'the first check',
    );
    close();
    expect(checks(events)[0]).toMatchObject({ id: created.body.data.id, status: 'ok' });
  });

  it('answers before Claude Code registers the server, and shows a failed registration on the Connection', async () => {
    const ctx = await start();
    await writeFile(path.join(ctx.dirs[0] ?? '', 'mcp-fail-add'), '');
    const created = await api(ctx.daemon).post('/connections', PG);
    expect(created.status).toBe(201);
    await settled(ctx);
    expect((await list(ctx))[0]).toMatchObject({ status: 'fail' });
    expect((await list(ctx))[0]?.status_detail).toContain('not added to Claude Code');
    for (const dir of ctx.dirs) expect((await registered(dir))['pg-orders']).toBeUndefined();
  });

  it('refuses a name a Connection or an MCP Server already uses', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/mcp-servers', {
      name: 'taken',
      transport: 'stdio',
      target: 'node a.js',
      scope: 'user',
    });
    const clash = await api(ctx.daemon).post('/connections', { ...PG, name: 'taken' });
    expect(clash.body.error.code).toBe('duplicate');
    await api(ctx.daemon).post('/connections', PG);
    expect((await api(ctx.daemon).post('/connections', PG)).body.error.code).toBe('duplicate');
  });

  it('validates the config per type, naming the fields', async () => {
    const ctx = await start();
    const bad = await api(ctx.daemon).post('/connections', { ...PG, config: { host: 'db.example.com', port: 'x' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toContain('port');
    expect(bad.body.error.message).toContain('database');
    expect((await api(ctx.daemon).post('/connections', { ...PG, secret: undefined })).status).toBe(400);
  });
});

describe('Access Level', () => {
  it('keeps the read-only config one argument when the app folder has a space, as ~/Library/Application Support does', () => {
    const launchDir = '/Users/operator/Library/Application Support/ops-console/app/launch';
    const launch = launchFor({
      type: 'postgres',
      config: { host: 'db.example.com', port: 5432, user: 'reader', database: 'orders' },
      secret: 'pw',
      access: AccessLevel.Read,
      launchDir,
    });
    expect(splitCommand(launch?.target ?? '').slice(-2)).toEqual([
      '--config',
      path.join(launchDir, 'dbhub-readonly.toml'),
    ]);
  });

  it('ships a Postgres config that reads the DSN from the env and makes every tool read-only', async () => {
    const toml = await readFile(READ_ONLY_PG, 'utf8');
    expect(toml).toContain(`dsn = "\${DSN}"`);
    const tools = toml.split('[[tools]]').slice(1);
    expect(tools.map((tool) => /name = "(\w+)"/.exec(tool)?.[1])).toEqual(['execute_sql', 'search_objects']);
    expect(tools[0]).toContain('readonly = true');
  });

  it('registers write without the read-only config and none not at all, and changing it registers again', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', { ...PG, access: 'write' });
    await settled(ctx);
    expect((await registered(ctx.dirs[0] ?? ''))['pg-orders']?.args).not.toContain(READ_ONLY_PG);

    await api(ctx.daemon).patch(`/connections/${body.data.id}`, { access: 'read' });
    await settled(ctx);
    for (const dir of ctx.dirs) expect((await registered(dir))['pg-orders']?.args).toContain(READ_ONLY_PG);

    await api(ctx.daemon).patch(`/connections/${body.data.id}`, { access: 'none' });
    await settled(ctx);
    for (const dir of ctx.dirs) expect((await registered(dir))['pg-orders']).toBeUndefined();
    expect((await list(ctx))[0]).toMatchObject({ access: 'none' });
  });

  it('takes read and write on any Connection, and drops an env sent with it', async () => {
    const ctx = await start();
    const write = await api(ctx.daemon).post('/connections', { ...PG, access: 'write' });
    expect(write.status).toBe(201);
    expect(write.body.data).toMatchObject({ access: 'write' });
    expect(write.body.data).not.toHaveProperty('env');
    expect(write.body.data).not.toHaveProperty('is_prod');
    const patched = await api(ctx.daemon).patch(`/connections/${write.body.data.id}`, { env: 'dev', access: 'read' });
    expect(patched.body.data).toMatchObject({ access: 'read' });
    expect(patched.body.data).not.toHaveProperty('env');
  });

  it('turns write on for ClickHouse through its env and keeps read the default', async () => {
    const ctx = await start();
    const config = { host: 'ch.example.com', http_port: 8123, database: 'default', user: 'default' };
    const created = await api(ctx.daemon).post('/connections', { name: 'ch', type: 'clickhouse', config });
    expect(created.body.data.access).toBe('read');
    await settled(ctx);
    expect(JSON.parse(ctx.keychain.values.get('mcp:ch') ?? '{}').CLICKHOUSE_ALLOW_WRITE_ACCESS).toBe('false');
    await api(ctx.daemon).patch(`/connections/${created.body.data.id}`, { access: 'write' });
    await settled(ctx);
    expect(JSON.parse(ctx.keychain.values.get('mcp:ch') ?? '{}').CLICKHOUSE_ALLOW_WRITE_ACCESS).toBe('true');
  });

  it('refuses read where the type has no read-only server, and any server where none is picked', async () => {
    const ctx = await start();
    const redis = { host: 'redis.example.com', port: 6379, db_index: 0 };
    const refused = await api(ctx.daemon).post('/connections', {
      name: 'r',
      type: 'redis',
      config: redis,
      access: 'read',
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain('redis-mcp-server has no read-only mode');
    const prod = await api(ctx.daemon).post('/connections', { name: 'r', type: 'redis', config: redis });
    expect(prod.body.data.access).toBe('none');
    const presto = { host: 'presto.example.com', port: 8080, user: 'analyst' };
    const prestoWrite = await api(ctx.daemon).post('/connections', {
      name: 'p',
      type: 'presto',
      config: presto,
      access: 'write',
    });
    expect(prestoWrite.status).toBe(400);
    expect(prestoWrite.body.error.message).toContain('No published MCP Server speaks Presto');
    expect(
      (
        await api(ctx.daemon).post('/connections', {
          name: 'p',
          type: 'presto',
          config: presto,
          access: 'none',
        })
      ).status,
    ).toBe(201);
    for (const [type, reason] of [
      ['starrocks', 'mcp-server-starrocks has no read-only mode'],
      ['databend', "mcp-databend's safe mode still lets the agent create"],
    ]) {
      const config = { host: 'olap.example.com', port: 9030, database: 'default', user: 'root' };
      const read = await api(ctx.daemon).post('/connections', { name: type, type, config, access: 'read' });
      expect(read.status, type).toBe(400);
      expect(read.body.error.message, type).toContain(reason);
      const saved = await api(ctx.daemon).post('/connections', { name: type, type, config });
      expect(saved.body.data.access, type).toBe('none');
    }
  });

  it('saves a SQLite file with no secret, read-only by default', async () => {
    const ctx = await start();
    const created = await api(ctx.daemon).post('/connections', {
      name: 'app-db',
      type: 'sqlite',
      config: { path: '/Users/me/app.db' },
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ access: 'read', secret_stored: false });
    await settled(ctx);
    expect(JSON.parse(ctx.keychain.values.get('mcp:app-db') ?? '{}')).toEqual({ DSN: 'sqlite:///Users/me/app.db' });
    const relative = await api(ctx.daemon).post('/connections', {
      name: 'rel',
      type: 'sqlite',
      config: { path: 'app.db' },
    });
    expect(relative.status).toBe(400);
  });
});

describe('Firebase test read', () => {
  const launch = (services: FirebaseService[]) =>
    launchFor({
      type: 'firebase',
      config: { project_id: 'shop-123', services },
      secret: JSON.stringify({ type: 'service_account', project_id: 'shop-123' }),
      access: AccessLevel.Read,
      launchDir: LAUNCH_DIR,
    });

  it('reads the product the Connection names, so a key with product roles only still passes, and falls back to the project lookup', () => {
    expect(launch([FirebaseService.RealtimeDatabase, FirebaseService.Firestore])?.ping).toEqual({
      tool: 'realtimedatabase_get_data',
      args: {
        path: '/ops-console-ping',
        databaseUrl: 'https://shop-123-default-rtdb.us-central1.firebasedatabase.app',
      },
    });
    expect(launch([FirebaseService.Firestore])?.ping).toEqual({
      tool: 'firestore_list_collections',
      args: { parent: 'projects/shop-123/databases/(default)/documents' },
    });
    expect(launch([FirebaseService.Auth])?.ping).toBeUndefined();
  });

  it('reads the Realtime Database address the Connection names, not the project default', () => {
    const named = launchFor({
      type: 'firebase',
      config: {
        project_id: 'shop-123',
        services: [FirebaseService.RealtimeDatabase],
        database_url: 'https://shop-test-db.firebaseio.com',
      },
      secret: JSON.stringify({ type: 'service_account', project_id: 'shop-123' }),
      access: AccessLevel.Read,
      launchDir: LAUNCH_DIR,
    });
    expect(named?.ping?.args.databaseUrl).toBe('https://shop-test-db.firebaseio.com');
  });
});

describe('Firebase', () => {
  // A made-up key: the fields Firebase reads, no real private key.
  const key = (project: string) =>
    JSON.stringify({
      type: 'service_account',
      project_id: project,
      client_email: `reader@${project}.iam.gserviceaccount.example.com`,
      private_key: '-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----\n',
    });
  const FIREBASE = {
    name: 'shop-firebase',
    type: 'firebase',
    config: { project_id: 'shop-123', services: ['realtime-database', 'Firestore'] },
  };

  it('runs firebase mcp with only the read tools, the key and project as files, and the key taken as base64', async () => {
    const ctx = await start();
    const created = await api(ctx.daemon).post('/connections', {
      ...FIREBASE,
      secret: Buffer.from(key('shop-123')).toString('base64'),
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      access: 'read',
      config: { project_id: 'shop-123', services: ['realtime_database', 'firestore'] },
    });
    await settled(ctx);
    const args = (await registered(ctx.dirs[0] ?? ''))['shop-firebase']?.args as string[];
    expect(args.slice(3)).toEqual([
      'npx',
      '-y',
      'firebase-tools@latest',
      'mcp',
      '--dir',
      '{{files}}',
      '--tools',
      expect.stringContaining('realtimedatabase_get_data'),
    ]);
    const tools = (args.at(-1) ?? '').split(',');
    expect(tools).toContain('firestore_query_collection');
    expect(
      tools.filter((tool) =>
        /set_data|add_document|update_document|delete|create|deploy|update_environment/.test(tool),
      ),
    ).toEqual([]);
    const env = JSON.parse(ctx.keychain.values.get('mcp:shop-firebase') ?? '{}');
    expect(env).toEqual({
      '@file:key.json': key('shop-123'),
      '@file:.firebaserc': JSON.stringify({ projects: { default: 'shop-123' } }),
      GOOGLE_APPLICATION_CREDENTIALS: '{{files}}/key.json',
    });
  });

  it('refuses a secret that is no key, a key for another project and a product it does not know, and takes write on PROD', async () => {
    const ctx = await start();
    const post = (body: Record<string, unknown>) => api(ctx.daemon).post('/connections', { ...FIREBASE, ...body });
    expect((await post({ secret: 'hunter2' })).body.error.message).toContain('a Firebase service-account key');
    expect((await post({ secret: key('other-9') })).body.error.message).toContain(
      'the key is for project other-9, not shop-123',
    );
    expect(
      (await post({ secret: key('shop-123'), config: { project_id: 'shop-123', services: ['hosting'] } })).status,
    ).toBe(400);
    expect((await post({ secret: key('shop-123'), access: 'write' })).body.data).toMatchObject({
      access: 'write',
    });
    const dev = await post({ name: 'shop-dev', secret: key('shop-123'), access: 'write' });
    expect(dev.status).toBe(201);
    await settled(ctx);
    const args = (await registered(ctx.dirs[0] ?? ''))['shop-dev']?.args as string[];
    expect(args.slice(-2)).toEqual(['--only', 'core,database,firestore']);
  });
});

describe('testing and checking', () => {
  it('tests an unsaved Connection with the secret in memory and stores nothing', async () => {
    const ctx = await start();
    const result = await api(ctx.daemon).post('/connections/tests', {
      type: PG.type,
      config: PG.config,
      secret: PG.secret,
    });
    expect(result.body.data).toEqual({ status: 'ok', latency_ms: 12, detail: null });
    expect(ctx.tester.runs[0]?.launch.env.DSN).toContain('hunter2-secret');
    expect(await list(ctx)).toEqual([]);
    expect([...ctx.keychain.values.keys()]).toEqual([]);
  });

  it('says the saved password is missing, and does not start the server, when the Keychain no longer holds it', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    await until(
      () => list(ctx),
      (rows) => rows[0]?.status === 'ok',
      'the first check',
    );
    await ctx.keychain.delete(`connection:${body.data.id}`);
    const started = ctx.tester.runs.length;
    const checked = await api(ctx.daemon).post(`/connections/${body.data.id}/checks`);
    expect(checked.body.data).toMatchObject({ status: 'auth', latency_ms: null });
    expect(checked.body.data.status_detail).toContain('missing from the Keychain');
    expect(ctx.tester.runs.length).toBe(started);
  });

  it('records a check with the stored secret, and a server that does not answer reads fail', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    await until(
      () => list(ctx),
      (rows) => rows[0]?.status === 'ok',
      'the first check',
    );
    ctx.tester.next = { status: 'fail' as never, latency_ms: null, detail: 'connect ETIMEDOUT' };
    const { events, close } = await listen(ctx.daemon);
    const checked = await api(ctx.daemon).post(`/connections/${body.data.id}/checks`);
    expect(checked.body.data).toMatchObject({ status: 'fail', status_detail: 'connect ETIMEDOUT', latency_ms: null });
    // The kept server holds the connection that broke: the check starts a new one.
    expect(ctx.tester.forgotten).toEqual([body.data.id]);
    await until(
      () => checks(events),
      (found) => found.length > 0,
      'the event',
    );
    close();
    expect(ctx.tester.runs.at(-1)?.launch.env.DSN).toContain('hunter2-secret');
    expect((await list(ctx))[0]).toMatchObject({ status: 'fail', status_detail: 'connect ETIMEDOUT' });
  });
});

describe('editing and deleting', () => {
  it('keeps blank fields, replaces the secret and registers the server again', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    const edited = await api(ctx.daemon).patch(`/connections/${body.data.id}`, {
      config: { host: 'db2.example.com', database: '' },
      secret: 'new-secret-value',
    });
    expect(edited.body.data.config).toMatchObject({ host: 'db2.example.com', database: 'orders', user: 'reader' });
    expect(ctx.keychain.values.get(`connection:${body.data.id}`)).toBe('new-secret-value');
    await settled(ctx);
    const env = JSON.parse(ctx.keychain.values.get('mcp:pg-orders') ?? '{}');
    expect(env.DSN).toContain('db2.example.com');
    expect(env.DSN).toContain('new-secret-value');
    // The kept server was started with the old launch; it is stopped.
    expect(ctx.tester.forgotten).toEqual([body.data.id]);
  });

  it('with a check, stores an edit only when the database answers, and a null field is forgotten', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', { ...PG, config: { ...PG.config, tls: 'require' } });
    const edit = { config: { host: 'db2.example.com', tls: null }, secret: 'new-secret-value', check: true };
    await settled(ctx);
    ctx.tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'password authentication failed' };
    const refused = await api(ctx.daemon).patch(`/connections/${body.data.id}`, edit);
    expect(refused.status).toBe(502);
    expect(refused.body.error.message).toBe('the check failed: password authentication failed');
    expect((await list(ctx))[0]).toMatchObject({ config: { host: 'db.example.com', tls: 'require' } });
    expect(ctx.keychain.values.get(`connection:${body.data.id}`)).toBe(PG.secret);

    ctx.tester.next = { status: HealthStatus.Ok, latency_ms: 4, detail: null };
    const edited = await api(ctx.daemon).patch(`/connections/${body.data.id}`, edit);
    expect(edited.body.data.config).toEqual({ ...PG.config, host: 'db2.example.com' });
    expect(ctx.keychain.values.get(`connection:${body.data.id}`)).toBe('new-secret-value');
  });

  it('removes the server from every account, the Keychain entries and the row', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    expect((await api(ctx.daemon).delete(`/connections/${body.data.id}`)).status).toBe(204);
    expect(await list(ctx)).toEqual([]);
    await settled(ctx);
    for (const dir of ctx.dirs) expect((await registered(dir))['pg-orders']).toBeUndefined();
    expect([...ctx.keychain.values.keys()]).toEqual([]);
    expect(ctx.tester.forgotten).toEqual([body.data.id]);
  });

  it('answers a removal that fails in one account with an error, keeps the Connection and deletes it the second time', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    await settled(ctx);
    const refusal = path.join(ctx.dirs[1] ?? '', 'mcp-fail-remove');
    await writeFile(refusal, '');

    const failed = await api(ctx.daemon).delete(`/connections/${body.data.id}`);
    expect(failed.status).toBe(502);
    expect(failed.body.error).toMatchObject({ code: 'upstream_failed' });
    expect(failed.body.error.message).toContain('pg-orders was not deleted');
    expect((await list(ctx)).map((row) => row.id)).toEqual([body.data.id]);
    // The account that kept the server has no password to start it with.
    expect((await registered(ctx.dirs[1] ?? ''))['pg-orders']).toBeDefined();
    expect(ctx.keychain.values.has('mcp:pg-orders')).toBe(false);
    expect(ctx.daemon.app.get(ConnectionsService).busy()).toBe(false);

    await rm(refusal);
    expect((await api(ctx.daemon).delete(`/connections/${body.data.id}`)).status).toBe(204);
    expect(await list(ctx)).toEqual([]);
    for (const dir of ctx.dirs) expect((await registered(dir))['pg-orders']).toBeUndefined();
    expect([...ctx.keychain.values.keys()]).toEqual([]);
  });

  it('registers no server for a Connection deleted while its edit waited', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    await settled(ctx);
    const connections = ctx.daemon.app.get(ConnectionsService);
    const deleted = connections.remove(body.data.id);
    await connections.update(body.data.id, { access: AccessLevel.Write });
    await deleted;
    await settled(ctx);
    for (const dir of ctx.dirs) expect((await registered(dir))['pg-orders']).toBeUndefined();
    expect([...ctx.keychain.values.keys()]).toEqual([]);
  });

  it('reports secret_stored from what was saved, with one Keychain read per Connection however often it lists', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    let reads = 0;
    const get = ctx.keychain.get.bind(ctx.keychain);
    ctx.keychain.get = async (key) => {
      reads += 1;
      return get(key);
    };
    for (let i = 0; i < 3; i++) expect((await list(ctx))[0]).toMatchObject({ id: body.data.id, secret_stored: true });
    expect(reads).toBeLessThanOrEqual(1);
  });

  it('edits and deletes without asking Claude for server health', async () => {
    const ctx = await start();
    const { body } = await api(ctx.daemon).post('/connections', PG);
    const runs = ctx.probe.runs;
    await api(ctx.daemon).patch(`/connections/${body.data.id}`, { secret: 'new-secret-value' });
    await api(ctx.daemon).delete(`/connections/${body.data.id}`);
    expect(ctx.probe.runs).toBe(runs);
  });
});

describe('Secret references', () => {
  const OP = fakeProgram(path.resolve(import.meta.dirname, 'fakes/op.mjs'));
  const REFERENCE = 'op://Dev/db/password';
  const SECRET = 's3cr3t-pass-1';

  it('stay in the Keychain through a rename, an edit and a restart, and the server signs in with the secret', async () => {
    const stored = new FakeKeychain();
    const keychain = resolvingKeychain(stored, async () => OP);
    const dataDir = await tempDir();
    const first = await start({ dataDir, keychain });
    const { body } = await api(first.daemon).post('/connections', { ...PG, secret: REFERENCE });
    await api(first.daemon).post('/mcp-servers', {
      name: 'reports',
      transport: 'stdio',
      target: 'npx reports',
      scope: 'user',
      env: { PGPASSWORD: REFERENCE, PGUSER: 'reader' },
    });
    await settled(first);
    await api(first.daemon).patch(`/connections/${body.data.id}`, { name: 'pg-sales' });
    await settled(first);
    await running.pop()?.stop();

    const second = await start({ dataDir, keychain });
    await api(second.daemon).patch(`/connections/${body.data.id}`, { config: { database: 'sales' } });
    await api(second.daemon).patch('/mcp-servers/reports', { target: 'npx reports --all' });
    await settled(second);
    await second.daemon.app.get(McpServersService).settled();
    expect(JSON.stringify([...stored.values])).not.toContain(SECRET);
    expect(stored.values.get(`connection:${body.data.id}`)).toBe(REFERENCE);
    expect(JSON.parse(stored.values.get('mcp:reports') ?? '{}')).toEqual({ PGPASSWORD: REFERENCE, PGUSER: 'reader' });

    const out = path.join(await tempDir(), 'out.json');
    const script = () =>
      `require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ dsn: process.env.DSN, names: Object.keys(process.env) }));`;
    const code = await runMcpExec(
      ['pg-sales', '--', ...JSON.parse(stored.values.get('mcp-argv:pg-sales') ?? '[]')],
      keychain,
      await tempDir(),
      path.join(await tempDir(), 'no-handover'),
      new NpmPackages(await tempDir(), { npm: fakeNpm({ script }).npm }),
      { places: onDemandPlaces(await tempDir()) },
    );
    expect(code).toBe(0);
    const seen = JSON.parse(await readFile(out, 'utf8'));
    expect(seen.dsn).toBe(`postgres://reader:${SECRET}@db.example.com:5432/sales?sslmode=disable`);
    expect(seen.names.filter((name: string) => name.startsWith('@'))).toEqual([]);
  });

  it('reach a check as a run gets them, before a save and after it, and nothing keeps the secret', async () => {
    const stored = new FakeKeychain();
    const ctx = await start({ keychain: stored, op: OP });
    const tested = await api(ctx.daemon).post('/connections/tests', {
      type: PG.type,
      config: PG.config,
      secret: REFERENCE,
    });
    expect(tested.status).toBe(200);
    expect(stored.values.size).toBe(0);
    await api(ctx.daemon).post('/connections', { ...PG, secret: REFERENCE });
    await until(
      () => ctx.tester.runs.length,
      (count) => count === 2,
      'the check after the save',
    );
    for (const { launch } of ctx.tester.runs) {
      const { env } = await materialize(launch.env, []);
      expect(env.DSN).toBe(`postgres://reader:${SECRET}@db.example.com:5432/orders?sslmode=disable`);
    }
    expect(JSON.stringify([...stored.values])).not.toContain(SECRET);
  });

  it('name a service-account key: it is read before the save, which refuses one for another project', async () => {
    const stored = new FakeKeychain();
    const ctx = await start({ keychain: stored, op: OP });
    const save = (project_id: string) =>
      api(ctx.daemon).post('/connections', {
        name: 'fb-demo',
        type: 'firebase',
        config: { project_id, services: ['firestore'] },
        secret: 'op://Dev/google/key',
      });
    const refused = await save('other');
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain('the key is for project demo, not other');
    const saved = await save('demo');
    expect(saved.status).toBe(201);
    expect(stored.values.get(`connection:${saved.body.data.id}`)).toBe('op://Dev/google/key');
  });

  it('leave the Connections listed while 1Password cannot be read', async () => {
    const stored = new FakeKeychain();
    const dataDir = await tempDir();
    const first = await start({ dataDir, keychain: stored, op: OP });
    await api(first.daemon).post('/connections', { ...PG, secret: REFERENCE });
    await settled(first);
    await running.pop()?.stop();

    const second = await start({ dataDir, keychain: stored });
    const listed = await api(second.daemon).get('/connections');
    expect(listed.status).toBe(200);
    expect(listed.body.data).toMatchObject([{ name: 'pg-orders', secret_stored: true }]);
  });

  it('give a Connector the secret for five minutes, then the one 1Password holds by then', async () => {
    const stored = new FakeKeychain();
    let now = 0;
    let secret = 'first-secret-value';
    const onePassword = {
      prefix: 'op://',
      read: async (references: readonly string[]) => references.map(() => secret),
    };
    const { daemon } = await start({
      keychain: new ResolvingKeychain(stored, new SecretResolver([onePassword], () => now)),
    });
    await stored.set('mcp:reports', JSON.stringify({ PGPASSWORD: REFERENCE }));
    const mcp = daemon.app.get(McpServersService);
    expect(await mcp.envOf('reports')).toEqual({ PGPASSWORD: 'first-secret-value' });
    secret = 'second-secret-value';
    expect(await mcp.envOf('reports')).toEqual({ PGPASSWORD: 'first-secret-value' });
    now = 5 * 60_000;
    expect(await mcp.envOf('reports')).toEqual({ PGPASSWORD: 'second-secret-value' });
  });
});

describe('MCP servers list', () => {
  it('leaves out the server of a Connection and counts it', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connections', PG);
    await settled(ctx);
    const servers = await api(ctx.daemon).get('/mcp-servers');
    expect(servers.body.data.map((server: Row) => server.name)).not.toContain('pg-orders');
    expect(servers.body.meta.connection_server_count).toBe(1);
  });
});

describe('secrets', () => {
  it('shows no secret in a response, an event, the log or the registered config', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const { body } = await api(ctx.daemon).post('/connections', PG);
    await until(
      () => checks(events),
      (found) => found.length > 0,
      'the check',
    );
    const responses = [
      body,
      await list(ctx),
      (await api(ctx.daemon).post(`/connections/${body.data.id}/checks`)).body,
      (await api(ctx.daemon).get('/mcp-servers')).body,
    ];
    close();
    expect(JSON.stringify([responses, events, ctx.daemon.log])).not.toContain('hunter2-secret');
    for (const dir of ctx.dirs)
      expect(await readFile(path.join(dir, '.claude.json'), 'utf8')).not.toContain('hunter2-secret');
  });
});
