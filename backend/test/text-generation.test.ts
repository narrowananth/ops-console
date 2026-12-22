import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { AGENT_RUNTIME_DEFAULTS, ConnectorId, HealthStatus, PrState } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { connectors } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';
import { TextGenerationService, textGeneratorKey } from '../src/text-generation/text-generation.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';
import { FakeClaudeCredentials } from './fakes/claude-credentials';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost, hostPr } from './fakes/git-host';
import { FakeKeychain } from './fakes/keychain';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const KEY = 'sk-text-generator-test';

/** What the stand-in answers to a generation: a reply text, or an HTTP status with an error message. */
type Answer = { text: string; finish?: string } | { status: number; message: string };

/**
 * A stand-in model API: OpenAI-compatible under `/v1`, Anthropic under `/anthropic/v1`, and `/moved/v1`, which
 * redirects. It answers only `KEY`, and keeps every prompt it was sent.
 */
class StandIn {
  readonly prompts: string[] = [];
  readonly calls = { models: 0 };
  answers: Answer[] = [];
  /** Answers every generation when no queued answer is left. */
  fallback: Answer = { text: '{"title":"Checkout totals"}' };
  url = '';
  private server: Server | null = null;

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.server?.close(resolve));
  }

  private async handle(req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', this.url);
    if (url.pathname.startsWith('/moved/')) {
      res.writeHead(302, { location: `${this.url}/v1/models` });
      res.end();
      return;
    }
    const anthropic = url.pathname.startsWith('/anthropic/');
    const authorized = anthropic ? req.headers['x-api-key'] === KEY : req.headers.authorization === `Bearer ${KEY}`;
    if (!authorized) return send(401, { error: { message: 'Incorrect API key provided' } });
    if (url.pathname.endsWith('/models')) {
      this.calls.models++;
      if (!anthropic) {
        return send(200, { data: [{ id: 'gpt-5' }, { id: 'gpt-5-mini' }, { id: 'babbage' }] });
      }
      // Two pages, to read them all.
      return url.searchParams.get('after_id') === 'claude-b'
        ? send(200, { data: [{ id: 'claude-haiku-5', display_name: 'Claude Haiku 5' }], has_more: false })
        : send(200, {
            data: [{ id: 'claude-b', display_name: 'Claude B' }],
            has_more: true,
            last_id: 'claude-b',
          });
    }
    const body = JSON.parse(raw) as { messages: { content: string }[] };
    this.prompts.push(body.messages[0]?.content ?? '');
    const answer = this.answers.shift() ?? this.fallback;
    if ('status' in answer) return send(answer.status, { error: { message: answer.message } });
    if (anthropic) {
      return send(200, {
        stop_reason: answer.finish === 'length' ? 'max_tokens' : 'end_turn',
        content: [{ type: 'text', text: answer.text }],
      });
    }
    return send(200, { choices: [{ finish_reason: answer.finish ?? 'stop', message: { content: answer.text } }] });
  }
}

const running: AgentDaemon[] = [];
const standIns: StandIn[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const standIn of standIns.splice(0)) await standIn.stop();
  forgetSecrets();
});

async function standIn(): Promise<StandIn> {
  const made = await new StandIn().start();
  standIns.push(made);
  return made;
}

/** Title retries wait milliseconds, not seconds. */
function fastRetries(daemon: AgentDaemon): void {
  daemon.app.get(TextGenerationService).titleRetryWaitsMs = [10, 10];
}

/** A daemon whose generators write only what a test asks for: Prompt suggestions start off unless `suggestions`. */
async function start(modules: Parameters<typeof startAgentDaemon>[0] = {}, suggestions = false) {
  const keychain = new FakeKeychain();
  const daemon = await startAgentDaemon({ keychain, ...modules });
  running.push(daemon);
  const http = api(daemon);
  const runtime = await http.patch('/settings', {
    agent_runtime: { ...AGENT_RUNTIME_DEFAULTS, prompt_suggestions: suggestions },
  });
  expect(runtime.status).toBe(200);
  return { daemon, http, keychain };
}

/** Adds an OpenAI-compatible generator on the stand-in, with `KEY`, and chooses it. */
async function chooseGenerator(http: ReturnType<typeof api>, api0: StandIn, model = 'gpt-5-mini'): Promise<string> {
  const made = await http.post('/text-generation/generators', {
    kind: 'openai_compatible',
    base_url: `${api0.url}/v1`,
    api_key: KEY,
    model,
  });
  expect(made.status).toBe(201);
  const id = made.body.data.id as string;
  const chosen = await http.patch('/settings', {
    text_generation: { generator_id: id, style: 'repo_conventions', custom_instructions: '' },
  });
  expect(chosen.status).toBe(200);
  return id;
}

describe('Text generators', () => {
  it('starts with none and Default chosen', async () => {
    const { http } = await start();
    expect((await http.get('/text-generation')).body.data).toEqual({
      generator_id: null,
      source_control_generator_id: null,
      style: 'repo_conventions',
      custom_instructions: '',
      title_instructions: '',
      transcript_instructions: '',
      generators: [],
      repos: [],
    });
  });

  it('keeps the key in the Keychain, never in an answer, and only for the endpoint it was saved for', async () => {
    const { http, keychain } = await start();
    const made = await http.post('/text-generation/generators', {
      kind: 'openai_compatible',
      base_url: 'https://api.openai.com/v1',
      api_key: KEY,
    });
    expect(made.status).toBe(201);
    const id = made.body.data.id as string;
    expect(made.body.data).toEqual({
      id,
      kind: 'openai_compatible',
      label: null,
      base_url: 'https://api.openai.com/v1',
      account_id: null,
      model: null,
      enabled: true,
      has_key: true,
      last_error: null,
    });
    expect(keychain.values.get(textGeneratorKey(id))).toBe(KEY);
    expect(JSON.stringify((await http.get('/text-generation')).body)).not.toContain(KEY);

    const labelled = await http.patch(`/text-generation/generators/${id}`, { label: 'Work OpenAI', model: 'gpt-5' });
    expect(labelled.body.data).toMatchObject({ label: 'Work OpenAI', model: 'gpt-5', has_key: true });

    const moved = await http.patch(`/text-generation/generators/${id}`, { base_url: 'https://openrouter.ai/api/v1' });
    expect(moved.body.data.has_key).toBe(false);
    expect(keychain.values.has(textGeneratorKey(id))).toBe(false);
  });

  it('refuses a base URL with a query, a password or another scheme', async () => {
    const { http } = await start();
    for (const base_url of [
      'https://api.example.com/v1?x=1',
      'https://me:pw@api.example.com/v1',
      'ftp://example.com',
    ]) {
      const refused = await http.post('/text-generation/generators', { kind: 'openai_compatible', base_url });
      expect([refused.status, refused.body.error.code]).toEqual([400, 'validation_failed']);
    }
  });

  it('removes a generator with its key, and a choice of it falls back to Default', async () => {
    const { http, keychain } = await start();
    const api0 = await standIn();
    const id = await chooseGenerator(http, api0);
    expect((await http.delete(`/text-generation/generators/${id}`)).status).toBe(204);
    expect(keychain.values.has(textGeneratorKey(id))).toBe(false);
    const view = (await http.get('/text-generation')).body.data;
    expect([view.generator_id, view.generators]).toEqual([null, []]);
    expect((await http.delete(`/text-generation/generators/${id}`)).status).toBe(404);
  });

  it('lists models A→Z, keeps the list until Refresh, and tests with a cheap model', async () => {
    const { http } = await start();
    const api0 = await standIn();
    const id = await chooseGenerator(http, api0, 'gpt-5');
    const listed = await http.post('/text-generation/models', { id });
    expect(listed.body.data.models.map((one: { id: string }) => one.id)).toEqual(['babbage', 'gpt-5', 'gpt-5-mini']);
    await http.post('/text-generation/models', { id });
    expect(api0.calls.models).toBe(1);
    await http.post('/text-generation/models', { id, refresh: true });
    expect(api0.calls.models).toBe(2);

    api0.answers.push({ text: 'OK' });
    const tested = await http.post('/text-generation/models', { id, test: true });
    expect(tested.body.data.tested_model).toBe('gpt-5');
    expect(api0.prompts.at(-1)).toBe('Reply with OK.');

    // An unsaved generator with no model picks a cheap one.
    api0.answers.push({ text: 'OK' });
    const unsaved = await http.post('/text-generation/models', {
      kind: 'openai_compatible',
      base_url: `${api0.url}/v1`,
      api_key: KEY,
      test: true,
    });
    expect(unsaved.body.data.tested_model).toBe('gpt-5-mini');
  });

  it('sends the saved key only to the base URL it was saved for', async () => {
    const { http } = await start();
    const api0 = await standIn();
    const id = await chooseGenerator(http, api0);
    const same = await http.post('/text-generation/models', {
      id,
      kind: 'openai_compatible',
      base_url: `${api0.url}/v1`,
    });
    expect(same.status).toBe(200);
    const other = await http.post('/text-generation/models', {
      id,
      kind: 'openai_compatible',
      base_url: `${api0.url}/v1/`,
    });
    expect([other.status, other.body.error.code]).toEqual([502, 'upstream_failed']);
    expect(other.body.error.message).toMatch(/rejected the API key: Incorrect API key provided$/);
  });

  it('says why a call failed: a refused redirect, an output limit, no answer', async () => {
    const { http } = await start();
    const api0 = await standIn();
    const moved = await http.post('/text-generation/models', {
      kind: 'openai_compatible',
      base_url: `${api0.url}/moved/v1`,
      api_key: KEY,
    });
    expect(moved.body.error.message).toBe(
      `Couldn't reach 127.0.0.1:${new URL(api0.url).port}. Check the base URL and your connection.`,
    );

    api0.answers.push({ text: 'O', finish: 'length' });
    const cut = await http.post('/text-generation/models', {
      kind: 'openai_compatible',
      base_url: `${api0.url}/v1`,
      api_key: KEY,
      test: true,
      model: 'gpt-5',
    });
    expect(cut.body.error.message).toMatch(/reached its output limit\.$/);

    const nothing = await http.post('/text-generation/models', {
      kind: 'openai_compatible',
      base_url: 'http://127.0.0.1:9/v1',
    });
    expect(nothing.status).toBe(502);
  });

  it("reads every page of Anthropic's models and writes through its Messages API", async () => {
    const { http } = await start();
    const api0 = await standIn();
    const made = await http.post('/text-generation/generators', {
      kind: 'anthropic',
      base_url: `${api0.url}/anthropic/v1`,
      api_key: KEY,
    });
    const id = made.body.data.id as string;
    api0.answers.push({ text: 'OK' });
    const tested = await http.post('/text-generation/models', { id, test: true });
    expect(tested.body.data).toEqual({
      models: [
        { id: 'claude-b', name: 'Claude B' },
        { id: 'claude-haiku-5', name: 'Claude Haiku 5' },
      ],
      tested_model: 'claude-haiku-5',
    });
  });
});

describe('Prompt suggestions', () => {
  it('predict the next message after a turn with the title generator, masked, until the setting is off', async () => {
    const { daemon, http } = await start({}, true);
    const api0 = await standIn();
    await chooseGenerator(http, api0);
    rememberSecret('hunter2-password');
    api0.fallback = { text: '{"suggestion":"Now apply the fix to hunter2-password and open a pull request"}' };
    daemon.sdk.script({ text: 'The coupon rounds down. Shall I fix it?' });
    const id = daemon.createSession();
    expect((await http.get(`/sessions/${id}/prompt-suggestion`)).body.data).toBeNull();
    await converse(daemon, id, 'Why is the checkout total wrong after a coupon?');
    const suggestion = await until(
      async () => (await http.get(`/sessions/${id}/prompt-suggestion`)).body.data,
      (one) => one !== null,
      'the suggestion',
    );
    expect(suggestion).toEqual({
      at: expect.any(String),
      text: 'Now apply the fix to [redacted] and open a pull request',
    });
    const prompt = api0.prompts.find((one) => one.includes('Predict the next message')) ?? '';
    expect(prompt).toContain('ASSISTANT:\nThe coupon rounds down. Shall I fix it?');

    await http.patch('/settings', { agent_runtime: { ...AGENT_RUNTIME_DEFAULTS, prompt_suggestions: false } });
    daemon.sdk.script({ text: 'Fixed.' });
    await converse(daemon, id, 'Yes, fix it');
    expect((await http.get(`/sessions/${id}/prompt-suggestion`)).body.data).toBeNull();
    expect((await http.get('/sessions/nope/prompt-suggestion')).status).toBe(404);
  });

  it('need a text generator, and a failed one leaves its row in Settings clean', async () => {
    const { daemon, http } = await start({}, true);
    daemon.sdk.script({ text: 'Done.' });
    const id = daemon.createSession();
    await converse(daemon, id, 'Fix the coupon total');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await http.get(`/sessions/${id}/prompt-suggestion`)).body.data).toBeNull();

    const api0 = await standIn();
    const generator = await chooseGenerator(http, api0);
    api0.fallback = { status: 500, message: 'down' };
    daemon.sdk.script({ text: 'Done again.' });
    await converse(daemon, id, 'Round the tax');
    await until(
      async () => api0.prompts.filter((one) => one.includes('Predict the next message')).length,
      (count) => count > 0,
      'the suggestion prompt',
    );
    expect((await http.get(`/sessions/${id}/prompt-suggestion`)).body.data).toBeNull();
    const row = (await http.get('/text-generation')).body.data.generators.find(
      (one: { id: string }) => one.id === generator,
    );
    expect(row.last_error).toBeNull();
  });
});

/** Anthropic as the Console relay reaches it: it answers the account token `tok-generator` only. */
async function fakeAnthropic(): Promise<{ url: string; seen: { path: string; token: string }[] }> {
  const seen: { path: string; token: string }[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      for await (const _ of req);
      const token = String(req.headers.authorization ?? '').replace('Bearer ', '');
      seen.push({ path: req.url ?? '', token });
      res.writeHead(token === 'tok-generator' ? 200 : 401, { 'content-type': 'application/json' });
      if (token !== 'tok-generator') return res.end(JSON.stringify({ error: { message: 'no' } }));
      if (req.url?.startsWith('/v1/models'))
        return res.end(JSON.stringify({ data: [{ id: 'claude-haiku-5', display_name: 'Claude Haiku 5' }] }));
      res.end(
        JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"title":"Relay title"}' }] }),
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  standIns.push({ stop: () => new Promise<void>((resolve) => server.close(() => resolve())) } as StandIn);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe('Agent account generators', () => {
  it("write with a signed-in account's own sign-in through the Console relay, with no key of their own", async () => {
    const upstream = await fakeAnthropic();
    const credentials = new FakeClaudeCredentials();
    const keychain = new FakeKeychain();
    const daemon = await startAgentDaemon({ keychain, relay: { upstream: upstream.url, credentials } });
    running.push(daemon);
    credentials.claude.set(daemon.home, { accessToken: 'tok-generator', expiresAt: Date.now() + 3_600_000 });
    const http = api(daemon);
    const account = (await http.get('/agent-accounts')).body.data[0] as { id: string; label: string };

    const refused = await http.post('/text-generation/generators', {
      kind: 'agent_account',
      account_id: account.id,
      base_url: 'https://api.example.com/v1',
    });
    expect(refused.status).toBe(400);
    expect((await http.post('/text-generation/models', { account_id: 'nobody' })).status).toBe(400);

    const listed = await http.post('/text-generation/models', { account_id: account.id });
    expect(listed.body.data.models).toEqual([{ id: 'claude-haiku-5', name: 'Claude Haiku 5' }]);

    const made = await http.post('/text-generation/generators', {
      kind: 'agent_account',
      account_id: account.id,
      model: 'claude-haiku-5',
    });
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({
      kind: 'agent_account',
      account_id: account.id,
      base_url: '',
      has_key: false,
    });
    expect(made.body.data.label).toContain(account.label);
    const id = made.body.data.id as string;
    expect((await http.patch(`/text-generation/generators/${id}`, { api_key: KEY })).status).toBe(400);
    await http.patch('/settings', {
      text_generation: { generator_id: id, style: 'repo_conventions', custom_instructions: '' },
    });

    const title = await daemon.app.get(TextGenerationService).sessionTitle('Fix the checkout totals');
    expect(title).toBe('Relay title');
    expect(upstream.seen.at(-1)).toEqual({ path: '/v1/messages', token: 'tok-generator' });
    // The relay key it used is refused once the call ended.
    expect(JSON.stringify((await http.get('/text-generation')).body)).not.toContain('ocr-');
  });
});

describe('Session titles', () => {
  it("come from the chosen generator, not Claude Code's name, and are masked", async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    await chooseGenerator(http, api0);
    rememberSecret('hunter2-password');
    api0.answers.push({ text: 'Here it is: {"title":"Checkout hunter2-password totals","needsRefinement":false}' });
    daemon.sdk.script({ aiTitle: 'Claude name' }, { text: 'Done.' });
    const id = daemon.createSession();
    await converse(daemon, id, 'can you please look at why the checkout total is wrong after a coupon');
    const session = await until(
      async () => (await http.get(`/sessions/${id}`)).body.data,
      (one) => one.title !== 'Why the checkout total is wrong after a coupon',
      'the generated title',
    );
    expect(session.title).toBe('Checkout [redacted] totals');
    expect(api0.prompts[0]).toContain('why the checkout total is wrong after a coupon');
  });

  it("fall back to Claude Code's name when the generator fails, and the failure shows in Settings", async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    const generator = await chooseGenerator(http, api0);
    fastRetries(daemon);
    // Three tries, each rate-limited.
    api0.answers.push(...Array.from({ length: 3 }, () => ({ status: 429, message: 'slow down' })));
    daemon.sdk.script({ aiTitle: 'Coupon totals' }, { text: 'Done.' });
    const id = daemon.createSession();
    await converse(daemon, id, 'Fix the coupon total');
    await until(
      async () => (await http.get(`/sessions/${id}`)).body.data.title,
      (title) => title === 'Coupon totals',
      "Claude Code's name",
    );
    const row = (await http.get('/text-generation')).body.data.generators.find(
      (one: { id: string }) => one.id === generator,
    );
    expect(row.last_error).toBe(`127.0.0.1:${new URL(api0.url).port} is rate-limiting requests: slow down`);
    expect(api0.prompts).toHaveLength(3);
  });

  it('try again after a passing failure, and not after a refused key', async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    await chooseGenerator(http, api0);
    fastRetries(daemon);
    api0.answers.push({ status: 503, message: 'busy' }, { text: '{"title":"Coupon rounding"}' });
    daemon.sdk.script({ text: 'Done.' });
    const first = daemon.createSession();
    await converse(daemon, first, 'Fix the coupon total');
    await until(
      async () => (await http.get(`/sessions/${first}`)).body.data.title,
      (title) => title === 'Coupon rounding',
      'the title from the second try',
    );

    api0.answers.push({ status: 401, message: 'Incorrect API key provided' });
    daemon.sdk.script({ text: 'Done.' });
    const second = daemon.createSession();
    const before = api0.prompts.length;
    await converse(daemon, second, 'Round the tax');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(api0.prompts.length - before).toBe(1);
  });

  it("follow the Session title instructions, the Repo's own over the console's, and leave the Repo's name out", async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    await chooseGenerator(http, api0);
    const global = (await http.get('/text-generation')).body.data;
    await http.patch('/settings', {
      text_generation: {
        generator_id: global.generator_id,
        style: global.style,
        custom_instructions: '',
        title_instructions: 'Start with an emoji.',
      },
    });
    daemon.sdk.script({ text: 'Done.' });
    const id = daemon.createSession();
    await converse(daemon, id, 'Fix the coupon total');
    await until(
      async () => api0.prompts.length,
      (count) => count > 0,
      'the title prompt',
    );
    expect(api0.prompts[0]).toContain('Title instructions from the user:\nStart with an emoji.');
    expect(api0.prompts[0]).toContain('Never include the Repo name ("fixture")');

    const repoId = (await http.get(`/sessions/${id}`)).body.data.repo_id as string;
    const own = await http.put(`/text-generation/repos/${repoId}`, { title_instructions: 'Use French.' });
    expect(own.body.data).toMatchObject({ repo_id: repoId, title_instructions: 'Use French.', generator_id: null });
    daemon.sdk.script({ text: 'Done.' });
    const next = daemon.createSession();
    await converse(daemon, next, 'Round the tax');
    await until(
      async () => api0.prompts.length,
      (count) => count > 1,
      'the second title prompt',
    );
    expect(api0.prompts[1]).toContain('Title instructions from the user:\nUse French.');
    expect(api0.prompts[1]).not.toContain('Start with an emoji.');

    expect((await http.delete(`/text-generation/repos/${repoId}`)).status).toBe(204);
    expect((await http.get(`/text-generation/repos/${repoId}`)).body.data.title_instructions).toBeNull();
    expect((await http.get('/text-generation')).body.data.repos).toEqual([]);
    expect((await http.put('/text-generation/repos/nope', {})).status).toBe(404);
  });

  it("use the Repo's own generator, or Default for it, over the console's choice", async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    await chooseGenerator(http, api0);
    const repoId = (await http.get(`/sessions/${daemon.createSession()}`)).body.data.repo_id as string;
    expect((await http.put(`/text-generation/repos/${repoId}`, { generator_id: 'default' })).status).toBe(200);
    daemon.sdk.script({ text: 'Done.' });
    const id = daemon.createSession();
    const session = await converse(daemon, id, 'Fix the coupon total');
    expect(session.title).toBe('Fix the coupon total');
    expect(api0.prompts).toEqual([]);
    const refused = await http.put(`/text-generation/repos/${repoId}`, { generator_id: 'missing' });
    expect([refused.status, refused.body.error.code]).toEqual([400, 'validation_failed']);
  });

  it('regenerate from the whole conversation, keep a title the generator gives back, and need a generator', async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    daemon.sdk.script({ text: 'The coupon rounds down.' }, { text: 'Tax now rounds half up.' });
    const id = daemon.createSession();
    await converse(daemon, id, 'Fix the coupon total');
    await converse(daemon, id, 'Now round the tax as well');
    const without = await http.post(`/sessions/${id}/title/regenerate`, {});
    expect([without.status, without.body.error.code]).toEqual([409, 'invalid_state']);

    await chooseGenerator(http, api0);
    api0.answers.push({ text: '{"title":"Coupon and tax rounding","needsRefinement":false}' });
    const renamed = await http.post(`/sessions/${id}/title/regenerate`, {});
    expect(renamed.body.data).toEqual({ outcome: 'renamed', title: 'Coupon and tax rounding' });
    expect((await http.get(`/sessions/${id}`)).body.data.title).toBe('Coupon and tax rounding');
    const prompt = api0.prompts.at(-1) ?? '';
    expect(prompt).toContain('The previous title was "Fix the coupon total"');
    expect(prompt).toContain('USER:\nNow round the tax as well');
    expect(prompt).toContain('ASSISTANT:\nThe coupon rounds down.');

    api0.answers.push({ text: '{"title":"Coupon and tax rounding"}' });
    const same = await http.post(`/sessions/${id}/title/regenerate`, {});
    expect(same.body.data).toEqual({ outcome: 'unchanged', title: 'Coupon and tax rounding' });
  });

  it('keep the first-sentence title with an off generator', async () => {
    const { daemon, http } = await start();
    const api0 = await standIn();
    const generator = await chooseGenerator(http, api0);
    await http.patch(`/text-generation/generators/${generator}`, { enabled: false });
    daemon.sdk.script({ text: 'Done.' });
    const id = daemon.createSession();
    const session = await converse(daemon, id, 'Fix the coupon total');
    expect(session.title).toBe('Fix the coupon total');
    expect(api0.prompts).toEqual([]);
  });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

/** A daemon with GitHub connected, a Repo with `AGENTS.md` and an origin, and a Session on branch `work`. */
async function startRepo() {
  const hosts = new FakeGitHost();
  const { daemon, http, keychain } = await start({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts, opener: async () => {} }),
    ],
  });
  daemon.app.get<Store>(STORE).write((tx) => {
    tx.update(connectors)
      .set({ status: HealthStatus.Ok, login: 'octo-operator' })
      .where(eq(connectors.id, ConnectorId.Github))
      .run();
  });
  const dir = path.join(await tempDir('ops-console-git-'), 'orders-api');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  // The operator's git identity, which a fresh CI machine has none of: the console commits as the operator.
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  await writeFile(path.join(dir, 'AGENTS.md'), 'Subjects start with the area, like "Checkout: ".\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Checkout: first');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;
  const remote = path.join(await tempDir('ops-console-origin-'), 'orders-api.git');
  git(path.dirname(remote), 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'remote', 'set-url', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'switch', '-q', '-c', 'work');
  await writeFile(path.join(dir, 'fix.txt'), 'fixed\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Checkout: fix the total');
  git(dir, 'switch', '-q', 'main');
  hosts.prs.push(hostPr(7, { title: 'Checkout: round coupons', state: PrState.Merged }));
  const id = (await http.post('/sessions', { repo_id: repoId, branch: 'work' })).body.data.id as string;
  return { daemon, http, keychain, hosts, repoId, id, tree: path.join(daemon.dataDir, 'session-worktrees', id) };
}

describe('Commits and pull requests', () => {
  it("write a blank commit message and a new branch's name in the Repo's conventions", async () => {
    const ctx = await startRepo();
    const api0 = await standIn();
    await chooseGenerator(ctx.http, api0);
    await writeFile(path.join(ctx.tree, 'coupon.ts'), 'export const coupon = 1;\n');
    api0.answers.push({
      text: '```json\n{"subject":"Checkout: add the coupon constant.","body":"- one constant","branch":"Coupon Constant"}\n```',
    });
    const done = await ctx.http.post(`/sessions/${ctx.id}/commit`, { new_branch: true });
    expect(done.status).toBe(201);
    expect(done.body.data).toMatchObject({
      message: 'Checkout: add the coupon constant\n\n- one constant',
      branch: 'ops/coupon-constant',
    });
    expect(git(ctx.tree, 'log', '-1', '--format=%B').trim()).toBe(
      'Checkout: add the coupon constant\n\n- one constant',
    );
    const prompt = api0.prompts[0] ?? '';
    expect(prompt).toContain('Return a JSON object with keys: subject, body, branch.');
    expect(prompt).toContain('coupon.ts');
    expect(prompt).toContain('Recent commit subjects from this repository:\nCheckout: fix the total\nCheckout: first');
    expect(prompt).toContain('Recent pull request titles from this repository:\nCheckout: round coupons');
    expect(prompt).toContain('Subjects start with the area');
  });

  it('name a new branch from a typed message, and lowercase a Conventional Commits description', async () => {
    const ctx = await startRepo();
    const api0 = await standIn();
    await chooseGenerator(ctx.http, api0);
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    api0.answers.push({ text: '{"branch":"round-coupons"}' });
    const typed = await ctx.http.post(`/sessions/${ctx.id}/commit`, { message: 'Round the coupons', new_branch: true });
    expect(typed.body.data).toMatchObject({ message: 'Round the coupons', branch: 'ops/round-coupons' });

    await ctx.http.patch('/settings', {
      text_generation: {
        generator_id: (await ctx.http.get('/text-generation')).body.data.generator_id,
        style: 'conventional_commits',
        custom_instructions: '',
      },
    });
    await writeFile(path.join(ctx.tree, 'b.txt'), 'b\n');
    api0.answers.push({ text: '{"subject":"feat(checkout): Add b","body":""}' });
    const blank = await ctx.http.post(`/sessions/${ctx.id}/commit`, {});
    expect(blank.body.data.message).toBe('feat(checkout): add b');
    expect(api0.prompts.at(-1)).toContain('Use Conventional Commits');
  });

  it('fall back to the file names when the generator fails', async () => {
    const ctx = await startRepo();
    const api0 = await standIn();
    await chooseGenerator(ctx.http, api0);
    await writeFile(path.join(ctx.tree, 'c.txt'), 'c\n');
    api0.answers.push({ text: 'no JSON here' });
    const done = await ctx.http.post(`/sessions/${ctx.id}/commit`, {});
    expect(done.body.data.message).toBe('Update c.txt');
    const row = (await ctx.http.get('/text-generation')).body.data.generators[0];
    expect(row.last_error).toMatch(/returned invalid structured output\.$/);
  });

  it("write a pull request's title and description from the branch, with the operator's own instructions", async () => {
    const ctx = await startRepo();
    const api0 = await standIn();
    const id = await chooseGenerator(ctx.http, api0);
    await ctx.http.patch('/settings', {
      text_generation: { generator_id: id, style: 'custom', custom_instructions: 'Leave the body empty.' },
    });
    api0.answers.push({ text: '{"title":"Fix the checkout total\\nsecond line","body":""}' });
    const draft = await ctx.http.post(`/sessions/${ctx.id}/pull-request-draft`, { base_branch: 'main' });
    expect(draft.body.data).toEqual({ title: 'Fix the checkout total', description: '' });
    const prompt = api0.prompts[0] ?? '';
    expect(prompt).toContain('Checkout: fix the total');
    expect(prompt).toContain('fix.txt');
    expect(prompt).toContain('Leave the body empty.');
    expect(prompt).toContain('where they conflict with this default body format');
  });

  it('copy the commits into the pull request with Default chosen', async () => {
    const ctx = await startRepo();
    const draft = await ctx.http.post(`/sessions/${ctx.id}/pull-request-draft`, { base_branch: 'main' });
    expect(draft.body.data).toEqual({ title: 'Checkout: fix the total', description: '' });
  });
});

describe('Review guides', () => {
  it("walk a pull request's diff in stops that place every changed file once, and need a generator", async () => {
    const ctx = await startRepo();
    ctx.hosts.files = [
      { name: 'src/total.ts', additions: 2, deletions: 0, lines: [{ sign: '+', text: 'export const total = 1;' }] },
      { name: 'src/total.test.ts', additions: 4, deletions: 0, lines: [{ sign: '+', text: "it('adds', () => {});" }] },
      { name: 'README.md', additions: 1, deletions: 0, lines: [{ sign: '+', text: 'Totals round.' }] },
    ];
    ctx.hosts.comments.set(7, [
      {
        id: '1',
        parent_id: null,
        author: 'colleague',
        body: 'Rounding goes half-up, settled.',
        file_path: 'src/total.ts',
        line: 1,
        resolved: true,
        outdated: null,
        hunk: null,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ]);
    const url = `/repos/${ctx.repoId}/pull-requests/7/review-guide`;
    expect((await ctx.http.get(url)).body.data).toBeNull();
    const refused = await ctx.http.post(url, {});
    expect([refused.status, refused.body.error.message]).toEqual([409, expect.stringContaining('text generator')]);

    const api0 = await standIn();
    await chooseGenerator(ctx.http, api0);
    api0.answers.push({
      text: JSON.stringify({
        stops: [
          {
            title: 'Totals round half-up',
            summary: 'The total is rounded once.',
            attention: { kind: 'contract', note: 'Callers now get whole numbers.' },
            files: [
              { path: 'src/total.ts', note: 'the rounding' },
              { path: 'src/elsewhere.ts', note: 'not in this pull request' },
            ],
            questions: ['Why round here?', 'Why not in the client?', 'A third one'],
          },
          {
            title: 'The test',
            summary: 'Proves it.',
            attention: null,
            files: [{ path: 'src/total.ts', note: 'again' }],
          },
        ],
      }),
    });
    const made = await ctx.http.post(url, {});
    expect(made.status).toBe(200);
    expect(made.body.data).toMatchObject({ head_sha: 'sha-7-a', stale: false });
    expect(made.body.data.stops).toEqual([
      {
        title: 'Totals round half-up',
        summary: 'The total is rounded once.',
        attention: { kind: 'contract', note: 'Callers now get whole numbers.' },
        files: [{ path: 'src/total.ts', note: 'the rounding' }],
        questions: ['Why round here?', 'Why not in the client?'],
      },
      {
        title: 'The test',
        summary: 'Proves it.',
        attention: null,
        files: [
          { path: 'src/total.test.ts', note: '' },
          { path: 'README.md', note: '' },
        ],
        questions: [],
      },
    ]);
    const prompt = api0.prompts.at(-1) ?? '';
    expect(prompt).toContain('guided tour of pull request #7');
    expect(prompt).toContain('+export const total = 1;');
    expect(prompt).toContain('src/total.ts: Rounding goes half-up, settled.');
    expect((await ctx.http.get(url)).body.data.stops).toHaveLength(2);

    api0.answers.push({ text: '{"stops":[]}' });
    const empty = await ctx.http.post(url, {});
    expect(empty.status).toBe(502);
    expect((await ctx.http.get(url)).body.data.stops).toHaveLength(2);
  });
});

describe('Transcript cleanup', () => {
  it("tidies dictated text with the title generator, the draft around it as context, and the operator's rules", async () => {
    const { http } = await start();
    const refused = await http.post('/text-generation/transcript-cleanup', { transcript: 'um make it 42 sorry 24' });
    expect([refused.status, refused.body.error.message]).toEqual([409, expect.stringContaining('text generator')]);

    const api0 = await standIn();
    const id = await chooseGenerator(http, api0);
    api0.answers.push({ text: '{"transcription":"Make it 24."}' });
    const done = await http.post('/text-generation/transcript-cleanup', {
      transcript: 'um make it 42 sorry 24',
      before: 'Set the retry count.',
      after: 'Then deploy.',
    });
    expect([done.status, done.body.data]).toEqual([200, { text: 'Make it 24.' }]);
    const prompt = api0.prompts.at(-1) ?? '';
    expect(prompt).toContain('Clean this speech-to-text transcript.');
    expect(prompt).toContain('<transcript>\num make it 42 sorry 24\n</transcript>');
    expect(prompt).toContain('<composer_before>\nSet the retry count.\n</composer_before>');

    await http.patch('/settings', {
      text_generation: {
        generator_id: id,
        style: 'repo_conventions',
        custom_instructions: '',
        transcript_instructions: 'Keep British spelling.',
      },
    });
    api0.answers.push({ text: '{"transcription":"  "}' });
    const blank = await http.post('/text-generation/transcript-cleanup', { transcript: 'colour it red' });
    expect(blank.body.data).toEqual({ text: 'colour it red' });
    expect(api0.prompts.at(-1)).toMatch(/^Keep British spelling\./);
    expect(api0.prompts.at(-1)).not.toContain('Clean this speech-to-text transcript.');

    api0.answers.push({ status: 500, message: 'overloaded' });
    expect((await http.post('/text-generation/transcript-cleanup', { transcript: 'a' })).status).toBe(502);
  });
});
