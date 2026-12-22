import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { Body, Controller, Get, HttpCode, Module, Post } from '@nestjs/common';
import {
  type PairedDevice,
  PairedDeviceChange,
  PairedDeviceState,
  Scope,
  WS_PROTOCOL,
  type WsEvent,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { WsHub } from '../src/common/ws-hub';
import { pairedDevices } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { PairingCodes } from '../src/remote/pairing-codes';
import { RequiresScope, TakesSecret } from '../src/remote/route-scope';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';
import { FakeTailscale } from './fakes/tailscale';
import { ItemsFixtureModule } from './fixtures';
import { freePort, memoryStore, startTestDaemon, type TestDaemon, tempDir } from './helpers';

/** One route per Scope, and one that takes a secret, so the guard is tried against each kind. */
@RequiresScope(Scope.Sessions)
@Controller('scoped')
class ScopedController {
  @Get()
  read() {
    return { data: 'read' };
  }

  @Post('sessions')
  @HttpCode(200)
  sessions() {
    return { data: 'sessions' };
  }

  @Post('terminal')
  @RequiresScope(Scope.Terminal)
  @HttpCode(200)
  terminal() {
    return { data: 'terminal' };
  }

  @Post('secret')
  @TakesSecret(['secret'])
  @HttpCode(200)
  secret(@Body() body: unknown) {
    return { data: body === undefined ? null : 'taken' };
  }
}

@Module({ controllers: [ScopedController] })
class ScopedFixtureModule {}

const running: TestDaemon[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const daemon of running.splice(0)) await daemon.stop();
  forgetSecrets();
});

async function start(tailscale = new FakeTailscale()) {
  const daemon = await startTestDaemon({
    tailscale,
    modules: [{ module: ScopedFixtureModule }, { module: ItemsFixtureModule }],
  });
  running.push(daemon);
  return daemon;
}

const local = (daemon: TestDaemon) => ({ Authorization: `Bearer ${daemon.token}` });
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Turns on `lan` on a free port and returns the Remote port's address. */
async function lan(daemon: TestDaemon): Promise<string> {
  const port = await freePort();
  const put = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'lan', port });
  expect(put.status).toBe(200);
  return `http://127.0.0.1:${port}`;
}

async function pair(daemon: TestDaemon, remote: string, scopes: Scope[] = [], name = 'Laptop · Firefox') {
  const made = await request(daemon.url).post('/api/pairing-codes').set(local(daemon)).send({ scopes });
  expect(made.status).toBe(201);
  const paired = await request(remote).post('/api/pairings').send({ code: made.body.data.code, name });
  expect(paired.status).toBe(201);
  return paired.body.data as { token: string; device: PairedDevice };
}

function open(url: string, credential: string): Promise<{ socket: WebSocket; events: WsEvent[] }> {
  const socket = new WebSocket(url, [WS_PROTOCOL, credential]);
  sockets.push(socket);
  const events: WsEvent[] = [];
  socket.on('message', (raw) => events.push(JSON.parse(String(raw))));
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve({ socket, events }));
    socket.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    socket.once('error', reject);
  });
}

async function ticket(remote: string, token: string): Promise<string> {
  const issued = await request(remote).post('/api/socket-tickets').set(bearer(token));
  expect(issued.status).toBe(201);
  return issued.body.data.ticket;
}

const wsUrl = (base: string) => `${base.replace('http', 'ws')}/ws`;

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('remote access', () => {
  it('is off by default: no Remote port, and a Pairing code is refused', async () => {
    const daemon = await start();
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data).toMatchObject({ mode: 'off', port: daemon.port + 1, addresses: [], active_devices: 0 });
    expect(view.body.data.device).toBeNull();

    const code = await request(daemon.url).post('/api/pairing-codes').set(local(daemon)).send({ scopes: [] });
    expect(code.status).toBe(409);
    expect(code.body.error.code).toBe('remote_access_off');
  });

  it('never takes the session token on the Remote port, nor a Device token on the daemon’s own port', async () => {
    const daemon = await start();
    const remote = await lan(daemon);

    const session = await request(remote).get('/api/health').set(local(daemon));
    expect(session.status).toBe(401);
    expect((await request(remote).get('/api/health')).status).toBe(401);

    const { token } = await pair(daemon, remote);
    expect((await request(remote).get('/api/health').set(bearer(token))).status).toBe(200);
    expect((await request(daemon.url).get('/api/health').set(bearer(token))).status).toBe(401);
  });

  it('refuses a socket on the Remote port with the session token', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    await expect(open(wsUrl(remote), daemon.token)).rejects.toThrow('HTTP 401');
  });

  it('pairs once with the typed code or the link secret, writes the device and alerts Loopback clients', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const watcher = await open(wsUrl(daemon.url), daemon.token);

    const made = await request(daemon.url)
      .post('/api/pairing-codes')
      .set(local(daemon))
      .send({ scopes: ['sessions'] });
    expect(made.body.data.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{2}$/);
    expect(made.body.data.scopes).toEqual(['read', 'sessions']);
    const secret = new URL(made.body.data.link).hash.replace('#code=', '');

    const first = await request(remote)
      .post('/api/pairings')
      .set('User-Agent', 'Firefox')
      .send({ code: secret, name: 'Laptop' });
    expect(first.status).toBe(201);
    expect(first.body.data.device).toMatchObject({ name: 'Laptop', scopes: ['read', 'sessions'], route: 'lan' });

    // The typed code of the same pairing is used up with its link.
    const again = await request(remote)
      .post('/api/pairings')
      .send({ code: made.body.data.code.toLowerCase(), name: 'Other' });
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('pairing_code_invalid');

    await until(
      () => watcher.events.some((e) => e.event === 'paired_device.changed' && e.data.state === 'active'),
      'the pairing alert',
    );
    const list = await request(daemon.url).get('/api/paired-devices').set(local(daemon));
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ name: 'Laptop', state: 'active', last_address: expect.any(String) });
  });

  it('holds a Paired device to each route’s Scope and refuses a route that names none', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token } = await pair(daemon, remote, [Scope.Sessions]);

    expect((await request(remote).get('/api/scoped').set(bearer(token))).status).toBe(200);
    expect((await request(remote).post('/api/scoped/sessions').set(bearer(token))).status).toBe(200);

    const terminal = await request(remote).post('/api/scoped/terminal').set(bearer(token));
    expect(terminal.status).toBe(403);
    expect(terminal.body.error).toMatchObject({ code: 'scope_missing', message: expect.stringContaining('terminal') });

    const settings = await request(remote).patch('/api/settings').set(bearer(token)).send({});
    expect(settings.body.error.code).toBe('scope_missing');

    const unnamed = await request(remote).get('/api/items').set(bearer(token));
    expect(unnamed.status).toBe(403);
    expect(unnamed.body.error.code).toBe('loopback_only');

    for (const loopbackOnly of [
      request(remote).get('/api/paired-devices'),
      request(remote).put('/api/remote-access').send({ mode: 'off' }),
      request(remote).post('/api/pairing-codes').send({ scopes: [] }),
    ]) {
      const refused = await loopbackOnly.set(bearer(token));
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('loopback_only');
    }

    // A Loopback client holds every Scope.
    expect((await request(daemon.url).post('/api/scoped/terminal').set(local(daemon))).status).toBe(200);
  });

  it('refuses a Masked field from a Paired device over plain HTTP, and only a body that holds one', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token } = await pair(daemon, remote, [Scope.Sessions]);

    const secret = await request(remote).post('/api/scoped/secret').set(bearer(token)).send({ secret: 'hunter2' });
    expect(secret.status).toBe(403);
    expect(secret.body.error).toMatchObject({
      code: 'secret_needs_https',
      message: expect.stringContaining('127.0.0.1'),
    });

    const plain = await request(remote).post('/api/scoped/secret').set(bearer(token)).send({ label: 'x' });
    expect(plain.status).toBe(200);
    const fromLoopback = await request(daemon.url)
      .post('/api/scoped/secret')
      .set(local(daemon))
      .send({ secret: 'hunter2' });
    expect(fromLoopback.status).toBe(200);
  });

  it('masks stored secrets in what a Paired device reads and receives', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    rememberSecret('s3cr3t-value-for-masking');
    const { token, device } = await pair(daemon, remote, [], 'named s3cr3t-value-for-masking');

    const view = await request(remote).get('/api/remote-access').set(bearer(token));
    expect(JSON.stringify(view.body)).not.toContain('s3cr3t-value-for-masking');

    const { events } = await open(wsUrl(remote), await ticket(remote, token));
    daemon.app.get(WsHub).publish({
      event: 'paired_device.changed',
      at: new Date().toISOString(),
      data: {
        id: device.id,
        state: PairedDeviceState.Active,
        change: PairedDeviceChange.Renamed,
        name: 'again s3cr3t-value-for-masking',
      },
    });
    await until(() => events.length > 0, 'the event');
    expect(JSON.stringify(events)).not.toContain('s3cr3t-value-for-masking');
  });

  it('names the machine by the address the Paired device reached', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token, device } = await pair(daemon, remote);
    const view = await request(remote)
      .get('/api/remote-access')
      .set(bearer(token))
      .set('Host', 'devbox.example-tailnet.ts.net');
    expect(view.body.data).toMatchObject({ machine: 'devbox', active_devices: null });
    expect(view.body.data.device).toMatchObject({ id: device.id, current: true });
  });

  it('names the machine by the Machine name on every device once the operator sets one (cli-and-keys 12)', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token } = await pair(daemon, remote);
    const named = await request(daemon.url)
      .patch('/api/remote-access')
      .set(local(daemon))
      .send({ machine_name: 'Build box' });
    expect(named.status).toBe(200);
    expect(named.body.data).toMatchObject({ machine: 'Build box', machine_name: 'Build box' });
    const seen = await request(remote)
      .get('/api/remote-access')
      .set(bearer(token))
      .set('Host', 'devbox.example-tailnet.ts.net');
    expect(seen.body.data).toMatchObject({ machine: 'Build box', machine_name: null });
    expect(
      (await request(remote).patch('/api/remote-access').set(bearer(token)).send({ machine_name: 'x' })).status,
    ).toBe(403);

    const reset = await request(daemon.url).patch('/api/remote-access').set(local(daemon)).send({ machine_name: null });
    expect(reset.body.data.machine_name).toBeNull();
    expect(reset.body.data.machine).not.toBe('Build box');
    expect((await request(daemon.url).patch('/api/remote-access').set(local(daemon)).send({})).status).toBe(400);
  });

  it('opens a socket once per Socket ticket, and keeps Loopback-only events from Paired devices', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token } = await pair(daemon, remote);

    const once = await ticket(remote, token);
    const { events } = await open(wsUrl(remote), once);
    await expect(open(wsUrl(remote), once)).rejects.toThrow('HTTP 401');
    await expect(open(wsUrl(remote), token)).rejects.toThrow('HTTP 401');

    const loopbackTicket = await request(daemon.url).post('/api/socket-tickets').set(local(daemon));
    expect(loopbackTicket.status).toBe(409);

    await pair(daemon, remote);
    const watcher = await open(wsUrl(daemon.url), daemon.token);
    await pair(daemon, remote);
    await until(() => watcher.events.some((e) => e.event === 'paired_device.changed'), 'the local event');
    expect(events.some((e) => e.event === 'paired_device.changed')).toBe(false);
  });

  it('ends a revoked device at once: its socket closes and its next request gets 401', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token, device } = await pair(daemon, remote);
    const { socket } = await open(wsUrl(remote), await ticket(remote, token));
    const closed = new Promise((resolve) => socket.once('close', resolve));

    const revoke = await request(daemon.url).delete(`/api/paired-devices/${device.id}`).set(local(daemon));
    expect(revoke.status).toBe(204);
    await closed;
    expect((await request(remote).get('/api/health').set(bearer(token))).status).toBe(401);

    const list = await request(daemon.url).get('/api/paired-devices').set(local(daemon));
    expect(list.body.data[0].state).toBe('revoked');
    // A second delete removes the revoked row.
    await request(daemon.url).delete(`/api/paired-devices/${device.id}`).set(local(daemon));
    expect((await request(daemon.url).get('/api/paired-devices').set(local(daemon))).body.data).toEqual([]);
  });

  it('lets a Paired device end itself and no other', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const a = await pair(daemon, remote);
    const b = await pair(daemon, remote);

    const other = await request(remote).delete(`/api/paired-devices/${b.device.id}`).set(bearer(a.token));
    expect(other.status).toBe(403);
    const own = await request(remote).delete(`/api/paired-devices/${a.device.id}`).set(bearer(a.token));
    expect(own.status).toBe(204);
    expect((await request(remote).get('/api/health').set(bearer(a.token))).status).toBe(401);
    expect((await request(remote).get('/api/health').set(bearer(b.token))).status).toBe(200);
  });

  it('expires a device unused for 30 days', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { token, device } = await pair(daemon, remote);
    const store = daemon.app.get<Store>(STORE);
    const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60_000).toISOString();
    store.write((tx) =>
      tx.update(pairedDevices).set({ lastSeenAt: longAgo }).where(eq(pairedDevices.id, device.id)).run(),
    );
    expect((await request(remote).get('/api/health').set(bearer(token))).status).toBe(401);
    const list = await request(daemon.url).get('/api/paired-devices').set(local(daemon));
    expect(list.body.data[0].state).toBe('expired');
  });

  it('refuses every pairing for the rest of a minute after ten wrong codes', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const made = await request(daemon.url).post('/api/pairing-codes').set(local(daemon)).send({ scopes: [] });
    for (let i = 0; i < 10; i++) {
      const wrong = await request(remote)
        .post('/api/pairings')
        .send({ code: `WRONG-${i}`, name: 'x' });
      expect(wrong.status).toBe(401);
    }
    const right = await request(remote).post('/api/pairings').send({ code: made.body.data.code, name: 'x' });
    expect(right.status).toBe(429);
    expect(right.body.error.code).toBe('rate_limited');
  });

  it('fails the change with port_in_use when the Remote port is taken, and keeps the mode', async () => {
    const daemon = await start();
    const port = await freePort();
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(port, '0.0.0.0', resolve));
    try {
      const put = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'lan', port });
      expect(put.status).toBe(409);
      expect(put.body.error).toMatchObject({ code: 'port_in_use', message: `port ${port} is in use` });
      const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
      expect(view.body.data.mode).toBe('off');
    } finally {
      await new Promise((resolve) => holder.close(resolve));
    }
  });

  it('turning off closes the Remote port; paired devices work again when it comes back', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const port = Number(new URL(remote).port);
    const { token } = await pair(daemon, remote);
    const { socket } = await open(wsUrl(remote), await ticket(remote, token));
    const closed = new Promise((resolve) => socket.once('close', resolve));

    await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'off' });
    await closed;
    await expect(request(remote).get('/api/health').set(bearer(token))).rejects.toThrow();

    await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'lan', port });
    expect((await request(remote).get('/api/health').set(bearer(token))).status).toBe(200);
  });
});

describe('require approval for new devices', () => {
  async function requireApproval(daemon: TestDaemon, on = true) {
    const set = await request(daemon.url).patch('/api/remote-access').set(local(daemon)).send({ require_approval: on });
    expect(set.status).toBe(200);
    expect(set.body.data.require_approval).toBe(on);
  }

  it('is off by default: a code alone lets the device in', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data).toMatchObject({ require_approval: false, pending_devices: 0 });
    const { token, device } = await pair(daemon, remote);
    expect(device).toMatchObject({ approval_expires_at: null, state: 'active' });
    expect((await request(remote).get('/api/scoped').set(bearer(token))).status).toBe(200);
  });

  it('holds a new device to waiting until approved here, then lets it in', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    await requireApproval(daemon);
    const watcher = await open(wsUrl(daemon.url), daemon.token);

    const { token, device } = await pair(daemon, remote, [Scope.Sessions]);
    expect(device.state).toBe('pending');
    expect(device.verification_code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(Date.parse(device.approval_expires_at ?? '') - Date.now()).toBeGreaterThan(9 * 60_000);
    await until(
      () =>
        watcher.events.some(
          (e) => e.event === 'paired_device.changed' && e.data.change === 'requested' && e.data.state === 'pending',
        ),
      'the request event',
    );

    // While it waits it may learn whether it got in, and nothing else: no route, no socket.
    const own = await request(remote).get('/api/remote-access').set(bearer(token));
    expect(own.body.data.device).toMatchObject({ state: 'pending', verification_code: device.verification_code });
    expect((await request(remote).get('/api/health').set(bearer(token))).status).toBe(200);
    const blocked = await request(remote).get('/api/scoped').set(bearer(token));
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('approval_pending');
    expect((await request(remote).post('/api/socket-tickets').set(bearer(token))).body.error.code).toBe(
      'approval_pending',
    );

    // The console's machine lists it with the same code, and counts it apart from active devices.
    const local1 = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(local1.body.data).toMatchObject({ active_devices: 0, pending_devices: 1 });
    const list = await request(daemon.url).get('/api/paired-devices').set(local(daemon));
    expect(list.body.data[0]).toMatchObject({ state: 'pending', verification_code: device.verification_code });

    const approved = await request(daemon.url).post(`/api/paired-devices/${device.id}/approve`).set(local(daemon));
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ state: 'active', approval_expires_at: null });
    expect((await request(remote).post('/api/scoped/sessions').set(bearer(token))).status).toBe(200);
    await until(
      () => watcher.events.some((e) => e.event === 'paired_device.changed' && e.data.change === 'approved'),
      'the approval event',
    );

    const again = await request(daemon.url).post(`/api/paired-devices/${device.id}/approve`).set(local(daemon));
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('invalid_state');
  });

  it('only the console’s machine approves or changes the rule', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const trusted = await pair(daemon, remote, [Scope.Settings]);
    await requireApproval(daemon);
    const waiting = await pair(daemon, remote);

    const approve = await request(remote)
      .post(`/api/paired-devices/${waiting.device.id}/approve`)
      .set(bearer(trusted.token));
    expect(approve.body.error.code).toBe('loopback_only');
    const rule = await request(remote)
      .patch('/api/remote-access')
      .set(bearer(trusted.token))
      .send({ require_approval: false });
    expect(rule.body.error.code).toBe('loopback_only');
    const deny = await request(remote).delete(`/api/paired-devices/${waiting.device.id}`).set(bearer(trusted.token));
    expect(deny.status).toBe(403);
  });

  it('Deny voids the pairing; a waiting device may cancel itself', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    await requireApproval(daemon);
    const watcher = await open(wsUrl(daemon.url), daemon.token);
    const denied = await pair(daemon, remote);
    const cancelled = await pair(daemon, remote);

    expect(
      (await request(daemon.url).delete(`/api/paired-devices/${denied.device.id}`).set(local(daemon))).status,
    ).toBe(204);
    expect((await request(remote).get('/api/remote-access').set(bearer(denied.token))).status).toBe(401);
    await until(
      () => watcher.events.some((e) => e.event === 'paired_device.changed' && e.data.change === 'denied'),
      'the denial event',
    );

    const own = await request(remote).delete(`/api/paired-devices/${cancelled.device.id}`).set(bearer(cancelled.token));
    expect(own.status).toBe(204);
    expect((await request(daemon.url).get('/api/paired-devices').set(local(daemon))).body.data).toEqual([]);
  });

  it('ends a wait after 10 minutes: the token is refused and approving finds nothing', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    await requireApproval(daemon);
    const { token, device } = await pair(daemon, remote);
    const store = daemon.app.get<Store>(STORE);
    const past = new Date(Date.now() - 11 * 60_000).toISOString();
    store.write((tx) => tx.update(pairedDevices).set({ createdAt: past }).where(eq(pairedDevices.id, device.id)).run());

    expect((await request(remote).get('/api/remote-access').set(bearer(token))).status).toBe(401);
    expect((await request(daemon.url).get('/api/paired-devices').set(local(daemon))).body.data).toEqual([]);
    const late = await request(daemon.url).post(`/api/paired-devices/${device.id}/approve`).set(local(daemon));
    expect(late.status).toBe(404);
  });

  it('keeps devices already in when turned on, and devices waiting when turned off', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const before = await pair(daemon, remote);
    await requireApproval(daemon);
    expect((await request(remote).get('/api/scoped').set(bearer(before.token))).status).toBe(200);

    const waiting = await pair(daemon, remote);
    await requireApproval(daemon, false);
    const still = await request(remote).get('/api/scoped').set(bearer(waiting.token));
    expect(still.body.error.code).toBe('approval_pending');
    // The mode change keeps the rule.
    const port = Number(new URL(remote).port);
    await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'off' });
    await requireApproval(daemon);
    const back = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'lan', port });
    expect(back.body.data.require_approval).toBe(true);
  });
});

describe('OPS_CONSOLE_LAN in service.env', () => {
  it('opens lan at start when true, closes it when false, and follows a change made in the console', async () => {
    const dataDir = await tempDir();
    const port = await freePort();
    const first = await startTestDaemon({ dataDir, lan: true });
    running.push(first);
    const opened = await request(first.url).get('/api/remote-access').set(local(first));
    expect(opened.body.data.mode).toBe('lan');
    await request(first.url).put('/api/remote-access').set(local(first)).send({ mode: 'lan', port });
    await first.stop();
    running.splice(running.indexOf(first), 1);

    const second = await startTestDaemon({ dataDir, lan: false });
    running.push(second);
    const closed = await request(second.url).get('/api/remote-access').set(local(second));
    expect(closed.body.data).toMatchObject({ mode: 'off', port });

    const file = path.join(dataDir, 'service.env');
    await writeFile(file, '# mine\nOPS_CONSOLE_PORT=4545\nOPS_CONSOLE_LAN=false\n');
    await request(second.url).put('/api/remote-access').set(local(second)).send({ mode: 'lan', port });
    expect(await readFile(file, 'utf8')).toBe('# mine\nOPS_CONSOLE_PORT=4545\nOPS_CONSOLE_LAN=true\n');
  });

  it('leaves a service.env without the line alone', async () => {
    const dataDir = await tempDir();
    const file = path.join(dataDir, 'service.env');
    await writeFile(file, 'OPS_CONSOLE_PORT=4545\n');
    const daemon = await startTestDaemon({ dataDir, lan: false });
    running.push(daemon);
    await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'lan', port: await freePort() });
    expect(await readFile(file, 'utf8')).toBe('OPS_CONSOLE_PORT=4545\n');
  });
});

describe('remote access over tailscale', () => {
  it('serves the Remote port on loopback behind Tailscale Serve and removes only its own route', async () => {
    const tailscale = new FakeTailscale();
    const daemon = await start(tailscale);
    const port = await freePort();

    const put = await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'tailscale', port });
    expect(put.status).toBe(200);
    expect(put.body.data).toMatchObject({ mode: 'tailscale', addresses: ['https://devbox.example-tailnet.ts.net'] });
    expect(tailscale.served).toBe(port);

    const made = await request(daemon.url).post('/api/pairing-codes').set(local(daemon)).send({ scopes: [] });
    expect(made.body.data.link).toMatch(/^https:\/\/devbox\.example-tailnet\.ts\.net\/pair#code=/);
    const paired = await request(`http://127.0.0.1:${port}`)
      .post('/api/pairings')
      .send({ code: made.body.data.code, name: 'Phone' });
    expect(paired.body.data.device.route).toBe('tailscale');

    await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'off' });
    expect(tailscale.served).toBeNull();
  });

  it('serves on the HTTPS port picked, keeps it for next time, and moves off the old one', async () => {
    const tailscale = new FakeTailscale();
    const daemon = await start(tailscale);
    const port = await freePort();
    const put = await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'tailscale', port, tailscale_port: 8443 });
    expect(put.body.data).toMatchObject({
      tailscale_port: 8443,
      addresses: ['https://devbox.example-tailnet.ts.net:8443'],
    });
    expect(tailscale.calls).toContain(`serve ${port} on 8443`);

    const back = await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'tailscale', tailscale_port: 443 });
    expect(back.body.data.addresses).toEqual(['https://devbox.example-tailnet.ts.net']);
    expect(tailscale.calls).toContain('off 8443');
    expect([...tailscale.routes]).toEqual([[443, port]]);

    await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'off' });
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data.tailscale_port).toBe(443);
    const check = await request(daemon.url).get('/api/remote-access/tailscale').set(local(daemon));
    expect(check.body.data.dns_name).toBe('devbox.example-tailnet.ts.net');
  });

  it('leaves a Serve route that points elsewhere alone and refuses to take 443', async () => {
    const tailscale = new FakeTailscale();
    tailscale.served = 'other';
    const daemon = await start(tailscale);
    const put = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'tailscale' });
    expect(put.status).toBe(424);
    expect(put.body.error.code).toBe('tailscale_unavailable');
    expect(tailscale.served).toBe('other');
    expect(tailscale.calls).not.toContain('off');
  });

  it('fails at once, mode unchanged, without the CLI or without HTTPS on the tailnet', async () => {
    const tailscale = new FakeTailscale();
    tailscale.installed = false;
    const daemon = await start(tailscale);
    const missing = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'tailscale' });
    expect(missing.status).toBe(424);
    expect(missing.body.error.message).toContain('Tailscale is not installed');

    tailscale.installed = true;
    tailscale.state = { ...tailscale.state, https: false };
    const https = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'tailscale' });
    expect(https.body.error.message).toContain('Enable HTTPS certificates');
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data).toMatchObject({ mode: 'off', error: expect.stringContaining('HTTPS') });
  });

  it('says whether Tailscale is missing, stopped, signed out or running, and opens its app for a Loopback client', async () => {
    const tailscale = new FakeTailscale();
    tailscale.installed = false;
    const daemon = await start(tailscale);
    const read = async () =>
      (await request(daemon.url).get('/api/remote-access/tailscale').set(local(daemon))).body.data;
    expect(await read()).toMatchObject({ state: 'missing', detail: null });

    tailscale.installed = true;
    tailscale.state = { ...tailscale.state, running: false, signedOut: true };
    expect(await read()).toMatchObject({ state: 'signed_out' });
    const signedOut = await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'tailscale' });
    expect(signedOut.body.error).toMatchObject({
      code: 'tailscale_unavailable',
      message: expect.stringContaining('signed out'),
    });

    tailscale.state = { ...tailscale.state, signedOut: false };
    expect(await read()).toMatchObject({ state: 'stopped' });
    tailscale.state = { ...tailscale.state, running: true };
    expect(await read()).toMatchObject({ state: 'running', detail: null });

    const open = await request(daemon.url).post('/api/remote-access/tailscale/open').set(local(daemon));
    expect(open.status).toBe(204);
    expect(tailscale.calls).toContain('open');
  });

  it('sets the Serve route again on a start when it no longer points at the Remote port', async () => {
    const tailscale = new FakeTailscale();
    const dataDir = await tempDir();
    const daemon = await startTestDaemon({ dataDir, tailscale });
    running.push(daemon);
    const port = await freePort();
    await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'tailscale', port });
    await running.pop()?.stop();
    tailscale.served = null;

    running.push(await startTestDaemon({ dataDir, tailscale }));
    expect(tailscale.served).toBe(port);
  });
});

describe('pairing codes', () => {
  it('lets a waiting code through after the minute of wrong guesses, and never after 10 minutes', () => {
    let now = 0;
    const codes = new PairingCodes(
      memoryStore(),
      () => {},
      () => now,
    );
    const made = codes.make([], null, 'http://192.0.2.1:4546');
    for (let i = 0; i < 10; i++) expect(() => codes.redeem(`nope-${i}`)).toThrow('wrong, used or expired');
    expect(() => codes.redeem(made.typed)).toThrow('Too many wrong codes');
    now += 60_000;
    expect(codes.redeem(made.typed.replace(/0/g, 'o'))).toEqual({ scopes: ['read'], label: null });

    const late = codes.make([], null, 'http://192.0.2.1:4546');
    now += 10 * 60_000;
    expect(() => codes.redeem(late.secret)).toThrow('wrong, used or expired');
  });
});
