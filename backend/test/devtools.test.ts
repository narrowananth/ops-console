import { AccessMode, SessionKind } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionScopes } from '../src/agent/connection-scopes';
import { SessionsService } from '../src/agent/sessions.service';
import { ConnectionsModule } from '../src/connections/connections.module';
import { actionLog } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { DevtoolsModule } from '../src/devtools/devtools.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { type AgentDaemon, api, gate, listen, startAgentDaemon, until } from './agent-fixtures';
import type { Step } from './fakes/agent-sdk';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeProbe } from './fakes/probe';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) {
    // Runs write their end to the store; a daemon that stops first leaves them writing to a closed one.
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
      ConnectionsModule.forRoot({ tester: new FakeConnectionTester(), launchDir: '/opt/ops-console/app/launch' }),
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

const MONGO_PROD = {
  name: 'mongo-prod',
  type: 'mongodb',
  env: 'prod',
  config: { database: 'shops' },
  secret: 'mongodb://reader:s3cret@db.example.com/shops',
};
const PG_STAGING = {
  name: 'pg-staging',
  type: 'postgres',
  env: 'staging',
  config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
  secret: 'hunter2',
};
const REDIS_LOCAL = {
  name: 'redis-local',
  type: 'redis',
  env: 'local',
  config: { host: '127.0.0.1', port: 6379, db_index: 0 },
};

/** The servers the run left out, as the SDK was told. */
const denied = (daemon: AgentDaemon, call = -1) =>
  (
    daemon.sdk.calls.at(call)?.options.settings as { deniedMcpServers?: { serverName: string }[] } | undefined
  )?.deniedMcpServers
    ?.map((server) => server.serverName)
    .sort();

/** An earlier Dev tools Session: none can be made any more, so the row and its scope are written directly. */
const newSession = async (daemon: AgentDaemon, body: { connection_ids?: string[] } = {}) => {
  const row = daemon.app.get(SessionsService).create({ kind: SessionKind.Devtools, access_mode: AccessMode.Full });
  daemon.app.get(ConnectionScopes).set(row.id, body.connection_ids ?? []);
  const response = await api(daemon).get(`/sessions/${row.id}`);
  expect(response.status).toBe(200);
  return response.body.data as { id: string; connection_ids: string[] };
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

describe('servers outside Dev tools', () => {
  it('a chat in another Session starts none of the Connections, so its run does not wait for their servers', async () => {
    const daemon = await startAgentDaemon({
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
        ConnectionsModule.forRoot({ tester: new FakeConnectionTester(), launchDir: '/opt/ops-console/app/launch' }),
      ],
    });
    running.push(daemon);
    await connect(daemon, MONGO_PROD);
    await connect(daemon, PG_STAGING);
    await ask(daemon, daemon.createSession(), { text: 'ok' });
    expect(denied(daemon)).toEqual(['mongo-prod', 'pg-staging']);
  });
});

describe('scope', () => {
  it('stores the scope on the Session; an empty scope leaves every Connection with access in reach', async () => {
    const daemon = await start();
    const mongo = await connect(daemon, MONGO_PROD);
    await connect(daemon, PG_STAGING);
    const all = await newSession(daemon);
    expect(all.connection_ids).toEqual([]);
    await ask(daemon, all.id, { text: 'ok' });
    expect(denied(daemon)).toEqual([]);

    const one = await newSession(daemon, { connection_ids: [mongo.id] });
    expect(one.connection_ids).toEqual([mongo.id]);
    expect((await api(daemon).get(`/sessions/${one.id}`)).body.data.connection_ids).toEqual([mongo.id]);
    await ask(daemon, one.id, { text: 'ok' });
    expect(denied(daemon)).toEqual(['pg-staging']);
  });

  it('sends session.updated when only the scope changes, so every open page redraws it', async () => {
    const daemon = await start();
    const mongo = await connect(daemon, MONGO_PROD);
    const made = await newSession(daemon);
    const listener = await listen(daemon);
    const patched = await api(daemon).patch(`/sessions/${made.id}`, { connection_ids: [mongo.id] });
    expect(patched.body.data.connection_ids).toEqual([mongo.id]);
    await until(
      () => listener.events,
      (events) => events.some((event) => event.event === 'session.updated' && event.data.session_id === made.id),
      'session.updated for the scope change',
    );
  });

  it('refuses a scope that names a Connection with Access Level none', async () => {
    const daemon = await start();
    const redis = await connect(daemon, { ...REDIS_LOCAL, access: 'none' });
    const mongo = await connect(daemon, MONGO_PROD);
    const made = await newSession(daemon, { connection_ids: [mongo.id] });
    const patched = await api(daemon).patch(`/sessions/${made.id}`, { connection_ids: [redis.id] });
    expect([patched.status, patched.body.error.code]).toEqual([409, 'connection_no_access']);
    expect((await api(daemon).get(`/sessions/${made.id}`)).body.data.connection_ids).toEqual([mongo.id]);
    expect((await api(daemon).get('/sessions?kind=devtools')).body.data).toHaveLength(1);
  });

  it('applies a changed scope, or a changed Access Level, to the next run', async () => {
    const daemon = await start();
    const mongo = await connect(daemon, MONGO_PROD);
    const pg = await connect(daemon, PG_STAGING);
    const session = await newSession(daemon, { connection_ids: [mongo.id] });
    await ask(daemon, session.id, { text: 'one' });
    expect(denied(daemon)).toEqual(['pg-staging']);

    const patched = await api(daemon).patch(`/sessions/${session.id}`, { connection_ids: [pg.id] });
    expect(patched.body.data.connection_ids).toEqual([pg.id]);
    await ask(daemon, session.id, { text: 'two' });
    expect(denied(daemon)).toEqual(['mongo-prod']);

    // `none` takes the Connection out of every scope, and its server is left out too.
    await api(daemon).patch(`/connections/${pg.id}`, { access: 'none' });
    expect((await api(daemon).get(`/sessions/${session.id}`)).body.data.connection_ids).toEqual([]);
    await ask(daemon, session.id, { text: 'three' });
    expect(denied(daemon)).toEqual(['pg-staging']);
  });

  it('drops a deleted Connection from every scope and keeps the Session', async () => {
    const daemon = await start();
    const mongo = await connect(daemon, MONGO_PROD);
    const pg = await connect(daemon, PG_STAGING);
    const session = await newSession(daemon, { connection_ids: [mongo.id, pg.id] });
    expect((await api(daemon).delete(`/connections/${mongo.id}`)).status).toBe(204);
    const kept = (await api(daemon).get(`/sessions/${session.id}`)).body.data;
    expect(kept.connection_ids).toEqual([pg.id]);
  });

  it('makes no new Dev tools Session, and keeps connection_ids off other kinds', async () => {
    const daemon = await start();
    const mongo = await connect(daemon, MONGO_PROD);
    const created = await api(daemon).post('/sessions', { kind: 'devtools', connection_ids: [mongo.id] });
    expect([created.status, created.body.error.code]).toEqual([400, 'validation_failed']);
    expect((await api(daemon).get('/sessions?kind=devtools')).body.data).toEqual([]);
    expect((await api(daemon).post('/sessions', { kind: 'pr_review' })).body.error.code).toBe('validation_failed');
    expect((await api(daemon).post('/sessions', { kind: 'nope' })).body.error.code).toBe('validation_failed');
    const repoSession = daemon.createSession();
    expect((await api(daemon).patch(`/sessions/${repoSession}`, { connection_ids: [] })).body.error.code).toBe(
      'validation_failed',
    );
  });

  it('runs two Sessions side by side', async () => {
    const daemon = await start();
    await connect(daemon, PG_STAGING);
    const [a, b] = [await newSession(daemon), await newSession(daemon)];
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise }, { text: 'a' });
    daemon.sdk.script({ text: 'b' });
    expect((await api(daemon).post(`/sessions/${a.id}/messages`, { text: 'one' })).status).toBe(202);
    // The fake SDK hands out scripts in the order runs reach it: a's run takes the held one.
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      "a's run",
    );
    expect((await api(daemon).post(`/sessions/${b.id}/messages`, { text: 'two' })).status).toBe(202);
    await until(
      async () => (await api(daemon).get(`/sessions/${b.id}`)).body.data.state,
      (state) => state === 'idle',
    );
    expect((await api(daemon).get(`/sessions/${a.id}`)).body.data.state).toBe('working');
    hold.open();
  });
});

describe('queries', () => {
  it('writes the Action Log row with the Connection and is_prod before the call, and names the Connection in a step', async () => {
    const daemon = await start();
    const mongo = await connect(daemon, MONGO_PROD);
    const pg = await connect(daemon, PG_STAGING);
    const session = await newSession(daemon);
    const listener = await listen(daemon);
    await ask(
      daemon,
      session.id,
      { tool: 'mcp__mongo-prod__find', input: { collection: 'shops', filter: { domain: 'acme' } } },
      { tool: 'mcp__pg-staging__execute_sql', input: { sql: 'select * from reservations limit 5' } },
      { text: 'Found it.' },
    );
    const rows = (await api(daemon).get(`/action-log?session_id=${session.id}`)).body.data.reverse();
    expect(rows.map((row: Record<string, unknown>) => [row.kind, row.target, row.is_prod, row.outcome])).toEqual([
      ['query', 'mongo-prod', true, 'ok'],
      ['query', 'pg-staging', false, 'ok'],
    ]);
    const stored = daemon.app.get<Store>(STORE).db.select().from(actionLog).all();
    expect(stored.map((row) => row.connectionId).sort()).toEqual([mongo.id, pg.id].sort());
    const messages = (await api(daemon).get(`/sessions/${session.id}/messages`)).body.data;
    const steps = messages.flatMap((message: { parts: { kind: string; text: string }[] }) =>
      message.parts.filter((part) => part.kind === 'step').map((part) => part.text),
    );
    expect(steps).toEqual(['mongo-prod (read-only): find', 'pg-staging (read-only): execute_sql']);
    const streamed = listener.events.flatMap((event) =>
      event.event === 'session.output' && event.data.part.kind === 'step' ? [event.data.part.text] : [],
    );
    expect(streamed).toContain('mongo-prod (read-only): find');
    // The row is written before the result: it is the first `action.logged` for the call.
    const logged = listener.events.filter((event) => event.event === 'action.logged');
    expect(logged[0]?.data).toMatchObject({ kind: 'query', target: 'mongo-prod', is_prod: true, outcome: 'pending' });
    listener.close();
  });

  it('reports a Connection whose server is down or needs a login, and goes on with the others', async () => {
    const daemon = await start();
    await connect(daemon, MONGO_PROD);
    await connect(daemon, PG_STAGING);
    await connect(daemon, { ...PG_STAGING, name: 'pg-down', env: 'dev' });
    daemon.sdk.mcpServers = [
      { name: 'mongo-prod', status: 'needs-auth' },
      { name: 'pg-staging', status: 'connected' },
      { name: 'pg-down', status: 'failed' },
      { name: 'atlassian', status: 'failed' },
    ];
    const session = await newSession(daemon);
    const listener = await listen(daemon);
    await ask(
      daemon,
      session.id,
      { tool: 'mcp__pg-staging__execute_sql', input: { sql: 'select 1' } },
      { text: 'Answer.' },
    );
    // The note rides the streamed message; the finished transcript is Claude Code's own and has no place for it.
    const steps = listener.events.flatMap((event) =>
      event.event === 'session.output' && event.data.part.kind === 'step' ? [event.data.part.text] : [],
    );
    listener.close();
    expect([...new Set(steps)]).toEqual([
      'mongo-prod (read-only): needs a login, skipped',
      'pg-down (read-only): is down, skipped',
      'pg-staging (read-only): execute_sql',
    ]);
    expect((await api(daemon).get(`/sessions/${session.id}`)).body.data.state).toBe('idle');
  });

  it('does not report a server the scope left out', async () => {
    const daemon = await start();
    const pg = await connect(daemon, PG_STAGING);
    await connect(daemon, REDIS_LOCAL);
    daemon.sdk.mcpServers = [{ name: 'redis-local', status: 'failed' }];
    const session = await newSession(daemon, { connection_ids: [pg.id] });
    await ask(daemon, session.id, { text: 'Fine.' });
    const messages = (await api(daemon).get(`/sessions/${session.id}/messages`)).body.data;
    expect(JSON.stringify(messages)).not.toContain('redis-local');
  });
});

describe('PROD writes', () => {
  const update: Step = {
    tool: 'mcp__mongo-prod__update-many',
    input: { collection: 'shops', update: { $set: { plan: 'pro' } } },
  };

  async function writeAttempt(access: 'read' | 'write', step: Step = update) {
    const daemon = await start();
    // The operator may set Access Level write on a PROD Connection when adding it.
    await connect(daemon, { ...MONGO_PROD, access });
    const session = await newSession(daemon);
    await ask(
      daemon,
      session.id,
      access === 'read' && 'tool' in step ? { ...step, fails: 'server is read-only' } : step,
    );
    return {
      daemon,
      rows: (await api(daemon).get(`/action-log?session_id=${session.id}`)).body.data,
      approvals: (await api(daemon).get('/approvals')).body.data,
    };
  }

  it('runs a write on a PROD Connection with Access Level write at once, with no Approval, and logs it as PROD', async () => {
    const { daemon, rows, approvals } = await writeAttempt('write');
    expect(approvals).toEqual([]);
    expect(rows.map((row: Record<string, unknown>) => [row.target, row.is_prod, row.outcome])).toEqual([
      ['mongo-prod', true, 'ok'],
    ]);
    expect(daemon.sdk.ran.map((call) => call.tool)).toEqual(['mcp__mongo-prod__update-many']);
  });

  it('asks nothing for a PROD read', async () => {
    const { approvals, rows } = await writeAttempt('write', {
      tool: 'mcp__mongo-prod__find',
      input: { collection: 'shops' },
    });
    expect(approvals).toEqual([]);
    expect(rows.map((row: Record<string, unknown>) => [row.is_prod, row.outcome])).toEqual([[true, 'ok']]);
  });

  it('leaves a write on a read-only Connection to its server, which refuses it, and logs it failed', async () => {
    const { approvals, rows } = await writeAttempt('read');
    expect(approvals).toEqual([]);
    expect(rows.map((row: Record<string, unknown>) => [row.outcome, row.error_message])).toEqual([
      ['failed', expect.stringContaining('read-only')],
    ]);
  });
});

describe('results and comparisons', () => {
  const fence = (lang: string, body: unknown) =>
    `\`\`\`${lang}\n${typeof body === 'string' ? body : JSON.stringify(body)}\n\`\`\``;
  type PartOf = { kind: string } & Record<string, unknown>;
  const partsOf = (messages: { role: string; parts: PartOf[] }[]) =>
    messages.filter((message) => message.role === 'agent').flatMap((message) => message.parts);

  it('tells a Dev tools run how to hand over Results and a Comparison', async () => {
    const daemon = await start();
    await connect(daemon, PG_STAGING);
    const session = await newSession(daemon);
    await ask(daemon, session.id, { text: 'ok' });
    const prompt = daemon.sdk.calls.at(-1)?.options.systemPrompt;
    expect(prompt).toMatchObject({ type: 'preset', preset: 'claude_code' });
    expect((prompt as { append: string }).append).toMatch(/ops-result[\s\S]*ops-compare/);
  });

  it('runs with none of the Session message lines, and has no Trigger of its own', async () => {
    const daemon = await start();
    const http = api(daemon);
    const session = await newSession(daemon);
    await ask(daemon, session.id, { text: 'ok' });
    const append = (daemon.sdk.calls.at(-1)?.options.systemPrompt as { append: string } | undefined)?.append ?? '';
    expect(append).not.toContain("Understand the operator's request");
    expect(append).toContain('Console safety rules');
    expect((await http.patch('/triggers/devtools_ask', {})).status).toBe(404);
  });

  it('draws each Result and the Comparison, live and on read-back, and keeps a block it cannot read as code', async () => {
    const daemon = await start();
    await connect(daemon, PG_STAGING);
    await connect(daemon, MONGO_PROD);
    const session = await newSession(daemon);
    const listener = await listen(daemon);
    const many = Array.from({ length: 60 }, (_, index) => [index, 'x'.repeat(300)]);
    const text = [
      'Asking pg-staging and mongo-prod.',
      fence('ops-result', {
        connection: 'pg-staging',
        query: 'select id, note from shops',
        columns: ['id', 'note'],
        rows: many,
        total: 60,
        ms: 12,
      }),
      fence('ops-result', { connection: 'mongo-prod', columns: ['shop', 'plan'], rows: [['acme', { tier: 2 }]] }),
      fence('ops-compare', {
        key: 'shop_domain',
        value: 'acme.example.com',
        connections: ['pg-staging', 'mongo-prod'],
        rows: [
          { field: 'plan', values: ['pro', 'growth'] },
          { field: 'status', values: ['active', 'active '] },
          { field: 'region', values: [null, 'eu'] },
        ],
      }),
      fence('ops-result', '{"connection": "pg-staging", oops'),
      '61 rows across 2 of 2 Connections.',
    ].join('\n');
    await ask(daemon, session.id, { text });

    const read = partsOf((await api(daemon).get(`/sessions/${session.id}/messages`)).body.data);
    expect(read.map((part) => part.kind)).toEqual(['text', 'result', 'result', 'comparison', 'code', 'text']);
    const [, pg, mongo, comparison, broken] = read;
    expect(pg).toMatchObject({ connection: 'pg-staging', query: 'select id, note from shops', total: 60, ms: 12 });
    const pgRows = pg?.rows as unknown[][] | undefined;
    expect(pgRows?.length).toBe(50);
    expect(pgRows?.[0]).toEqual([0, 'x'.repeat(200)]);
    expect(mongo).toMatchObject({ query: null, total: null, ms: null, rows: [['acme', '{"tier":2}']] });
    expect(comparison).toMatchObject({
      key: 'shop_domain',
      value: 'acme.example.com',
      rows: [
        { field: 'plan', values: ['pro', 'growth'], differs: true },
        { field: 'status', values: ['active', 'active '], differs: false },
        { field: 'region', values: [null, 'eu'], differs: false },
      ],
    });
    expect(broken).toEqual({ kind: 'code', lang: 'ops-result', text: '{"connection": "pg-staging", oops' });

    const streamed = listener.events.flatMap((event) =>
      event.event === 'session.output' && ['result', 'comparison'].includes(event.data.part.kind)
        ? [event.data.part]
        : [],
    );
    listener.close();
    expect(streamed).toEqual([pg, mongo, comparison]);
  });
});
