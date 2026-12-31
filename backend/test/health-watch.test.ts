import path from 'node:path';
import { HealthArea, HealthStatus, type Server, type WsEvent } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionsModule } from '../src/connections/connections.module';
import { ConnectionsService } from '../src/connections/connections.service';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { HealthWatchModule } from '../src/health-watch/health-watch.module';
import { HealthWatch, readHistory } from '../src/health-watch/health-watch.service';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ServersModule } from '../src/servers/servers.module';
import { type AgentDaemon, api, listen, signIn, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeProbe } from './fakes/probe';
import { fakeSsh } from './fakes/ssh';

const LAUNCH_DIR = path.resolve(import.meta.dirname, '../launch');
const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const PG = {
  name: 'pg-orders',
  type: 'postgres',
  env: 'staging',
  config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
  secret: 'hunter2-secret',
};

/** The saves are done, and so are the checks each one starts, which would fire events of their own later. */
async function saved(daemon: AgentDaemon) {
  const connections = daemon.app.get(ConnectionsService);
  await connections.settled();
  await until(
    () => connections.busy(),
    (busy) => !busy,
    'the checks to end',
  );
}

async function start() {
  const tester = new FakeConnectionTester();
  const probe = new FakeProbe();
  const daemon = await startAgentDaemon({
    modules: [
      McpServersModule.forRoot({ probe, launcher: '/opt/ops-console/bin/ops-console' }),
      ConnectionsModule.forRoot({ tester, launchDir: LAUNCH_DIR }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      HealthWatchModule.forRoot(),
    ],
  });
  running.push(daemon);
  const added = await api(daemon).post('/agent-accounts');
  const second = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(second, 'second@example.com', 'pro');
  await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  const created = await api(daemon).post('/connections', PG);
  await saved(daemon);
  return { daemon, tester, probe, id: created.body.data.id as string, watch: daemon.app.get(HealthWatch) };
}

type Overview = {
  areas: Record<
    'connections' | 'integrations' | 'servers',
    { interval: string; last_checked_at: string | null; next_check_at: string | null; checking: unknown }
  >;
  items: {
    id: string;
    name: string;
    target: string;
    status: string;
    detail: string | null;
    failing_since: string | null;
    recovered_at: string | null;
    history: { status: string }[];
  }[];
};
const overview = async (daemon: AgentDaemon): Promise<Overview> => (await api(daemon).get('/health-watch')).body.data;
const changes = (events: WsEvent[]) =>
  events.flatMap((event) => (event.event === 'health.changed' ? [event.data] : []));
const itemOf = async (daemon: AgentDaemon, id: string) => (await overview(daemon)).items.find((one) => one.id === id);

describe('reading a history', () => {
  const hour = 3_600_000;
  const now = Date.parse('2026-11-06T12:00:00.000Z');
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

  it('finds when a run of failures began, across a failure that changed kind', () => {
    const read = readHistory(
      [
        { status: HealthStatus.Auth, at: at(1) },
        { status: HealthStatus.Fail, at: at(16) },
        { status: HealthStatus.Fail, at: at(31) },
        { status: HealthStatus.Ok, at: at(46) },
      ],
      now,
    );
    expect(read).toEqual({ failingSince: at(31), recoveredAt: null, wasDown: null });
  });

  it('reads a recent recovery, and forgets it after an hour', () => {
    const history = [
      { status: HealthStatus.Ok, at: at(2) },
      { status: HealthStatus.Ok, at: at(17) },
      { status: HealthStatus.Fail, at: at(32) },
      { status: HealthStatus.Fail, at: at(47) },
      { status: HealthStatus.Ok, at: at(62) },
    ];
    expect(readHistory(history, now)).toEqual({ failingSince: null, recoveredAt: at(17), wasDown: at(47) });
    expect(readHistory(history, now + hour)).toEqual({ failingSince: null, recoveredAt: null, wasDown: null });
  });

  it('says nothing about a thing that has only answered, or never been checked', () => {
    expect(readHistory([{ status: HealthStatus.Ok, at: at(1) }], now).failingSince).toBeNull();
    expect(readHistory([], now)).toEqual({ failingSince: null, recoveredAt: null, wasDown: null });
  });
});

describe('automatic checks', () => {
  it('lists each Connection with its interval defaults, and leaves out one with no access', async () => {
    const { daemon } = await start();
    const read = await overview(daemon);
    expect(read.areas.connections).toMatchObject({ interval: '2h', checking: null });
    expect(read.areas.integrations).toMatchObject({ interval: '1h', checking: null });
    expect(read.items.filter((one) => one.target === 'connection').map((one) => one.name)).toEqual(['pg-orders']);
    const none = await api(daemon).post('/connections', { ...PG, name: 'pg-none', access: 'none' });
    expect(none.status).toBe(201);
    expect((await overview(daemon)).items.some((one) => one.name === 'pg-none')).toBe(false);
  });

  it('Check now starts a run, keeps each check, and says once when a Connection breaks and once when it recovers', async () => {
    const { daemon, tester, id } = await start();
    const { events, close } = await listen(daemon);
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'connection refused' };

    const started = await api(daemon).post('/health-watch/connections/checks');
    expect(started.status).toBe(202);
    const failing = await until(
      () => itemOf(daemon, id),
      (one) => one?.status === 'fail',
      'the failing check',
    );
    expect(failing?.failing_since).not.toBeNull();
    await until(
      () => changes(events),
      (list) => list.length === 1,
      'the break',
    );
    expect(changes(events)[0]).toMatchObject({
      area: 'connections',
      target: 'connection',
      id,
      name: 'pg-orders',
      status: 'fail',
      detail: 'connection refused',
      recovered: false,
    });

    // Still down on the next check: no second alert, a second point in the history.
    await new Promise((resolve) => setTimeout(resolve, 40));
    await daemon.app.get(HealthWatch).run(HealthArea.Connections);
    expect(changes(events)).toHaveLength(1);

    tester.next = { status: HealthStatus.Ok, latency_ms: 9, detail: null };
    await daemon.app.get(HealthWatch).run(HealthArea.Connections);
    await until(
      () => changes(events),
      (list) => list.length === 2,
      'the recovery',
    );
    expect(changes(events)[1]).toMatchObject({ id, status: 'ok', recovered: true, since: null });
    const recovered = await itemOf(daemon, id);
    expect(recovered).toMatchObject({ status: 'ok', failing_since: null });
    expect(recovered?.recovered_at).not.toBeNull();
    expect(recovered?.history.map((point) => point.status).at(-1)).toBe('ok');
    close();
  });

  it('says so when a Connection is failing at its first check, and keeps the stripe to 24 checks', async () => {
    const { daemon, tester, id, watch } = await start();
    const { events, close } = await listen(daemon);
    tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'authentication failed' };
    await watch.run(HealthArea.Connections);
    await until(
      () => changes(events),
      (list) => list.length === 1,
      'the first alert',
    );
    expect(changes(events)[0]).toMatchObject({ status: 'auth', recovered: false });
    for (let i = 0; i < 30; i++) {
      tester.next = { status: i % 2 === 0 ? HealthStatus.Ok : HealthStatus.Fail, latency_ms: 1, detail: `n${i}` };
      await watch.run(HealthArea.Connections);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect((await itemOf(daemon, id))?.history.length).toBe(24);
    close();
  });

  it('runs an area only when its interval is due, and never when it is off', async () => {
    const { daemon, tester, watch } = await start();
    const runs = () => tester.runs.length;
    const hour = 3_600_000;
    await watch.run(HealthArea.Connections);
    const base = runs();

    watch.tick(Date.now() + 60_000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(runs()).toBe(base);

    watch.tick(Date.now() + 61 * 60_000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(runs()).toBe(base);

    watch.tick(Date.now() + 121 * 60_000);
    await until(
      () => runs(),
      (count) => count > base,
      'the due run',
    );

    const after = runs();
    await api(daemon).patch('/settings', { health_checks: { connections: 'off', integrations: '1h' } });
    expect((await overview(daemon)).areas.connections).toMatchObject({ interval: 'off', next_check_at: null });
    watch.tick(Date.now() + 10 * hour);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(runs()).toBe(after);
  });

  it('checks two Connections at a time, and a scheduled check waits while the operator’s own check runs', async () => {
    const { daemon, tester, watch, id } = await start();
    for (const name of ['pg-two', 'pg-three', 'pg-four']) {
      await api(daemon).post('/connections', { ...PG, name });
    }
    await saved(daemon);
    tester.runs.length = 0;
    tester.delayMs = 60;
    await watch.run(HealthArea.Connections);
    expect(tester.runs).toHaveLength(4);
    expect(tester.mostAtOnce).toBe(2);

    tester.runs.length = 0;
    tester.delayMs = 400;
    const manual = api(daemon)
      .post(`/connections/${id}/checks`)
      .then((response) => response);
    await until(
      async () => tester.runs.length,
      (count) => count === 1,
      "the operator's check",
    );
    const scheduled = watch.run(HealthArea.Connections);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The scheduled run has not started any check while the operator's one is still going.
    expect(tester.runs).toHaveLength(1);
    await manual;
    await scheduled;
    expect(tester.runs).toHaveLength(5);
  });

  it('shows the run while it goes, and refuses an area that does not exist', async () => {
    const { daemon, tester } = await start();
    tester.next = { status: HealthStatus.Ok, latency_ms: 1, detail: null };
    expect((await api(daemon).post('/health-watch/elsewhere/checks')).status).toBe(404);
    const settled = await api(daemon).post('/health-watch/connections/checks');
    expect(settled.body.data.areas.connections.interval).toBe('2h');
    await until(
      () => overview(daemon),
      (read) => read.areas.connections.checking === null && read.areas.connections.last_checked_at !== null,
      'the run to end',
    );
  });

  it('refuses an interval that is not on the list', async () => {
    const { daemon } = await start();
    const bad = await api(daemon).patch('/settings', { health_checks: { connections: '15m2', integrations: '1h' } });
    expect(bad.status).toBe(400);
  });

  it('offers 30 minutes, 1, 6, 12 and 24 hours and off, and reads an older 5 or 15 minutes as 30', async () => {
    const { daemon } = await start();
    for (const interval of ['30m', '1h', '2h', '6h', '12h', '24h', 'off']) {
      const set = await api(daemon).patch('/settings', {
        health_checks: { connections: interval, integrations: interval },
      });
      expect(set.status).toBe(200);
      expect((await overview(daemon)).areas.connections.interval).toBe(interval);
    }
    expect(
      (await api(daemon).patch('/settings', { health_checks: { connections: '5m', integrations: '15m' } })).status,
    ).toBe(200);
    const read = await overview(daemon);
    expect([read.areas.connections.interval, read.areas.integrations.interval]).toEqual(['30m', '30m']);
    expect(read.areas.servers.interval).toBe('30m');
  });

  it('does not count a Connector that never answered as failing, and says nothing about it', async () => {
    const { daemon, watch } = await start();
    const { events, close } = await listen(daemon);
    await watch.run(HealthArea.Integrations);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const read = await overview(daemon);
    const never = read.items.filter(
      (one) => one.target === 'connector' && one.history.every((point) => point.status !== 'ok'),
    );
    expect(never.every((one) => one.status === 'off' && one.failing_since === null)).toBe(true);
    expect(changes(events).filter((one) => one.target === 'connector')).toEqual([]);
    close();
  });

  it('retries a failed check after 1, 5 and 15 minutes, then leaves it to the schedule (Behavior 13)', async () => {
    const { tester, watch } = await start();
    const minute = 60_000;
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'MCP error -32001: Request timed out' };
    await watch.run(HealthArea.Connections);
    const failedAt = Date.now();
    tester.runs.length = 0;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

    watch.tick(failedAt + 30_000);
    await settle();
    expect(tester.runs).toHaveLength(0);

    watch.tick(failedAt + 1 * minute + 1_000);
    await until(
      () => tester.runs.length,
      (count) => count === 1,
      'the first retry',
    );
    const retriedAt = Date.now();
    // Due again 5 minutes after the retry, not before.
    watch.tick(retriedAt + 4 * minute);
    await settle();
    expect(tester.runs).toHaveLength(1);
    watch.tick(retriedAt + 5 * minute + 1_000);
    await until(
      () => tester.runs.length,
      (count) => count === 2,
      'the second retry',
    );
    watch.tick(Date.now() + 15 * minute + 1_000);
    await until(
      () => tester.runs.length,
      (count) => count === 3,
      'the third retry',
    );
    // Three retries failed: the area's own run (every 2 hours) is next.
    watch.tick(Date.now() + 60 * minute);
    await settle();
    expect(tester.runs).toHaveLength(3);
  });

  it('stops retrying once the check answers, and never retries a sign-in the operator must fix (Behavior 13)', async () => {
    const { tester, watch } = await start();
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'connection refused' };
    await watch.run(HealthArea.Connections);
    tester.runs.length = 0;
    tester.next = { status: HealthStatus.Ok, latency_ms: 3, detail: null };
    watch.tick(Date.now() + 61_000);
    await until(
      () => tester.runs.length,
      (count) => count === 1,
      'the retry',
    );
    watch.tick(Date.now() + 6 * 60_000);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(tester.runs).toHaveLength(1);

    tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'authentication failed' };
    await watch.run(HealthArea.Connections);
    watch.tick(Date.now() + 61_000);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(tester.runs).toHaveLength(2);
  });

  it('waits with a retry while the operator’s own check runs (Behavior 13)', async () => {
    const { daemon, tester, watch, id } = await start();
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'connection refused' };
    await watch.run(HealthArea.Connections);
    tester.runs.length = 0;
    tester.delayMs = 400;
    const manual = api(daemon).post(`/connections/${id}/checks`);
    const sent = manual.then((response) => response);
    await until(
      async () => tester.runs.length,
      (count) => count === 1,
      "the operator's check",
    );
    watch.tick(Date.now() + 61_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(tester.runs).toHaveLength(1);
    await sent;
    // The operator's failed check moved the retries on; the one that waited still runs.
    await until(
      () => tester.runs.length,
      (count) => count === 2,
      'the retry after it',
    );
  });

  it('ends the retries of a Connection that is no longer checked (Behavior 13)', async () => {
    const { daemon, tester, watch, id } = await start();
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'connection refused' };
    await watch.run(HealthArea.Connections);
    await api(daemon).patch(`/connections/${id}`, { access: 'none' });
    await saved(daemon);
    tester.runs.length = 0;
    watch.tick(Date.now() + 61_000);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(tester.runs).toHaveLength(0);
  });

  it('runs the recheck after a sleep once a run that was going ends (Behavior 14)', async () => {
    const { tester, watch } = await start();
    tester.runs.length = 0;
    tester.delayMs = 300;
    const t0 = Date.now();
    watch.clock(t0);
    watch.clock(t0 + 120_000);
    const going = watch.run(HealthArea.Connections, t0 + 120_000);
    watch.tick(t0 + 181_000);
    await going;
    expect(tester.runs.length).toBe(1);
    watch.tick(t0 + 182_000);
    await until(
      () => tester.runs.length,
      (count) => count === 2,
      'the recheck after the run',
    );
  });

  it('starts the first scheduled run about 20 seconds after the daemon starts (Behavior 3)', async () => {
    const { daemon } = await start();
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    expect((await overview(daemon)).areas.connections.last_checked_at).toBeNull();
  }, 15_000);

  it('retries two at a time when many fail together (Behavior 15)', async () => {
    const { daemon, tester, watch } = await start();
    for (const name of ['pg-two', 'pg-three', 'pg-four']) {
      await api(daemon).post('/connections', { ...PG, name });
    }
    await saved(daemon);
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'MCP error -32001: Request timed out' };
    await watch.run(HealthArea.Connections);
    tester.runs.length = 0;
    tester.mostAtOnce = 0;
    tester.delayMs = 60;
    watch.tick(Date.now() + 61_000);
    await until(
      () => tester.runs.length,
      (count) => count === 4,
      'four retries',
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(tester.mostAtOnce).toBe(2);
  });

  it('holds checks while the Mac sleeps in dark wakes, and checks everything once it stays awake (Behavior 14)', async () => {
    const { tester, watch } = await start();
    await watch.run(HealthArea.Connections);
    tester.runs.length = 0;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
    const t0 = Date.now();
    const hours = (count: number) => count * 3_600_000;
    watch.clock(t0);
    watch.clock(t0 + 5_000);
    // The clock jumps: the Mac slept, and the area is due by then.
    const woke = t0 + hours(3);
    watch.clock(woke);
    watch.tick(woke + 5_000);
    await settle();
    expect(tester.runs).toHaveLength(0);
    // A dark wake: asleep again after a few seconds, so still nothing.
    watch.clock(woke + 5_000);
    const wokeAgain = woke + 120_000;
    watch.clock(wokeAgain);
    for (let at = wokeAgain + 5_000; at < wokeAgain + 60_000; at += 5_000) watch.clock(at);
    watch.tick(wokeAgain + 55_000);
    await settle();
    expect(tester.runs).toHaveLength(0);
    // Awake for a minute: every area runs once.
    watch.clock(wokeAgain + 60_000);
    watch.tick(wokeAgain + 61_000);
    await until(
      () => tester.runs.length,
      (count) => count === 1,
      'the check after waking',
    );
    watch.clock(wokeAgain + 65_000);
    watch.tick(wokeAgain + 66_000);
    await settle();
    expect(tester.runs).toHaveLength(1);
  });

  it('lists an MCP Server its Connector stands for once, as that Connector, and fails the Connector when it fails', async () => {
    const { daemon, probe, watch } = await start();
    const connected = async (id: string) => {
      await api(daemon).post(`/connectors/${id}/connect`, {});
      await until(
        async () => (await api(daemon).get('/connectors')).body.data.find((one: { id: string }) => one.id === id),
        (row) => row?.status === 'ok' && row.sign_in === null,
        `${id} connected`,
      );
    };
    await connected('github');
    await connected('shopify');
    await watch.run(HealthArea.Integrations);
    const servers = (read: Overview) => read.items.filter((one) => one.target === 'mcp_server').map((one) => one.id);
    expect(servers(await overview(daemon))).not.toContain('github');
    expect(servers(await overview(daemon))).not.toContain('shopify');

    // gh still signs in, but the server runs reach GitHub through stops answering.
    probe.set(daemon.home, 'github', { status: 'failed', error: 'github-mcp-server exited' });
    await watch.run(HealthArea.Integrations);
    await until(
      () => itemOf(daemon, 'github'),
      (item) => item?.status === 'fail',
      'the GitHub item failing',
    );
    const read = await overview(daemon);
    expect(read.items.find((one) => one.target === 'connector' && one.id === 'github')).toMatchObject({
      status: 'fail',
      detail: 'MCP Server github: operator@example.com: github-mcp-server exited',
    });
    expect(servers(read)).not.toContain('github');
    const failing = read.items.filter((one) => one.target !== 'connection' && ['fail', 'auth'].includes(one.status));
    expect(failing.map((one) => one.id)).toEqual(['github']);
  });
});

describe.skipIf(process.platform === 'win32')('automatic checks of Servers', () => {
  async function startServers() {
    const ssh = await fakeSsh();
    const daemon = await startAgentDaemon({
      modules: [
        ServersModule.forRoot({ ssh: { program: ssh.program } }),
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
        ConnectionsModule.forRoot({ tester: new FakeConnectionTester(), launchDir: LAUNCH_DIR }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
        HealthWatchModule.forRoot(),
      ],
    });
    running.push(daemon);
    const added = await api(daemon).post('/servers', { name: 'shop', address: 'shop.example.com' });
    return { ssh, daemon, server: added.body.data as Server, watch: daemon.app.get(HealthWatch) };
  }

  it('says once when a Server stops answering and once when it is back', async () => {
    const { ssh, daemon, server, watch } = await startServers();
    await api(daemon).post(`/servers/${server.id}/trust`, { fingerprint: server.seen_fingerprint });
    const { events, close } = await listen(daemon);
    expect((await overview(daemon)).areas.servers).toMatchObject({ interval: '30m' });

    await ssh.next('denied', 'denied');
    await watch.run(HealthArea.Servers);
    await watch.run(HealthArea.Servers);
    expect(await itemOf(daemon, server.id)).toMatchObject({ name: 'shop', target: 'server', status: 'auth' });
    await watch.run(HealthArea.Servers);
    await until(
      () => changes(events),
      (list) => list.length === 2,
      'the recovery',
    );
    expect(changes(events)).toMatchObject([
      { area: 'servers', target: 'server', id: server.id, name: 'shop', status: 'auth', recovered: false },
      { area: 'servers', target: 'server', id: server.id, name: 'shop', status: 'ok', recovered: true },
    ]);
    close();
  });

  it('keeps its own checks in the history, one that joined a check of the page too, and not the page’s', async () => {
    const { ssh, daemon, server, watch } = await startServers();
    await api(daemon).post(`/servers/${server.id}/trust`, { fingerprint: server.seen_fingerprint });
    const { events, close } = await listen(daemon);
    // The history keeps every one of these but a repeat within 30 seconds.
    const kept = () => events.filter((one) => one.event === 'connection.checked').length;
    const shown = () => events.filter((one) => one.event === 'server.checked').length;
    const seen = (count: number) => until(shown, (now) => now === count, 'the checks');
    const check = async () => (await api(daemon).post(`/servers/${server.id}/checks`)).status;
    expect(await check()).toBe(200);
    await seen(1);
    expect(kept()).toBe(0);

    const calls = (await ssh.calls()).length;
    await ssh.next('held');
    const page = check();
    await until(
      async () => (await ssh.calls()).length,
      (count) => count > calls,
      'the check of the page',
    );
    const watched = watch.run(HealthArea.Servers);
    await until(
      async () => (await overview(daemon)).areas.servers.checking,
      (checking) => checking !== null,
      'the watch to start',
    );
    await ssh.release();
    await Promise.all([page, watched]);
    expect((await ssh.calls()).length).toBe(calls + 1);
    await seen(2);
    await until(kept, (count) => count === 1, 'the check in the history');
    close();
  });

  it('says nothing about a Server that never answered, such as one whose fingerprint waits for Trust', async () => {
    const { daemon, server, watch } = await startServers();
    const { events, close } = await listen(daemon);
    await watch.run(HealthArea.Servers);
    expect(await itemOf(daemon, server.id)).toMatchObject({ status: 'off', failing_since: null });
    expect(changes(events)).toEqual([]);
    close();
  });
});
