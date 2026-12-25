import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { CLIPROXY_KEY } from '../src/accounts/cliproxy.service';
import { ResumeAtReset } from '../src/agent/resume-at-reset';
import { StartupQueue } from '../src/common/startup-queue';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
import { FakeKeychain } from './fakes/keychain';

const KEY = 'sk-cliproxy-test';

const running: AgentDaemon[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

async function start(options: Parameters<typeof startAgentDaemon>[0] = {}) {
  const daemon = await startAgentDaemon(options);
  running.push(daemon);
  return daemon;
}

/** What the stand-in's accounts serve: a model of each provider, one no agent names, and a DeepSeek one. */
const SERVED = [
  { id: 'claude-opus-5-5', owned_by: 'anthropic' },
  { id: 'gpt-6-luna', owned_by: 'openai' },
  { id: 'gemini-3.5-flash', owned_by: 'google' },
  { id: 'grok-4.7', owned_by: 'xai' },
  { id: 'gemini-3-flash', owned_by: 'antigravity' },
  { id: 'deepseek-v4-pro', owned_by: 'devin' },
  { id: 'kimi-k3', owned_by: 'kimi' },
];

/** A program on a loopback port of its own; its address. */
async function listenWith(answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A stand-in for CLIProxy: `/v1/models` answers 200 to `KEY` only. `asked` keeps the key of each request. */
function fakeCliProxy(asked: (string | undefined)[] = []): Promise<string> {
  return listenWith((req, res) => {
    asked.push(req.headers['x-api-key'] as string | undefined);
    const ok = req.url === '/v1/models' && req.headers.authorization === `Bearer ${KEY}`;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { data: SERVED } : { error: 'unauthorized' }));
  });
}

const hub = async (daemon: AgentDaemon) => (await api(daemon).get('/cliproxy')).body.data;

describe('CLIProxy as the Claude account hub', () => {
  it('is off with no key on a fresh install', async () => {
    const daemon = await start();
    expect(await hub(daemon)).toEqual({
      enabled: false,
      address: 'http://127.0.0.1:8317',
      has_key: false,
      status: 'no_key',
      status_detail: null,
      checked_at: null,
    });
  });

  it('takes only an address on this Mac', async () => {
    const daemon = await start();
    const remote = await api(daemon).patch('/settings', {
      cliproxy: { enabled: false, address: 'https://proxy.example.com' },
    });
    expect([remote.status, remote.body.error.code]).toEqual([400, 'validation_failed']);
    const local = await api(daemon).patch('/settings', {
      cliproxy: { enabled: false, address: 'http://localhost:9000' },
    });
    expect(local.status).toBe(200);
    // `localhost` can lead to another listener than CLIProxy's: the key goes to 127.0.0.1.
    expect((await hub(daemon)).address).toBe('http://127.0.0.1:9000');
  });

  it('keeps the key in the Keychain, never in an answer, and checks it against CLIProxy', async () => {
    const daemon = await start();
    const address = await fakeCliProxy();
    await api(daemon).patch('/settings', { cliproxy: { enabled: false, address } });

    const wrong = await api(daemon).put('/cliproxy/key', { key: 'sk-wrong' });
    expect(wrong.body.data).toMatchObject({ has_key: true, status: 'refused' });
    const saved = await api(daemon).put('/cliproxy/key', { key: KEY });
    expect(saved.body.data).toMatchObject({ has_key: true, status: 'connected', status_detail: null });
    expect(JSON.stringify(saved.body)).not.toContain(KEY);
    expect(await daemon.app.get<Keychain>(KEYCHAIN).get(CLIPROXY_KEY)).toBe(KEY);

    await api(daemon).patch('/settings', { cliproxy: { enabled: false, address: 'http://127.0.0.1:1' } });
    const down = await api(daemon).post('/cliproxy/checks');
    expect(down.body.data).toMatchObject({
      status: 'unreachable',
      status_detail: 'Nothing answers at http://127.0.0.1:1',
    });
  });

  it('sends the key while off only when the operator saves it or asks for a check', async () => {
    const keychain = new FakeKeychain();
    const first = await start({ keychain });
    const asked: (string | undefined)[] = [];
    const address = await fakeCliProxy(asked);
    await api(first).put('/cliproxy/key', { key: KEY });
    await api(first).patch('/settings', { cliproxy: { enabled: false, address } });
    expect(await hub(first)).toMatchObject({ has_key: true, status: 'unchecked', checked_at: null });
    await first.stop();

    const again = await start({ keychain, dataDir: first.dataDir });
    await new Promise<void>((resolve) => again.app.get(StartupQueue).add('test', resolve));
    expect(await hub(again)).toMatchObject({ enabled: false, address, status: 'unchecked' });
    expect((await api(again).post('/cliproxy/checks')).body.data.status).toBe('connected');
    expect(asked).toEqual([KEY]);

    // On, a change of the setting asks by itself.
    await api(again).patch('/settings', { cliproxy: { enabled: true, address } });
    await vi.waitFor(() => expect(asked).toEqual([KEY, KEY]));
  });

  // Windows does not say whose a listener is.
  it.skipIf(process.platform === 'win32')(
    "sends the key to no listener of another user's, in a check or a run",
    async () => {
      const daemon = await start();
      const asked: (string | undefined)[] = [];
      const address = await fakeCliProxy(asked);
      await api(daemon).patch('/settings', { cliproxy: { enabled: true, address } });
      // To the daemon, the stand-in's process now belongs to someone else.
      vi.spyOn(process, 'getuid').mockReturnValue((process.getuid?.() ?? 0) + 1);

      const saved = await api(daemon).put('/cliproxy/key', { key: KEY });
      expect(saved.body.data).toMatchObject({
        status: 'unreachable',
        status_detail: `Another user of this machine listens at ${address}, so the key was not sent`,
      });
      expect((await converse(daemon, daemon.createSession(), 'hello')).state).toBe('failed');
      expect(daemon.sdk.calls).toHaveLength(0);
      expect((await api(daemon).get('/agent-accounts/models')).body.data).toEqual([]);
      expect(asked).toEqual([]);

      vi.restoreAllMocks();
      expect((await api(daemon).post('/cliproxy/checks')).body.data.status).toBe('connected');
    },
  );

  it('is connected only to a program that answers with a model list, and follows no redirect', async () => {
    const daemon = await start();
    const asked: (string | undefined)[] = [];
    const elsewhere = await fakeCliProxy(asked);
    const redirecting = await listenWith((req, res) =>
      res.writeHead(307, { location: `${elsewhere}${req.url}` }).end(),
    );
    await api(daemon).patch('/settings', { cliproxy: { enabled: false, address: redirecting } });
    const redirected = await api(daemon).put('/cliproxy/key', { key: KEY });
    expect(redirected.body.data).toMatchObject({ status: 'unreachable', status_detail: 'CLIProxy answered 307' });
    expect(asked).toEqual([]);

    const page = await listenWith((_req, res) =>
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Hi</h1>'),
    );
    await api(daemon).patch('/settings', { cliproxy: { enabled: false, address: page } });
    expect((await api(daemon).post('/cliproxy/checks')).body.data).toMatchObject({
      status: 'unreachable',
      status_detail: `${page} answered with no model list, so it is not CLIProxy`,
    });
  });

  it('signs runs in through CLIProxy while on, and through the account again once off', async () => {
    const daemon = await start();
    const address = await fakeCliProxy();
    await api(daemon).put('/cliproxy/key', { key: KEY });
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address: `${address}/` } });

    await converse(daemon, daemon.createSession(), 'hello');
    const through = daemon.sdk.calls.at(-1)?.options.env;
    expect(through).toMatchObject({ ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: KEY });
    // The account still lends its folder for the conversation and the MCP servers.
    expect(through?.CLAUDE_CONFIG_DIR).toBe(daemon.home);

    await api(daemon).patch('/settings', { cliproxy: { enabled: false, address } });
    await converse(daemon, daemon.createSession(), 'hello');
    const direct = daemon.sdk.calls.at(-1)?.options.env;
    expect(direct?.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(direct?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('runs through CLIProxy under an account that is signed out, and leaves its usage alone', async () => {
    const daemon = await start();
    const address = await fakeCliProxy();
    const [account] = (await api(daemon).get('/agent-accounts')).body.data;
    await api(daemon).post(`/agent-accounts/${account.id}/logout`);
    await api(daemon).put('/cliproxy/key', { key: KEY });
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address } });

    daemon.sdk.script({
      rateLimit: {
        status: 'allowed',
        five_hour: { pct: 97, resetsInHours: 2 },
        seven_day: { pct: 50, resetsInHours: 48 },
      },
    });
    await converse(daemon, daemon.createSession(), 'usage');
    const after = (await api(daemon).get('/agent-accounts')).body.data[0];
    expect(after).toMatchObject({ signed_in: false, five_hour_pct: null });
  });

  it('names no account reset for a run that hits a limit through CLIProxy, and arms no resume', async () => {
    const daemon = await start();
    const address = await fakeCliProxy();
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    daemon.usage.set(daemon.home, { fiveHour: { pct: 99, resetsAt }, weekly: { pct: 10, resetsAt } });
    await daemon.app.get(AccountsService).pollUsage();
    await api(daemon).put('/cliproxy/key', { key: KEY });
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address } });

    daemon.sdk.script({ rejected: true });
    expect((await converse(daemon, daemon.createSession(), 'go')).state).toBe('failed');
    const [run] = (await api(daemon).get('/agent-runs')).body.data;
    expect(run).toMatchObject({ outcome: 'rate_limited', limit: { resets_at: null } });
    // The console cannot see CLIProxy's resets: the run does not resume on its own, and the tray says so.
    expect(run.resume).toEqual({ at: null, account: null });
    await daemon.app.get(ResumeAtReset).tick(new Date(Date.parse(resetsAt) + 3_600_000));
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('refuses a run while on without a key, and turns off when the key is removed', async () => {
    const daemon = await start();
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address: 'http://127.0.0.1:8317' } });
    const sent = await api(daemon).post(`/sessions/${daemon.createSession()}/messages`, { text: 'hello' });
    expect([sent.status, sent.body.error.message]).toEqual([
      409,
      'CLIProxy has no API key: add one in Settings › Accounts',
    ]);
    await api(daemon).put('/cliproxy/key', { key: KEY });
    const removed = await api(daemon).delete('/cliproxy/key');
    expect(removed.body.data).toMatchObject({ enabled: false, has_key: false, status: 'no_key' });
    expect(await daemon.app.get<Keychain>(KEYCHAIN).get(CLIPROXY_KEY)).toBeNull();
  });

  it("runs every agent through CLIProxy while on: its models, a harness agent's run, and DeepSeek paused", async () => {
    const daemon = await start();
    const address = await fakeCliProxy();
    await api(daemon).put('/cliproxy/key', { key: KEY });
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address } });

    // The picker lists what CLIProxy's accounts serve, under each agent; DeepSeek's and an unknown one are left out.
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as { id: string; agent: string }[];
    expect(models.map((one) => [one.agent, one.id])).toEqual([
      ['claude', 'claude-opus-5-5'],
      ['codex', 'gpt-6-luna'],
      ['gemini', 'gemini-3.5-flash'],
      ['grok', 'grok-4.7'],
      ['antigravity', 'antigravity-gemini-3-flash'],
    ]);

    // An Antigravity run goes to CLIProxy under CLIProxy's model id, with no Antigravity account of the console's.
    const ended = await converse(daemon, daemon.createSession({ model: 'antigravity-gemini-3-flash' }), 'hello');
    expect(ended.state).toBe('idle');
    const call = daemon.sdk.calls.at(-1);
    expect(call?.options.model).toBe('gemini-3-flash');
    expect(call?.options.env).toMatchObject({
      ANTHROPIC_BASE_URL: address,
      ANTHROPIC_AUTH_TOKEN: KEY,
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'gemini-3-flash',
    });

    const deepseek = daemon.createSession({ model: 'deepseek-chat' });
    const refused = await api(daemon).post(`/sessions/${deepseek}/messages`, { text: 'hello' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/^DeepSeek has no CLIProxy sign-in/);
    expect(daemon.sdk.calls).toHaveLength(1);
  });
});
