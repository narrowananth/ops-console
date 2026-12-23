import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AccessMode, Agent, Model } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { collectMessage } from '../src/accounts/harness/anthropic';
import { ResponsesToAnthropic, toResponses } from '../src/accounts/harness/openai-responses';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { costOf, type UsageLine } from '../src/agent/pricing';
import { CONSOLE_TOOLS_SERVER } from '../src/agent/pull-request-tool';
import { runUsage } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
import { FakeClaudeCredentials } from './fakes/claude-credentials';

const BASH = {
  name: 'Bash',
  description: 'Runs a shell command',
  input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};

type Seen = { method: string; path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };

/**
 * A stand-in for the Grok CLI's chat proxy (OpenAI's Responses API). A response streams a reasoning summary and a call
 * to the request's first tool, then, once the call's output comes back, text; with no tools it streams text. Tokens in
 * `limited` get a 429 with a Retry-After, tokens in `refused` a 401, tokens in `badCredentials` xAI's 403.
 */
class FakeXai {
  readonly seen: Seen[] = [];
  readonly limited = new Set<string>();
  readonly refused = new Set<string>();
  readonly badCredentials = new Set<string>();
  /** `GET /models` answers 500. */
  modelsFail = false;
  models = ['grok-4.7', 'grok-4.7-build-fast', 'grok-4.20-0309-reasoning', 'grok-imagine-image'];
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
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  responses(): Seen[] {
    return this.seen.filter((one) => one.path === '/v1/responses');
  }

  private answer(method: string, path: string, headers: IncomingHttpHeaders, body: string, response: ServerResponse) {
    const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    this.seen.push({ method, path, headers, body: parsed });
    const token = (headers.authorization ?? '').replace('Bearer ', '');
    const reply = (status: number, value: unknown, extra: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...extra });
      response.end(JSON.stringify(value));
    };
    if (this.refused.has(token)) return reply(401, { error: { message: 'Unauthorized' } });
    if (this.badCredentials.has(token)) return reply(403, { code: 'bad-credentials', error: 'bad credentials' });
    if (method === 'GET' && path === '/v1/models') {
      if (this.modelsFail) return reply(500, { error: { message: 'down' } });
      return reply(200, { object: 'list', data: this.models.map((id) => ({ id, object: 'model' })) });
    }
    if (method !== 'POST' || path !== '/v1/responses') return reply(404, { error: { message: 'no route' } });
    if (this.limited.has(token))
      return reply(429, { error: { message: 'Too many requests' } }, { 'retry-after': '120' });
    const input = parsed.input as { type: string }[];
    const tools = (parsed.tools as { name: string }[] | undefined) ?? [];
    const answered = input.at(-1)?.type === 'function_call_output';
    const id = `resp_${this.responses().length}`;
    const events: object[] = [
      { type: 'response.created', response: { id, model: parsed.model, status: 'in_progress' } },
    ];
    if (tools.length > 0 && !answered) {
      const name = tools[0]?.name;
      events.push(
        { type: 'response.output_item.added', output_index: 0, item: { id: 'rs_1', type: 'reasoning', summary: [] } },
        { type: 'response.reasoning_summary_part.added', item_id: 'rs_1', output_index: 0, summary_index: 0 },
        { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', output_index: 0, delta: 'Listing first.' },
        { type: 'response.output_item.done', output_index: 0, item: { id: 'rs_1', type: 'reasoning', summary: [] } },
        {
          type: 'response.output_item.added',
          output_index: 1,
          item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name, arguments: '' },
        },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: '{"command":' },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: '"ls"}' },
        {
          type: 'response.function_call_arguments.done',
          item_id: 'fc_1',
          output_index: 1,
          arguments: '{"command":"ls"}',
        },
        {
          type: 'response.output_item.done',
          output_index: 1,
          item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name, arguments: '{"command":"ls"}' },
        },
      );
    } else {
      events.push(
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { id: 'msg_1', type: 'message', role: 'assistant' },
        },
        {
          type: 'response.content_part.added',
          item_id: 'msg_1',
          output_index: 0,
          part: { type: 'output_text', text: '' },
        },
        { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: 'All ' },
        { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: 'done.' },
        { type: 'response.content_part.done', item_id: 'msg_1', output_index: 0, part: { type: 'output_text' } },
        { type: 'response.output_item.done', output_index: 0, item: { id: 'msg_1', type: 'message', content: [] } },
      );
    }
    events.push({
      type: 'response.completed',
      response: {
        id,
        status: 'completed',
        usage: { input_tokens: 120, output_tokens: 30, input_tokens_details: { cached_tokens: 20 } },
      },
    });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      events.map((one) => `event: ${(one as { type: string }).type}\ndata: ${JSON.stringify(one)}\n\n`).join(''),
    );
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

type Ctx = { daemon: AgentDaemon; xai: FakeXai; anthropic: FakeAnthropic; claudeId: string };

/** A daemon with its Claude account, the Console relay in front of a fake Anthropic, and the Grok chat proxy faked. */
async function start(): Promise<Ctx> {
  const xai = new FakeXai();
  await xai.start();
  running.push({ stop: () => xai.close() });
  const anthropic = new FakeAnthropic();
  await anthropic.start();
  running.push({ stop: () => anthropic.close() });
  const credentials = new FakeClaudeCredentials();
  const daemon = await startAgentDaemon({
    relay: { upstream: anthropic.url, credentials },
    signIns: { [Agent.Grok]: { chatBaseUrl: xai.url } },
  });
  running.push(daemon);
  credentials.claude.set(daemon.home, { accessToken: 'tok-claude', expiresAt: Date.now() + 3_600_000 });
  const accounts = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  return { daemon, xai, anthropic, claudeId: accounts.find((one) => one.agent === Agent.Claude)?.id ?? '' };
}

/** Adds a Grok account signed in with the OAuth access token `token`. */
async function addGrok(daemon: AgentDaemon, token: string): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Grok });
  const id: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Grok, id, {
    access_token: token,
    refresh_token: `refresh-${token}`,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    email: `${token}@example.com`,
    plan: null,
    account_id: `sub-${token}`,
    extra: { token_endpoint: 'https://auth.example.com/token', base_url: 'https://api.example.com/v1' },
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

/** A Grok Session, Full access, on `model`. */
const grokSession = (daemon: AgentDaemon, model: string = Model.Grok47) =>
  daemon.createSession({ model, access_mode: AccessMode.Full });

const tokenOf = (seen: Seen) => String(seen.headers.authorization).replace('Bearer ', '');

describe('Grok through the Claude Code harness', () => {
  it('runs a Session through the relay: Responses with the OAuth token and the Grok CLI headers, the answer back as Anthropic’s, a tool round trip', async () => {
    const { daemon, xai, anthropic } = await start();
    const accountId = await addGrok(daemon, 'xai-one');
    daemon.sdk.script({ callModel: { tools: [BASH] } });
    const id = grokSession(daemon);
    const ended = await converse(daemon, id, 'list the files');

    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Grok, model: Model.Grok47 });
    expect(anthropic.seen).toEqual([]);
    expect(xai.responses()).toHaveLength(2);
    const [first, second] = xai.responses();
    expect(tokenOf(first as Seen)).toBe('xai-one');
    expect(first?.headers).toMatchObject({
      'x-xai-token-auth': 'xai-grok-cli',
      'x-grok-client-identifier': 'grok-shell',
      'x-authenticateresponse': 'authenticate-response',
      accept: 'text/event-stream',
    });
    expect(first?.headers['x-grok-client-version']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(first?.headers['user-agent']).toMatch(/^xai-grok-workspace\//);
    expect(first?.body).toMatchObject({
      model: Model.Grok47,
      stream: true,
      store: false,
      instructions: '',
      max_output_tokens: 32_000,
      parallel_tool_calls: true,
      tool_choice: 'auto',
      reasoning: { effort: 'medium' },
      input: [
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are Claude Code.' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'list the files' }] },
      ],
      tools: [{ type: 'function', name: 'Bash', parameters: BASH.input_schema, strict: false }],
    });
    // The call went back to xAI as a function call and its output; the thinking stayed behind.
    expect((second?.body.input as unknown[] | undefined)?.slice(2)).toEqual([
      { type: 'function_call', call_id: 'call_1', name: 'Bash', arguments: '{"command":"ls"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'ok' },
    ]);
    expect(daemon.sdk.ran).toContainEqual({ tool: 'Bash', input: { command: 'ls' } });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
    expect(JSON.stringify(messages)).toContain('All done.');

    // Usage counts for the Grok account, in tokens, at no cost.
    const usage = daemon.app.get<Store>(STORE).db.select().from(runUsage).where(eq(runUsage.sessionId, id)).all();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ accountId, costUsd: 0 });
    expect(usage[0]?.tokens).toBe(2 * (100 + 30 + 20));
    const lines = JSON.parse(usage[0]?.breakdown ?? '[]') as UsageLine[];
    expect(lines.map((line) => line.model)).toEqual([Model.Grok47]);
    expect(lines.reduce((sum, line) => sum + costOf(line, line.model), 0)).toBe(0);
  });

  it("gives the run Claude Code's home, the console's tools and the MCP servers a Claude run gets, and its models as Claude Code's aliases", async () => {
    const { daemon, anthropic } = await start();
    await addGrok(daemon, 'xai-one');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full }), 'hi');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, grokSession(daemon, Model.Grok46), 'hi');

    const [claude, harness] = daemon.sdk.calls;
    const home = daemon.app.get(ConsoleRelay).home;
    expect(claude?.configDir).toBe(home);
    expect(harness?.configDir).toBe(home);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual([CONSOLE_TOOLS_SERVER]);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual(Object.keys(claude?.options.mcpServers ?? {}));
    expect(harness?.options.settings).toEqual(claude?.options.settings);
    expect(harness?.options.strictMcpConfig).toBe(claude?.options.strictMcpConfig);
    expect(harness?.options.model).toBe(Model.Grok46);
    expect(harness?.options.env).toMatchObject({
      ANTHROPIC_DEFAULT_OPUS_MODEL: Model.Grok46,
      ANTHROPIC_DEFAULT_SONNET_MODEL: Model.Grok46,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: Model.Grok47Fast,
      ANTHROPIC_SMALL_FAST_MODEL: Model.Grok47Fast,
    });
    expect(harness?.options.env?.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);

    // The Claude run is unchanged: no aliases, and its request went to Anthropic.
    expect(claude?.options.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(anthropic.seen.map((one) => one.model)).toEqual([Model.Sonnet]);
  });

  it('moves a request off a rate-limited Grok account to another, and skips the limited one until its wait passes', async () => {
    const { daemon, xai } = await start();
    const first = await addGrok(daemon, 'xai-one');
    const second = await addGrok(daemon, 'xai-two');
    await api(daemon).post(`/agent-accounts/${first}/activate`);
    xai.limited.add('xai-one');
    daemon.sdk.script({ callModel: {} });
    const id = grokSession(daemon);
    const ended = await converse(daemon, id, 'hi');

    expect(ended.state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([second]);
    expect(xai.responses().map(tokenOf)).toEqual(['xai-one', 'xai-two']);
    expect(daemon.app.get(AccountsService).isLimited(first)).toBe(true);

    daemon.sdk.script({ callModel: {} });
    await converse(daemon, id, 'again');
    expect(xai.responses().map(tokenOf).slice(2)).toEqual(['xai-two']);
  });

  it('ends the run as a usage limit when every Grok account is rate limited and no other agent has room', async () => {
    const { daemon, xai, claudeId } = await start();
    await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false });
    await addGrok(daemon, 'xai-one');
    xai.limited.add('xai-one');
    daemon.sdk.script({ callModel: {} });
    const ended = await converse(daemon, grokSession(daemon), 'hi');

    expect(ended.state).toBe('failed');
    expect(daemon.sdk.modelAnswers).toEqual([429]);
  });

  it('skips a Grok account whose sign-in xAI refuses, 401 or its bad-credentials 403, and serves the request on the next', async () => {
    const { daemon, xai } = await start();
    const first = await addGrok(daemon, 'xai-one');
    const second = await addGrok(daemon, 'xai-two');
    const third = await addGrok(daemon, 'xai-three');
    await api(daemon).post(`/agent-accounts/${first}/activate`);
    xai.refused.add('xai-one');
    xai.badCredentials.add('xai-two');
    daemon.sdk.script({ callModel: {} });
    const id = grokSession(daemon);
    const ended = await converse(daemon, id, 'hi');

    expect(ended.state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([third]);
    expect(xai.responses().map(tokenOf)).toEqual(['xai-one', 'xai-two', 'xai-three']);
    const relay = (await api(daemon).get('/relay')).body.data as { fallbacks: { account_id: string }[] };
    expect(relay.fallbacks.map((one) => one.account_id).sort()).toEqual([first, second].sort());
  });

  it("lists Grok's chat models from xAI's /models, and the console's own when that fails", async () => {
    const { daemon, xai } = await start();
    const id = await addGrok(daemon, 'xai-one');
    const grokModels = async () =>
      (
        (await api(daemon).get('/agent-accounts/models')).body.data as {
          id: string;
          agent: string;
          name: string;
          efforts: string[];
        }[]
      ).filter((one) => one.agent === Agent.Grok);

    const listed = await grokModels();
    expect(listed.map((one) => one.id)).toEqual(['grok-4.7', 'grok-4.7-build-fast', 'grok-4.20-0309-reasoning']);
    expect(listed[0]).toMatchObject({ name: 'Grok 4.7', efforts: ['low', 'medium', 'high', 'xhigh'] });
    expect(listed[2]).toMatchObject({ name: 'Grok 4.20 0309 Reasoning', efforts: ['medium'] });
    const asked = xai.seen.filter((one) => one.path === '/v1/models');
    expect(asked.map(tokenOf)).toEqual(['xai-one']);
    await grokModels();
    expect(xai.seen.filter((one) => one.path === '/v1/models')).toHaveLength(1);

    xai.modelsFail = true;
    await api(daemon).post(`/agent-accounts/${id}/usage-reads`);
    expect((await grokModels()).map((one) => one.id)).toEqual([
      Model.Grok47,
      Model.Grok47Fast,
      Model.Grok46,
      Model.Grok45,
      Model.Grok43,
      Model.GrokBuild,
    ]);
  });

  it('starts a new Session on Grok when a Grok account is the active one', async () => {
    const { daemon, claudeId } = await start();
    const id = await addGrok(daemon, 'xai-one');
    await api(daemon).post(`/agent-accounts/${id}/activate`);
    daemon.sdk.script({ callModel: {} });
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    const ended = await converse(daemon, session, 'hi');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Grok, model: Model.Grok47, account_id: id });

    await api(daemon).post(`/agent-accounts/${claudeId}/activate`);
    expect(daemon.app.get(AccountsService).newSessionModel(Model.Sonnet)).toBe(Model.Sonnet);

    // A Repo's own Claude Code model stays while Claude Code has an account; with it turned off, the Session goes on
    // the agent that has one rather than on Claude Code, which could not run it.
    await api(daemon).post(`/agent-accounts/${id}/activate`);
    expect(daemon.app.get(AccountsService).newSessionModel(Model.Sonnet, true)).toBe(Model.Sonnet);
    expect((await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false })).status).toBe(200);
    expect(daemon.app.get(AccountsService).newSessionModel(Model.Sonnet, true)).toBe(Model.Grok47);
  });
});

describe('Anthropic Messages to OpenAI Responses for xAI', () => {
  const GROK = { efforts: ['low', 'medium', 'high', 'xhigh'], maxOutput: 65_536 };

  it('carries images, tool results with media, reminders and a forced tool, and clamps the effort to the model', () => {
    const long = `mcp__${'server'.repeat(12)}__read_page`;
    const out = toResponses(
      {
        max_tokens: 128_000,
        thinking: { type: 'enabled', budget_tokens: 64_000 },
        system: [
          { type: 'text', text: 'x-anthropic-billing-header: cc_version=1' },
          { type: 'text', text: 'Be brief.' },
        ],
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
              { type: 'text', text: 'what is this?' },
            ],
          },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hmm', signature: 'sig' },
              { type: 'text', text: 'Reading.' },
              { type: 'tool_use', id: 'toolu_1', name: long, input: { url: 'https://example.com' } },
            ],
          },
          { role: 'system', content: 'Mind the budget.' },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_1',
                content: [
                  { type: 'text', text: 'page' },
                  { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
                ],
              },
            ],
          },
        ],
        tools: [
          { name: long, description: 'Reads a page', input_schema: { type: 'object' } },
          { type: 'web_search_20250305', name: 'web_search' },
        ],
        tool_choice: { type: 'tool', name: long, disable_parallel_tool_use: true },
      },
      'grok-4.6',
      GROK,
      'conv-1',
    );
    const short = `mcp__read_page`;
    expect(out).toMatchObject({
      max_output_tokens: 65_536,
      reasoning: { effort: 'xhigh' },
      parallel_tool_calls: false,
      tool_choice: { type: 'function', name: short },
      prompt_cache_key: 'conv-1',
      tools: [{ type: 'function', name: short, parameters: { type: 'object', properties: {} }, strict: false }],
    });
    expect(out.input).toEqual([
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Be brief.' }] },
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
          { type: 'input_text', text: 'what is this?' },
        ],
      },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Reading.' }] },
      { type: 'function_call', call_id: 'toolu_1', name: short, arguments: '{"url":"https://example.com"}' },
      {
        type: 'function_call_output',
        call_id: 'toolu_1',
        output: [
          { type: 'input_text', text: 'page' },
          { type: 'input_image', image_url: 'data:image/jpeg;base64,BBBB' },
        ],
      },
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '<system-reminder>\nMind the budget.\n</system-reminder>' }],
      },
    ]);
    // A model that takes no reasoning setting gets none.
    expect(
      toResponses({ messages: [] }, 'grok-build-0.1', { efforts: [], maxOutput: 256_000 }, null),
    ).not.toHaveProperty('reasoning');
  });

  it('answers a long tool name with the name Claude Code declared, and an incomplete answer as max_tokens', () => {
    const long = `mcp__${'server'.repeat(12)}__read_page`;
    const request = { tools: [{ name: long, input_schema: { type: 'object' } }] };
    const translator = new ResponsesToAnthropic(request, 'grok-4.7');
    const events = [
      { type: 'response.created', response: { id: 'resp_1', model: 'grok-4.7' } },
      { type: 'response.output_item.added', output_index: 0, item: { id: 'msg_1', type: 'message' } },
      // Nothing streamed: the whole text comes with the item's done.
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { id: 'msg_1', type: 'message', content: [{ type: 'output_text', text: 'Reading.' }] },
      },
      {
        type: 'response.output_item.done',
        output_index: 1,
        item: { id: 'fc_1', type: 'function_call', call_id: 'call_9', name: 'mcp__read_page', arguments: '{}' },
      },
      {
        type: 'response.incomplete',
        response: {
          incomplete_details: { reason: 'max_output_tokens' },
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
    ].flatMap((one) => translator.push(JSON.stringify(one)));
    const message = collectMessage([...events, ...translator.end()]);
    expect(message).toMatchObject({
      id: 'resp_1',
      model: 'grok-4.7',
      content: [
        { type: 'text', text: 'Reading.' },
        { type: 'tool_use', id: 'call_9', name: long, input: {} },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const cut = new ResponsesToAnthropic({}, 'grok-4.7');
    const cutEvents = [
      { type: 'response.created', response: { id: 'resp_2' } },
      { type: 'response.output_text.delta', delta: 'Half' },
      { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } },
    ].flatMap((one) => cut.push(JSON.stringify(one)));
    expect(collectMessage(cutEvents)).toMatchObject({
      content: [{ type: 'text', text: 'Half' }],
      stop_reason: 'max_tokens',
    });
  });
});
