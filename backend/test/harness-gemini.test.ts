import { AccessMode, Agent, InteractionMode, Model } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { BYPASS_SIGNATURE } from '../src/accounts/harness/google-content';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { costOf, type UsageLine } from '../src/agent/pricing';
import { CONSOLE_TOOLS_SERVER } from '../src/agent/pull-request-tool';
import { runUsage } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
import { FakeAnthropic } from './fakes/anthropic';
import { FakeClaudeCredentials } from './fakes/claude-credentials';
import { FakeCloudCode, type Seen } from './fakes/cloud-code';

const BASH = {
  name: 'Bash',
  description: 'Runs a shell command',
  input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0)) await item.stop();
});

type Ctx = { daemon: AgentDaemon; google: FakeCloudCode; anthropic: FakeAnthropic; claudeId: string };

/** A daemon with its Claude account, the Console relay in front of a fake Anthropic, and Code Assist faked. */
async function start(): Promise<Ctx> {
  const google = new FakeCloudCode();
  await google.start();
  running.push({ stop: () => google.close() });
  const anthropic = new FakeAnthropic();
  await anthropic.start();
  running.push({ stop: () => anthropic.close() });
  const credentials = new FakeClaudeCredentials();
  const daemon = await startAgentDaemon({
    relay: { upstream: anthropic.url, credentials },
    signIns: { [Agent.Gemini]: { codeAssistUrl: google.url, tokenUrl: `${google.url}/token` } },
  });
  running.push(daemon);
  // The client secret the operator saves once; refreshes take it.
  await daemon.app.get<Keychain>(KEYCHAIN).set(`oauth-client:${Agent.Gemini}`, 'test-client-secret');
  credentials.claude.set(daemon.home, { accessToken: 'tok-claude', expiresAt: Date.now() + 3_600_000 });
  const accounts = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  return { daemon, google, anthropic, claudeId: accounts.find((one) => one.agent === Agent.Claude)?.id ?? '' };
}

/** Adds a Gemini account signed in with the Google access token `token`; Code Assist names its project. */
async function addGemini(daemon: AgentDaemon, token: string): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Gemini });
  const id: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Gemini, id, {
    access_token: token,
    refresh_token: `refresh-${token}`,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    email: `${token}@example.com`,
    plan: null,
    account_id: `sub-${token}`,
    extra: {},
  });
  await api(daemon).post(`/agent-accounts/${id}/checks`);
  return id;
}

const usedBy = (daemon: AgentDaemon, sessionId: string) =>
  daemon.app
    .get<Store>(STORE)
    .db.select()
    .from(runUsage)
    .where(eq(runUsage.sessionId, sessionId))
    .all()
    .map((one) => one.accountId);

const geminiSession = (daemon: AgentDaemon, model: string = Model.Gemini31Pro) =>
  daemon.createSession({ model, access_mode: AccessMode.Full });

const tokenOf = (seen: Seen) => String(seen.headers.authorization).replace('Bearer ', '');

describe('Google Gemini through the Claude Code harness', () => {
  it('runs a Session left in plan mode as usual: the harness has no plan mode', async () => {
    const { daemon } = await start();
    await addGemini(daemon, 'g-plan');
    daemon.sdk.script({ text: 'ok' });
    const id = geminiSession(daemon);
    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    await converse(daemon, id, 'plan it');
    expect(daemon.sdk.calls[0]?.options.permissionMode).toBe('bypassPermissions');
  });

  it("runs a Session through the relay: Code Assist with the Google token and the account's project, the answer back as Anthropic's, a tool round trip", async () => {
    const { daemon, google, anthropic } = await start();
    const accountId = await addGemini(daemon, 'g-one');
    daemon.sdk.script({ callModel: { tools: [BASH] } });
    const id = geminiSession(daemon);
    const ended = await converse(daemon, id, 'list the files');

    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Gemini, model: Model.Gemini31Pro });
    expect(anthropic.seen).toEqual([]);
    // The project comes from loadCodeAssist once, and is kept for the account.
    expect(google.calls('loadCodeAssist').map(tokenOf)).toEqual(['g-one']);
    expect(google.calls('loadCodeAssist')[0]?.body).toEqual({
      metadata: { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' },
    });
    expect(google.chats()).toHaveLength(2);
    const [first, second] = google.chats();
    expect(tokenOf(first as Seen)).toBe('g-one');
    expect(first?.headers.accept).toBe('text/event-stream');
    expect(first?.headers['user-agent']).toMatch(/^GeminiCLI\/\d+\.\d+\.\d+\/gemini-3\.1-pro-preview \(/);
    expect(first?.body).toMatchObject({
      model: Model.Gemini31Pro,
      project: 'proj-g-one',
      request: {
        systemInstruction: { role: 'user', parts: [{ text: 'You are Claude Code.' }] },
        contents: [{ role: 'user', parts: [{ text: 'list the files' }] }],
        tools: [
          {
            functionDeclarations: [
              { name: 'Bash', description: 'Runs a shell command', parametersJsonSchema: BASH.input_schema },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: 32_000 },
      },
    });
    expect(first?.body.user_prompt_id).toEqual(expect.any(String));
    // The call went back as a function call, with the signature Google's validator takes, and its response.
    const contents = (
      (second as Seen).body.request as { contents: { role: string; parts: Record<string, unknown>[] }[] }
    ).contents;
    expect(contents.slice(1)).toEqual([
      {
        role: 'model',
        parts: [
          {
            thoughtSignature: BYPASS_SIGNATURE,
            functionCall: { name: 'Bash', args: { command: 'ls' }, id: expect.any(String) },
          },
        ],
      },
      {
        role: 'user',
        parts: [{ functionResponse: { id: expect.any(String), name: 'Bash', response: { result: 'ok' } } }],
      },
    ]);
    expect(daemon.sdk.ran).toContainEqual({ tool: 'Bash', input: { command: 'ls' } });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
    expect(JSON.stringify(messages)).toContain('All done.');

    // Usage counts for the Gemini account, in tokens, at no cost.
    const usage = daemon.app.get<Store>(STORE).db.select().from(runUsage).where(eq(runUsage.sessionId, id)).all();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ accountId, costUsd: 0 });
    expect(usage[0]?.tokens).toBe(2 * (100 + 30 + 20));
    const lines = JSON.parse(usage[0]?.breakdown ?? '[]') as UsageLine[];
    expect(lines.map((line) => line.model)).toEqual([Model.Gemini31Pro]);
    expect(lines.reduce((sum, line) => sum + costOf(line, line.model), 0)).toBe(0);
  });

  it('onboards an account with no Code Assist tier and uses the project onboarding makes', async () => {
    const { daemon, google } = await start();
    await addGemini(daemon, 'g-new');
    google.newAccount = true;
    daemon.sdk.script({ callModel: {} });
    const ended = await converse(daemon, geminiSession(daemon), 'hi');

    expect(ended.state).toBe('idle');
    expect(google.calls('onboardUser')[0]?.body).toMatchObject({ tierId: 'free-tier' });
    expect(google.chats()[0]?.body.project).toBe('onboarded-project');
  });

  it("gives the run Claude Code's home, the console's tools and the MCP servers a Claude run gets, and its models as Claude Code's aliases", async () => {
    const { daemon, anthropic } = await start();
    await addGemini(daemon, 'g-one');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full }), 'hi');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, geminiSession(daemon, Model.Gemini25Pro), 'hi');

    const [claude, harness] = daemon.sdk.calls;
    const home = daemon.app.get(ConsoleRelay).home;
    expect(claude?.configDir).toBe(home);
    expect(harness?.configDir).toBe(home);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual([CONSOLE_TOOLS_SERVER]);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual(Object.keys(claude?.options.mcpServers ?? {}));
    expect(harness?.options.settings).toEqual(claude?.options.settings);
    expect(harness?.options.strictMcpConfig).toBe(claude?.options.strictMcpConfig);
    expect(harness?.options.model).toBe(Model.Gemini25Pro);
    expect(harness?.options.env).toMatchObject({
      ANTHROPIC_DEFAULT_OPUS_MODEL: Model.Gemini25Pro,
      ANTHROPIC_DEFAULT_SONNET_MODEL: Model.Gemini25Pro,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: Model.Gemini31FlashLite,
      ANTHROPIC_SMALL_FAST_MODEL: Model.Gemini31FlashLite,
    });
    expect(harness?.options.env?.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);

    // The Claude run is unchanged: no aliases, and its request went to Anthropic.
    expect(claude?.options.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(anthropic.seen.map((one) => one.model)).toEqual([Model.Sonnet]);
  });

  it('moves a request off a rate-limited Gemini account to another, and skips the limited one until its reset', async () => {
    const { daemon, google } = await start();
    const first = await addGemini(daemon, 'g-one');
    const second = await addGemini(daemon, 'g-two');
    await api(daemon).post(`/agent-accounts/${first}/activate`);
    google.limited.add('g-one');
    daemon.sdk.script({ callModel: {} });
    const id = geminiSession(daemon);
    const before = Date.now();
    const ended = await converse(daemon, id, 'hi');

    expect(ended.state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([second]);
    expect(google.chats().map(tokenOf)).toEqual(['g-one', 'g-two']);
    const accounts = daemon.app.get(AccountsService);
    expect(accounts.isLimited(first)).toBe(true);
    // The longest wait Google names (RetryInfo's 120s over the quota's 1m30s).
    expect(accounts.isLimited(first, new Date(before + 115_000))).toBe(true);

    daemon.sdk.script({ callModel: {} });
    await converse(daemon, id, 'again');
    expect(google.chats().map(tokenOf).slice(2)).toEqual(['g-two']);
  });

  it('ends the run as a usage limit when every Gemini account is rate limited and no other agent has room', async () => {
    const { daemon, google, claudeId } = await start();
    await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false });
    await addGemini(daemon, 'g-one');
    google.limited.add('g-one');
    daemon.sdk.script({ callModel: {} });
    const ended = await converse(daemon, geminiSession(daemon), 'hi');

    expect(ended.state).toBe('failed');
    expect(daemon.sdk.modelAnswers).toEqual([429]);
  });

  it('refreshes a token Google refuses with 401 once and tries again; refused again, or a 403, the account is skipped', async () => {
    const { daemon, google } = await start();
    const first = await addGemini(daemon, 'g-one');
    google.refused.add('g-one');
    daemon.sdk.script({ callModel: {} });
    const id = geminiSession(daemon);
    expect((await converse(daemon, id, 'hi')).state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([first]);
    expect(google.seen.filter((one) => one.path === '/token').map((one) => one.body.refresh_token)).toEqual([
      'refresh-g-one',
    ]);
    expect(google.chats().map(tokenOf)).toEqual(['renewed-refresh-g-one']);

    // A token still refused after its refresh, and a 403, skip the account; the next one serves.
    const second = await addGemini(daemon, 'g-two');
    const third = await addGemini(daemon, 'g-three');
    const fourth = await addGemini(daemon, 'g-four');
    await api(daemon).post(`/agent-accounts/${second}/activate`);
    google.refused.add('g-two');
    google.refused.add('renewed-refresh-g-two');
    google.forbidden.add('g-three');
    google.refused.add('renewed-refresh-g-one');
    daemon.sdk.script({ callModel: {} });
    const next = geminiSession(daemon);
    expect((await converse(daemon, next, 'hi')).state).toBe('idle');
    expect(usedBy(daemon, next)).toEqual([fourth]);
    const refreshed = google.seen.filter((one) => one.path === '/token').map((one) => one.body.refresh_token);
    expect(refreshed.filter((one) => one === 'refresh-g-two')).toHaveLength(1);
    expect(refreshed).not.toContain('refresh-g-three');
    const relay = (await api(daemon).get('/relay')).body.data as { fallbacks: { account_id: string }[] };
    expect(relay.fallbacks.map((one) => one.account_id)).toEqual(expect.arrayContaining([second, third]));
  });

  it("lists Gemini's models from the account's Code Assist quota, and the console's own when that fails", async () => {
    const { daemon, google } = await start();
    const id = await addGemini(daemon, 'g-one');
    const geminiModels = async () =>
      (
        (await api(daemon).get('/agent-accounts/models')).body.data as {
          id: string;
          agent: string;
          name: string;
          efforts: string[];
        }[]
      ).filter((one) => one.agent === Agent.Gemini);

    const listed = await geminiModels();
    expect(listed.map((one) => one.id)).toEqual(['gemini-2.5-pro', 'gemini-3-pro-preview', 'gemini-3.1-flash-lite']);
    expect(listed[0]).toMatchObject({ name: 'Gemini 2.5 Pro', efforts: ['low', 'medium', 'high'] });
    expect(listed[1]).toMatchObject({ name: 'Gemini 3 Pro Preview', efforts: ['low', 'high'] });
    expect(google.calls('retrieveUserQuota').map((one) => one.body)).toEqual([{ project: 'proj-g-one' }]);
    await geminiModels();
    expect(google.calls('retrieveUserQuota')).toHaveLength(1);

    google.modelsFail = true;
    await api(daemon).post(`/agent-accounts/${id}/usage-reads`);
    expect((await geminiModels()).map((one) => one.id)).toEqual([
      Model.Gemini31Pro,
      Model.Gemini3Pro,
      Model.Gemini25Pro,
      Model.Gemini35Flash,
      Model.Gemini3Flash,
      Model.Gemini31FlashLite,
    ]);
  });

  it('starts a new Session on Gemini when a Gemini account is the active one', async () => {
    const { daemon, claudeId } = await start();
    const id = await addGemini(daemon, 'g-one');
    await api(daemon).post(`/agent-accounts/${id}/activate`);
    daemon.sdk.script({ callModel: {} });
    const ended = await converse(daemon, daemon.createSession({ access_mode: AccessMode.Full }), 'hi');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Gemini, account_id: id });

    await api(daemon).post(`/agent-accounts/${claudeId}/activate`);
    expect(daemon.app.get(AccountsService).newSessionModel(Model.Sonnet)).toBe(Model.Sonnet);
  });
});
