import { AccessMode, Agent, Model } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { USER_AGENT } from '../src/accounts/sign-in/antigravity';
import { costOf, type UsageLine } from '../src/agent/pricing';
import { CONSOLE_TOOLS_SERVER } from '../src/agent/pull-request-tool';
import { runUsage } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
import { FakeAnthropic } from './fakes/anthropic';
import { FakeClaudeCredentials } from './fakes/claude-credentials';
import { FakeCloudCode, type Seen } from './fakes/cloud-code';

/** A tool named as one of Antigravity's own: it goes to Google as `external_read_file`. */
const READ_FILE = {
  name: 'read_file',
  description: 'Reads a file',
  input_schema: { type: 'object', properties: { command: { type: 'string' } } },
};

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0)) await item.stop();
});

type Ctx = { daemon: AgentDaemon; google: FakeCloudCode; anthropic: FakeAnthropic; claudeId: string };

/** A daemon with its Claude account, the Console relay in front of a fake Anthropic, and Cloud Code faked. */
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
    signIns: { [Agent.Antigravity]: { cloudCodeUrl: google.url, tokenUrl: `${google.url}/token` } },
  });
  running.push(daemon);
  // The client secret the operator saves once; refreshes take it.
  await daemon.app.get<Keychain>(KEYCHAIN).set(`oauth-client:${Agent.Antigravity}`, 'test-client-secret');
  credentials.claude.set(daemon.home, { accessToken: 'tok-claude', expiresAt: Date.now() + 3_600_000 });
  const accounts = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  return { daemon, google, anthropic, claudeId: accounts.find((one) => one.agent === Agent.Claude)?.id ?? '' };
}

/** Adds an Antigravity account signed in with the Google access token `token` and the project its sign-in found. */
async function addAntigravity(daemon: AgentDaemon, token: string): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Antigravity });
  const id: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Antigravity, id, {
    access_token: token,
    refresh_token: `refresh-${token}`,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    email: `${token}@example.com`,
    plan: null,
    account_id: null,
    extra: { project_id: `project-${token}` },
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

const antigravitySession = (daemon: AgentDaemon, model: string = Model.AntigravityOpus) =>
  daemon.createSession({ model, access_mode: AccessMode.Full });

const tokenOf = (seen: Seen) => String(seen.headers.authorization).replace('Bearer ', '');

describe('Antigravity through the Claude Code harness', () => {
  it("runs a Session through the relay: Antigravity's envelope with the token and the sign-in's project, the model without its prefix, a tool round trip", async () => {
    const { daemon, google, anthropic } = await start();
    const accountId = await addAntigravity(daemon, 'ag-one');
    daemon.sdk.script({ callModel: { tools: [READ_FILE] } });
    const id = antigravitySession(daemon);
    const ended = await converse(daemon, id, 'read it');

    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Antigravity, model: Model.AntigravityOpus });
    expect(anthropic.seen).toEqual([]);
    // The project is the one the sign-in kept: no lookup.
    expect(google.calls('loadCodeAssist')).toEqual([]);
    expect(google.chats()).toHaveLength(2);
    const [first, second] = google.chats();
    expect(tokenOf(first as Seen)).toBe('ag-one');
    expect(first?.headers['user-agent']).toBe(USER_AGENT);
    expect(first?.body).toMatchObject({
      project: 'project-ag-one',
      model: 'claude-opus-5-5-high',
      userAgent: 'antigravity',
      requestType: 'agent',
      request: {
        contents: [{ role: 'user', parts: [{ text: 'read it' }] }],
        tools: [{ functionDeclarations: [{ name: 'external_read_file', description: 'Reads a file' }] }],
      },
    });
    expect(String(first?.body.requestId)).toMatch(/^agent-/);
    // The call comes back under the name Claude Code declared, and goes to Google again as Antigravity's.
    expect(daemon.sdk.ran).toContainEqual({ tool: 'read_file', input: { command: 'ls' } });
    const contents = ((second as Seen).body.request as { contents: { parts: Record<string, unknown>[] }[] }).contents;
    expect(contents[1]?.parts[0]).toMatchObject({ functionCall: { name: 'external_read_file' } });
    expect(contents[2]?.parts[0]).toMatchObject({
      functionResponse: { name: 'external_read_file', response: { result: 'ok' } },
    });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
    expect(JSON.stringify(messages)).toContain('All done.');

    // Usage counts for the Antigravity account, on its prefixed model, at no cost: never at Anthropic's prices.
    const usage = daemon.app.get<Store>(STORE).db.select().from(runUsage).where(eq(runUsage.sessionId, id)).all();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ accountId, costUsd: 0 });
    expect(usage[0]?.tokens).toBe(2 * (100 + 30 + 20));
    const lines = JSON.parse(usage[0]?.breakdown ?? '[]') as UsageLine[];
    expect(lines.map((line) => line.model)).toEqual([Model.AntigravityOpus]);
    expect(lines.reduce((sum, line) => sum + costOf(line, line.model), 0)).toBe(0);
  });

  it("gives the run Claude Code's home, the console's tools and the MCP servers a Claude run gets, and its models as Claude Code's aliases", async () => {
    const { daemon, anthropic } = await start();
    await addAntigravity(daemon, 'ag-one');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full }), 'hi');
    daemon.sdk.script({ callModel: {} });
    await converse(daemon, antigravitySession(daemon, Model.AntigravityArgon), 'hi');

    const [claude, harness] = daemon.sdk.calls;
    const home = daemon.app.get(ConsoleRelay).home;
    expect(claude?.configDir).toBe(home);
    expect(harness?.configDir).toBe(home);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual([CONSOLE_TOOLS_SERVER]);
    expect(Object.keys(harness?.options.mcpServers ?? {})).toEqual(Object.keys(claude?.options.mcpServers ?? {}));
    expect(harness?.options.settings).toEqual(claude?.options.settings);
    expect(harness?.options.strictMcpConfig).toBe(claude?.options.strictMcpConfig);
    expect(harness?.options.model).toBe(Model.AntigravityArgon);
    expect(harness?.options.env).toMatchObject({
      ANTHROPIC_DEFAULT_OPUS_MODEL: Model.AntigravityArgon,
      ANTHROPIC_DEFAULT_SONNET_MODEL: Model.AntigravityArgon,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: Model.AntigravityFlash3,
      ANTHROPIC_SMALL_FAST_MODEL: Model.AntigravityFlash3,
    });

    // The Claude run is unchanged: no aliases, and its request went to Anthropic.
    expect(claude?.options.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(anthropic.seen.map((one) => one.model)).toEqual([Model.Sonnet]);
  });

  it('moves a request off a rate-limited Antigravity account to another; with every one limited and no other agent with room the run ends as a limit', async () => {
    const { daemon, google, claudeId } = await start();
    await api(daemon).patch(`/agent-accounts/${claudeId}`, { enabled: false });
    const first = await addAntigravity(daemon, 'ag-one');
    const second = await addAntigravity(daemon, 'ag-two');
    await api(daemon).post(`/agent-accounts/${first}/activate`);
    google.limited.add('ag-one');
    daemon.sdk.script({ callModel: {} });
    const id = antigravitySession(daemon);
    expect((await converse(daemon, id, 'hi')).state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([second]);
    expect(google.chats().map(tokenOf)).toEqual(['ag-one', 'ag-two']);
    expect(daemon.app.get(AccountsService).isLimited(first)).toBe(true);

    google.limited.add('ag-two');
    daemon.sdk.script({ callModel: {} });
    expect((await converse(daemon, antigravitySession(daemon), 'hi')).state).toBe('failed');
    expect(daemon.sdk.modelAnswers.at(-1)).toBe(429);
  });

  it('says a sign-in with no client secret on this Mac needs one, and carries the run on on Claude Code', async () => {
    const { daemon, claudeId } = await start();
    const id = await addAntigravity(daemon, 'ag-one');
    // Signed in before the secret was kept: its token ends, and the refresh needs a secret this Mac does not hold.
    await daemon.app.get<Keychain>(KEYCHAIN).delete(`oauth-client:${Agent.Antigravity}`);
    const signIns = daemon.app.get(AgentSignIns);
    const tokens = await signIns.read(Agent.Antigravity, id);
    if (tokens)
      await signIns.save(Agent.Antigravity, id, { ...tokens, expires_at: new Date(Date.now() - 1000).toISOString() });
    daemon.sdk.script({ callModel: {} });
    daemon.sdk.script({ text: 'Claude took it.' });

    expect(await converse(daemon, antigravitySession(daemon), 'hi')).toMatchObject({
      state: 'idle',
      agent: Agent.Claude,
    });
    const relay = (await api(daemon).get('/relay')).body.data as {
      fallbacks: { account_id: string; reason: string }[];
    };
    expect(relay.fallbacks.find((one) => one.account_id === id)?.reason).toBe(
      "Antigravity's OAuth client secret is not on this machine: sign the account in again to enter it",
    );
    expect(claudeId).not.toBe('');
  });

  it('refreshes a token Google refuses with 401 once; still refused, the account is skipped for the next', async () => {
    const { daemon, google } = await start();
    const first = await addAntigravity(daemon, 'ag-one');
    google.refused.add('ag-one');
    daemon.sdk.script({ callModel: {} });
    const id = antigravitySession(daemon);
    expect((await converse(daemon, id, 'hi')).state).toBe('idle');
    expect(usedBy(daemon, id)).toEqual([first]);
    expect(google.chats().map(tokenOf)).toEqual(['ag-one', 'renewed-refresh-ag-one']);
    // The refreshed sign-in keeps its project.
    expect(google.chats()[1]?.body.project).toBe('project-ag-one');

    const second = await addAntigravity(daemon, 'ag-two');
    await api(daemon).post(`/agent-accounts/${second}/activate`);
    google.refused.add('ag-two');
    google.refused.add('renewed-refresh-ag-two');
    daemon.sdk.script({ callModel: {} });
    const next = antigravitySession(daemon);
    expect((await converse(daemon, next, 'hi')).state).toBe('idle');
    expect(usedBy(daemon, next)).toEqual([first]);
    expect(google.chats().map(tokenOf).slice(2)).toEqual([
      'ag-two',
      'renewed-refresh-ag-two',
      'renewed-refresh-ag-one',
    ]);
  });

  it("reads an Antigravity account's 5-hour quota outside runs, from the model with least left", async () => {
    const { daemon, google } = await start();
    const id = await addAntigravity(daemon, 'ag-one');
    const reset = new Date(Date.now() + 3_600_000).toISOString();
    google.availableModels = {
      'gemini-3-flash': { displayName: 'Gemini 3 Flash', quotaInfo: { remainingFraction: 0.8, resetTime: reset } },
      'claude-opus-5-5-high': {
        displayName: 'Claude Opus 5.5 (High)',
        quotaInfo: { remainingFraction: 0.25, resetTime: reset },
      },
    };

    await daemon.app.get(AccountsService).pollUsage();

    const account = ((await api(daemon).get('/agent-accounts')).body.data as { id: string }[]).find(
      (one) => one.id === id,
    );
    expect(account).toMatchObject({ five_hour_pct: 75, five_hour_resets_at: reset, weekly_pct: null });
  });

  it("lists Antigravity's models from fetchAvailableModels with the console's prefix, and the console's own when that fails", async () => {
    const { daemon, google } = await start();
    const id = await addAntigravity(daemon, 'ag-one');
    const models = async () =>
      (
        (await api(daemon).get('/agent-accounts/models')).body.data as {
          id: string;
          agent: string;
          name: string;
          efforts: string[];
        }[]
      ).filter((one) => one.agent === Agent.Antigravity);

    const listed = await models();
    expect(listed).toEqual([
      {
        id: 'antigravity-gemini-3-flash',
        agent: Agent.Antigravity,
        name: 'Gemini 3 Flash',
        efforts: ['low', 'medium', 'high'],
        custom: false,
        account_ids: null,
        capabilities: { fast: false, thinking: false, context_1m: false, ultracode: false },
      },
      {
        id: 'antigravity-claude-opus-5-5-high',
        agent: Agent.Antigravity,
        name: 'Claude Opus 5.5 (High)',
        efforts: ['low', 'medium', 'high'],
        custom: false,
        account_ids: null,
        capabilities: { fast: false, thinking: false, context_1m: false, ultracode: false },
      },
    ]);
    expect(google.calls('fetchAvailableModels').map((one) => one.body)).toEqual([{ project: 'project-ag-one' }]);

    google.modelsFail = true;
    await api(daemon).post(`/agent-accounts/${id}/usage-reads`);
    expect((await models()).map((one) => one.id)).toEqual([
      Model.AntigravityOpus,
      Model.AntigravitySonnet,
      Model.AntigravityArgon,
      Model.AntigravityHydrogen,
      Model.AntigravityFlash38,
      Model.AntigravityFlash3,
      Model.AntigravityGptOss,
    ]);
  });
});
