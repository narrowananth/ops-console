import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Inject, Injectable, Module } from '@nestjs/common';
import { MilestoneKind, type PairedDevice, Scope, SessionKind, type WsEvent } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionKinds } from '../src/agent/session-kinds';
import { SessionsService } from '../src/agent/sessions.service';
import { WsHub } from '../src/common/ws-hub';
import { McpClientsModule } from '../src/mcp-clients/mcp-clients.module';
import { redirectAllowed } from '../src/mcp-clients/mcp-routes';
import { MILESTONES_KEPT, Milestones } from '../src/mcp-clients/milestones';
import { type AgentDaemon, api, startAgentDaemon, until, WORKING_DIR } from './agent-fixtures';
import { freePort } from './helpers';

/** Sessions with a folder of their own, so `start_session` has something to make without a Repo. */
@Injectable()
class AnonymousKindFixture {
  constructor(@Inject(SessionKinds) kinds: SessionKinds, @Inject(SessionsService) sessions: SessionsService) {
    kinds.register(SessionKind.Anonymous, {
      workingDir: () => WORKING_DIR,
      acceptsMessages: true,
      create: () => sessions.view(sessions.create({ kind: SessionKind.Anonymous })),
    });
  }
}

@Module({ providers: [AnonymousKindFixture] })
class AnonymousKindFixtureModule {}

const running: AgentDaemon[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(policy?: object, dataDir?: string): Promise<AgentDaemon> {
  const daemon = await startAgentDaemon({
    modules: [McpClientsModule.forRoot(), { module: AnonymousKindFixtureModule }],
    ...(policy === undefined ? {} : { policy }),
    ...(dataDir === undefined ? {} : { dataDir }),
  });
  running.push(daemon);
  return daemon;
}

async function connect(url: string, token: string, path = '/mcp'): Promise<Client> {
  const client = new Client({ name: 'test client', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(path, url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  clients.push(client);
  return client;
}

const json = (result: unknown) => {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return JSON.parse(content[0]?.text ?? 'null');
};

const errorText = (result: unknown) => {
  const typed = result as { isError?: boolean; content: { text: string }[] };
  expect(typed.isError).toBe(true);
  return typed.content[0]?.text ?? '';
};

/** The whole OAuth sign-in a client such as Claude Desktop runs, with the operator's Allow on the approval page. */
async function signIn(daemon: AgentDaemon, redirect = 'http://127.0.0.1:53682/callback') {
  const registered = await request(daemon.url)
    .post('/oauth/register')
    .send({ client_name: 'Claude Desktop', redirect_uris: [redirect] });
  expect(registered.status).toBe(201);
  const clientId: string = registered.body.client_id;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorized = await request(daemon.url).get('/oauth/authorize').query({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
  });
  expect(authorized.status).toBe(302);
  const requestId = String(authorized.headers.location).replace('/mcp-authorize/', '');
  const shown = await api(daemon).get(`/mcp-clients/requests/${requestId}`);
  expect(shown.body.data).toMatchObject({ client_name: 'Claude Desktop', redirect_uri: redirect });
  const allowed = await api(daemon).post(`/mcp-clients/requests/${requestId}/approve`);
  const back = new URL(allowed.body.data.redirect_url);
  expect(back.searchParams.get('state')).toBe('xyz');
  const code = back.searchParams.get('code') ?? '';
  const tokens = await request(daemon.url).post('/oauth/token').type('form').send({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirect,
    code_verifier: verifier,
  });
  expect(tokens.status).toBe(200);
  return { clientId, code, verifier, tokens: tokens.body as { access_token: string; refresh_token: string } };
}

describe('MCP endpoint and OAuth sign-in', () => {
  it('signs a client in with the operator’s Allow and serves the six tools', async () => {
    const daemon = await start();
    const anonymous = await request(daemon.url).post('/mcp').send({});
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['www-authenticate']).toContain(
      `resource_metadata="${daemon.url}/.well-known/oauth-protected-resource"`,
    );
    const resource = await request(daemon.url).get('/.well-known/oauth-protected-resource');
    expect(resource.body).toMatchObject({ resource: `${daemon.url}/mcp`, authorization_servers: [daemon.url] });
    const server = await request(daemon.url).get('/.well-known/oauth-authorization-server');
    expect(server.body).toMatchObject({ issuer: daemon.url, code_challenge_methods_supported: ['S256'] });
    // The session token is the console's own, not an MCP credential.
    expect((await request(daemon.url).post('/mcp').set(daemon.auth).send({})).status).toBe(401);

    const { clientId, code, verifier, tokens } = await signIn(daemon);
    const reused = await request(daemon.url).post('/oauth/token').type('form').send({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      code_verifier: verifier,
    });
    expect(reused.body.error).toBe('invalid_grant');

    const sessionId = daemon.createSession();
    const client = await connect(daemon.url, tokens.access_token);
    const listed = await client.listTools();
    expect(listed.tools.map((one) => one.name).sort()).toEqual([
      'get_milestones',
      'list_sessions',
      'read_session',
      'send_message',
      'start_session',
      'tool_search',
    ]);
    const sessions = json(await client.callTool({ name: 'list_sessions', arguments: {} }));
    expect(sessions.sessions).toEqual([expect.objectContaining({ id: sessionId, state: 'idle' })]);

    const shown = await api(daemon).get('/mcp-clients');
    expect(shown.body.data).toEqual([
      expect.objectContaining({ id: clientId, kind: 'oauth', redirect_host: '127.0.0.1:53682' }),
    ]);
    expect(shown.body.meta).toMatchObject({ url: `http://127.0.0.1:${daemon.port}/mcp`, allowed: true });

    const refreshed = await request(daemon.url).post('/oauth/token').type('form').send({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    expect(
      (
        await request(daemon.url)
          .post('/mcp')
          .set({ Authorization: `Bearer ${tokens.access_token}` })
          .send({})
      ).status,
    ).toBe(401);

    expect((await api(daemon).delete(`/mcp-clients/${clientId}`)).status).toBe(204);
    const after = await request(daemon.url)
      .post('/mcp')
      .set({ Authorization: `Bearer ${refreshed.body.access_token}` })
      .send({});
    expect(after.status).toBe(401);
    const log = await api(daemon).get('/action-log?kind=access');
    const commands = (log.body.data as { command: string }[]).map((row) => row.command).join('\n');
    expect(commands).toContain('allow MCP client Claude Desktop');
    expect(commands).toContain('revoke MCP client Claude Desktop');
  });

  it('sends the browser back with access_denied on Deny, and takes only safe redirect addresses', async () => {
    const daemon = await start();
    const bad = await request(daemon.url)
      .post('/oauth/register')
      .send({ client_name: 'Bad', redirect_uris: ['http://example.com/cb'] });
    expect(bad.body.error).toBe('invalid_redirect_uri');
    const registered = await request(daemon.url)
      .post('/oauth/register')
      .send({ client_name: 'Cursor', redirect_uris: ['cursor-no://cb', 'https://example.com/cb'] });
    expect(registered.status).toBe(400);
    const ok = await request(daemon.url)
      .post('/oauth/register')
      .send({ client_name: 'Cursor', redirect_uris: ['https://example.com/cb'] });
    const authorized = await request(daemon.url)
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: ok.body.client_id,
        code_challenge: 'a'.repeat(43),
        code_challenge_method: 'S256',
        state: 's1',
      });
    const id = String(authorized.headers.location).replace('/mcp-authorize/', '');
    const denied = await api(daemon).post(`/mcp-clients/requests/${id}/deny`);
    const back = new URL(denied.body.data.redirect_url);
    expect(back.origin + back.pathname).toBe('https://example.com/cb');
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('s1');
    expect((await api(daemon).get(`/mcp-clients/requests/${id}`)).status).toBe(404);
    // A client the operator never allowed is not listed.
    expect((await api(daemon).get('/mcp-clients')).body.data).toEqual([]);
  });

  it('starts a Session and messages it with a Client token, and reports its run in the Milestone feed', async () => {
    const daemon = await start();
    const made = await api(daemon).post('/mcp-clients/tokens', { name: 'CI script' });
    expect(made.status).toBe(201);
    expect(made.body.data.client).toMatchObject({ name: 'CI script', kind: 'token', redirect_host: null });

    const client = await connect(daemon.url, made.body.data.token, '/mcp?tools=deferred');
    expect((await client.listTools()).tools.map((one) => one.name)).toEqual(['tool_search']);
    const found = json(await client.callTool({ name: 'tool_search', arguments: { query: 'start a session' } }));
    expect(found.tools[0]).toMatchObject({ name: 'start_session' });
    expect(found.tools[0].input_schema.required).toEqual(['text']);

    daemon.sdk.script({ text: 'Started.' });
    const started = json(await client.callTool({ name: 'start_session', arguments: { text: 'Look at the logs' } }));
    await until(
      async () => (await api(daemon).get(`/sessions/${started.session_id}`)).body.data.state,
      (state) => state === 'idle',
      'the first run to end',
    );
    const milestones = json(await client.callTool({ name: 'get_milestones', arguments: {} }));
    expect(milestones.milestones).toEqual([
      expect.objectContaining({ kind: 'ended', session_id: started.session_id, detail: 'done' }),
    ]);

    daemon.sdk.script({ text: 'Second answer.' });
    json(
      await client.callTool({ name: 'send_message', arguments: { session_id: started.session_id, text: 'And now?' } }),
    );
    const next = await until(
      async () => json(await client.callTool({ name: 'get_milestones', arguments: { after: milestones.next_cursor } })),
      (page) => page.milestones.length > 0,
      'the second Milestone',
    );
    expect(next.reset).toBe(false);
    const read = json(await client.callTool({ name: 'read_session', arguments: { session_id: started.session_id } }));
    const texts = (read.items as { text: string }[]).map((item) => item.text);
    expect(texts).toEqual(expect.arrayContaining(['Look at the logs', 'Started.', 'And now?', 'Second answer.']));

    const page = await api(daemon).get(`/milestones?after=${encodeURIComponent(milestones.next_cursor)}`);
    expect(page.body.data).toHaveLength(1);
    const bad = errorText(
      await client.callTool({ name: 'send_message', arguments: { session_id: 'nope', text: 'x' } }),
    );
    expect(bad.length).toBeGreaterThan(0);
  });

  it('closes everything when the Managed policy turns outside MCP clients off', async () => {
    const daemon = await start({ schemaVersion: 1, organization: 'Example Corp', limits: { mcpClients: false } });
    for (const path of ['/mcp', '/oauth/register', '/oauth/token']) {
      const refused = await request(daemon.url).post(path).send({});
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('policy_denied');
    }
    expect((await request(daemon.url).get('/.well-known/oauth-authorization-server')).status).toBe(403);
    const listed = await api(daemon).get('/mcp-clients');
    expect(listed.body.meta).toMatchObject({ allowed: false, message: expect.stringContaining('Example Corp') });
    expect((await api(daemon).post('/mcp-clients/tokens', { name: 'x' })).body.error.code).toBe('policy_denied');
  });

  it('ends every sign-in when the daemon starts with the policy off, and they stay ended after', async () => {
    const first = await start();
    const made = await api(first).post('/mcp-clients/tokens', { name: 'CI script' });
    await signIn(first);
    expect((await api(first).get('/mcp-clients')).body.data).toHaveLength(2);
    await first.stop();
    running.splice(running.indexOf(first), 1);

    const managed = await start(
      { schemaVersion: 1, organization: 'Example Corp', limits: { mcpClients: false } },
      first.dataDir,
    );
    expect((await api(managed).get('/mcp-clients')).body.data).toEqual([]);
    await managed.stop();
    running.splice(running.indexOf(managed), 1);

    const reopened = await start(undefined, first.dataDir);
    expect((await api(reopened).get('/mcp-clients')).body.data).toEqual([]);
    const refused = await request(reopened.url)
      .post('/mcp')
      .set({ Authorization: `Bearer ${made.body.data.token}` })
      .send({});
    expect(refused.status).toBe(401);
  });

  it('takes a Device token on the Remote port with its Scopes, and keeps sign-in on this machine', async () => {
    const daemon = await start();
    const port = await freePort();
    await request(daemon.url).put('/api/remote-access').set(daemon.auth).send({ mode: 'lan', port });
    const remote = `http://127.0.0.1:${port}`;
    const pair = async (scopes: Scope[]) => {
      const made = await request(daemon.url).post('/api/pairing-codes').set(daemon.auth).send({ scopes });
      const paired = await request(remote).post('/api/pairings').send({ code: made.body.data.code, name: 'Phone' });
      return paired.body.data as { token: string; device: PairedDevice };
    };
    const reader = await pair([]);
    const client = await connect(remote, reader.token);
    expect(json(await client.callTool({ name: 'list_sessions', arguments: {} })).sessions).toEqual([]);
    expect(errorText(await client.callTool({ name: 'start_session', arguments: { text: 'hi' } }))).toContain(
      'Sessions Scope',
    );
    const sessions = await pair([Scope.Sessions]);
    const writer = await connect(remote, sessions.token);
    daemon.sdk.script({ text: 'ok' });
    expect(json(await writer.callTool({ name: 'start_session', arguments: { text: 'hi' } })).session_id).toEqual(
      expect.any(String),
    );

    const unsigned = await request(remote).post('/mcp').send({});
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers['www-authenticate']).toContain(`http://127.0.0.1:${daemon.port}/.well-known`);
    const authorize = await request(remote).get('/oauth/authorize');
    expect(authorize.body.error.code).toBe('loopback_only');
    const token = await api(daemon).post('/mcp-clients/tokens', { name: 'Script' });
    const viaRemote = await request(remote)
      .post('/mcp')
      .set({ Authorization: `Bearer ${token.body.data.token}` })
      .send({});
    expect(viaRemote.status).toBe(401);
    const page = await request(remote)
      .get('/api/mcp-clients/requests/any')
      .set({ Authorization: `Bearer ${reader.token}` });
    expect(page.status).toBe(403);
  });
});

describe('Milestones', () => {
  const hub = () => ({ tap: () => undefined }) as unknown as WsHub;

  it('pages after a cursor and answers reset for one too old or from an earlier start', () => {
    const feed = new Milestones(hub());
    const first = feed.add(MilestoneKind.Ended, 's1', 'done');
    feed.add(MilestoneKind.NeedsInput, 's1', 'approval');
    expect(feed.after(first.cursor, 10)).toMatchObject({ data: [{ detail: 'approval' }], meta: { reset: false } });
    const caughtUp = feed.after(feed.after(undefined, 10).meta.next_cursor ?? undefined, 10);
    expect(caughtUp).toMatchObject({ data: [], meta: { reset: false } });
    expect(feed.after('other:1', 10).meta.reset).toBe(true);
    for (let i = 0; i < MILESTONES_KEPT; i++) feed.add(MilestoneKind.Ended, 's2', 'done');
    const stale = feed.after(first.cursor, 1);
    expect(stale.meta.reset).toBe(true);
    expect(stale.data).toHaveLength(1);
  });

  it('notes run ends and waits for the operator from the hub', () => {
    let listener: (event: WsEvent) => void = () => undefined;
    const feed = new Milestones({ tap: (fn: (event: WsEvent) => void) => (listener = fn) } as unknown as WsHub);
    listener({ event: 'question.asked', at: 'now', data: { session_id: 's1', request_id: 'r' } });
    listener({
      event: 'approval.requested',
      at: 'now',
      data: { approval_id: 'a', session_id: null, kind: 'tool' as never, summary: '' },
    });
    expect(feed.after(undefined, 10).data).toEqual([
      expect.objectContaining({ kind: 'needs_input', session_id: 's1', detail: 'question' }),
    ]);
  });
});

describe('redirect addresses', () => {
  it('takes https and http to this machine only', () => {
    expect(redirectAllowed('https://example.com/cb')).toBe(true);
    expect(redirectAllowed('http://localhost:3000/cb')).toBe(true);
    expect(redirectAllowed('http://[::1]:3000/cb')).toBe(true);
    expect(redirectAllowed('http://example.com/cb')).toBe(false);
    expect(redirectAllowed('javascript:alert(1)')).toBe(false);
  });
});
