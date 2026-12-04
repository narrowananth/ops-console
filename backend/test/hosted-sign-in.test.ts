import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { KEYCHAIN } from '../src/keychain/keychain';
import { runHostedBridge } from '../src/mcp/hosted-bridge';
import { parseEnv, secretsKey } from '../src/mcp/launcher';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { type AgentDaemon, api, signIn, startAgentDaemon, until } from './agent-fixtures';
import type { FakeKeychain } from './fakes/keychain';
import { FakeMcpHost, json, type ToolDef, text } from './fakes/oauth-mcp';
import { FakeProbe } from './fakes/probe';

const LAUNCHER = '/opt/ops-console/bin/ops-console';

/** A hosted tracker: an identity call, a search, and the OAuth endpoints that let any client register. */
class FakeTracker extends FakeMcpHost {
  /** The server offers `whoami`. */
  identity = true;

  private constructor() {
    super(true);
  }

  static async start(): Promise<FakeTracker> {
    const host = new FakeTracker();
    await host.listen();
    return host;
  }

  protected tools(): ToolDef[] {
    return [
      ...(this.identity
        ? [{ name: 'whoami', inputSchema: {}, run: () => json({ email: 'operator@example.com' }) }]
        : []),
      {
        name: 'search',
        inputSchema: { query: z.string() },
        run: (args: Record<string, unknown>) => text(`found ${String(args.query)}`),
      },
    ];
  }
}

type Server = Record<string, unknown> & {
  name: string;
  status: string;
  sign_in: { holder: string; refused: string | null; accounts_signed_in: string[] } | null;
  check: { result: string; account: string | null } | null;
};
type Ctx = { daemon: AgentDaemon; host: FakeTracker; keychain: FakeKeychain; dirs: string[] };

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0)) await item.stop();
});

/** Two signed-in accounts, the Daemon sign-in turned on, and the browser that finishes each sign-in at once. */
async function start(): Promise<Ctx> {
  const host = await FakeTracker.start();
  running.push({ stop: () => host.close() });
  const daemon = await startAgentDaemon({
    modules: [
      McpServersModule.forRoot({
        probe: new FakeProbe(),
        launcher: LAUNCHER,
        hosted: { signInMs: 10_000, openPage: async (url) => void (await host.visit(url)) },
      }),
    ],
  });
  running.push(daemon);
  const ctx: Ctx = { daemon, host, keychain: daemon.app.get<FakeKeychain>(KEYCHAIN), dirs: [daemon.home] };
  ctx.dirs.push(await addAccount(ctx, 'second@example.com'));
  await api(daemon).post('/mcp-servers', { name: 'tracker', transport: 'http', target: host.url, scope: 'user' });
  return ctx;
}

async function addAccount(ctx: Ctx, email: string): Promise<string> {
  const added = await api(ctx.daemon).post('/agent-accounts');
  const dir = path.join(ctx.daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(dir, email, 'pro');
  await api(ctx.daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  return dir;
}

const find = async (ctx: Ctx): Promise<Server | undefined> =>
  ((await api(ctx.daemon).get('/mcp-servers')).body.data as Server[]).find((server) => server.name === 'tracker');

async function registered(configDir: string): Promise<Record<string, Record<string, unknown>>> {
  return JSON.parse(await readFile(path.join(configDir, '.claude.json'), 'utf8')).mcpServers ?? {};
}

/** Sign in, and wait for the bridge to be registered and checked. */
async function signInOnce(ctx: Ctx): Promise<Server | undefined> {
  await api(ctx.daemon).post('/mcp-servers/tracker/auth');
  return until(
    () => find(ctx),
    // The check of the bridge, which speaks for every account, follows the registration in every account.
    (server) => server?.sign_in?.holder === 'console' && server.check?.account === null,
    'the Daemon sign-in',
  );
}

/**
 * Starts what Claude Code starts under `configDir` for the tracker: the registered command, with the env vars the
 * launcher reads from the Keychain. Answers tool calls as an MCP client would.
 */
async function bridge(ctx: Ctx, configDir: string) {
  const entry = z
    .object({ command: z.string(), args: z.array(z.string()) })
    .parse((await registered(configDir)).tracker);
  expect(entry.command).toBe(LAUNCHER);
  // `mcp-exec tracker -- <launcher> hosted-mcp <args>`: the launcher hands the bridge entry what follows its command.
  const own = entry.args.slice(entry.args.indexOf('--') + 3);
  const env = parseEnv((await ctx.keychain.get(secretsKey('tracker'))) ?? '');
  const input = new PassThrough();
  const output = new PassThrough();
  const exited = runHostedBridge(own, env, input, output, new PassThrough());
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line) as Record<string, unknown>;
    waiting.get(message.id as number)?.(message);
  });
  let next = 0;
  const ask = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve) => {
      next += 1;
      waiting.set(next, resolve);
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: next, method, params })}\n`);
    });
  await ask('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'claude', version: '1' },
  });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const stop = async () => {
    input.end();
    await exited;
  };
  running.push({ stop });
  return {
    async call(tool: string, args: Record<string, unknown>) {
      return (await ask('tools/call', { name: tool, arguments: args })).result;
    },
    async tools() {
      return ((await ask('tools/list', {})).result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    },
  };
}

describe('the Daemon sign-in', () => {
  it('signs in once with a client of its own and registers the Hosted bridge in every account, one added later too', async () => {
    const ctx = await start();
    expect((await find(ctx))?.sign_in).toMatchObject({ holder: 'per_account', can_share: true });

    expect(await signInOnce(ctx)).toMatchObject({
      transport: 'http',
      target: ctx.host.url,
      auth: 'oauth',
      env_keys: [],
      status: 'ok',
      sign_in: { holder: 'console', can_share: false },
      check: { result: 'signed_in', account: null },
    });
    expect(ctx.host.clients.size).toBe(1);
    const bridged = ['mcp-exec', 'tracker', '--', LAUNCHER, 'hosted-mcp', 'tracker', 'http', ctx.host.url];
    for (const dir of ctx.dirs) {
      expect((await registered(dir)).tracker).toMatchObject({ command: LAUNCHER, args: bridged });
      // No Claude config holds a token.
      expect(await readFile(path.join(dir, '.claude.json'), 'utf8')).not.toMatch(/access-|refresh-/);
    }

    const third = await addAccount(ctx, 'third@example.com');
    expect((await registered(third)).tracker).toMatchObject({ command: LAUNCHER, args: bridged });
    expect(ctx.host.clients.size).toBe(1);
  });

  it('keeps the tools working after an account switch, with no second sign-in', async () => {
    const ctx = await start();
    await signInOnce(ctx);
    const accounts = (await api(ctx.daemon).get('/agent-accounts')).body.data as { id: string; is_active: boolean }[];
    await api(ctx.daemon).post(`/agent-accounts/${accounts.find((account) => !account.is_active)?.id}/activate`);

    const tools = await bridge(ctx, ctx.dirs[1] ?? '');
    expect(await tools.tools()).toEqual(['whoami', 'search']);
    expect(await tools.call('search', { query: 'login' })).toEqual({
      content: [{ type: 'text', text: 'found login' }],
    });
    expect(ctx.host.clients.size).toBe(1);
  });

  it('refreshes a rotating token once when two runs find it refused at the same time', async () => {
    const ctx = await start();
    await signInOnce(ctx);
    ctx.host.rotateRefreshTokens = true;
    const first = await bridge(ctx, ctx.dirs[0] ?? '');
    const second = await bridge(ctx, ctx.dirs[1] ?? '');
    await first.call('search', { query: 'warm' });
    await second.call('search', { query: 'warm' });
    const before = ctx.host.refreshes;

    ctx.host.expireAccessTokens();
    const answers = await Promise.all([
      first.call('search', { query: 'one' }),
      second.call('search', { query: 'two' }),
    ]);
    expect(answers).toEqual([
      { content: [{ type: 'text', text: 'found one' }] },
      { content: [{ type: 'text', text: 'found two' }] },
    ]);
    expect(ctx.host.refreshes).toBe(before + 1);
  });

  it('deletes the sign-in from the Keychain when the server is removed', async () => {
    const ctx = await start();
    await signInOnce(ctx);
    expect(await ctx.keychain.get('mcp-sign-in:tracker')).not.toBeNull();
    await api(ctx.daemon).delete('/mcp-servers/tracker/credentials');
    await until(
      () => ctx.keychain.get('mcp-sign-in:tracker'),
      (item) => item === null,
      'the sign-in gone',
    );
    expect(await ctx.keychain.get(secretsKey('tracker'))).toBeNull();
  });

  it('refuses a token to a caller without the bridge key', async () => {
    const ctx = await start();
    await signInOnce(ctx);
    const refused = await api(ctx.daemon).post('/mcp-servers/tracker/bridge-token', { key: 'not-the-key' });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toMatch(/access-/);
  });
});

describe('the Signed-in check', () => {
  it('reads needs auth when a real call is refused even though the tools list, for every account', async () => {
    const ctx = await start();
    await signInOnce(ctx);
    ctx.host.refuseToolCalls = true;
    await api(ctx.daemon).post('/mcp-servers/tracker/checks');
    expect(
      await until(
        () => find(ctx),
        (server) => server?.check?.result === 'needs_sign_in',
        'the refused check',
      ),
    ).toMatchObject({
      status: 'auth',
      status_detail: 'tracker refused the sign-in',
      check: { result: 'needs_sign_in', account: null },
    });
  });

  it('reads reachable, sign-in not checked, when the server offers no identity call', async () => {
    const ctx = await start();
    ctx.host.identity = false;
    expect(await signInOnce(ctx)).toMatchObject({ status: 'ok', check: { result: 'not_checked', account: null } });
  });
});

describe('a server that turns the console away', () => {
  it("stays on Claude Code's sign-in per account, names the account it checked, and refuses Use for every account", async () => {
    const ctx = await start();
    ctx.host.noRegistration = true;
    await api(ctx.daemon).post('/mcp-servers/tracker/auth');
    const refused = 'tracker does not let Ops Console register: it signs in per Claude account';
    expect(
      await until(
        () => find(ctx),
        (server) => server?.sign_in?.refused !== null,
        'the refusal',
      ),
    ).toMatchObject({ transport: 'http', sign_in: { holder: 'per_account', can_share: false, refused } });
    expect((await registered(ctx.dirs[0] ?? '')).tracker).toMatchObject({ type: 'http', url: ctx.host.url });
    expect(ctx.host.clients.size).toBe(0);

    const shared = await api(ctx.daemon).post('/mcp-servers/tracker/share');
    expect(shared.status).toBe(409);
    expect(shared.body.error.message).toBe(refused);

    await api(ctx.daemon).post('/mcp-servers/tracker/checks');
    expect(
      await until(
        () => find(ctx),
        (server) => server?.check !== null,
        'the per-account check',
      ),
    ).toMatchObject({ status: 'ok', check: { result: 'not_checked', account: 'operator@example.com' } });

    // Opening Integrations reads every account's own sign-in.
    await api(ctx.daemon).post('/mcp-servers/signed-in-checks');
    expect(
      await until(
        () => find(ctx),
        (server) => server?.sign_in?.accounts_signed_in.length === 2,
        'both accounts read',
      ),
    ).toMatchObject({ sign_in: { accounts_signed_in: ['operator@example.com', 'second@example.com'] } });
  });
});
