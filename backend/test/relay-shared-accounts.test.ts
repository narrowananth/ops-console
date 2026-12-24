import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, Agent, EndpointAuth, Model, type WsEvent } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { CLIPROXY_KEY } from '../src/accounts/cliproxy.service';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { SessionsService } from '../src/agent/sessions.service';
import { runUsage } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeAnthropic } from './fakes/anthropic';
import { FakeChatgpt, idToken } from './fakes/chatgpt';
import { FakeClaudeCredentials } from './fakes/claude-credentials';
import { tempDir } from './helpers';

const FAKE_CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

const BASH = {
  name: 'Bash',
  description: 'Runs a shell command',
  input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop();
});

type Logged = { method?: string; params?: Record<string, unknown>; start?: { args: string[] }; relay?: Relayed };
type Relayed = { status: number; text?: string; body?: string; types?: string[]; usage?: Record<string, unknown> };

/**
 * A daemon whose relay fronts a fake Anthropic and a fake ChatGPT backend, with its Claude account signed in and the
 * fake Codex app-server, which sends its model requests to the provider the console configures.
 */
async function start(options: { retryDelaysMs?: number[] } = {}) {
  const chatgpt = new FakeChatgpt();
  await chatgpt.start();
  running.push({ stop: () => chatgpt.close() });
  const anthropic = new FakeAnthropic();
  await anthropic.start();
  running.push({ stop: () => anthropic.close() });
  const credentials = new FakeClaudeCredentials();
  const state = await tempDir('ops-console-codex-');
  const daemon = await startAgentDaemon({
    relay: { upstream: anthropic.url, credentials },
    signIns: { [Agent.Codex]: chatgpt.endpoints() },
    codex: { command: process.execPath, args: [FAKE_CODEX, state] },
    ...(options.retryDelaysMs ? { retryDelaysMs: options.retryDelaysMs } : {}),
  });
  running.push(daemon);
  credentials.claude.set(daemon.home, { accessToken: 'tok-claude', expiresAt: Date.now() + 3_600_000 });
  const accounts = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  const codex = {
    script: (turns: object[][]) => writeFile(path.join(state, 'script.json'), JSON.stringify({ turns })),
    log: async (): Promise<Logged[]> =>
      (await readFile(path.join(state, 'log.jsonl'), 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    sent: async (method: string) => (await codex.log()).filter((one) => one.method === method),
    relayed: async () => (await codex.log()).flatMap((one) => (one.relay ? [one.relay] : [])),
  };
  return { daemon, chatgpt, anthropic, codex, claudeId: accounts.find((one) => one.agent === Agent.Claude)?.id ?? '' };
}

/** Adds a ChatGPT account signed in with `token`, ending in `endsInMs`. */
async function addChatgpt(daemon: AgentDaemon, token: string, endsInMs = 86_400_000): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Codex });
  const id: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Codex, id, {
    access_token: token,
    refresh_token: `rt-${token}`,
    expires_at: new Date(Date.now() + endsInMs).toISOString(),
    email: `${token}@example.com`,
    plan: 'plus',
    account_id: 'acct-1',
    extra: { id_token: idToken(`${token}@example.com`, 'acct-1') },
  });
  await api(daemon).post(`/agent-accounts/${id}/checks`);
  return id;
}

/** The accounts a Session's runs counted their usage for. */
const usedBy = (daemon: AgentDaemon, sessionId: string) =>
  daemon.app
    .get<Store>(STORE)
    .db.select()
    .from(runUsage)
    .where(eq(runUsage.sessionId, sessionId))
    .all()
    .map((one) => one.accountId);

const tokenOf = (headers: { authorization?: string | undefined }) =>
  String(headers.authorization).replace('Bearer ', '');

const steps = (events: WsEvent[], id: string) =>
  events.flatMap((event: WsEvent) =>
    event.event === 'session.output' && event.data.session_id === id && event.data.part.kind === 'step'
      ? [event.data.part]
      : [],
  );

describe('Codex through the Console relay', () => {
  it("sends a Codex run's model requests through the relay to ChatGPT on the account's sign-in, and hands the app-server none", async () => {
    const { daemon, chatgpt, codex } = await start();
    const accountId = await addChatgpt(daemon, 'at-one');
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });

    const ended = await converse(daemon, id, 'hi');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Codex, harness: Agent.Codex });
    expect(ended.last_message_preview).toBe('From ChatGPT.');
    const [sent] = chatgpt.responses();
    expect(tokenOf(sent?.headers ?? {})).toBe('at-one');
    expect(sent?.headers).toMatchObject({ 'chatgpt-account-id': 'acct-1', originator: 'codex_cli_rs' });
    expect(sent?.body).toMatchObject({
      model: Model.GptAstra,
      store: false,
      stream: true,
      instructions: 'You are Codex.',
    });
    // The backend refuses fields it does not know; the relay strips them as CLIProxy does.
    expect(sent?.body).not.toHaveProperty('max_output_tokens');
    expect(await codex.sent('account/login/start')).toHaveLength(0);
    const [launched] = (await codex.log()).flatMap((one) => (one.start ? [one.start] : []));
    expect(launched?.args).toContain('model_provider="ops-console"');
    expect(launched?.args.join(' ')).not.toContain('at-one');
    // The window headers update the account's bars; the run counts once, for the account that served it.
    const account = (await api(daemon).get('/agent-accounts')).body.data.find(
      (one: { id: string }) => one.id === accountId,
    );
    expect(account.five_hour_pct).toBe(42);
    expect(usedBy(daemon, id)).toEqual([accountId]);
  });

  it('moves a request a usage limit refused to the next ChatGPT account inside the turn', async () => {
    const { daemon, chatgpt, codex } = await start();
    const first = await addChatgpt(daemon, 'at-one');
    const second = await addChatgpt(daemon, 'at-two');
    chatgpt.limited.add('at-one');
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });

    const ended = await converse(daemon, id, 'hi');
    expect(ended).toMatchObject({ state: 'idle', last_message_preview: 'From ChatGPT.' });
    // One turn, two requests: nothing was sent to the agent twice.
    expect(await codex.sent('turn/start')).toHaveLength(1);
    expect(chatgpt.responses().map((one) => tokenOf(one.headers))).toEqual(['at-one', 'at-two']);
    expect(daemon.app.get(AccountsService).isLimited(first)).toBe(true);
    expect(usedBy(daemon, id)).toEqual([second]);
  });

  it('ends the turn as a usage limit when every ChatGPT account is limited, with ChatGPT’s own answer', async () => {
    const { daemon, chatgpt, codex, claudeId } = await start();
    await addChatgpt(daemon, 'at-one');
    chatgpt.limited.add('at-one');
    await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false });
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });

    const ended = await converse(daemon, id, 'hi');
    expect(ended.state).toBe('failed');
    const [relayed] = await codex.relayed();
    expect(relayed?.status).toBe(429);
    expect(JSON.parse(relayed?.body ?? '{}').error.type).toBe('usage_limit_reached');
  });

  it('refreshes a token ChatGPT refuses once, and sends the request again with the new one', async () => {
    const { daemon, chatgpt, codex } = await start();
    await addChatgpt(daemon, 'at-one');
    chatgpt.expired.add('at-one');
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });

    expect(await converse(daemon, id, 'hi')).toMatchObject({ state: 'idle', last_message_preview: 'From ChatGPT.' });
    expect(chatgpt.refreshed).toEqual(['rt-at-one']);
    expect(chatgpt.responses().map((one) => tokenOf(one.headers))).toEqual(['at-one', 'fresh-1']);
  });

  it('keeps an account whose refresh the network cut: the old token serves while it lasts, else a 503 to retry', async () => {
    const { daemon, chatgpt, codex } = await start();
    // Ends in five minutes: due for a refresh, but still good.
    chatgpt.tokenDown = true;
    const accountId = await addChatgpt(daemon, 'at-one', 5 * 60_000);
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    expect(await converse(daemon, id, 'hi')).toMatchObject({ state: 'idle', last_message_preview: 'From ChatGPT.' });
    expect(tokenOf(chatgpt.responses()[0]?.headers ?? {})).toBe('at-one');

    // Refused now, and the refresh cannot reach OpenAI: the relay answers 503 and skips nothing.
    chatgpt.expired.add('at-one');
    const relay = daemon.app.get(ConsoleRelay);
    const door = relay.codexProvider('probe', Agent.Codex, accountId);
    const ask = () =>
      fetch(`${door?.baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${door?.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: Model.GptAstra, instructions: '', input: [] }),
      });
    expect((await ask()).status).toBe(503);
    expect(relay.view().fallbacks).toEqual([]);
    chatgpt.tokenDown = false;
    const again = await ask();
    expect(again.status).toBe(200);
    await again.text();
    relay.end('probe');
  });
});

describe('one sign-in serves every agent program', () => {
  it('runs a Codex model on Claude Code through the ChatGPT route, its tool call and answer translated', async () => {
    const { daemon, chatgpt } = await start();
    const accountId = await addChatgpt(daemon, 'at-one');
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    expect((await api(daemon).patch(`/sessions/${id}`, { harness: Agent.Claude })).body.data).toMatchObject({
      harness: Agent.Claude,
      harnesses: [Agent.Claude, Agent.Codex],
    });
    daemon.sdk.script({ callModel: { tools: [BASH] } });

    const ended = await converse(daemon, id, 'list the files');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Codex, harness: Agent.Claude });
    expect(daemon.sdk.ran).toEqual([{ tool: 'Bash', input: { command: 'ls' } }]);
    const [call, answer] = chatgpt.responses();
    expect(tokenOf(call?.headers ?? {})).toBe('at-one');
    expect((call?.body.tools as { name: string }[] | undefined)?.[0]?.name).toBe('Bash');
    expect((answer?.body.input as { type: string }[] | undefined)?.at(-1)?.type).toBe('function_call_output');
    expect(usedBy(daemon, id)).toEqual([accountId]);
  });

  it('runs a Claude model on Codex through the Responses door on the Claude account', async () => {
    const { daemon, anthropic, codex, claudeId } = await start();
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    await api(daemon).patch(`/sessions/${id}`, { harness: Agent.Codex });

    const ended = await converse(daemon, id, 'hi');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Claude, harness: Agent.Codex });
    expect(ended.last_message_preview).toBe('From Claude.');
    expect(anthropic.seen).toContainEqual({ path: '/v1/messages', model: Model.Opus });
    const [relayed] = await codex.relayed();
    expect(relayed?.types).toEqual(
      expect.arrayContaining(['response.created', 'response.output_text.delta', 'response.completed']),
    );
    expect(relayed?.usage).toMatchObject({ input_tokens: 5, output_tokens: 3 });
    expect(usedBy(daemon, id)).toEqual([claudeId]);
  });

  it('keeps a Codex Session on Codex when its turn moves to Claude Code at a limit: same thread, no handoff', async () => {
    const { daemon, chatgpt, codex } = await start();
    await addChatgpt(daemon, 'at-one');
    await codex.script([[{ text: 'Codex read the code.' }], [{ relay: {} }], [{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'read it');
    chatgpt.limited.add('at-one');
    const socket = await listen(daemon);

    const ended = await converse(daemon, id, 'now fix it');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Claude, harness: Agent.Codex });
    expect(ended.last_message_preview).toBe('From Claude.');
    expect(steps(socket.events, id)).toContainEqual({
      kind: 'step',
      text: 'Moved from Codex to Claude Code (on Codex)',
    });
    const turns = await codex.sent('turn/start');
    const opening = (turns.at(-1)?.params?.input as { text: string }[] | undefined)?.[0]?.text ?? '';
    expect(opening).not.toContain('This Session moved');
    expect(opening).toMatch(/^The agent before you ran out of tokens/);
    expect(turns.at(-1)?.params).toMatchObject({ threadId: 'thread-1' });
    expect(daemon.sdk.calls).toHaveLength(0);
  });

  it('refuses a program that cannot carry the agent, and a change while a run goes', async () => {
    const { daemon } = await start();
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    const refused = await api(daemon).patch(`/sessions/${id}`, { harness: Agent.Cursor });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('validation_failed');
    const opened = { done: () => {} };
    daemon.sdk.script({ wait: new Promise<void>((resolve) => (opened.done = resolve)) }, { text: 'ok' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'hold' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'working',
    );
    const busy = await api(daemon).patch(`/sessions/${id}`, { harness: Agent.Codex });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('session_busy');
    opened.done();
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
    );
  });
});

describe('an account on a Custom endpoint', () => {
  const KEY = 'sk-endpoint-dummy';

  /** A signed-in ChatGPT account that sends to a second stand-in, with the endpoint's own key unless it is null. */
  async function withEndpoint(auth: EndpointAuth = EndpointAuth.Bearer, apiKey: string | null = KEY) {
    const started = await start();
    const { daemon } = started;
    const endpoint = new FakeChatgpt();
    await endpoint.start();
    running.push({ stop: () => endpoint.close() });
    const endpointId = await addChatgpt(daemon, 'at-endpoint');
    const put = await api(daemon).put(`/agent-accounts/${endpointId}/endpoint`, {
      base_url: `${endpoint.url}/backend-api/codex`,
      auth,
      ...(apiKey === null ? {} : { api_key: apiKey }),
    });
    expect(put.status).toBe(200);
    return { ...started, endpoint, endpointId };
  }

  /** One request of a Claude Code run started on the account, as Claude Code sends it to the relay. */
  async function ask(daemon: AgentDaemon, accountId: string) {
    const relay = daemon.app.get(ConsoleRelay);
    const env = await relay.envFor('probe', { agent: Agent.Codex, accountId });
    const response = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: Model.GptAstra,
        max_tokens: 1000,
        messages: [{ role: 'user', content: 'a private prompt' }],
      }),
    });
    const text = await response.text();
    relay.end('probe');
    return { status: response.status, text };
  }

  it('gets a Claude Code run’s requests with its own key in the header it takes, and ChatGPT gets none', async () => {
    for (const auth of [EndpointAuth.ApiKey, EndpointAuth.Bearer]) {
      const { daemon, chatgpt, endpoint, endpointId } = await withEndpoint(auth);

      const answer = await ask(daemon, endpointId);
      expect(answer).toMatchObject({ status: 200, text: expect.stringContaining('From ChatGPT.') });
      const [sent] = endpoint.responses();
      expect(JSON.stringify(sent?.body)).toContain('a private prompt');
      expect(sent?.headers['x-api-key']).toBe(auth === EndpointAuth.ApiKey ? KEY : undefined);
      expect(sent?.headers.authorization).toBe(auth === EndpointAuth.Bearer ? `Bearer ${KEY}` : undefined);
      expect(sent?.headers).not.toHaveProperty('chatgpt-account-id');
      expect(chatgpt.responses()).toEqual([]);
      expect(JSON.stringify(chatgpt.seen)).not.toContain(KEY);
    }
  });

  it('gets no ChatGPT sign-in when no key is saved for it', async () => {
    const { daemon, chatgpt, endpoint, endpointId } = await withEndpoint(EndpointAuth.Bearer, null);

    expect((await ask(daemon, endpointId)).status).toBe(200);
    expect(endpoint.responses()).toHaveLength(1);
    expect(JSON.stringify(endpoint.seen)).not.toContain('at-endpoint');
    expect(chatgpt.responses()).toEqual([]);
  });

  it('keeps its runs when it is limited or refuses the key, says so each time, and serves once that is over', async () => {
    const { daemon, chatgpt, endpoint, endpointId } = await withEndpoint();
    await addChatgpt(daemon, 'at-other');

    endpoint.limited.add(KEY);
    for (let i = 0; i < 2; i++) {
      const limited = await ask(daemon, endpointId);
      expect(limited.status).toBe(429);
      expect(limited.text).toContain('The Custom endpoint of');
      expect(limited.text).toContain('is at its rate limit');
    }
    endpoint.limited.delete(KEY);
    expect((await ask(daemon, endpointId)).status).toBe(200);

    endpoint.refused.add(KEY);
    for (let i = 0; i < 2; i++) {
      const refused = await ask(daemon, endpointId);
      expect(refused.status).toBe(400);
      expect(refused.text).toContain(`${new URL(endpoint.url).host} answered 403`);
    }
    endpoint.refused.delete(KEY);
    expect((await ask(daemon, endpointId)).status).toBe(200);
    expect(chatgpt.responses()).toEqual([]);
  });

  it('gets no request of a run started on another account', async () => {
    const { daemon, chatgpt, endpoint } = await withEndpoint();
    const other = await addChatgpt(daemon, 'at-other');
    chatgpt.limited.add('at-other');

    const answer = await ask(daemon, other);
    expect(answer.status).toBe(429);
    expect(answer.text).toContain('Every Codex account is at its rate limit');
    expect(chatgpt.responses()).toHaveLength(1);
    expect(endpoint.seen).toEqual([]);
  });
});

describe('the relay reconnects', () => {
  it('listens again on the same port when its listener closes', async () => {
    const { daemon } = await start();
    const relay = daemon.app.get(ConsoleRelay);
    const before = relay.listener();
    const port = (before?.address() as AddressInfo | undefined)?.port;
    before?.close();
    const after = await until(
      () => relay.listener(),
      (server) => server !== null && server !== before && server.listening,
    );
    expect((after?.address() as AddressInfo | undefined)?.port).toBe(port);
    const refused = await fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { authorization: 'Bearer nope' } });
    expect(refused.status).toBe(401);
  });

  it('carries a Claude Code run on once CLIProxy answers again after a restart', async () => {
    let server: Server | null = null;
    const listenOn = (port: number) =>
      new Promise<Server>((resolve) => {
        const made = createServer((request, response) => {
          request.resume();
          request.on('end', () => {
            if (request.url?.startsWith('/v1/models')) {
              response.writeHead(200, { 'content-type': 'application/json' });
              response.end(JSON.stringify({ data: [] }));
              return;
            }
            const anthropicEvents = [
              { type: 'message_start', message: { id: 'msg_1', model: 'x', content: [], usage: { input_tokens: 5 } } },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Back.' } },
              { type: 'content_block_stop', index: 0 },
              { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
              { type: 'message_stop' },
            ];
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.end(anthropicEvents.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(''));
          });
        });
        made.listen(port, '127.0.0.1', () => resolve(made));
      });
    server = await listenOn(0);
    const port = (server.address() as AddressInfo).port;
    running.push({
      stop: async () => {
        server?.close();
      },
    });
    const { daemon } = await start({ retryDelaysMs: [300] });
    await daemon.app.get<Keychain>(KEYCHAIN).set(CLIPROXY_KEY, 'sk-cliproxy');
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address: `http://127.0.0.1:${port}` } });
    // CLIProxy restarts: nothing answers when the run asks, then it is back before the retry.
    await new Promise((resolve) => server?.close(resolve));
    daemon.sdk.script({ callModel: {} });
    daemon.sdk.script({ callModel: {} });
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    const socket = await listen(daemon);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'hi' });
    await until(
      () => steps(socket.events, id),
      (seen) => seen.some((one) => one.text.startsWith('Retrying 1/1')),
    );
    server = await listenOn(port);

    const ended = await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data,
      (session) => session.state === 'idle' || session.state === 'failed',
    );
    expect(ended).toMatchObject({ state: 'idle', last_message_preview: 'Back.' });
  });

  it('retries a Codex turn whose app-server exited mid-turn, on the same thread', async () => {
    const { daemon, codex } = await start({ retryDelaysMs: [10] });
    await addChatgpt(daemon, 'at-one');
    await codex.script([[{ text: 'Started.' }], [{ exit: 1 }], [{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'one');

    const ended = await converse(daemon, id, 'two');
    expect(ended).toMatchObject({ state: 'idle', last_message_preview: 'From ChatGPT.' });
    const resumed = await codex.sent('thread/resume');
    expect(resumed.map((one) => one.params?.threadId)).toEqual(['thread-1', 'thread-1']);
  });
});

describe('a handoff to another program', () => {
  it('fits Handoff size: the first request kept, the rest named for read_session, and the step says how much', async () => {
    const { daemon, codex } = await start();
    await api(daemon).patch('/settings', { handoff_tokens: 1_024 });
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    for (const [ask, said] of [
      ['FIRST request', `long answer ${'a'.repeat(6_000)}`],
      ['second request', `another ${'b'.repeat(6_000)}`],
    ]) {
      daemon.sdk.script({ text: said ?? '' });
      await converse(daemon, id, ask ?? '');
    }
    await api(daemon).patch(`/sessions/${id}`, { harness: Agent.Codex });
    await codex.script([[{ relay: {} }]]);
    const socket = await listen(daemon);

    await converse(daemon, id, 'NEWEST request');
    const [opening] = await codex.sent('turn/start');
    const text = (opening?.params?.input as { text: string }[] | undefined)?.[0]?.text ?? '';
    expect(text).toMatch(/^This Session moved from Claude Code to Codex/);
    expect(text).toContain('FIRST request');
    expect(text).toContain('read_session');
    expect(text).not.toContain('a'.repeat(6_000));
    expect(text.endsWith('NEWEST request')).toBe(true);
    const moved = steps(socket.events, id).find((one) => one.text === 'Moved from Claude Code to Codex');
    expect(moved?.tip).toMatch(/^Handed over \d+ items, left out 2$/);
  });
});

describe('the Session page after a move', () => {
  it('shows the step with the program, and the operator’s own words', async () => {
    const { daemon, codex } = await start();
    await addChatgpt(daemon, 'at-one');
    await codex.script([[{ relay: {} }]]);
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    daemon.sdk.script({ text: 'Claude read it.' });
    await converse(daemon, id, 'read it');
    await api(daemon).patch(`/sessions/${id}`, { harness: Agent.Codex });
    const socket = await listen(daemon);

    await converse(daemon, id, 'carry on');
    expect(steps(socket.events, id)).toContainEqual({ kind: 'step', text: 'Moved from Claude Code to Codex' });
    const [opening] = await codex.sent('turn/start');
    expect((opening?.params?.input as { text: string }[] | undefined)?.[0]?.text).toMatch(
      /^This Session moved from Claude Code to Codex/,
    );
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
      role: string;
      parts: { kind: string; text?: string }[];
    }[];
    expect(messages.filter((one) => one.role === 'user').map((one) => one.parts[0]?.text)).toEqual([
      'read it',
      'carry on',
    ]);
    expect(daemon.app.get(SessionsService).get(id)).toMatchObject({
      harness: Agent.Codex,
      lastRunHarness: Agent.Codex,
    });
  });
});
