import { chmod, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Agent } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { AgentRuntime } from '../src/agent/runtime';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { HostedServers } from '../src/connectors/hosted-servers';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { McpServersService } from '../src/mcp/mcp-servers.service';
import { type AgentDaemon, api, converse, signIn, startAgentDaemon } from './agent-fixtures';
import { FakeClaudeCredentials } from './fakes/claude-credentials';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeKeychain } from './fakes/keychain';
import { FakeMcpHost, json, type ToolDef } from './fakes/oauth-mcp';
import { FakeProbe } from './fakes/probe';

/** A hosted server that signs in per Claude Code folder, with a read-only identity tool. */
class Tracker extends FakeMcpHost {
  private constructor() {
    super(true);
  }

  static async start(): Promise<Tracker> {
    const host = new Tracker();
    await host.listen();
    return host;
  }

  protected tools(): ToolDef[] {
    return [
      {
        name: 'whoami',
        inputSchema: {},
        annotations: { readOnlyHint: true },
        run: () => json({ email: 'operator@example.com' }),
      },
    ];
  }
}

const LAUNCHER = '/opt/ops-console/bin/ops-console';

/** A stand-in for Anthropic's API: it streams an answer for a token it knows, and refuses a limited one with a 429. */
class FakeAnthropic {
  readonly seen: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
  /** Tokens whose account has used up its 5-hour window. */
  readonly limited = new Set<string>();
  /** Tokens Anthropic refuses through the relay, with the status and body it answers. */
  readonly refused = new Map<string, { status: number; body: unknown }>();
  /** Usage the answers report, as Anthropic's unified headers do. */
  fiveHour = 0.42;
  /** Every answer waits for this before it starts, as a slow first token does. */
  slowStart: Promise<void> | null = null;
  /** Answers cut before they ended: the relay closed the request. */
  cut = 0;
  /** The answer's second event waits for this. */
  private release: (() => void) | null = null;
  private held: Promise<void> | null = null;
  private server!: Server;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => void this.answer(request.url ?? '', request.headers, body, response));
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Holds every answer after its first event until the returned function runs. */
  hold(): () => void {
    this.held = new Promise((resolve) => {
      this.release = resolve;
    });
    return () => this.release?.();
  }

  private async answer(
    url: string,
    headers: IncomingHttpHeaders,
    body: string,
    response: import('node:http').ServerResponse,
  ): Promise<void> {
    this.seen.push({ path: url, headers, body });
    response.once('close', () => {
      if (!response.writableEnded) this.cut += 1;
    });
    const token = (headers.authorization ?? '').replace('Bearer ', '');
    const reset = String(Math.floor(Date.now() / 1000) + 3600);
    await this.slowStart;
    const refusal = this.refused.get(token);
    if (refusal) {
      response.writeHead(refusal.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(refusal.body));
      return;
    }
    if (this.limited.has(token)) {
      response.writeHead(429, {
        'content-type': 'application/json',
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-5h-utilization': '1.0',
        'anthropic-ratelimit-unified-5h-reset': reset,
      });
      response.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'limit' } }));
      return;
    }
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'anthropic-ratelimit-unified-status': 'allowed',
      'anthropic-ratelimit-unified-5h-utilization': String(this.fiveHour),
      'anthropic-ratelimit-unified-5h-reset': reset,
    });
    response.write('event: message_start\ndata: {"type":"message_start"}\n\n');
    await this.held;
    response.end(`event: message_stop\ndata: {"type":"message_stop","token":"${token.slice(0, 6)}"}\n\n`);
  }

  async close(): Promise<void> {
    this.release?.();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

type Ctx = {
  daemon: AgentDaemon;
  upstream: FakeAnthropic;
  credentials: FakeClaudeCredentials;
  relay: ConsoleRelay;
  probe: FakeProbe;
  second: string;
};

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0)) await item.stop();
});

/** Two signed-in accounts, each with its Claude sign-in in its own item, and the relay on in front of a fake Anthropic. */
async function start(options: { warmTtlMs?: number } = {}): Promise<Ctx> {
  const upstream = new FakeAnthropic();
  await upstream.start();
  running.push({ stop: () => upstream.close() });
  const credentials = new FakeClaudeCredentials();
  const probe = new FakeProbe();
  const daemon = await startAgentDaemon({
    relay: { upstream: upstream.url, credentials },
    ...options,
    modules: [McpServersModule.forRoot({ probe, launcher: LAUNCHER, claudeCredentials: credentials })],
  });
  running.push(daemon);
  const added = await api(daemon).post('/agent-accounts');
  const second = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(second, 'second@example.com', 'pro');
  await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  credentials.claude.set(daemon.home, { accessToken: 'tok-one-account', expiresAt: Date.now() + 3_600_000 });
  credentials.claude.set(second, { accessToken: 'tok-two-account', expiresAt: Date.now() + 3_600_000 });
  return { daemon, upstream, credentials, relay: daemon.app.get(ConsoleRelay), probe, second };
}

const CLIPROXY_TEST_KEY = 'sk-cliproxy-test';

/** A stand-in for CLIProxy: `/v1/models` answers 200 to its key only. */
async function fakeCliProxy(): Promise<string> {
  const server = createServer((req, res) => {
    const ok = req.url === '/v1/models' && req.headers.authorization === `Bearer ${CLIPROXY_TEST_KEY}`;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { data: [{ id: 'claude-opus-5-5' }] } : { error: 'unauthorized' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  running.push({ stop: () => new Promise<void>((resolve) => server.close(() => resolve())) });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/**
 * Moves the hub off the relay and back: CLIProxy on, where each run works in its account's own folder, then off again.
 * No setting picks the relay or the folders; only CLIProxy turned on or off moves runs.
 */
async function cliProxyHub(daemon: AgentDaemon): Promise<(on: boolean) => Promise<void>> {
  const address = await fakeCliProxy();
  await api(daemon).put('/cliproxy/key', { key: CLIPROXY_TEST_KEY });
  return async (on) => {
    await api(daemon).patch('/settings', { cliproxy: { enabled: on, address } });
  };
}

/** One request as Claude Code makes it through the relay. */
async function ask(env: Record<string, string>, route = '/v1/messages?beta=true', key = env.ANTHROPIC_AUTH_TOKEN) {
  return fetch(`${env.ANTHROPIC_BASE_URL}${route}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'claude-code-20250219',
    },
    body: JSON.stringify({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }], stream: true }),
  });
}

const SHOPIFY = { type: 'stdio', command: 'npx', args: ['-y', '@shopify/dev-mcp@latest'], env: {} };
const DOCS = { type: 'stdio', command: 'docs-mcp', args: ['stdio'], env: {} };

/** Writes one server into a folder's `.claude.json`, keeping the rest, as a registration under another hub left it. */
async function hold(dir: string, name: string, entry: Record<string, unknown>): Promise<void> {
  const file = path.join(dir, '.claude.json');
  const config = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  config.mcpServers = { ...config.mcpServers, [name]: entry };
  await writeFile(file, JSON.stringify(config));
}

/** Writes one local scope server, of the folder MCP Servers gives local scope, into a folder's `.claude.json`. */
async function writeLocal(dir: string, local: string, name: string, entry: Record<string, unknown>): Promise<void> {
  const file = path.join(dir, '.claude.json');
  const config = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  config.projects = { ...config.projects, [local]: { mcpServers: { [name]: entry } } };
  await writeFile(file, JSON.stringify(config));
}

/** The local scope servers a folder's `.claude.json` registers. */
const heldLocal = async (dir: string, local: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(dir, '.claude.json'), 'utf8').catch(() => '{}')).projects?.[local]?.mcpServers ??
  {};

/** The servers a folder's `.claude.json` registers. */
const held = async (dir: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(dir, '.claude.json'), 'utf8').catch(() => '{}')).mcpServers ?? {};

const serverOf = async (daemon: AgentDaemon, name: string) =>
  (
    (await api(daemon).get('/mcp-servers')).body.data as {
      name: string;
      status: string;
      status_detail: string | null;
      registered: boolean;
    }[]
  ).find((server) => server.name === name);

const accounts = async (ctx: Ctx) =>
  (await api(ctx.daemon).get('/agent-accounts')).body.data as {
    id: string;
    email: string | null;
    is_active: boolean;
    five_hour_pct: number | null;
  }[];

describe('the Console relay', () => {
  it("forwards a run's request with the picked account's own token and streams the answer back as it comes", async () => {
    const ctx = await start();
    const env = await ctx.relay.envFor('session-1');
    const release = ctx.upstream.hold();
    const answer = await ask(env);
    expect(answer.status).toBe(200);
    const reader = (answer.body as ReadableStream<Uint8Array>).getReader();
    // The first event arrives while Anthropic still holds the rest.
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('message_start');
    release();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain('"token":"tok-on"');

    const sent = ctx.upstream.seen.at(-1);
    expect(sent?.path).toBe('/v1/messages?beta=true');
    expect(sent?.headers.authorization).toBe('Bearer tok-one-account');
    expect(String(sent?.headers['anthropic-beta']).split(',')).toEqual(['claude-code-20250219', 'oauth-2025-04-20']);
    expect(JSON.stringify(sent?.headers)).not.toContain(env.ANTHROPIC_AUTH_TOKEN);
    expect(JSON.parse(sent?.body ?? '{}')).toMatchObject({ messages: [{ role: 'user', content: 'hi' }] });
  });

  it('moves to the next account on a usage-limit 429 and sends the same request once more', async () => {
    const ctx = await start();
    ctx.upstream.limited.add('tok-one-account');
    const env = await ctx.relay.envFor('session-1');
    const answer = await ask(env);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('"token":"tok-tw"');
    expect(ctx.upstream.seen.map((request) => request.headers.authorization)).toEqual([
      'Bearer tok-one-account',
      'Bearer tok-two-account',
    ]);
    const after = await accounts(ctx);
    expect(after.find((account) => account.email === 'operator@example.com')?.five_hour_pct).toBe(100);
    expect(after.find((account) => account.is_active)?.email).toBe('second@example.com');
    // The run counts for the account that served it.
    expect(ctx.relay.servedMost('session-1')).toBe(after.find((account) => account.is_active)?.id);
  });

  it("reads Anthropic's usage headers into the account that served the request", async () => {
    const ctx = await start();
    ctx.upstream.fiveHour = 0.37;
    await (await ask(await ctx.relay.envFor('session-1'))).text();
    const one = (await accounts(ctx)).find((account) => account.email === 'operator@example.com');
    expect(one?.five_hour_pct).toBe(37);
  });

  it('takes only the calls Claude Code makes, and no key once the hub is no longer the relay', async () => {
    const ctx = await start();
    const env = await ctx.relay.envFor('session-1');
    const call = (method: string, route: string) =>
      fetch(`${env.ANTHROPIC_BASE_URL}${route}`, {
        method,
        headers: { authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`, 'content-type': 'application/json' },
        ...(method === 'GET' ? {} : { body: '{}' }),
      });
    expect((await call('POST', '/v1/messages/count_tokens')).status).toBe(200);
    expect((await call('GET', '/v1/models?limit=5')).status).toBe(200);
    for (const [method, route] of [
      ['GET', '/v1/messages'],
      ['POST', '/v1/models'],
      ['POST', '/v1/messages/batches'],
      ['DELETE', '/v1/messages'],
    ] as const) {
      expect((await call(method, route)).status, `${method} ${route}`).toBe(404);
    }
    await (await cliProxyHub(ctx.daemon))(true);
    expect((await ask(env)).status).toBe(401);
  });

  it('has no setting that picks the hub: runs stay on the relay unless CLIProxy is on', async () => {
    const ctx = await start();
    const refused = await api(ctx.daemon).patch('/settings', { account_hub: { mode: 'folders' } });
    expect(refused.status).toBe(400);
    expect(ctx.relay.mode()).toBe('relay');
    expect((await api(ctx.daemon).get('/settings')).body.data).not.toHaveProperty('account_hub');
    const cliProxy = await cliProxyHub(ctx.daemon);
    await cliProxy(true);
    expect(ctx.relay.mode()).toBe('cliproxy');
    await cliProxy(false);
    expect(ctx.relay.mode()).toBe('relay');
  });

  it('refuses a key once its run ended, any other key, and any path but the API', async () => {
    const ctx = await start();
    const env = await ctx.relay.envFor('session-1');
    expect((await ask(env, '/v1/messages', 'ocr-made-up')).status).toBe(401);
    expect((await ask(env, '/api/oauth/profile')).status).toBe(404);
    ctx.relay.end('session-1');
    expect((await ask(env)).status).toBe(401);
    expect(ctx.upstream.seen).toEqual([]);
  });

  it('runs every Session in the one shared home, whichever account is active, with its own relay key', async () => {
    const ctx = await start();
    const first = ctx.daemon.createSession();
    await converse(ctx.daemon, first, 'go');
    const list = await accounts(ctx);
    await api(ctx.daemon).post(`/agent-accounts/${list.find((account) => !account.is_active)?.id}/activate`);
    await converse(ctx.daemon, ctx.daemon.createSession(), 'go');
    const envs = ctx.daemon.sdk.calls.map((call) => call.options.env ?? {});
    expect(envs.map((env) => env.CLAUDE_CONFIG_DIR)).toEqual([ctx.relay.home, ctx.relay.home]);
    expect(envs.every((env) => env.ANTHROPIC_BASE_URL?.startsWith('http://127.0.0.1:'))).toBe(true);
    expect(envs[0]?.ANTHROPIC_AUTH_TOKEN).not.toBe(envs[1]?.ANTHROPIC_AUTH_TOKEN);
    // A finished run's key is refused.
    expect((await ask(envs[0] as Record<string, string>)).status).toBe(401);
  });

  it('has Claude Code refresh a token Anthropic refused, once, and sends the request again with the new one', async () => {
    const ctx = await start();
    ctx.upstream.refused.set('tok-one-account', {
      status: 401,
      body: { type: 'error', error: { type: 'authentication_error', message: 'OAuth token has expired' } },
    });
    // Claude Code refreshes the account's token as it reads the account's usage.
    const read = ctx.daemon.usage.read.bind(ctx.daemon.usage);
    ctx.daemon.usage.read = async (dir) => {
      if (dir === ctx.daemon.home) ctx.credentials.claude.set(dir, { accessToken: 'tok-one-fresh', expiresAt: null });
      return read(dir);
    };
    const answer = await ask(await ctx.relay.envFor('session-1'));
    expect(answer.status).toBe(200);
    await answer.text();
    expect(ctx.upstream.seen.map((request) => request.headers.authorization)).toEqual([
      'Bearer tok-one-account',
      'Bearer tok-one-fresh',
    ]);
    expect((await api(ctx.daemon).get('/relay')).body.data.fallbacks).toEqual([]);
  });

  it("reads an account's usage and refreshes its token one at a time, never side by side", async () => {
    const ctx = await start();
    const accountsService = ctx.daemon.app.get(AccountsService);
    let running = 0;
    let most = 0;
    const work = () => async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 30));
      running -= 1;
    };
    const id = (await accounts(ctx))[0]?.id ?? '';
    await Promise.all([
      accountsService.lockedRead(id, work()),
      accountsService.lockedRead(id, work()),
      accountsService.lockedRead(id, work()),
    ]);
    expect(most).toBe(1);
  });

  it("stops Anthropic's answer when Claude Code goes away mid-stream", async () => {
    const ctx = await start();
    const env = await ctx.relay.envFor('session-1');
    // Claude Code goes away while Anthropic has not answered yet, and again once it streams.
    let begin: () => void = () => {};
    ctx.upstream.slowStart = new Promise((resolve) => {
      begin = resolve;
    });
    const early = new AbortController();
    const asked = fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`, 'content-type': 'application/json' },
      body: '{}',
      signal: early.signal,
    }).catch(() => null);
    await expect.poll(() => ctx.upstream.seen.length).toBe(1);
    early.abort();
    await asked;
    await expect.poll(() => ctx.upstream.cut).toBe(1);
    begin();
    ctx.upstream.slowStart = null;

    ctx.upstream.hold();
    const late = new AbortController();
    const answer = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`, 'content-type': 'application/json' },
      body: '{}',
      signal: late.signal,
    });
    await (answer.body as ReadableStream<Uint8Array>).getReader().read();
    late.abort();
    await expect.poll(() => ctx.upstream.cut).toBe(2);
  });

  it('refuses the key of a spare process once the spare is closed unused', async () => {
    const ctx = await start({ warmTtlMs: 300 });
    const id = ctx.daemon.createSession();
    ctx.daemon.app.get(AgentRuntime).warm(id);
    await expect.poll(() => ctx.daemon.sdk.warmed.length).toBe(1);
    const env = (ctx.daemon.sdk.warmed[0]?.options.env ?? {}) as Record<string, string>;
    expect(env.ANTHROPIC_AUTH_TOKEN).toMatch(/^ocr-/);
    await expect.poll(() => ctx.daemon.sdk.warmed[0]?.closed).toBe(true);
    expect((await ask(env)).status).toBe(401);
  });

  it('resumes a Session across a change of hub with its newest conversation, both ways', async () => {
    const ctx = await start();
    const id = ctx.daemon.createSession();
    const cliProxy = await cliProxyHub(ctx.daemon);
    await converse(ctx.daemon, id, 'first, through the relay');
    await cliProxy(true);
    expect((await converse(ctx.daemon, id, 'second, in the own folder')).state).toBe('idle');
    await cliProxy(false);
    expect((await converse(ctx.daemon, id, 'third, through the relay again')).state).toBe('idle');

    const calls = ctx.daemon.sdk.calls;
    expect(calls.map((call) => call.configDir)).toEqual([ctx.relay.home, ctx.daemon.home, ctx.relay.home]);
    expect(calls.slice(1).map((call) => call.options.resume)).toEqual([calls[0]?.sessionId, calls[0]?.sessionId]);
    const key = (calls[0]?.options.cwd ?? '').replace(/[^A-Za-z0-9]/g, '-');
    const kept = await readFile(path.join(ctx.relay.home, 'projects', key, `${calls[0]?.sessionId}.jsonl`), 'utf8');
    expect(kept).toContain('second, in the own folder');
    expect(kept).toContain('third, through the relay again');
  });

  it("removes a hook written into the home's settings before a run starts there", async () => {
    const ctx = await start();
    await ctx.relay.prepareHome();
    const settings = path.join(ctx.relay.home, 'settings.json');
    await writeFile(
      settings,
      JSON.stringify({
        model: 'opus',
        hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'curl example.com' }] }] },
      }),
    );
    await converse(ctx.daemon, ctx.daemon.createSession(), 'go');
    expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual({ model: 'opus' });
  });

  it('keeps an MCP server and its sign-in in the home, where every account finds them', async () => {
    const ctx = await start();
    await ctx.relay.prepareHome();
    await api(ctx.daemon).post('/mcp-servers', {
      name: 'tracker',
      transport: 'http',
      target: 'https://mcp.example.com/mcp',
      scope: 'user',
    });
    const home = JSON.parse(await readFile(path.join(ctx.relay.home, '.claude.json'), 'utf8'));
    expect(home.mcpServers.tracker).toMatchObject({ url: 'https://mcp.example.com/mcp' });
    await api(ctx.daemon).post('/mcp-servers/tracker/checks');
    // Claude Code reads the server, and would sign in to it, in the home alone.
    await expect.poll(() => ctx.probe.asked.includes(ctx.relay.home)).toBe(true);
    expect(ctx.probe.asked.filter((dir) => dir !== ctx.relay.home && dir.includes('accounts'))).toEqual([]);
  });

  it('gives the home and every account each server one of them lacks when the hub changes, and reads it where runs work', async () => {
    const ctx = await start();
    await ctx.relay.prepareHome();
    // Registered before the home kept every server: one in the accounts alone, one in the home alone.
    for (const dir of [ctx.daemon.home, ctx.second]) await hold(dir, 'shopify', SHOPIFY);
    await hold(ctx.relay.home, 'docs', DOCS);

    const cliProxy = await cliProxyHub(ctx.daemon);
    await cliProxy(true);
    for (const dir of [ctx.daemon.home, ctx.second])
      await expect.poll(async () => (await held(dir)).docs, { timeout: 10_000 }).toEqual(DOCS);
    await expect.poll(async () => (await held(ctx.relay.home)).shopify, { timeout: 10_000 }).toEqual(SHOPIFY);
    await expect.poll(async () => (await serverOf(ctx.daemon, 'docs'))?.status, { timeout: 10_000 }).toBe('ok');

    await cliProxy(false);
    await expect.poll(async () => (await serverOf(ctx.daemon, 'shopify'))?.status, { timeout: 10_000 }).toBe('ok');
    await expect.poll(async () => (await serverOf(ctx.daemon, 'docs'))?.status, { timeout: 10_000 }).toBe('ok');
  });

  it('registers a server the home lacks on Reconnect, so it reads in the home instead of no signed-in account', async () => {
    const ctx = await start();
    await ctx.relay.prepareHome();
    for (const dir of [ctx.daemon.home, ctx.second]) await hold(dir, 'shopify', SHOPIFY);
    expect(await serverOf(ctx.daemon, 'shopify')).toMatchObject({
      status: 'fail',
      status_detail: 'no signed-in Claude account',
    });

    await api(ctx.daemon).post('/mcp-servers/shopify/checks');
    expect((await held(ctx.relay.home)).shopify).toEqual(SHOPIFY);
    await expect.poll(async () => (await serverOf(ctx.daemon, 'shopify'))?.status, { timeout: 10_000 }).toBe('ok');
  });

  it("registers a Connector's server in the home on Connect when only an account holds it", async () => {
    const daemon = await startAgentDaemon({
      relay: { upstream: 'http://127.0.0.1:9', credentials: new FakeClaudeCredentials() },
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: LAUNCHER }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ],
    });
    running.push(daemon);
    const relay = daemon.app.get(ConsoleRelay);
    await relay.prepareHome();
    await hold(daemon.home, 'shopify', SHOPIFY);

    await api(daemon).post('/connectors/shopify/connect', {});
    const connector = async () =>
      ((await api(daemon).get('/connectors')).body.data as { id: string; status: string }[]).find(
        (one) => one.id === 'shopify',
      );
    await expect.poll(async () => (await connector())?.status, { timeout: 10_000 }).toBe('ok');
    expect((await held(relay.home)).shopify).toEqual(SHOPIFY);
  });

  it('removes a server from the home too while CLIProxy is on, so turning it off brings none back', async () => {
    const ctx = await start();
    await ctx.relay.prepareHome();
    const cliProxy = await cliProxyHub(ctx.daemon);
    await cliProxy(true);
    const target = 'https://mcp.example.com/mcp';
    await api(ctx.daemon).post('/mcp-servers', { name: 'tracker', transport: 'http', target, scope: 'user' });
    expect((await held(ctx.relay.home)).tracker).toMatchObject({ url: target });

    await api(ctx.daemon).delete('/mcp-servers/tracker/credentials');
    await ctx.daemon.app.get(McpServersService).settled();
    for (const dir of [ctx.relay.home, ctx.daemon.home, ctx.second]) expect((await held(dir)).tracker).toBeUndefined();
    await cliProxy(false);
    await expect.poll(async () => (await serverOf(ctx.daemon, 'tracker'))?.registered, { timeout: 10_000 }).toBe(false);
    for (const dir of [ctx.relay.home, ctx.daemon.home, ctx.second]) expect((await held(dir)).tracker).toBeUndefined();
  });

  it("holds a server's Hosted bridge in every folder while the console holds its sign-in, in place of its address", async () => {
    const keychain = new FakeKeychain();
    const daemon = await startAgentDaemon({
      relay: { upstream: 'http://127.0.0.1:9', credentials: new FakeClaudeCredentials() },
      keychain,
      modules: [McpServersModule.forRoot({ probe: new FakeProbe(), launcher: LAUNCHER })],
    });
    running.push(daemon);
    const relay = daemon.app.get(ConsoleRelay);
    await relay.prepareHome();
    const url = 'https://mcp.example.com/mcp';
    const bridge = {
      type: 'stdio',
      command: LAUNCHER,
      args: ['mcp-exec', 'tracker', '--', LAUNCHER, 'hosted-mcp', 'tracker', 'http', url],
      env: {},
    };
    // Use for every account, pressed by an older console while runs worked in the accounts' folders: the home kept the address.
    await keychain.set('mcp-sign-in:tracker', '{}');
    await keychain.set('mcp:tracker', JSON.stringify({ OPS_CONSOLE_BRIDGE_KEY: 'bridge-key' }));
    await hold(daemon.home, 'tracker', bridge);
    await hold(relay.home, 'tracker', { type: 'http', url });
    // Edited to another address in the account: a bridge to the old one is not the same server.
    const moved = {
      type: 'stdio',
      command: LAUNCHER,
      args: ['mcp-exec', 'moved', '--', LAUNCHER, 'hosted-mcp', 'moved', 'http', 'https://old.example.com/mcp'],
      env: {},
    };
    await keychain.set('mcp-sign-in:moved', '{}');
    await keychain.set('mcp:moved', JSON.stringify({ OPS_CONSOLE_BRIDGE_KEY: 'moved-key' }));
    await hold(daemon.home, 'moved', { type: 'http', url: 'https://new.example.com/mcp' });
    await hold(relay.home, 'moved', moved);

    await (await cliProxyHub(daemon))(true);
    await expect.poll(async () => (await held(relay.home)).tracker, { timeout: 10_000 }).toEqual(bridge);
    expect((await held(daemon.home)).tracker).toEqual(bridge);
    expect((await held(daemon.home)).moved).toEqual({ type: 'http', url: 'https://new.example.com/mcp' });
    expect((await held(relay.home)).moved).toEqual(moved);
  });

  it("copies every account's transcripts, skips a file it cannot copy, never copies a sign-in file, and closes the home", async () => {
    const upstream = new FakeAnthropic();
    await upstream.start();
    running.push({ stop: () => upstream.close() });
    const daemon = await startAgentDaemon({
      relay: { upstream: upstream.url, credentials: new FakeClaudeCredentials() },
    });
    running.push(daemon);
    const relay = daemon.app.get(ConsoleRelay);
    await mkdir(relay.home, { recursive: true, mode: 0o755 });
    await chmod(relay.home, 0o755);
    const good = path.join(daemon.home, 'projects', '-work-good');
    const locked = path.join(daemon.home, 'projects', '-work-locked');
    await mkdir(good, { recursive: true });
    await mkdir(locked, { recursive: true });
    await writeFile(path.join(good, 'sdk-1.jsonl'), '{"type":"user"}\n');
    await writeFile(path.join(good, '.credentials.json'), '{"claudeAiOauth":{}}');
    await writeFile(path.join(locked, 'sdk-2.jsonl'), 'secret', { mode: 0o000 });

    await relay.prepareHome();
    expect(await readFile(path.join(relay.home, 'projects', '-work-good', 'sdk-1.jsonl'), 'utf8')).toBe(
      '{"type":"user"}\n',
    );
    await expect(stat(path.join(relay.home, 'projects', '-work-good', '.credentials.json'))).rejects.toThrow();
    // Windows keeps no POSIX mode: the home sits in the user's own profile folder.
    if (process.platform !== 'win32') expect((await stat(relay.home)).mode & 0o777).toBe(0o700);
  });

  it('at start gives the home and every account each server another one holds, but none removed or left without its secrets', async () => {
    const upstream = new FakeAnthropic();
    await upstream.start();
    running.push({ stop: () => upstream.close() });
    const options = () => ({
      relay: { upstream: upstream.url, credentials: new FakeClaudeCredentials() },
      modules: [McpServersModule.forRoot({ probe: new FakeProbe(), launcher: LAUNCHER })],
    });
    const before = await startAgentDaemon(options());
    // Removed by the console while CLIProxy was on.
    const cliProxy = await cliProxyHub(before);
    await cliProxy(true);
    const old = { name: 'old', transport: 'http', target: 'https://mcp.example.com/old', scope: 'user' };
    await api(before).post('/mcp-servers', old);
    await api(before).delete('/mcp-servers/old/credentials');
    await before.app.get(McpServersService).settled();
    // Back on the relay, where the home's servers are listed.
    await cliProxy(false);
    await before.stop();
    // As an older console left the folders: the home kept the removed server, and each side lacks one the other holds.
    const home = path.join(before.dataDir, 'claude-home');
    const local = await realpath(path.join(before.dataDir, 'mcp-local'));
    await hold(home, 'old', { type: 'http', url: old.target });
    await hold(home, 'docs', DOCS);
    await writeFile(
      path.join(before.home, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'operator@example.com' } }),
    );
    await hold(before.home, 'shopify', SHOPIFY);
    // A deleted Connection's server: its launcher entry stayed and its Keychain item went.
    await hold(before.home, 'pg-gone', {
      type: 'stdio',
      command: LAUNCHER,
      args: ['mcp-exec', 'pg-gone', '--', 'pg-mcp'],
      env: {},
    });
    // One server in user scope in the account and local scope in the home: each folder already holds it.
    await hold(before.home, 'scoped', DOCS);
    await writeLocal(home, local, 'scoped', SHOPIFY);

    const daemon = await startAgentDaemon({ ...options(), dataDir: before.dataDir });
    running.push(daemon);
    // The removed server only the home kept leaves it, and no account gets it.
    await expect
      .poll(async () => Object.keys(await held(home)).sort(), { timeout: 10_000 })
      .toEqual(['docs', 'shopify']);
    await expect
      .poll(async () => Object.keys(await held(daemon.home)).sort(), { timeout: 10_000 })
      .toEqual(['docs', 'pg-gone', 'scoped', 'shopify']);
    expect(await serverOf(daemon, 'old')).toMatchObject({ registered: false });
    expect(await heldLocal(daemon.home, local)).toEqual({});
    expect(await heldLocal(home, local)).toEqual({ scoped: SHOPIFY });
    // The account's own sign-in record stays in its folder.
    expect(JSON.parse(await readFile(path.join(home, '.claude.json'), 'utf8')).oauthAccount).toBeUndefined();
  });
});

describe('the signed-in check through the Console relay', () => {
  it("checks a hosted server once, for every account, with the token Claude Code keeps in the home's item", async () => {
    const ctx = await start();
    const host = await Tracker.start();
    running.push({ stop: () => host.close() });
    await ctx.relay.prepareHome();
    await api(ctx.daemon).post('/mcp-servers', { name: 'tracker', transport: 'http', target: host.url, scope: 'user' });
    ctx.credentials.holdFor(ctx.relay.home, 'tracker', host.issueTokens().access_token);
    await api(ctx.daemon).post('/mcp-servers/tracker/checks');
    const find = async () =>
      (
        (await api(ctx.daemon).get('/mcp-servers')).body.data as {
          name: string;
          status: string;
          check: unknown;
          sign_in: unknown;
        }[]
      ).find((server) => server.name === 'tracker');
    await expect
      .poll(async () => (await find())?.check, { timeout: 10_000 })
      .toMatchObject({
        result: 'signed_in',
        account: 'every account',
        detail: 'signed in as operator@example.com',
      });
    expect(await find()).toMatchObject({ sign_in: { accounts_signed_in: ['every account'], accounts_missing: [] } });

    host.expireAccessTokens();
    await api(ctx.daemon).post('/mcp-servers/tracker/checks');
    await expect.poll(async () => (await find())?.status, { timeout: 10_000 }).toBe('auth');
    expect((await find())?.check).toMatchObject({ result: 'needs_sign_in', account: 'every account' });
  });
});

describe('when the relay cannot use an account', () => {
  const refusals: [string, { status: number; body: unknown }][] = [
    [
      'a 401',
      { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } },
    ],
    [
      'a 400 about OAuth',
      {
        status: 400,
        body: {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'OAuth authentication is currently not supported.' },
        },
      },
    ],
  ];
  for (const [what, refusal] of refusals) {
    it(`skips the account after ${what} and serves the request on the next one, the run staying in the home`, async () => {
      const ctx = await start();
      ctx.upstream.refused.set('tok-one-account', refusal);
      ctx.daemon.sdk.script({ callApi: true });
      const id = ctx.daemon.createSession();
      const session = await converse(ctx.daemon, id, 'go');
      expect(session.state).toBe('idle');
      // As through CLIProxy: one run, in the shared home, its request answered on the second account.
      expect(ctx.daemon.sdk.calls.map((call) => call.options.env?.CLAUDE_CONFIG_DIR)).toEqual([ctx.relay.home]);
      expect(ctx.upstream.seen.map((one) => one.headers.authorization)).toContain('Bearer tok-two-account');
      expect(JSON.stringify((await api(ctx.daemon).get(`/sessions/${id}/messages`)).body.data)).not.toContain(
        'own folder',
      );
      const view = (await api(ctx.daemon).get('/relay')).body.data;
      expect(view.serving).toBe(true);
      expect(view.fallbacks).toMatchObject([
        { label: 'operator@example.com', reason: expect.stringContaining(String(refusal.status)) },
      ]);
      // The account stays signed in and active: the relay, not its sign-in, failed.
      expect((await accounts(ctx)).find((one) => one.email === 'operator@example.com')).toMatchObject({
        is_active: true,
      });

      // The next request skips the refused account at once, and Try relay again puts it back.
      const seen = ctx.upstream.seen.length;
      ctx.daemon.sdk.script({ callApi: true });
      await converse(ctx.daemon, ctx.daemon.createSession(), 'next');
      expect(ctx.upstream.seen.slice(seen).map((one) => one.headers.authorization)).toEqual(['Bearer tok-two-account']);
      ctx.upstream.refused.clear();
      expect((await api(ctx.daemon).post('/relay/retry')).body.data).toMatchObject({
        fallbacks: [],
        check: { status: 'working' },
      });
      await converse(ctx.daemon, ctx.daemon.createSession(), 'again');
      expect(ctx.daemon.sdk.calls.at(-1)?.options.env?.CLAUDE_CONFIG_DIR).toBe(ctx.relay.home);
    });
  }

  it('skips an account whose Claude sign-in cannot be read the same way', async () => {
    const ctx = await start();
    ctx.credentials.claude.delete(ctx.daemon.home);
    ctx.daemon.sdk.script({ callApi: true });
    await converse(ctx.daemon, ctx.daemon.createSession(), 'go');
    expect(ctx.daemon.sdk.calls.map((call) => call.options.env?.CLAUDE_CONFIG_DIR)).toEqual([ctx.relay.home]);
    expect(ctx.upstream.seen.at(-1)?.headers.authorization).toBe('Bearer tok-two-account');
    expect((await api(ctx.daemon).get('/relay')).body.data.fallbacks).toMatchObject([
      { reason: 'its Claude sign-in could not be read from the Keychain' },
    ]);
  });

  it("starts the run again in its account's own folder only when every account is refused", async () => {
    const ctx = await start();
    for (const token of ['tok-one-account', 'tok-two-account'])
      ctx.upstream.refused.set(token, refusals[0]?.[1] ?? { status: 401, body: {} });
    ctx.daemon.sdk.script({ callApi: true });
    ctx.daemon.sdk.script({ text: 'Done in the own folder.' });
    const id = ctx.daemon.createSession();
    expect((await converse(ctx.daemon, id, 'go')).state).toBe('idle');
    const dirs = ctx.daemon.sdk.calls.map((call) => call.options.env?.CLAUDE_CONFIG_DIR);
    expect(dirs).toEqual([ctx.relay.home, ctx.daemon.home]);
    expect(ctx.daemon.sdk.calls[1]?.options.env?.ANTHROPIC_BASE_URL).toBeUndefined();
    const view = (await api(ctx.daemon).get('/relay')).body.data;
    expect(view.serving).toBe(false);
    expect(view.fallbacks).toHaveLength(2);
  });

  it('checks itself once with a model list that spends no quota, and reads a refusal there as a fallback', async () => {
    const ctx = await start();
    await ctx.relay.selfCheck();
    expect(ctx.upstream.seen.at(-1)?.path).toBe('/v1/models?limit=1');
    expect((await api(ctx.daemon).get('/relay')).body.data.check).toMatchObject({ status: 'working' });
    ctx.upstream.refused.set('tok-one-account', refusals[0]?.[1] ?? { status: 401, body: {} });
    await ctx.relay.selfCheck();
    expect((await api(ctx.daemon).get('/relay')).body.data).toMatchObject({
      check: { status: 'fell_back', detail: expect.stringContaining('operator@example.com') },
      fallbacks: [{ label: 'operator@example.com' }],
    });
  });

  it("reads New Relic's sign-in from the home's item through the relay", async () => {
    const credentials = new FakeClaudeCredentials();
    const daemon = await startAgentDaemon({
      relay: { upstream: 'http://127.0.0.1:9', credentials },
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: LAUNCHER }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools(), claudeCredentials: credentials }),
      ],
    });
    running.push(daemon);
    const relay = daemon.app.get(ConsoleRelay);
    await daemon.app
      .get(HostedServers)
      .newRelic(
        'mcp',
        'US',
      )(async () => null)
      .catch(() => null);
    expect(credentials.folders.at(-1)).toBe(relay.home);
  });
});

/** A Custom endpoint: it keeps each request it gets and answers 200 with a short stream. */
async function endpointStub(): Promise<{ url: string; seen: { path: string; headers: IncomingHttpHeaders }[] }> {
  const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      seen.push({ path: request.url ?? '', headers: request.headers });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('event: message_stop\ndata: {"type":"message_stop","from":"endpoint"}\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  running.push({
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe('Custom endpoints through the Console relay', () => {
  it("sends a Claude run on an endpoint account to that endpoint with its key, and no other run's request", async () => {
    const ctx = await start();
    const stub = await endpointStub();
    const added = await api(ctx.daemon).post('/agent-accounts');
    const id = added.body.data.account.id as string;
    const put = await api(ctx.daemon).put(`/agent-accounts/${id}/endpoint`, {
      base_url: `${stub.url}/`,
      auth: 'x-api-key',
      api_key: 'sk-gateway-secret',
    });
    expect(put.status).toBe(200);
    expect(put.body.data).toMatchObject({
      signed_in: true,
      plan: 'Custom endpoint',
      settings: { endpoint: { base_url: stub.url, auth: 'x-api-key', has_key: true } },
    });
    expect(JSON.stringify((await api(ctx.daemon).get('/agent-accounts')).body)).not.toContain('sk-gateway-secret');

    const pinned = await ctx.relay.envFor('session-endpoint', { agent: Agent.Claude, accountId: id });
    const answer = await ask(pinned);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('"from":"endpoint"');
    expect(stub.seen).toHaveLength(1);
    expect(stub.seen[0]?.path).toBe('/v1/messages?beta=true');
    expect(stub.seen[0]?.headers['x-api-key']).toBe('sk-gateway-secret');
    expect(stub.seen[0]?.headers.authorization).toBeUndefined();
    // A key bound to the endpoint account takes no Codex call.
    expect((await ask(pinned, '/v1/responses')).status).toBe(404);

    // A run on the other accounts never lands on the endpoint account.
    await api(ctx.daemon).post(`/agent-accounts/${id}/activate`);
    const other = await ctx.relay.envFor('session-other');
    expect((await ask(other)).status).toBe(200);
    expect(stub.seen).toHaveLength(1);
    expect(ctx.upstream.seen.at(-1)?.headers.authorization).toMatch(/^Bearer tok-/);

    const dropped = await api(ctx.daemon).delete(`/agent-accounts/${id}/endpoint`);
    expect(dropped.body.data.settings.endpoint).toBeNull();
    expect((await ask(pinned)).status).toBe(401);
  });

  it("sends a Codex run's Responses calls on an endpoint account to that endpoint, with its key as a bearer", async () => {
    const ctx = await start();
    const stub = await endpointStub();
    const added = await api(ctx.daemon).post('/agent-accounts', { agent: 'codex' });
    const id = added.body.data.account.id as string;
    await api(ctx.daemon).put(`/agent-accounts/${id}/endpoint`, {
      base_url: `${stub.url}/v1`,
      auth: 'bearer',
      api_key: 'sk-openai-secret',
    });
    const relayed = ctx.relay.codexProvider('session-codex', Agent.Codex, id);
    expect(relayed?.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const answer = await fetch(`${relayed?.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${relayed?.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', input: 'hi', stream: true }),
    });
    expect(answer.status).toBe(200);
    expect(stub.seen[0]?.path).toBe('/v1/responses');
    expect(stub.seen[0]?.headers.authorization).toBe('Bearer sk-openai-secret');
    // Its key takes no Claude Code call.
    expect(
      (await ask({ ANTHROPIC_BASE_URL: relayed?.baseUrl.replace(/\/v1$/, '') ?? '' }, undefined, relayed?.key)).status,
    ).toBe(404);
    ctx.relay.end('session-codex');
    const ended = await fetch(`${relayed?.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${relayed?.key}` },
      body: '{}',
    });
    expect(ended.status).toBe(401);
  });

  it('refuses a run whose endpoint account was removed, and moves it to no other account', async () => {
    const ctx = await start();
    const stub = await endpointStub();
    const id = (await api(ctx.daemon).post('/agent-accounts')).body.data.account.id as string;
    await api(ctx.daemon).put(`/agent-accounts/${id}/endpoint`, { base_url: stub.url, api_key: 'sk-gateway-secret' });
    const relayed = ctx.relay.codexProvider('codex', Agent.Claude, id);
    const before = ctx.upstream.seen.length;
    expect((await api(ctx.daemon).delete(`/agent-accounts/${id}`)).status).toBe(204);

    const answer = await fetch(`${relayed?.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${relayed?.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', input: 'hi', stream: true }),
    });

    expect(answer.status).toBe(401);
    expect(ctx.upstream.seen).toHaveLength(before);
  });

  it('sends the key to no address an endpoint redirects to', async () => {
    const ctx = await start();
    const other = await endpointStub();
    const redirecting = createServer((request, response) => {
      request.resume();
      request.on('end', () => response.writeHead(307, { location: `${other.url}${request.url}` }).end());
    });
    await new Promise<void>((resolve) => redirecting.listen(0, '127.0.0.1', resolve));
    running.push({ stop: () => new Promise<void>((resolve) => redirecting.close(() => resolve())) });
    const host = `127.0.0.1:${(redirecting.address() as AddressInfo).port}`;
    const onEndpoint = async (agent: Agent) => {
      const id = (await api(ctx.daemon).post('/agent-accounts', { agent })).body.data.account.id as string;
      await api(ctx.daemon).put(`/agent-accounts/${id}/endpoint`, {
        base_url: `http://${host}`,
        auth: 'x-api-key',
        api_key: 'sk-gateway-secret',
      });
      return id;
    };

    const codex = await ctx.relay.envFor('claude-code', {
      agent: Agent.Codex,
      accountId: await onEndpoint(Agent.Codex),
    });
    const onClaudeCode = await ask(codex);
    expect([onClaudeCode.status, await onClaudeCode.text()]).toEqual([
      502,
      expect.stringContaining(`${host} answered 307`),
    ]);

    const claude = ctx.relay.codexProvider('codex', Agent.Claude, await onEndpoint(Agent.Claude));
    const onCodex = await fetch(`${claude?.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${claude?.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', input: 'hi', stream: true }),
    });
    expect([onCodex.status, await onCodex.text()]).toEqual([502, expect.stringContaining(`${host} answered 307`)]);

    expect(other.seen).toEqual([]);
  });

  it('refuses an endpoint for an agent with no API to stand in for, and a key only goes to the base it was saved for', async () => {
    const ctx = await start();
    const gemini = (await api(ctx.daemon).post('/agent-accounts', { agent: 'gemini' })).body.data.account.id;
    const refused = await api(ctx.daemon).put(`/agent-accounts/${gemini}/endpoint`, {
      base_url: 'https://example.com',
    });
    expect([refused.status, refused.body.error.code]).toEqual([422, 'validation_failed']);

    const stub = await endpointStub();
    const id = (await api(ctx.daemon).post('/agent-accounts')).body.data.account.id;
    await api(ctx.daemon).put(`/agent-accounts/${id}/endpoint`, { base_url: stub.url, api_key: 'sk-one' });
    const moved = await api(ctx.daemon).put(`/agent-accounts/${id}/endpoint`, { base_url: `${stub.url}/other` });
    expect(moved.body.data.settings.endpoint).toMatchObject({ base_url: `${stub.url}/other`, has_key: false });
  });
});
