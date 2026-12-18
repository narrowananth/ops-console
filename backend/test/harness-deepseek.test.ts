import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AccessMode, Agent, Model } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { costOf, type UsageLine } from '../src/agent/pricing';
import { CONSOLE_TOOLS_SERVER } from '../src/agent/pull-request-tool';
import { runUsage } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';
import { FakeClaudeCredentials } from './fakes/claude-credentials';

const BASH = {
  name: 'Bash',
  description: 'Runs a shell command',
  input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};

type Seen = { method: string; path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };

/**
 * A stand-in for DeepSeek's OpenAI-compatible API. A chat completion streams a call to the request's first tool, then,
 * once the call's result comes back, text; with no tools it streams text. Keys in `limited` get a 429 with a
 * Retry-After, keys in `refused` a 401, keys in `broke` the 402 of an empty balance.
 */
class FakeDeepSeek {
  readonly seen: Seen[] = [];
  readonly limited = new Set<string>();
  readonly refused = new Set<string>();
  readonly broke = new Set<string>();
  /** `GET /models` answers 500. */
  modelsFail = false;
  models = ['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-pro'];
  private server!: Server;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => this.answer(request.method ?? '', request.url ?? '', request.headers, body, response));
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  completions(): Seen[] {
    return this.seen.filter((one) => one.path === '/chat/completions');
  }

  private answer(method: string, path: string, headers: IncomingHttpHeaders, body: string, response: ServerResponse) {
    const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    this.seen.push({ method, path, headers, body: parsed });
    const key = (headers.authorization ?? '').replace('Bearer ', '');
    const reply = (status: number, value: unknown, extra: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...extra });
      response.end(JSON.stringify(value));
    };
    if (this.refused.has(key)) return reply(401, { error: { message: 'Authentication Fails (invalid key)' } });
    if (this.broke.has(key)) return reply(402, { error: { message: 'Insufficient Balance' } });
    if (method === 'GET' && path === '/models') {
      if (this.modelsFail) return reply(500, { error: { message: 'down' } });
      return reply(200, { object: 'list', data: this.models.map((id) => ({ id, object: 'model' })) });
    }
    if (method !== 'POST' || path !== '/chat/completions') return reply(404, { error: { message: 'no route' } });
    if (this.limited.has(key)) {
      return reply(429, { error: { message: 'Rate limit reached' } }, { 'retry-after': '120' });
    }
    const messages = parsed.messages as { role: string }[];
    const tools = (parsed.tools as { function: { name: string } }[] | undefined) ?? [];
    const answered = messages.at(-1)?.role === 'tool';
    const completion = `chatcmpl-${this.completions().length}`;
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: completion, model: parsed.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (tools.length > 0 && !answered) {
      const name = tools[0]?.function.name;
      response.write(chunk({ role: 'assistant', content: '' }));
      response.write(
        chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: '' } }] }),
      );
      response.write(chunk({ tool_calls: [{ index: 0, function: { arguments: '{"command":' } }] }));
      response.write(chunk({ tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] }));
      response.write(chunk({}, 'tool_calls'));
    } else {
      response.write(chunk({ role: 'assistant', content: 'All ' }));
      response.write(chunk({ content: 'done.' }, null));
      response.write(chunk({}, 'stop'));
    }
    response.write(
      `data: ${JSON.stringify({ id: completion, choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_cache_hit_tokens: 20 } })}\n\n`,
    );
    response.end('data: [DONE]\n\n');
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

/** A stand-in for Anthropic that answers every Messages request with one short streamed text. */
class FakeAnthropic {
  readonly seen: { path: string; model: string }[] = [];
  private server!: Server;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const model = body ? String(JSON.parse(body).model) : '';
        this.seen.push({ path: request.url ?? '', model });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const events = [
          { type: 'message_start', message: { id: 'msg_1', model, content: [], usage: { input_tokens: 5 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'From Claude.' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
          { type: 'message_stop' },
        ];
        response.end(events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(''));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0)) await item.stop();
});

type Ctx = { daemon: AgentDaemon; deepseek: FakeDeepSeek; anthropic: FakeAnthropic; claudeId: string };

/** A daemon with its Claude account, the Console relay in front of a fake Anthropic, and DeepSeek's API faked. */
async function start(): Promise<Ctx> {
  const deepseek = new FakeDeepSeek();
  await deepseek.start();
  running.push({ stop: () => deepseek.close() });
  const anthropic = new FakeAnthropic();
  await anthropic.start();
  running.push({ stop: () => anthropic.close() });
  const credentials = new FakeClaudeCredentials();
  const daemon = await startAgentDaemon({
    relay: { upstream: anthropic.url, credentials },
    signIns: { [Agent.DeepSeek]: { baseUrl: deepseek.url } },
  });
  running.push(daemon);
  credentials.claude.set(daemon.home, { accessToken: 'tok-claude', expiresAt: Date.now() + 3_600_000 });
  const accounts = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  return { daemon, deepseek, anthropic, claudeId: accounts.find((one) => one.agent === Agent.Claude)?.id ?? '' };
}

/** Adds a DeepSeek account signed in with `key`. */
async function addDeepSeek(daemon: AgentDaemon, key: string): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.DeepSeek });
  const id: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.DeepSeek, id, {
    access_token: key,
    refresh_token: null,
    expires_at: null,
    email: `DeepSeek key …${key.slice(-4)}`,
    plan: null,
    account_id: null,
    extra: {},
  });
  await api(daemon).post(`/agent-accounts/${id}/checks`);
  return id;
}

/** The account a Session's run counted its usage for: the one that served most of its requests. */
const usedBy = (daemon: AgentDaemon, sessionId: string) =>
  daemon.app
    .get<Store>(STORE)
    .db.select()
    .from(runUsage)
    .where(eq(runUsage.sessionId, sessionId))
    .all()
    .map((one) => one.accountId);

/** A DeepSeek Session, Full access, on `model`. */
const deepSeekSession = (daemon: AgentDaemon, model: string = Model.DeepSeekChat) =>
  daemon.createSession({ model, access_mode: AccessMode.Full });

const keyOf = (seen: Seen) => String(seen.headers.authorization).replace('Bearer ', '');

describe('DeepSeek through the Claude Code harness', () => {
  it('runs a Session through the relay: chat completions with the API key, the answer back as Anthropic’s, a tool round trip', async () => {
    const { daemon, deepseek, anthropic } = await start();
    const accountId = await addDeepSeek(daemon, 'sk-ds-one');
    daemon.sdk.script({ callModel: { tools: [BASH] } });
    const id = deepSeekSession(daemon);
    const ended = await converse(daemon, id, 'list the files');

    expect(ended).toMatchObject({ state: 'idle', agent: Agent.DeepSeek, model: Model.DeepSeekChat });
    expect(anthropic.seen).toEqual([]);
    const [first, second] = deepseek.completions();
    expect(deepseek.completions()).toHaveLength(2);
    expect(keyOf(first as Seen)).toBe('sk-ds-one');
    expect(first?.body).toMatchObject({
      model: Model.DeepSeekChat,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 8192,
      messages: [
        { role: 'system', content: 'You are Claude Code.' },
        { role: 'user', content: 'list the files' },
      ],
      tools: [{ type: 'function', function: { name: 'Bash', parameters: BASH.input_schema } }],
    });
    // The call went back to DeepSeek as a tool message after the assistant turn that made it.
    expect((second?.body.messages as unknown[] | undefined)?.slice(2)).toEqual([
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{"command":"ls"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', name: 'Bash', content: 'ok' },
    ]);
    expect(daemon.sdk.ran).toContainEqual({ tool: 'Bash', input: { command: 'ls' } });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
      role: string;
      parts: { kind: string; text?: string }[];
    }[];
    expect(JSON.stringify(messages)).toContain('All done.');

    // Usage counts for the DeepSeek account, in tokens, at no cost.
    const usage = daemon.app.get<Store>(STORE).db.select().from(runUsage).where(eq(runUsage.sessionId, id)).all();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ accountId, costUsd: 0 });
    expect(usage[0]?.tokens).toBe(2 * (100 + 30 + 20));
    const lines = JSON.parse(usage[0]?.breakdown ?? '[]') as UsageLine[];
    expect(lines.map((line) => line.model)).toEqual([Model.DeepSeekChat]);
    expect(lines.reduce((sum, line) => sum + costOf(line, line.model), 0)).toBe(0);
  });

  it("gives the run Claude Code's home, the console's tools and the MCP servers a Claude run gets, and its models as Claude Code's aliases", async () => {
    const { daemon, anthropic } = await start();
    await addDeepSeek(daemon, 'sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full }), 'hi');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, deepSeekSession(daemon, Model.DeepSeekReasoner), 'hi');

    const [claude, harness] = daemon.sdk.calls;
    const home = daemon.app.get(ConsoleRelay).home;
    expect(claude?.configDir).toBe(home);
    expect(harness?.configDir).toBe(home);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual([CONSOLE_TOOLS_SERVER]);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual(Object.keys(claude?.options.mcpServers ?? {}));
    expect(harness?.options.settings).toEqual(claude?.options.settings);
    expect(harness?.options.strictMcpConfig).toBe(claude?.options.strictMcpConfig);
    expect(harness?.options.model).toBe(Model.DeepSeekReasoner);
    expect(harness?.options.env).toMatchObject({
      ANTHROPIC_DEFAULT_OPUS_MODEL: Model.DeepSeekReasoner,
      ANTHROPIC_DEFAULT_SONNET_MODEL: Model.DeepSeekReasoner,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: Model.DeepSeekChat,
      ANTHROPIC_SMALL_FAST_MODEL: Model.DeepSeekChat,
    });
    expect(harness?.options.env?.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);

    // The Claude run is unchanged: no aliases, and its request went to Anthropic.
    expect(claude?.options.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(anthropic.seen.map((one) => one.model)).toEqual([Model.Sonnet]);
  });

  it('moves a request off a rate-limited DeepSeek account to another, and skips the limited one until its wait passes', async () => {
    const { daemon, deepseek } = await start();
    const first = await addDeepSeek(daemon, 'sk-ds-one');
    const second = await addDeepSeek(daemon, 'sk-ds-two');
    await api(daemon).post(`/agent-accounts/${first}/activate`);
    deepseek.limited.add('sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    const id = deepSeekSession(daemon);
    const ended = await converse(daemon, id, 'hi');

    expect(ended.state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([second]);
    expect(deepseek.completions().map(keyOf)).toEqual(['sk-ds-one', 'sk-ds-two']);
    expect(daemon.app.get(AccountsService).isLimited(first)).toBe(true);

    // The next request skips the limited account.
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, id, 'again');
    expect(deepseek.completions().map(keyOf).slice(2)).toEqual(['sk-ds-two']);
  });

  it('ends the run as a usage limit when every DeepSeek account is rate limited and no other agent has room', async () => {
    const { daemon, deepseek, claudeId } = await start();
    await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false });
    await addDeepSeek(daemon, 'sk-ds-one');
    deepseek.limited.add('sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    const ended = await converse(daemon, deepSeekSession(daemon), 'hi');

    expect(ended.state).toBe('failed');
    expect(daemon.sdk.modelAnswers).toEqual([429]);
  });

  it('carries the run on on Claude Code when every DeepSeek account is rate limited, in the same transcript', async () => {
    const { daemon, deepseek } = await start();
    await addDeepSeek(daemon, 'sk-ds-one');
    deepseek.limited.add('sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    daemon.sdk.script({ text: 'Claude carried on.' });
    const id = deepSeekSession(daemon);
    const ended = await converse(daemon, id, 'hi');

    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Claude });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as { parts: { text?: string }[] }[];
    expect(messages.at(-1)?.parts[0]?.text).toBe('Claude carried on.');
    const [first, second] = daemon.sdk.calls;
    // Both agents run on Claude Code: the second goes on from the first's transcript, with no handoff.
    expect(second?.options.resume).toBe(first?.sessionId);
    expect(second?.prompt).toMatch(/^The agent before you ran out of tokens/);
  });

  it("keeps a run on its agent to its end: another agent's model waits, the same agent's applies next run", async () => {
    const { daemon } = await start();
    await addDeepSeek(daemon, 'sk-ds-one');
    const hold = gate();
    daemon.sdk.script({ text: 'Working.', hold: hold.promise });
    const id = daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data,
      (one) => one.state === 'working',
      'the run',
    );

    const other = await api(daemon).patch(`/sessions/${id}`, { model: Model.DeepSeekChat });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('session_busy');
    expect((await api(daemon).patch(`/sessions/${id}`, { model: Model.Opus })).status).toBe(200);
    hold.open();
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data,
      (one) => one.state === 'idle',
      'the run to end',
    );
  });

  it('moves a Session whose agent has no account that can run to the active agent before its run starts', async () => {
    const { daemon, claudeId } = await start();
    const deepseekId = await addDeepSeek(daemon, 'sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    const id = deepSeekSession(daemon);
    expect(await converse(daemon, id, 'hi')).toMatchObject({ state: 'idle', agent: Agent.DeepSeek });

    await api(daemon).patch(`/agent-accounts/${deepseekId}`, { enabled: false });
    await api(daemon).post(`/agent-accounts/${claudeId}/activate`);
    daemon.sdk.script({ text: 'Claude here.' });
    expect(await converse(daemon, id, 'again')).toMatchObject({
      state: 'idle',
      agent: Agent.Claude,
      model: Model.Sonnet,
    });
    const [first, second] = daemon.sdk.calls;
    expect(second?.options.resume).toBe(first?.sessionId);
    expect(second?.prompt).toBe('again');
  });

  it('moves a Session that ran on Claude Code to DeepSeek by its model, in the same transcript', async () => {
    const { daemon } = await start();
    await addDeepSeek(daemon, 'sk-ds-one');
    daemon.sdk.script({ text: 'Claude answered.' });
    const id = daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full });
    await converse(daemon, id, 'first');

    const moved = await api(daemon).patch(`/sessions/${id}`, { model: Model.DeepSeekChat });
    expect(moved.body.data).toMatchObject({ agent: Agent.DeepSeek, model: Model.DeepSeekChat });
    daemon.sdk.script({ callModel: {} });
    expect(await converse(daemon, id, 'second')).toMatchObject({ state: 'idle', agent: Agent.DeepSeek });
    const [first, second] = daemon.sdk.calls;
    expect(second?.options.resume).toBe(first?.sessionId);
    expect(second?.prompt).toBe('second');
  });

  it('skips a DeepSeek account whose key is refused and serves the request on the next', async () => {
    const { daemon, deepseek } = await start();
    const first = await addDeepSeek(daemon, 'sk-ds-one');
    const second = await addDeepSeek(daemon, 'sk-ds-two');
    await api(daemon).post(`/agent-accounts/${first}/activate`);
    deepseek.refused.add('sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    const id = deepSeekSession(daemon);
    const ended = await converse(daemon, id, 'hi');

    expect(ended.state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([second]);
    expect(deepseek.completions().map(keyOf)).toEqual(['sk-ds-one', 'sk-ds-two']);
    const relay = (await api(daemon).get('/relay')).body.data as { fallbacks: { account_id: string }[] };
    expect(relay.fallbacks.map((one) => one.account_id)).toEqual([first]);
  });

  it('ends the run at once with DeepSeek’s reason when every account is refused and no other agent has room', async () => {
    const { daemon, deepseek, claudeId } = await start();
    await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false });
    await addDeepSeek(daemon, 'sk-ds-one');
    deepseek.broke.add('sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    daemon.sdk.script({ callModel: {} });
    const id = deepSeekSession(daemon);

    expect((await converse(daemon, id, 'hi')).state).toBe('failed');
    // A 400 Claude Code does not retry, carrying the provider's words; the skipped account's reason on the next run.
    expect((await converse(daemon, id, 'again')).state).toBe('failed');
    expect(daemon.sdk.modelAnswers).toEqual([400, 400]);
    expect(deepseek.completions().map(keyOf)).toEqual(['sk-ds-one']);
  });

  it('moves the run to Claude Code when DeepSeek refuses every account, and starts the next run there', async () => {
    const { daemon, deepseek } = await start();
    await addDeepSeek(daemon, 'sk-ds-one');
    deepseek.broke.add('sk-ds-one');
    daemon.sdk.script({ callModel: {} });
    daemon.sdk.script({ text: 'Claude took it.' });
    const id = deepSeekSession(daemon);

    expect(await converse(daemon, id, 'hi')).toMatchObject({ state: 'idle', agent: Agent.Claude });
    expect(daemon.sdk.calls[1]?.prompt).toMatch(/^The agent before you could not go on with this turn/);
    expect(daemon.sdk.calls[1]?.options.resume).toBe(daemon.sdk.calls[0]?.sessionId);
  });

  it("lists DeepSeek's models from its /models, and the console's own when that fails", async () => {
    const { daemon, deepseek } = await start();
    const id = await addDeepSeek(daemon, 'sk-ds-one');
    const deepseekModels = async () =>
      (
        (await api(daemon).get('/agent-accounts/models')).body.data as {
          id: string;
          agent: string;
          name: string;
          efforts: string[];
        }[]
      ).filter((one) => one.agent === Agent.DeepSeek);

    const listed = await deepseekModels();
    expect(listed.map((one) => one.id)).toEqual(['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-pro']);
    expect(listed.find((one) => one.id === 'deepseek-v4-pro')).toMatchObject({
      name: 'DeepSeek V4 Pro',
      efforts: ['low', 'medium', 'high'],
    });
    // Kept for ten minutes: a second list asks DeepSeek nothing.
    const asked = deepseek.seen.filter((one) => one.path === '/models').length;
    await deepseekModels();
    expect(deepseek.seen.filter((one) => one.path === '/models')).toHaveLength(asked);

    deepseek.modelsFail = true;
    await api(daemon).post(`/agent-accounts/${id}/usage-reads`);
    expect((await deepseekModels()).map((one) => one.id)).toEqual([Model.DeepSeekChat, Model.DeepSeekReasoner]);
  });

  it('starts a new Session on DeepSeek when a DeepSeek account is the active one', async () => {
    const { daemon, claudeId } = await start();
    const id = await addDeepSeek(daemon, 'sk-ds-one');
    await api(daemon).post(`/agent-accounts/${id}/activate`);
    daemon.sdk.script({ callModel: {} });
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    const ended = await converse(daemon, session, 'hi');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.DeepSeek, model: Model.DeepSeekChat, account_id: id });

    await api(daemon).post(`/agent-accounts/${claudeId}/activate`);
    expect(daemon.app.get(AccountsService).newSessionModel(Model.Sonnet)).toBe(Model.Sonnet);
  });
});
