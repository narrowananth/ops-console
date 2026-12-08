import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrAction, RunPurpose } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { ConnectionsModule } from '../src/connections/connections.module';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { DevtoolsModule } from '../src/devtools/devtools.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) {
    await until(
      async () => (await api(daemon).get('/sessions?limit=100')).body.data.map((s: { state: string }) => s.state),
      (states: string[]) => states.every((state) => state !== 'working' && state !== 'waiting_approval'),
      'runs to end',
    ).catch(() => {});
    await daemon.stop();
  }
});

async function start(): Promise<AgentDaemon> {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ConnectionsModule.forRoot({ tester: new FakeConnectionTester(), launchDir: '/opt/ops-console/app/launch' }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
      DevtoolsModule.forRoot(),
    ],
  });
  running.push(daemon);
  return daemon;
}

type Made = { id: string; name: string };

async function connect(daemon: AgentDaemon, body: Record<string, unknown>): Promise<Made> {
  const response = await api(daemon).post('/connections', body);
  expect(response.status).toBe(201);
  return response.body.data;
}

const MONGO = {
  name: 'mongo-shops',
  type: 'mongodb',
  config: { database: 'shops' },
  secret: 'mongodb://reader:s3cret@db.example.com/shops',
};
const PG = {
  name: 'pg-orders',
  type: 'postgres',
  config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
  secret: 'hunter2',
};
/** A Connection the operator switched off: Access Level none. */
const REDIS_OFF = {
  name: 'redis-off',
  type: 'redis',
  access: 'none',
  config: { host: '127.0.0.1', port: 6379, db_index: 0 },
};
const DATABASES = ['mongo-shops', 'pg-orders', 'redis-off'];

/** The Connection servers the run left out, as the SDK was told. */
const deniedDatabases = (daemon: AgentDaemon) =>
  (
    (daemon.sdk.calls.at(-1)?.options.settings as { deniedMcpServers?: { serverName: string }[] } | undefined)
      ?.deniedMcpServers ?? []
  )
    .map((server) => server.serverName)
    .filter((name) => DATABASES.includes(name))
    .sort();

const append = (daemon: AgentDaemon): string =>
  (daemon.sdk.calls.at(-1)?.options.systemPrompt as { append: string } | undefined)?.append ?? '';

const newSession = async (daemon: AgentDaemon, body: Record<string, unknown> = {}) => {
  const response = await api(daemon).post('/sessions', { kind: 'anonymous', access_mode: 'full', ...body });
  expect(response.status).toBe(201);
  return response.body.data as { id: string };
};

async function ask(daemon: AgentDaemon, sessionId: string, ...steps: Parameters<AgentDaemon['sdk']['script']>) {
  daemon.sdk.script(...steps);
  await api(daemon).post(`/sessions/${sessionId}/messages`, { text: 'look' });
  await until(
    async () => (await api(daemon).get(`/sessions/${sessionId}`)).body.data.state,
    (state) => state === 'idle' || state === 'failed',
    'the run to end',
  );
}

/** Imports a Repo with one commit on `main`; returns its id. */
async function importRepo(daemon: AgentDaemon): Promise<string> {
  const dir = path.join(await realpath(await tempDir('ops-console-git-')), 'orders-api');
  await mkdir(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: dir });
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  return (await api(daemon).post('/repos', { path: dir })).body.data.id as string;
}

describe('every run reaches every Connection with access', () => {
  it('starts every Connection but one with Access Level none, in a chat, a Verification, a Fix and a PR Session', async () => {
    const daemon = await start();
    await connect(daemon, MONGO);
    await connect(daemon, PG);
    await connect(daemon, REDIS_OFF);
    const runtime = daemon.app.get(AgentRuntime);

    const anonymous = await newSession(daemon);
    await ask(daemon, anonymous.id, { text: 'ok' });
    expect(deniedDatabases(daemon)).toEqual(['redis-off']);

    const repo = await importRepo(daemon);
    const inRepo = (await api(daemon).post('/sessions', { repo_id: repo, branch: 'main', access_mode: 'full' })).body
      .data.id as string;
    await ask(daemon, inRepo, { text: 'ok' });
    expect(deniedDatabases(daemon)).toEqual(['redis-off']);

    for (const purpose of [RunPurpose.Verify, RunPurpose.Fix]) {
      await runtime.runFor(anonymous.id, 'job', null, { purpose }).finished;
      expect(deniedDatabases(daemon), purpose).toEqual(['redis-off']);
    }

    const review = (await api(daemon).post('/sessions', { repo_id: repo, branch: 'main', access_mode: 'full' })).body
      .data.id as string;
    daemon.app
      .get<Store>(STORE)
      .write((tx) => tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, review)).run());
    await ask(daemon, review, { text: 'ok' });
    expect(deniedDatabases(daemon)).toEqual(['redis-off']);
  });

  it('keeps no scope on a Session: it shows no connection_ids, and a PATCH with one is refused', async () => {
    const daemon = await start();
    const pg = await connect(daemon, PG);
    const session = await newSession(daemon);
    const read = (await api(daemon).get(`/sessions/${session.id}`)).body.data as Record<string, unknown>;
    expect(read).not.toHaveProperty('connection_ids');
    const patched = await api(daemon).patch(`/sessions/${session.id}`, { connection_ids: [pg.id] });
    expect([patched.status, patched.body.error.code]).toEqual([400, 'validation_failed']);
  });

  it('applies a changed Access Level to the next run', async () => {
    const daemon = await start();
    const pg = await connect(daemon, PG);
    const session = await newSession(daemon);
    await ask(daemon, session.id, { text: 'one' });
    expect(deniedDatabases(daemon)).toEqual([]);
    await api(daemon).patch(`/connections/${pg.id}`, { access: 'none' });
    await ask(daemon, session.id, { text: 'two' });
    expect(deniedDatabases(daemon)).toEqual(['pg-orders']);
  });

  it('tells a chat every Connection it has, with its Access Level, and leaves out one with Access Level none', async () => {
    const daemon = await start();
    await connect(daemon, MONGO);
    await connect(daemon, { ...PG, access: 'write' });
    await connect(daemon, REDIS_OFF);
    const session = await newSession(daemon);
    await ask(daemon, session.id, { text: 'one' });
    expect(append(daemon)).toContain('mongo-shops (read-only), pg-orders (read-write)');
    expect(append(daemon)).not.toContain('redis-off');
    expect(append(daemon)).toContain('ops-result');
  });

  it('tells the agent the Realtime Database address of a Firebase Connection, or that none is set', async () => {
    const daemon = await start();
    // A made-up key: the fields Firebase reads, no real private key.
    const secret = JSON.stringify({
      type: 'service_account',
      project_id: 'shop-123',
      client_email: 'reader@shop-123.iam.gserviceaccount.example.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----\n',
    });
    const base = { type: 'firebase', secret };
    await connect(daemon, {
      ...base,
      name: 'shop-fb',
      config: {
        project_id: 'shop-123',
        services: ['realtime_database'],
        database_url: 'https://shop-test-db.firebaseio.com',
      },
    });
    await connect(daemon, {
      ...base,
      name: 'shop-fb-bare',
      config: { project_id: 'shop-123', services: ['realtime_database'] },
    });
    const session = await newSession(daemon);
    await ask(daemon, session.id, { text: 'one' });
    expect(append(daemon)).toContain('always pass databaseUrl');
    expect(append(daemon)).toContain('shop-fb: https://shop-test-db.firebaseio.com');
    expect(append(daemon)).toContain('shop-fb-bare: none set, so ask the operator for it');
  });
});

describe('queries', () => {
  it('logs a query before it runs and names the Connection and its Access Level in a step', async () => {
    const daemon = await start();
    await connect(daemon, MONGO);
    const session = await newSession(daemon);
    const listener = await listen(daemon);
    await ask(
      daemon,
      session.id,
      { tool: 'mcp__mongo-shops__find', input: { collection: 'shops', filter: { domain: 'acme' } } },
      { text: 'Found it.' },
    );
    const rows = (await api(daemon).get(`/action-log?session_id=${session.id}`)).body.data;
    expect(rows.map((row: Record<string, unknown>) => [row.kind, row.target, row.outcome])).toEqual([
      ['query', 'mongo-shops', 'ok'],
    ]);
    const logged = listener.events.filter((event) => event.event === 'action.logged');
    expect(logged[0]?.data).toMatchObject({ kind: 'query', target: 'mongo-shops', outcome: 'pending' });
    const steps = listener.events.flatMap((event) =>
      event.event === 'session.output' && event.data.part.kind === 'step' ? [event.data.part.text] : [],
    );
    listener.close();
    expect(steps).toContain('mongo-shops (read-only): find');
    const read = (await api(daemon).get(`/sessions/${session.id}/messages`)).body.data;
    expect(JSON.stringify(read)).toContain('mongo-shops (read-only): find');
  });

  it('reports a Connection that is down, and not one with Access Level none', async () => {
    const daemon = await start();
    await connect(daemon, PG);
    await connect(daemon, REDIS_OFF);
    daemon.sdk.mcpServers = [
      { name: 'pg-orders', status: 'failed' },
      { name: 'redis-off', status: 'failed' },
    ];
    const session = await newSession(daemon);
    const listener = await listen(daemon);
    await ask(daemon, session.id, { text: 'Fine.' });
    const steps = listener.events.flatMap((event) =>
      event.event === 'session.output' && event.data.part.kind === 'step' ? [event.data.part.text] : [],
    );
    listener.close();
    expect([...new Set(steps)]).toEqual(['pg-orders (read-only): is down, skipped']);
  });

  it('runs a write on a Connection with Access Level write at once, in full mode', async () => {
    const daemon = await start();
    await connect(daemon, { ...MONGO, access: 'write' });
    const session = await newSession(daemon);
    const call = {
      tool: 'mcp__mongo-shops__update-many',
      input: { collection: 'shops', update: { $set: { plan: 'pro' } } },
    };
    daemon.sdk.script(call);
    await api(daemon).post(`/sessions/${session.id}/messages`, { text: 'change it' });
    await until(
      async () => daemon.sdk.ran,
      (ran) => ran.length === 1,
      'the write to run',
    );
    expect(daemon.sdk.ran).toEqual([call]);
    expect((await api(daemon).get('/approvals')).body.data).toEqual([]);
  });
});
