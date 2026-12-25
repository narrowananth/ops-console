import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  CONNECTOR_ORDER,
  ConnectorId,
  DEFAULT_CONNECTOR_CONFIG,
  ErrorCode,
  HealthStatus,
  type LocalToolId,
  McpTransport,
  type WsEvent,
} from '@ops-console/shared';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '../src/common/errors';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { ConnectorsService } from '../src/connectors/connectors.service';
import { LoopbackGoogleAuth } from '../src/connectors/google-auth';
import { microsoftTokenEnv } from '../src/connectors/microsoft-365';
import type { ProgramInstaller } from '../src/connectors/program-installer';
import { connectors, healthChecks } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type InstallRoute, installRoute } from '../src/machine/package-manager';
import { materialize, parseEnv } from '../src/mcp/launcher';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { McpServersService } from '../src/mcp/mcp-servers.service';
import { resolvingKeychain } from '../src/secrets/secret-references';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';
import { type AgentDaemon, api, listen, signIn, startAgentDaemon, until } from './agent-fixtures';
import { FakeClaudeCredentials } from './fakes/claude-credentials';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeFolderPicker } from './fakes/folder-picker';
import { FakeGoogle } from './fakes/google';
import { FakeKeychain } from './fakes/keychain';
import { FakeGrafana } from './fakes/loki-logs';
import { FakeMicrosoft365 } from './fakes/microsoft-365';
import { FakeNerdGraph } from './fakes/nerdgraph';
import { FakeNewRelic } from './fakes/new-relic-logs';
import { FakeProbe } from './fakes/probe';
import { fakeProgram, launched } from './helpers';

const running: AgentDaemon[] = [];
const googles: FakeGoogle[] = [];
/** The stand-ins for hosted servers a test started. */
const hostedServers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const google of googles.splice(0)) await google.close().catch(() => {});
  for (const server of hostedServers.splice(0)) await server.close().catch(() => {});
});

type Ctx = {
  daemon: AgentDaemon;
  tools: FakeConnectorTools;
  probe: FakeProbe;
  keychain: FakeKeychain;
  dirs: string[];
  /** The stand-in for Google, when the test asked for one. */
  google: FakeGoogle | null;
  /** What Claude Code stored for its MCP servers, and the folder dialog. */
  claude: FakeClaudeCredentials;
  folder: FakeFolderPicker;
  /** The stand-ins for Grafana Cloud and New Relic, when the test asked for them. */
  grafana: FakeGrafana;
  newrelic: FakeNewRelic;
  /** New Relic's regular API, for the User API key route. */
  nerdgraph: FakeNerdGraph;
  /** Softeria's Microsoft 365 server, for its `--login`, `--verify-login` and `--logout`. */
  ms365: FakeMicrosoft365;
  /** The installs a Connector asked for off macOS. */
  programs: FakePrograms;
};

/**
 * The machine's installs as the console routes them for `platform`, with Homebrew there or not. An install puts the
 * program on the PATH. On macOS the Connector tools' Homebrew installs instead, as before.
 */
class FakePrograms implements ProgramInstaller {
  readonly routes: InstallRoute[] = [];
  private asked: LocalToolId | null = null;

  constructor(
    readonly platform: string,
    private readonly tools: FakeConnectorTools,
    private readonly hasBrew = false,
  ) {}

  async route(id: LocalToolId): Promise<InstallRoute> {
    this.asked = id;
    return installRoute(id, this.platform, this.hasBrew, 'x64');
  }

  async install(route: InstallRoute): Promise<void> {
    this.routes.push(route);
    if (this.asked) this.tools.missing.delete(this.asked);
  }
}
type Row = Record<string, unknown> & { id: string; status: string };

/** `google`: Google is the stand-in, with a client the build ships or with none; `signInMs` shortens the wait for a sign-in. */
async function start(
  options: {
    google?: 'shipped' | 'none';
    signInMs?: number;
    keychain?: FakeKeychain;
    /** A stand-in for 1Password's CLI. */
    op?: string;
    /** The OS the installs are for, macOS unless a test says, and whether Homebrew is there. */
    os?: { platform: string; brew: boolean };
  } = {},
): Promise<Ctx> {
  const tools = new FakeConnectorTools();
  const programs = new FakePrograms(options.os?.platform ?? 'darwin', tools, options.os?.brew);
  const probe = new FakeProbe();
  const google = options.google === undefined ? null : await FakeGoogle.start();
  if (google) googles.push(google);
  const auth = google
    ? new LoopbackGoogleAuth(options.google === 'shipped' ? google.client : null, google.endpoints, options.signInMs)
    : undefined;
  const claude = new FakeClaudeCredentials();
  const folder = new FakeFolderPicker();
  const grafana = await FakeGrafana.start();
  const newrelic = await FakeNewRelic.start();
  const nerdgraph = await FakeNerdGraph.start();
  hostedServers.push(grafana, newrelic, nerdgraph);
  const ms365 = await FakeMicrosoft365.start(options.signInMs, options.signInMs);
  const daemon = await startAgentDaemon({
    ...(options.keychain ? { keychain: options.keychain } : {}),
    op: options.op,
    modules: [
      McpServersModule.forRoot({ probe, launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({
        tools,
        google: auth,
        claudeCredentials: claude,
        folderPicker: folder,
        hosts: {
          grafana: grafana.url,
          newRelic: { US: newrelic.url, EU: newrelic.url, JP: newrelic.url },
          newRelicApi: { US: nerdgraph.url, EU: nerdgraph.url, JP: nerdgraph.url },
        },
        grafanaSignInMs: options.signInMs,
        microsoft365: ms365.cli,
        programs,
      }),
    ],
  });
  running.push(daemon);
  const added = await api(daemon).post('/agent-accounts');
  const second = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(second, 'second@example.com', 'pro');
  await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  return {
    daemon,
    tools,
    probe,
    keychain: daemon.keychain as FakeKeychain,
    dirs: [daemon.home, second],
    google,
    claude,
    folder,
    grafana,
    newrelic,
    nerdgraph,
    ms365,
    programs,
  };
}

const list = async (ctx: Ctx): Promise<Row[]> => (await api(ctx.daemon).get('/connectors')).body.data;
const one = async (ctx: Ctx, id: string): Promise<Row> => (await list(ctx)).find((row) => row.id === id) as Row;
/** Fake `claude mcp login <name>` processes of this test's accounts still running. */
const logins = async (ctx: Ctx, name: string): Promise<number> =>
  ctx.dirs.filter((dir) => {
    try {
      process.kill(Number(readFileSync(path.join(dir, `fake-mcp-login-${name}.pid`), 'utf8')), 0);
      return true;
    } catch {
      return false;
    }
  }).length;
const mcpServer = async (ctx: Ctx, name: string): Promise<Row | undefined> =>
  (await api(ctx.daemon).get('/mcp-servers')).body.data.find((s: Row) => s.name === name);
const checks = (events: WsEvent[]) =>
  events.flatMap((event) =>
    event.event === 'connection.checked' && event.data.target === 'connector' ? [event.data] : [],
  );
const readJson = (file: string) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);

/**
 * Delete, and what it leaves: the Connector off with its default settings and no check, and, for `server`, no entry
 * in any folder, no sign-in Claude Code kept there, no row in MCP servers and no Keychain item the console held for
 * it. No answer read after it holds any of `secrets`.
 */
async function deleted(ctx: Ctx, id: ConnectorId, server: string | null, secrets: string[] = []): Promise<Row> {
  const response = await api(ctx.daemon).delete(`/connectors/${id}`);
  expect(response.status).toBe(200);
  expect(response.body.data).toMatchObject({
    status: 'off',
    status_detail: null,
    account_label: null,
    login: null,
    last_checked_at: null,
    sign_in: null,
    pick: null,
    check: null,
    customized: false,
  });
  expect(response.body.data.config).toEqual(DEFAULT_CONNECTOR_CONFIG[id]);
  if (server !== null) {
    for (const key of [`mcp:${server}`, `mcp-argv:${server}`, `mcp-sign-in:${server}`])
      expect(ctx.keychain.values.has(key), key).toBe(false);
    for (const dir of ctx.dirs) {
      expect(readJson(path.join(dir, '.claude.json'))?.mcpServers?.[server], dir).toBeUndefined();
      expect(readJson(path.join(dir, 'fake-mcp-auth.json')) ?? [], dir).not.toContain(server);
    }
    expect(await mcpServer(ctx, server)).toBeUndefined();
  }
  const history = ctx.daemon.app
    .get<Store>(STORE)
    .db.select()
    .from(healthChecks)
    .all()
    .filter((row) => row.targetId === id || row.targetId === server);
  expect(history).toEqual([]);
  const said = JSON.stringify([
    response.body,
    (await api(ctx.daemon).get('/connectors')).body,
    (await api(ctx.daemon).get('/mcp-servers')).body,
  ]);
  for (const secret of secrets) expect(said).not.toContain(secret);
  return response.body.data;
}

/** A server the operator added as cloudwatch, which the console keeps as they registered it. */
const OWN_CLOUDWATCH = launched('/opt/ops-console', 'cloudwatch', 'node', '/opt/mine/cloudwatch.js');

describe('listing', () => {
  it('returns every Connector in the fixed order, off, with their default config', async () => {
    const ctx = await start();
    const rows = await list(ctx);
    expect(rows.map((row) => row.id)).toEqual(CONNECTOR_ORDER);
    expect(rows.every((row) => row.status === 'off' && row.sign_in === null)).toBe(true);
    expect(rows[0]).toMatchObject({
      name: 'Datadog',
      via: 'pup CLI + datadog-pup MCP',
      config: { site: 'datadoghq.com', daily_scan_time: '09:00', rapid_errors_per_10m: 100 },
    });
  });

  it('checks a connected Connector again in the background when its last check is old', async () => {
    const ctx = await start();
    ctx.tools.github = 'octo-operator';
    await api(ctx.daemon).post('/connectors/github/checks');
    const store = ctx.daemon.app.get<Store>(STORE);
    const age = (minutes: number) => {
      store.write((tx) => {
        tx.update(connectors)
          .set({ lastCheckedAt: new Date(Date.now() - minutes * 60_000).toISOString() })
          .where(eq(connectors.id, ConnectorId.Github))
          .run();
      });
    };
    age(5);
    ctx.tools.github = null;
    await list(ctx);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await one(ctx, 'github')).status).toBe('ok');

    age(11);
    await list(ctx);
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'auth',
      'the background check',
    );
    // A Connector that is off is not checked.
    expect((await one(ctx, 'sentry')).last_checked_at).toBeNull();
  });
});

describe('connecting', () => {
  it('signs GitHub in through gh, then records the status, label and login', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    expect((await api(ctx.daemon).post('/connectors/github/connect', {})).status).toBe(202);
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    close();
    expect(await one(ctx, 'github')).toMatchObject({ login: 'octo-operator', account_label: 'octo-operator' });
    expect(checks(events).at(-1)).toMatchObject({ id: 'github', status: 'ok' });
  });

  it("shows gh's one-time code and page while the sign-in waits, and clears them when it ends", async () => {
    const ctx = await start();
    ctx.tools.next = 'hang';
    await api(ctx.daemon).post('/connectors/github/connect', {});
    const waiting = await until(
      () => one(ctx, 'github'),
      (row) => row.sign_in !== null && (row.sign_in as { code: string | null }).code !== null,
      'the code',
    );
    expect(waiting.sign_in).toEqual({ code: 'WXYZ-1234', url: 'https://github.com/login/device' });

    ctx.tools.next = 'ok';
    await api(ctx.daemon).post('/connectors/github/connect', {});
    const done = await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    expect(done.login).toBe('octo-operator');
  });

  it('installs what GitHub needs and registers its MCP server with the gh token in the Keychain only', async () => {
    const ctx = await start();
    ctx.tools.missing = new Set(['gh', 'github-mcp-server']);
    await api(ctx.daemon).post('/connectors/github/connect', {});
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(ctx.tools.brewed).toEqual(['gh', 'github-mcp-server']);
    // One `brew install` for both.
    expect(ctx.tools.brewCalls).toEqual([['gh', 'github-mcp-server']]);
    // The account reads connected first; the server registers right after.
    const server = await until(
      () => mcpServer(ctx, 'github'),
      (found) => found !== undefined,
      'the registration',
    );
    expect(server).toMatchObject({
      target: 'github-mcp-server stdio',
      used_by: 'github',
      env_keys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    });
    expect(JSON.parse(ctx.keychain.values.get('mcp:github') ?? '{}')).toEqual({
      GITHUB_PERSONAL_ACCESS_TOKEN: 'gho_example_token',
    });
  });

  it('installs what GitHub needs on Linux with Homebrew on Linux, and from their releases without it', async () => {
    const withBrew = await start({ os: { platform: 'linux', brew: true } });
    withBrew.tools.missing = new Set(['gh', 'github-mcp-server']);
    await api(withBrew.daemon).post('/connectors/github/connect', {});
    await until(
      () => one(withBrew, 'github'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(withBrew.programs.routes).toEqual([
      { kind: 'brew', args: ['install', 'gh'] },
      { kind: 'brew', args: ['install', 'github-mcp-server'] },
    ]);
    expect(withBrew.tools.brewed).toEqual([]);

    const bare = await start({ os: { platform: 'linux', brew: false } });
    bare.tools.missing = new Set(['gh', 'github-mcp-server']);
    await api(bare.daemon).post('/connectors/github/connect', {});
    await until(
      () => one(bare, 'github'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(bare.programs.routes.map((route) => (route.kind === 'release' ? route.release.from : route.kind))).toEqual([
      'cli/cli',
      'github/github-mcp-server',
    ]);
  });

  it("installs glab on Linux from GitLab's own release when Homebrew is missing", async () => {
    const ctx = await start({ os: { platform: 'linux', brew: false } });
    ctx.tools.missing = new Set(['glab']);
    await api(ctx.daemon).post('/connectors/gitlab/connect', {});
    await until(
      () => ctx.programs.routes,
      (routes) => routes.length === 1,
      'the install',
    );
    expect(ctx.programs.routes.map((route) => (route.kind === 'release' ? route.release.from : route.kind))).toEqual([
      'gitlab.com/gitlab-org/cli',
    ]);
  });

  it('says to install Homebrew when GitHub needs an install and brew is missing', async () => {
    const ctx = await start();
    ctx.tools.missing = new Set(['github-mcp-server', 'brew']);
    await api(ctx.daemon).post('/connectors/github/connect', {});
    const row = await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'auth',
      'the refusal',
    );
    expect(row.status_detail).toContain('install Homebrew from brew.sh');
    expect(ctx.tools.brewed).toEqual([]);
  });

  it('registers the Shopify Dev MCP server with no sign-in', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/shopify/connect', {});
    await until(
      () => one(ctx, 'shopify'),
      (row) => row.status === 'ok',
      'the check',
    );
    const server = (await api(ctx.daemon).get('/mcp-servers')).body.data.find((s: Row) => s.name === 'shopify');
    expect(server).toMatchObject({ target: 'npx -y @shopify/dev-mcp@latest', used_by: 'shopify' });
  });

  it('turns the Shopify server back on when it was turned off in MCP servers', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/shopify/connect', {});
    await until(
      () => one(ctx, 'shopify'),
      (row) => row.status === 'ok',
      'the check',
    );
    await api(ctx.daemon).patch('/mcp-servers/shopify', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/shopify/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'shopify is turned off in MCP servers',
    });

    await api(ctx.daemon).post('/connectors/shopify/connect', {});
    await until(
      () => one(ctx, 'shopify'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the check',
    );
    expect(await mcpServer(ctx, 'shopify')).toMatchObject({ enabled: true, status: 'ok' });
  });

  it('signs Datadog in and registers the datadog-pup server when this pup has one', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/datadog/connect', {});
    await until(
      () => one(ctx, 'datadog'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect((await one(ctx, 'datadog')).account_label).toBe('example-org');
    const server = await until(
      () => mcpServer(ctx, 'datadog-pup'),
      (found) => found !== undefined,
      'the registration',
    );
    expect(server).toMatchObject({ target: 'pup mcp serve', used_by: 'datadog' });
  });

  it('skips the datadog-pup server when pup cannot serve one', async () => {
    const ctx = await start();
    ctx.tools.datadogMcp = false;
    await api(ctx.daemon).post('/connectors/datadog/connect', {});
    await until(
      () => one(ctx, 'datadog'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    const names = (await api(ctx.daemon).get('/mcp-servers')).body.data.map((s: Row) => s.name);
    expect(names).not.toContain('datadog-pup');
  });

  it('registers the MCP server of a Jira Connector in every account and follows its status', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'needs-auth' });
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    const server = (await api(ctx.daemon).get('/mcp-servers')).body.data.find((s: Row) => s.name === 'atlassian');
    expect(server).toMatchObject({ transport: 'http', status: 'ok', used_by: 'jira' });
    // One browser sign-in per Connect: only the active account signs in.
    const [active, other] = ctx.dirs as [string, string];
    expect(existsSync(path.join(active, 'fake-mcp-auth.json'))).toBe(true);
    expect(existsSync(path.join(other, 'fake-mcp-auth.json'))).toBe(false);
  });

  it('moves a Connector with its MCP server between checks', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'failed', error: 'connection refused' });
    // A check answers at once and probes in the background, every account one after another.
    await api(ctx.daemon).post('/mcp-servers/atlassian/checks', {});
    await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'fail',
      'the failed check',
    );

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'connected' });
    await api(ctx.daemon).post('/mcp-servers/atlassian/checks', {});
    const back = await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'ok',
      'the passing check',
    );
    expect(back).toMatchObject({ status: 'ok', status_detail: null });
  });

  it('connects slashdocs at once when its CLI is already signed in, opening no sign-in', async () => {
    const ctx = await start();
    ctx.tools.slashdocs = { email: 'operator@example.com', name: 'Operator' };
    await api(ctx.daemon).patch('/connectors/slashdocs', { config: { server: 'slashdocs.example.com' } });

    await api(ctx.daemon).post('/connectors/slashdocs/connect', {});
    const row = await until(
      () => one(ctx, 'slashdocs'),
      (found) => found.status === 'ok' && found.sign_in === null,
      'the check',
    );

    expect(row).toMatchObject({
      name: 'slashdocs',
      via: 'slashdocs CLI',
      login: 'operator@example.com',
      account_label: 'slashdocs.example.com',
    });
    expect(ctx.tools.slashdocsLogins).toEqual([]);
  });

  it('signs slashdocs in through its CLI to the server set, or the CLI’s own when blank', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/slashdocs/connect', {});
    await until(
      () => one(ctx, 'slashdocs'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    await api(ctx.daemon).delete('/connectors/slashdocs/credentials');
    ctx.tools.slashdocs = null;
    await api(ctx.daemon).patch('/connectors/slashdocs', { config: { server: 'slashdocs.example.com' } });
    await api(ctx.daemon).post('/connectors/slashdocs/connect', {});
    await until(
      () => one(ctx, 'slashdocs'),
      (row) => row.status === 'ok',
      'the second sign-in',
    );

    expect(ctx.tools.slashdocsLogins).toEqual([null, 'slashdocs.example.com']);
  });

  it('says to install slashdocs when its CLI is missing', async () => {
    const ctx = await start();
    ctx.tools.missing.add('slashdocs');
    await api(ctx.daemon).post('/connectors/slashdocs/connect', {});
    const row = await until(
      () => one(ctx, 'slashdocs'),
      (found) => found.status === 'auth',
      'the failed sign-in',
    );
    expect(row.status_detail).toBe('slashdocs is not installed: install the slashdocs CLI, then Connect again');
  });

  it("registers Slack's server with Slack's partner OAuth app, replacing one registered without it", async () => {
    const ctx = await start();
    const [active] = ctx.dirs as [string, string];
    // Registered before the OAuth app: Slack refuses its dynamic client registration.
    const config = JSON.parse(await readFile(path.join(active, '.claude.json'), 'utf8').catch(() => '{}'));
    config.mcpServers = {
      ...config.mcpServers,
      slack: { type: 'http', url: 'https://mcp.slack.com/mcp', headers: {} },
    };
    await writeFile(path.join(active, '.claude.json'), JSON.stringify(config));

    await api(ctx.daemon).post('/connectors/slack/connect', {});
    await until(
      () => one(ctx, 'slack'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );

    for (const dir of ctx.dirs) {
      const servers = JSON.parse(await readFile(path.join(dir, '.claude.json'), 'utf8')).mcpServers;
      expect(servers.slack).toMatchObject({
        type: 'http',
        url: 'https://mcp.slack.com/mcp',
        oauth: { clientId: '1601185624273.8899143856786', callbackPort: 3118 },
      });
    }
  });

  it('reads Slack connected while only an account that is not active needs its sign-in, and reads that account only once active', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/slack/connect', {});
    await until(
      () => one(ctx, 'slack'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    const [, other] = ctx.dirs as [string, string];
    ctx.probe.set(other, 'slack', { status: 'needs-auth' });
    const [active] = ctx.dirs as [string, string];
    const asked = ctx.probe.asked.length;
    await api(ctx.daemon).post('/mcp-servers/slack/checks', {});
    await until(
      async () => ctx.probe.asked.slice(asked),
      (found) => found.length > 0,
      'the check of the one server',
    );
    // Only the active account is asked, and only for that server.
    expect(new Set(ctx.probe.asked.slice(asked))).toEqual(new Set([active]));
    expect(await one(ctx, 'slack')).toMatchObject({ status: 'ok', status_detail: null });
  });

  it('signs GitLab in through the browser, installing glab first, and skips it when glab is signed in', async () => {
    const ctx = await start();
    ctx.tools.missing = new Set(['glab']);
    await api(ctx.daemon).post('/connectors/gitlab/connect', {});
    await until(
      () => one(ctx, 'gitlab'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(ctx.tools.brewed).toEqual(['glab']);
    expect(ctx.tools.gitlabLogins).toEqual(['gitlab.com']);
    expect(await one(ctx, 'gitlab')).toMatchObject({ login: 'gl-operator', account_label: 'gitlab.com' });

    await api(ctx.daemon).post('/connectors/gitlab/connect', {});
    await until(
      () => one(ctx, 'gitlab'),
      (row) => row.sign_in === null,
      'the second connect',
    );
    expect(ctx.tools.gitlabLogins).toEqual(['gitlab.com']);
  });

  it('connects Bitbucket through bkt and the Atlassian server Jira shares, and Disconnect leaves it while one uses it', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'needs-auth' });
    await api(ctx.daemon).post('/connectors/bitbucket/connect', {});
    const connected = await until(
      () => one(ctx, 'bitbucket'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(connected).toMatchObject({ login: 'bb-operator', via: 'bkt CLI + Atlassian MCP' });
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'ok',
      'the Jira check',
    );

    await api(ctx.daemon).delete('/connectors/bitbucket/credentials');
    const server = async () =>
      (await api(ctx.daemon).get('/mcp-servers')).body.data.find((s: Row) => s.name === 'atlassian');
    expect(await server()).toMatchObject({ registered: true });
    await api(ctx.daemon).delete('/connectors/jira/credentials');
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await server()).toMatchObject({ registered: false });
  });

  it('registers the Atlassian server at its v2 address, and moves a v1 registration there when Jira connects again (Behavior 9, 10)', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'needs-auth' });
    const atlassianUrls = () =>
      ctx.dirs.map((dir) => {
        const file = path.join(dir, '.claude.json');
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.atlassian?.url : undefined;
      });
    const mcp = ctx.daemon.app.get(McpServersService);
    // Registered before Atlassian's v2, as an operator who connected Jira last month has it.
    await mcp.ensureRegistered({
      name: 'atlassian',
      transport: McpTransport.Http,
      target: 'https://mcp.atlassian.com/v1/mcp',
    });
    expect(atlassianUrls().filter(Boolean)).not.toEqual([]);
    for (const url of atlassianUrls().filter(Boolean)) expect(url).toBe('https://mcp.atlassian.com/v1/mcp');

    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await until(
      () => atlassianUrls().filter(Boolean),
      (urls) => urls.length > 0 && urls.every((url) => url === 'https://mcp.atlassian.com/v2/mcp'),
      'the server at the v2 address',
    );
  });

  it('leaves a registration at the current address alone, a closing slash aside (Behavior 10)', async () => {
    const ctx = await start();
    const mcp = ctx.daemon.app.get(McpServersService);
    const spec = { name: 'atlassian', transport: McpTransport.Http, target: 'https://mcp.atlassian.com/v2/mcp' };
    expect(await mcp.ensureRegistered(spec)).toBe(true);
    expect(await mcp.ensureRegistered(spec)).toBe(false);
    expect(await mcp.ensureRegistered({ ...spec, target: `${spec.target}/` })).toBe(false);
  });

  it('leaves auth with the reason when the sign-in fails', async () => {
    const ctx = await start();
    ctx.tools.next = 'fail';
    await api(ctx.daemon).post('/connectors/github/connect', {});
    const failed = await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'auth',
      'the failure',
    );
    expect(failed.status_detail).toBe('`login` failed');
  });

  it("leaves auth with Claude Code's reason when an MCP Server sign-in fails", async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'fail';
    try {
      for (const dir of ctx.dirs) ctx.probe.set(dir, 'slack', { status: 'needs-auth' });
      await api(ctx.daemon).post('/connectors/slack/connect', {});
      const failed = await until(
        () => one(ctx, 'slack'),
        (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
        'the failure',
      );
      expect(failed.status_detail).toContain('Incompatible auth server');
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
  });

  it('keeps the sign-in failure when a slower check started before it', async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'fail';
    try {
      for (const dir of ctx.dirs) ctx.probe.set(dir, 'slack', { status: 'needs-auth' });
      await api(ctx.daemon).post('/connectors/slack/connect', {});
      await until(
        () => one(ctx, 'slack'),
        (row) => row.sign_in === null,
        'the first sign-in',
      );
      ctx.probe.delayMs = 1_500;
      // A request is sent once something waits on it.
      const slowCheck = api(ctx.daemon)
        .post('/connectors/slack/checks')
        .then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await api(ctx.daemon).post('/connectors/slack/connect', {});
      await until(
        () => one(ctx, 'slack'),
        (row) => row.sign_in === null && String(row.status_detail ?? '').includes('Incompatible'),
        'the failure',
      );
      await slowCheck;
      expect((await one(ctx, 'slack')).status_detail).toContain('Incompatible auth server');
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
  });

  it('reads a tool that does not answer as fail', async () => {
    const ctx = await start();
    ctx.tools.down = true;
    const checked = await api(ctx.daemon).post('/connectors/github/checks');
    expect(checked.body.data).toMatchObject({ status: 'fail', login: null });
  });
});

describe('config', () => {
  it('names the bad fields and saves nothing', async () => {
    const ctx = await start();
    const bad = await api(ctx.daemon).patch('/connectors/datadog', {
      config: { rapid_errors_per_10m: 'lots', daily_scan_time: '9am', reports_folder: 'elsewhere' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
    expect(bad.body.error.message).toContain('rapid_errors_per_10m');
    expect(bad.body.error.message).toContain('daily_scan_time');
    expect((await one(ctx, 'datadog')).config).toMatchObject({ reports_folder: 'reports' });
  });

  it('keeps blank fields and refuses unknown ones', async () => {
    const ctx = await start();
    const saved = await api(ctx.daemon).patch('/connectors/jira', { config: { site: 'example.atlassian.net' } });
    expect(saved.status).toBe(200);
    const blank = await api(ctx.daemon).patch('/connectors/jira', { config: { site: '' } });
    expect(blank.body.data.config).toEqual({ site: 'example.atlassian.net' });
    for (const config of [{ nope: 1 }, { project_key: 'OPS' }]) {
      expect((await api(ctx.daemon).patch('/connectors/jira', { config })).status).toBe(400);
    }
    const secret = await api(ctx.daemon).patch('/connectors/loki_logs', { config: { secret: 'glc_example_secret' } });
    expect(secret.status).toBe(400);
    expect(JSON.stringify(await one(ctx, 'loki_logs'))).not.toContain('glc_example_secret');
    const key = await api(ctx.daemon).patch('/connectors/new_relic_logs', { config: { secret: 'NRAK-EXAMPLE' } });
    expect(key.status).toBe(400);
    expect(JSON.stringify(await one(ctx, 'new_relic_logs'))).not.toContain('NRAK-EXAMPLE');
  });
});

describe('checks that overlap', () => {
  /** A `pup` status read the test settles: `ok` signs in, `fail` is pup failing. */
  const answer = () => {
    let settle: (signedIn: boolean | Error) => void = () => {};
    const read = new Promise<{ signedIn: boolean; org: string | null }>((resolve, reject) => {
      settle = (outcome) =>
        outcome instanceof Error ? reject(outcome) : resolve({ signedIn: outcome, org: 'example-org' });
    });
    return { read, settle };
  };

  it.each([
    ['the older check finishes first', true],
    ['the newer check finishes first', false],
  ])('keeps the reading of the check that started last when %s', async (_name, olderFirst) => {
    const ctx = await start();
    ctx.tools.datadog = { signedIn: true, org: 'example-org' };
    await api(ctx.daemon).post('/connectors/datadog/connect', {});
    await until(
      () => one(ctx, 'datadog'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    const service = ctx.daemon.app.get(ConnectorsService);
    const older = answer();
    const newer = answer();
    ctx.tools.datadogAnswers.push(older.read, newer.read);
    const first = service.check(ConnectorId.Datadog);
    const second = service.check(ConnectorId.Datadog);
    // Each finish then comes after both starts on the clock as well.
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The older check read pup before it broke; the newer one after.
    const broke = new ApiError(502, ErrorCode.UpstreamFailed, '`pup` failed');
    if (olderFirst) {
      older.settle(true);
      await first;
      newer.settle(broke);
      await second;
    } else {
      newer.settle(broke);
      await second;
      older.settle(true);
      await first;
    }
    expect((await one(ctx, 'datadog')).status).toBe('fail');
  });
});

describe('disconnecting', () => {
  it('clears the login, removes the MCP server, and leaves the CLIs signed in', async () => {
    const ctx = await start();
    ctx.tools.datadog = { signedIn: true, org: 'example-org' };
    await api(ctx.daemon).post('/connectors/datadog/connect', {});
    await until(
      () => one(ctx, 'datadog'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    await until(
      () => mcpServer(ctx, 'datadog-pup'),
      (found) => found?.registered === true,
      'the registration',
    );
    const off = await api(ctx.daemon).delete('/connectors/datadog/credentials');
    expect(off.body, `HTTP ${off.status}`).toMatchObject({ data: { status: 'off', login: null, account_label: null } });
    const server = (await api(ctx.daemon).get('/mcp-servers')).body.data.find((s: Row) => s.name === 'datadog-pup');
    expect(server).toMatchObject({ registered: false });
    expect(ctx.tools.datadog.signedIn).toBe(true);

    await api(ctx.daemon).post('/connectors/gitlab/connect', {});
    await until(
      () => one(ctx, 'gitlab'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    const gone = await api(ctx.daemon).delete('/connectors/gitlab/credentials');
    expect(gone.body.data).toMatchObject({ status: 'off', login: null });
    expect(ctx.tools.gitlab).toBe('gl-operator');
  });

  it('still disconnects when the MCP server is gone from the list by the time it is removed', async () => {
    const ctx = await start();
    ctx.tools.datadog = { signedIn: true, org: 'example-org' };
    await api(ctx.daemon).post('/connectors/datadog/connect', {});
    await until(
      () => mcpServer(ctx, 'datadog-pup'),
      (found) => found?.registered === true,
      'the registration',
    );
    const mcp = ctx.daemon.app.get(McpServersService);
    mcp.remove = async (name: string) => {
      throw new ApiError(404, ErrorCode.NotFound, `no MCP server named ${name}`);
    };
    const off = await api(ctx.daemon).delete('/connectors/datadog/credentials');
    expect(off.body, `HTTP ${off.status}`).toMatchObject({ data: { status: 'off', login: null } });
  });

  it('opens the sign-in of a server it just registered at once, and Disconnect stops it', async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'hang';
    try {
      const reads = ctx.probe.ones;
      await api(ctx.daemon).post('/connectors/sentry/connect', {});
      await until(
        () => logins(ctx, 'sentry'),
        (count) => count === 1,
        'claude mcp login',
      );
      // No one-server read ran first: the new registration holds no sign-in.
      expect(ctx.probe.ones).toBe(reads);
      await api(ctx.daemon).delete('/connectors/sentry/credentials');
      await until(
        () => logins(ctx, 'sentry'),
        (count) => count === 0,
        'the login to stop',
      );
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
  });

  it('Cancel stops a sign-in still waiting on the browser and leaves the Connector as it was', async () => {
    const ctx = await start();
    ctx.tools.next = 'hang';
    await api(ctx.daemon).post('/connectors/github/connect', {});
    await until(
      () => one(ctx, 'github'),
      (row) => row.sign_in !== null,
      'the sign-in',
    );
    const cancelled = await api(ctx.daemon).delete('/connectors/github/sign-in');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toMatchObject({ status: 'off', status_detail: null, sign_in: null });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await one(ctx, 'github')).toMatchObject({ status: 'off', sign_in: null });

    // Nothing to stop: the Connector answers as it is.
    expect((await api(ctx.daemon).delete('/connectors/github/sign-in')).body.data).toMatchObject({ status: 'off' });
  });

  it("Cancel stops Claude Code's MCP sign-in and keeps a connected Connector connected", async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the first sign-in',
    );
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'needs-auth' });
    await rm(path.join(ctx.dirs[0] ?? '', 'fake-mcp-auth.json'), { force: true });
    // The sign-in expired: a check reads it before the operator presses Connect again.
    await api(ctx.daemon).post('/mcp-servers/atlassian/checks', {});
    await until(
      async () => (await api(ctx.daemon).get('/mcp-servers')).body.data.find((s: Row) => s.name === 'atlassian'),
      (server) => server?.status === 'auth',
      'the expired sign-in',
    );
    process.env.FAKE_MCP_LOGIN = 'hang';
    try {
      await api(ctx.daemon).post('/connectors/jira/connect', {});
      await until(
        () => logins(ctx, 'atlassian'),
        (count) => count === 1,
        'claude mcp login',
      );
      const cancelled = await api(ctx.daemon).delete('/connectors/jira/sign-in');
      expect(cancelled.body.data).toMatchObject({ status: 'ok', sign_in: null });
      await until(
        () => logins(ctx, 'atlassian'),
        (count) => count === 0,
        'the login to stop',
      );
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
  });

  it('stops a sign-in still waiting on the browser', async () => {
    const ctx = await start();
    ctx.tools.next = 'hang';
    await api(ctx.daemon).post('/connectors/github/connect', {});
    await api(ctx.daemon).delete('/connectors/github/credentials');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await one(ctx, 'github')).status).toBe('off');
  });
});

describe('deleting', () => {
  it('answers with a Connector that never connected as it was, and refuses an unknown one', async () => {
    const ctx = await start();
    await deleted(ctx, ConnectorId.Sentry, 'sentry');
    const unknown = await api(ctx.daemon).delete('/connectors/nope');
    expect([unknown.status, unknown.body.error.code]).toEqual([400, 'validation_failed']);
  });

  it("leaves the CLI signed in and GitHub's server gone, with the gh token copy it held", async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/github/connect', {});
    await until(
      () => mcpServer(ctx, 'github'),
      (server) => server?.registered === true,
      'the github registration',
    );
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    await deleted(ctx, ConnectorId.Github, 'github', ['gho_example_token']);
    expect(ctx.tools.github).toBe('octo-operator');
  });

  it('keeps the Atlassian server while Bitbucket still uses it, and deletes it with the last one', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'atlassian', { status: 'needs-auth' });
    await api(ctx.daemon).post('/connectors/bitbucket/connect', {});
    await until(
      () => one(ctx, 'bitbucket'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await until(
      () => one(ctx, 'jira'),
      (row) => row.status === 'ok',
      'the Jira check',
    );
    await deleted(ctx, ConnectorId.Jira, null);
    expect(await mcpServer(ctx, 'atlassian')).toMatchObject({ registered: true });
    await deleted(ctx, ConnectorId.Bitbucket, 'atlassian');
  });

  it('reads Loki as at its defaults after Delete while a stored secret masks localhost in its config', async () => {
    const ctx = await start();
    rememberSecret('localhost');
    try {
      await api(ctx.daemon).patch('/connectors/loki_logs', { config: { environments: ['prod', 'staging'] } });
      expect(await one(ctx, 'loki_logs')).toMatchObject({ customized: true });
      const response = await api(ctx.daemon).delete('/connectors/loki_logs');
      expect(response.body.data.config.parked.url).toBe('http://[redacted]:3100');
      expect(response.body.data.customized).toBe(false);
      expect(await one(ctx, 'loki_logs')).toMatchObject({ customized: false });
    } finally {
      forgetSecrets();
    }
  });
});

describe('needing a Connector', () => {
  it('refuses an action whose Connector is not ok, naming it', async () => {
    const ctx = await start();
    const service = ctx.daemon.app.get(ConnectorsService);
    expect(() => service.require(ConnectorId.Github)).toThrowError(
      expect.objectContaining({ status: 409, code: 'connector_not_connected', message: 'GitHub is not connected' }),
    );
    ctx.tools.github = 'octo-operator';
    await api(ctx.daemon).post('/connectors/github/checks');
    expect(() => service.require(ConnectorId.Github)).not.toThrow();
  });
});

describe('secrets', () => {
  it('shows no token in a response, an event or the log', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const responses = [(await api(ctx.daemon).post('/connectors/github/connect', {})).body];
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    responses.push(await list(ctx), (await api(ctx.daemon).post('/connectors/github/checks')).body);
    close();
    expect(JSON.stringify([responses, events, ctx.daemon.log])).not.toContain('gho_example_token');
  });
});

describe('Google Connectors', () => {
  const GOOGLE = ['google_docs', 'google_sheets', 'google_drive'];
  const status = (ctx: Ctx, id: string, want: string) =>
    until(
      () => one(ctx, id),
      (row) => row.status === want && row.sign_in === null,
      `${id} ${want}`,
    );
  /** The operator in the browser: waits for the Connector's Google page, then goes through Google's chooser. */
  const signInAs = async (ctx: Ctx, id: string, email = 'operator@example.com') => {
    const google = ctx.google as FakeGoogle;
    google.email = email;
    const waiting = await until(
      () => one(ctx, id),
      (row) => (row.sign_in as { url: string | null } | null)?.url != null,
      'the waiting sign-in',
    );
    await google.visit((waiting.sign_in as { url: string }).url);
    await status(ctx, id, 'ok');
  };
  const registered = (ctx: Ctx, name: string) =>
    ctx.dirs.map((dir) => JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers?.[name]);

  it('lists the three after slashdocs, and Gmail last, off, with an empty config', async () => {
    const ctx = await start({ google: 'shipped' });
    const rows = await list(ctx);
    expect(rows).toHaveLength(30);
    expect(rows.slice(-21, -18).map((row) => [row.id, row.name, row.via, row.status, row.config])).toEqual([
      ['google_docs', 'Google Docs', 'Google Docs API', 'off', {}],
      ['google_sheets', 'Google Sheets', 'Google Sheets API', 'off', {}],
      ['google_drive', 'Google Drive', 'Google Drive API', 'off', {}],
    ]);
    expect([rows.at(-1)].map((row) => [row?.id, row?.name, row?.via, row?.status, row?.config])).toEqual([
      ['gmail', 'Gmail', 'Gmail API · read only', 'off', {}],
    ]);
    expect(rows.map((row) => row.id).slice(-22)).toEqual([
      'slashdocs',
      ...GOOGLE,
      'otel_logs',
      'cloudwatch_logs',
      'loki_logs',
      'new_relic_logs',
      'figma',
      'notion',
      'shortcut',
      'render',
      'terraform',
      'vercel',
      'cloudflare',
      'stripe',
      'jenkins',
      'aws',
      'azure_devops',
      'outlook',
      'teams',
      'gmail',
    ]);
    // Nothing is typed in the pane.
    expect((await api(ctx.daemon).patch('/connectors/google_docs', { config: { client_id: 'x' } })).status).toBe(400);
  });

  it("opens Google's chooser, waits, and connects as the account the operator picks in every Claude account", async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    const { events, close } = await listen(ctx.daemon);
    expect((await api(ctx.daemon).post('/connectors/google_docs/connect', {})).status).toBe(202);
    const waiting = await until(
      () => one(ctx, 'google_docs'),
      (row) => (row.sign_in as { url: string | null } | null)?.url != null,
      'the waiting sign-in',
    );
    const url = (waiting.sign_in as { code: string | null; url: string }).url;
    expect(waiting.sign_in).toEqual({ code: null, url });
    expect(url.startsWith(google.endpoints.auth)).toBe(true);
    expect(ctx.tools.opened).toEqual([url]);

    await google.visit(url);
    await status(ctx, 'google_docs', 'ok');
    close();
    expect(await one(ctx, 'google_docs')).toMatchObject({
      account_label: 'operator@example.com',
      login: 'operator@example.com',
      status_detail: null,
    });
    expect(
      checks(events)
        .filter((event) => event.id === 'google_docs')
        .at(-1),
    ).toMatchObject({ status: 'ok' });
    // Docs' scopes only, and the account chooser.
    const asked = new URL(url).searchParams;
    expect(google.scopes[0]).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/documents']);
    expect(asked.get('prompt')).toContain('select_account');
    expect(asked.get('code_challenge_method')).toBe('S256');

    // The bridge is registered in every Claude account, wrapped by the launcher, with the sign-in only in the Keychain.
    for (const entry of registered(ctx, 'google-docs')) {
      expect(entry).toMatchObject({
        command: '/opt/ops-console',
        args: ['mcp-exec', 'google-docs', '--', '/opt/ops-console', 'google-mcp', 'docs'],
      });
    }
    const env = JSON.parse((await ctx.keychain.get('mcp:google-docs')) as string);
    expect(env).toEqual({
      GOOGLE_CLIENT_ID: google.client.clientId,
      GOOGLE_CLIENT_SECRET: google.client.clientSecret,
      GOOGLE_REFRESH_TOKEN: google.refreshToken,
    });
    for (const dir of ctx.dirs) {
      expect(readFileSync(path.join(dir, '.claude.json'), 'utf8')).not.toContain(env.GOOGLE_REFRESH_TOKEN);
    }
  });

  it('signs Gmail in with the same client, asking only to read mail, and registers the bridge for gmail', async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    expect((await api(ctx.daemon).post('/connectors/gmail/connect', {})).status).toBe(202);
    await signInAs(ctx, 'gmail', 'mail@example.com');
    expect(await one(ctx, 'gmail')).toMatchObject({
      status: 'ok',
      account_label: 'mail@example.com',
      login: 'mail@example.com',
      config: {},
    });
    expect(google.scopes[0]).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly']);
    for (const entry of registered(ctx, 'gmail')) {
      expect(entry).toMatchObject({
        command: '/opt/ops-console',
        args: ['mcp-exec', 'gmail', '--', '/opt/ops-console', 'google-mcp', 'gmail'],
      });
    }
    expect(JSON.parse((await ctx.keychain.get('mcp:gmail')) as string)).toEqual({
      GOOGLE_CLIENT_ID: google.client.clientId,
      GOOGLE_CLIENT_SECRET: google.client.clientSecret,
      GOOGLE_REFRESH_TOKEN: google.refreshToken,
    });
    // Nothing is typed in the pane: no client of the operator's own.
    expect((await api(ctx.daemon).patch('/connectors/gmail', { config: { client_id: 'x' } })).status).toBe(400);
    expect((await api(ctx.daemon).post('/connectors/gmail/checks')).body.data).toMatchObject({ status: 'ok' });
  });

  it('signs each Connector in on its own, as a different Google account, and two may wait at once', async () => {
    const ctx = await start({ google: 'shipped' });
    await api(ctx.daemon).post('/connectors/google_sheets/connect', {});
    await api(ctx.daemon).post('/connectors/google_drive/connect', {});
    await signInAs(ctx, 'google_drive', 'drive@example.com');
    await signInAs(ctx, 'google_sheets', 'sheets@example.com');
    expect(await one(ctx, 'google_sheets')).toMatchObject({ login: 'sheets@example.com' });
    expect(await one(ctx, 'google_drive')).toMatchObject({ login: 'drive@example.com' });
    expect((await one(ctx, 'google_docs')).status).toBe('off');
    expect(registered(ctx, 'google-docs').every((entry) => entry === undefined)).toBe(true);
    expect((ctx.google as FakeGoogle).scopes.map((scopes) => scopes[2])).toEqual([
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/spreadsheets',
    ]);
  });

  it('Cancel stops one wait and keeps the status the Connector had', async () => {
    const ctx = await start({ google: 'shipped' });
    await api(ctx.daemon).post('/connectors/google_docs/connect', {});
    await until(
      () => one(ctx, 'google_docs'),
      (row) => row.sign_in !== null,
      'the waiting sign-in',
    );
    const cancelled = await api(ctx.daemon).delete('/connectors/google_docs/sign-in');
    expect(cancelled.body.data).toMatchObject({ status: 'off', sign_in: null });
    // Connect starts the wait again, and a Google page opened for the first one no longer finishes anything.
    const first = ctx.tools.opened[0] as string;
    await api(ctx.daemon).post('/connectors/google_docs/connect', {});
    await signInAs(ctx, 'google_docs');
    expect(ctx.tools.opened).toHaveLength(2);
    expect(ctx.tools.opened[1]).not.toBe(first);
  });

  it('ends auth with the reason when the operator declines, and when 5 minutes pass', async () => {
    const ctx = await start({ google: 'shipped', signInMs: 400 });
    const google = ctx.google as FakeGoogle;
    google.deny = true;
    await api(ctx.daemon).post('/connectors/google_sheets/connect', {});
    const waiting = await until(
      () => one(ctx, 'google_sheets'),
      (row) => (row.sign_in as { url: string | null } | null)?.url != null,
      'the waiting sign-in',
    );
    await google.visit((waiting.sign_in as { url: string }).url);
    expect(await status(ctx, 'google_sheets', 'auth')).toMatchObject({
      status_detail: 'Google did not sign in: access_denied',
    });

    await api(ctx.daemon).post('/connectors/google_docs/connect', {});
    expect(await status(ctx, 'google_docs', 'auth')).toMatchObject({
      status_detail: 'Google Docs sign-in did not finish within 5 minutes',
    });
  });

  it('ends auth when the build ships no Google client', async () => {
    const ctx = await start({ google: 'none' });
    await api(ctx.daemon).post('/connectors/google_drive/connect', {});
    expect(await status(ctx, 'google_drive', 'auth')).toMatchObject({
      status_detail: 'Google sign-in is not set up in this build',
    });
    expect(ctx.tools.opened).toEqual([]);
  });

  it('checks by minting a token: connected, needing sign-in after Google refuses it, or failing when Google is silent', async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    await api(ctx.daemon).post('/connectors/google_docs/connect', {});
    await signInAs(ctx, 'google_docs');
    expect((await api(ctx.daemon).post('/connectors/google_docs/checks')).body.data).toMatchObject({
      status: 'ok',
      account_label: 'operator@example.com',
    });

    google.revoke(google.refreshToken as string);
    expect((await api(ctx.daemon).post('/connectors/google_docs/checks')).body.data).toMatchObject({
      status: 'auth',
      status_detail: 'Google Docs needs signing in again',
    });

    // A Google that does not answer is a failure, not a sign-in to redo.
    await api(ctx.daemon).post('/connectors/google_sheets/connect', {});
    await signInAs(ctx, 'google_sheets');
    await google.close();
    expect((await api(ctx.daemon).post('/connectors/google_sheets/checks')).body.data).toMatchObject({
      status: 'fail',
    });
  });

  it('disconnects one Connector: Google takes access back, every account drops the server, the others stay', async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    for (const id of ['google_docs', 'google_sheets']) {
      await api(ctx.daemon).post(`/connectors/${id}/connect`, {});
      await signInAs(ctx, id, `${id}@example.com`);
    }
    const token = JSON.parse((await ctx.keychain.get('mcp:google-docs')) as string).GOOGLE_REFRESH_TOKEN as string;

    const first = await api(ctx.daemon).delete('/connectors/google_docs/credentials');
    expect(first.body.data).toMatchObject({ status: 'off', status_detail: null, account_label: null, login: null });
    expect(google.revoked.has(token)).toBe(true);
    // The server leaves every account in the background.
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await ctx.keychain.get('mcp:google-docs')).toBeNull();
    expect(registered(ctx, 'google-docs').every((entry) => entry === undefined)).toBe(true);
    expect(await one(ctx, 'google_sheets')).toMatchObject({ status: 'ok' });
    expect(registered(ctx, 'google-sheets').every((entry) => entry !== undefined)).toBe(true);
  });

  it('Delete removes the refresh token and the server from every account, revokes nothing, and leaves the others', async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    for (const id of ['google_docs', 'google_sheets']) {
      await api(ctx.daemon).post(`/connectors/${id}/connect`, {});
      await signInAs(ctx, id, `${id}@example.com`);
    }
    const token = JSON.parse((await ctx.keychain.get('mcp:google-docs')) as string).GOOGLE_REFRESH_TOKEN as string;
    await deleted(ctx, ConnectorId.GoogleDocs, 'google-docs', [token]);
    expect(google.revoked.size).toBe(0);
    expect(await one(ctx, 'google_sheets')).toMatchObject({ status: 'ok' });
    expect(registered(ctx, 'google-sheets').every((entry) => entry !== undefined)).toBe(true);
  });

  it('checks a connected Google Connector again in the background when its last check is old', async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    await api(ctx.daemon).post('/connectors/google_docs/connect', {});
    await signInAs(ctx, 'google_docs');
    google.revoke(google.refreshToken as string);
    ctx.daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(connectors)
        .set({ lastCheckedAt: new Date(Date.now() - 11 * 60_000).toISOString() })
        .where(eq(connectors.id, ConnectorId.GoogleDocs))
        .run();
    });
    await list(ctx);
    await until(
      () => one(ctx, 'google_docs'),
      (row) => row.status === 'auth',
      'the background check',
    );
  });

  it('keeps Google from signing a second Connector out: no revoke while another uses the same account', async () => {
    const ctx = await start({ google: 'shipped' });
    const google = ctx.google as FakeGoogle;
    for (const id of ['google_docs', 'google_sheets']) {
      await api(ctx.daemon).post(`/connectors/${id}/connect`, {});
      await signInAs(ctx, id, 'same@example.com');
    }
    await api(ctx.daemon).delete('/connectors/google_docs/credentials');
    expect(google.revoked.size).toBe(0);
    // The last Connector on the account takes the access back.
    await api(ctx.daemon).delete('/connectors/google_sheets/credentials');
    expect(google.revoked.size).toBe(1);
  });

  it('disconnects even when Google does not answer', async () => {
    const ctx = await start({ google: 'shipped' });
    await api(ctx.daemon).post('/connectors/google_docs/connect', {});
    await signInAs(ctx, 'google_docs');
    await (ctx.google as FakeGoogle).close();
    expect((await api(ctx.daemon).delete('/connectors/google_docs/credentials')).body.data).toMatchObject({
      status: 'off',
    });
  });

  it("leaves Slack's sign-in as it was", async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/slack/connect', {});
    await until(
      () => one(ctx, 'slack'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    const servers = JSON.parse(await readFile(path.join(ctx.dirs[0] as string, '.claude.json'), 'utf8')).mcpServers;
    expect(servers.slack.oauth).toEqual({ clientId: '1601185624273.8899143856786', callbackPort: 3118 });
  });
});

describe('Slack app', () => {
  const CLAUDE_APP = { clientId: '1601185624273.8899143856786', callbackPort: 3118 };
  const OWN_ID = '1234567890.1234567890123';
  const slackIn = (dir: string) => JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers?.slack;
  const connected = (ctx: Ctx) =>
    until(
      () => one(ctx, 'slack'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );

  it("reads Claude's app for a Slack Connector that never chose", async () => {
    const ctx = await start();
    expect(await one(ctx, 'slack')).toMatchObject({
      via: 'Slack MCP',
      config: { slack_app: 'claude', client_id: '' },
    });
  });

  it("registers Slack with your own app's client ID in every account, and with Claude's again on a switch back", async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: OWN_ID });
    expect(await connected(ctx)).toMatchObject({
      via: 'Slack MCP · your own Slack app',
      config: { slack_app: 'own', client_id: OWN_ID },
    });
    for (const dir of ctx.dirs) {
      expect(slackIn(dir)).toMatchObject({
        type: 'http',
        url: 'https://mcp.slack.com/mcp',
        oauth: { clientId: OWN_ID, callbackPort: 3118 },
      });
    }

    await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'claude' });
    await until(
      async () => slackIn(ctx.dirs[0] as string),
      (server) => server?.oauth?.clientId === CLAUDE_APP.clientId,
      "Claude's app registered again",
    );
    // The typed client ID stays for the next switch to your own app.
    expect(await connected(ctx)).toMatchObject({
      via: 'Slack MCP',
      config: { slack_app: 'claude', client_id: OWN_ID },
    });
    for (const dir of ctx.dirs) expect(slackIn(dir).oauth).toEqual(CLAUDE_APP);
  });

  it('refuses your own app with no client ID, or one of another shape, and changes nothing', async () => {
    const ctx = await start();
    const none = await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own' });
    expect(none.status).toBe(400);
    expect(none.body.error).toMatchObject({ code: ErrorCode.ValidationFailed });
    expect(none.body.error.message).toContain('client_id');
    const bad = await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: 'xoxb-1' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: ErrorCode.ValidationFailed });
    // Saved config holds the same rule, so a later Connect never registers an app the config does not name.
    const patched = await api(ctx.daemon).patch('/connectors/slack', { config: { slack_app: 'own' } });
    expect(patched.status).toBe(400);

    expect(await one(ctx, 'slack')).toMatchObject({ status: 'off', config: { slack_app: 'claude', client_id: '' } });
    for (const dir of ctx.dirs)
      expect(existsSync(path.join(dir, '.claude.json')) ? slackIn(dir) : undefined).toBe(undefined);
  });

  it('registers nothing again when Reconnect keeps the same Slack app', async () => {
    const ctx = await start();
    const record = path.join(ctx.daemon.dataDir, 'claude-calls.jsonl');
    process.env.FAKE_CLAUDE_RECORD = record;
    try {
      await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: OWN_ID });
      await connected(ctx);
      const calls = () => readFile(record, 'utf8').catch(() => '');
      const before = await calls();
      expect(before).toContain('"add"');

      await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: OWN_ID });
      await connected(ctx);
      expect(await calls()).toBe(before);
    } finally {
      delete process.env.FAKE_CLAUDE_RECORD;
    }
  });

  it("keeps your own app when Slack refuses its sign-in, with Claude Code's reason", async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'fail';
    try {
      for (const dir of ctx.dirs) ctx.probe.set(dir, 'slack', { status: 'needs-auth' });
      await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: OWN_ID });
      const failed = await until(
        () => one(ctx, 'slack'),
        (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
        'the failure',
      );
      expect(failed).toMatchObject({
        via: 'Slack MCP · your own Slack app',
        config: { slack_app: 'own', client_id: OWN_ID },
      });
      expect(failed.status_detail).toContain('Incompatible auth server');
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
  });

  it('keeps the Slack app and client ID across a Disconnect, and Connect with no body uses them', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: OWN_ID });
    await connected(ctx);
    expect((await api(ctx.daemon).delete('/connectors/slack/credentials')).body.data).toMatchObject({
      status: 'off',
      config: { slack_app: 'own', client_id: OWN_ID },
    });

    await api(ctx.daemon).post('/connectors/slack/connect', {});
    await connected(ctx);
    for (const dir of ctx.dirs) expect(slackIn(dir).oauth).toEqual({ clientId: OWN_ID, callbackPort: 3118 });
  });

  it("Delete signs Claude Code out of Slack in every account, removes the server and goes back to Claude's app", async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/slack/connect', { slack_app: 'own', client_id: OWN_ID });
    await connected(ctx);
    // Each account signed in to Slack on its own.
    for (const dir of ctx.dirs) writeFileSync(path.join(dir, 'fake-mcp-auth.json'), JSON.stringify(['slack']));
    const gone = await deleted(ctx, ConnectorId.Slack, 'slack');
    expect(gone).toMatchObject({ via: 'Slack MCP', config: { slack_app: 'claude', client_id: '' } });
  });
});

describe('Figma Connector', () => {
  const serverIn = (dir: string) => JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers?.figma;

  it('lists Figma after the log sources, off, with an empty config that takes no field', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-14)).toMatchObject({
      id: 'figma',
      name: 'Figma',
      via: 'Figma MCP',
      status: 'off',
      config: {},
    });
    const bad = await api(ctx.daemon).patch('/connectors/figma', { config: { file: 'abc' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
  });

  it("registers Figma's hosted server in every account with no body, signs in once, and follows the server", async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'figma', { status: 'needs-auth' });
    expect((await api(ctx.daemon).post('/connectors/figma/connect', {})).status).toBe(202);
    await until(
      () => one(ctx, 'figma'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({ type: 'http', url: 'https://mcp.figma.com/mcp' });
      // Figma's client is not on the console's side: nothing is pinned for the sign-in.
      expect(serverIn(dir).oauth).toBeUndefined();
    }
    expect(await mcpServer(ctx, 'figma')).toMatchObject({ transport: 'http', used_by: 'figma' });
    const [active, other] = ctx.dirs as [string, string];
    expect(existsSync(path.join(active, 'fake-mcp-auth.json'))).toBe(true);
    expect(existsSync(path.join(other, 'fake-mcp-auth.json'))).toBe(false);

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'figma', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/figma/checks', {});
    await until(
      () => one(ctx, 'figma'),
      (row) => row.status === 'fail',
      'the failed check',
    );
  });

  it("leaves auth with Figma's reason when it refuses the sign-in, and Connect tries again", async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'fail';
    try {
      for (const dir of ctx.dirs) ctx.probe.set(dir, 'figma', { status: 'needs-auth' });
      await api(ctx.daemon).post('/connectors/figma/connect', {});
      const failed = await until(
        () => one(ctx, 'figma'),
        (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
        'the refusal',
      );
      expect(failed.status_detail).toContain('Incompatible auth server');
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
    await api(ctx.daemon).post('/connectors/figma/connect', {});
    await until(
      () => one(ctx, 'figma'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the second sign-in',
    );
  });

  it('reads fail when the server is turned off, and Connect turns it back on', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/figma/connect', {});
    await until(
      () => one(ctx, 'figma'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    await api(ctx.daemon).patch('/mcp-servers/figma', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/figma/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'figma is turned off in MCP servers',
    });
    await api(ctx.daemon).post('/connectors/figma/connect', {});
    await until(
      () => one(ctx, 'figma'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in again',
    );
    expect(await mcpServer(ctx, 'figma')).toMatchObject({ enabled: true });
  });

  it('removes the server on Disconnect and leaves the other Connectors as they were', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await api(ctx.daemon).post('/connectors/figma/connect', {});
    for (const id of ['jira', 'figma']) {
      await until(
        () => one(ctx, id),
        (row) => row.status === 'ok' && row.sign_in === null,
        `the ${id} sign-in`,
      );
    }
    const off = await api(ctx.daemon).delete('/connectors/figma/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', login: null, account_label: null });
    expect(await mcpServer(ctx, 'figma')).toMatchObject({ registered: false });
    expect(await mcpServer(ctx, 'atlassian')).toMatchObject({ registered: true });
    expect((await one(ctx, 'jira')).status).toBe('ok');
  });
});

describe('Notion Connector', () => {
  const serverIn = (dir: string) => JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers?.notion;

  it('lists Notion before Shortcut, off, with an empty config that takes no field', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-13)).toMatchObject({
      id: 'notion',
      name: 'Notion',
      via: 'Notion MCP',
      status: 'off',
      config: {},
    });
    const bad = await api(ctx.daemon).patch('/connectors/notion', { config: { file: 'abc' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
  });

  it("registers Notion's hosted server in every account with no body, signs in once, and follows the server", async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'notion', { status: 'needs-auth' });
    expect((await api(ctx.daemon).post('/connectors/notion/connect', {})).status).toBe(202);
    await until(
      () => one(ctx, 'notion'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({ type: 'http', url: 'https://mcp.notion.com/mcp' });
      // Notion registers its own OAuth client: nothing is pinned for the sign-in.
      expect(serverIn(dir).oauth).toBeUndefined();
    }
    expect(await mcpServer(ctx, 'notion')).toMatchObject({ transport: 'http', used_by: 'notion' });
    const [active, other] = ctx.dirs as [string, string];
    expect(existsSync(path.join(active, 'fake-mcp-auth.json'))).toBe(true);
    expect(existsSync(path.join(other, 'fake-mcp-auth.json'))).toBe(false);

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'notion', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/notion/checks', {});
    await until(
      () => one(ctx, 'notion'),
      (row) => row.status === 'fail',
      'the failed check',
    );
  });

  it("leaves auth with Notion's reason when it refuses the sign-in, and Connect tries again", async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'fail';
    try {
      for (const dir of ctx.dirs) ctx.probe.set(dir, 'notion', { status: 'needs-auth' });
      await api(ctx.daemon).post('/connectors/notion/connect', {});
      const failed = await until(
        () => one(ctx, 'notion'),
        (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
        'the refusal',
      );
      expect(failed.status_detail).toContain('Incompatible auth server');
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
    await api(ctx.daemon).post('/connectors/notion/connect', {});
    await until(
      () => one(ctx, 'notion'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the second sign-in',
    );
  });

  it('reads fail when the server is turned off, and Connect turns it back on', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/notion/connect', {});
    await until(
      () => one(ctx, 'notion'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    await api(ctx.daemon).patch('/mcp-servers/notion', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/notion/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'notion is turned off in MCP servers',
    });
    await api(ctx.daemon).post('/connectors/notion/connect', {});
    await until(
      () => one(ctx, 'notion'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in again',
    );
    expect(await mcpServer(ctx, 'notion')).toMatchObject({ enabled: true });
  });

  it('removes the server on Disconnect and leaves the other Connectors as they were', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await api(ctx.daemon).post('/connectors/notion/connect', {});
    for (const id of ['jira', 'notion']) {
      await until(
        () => one(ctx, id),
        (row) => row.status === 'ok' && row.sign_in === null,
        `the ${id} sign-in`,
      );
    }
    const off = await api(ctx.daemon).delete('/connectors/notion/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', login: null, account_label: null });
    expect(await mcpServer(ctx, 'notion')).toMatchObject({ registered: false });
    expect(await mcpServer(ctx, 'atlassian')).toMatchObject({ registered: true });
    expect((await one(ctx, 'jira')).status).toBe('ok');
  });
});

describe('Shortcut Connector', () => {
  const serverIn = (dir: string) =>
    JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers?.shortcut;

  it('lists Shortcut before Render, off, with an empty config that takes no field', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-12)).toMatchObject({
      id: 'shortcut',
      name: 'Shortcut',
      via: 'Shortcut MCP',
      status: 'off',
      config: {},
    });
    const bad = await api(ctx.daemon).patch('/connectors/shortcut', { config: { file: 'abc' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
  });

  it("registers Shortcut's hosted server in every account with no body, signs in once, and follows the server", async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'shortcut', { status: 'needs-auth' });
    expect((await api(ctx.daemon).post('/connectors/shortcut/connect', {})).status).toBe(202);
    await until(
      () => one(ctx, 'shortcut'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({ type: 'http', url: 'https://mcp.shortcut.com/mcp' });
      // Shortcut registers its own OAuth client: nothing is pinned for the sign-in.
      expect(serverIn(dir).oauth).toBeUndefined();
    }
    expect(await mcpServer(ctx, 'shortcut')).toMatchObject({ transport: 'http', used_by: 'shortcut' });
    const [active, other] = ctx.dirs as [string, string];
    expect(existsSync(path.join(active, 'fake-mcp-auth.json'))).toBe(true);
    expect(existsSync(path.join(other, 'fake-mcp-auth.json'))).toBe(false);

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'shortcut', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/shortcut/checks', {});
    await until(
      () => one(ctx, 'shortcut'),
      (row) => row.status === 'fail',
      'the failed check',
    );
  });

  it("leaves auth with Shortcut's reason when it refuses the sign-in, and Connect tries again", async () => {
    const ctx = await start();
    process.env.FAKE_MCP_LOGIN = 'fail';
    try {
      for (const dir of ctx.dirs) ctx.probe.set(dir, 'shortcut', { status: 'needs-auth' });
      await api(ctx.daemon).post('/connectors/shortcut/connect', {});
      const failed = await until(
        () => one(ctx, 'shortcut'),
        (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
        'the refusal',
      );
      expect(failed.status_detail).toContain('Incompatible auth server');
    } finally {
      delete process.env.FAKE_MCP_LOGIN;
    }
    await api(ctx.daemon).post('/connectors/shortcut/connect', {});
    await until(
      () => one(ctx, 'shortcut'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the second sign-in',
    );
  });

  it('reads fail when the server is turned off, and Connect turns it back on', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/shortcut/connect', {});
    await until(
      () => one(ctx, 'shortcut'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    await api(ctx.daemon).patch('/mcp-servers/shortcut', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/shortcut/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'shortcut is turned off in MCP servers',
    });
    await api(ctx.daemon).post('/connectors/shortcut/connect', {});
    await until(
      () => one(ctx, 'shortcut'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in again',
    );
    expect(await mcpServer(ctx, 'shortcut')).toMatchObject({ enabled: true });
  });

  it('removes the server on Disconnect and leaves the other Connectors as they were', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/jira/connect', {});
    await api(ctx.daemon).post('/connectors/shortcut/connect', {});
    for (const id of ['jira', 'shortcut']) {
      await until(
        () => one(ctx, id),
        (row) => row.status === 'ok' && row.sign_in === null,
        `the ${id} sign-in`,
      );
    }
    const off = await api(ctx.daemon).delete('/connectors/shortcut/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', login: null, account_label: null });
    expect(await mcpServer(ctx, 'shortcut')).toMatchObject({ registered: false });
    expect(await mcpServer(ctx, 'atlassian')).toMatchObject({ registered: true });
    expect((await one(ctx, 'jira')).status).toBe('ok');
  });
});

describe('Render Connector', () => {
  const KEY = 'rnd_marker7Qz93kLmWp2xVbN8';
  const NEW_KEY = 'rnd_marker4Tj61sDfHq0yCaE5';
  const ENV_KEY = 'mcp:render';
  const serverIn = (dir: string) => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.render : undefined;
  };
  const connectWith = (ctx: Ctx, key: string) => api(ctx.daemon).post('/connectors/render/connect', { api_key: key });
  const ready = (ctx: Ctx, why: string) =>
    until(
      () => one(ctx, 'render'),
      (row) => row.status === 'ok' && row.sign_in === null,
      why,
    );
  /** Every file under the data folder, the database and its journal included, that holds `text`. */
  const filesHolding = async (root: string, text: string): Promise<string[]> => {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.isFile() && (await readFile(file)).includes(text)) found.push(file);
      }
    };
    await walk(root);
    return found;
  };

  it('lists Render before Terraform, off, with an empty config that takes no field', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-11)).toMatchObject({
      id: 'render',
      name: 'Render',
      via: 'Render MCP',
      status: 'off',
      config: {},
    });
    const bad = await api(ctx.daemon).patch('/connectors/render', { config: { api_key: KEY } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
    expect(JSON.stringify(bad.body)).not.toContain(KEY);
  });

  it('refuses a missing, blank or oversized key before anything starts', async () => {
    const ctx = await start();
    // A key of under 8 characters is no Render key, and scrubbing it would hide every letter it holds in an error.
    for (const body of [
      {},
      { api_key: '' },
      { api_key: '   ' },
      { api_key: 'k'.repeat(7) },
      { api_key: 'k'.repeat(201) },
    ]) {
      const refused = await api(ctx.daemon).post('/connectors/render/connect', body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(refused.body.error.code).toBe('validation_failed');
    }
    expect((await one(ctx, 'render')).status).toBe('off');
    expect((await one(ctx, 'render')).sign_in).toBeNull();
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    expect(await mcpServer(ctx, 'render')).toBeUndefined();
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
  });

  it('registers the server through the launcher in every account with the key only in the Keychain, and follows the server', async () => {
    const ctx = await start();
    expect((await connectWith(ctx, `  ${KEY}  `)).status).toBe(202);
    await ready(ctx, 'the connect');
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({
        command: '/opt/ops-console',
        args: [
          'mcp-exec',
          'render',
          '--',
          'npx',
          '-y',
          'mcp-remote',
          'https://mcp.render.com/mcp',
          '--header',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
          'Authorization:${RENDER_AUTH}',
        ],
      });
    }
    // Trimmed, and the whole header value held, so a space is never in an argument.
    expect(JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}')).toEqual({ RENDER_AUTH: `Bearer ${KEY}` });
    expect(await mcpServer(ctx, 'render')).toMatchObject({
      transport: 'stdio',
      used_by: 'render',
      env_keys: ['RENDER_AUTH'],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
      target: 'npx -y mcp-remote https://mcp.render.com/mcp --header Authorization:${RENDER_AUTH}',
    });

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'render', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/render/checks', {});
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'fail',
      'the failed check',
    );
  });

  it('reconnects with the key the Keychain holds when none is pasted, and registers the server where it went missing', async () => {
    const ctx = await start();
    await connectWith(ctx, KEY);
    await ready(ctx, 'the connect');
    // Claude Code wrote the second account's file without the server.
    const file = path.join(ctx.dirs[1] as string, '.claude.json');
    const config = JSON.parse(await readFile(file, 'utf8'));
    delete config.mcpServers.render;
    await writeFile(file, JSON.stringify(config));

    expect((await api(ctx.daemon).post('/connectors/render/connect', {})).status).toBe(202);
    await until(
      () => serverIn(ctx.dirs[1] as string) ?? null,
      (entry) => entry !== null,
      'the server registered again',
    );
    await ready(ctx, 'the reconnect');
    expect(JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}')).toEqual({ RENDER_AUTH: `Bearer ${KEY}` });

    // Once disconnected, the key held goes with the server and a Connect needs one again.
    await api(ctx.daemon).delete('/connectors/render/credentials');
    const refused = await api(ctx.daemon).post('/connectors/render/connect', {});
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('validation_failed');
  });

  it('reads a number that only looks like a refusal as a failure, and a refusal as a refused key', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'render', { status: 'failed', error: 'did not start, retry in 401ms' });
    await connectWith(ctx, KEY);
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'fail' && row.sign_in === null,
      'the failed start',
    );
    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'render', { status: 'failed', error: 'Render answered 401 Unauthorized' });
    await api(ctx.daemon).post('/mcp-servers/render/checks', {});
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'auth',
      'the refused key',
    );
  });

  it('never lets the key out: not in a response, an event, the log, a row, a config file or an error', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const bodies: unknown[] = [];
    // A server that echoes the whole header, or the key alone, in its failure reads without either.
    for (const dir of ctx.dirs) {
      ctx.probe.set(dir, 'render', { status: 'failed', error: `401 for Authorization: Bearer ${KEY} (key ${KEY})` });
    }
    bodies.push((await connectWith(ctx, KEY)).body);
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'auth' && row.sign_in === null,
      'the refused key',
    );
    bodies.push((await api(ctx.daemon).post('/connectors/render/checks', {})).body);
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).get('/mcp-servers/render')).body);
    bodies.push((await api(ctx.daemon).post('/connectors/render/connect', { api_key: 'k'.repeat(201) + KEY })).body);
    bodies.push((await api(ctx.daemon).patch('/connectors/render', { config: { api_key: KEY } })).body);
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'render', {});
    await connectWith(ctx, KEY);
    await ready(ctx, 'the second connect');
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).delete('/connectors/render/credentials')).body);
    await ctx.daemon.app.get(McpServersService).settled();
    close();

    expect(JSON.stringify(bodies)).not.toContain(KEY);
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(ctx.daemon.log.join('\n')).not.toContain(KEY);
    // The Connector row, the config files of every account and everything else under the data folder.
    expect(await filesHolding(ctx.daemon.dataDir, KEY)).toEqual([]);
  });

  it('replaces the stored key when Connect is pressed again with a new one, in every account', async () => {
    const ctx = await start();
    await connectWith(ctx, KEY);
    await ready(ctx, 'the first connect');
    await connectWith(ctx, NEW_KEY);
    await until(
      async () => ctx.keychain.values.get(ENV_KEY),
      (stored) => stored?.includes(NEW_KEY) === true,
      'the new key',
    );
    await ready(ctx, 'the second connect');
    expect(JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}')).toEqual({ RENDER_AUTH: `Bearer ${NEW_KEY}` });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toMatchObject({ command: '/opt/ops-console' });
    expect(await mcpServer(ctx, 'render')).toMatchObject({ registered: true, env_keys: ['RENDER_AUTH'] });
    expect(await filesHolding(ctx.daemon.dataDir, KEY)).toEqual([]);
    expect(await filesHolding(ctx.daemon.dataDir, NEW_KEY)).toEqual([]);
  });

  it("leaves auth with Render's reason when it refuses the key, and Reconnect with a new key recovers", async () => {
    const ctx = await start();
    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'render', { status: 'failed', error: 'Unauthorized: invalid API key' });
    await connectWith(ctx, KEY);
    const refused = await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
      'the refusal',
    );
    expect(refused.status_detail).toContain('Unauthorized: invalid API key');

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'render', {});
    await connectWith(ctx, NEW_KEY);
    await ready(ctx, 'the second key');
    expect(JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}')).toEqual({ RENDER_AUTH: `Bearer ${NEW_KEY}` });
  });

  it('keeps a server that fails for another reason as fail, not auth', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'render', { status: 'failed', error: 'connection refused' });
    await connectWith(ctx, KEY);
    const down = await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'fail' && row.sign_in === null,
      'the failure',
    );
    expect(down.status_detail).toContain('connection refused');
  });

  it('reads fail when the server is turned off, and Connect turns it back on', async () => {
    const ctx = await start();
    await connectWith(ctx, KEY);
    await ready(ctx, 'the connect');
    await api(ctx.daemon).patch('/mcp-servers/render', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/render/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'render is turned off in MCP servers',
    });
    await connectWith(ctx, KEY);
    await ready(ctx, 'the connect again');
    expect(await mcpServer(ctx, 'render')).toMatchObject({ enabled: true });
  });

  it('removes the server and the stored key on Disconnect and leaves the other Connectors as they were', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/github/connect', {});
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok',
      'the github sign-in',
    );
    await until(
      () => mcpServer(ctx, 'github'),
      (found) => found !== undefined,
      'the github registration',
    );
    await connectWith(ctx, KEY);
    await ready(ctx, 'the connect');
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(true);

    const off = await api(ctx.daemon).delete('/connectors/render/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', status_detail: null, login: null, account_label: null });
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await mcpServer(ctx, 'render')).toMatchObject({ registered: false });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    // GitHub's own token and server stay.
    expect(ctx.keychain.values.has('mcp:github')).toBe(true);
    expect((await one(ctx, 'github')).status).toBe('ok');
  });

  it('Delete removes the server everywhere, the key and the check history, connected or after a Disconnect', async () => {
    const ctx = await start();
    await connectWith(ctx, KEY);
    await ready(ctx, 'the connect');
    // The automatic checks kept a reading of the Connector and of its server.
    ctx.daemon.app.get<Store>(STORE).write((tx) => {
      for (const [target, id] of [
        ['connector', 'render'],
        ['mcp_server', 'render'],
        ['connector', 'terraform'],
      ] as const) {
        tx.insert(healthChecks)
          .values({ id: `${target}-${id}`, target, targetId: id, status: 'ok', checkedAt: new Date().toISOString() })
          .run();
      }
    });
    await deleted(ctx, ConnectorId.Render, 'render', [KEY]);
    // Another Connector's history stays.
    expect(
      ctx.daemon.app
        .get<Store>(STORE)
        .db.select()
        .from(healthChecks)
        .all()
        .map((row) => row.targetId),
    ).toEqual(['terraform']);
    expect(await filesHolding(ctx.daemon.dataDir, KEY)).toEqual([]);
    const refused = await api(ctx.daemon).post('/connectors/render/connect', {});
    expect([refused.status, refused.body.error.code]).toEqual([400, 'validation_failed']);

    // Disconnect leaves the server listed as removed, its removal still running; Delete waits for it and takes the row.
    await connectWith(ctx, NEW_KEY);
    await ready(ctx, 'the second connect');
    await api(ctx.daemon).delete('/connectors/render/credentials');
    expect(await mcpServer(ctx, 'render')).toMatchObject({ registered: false });
    await deleted(ctx, ConnectorId.Render, 'render', [NEW_KEY]);
  });
});

describe('Terraform Connector', () => {
  const KEY = 'tfm_marker7Qz93kLmWp2xVbN8';
  const NEW_KEY = 'tfm_marker4Tj61sDfHq0yCaE5';
  const ENV_KEY = 'mcp:terraform';
  const serverIn = (dir: string) => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.terraform : undefined;
  };
  const connectWith = (ctx: Ctx, key: string) =>
    api(ctx.daemon).post('/connectors/terraform/connect', { api_key: key });
  const ready = (ctx: Ctx, why: string) =>
    until(
      () => one(ctx, 'terraform'),
      (row) => row.status === 'ok' && row.sign_in === null,
      why,
    );
  /** Every file under the data folder, the database and its journal included, that holds `text`. */
  const filesHolding = async (root: string, text: string): Promise<string[]> => {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.isFile() && (await readFile(file)).includes(text)) found.push(file);
      }
    };
    await walk(root);
    return found;
  };

  it('lists Terraform before Vercel, off, with an empty config that takes no field', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-10)).toMatchObject({
      id: 'terraform',
      name: 'Terraform',
      via: 'Terraform MCP',
      status: 'off',
      config: {},
    });
    const bad = await api(ctx.daemon).patch('/connectors/terraform', { config: { api_key: KEY } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
    expect(JSON.stringify(bad.body)).not.toContain(KEY);
  });

  it('refuses a missing, blank or oversized key before anything starts', async () => {
    const ctx = await start();
    // A key of under 8 characters is no Terraform token, and scrubbing it would hide every letter it holds in an error.
    for (const body of [
      {},
      { api_key: '' },
      { api_key: '   ' },
      { api_key: 'k'.repeat(7) },
      { api_key: 'k'.repeat(201) },
    ]) {
      const refused = await api(ctx.daemon).post('/connectors/terraform/connect', body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(refused.body.error.code).toBe('validation_failed');
    }
    expect((await one(ctx, 'terraform')).status).toBe('off');
    expect((await one(ctx, 'terraform')).sign_in).toBeNull();
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    expect(await mcpServer(ctx, 'terraform')).toBeUndefined();
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
  });

  it('registers the server through the launcher in every account with the key only in the Keychain, and follows the server', async () => {
    const ctx = await start();
    expect((await connectWith(ctx, `  ${KEY}  `)).status).toBe(202);
    await ready(ctx, 'the connect');
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({
        command: '/opt/ops-console',
        args: [
          'mcp-exec',
          'terraform',
          '--',
          'npx',
          '-y',
          'mcp-remote',
          'https://mcp.terraform.io/mcp',
          '--header',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
          'Authorization:${TERRAFORM_AUTH}',
        ],
      });
    }
    // Trimmed, and the whole header value held, so a space is never in an argument.
    expect(JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}')).toEqual({ TERRAFORM_AUTH: `Bearer ${KEY}` });
    expect(await mcpServer(ctx, 'terraform')).toMatchObject({
      transport: 'stdio',
      used_by: 'terraform',
      env_keys: ['TERRAFORM_AUTH'],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
      target: 'npx -y mcp-remote https://mcp.terraform.io/mcp --header Authorization:${TERRAFORM_AUTH}',
    });

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'terraform', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/terraform/checks', {});
    await until(
      () => one(ctx, 'terraform'),
      (row) => row.status === 'fail',
      'the failed check',
    );
  });

  it('never lets the key out: not in a response, an event, the log, a row, a config file or an error', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const bodies: unknown[] = [];
    // A server that echoes the whole header, or the key alone, in its failure reads without either.
    for (const dir of ctx.dirs) {
      ctx.probe.set(dir, 'terraform', { status: 'failed', error: `401 for Authorization: Bearer ${KEY} (key ${KEY})` });
    }
    bodies.push((await connectWith(ctx, KEY)).body);
    await until(
      () => one(ctx, 'terraform'),
      (row) => row.status === 'auth' && row.sign_in === null,
      'the refused key',
    );
    bodies.push((await api(ctx.daemon).post('/connectors/terraform/checks', {})).body);
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).get('/mcp-servers/terraform')).body);
    bodies.push((await api(ctx.daemon).post('/connectors/terraform/connect', { api_key: 'k'.repeat(201) + KEY })).body);
    bodies.push((await api(ctx.daemon).patch('/connectors/terraform', { config: { api_key: KEY } })).body);
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'terraform', {});
    await connectWith(ctx, KEY);
    await ready(ctx, 'the second connect');
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).delete('/connectors/terraform/credentials')).body);
    await ctx.daemon.app.get(McpServersService).settled();
    close();

    expect(JSON.stringify(bodies)).not.toContain(KEY);
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(ctx.daemon.log.join('\n')).not.toContain(KEY);
    // The Connector row, the config files of every account and everything else under the data folder.
    expect(await filesHolding(ctx.daemon.dataDir, KEY)).toEqual([]);
  });

  it("leaves auth with Terraform's reason when it refuses the key, and Reconnect with a new key recovers", async () => {
    const ctx = await start();
    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'terraform', { status: 'failed', error: 'Unauthorized: invalid API key' });
    await connectWith(ctx, KEY);
    const refused = await until(
      () => one(ctx, 'terraform'),
      (row) => row.status === 'auth' && row.sign_in === null && row.status_detail !== null,
      'the refusal',
    );
    expect(refused.status_detail).toContain('Unauthorized: invalid API key');

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'terraform', {});
    await connectWith(ctx, NEW_KEY);
    await ready(ctx, 'the second key');
    expect(JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}')).toEqual({ TERRAFORM_AUTH: `Bearer ${NEW_KEY}` });
  });

  it('removes the server and the stored key on Disconnect and leaves the other Connectors as they were', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/github/connect', {});
    await until(
      () => one(ctx, 'github'),
      (row) => row.status === 'ok',
      'the github sign-in',
    );
    await until(
      () => mcpServer(ctx, 'github'),
      (found) => found !== undefined,
      'the github registration',
    );
    await connectWith(ctx, KEY);
    await ready(ctx, 'the connect');
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(true);

    const off = await api(ctx.daemon).delete('/connectors/terraform/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', status_detail: null, login: null, account_label: null });
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await mcpServer(ctx, 'terraform')).toMatchObject({ registered: false });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    // GitHub's own token and server stay.
    expect(ctx.keychain.values.has('mcp:github')).toBe(true);
    expect((await one(ctx, 'github')).status).toBe('ok');
  });
});

describe('Vercel, Cloudflare and Stripe Connectors', () => {
  const HOSTED = [
    { id: 'vercel', name: 'Vercel', url: 'https://mcp.vercel.com' },
    { id: 'cloudflare', name: 'Cloudflare', url: 'https://mcp.cloudflare.com/mcp' },
    { id: 'stripe', name: 'Stripe', url: 'https://mcp.stripe.com' },
  ];
  const serverIn = (dir: string, name: string) =>
    JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers?.[name];

  it('lists Vercel, Cloudflare and Stripe before Jenkins, off, each with an empty config that takes no field', async () => {
    const ctx = await start();
    expect((await list(ctx)).slice(-9, -6)).toMatchObject(
      HOSTED.map(({ id, name }) => ({ id, name, via: `${name} MCP`, status: 'off', config: {} })),
    );
    for (const { id } of HOSTED) {
      const bad = await api(ctx.daemon).patch(`/connectors/${id}`, { config: { api_key: 'abc' } });
      expect(bad.status, id).toBe(400);
      expect(bad.body.error.code, id).toBe('validation_failed');
    }
  });

  it("registers each vendor's hosted server in every account with no body, signs in, and follows the server", async () => {
    const ctx = await start();
    for (const { id, url } of HOSTED) {
      for (const dir of ctx.dirs) ctx.probe.set(dir, id, { status: 'needs-auth' });
      expect((await api(ctx.daemon).post(`/connectors/${id}/connect`, {})).status, id).toBe(202);
      await until(
        () => one(ctx, id),
        (row) => row.status === 'ok' && row.sign_in === null,
        `the ${id} sign-in`,
      );
      for (const dir of ctx.dirs) {
        expect(serverIn(dir, id), id).toMatchObject({ type: 'http', url });
        // Each vendor's server signs in with OAuth on its own terms: nothing is pinned for the sign-in.
        expect(serverIn(dir, id).oauth, id).toBeUndefined();
      }
      expect(await mcpServer(ctx, id), id).toMatchObject({ transport: 'http', used_by: id });
    }
    // Vercel takes only clients it has reviewed, so its sign-in stays Claude Code's in each account.
    expect(await mcpServer(ctx, 'vercel')).toMatchObject({
      sign_in: {
        holder: 'per_account',
        can_share: false,
        refused: "Vercel's server takes only clients it has reviewed",
      },
    });

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'cloudflare', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/cloudflare/checks', {});
    await until(
      () => one(ctx, 'cloudflare'),
      (row) => row.status === 'fail',
      'the failed check',
    );
  });

  it('reads auth when the sign-in ends, as Stripe ends it after 14 days, and Reconnect signs in again', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/stripe/connect', {});
    await until(
      () => one(ctx, 'stripe'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    // Stripe ends the sign-in: the server asks for one again and no account holds it any longer.
    for (const dir of ctx.dirs) {
      ctx.probe.set(dir, 'stripe', { status: 'needs-auth' });
      const authFile = path.join(dir, 'fake-mcp-auth.json');
      if (existsSync(authFile)) {
        const held: string[] = JSON.parse(readFileSync(authFile, 'utf8'));
        writeFileSync(authFile, JSON.stringify(held.filter((name) => name !== 'stripe')));
      }
    }
    await api(ctx.daemon).post('/mcp-servers/stripe/checks', {});
    await until(
      () => one(ctx, 'stripe'),
      (row) => row.status === 'auth',
      'the ended sign-in',
    );
    await api(ctx.daemon).post('/connectors/stripe/connect', {});
    await until(
      () => one(ctx, 'stripe'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in again',
    );
  });

  it('reads fail when the server is turned off, Connect turns it back on, and Disconnect leaves the others', async () => {
    const ctx = await start();
    for (const { id } of HOSTED) await api(ctx.daemon).post(`/connectors/${id}/connect`, {});
    for (const { id } of HOSTED) {
      await until(
        () => one(ctx, id),
        (row) => row.status === 'ok' && row.sign_in === null,
        `the ${id} sign-in`,
      );
    }
    await api(ctx.daemon).patch('/mcp-servers/stripe', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/stripe/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'stripe is turned off in MCP servers',
    });
    await api(ctx.daemon).post('/connectors/stripe/connect', {});
    await until(
      () => one(ctx, 'stripe'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in again',
    );
    expect(await mcpServer(ctx, 'stripe')).toMatchObject({ enabled: true });

    const off = await api(ctx.daemon).delete('/connectors/cloudflare/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', login: null, account_label: null });
    expect(await mcpServer(ctx, 'cloudflare')).toMatchObject({ registered: false });
    for (const id of ['vercel', 'stripe']) {
      expect(await mcpServer(ctx, id), id).toMatchObject({ registered: true });
      expect((await one(ctx, id)).status, id).toBe('ok');
    }
  });
});

describe('a Secret reference as the key of a Connector', () => {
  const OP = fakeProgram(path.resolve(import.meta.dirname, 'fakes/op.mjs'));
  const REFERENCE = 'op://Dev/db/password';
  const SECRET = 's3cr3t-pass-1';
  const basic = (user: string) => Buffer.from(`${user}:${SECRET}`).toString('base64');
  type Case = { id: string; server: string; body: Record<string, string>; name: string; value: string };
  const cases: Case[] = [
    {
      id: 'render',
      server: 'render',
      body: { api_key: REFERENCE },
      name: 'RENDER_AUTH',
      value: `Bearer ${SECRET}`,
    },
    {
      id: 'terraform',
      server: 'terraform',
      body: { api_key: REFERENCE },
      name: 'TERRAFORM_AUTH',
      value: `Bearer ${SECRET}`,
    },
    {
      id: 'jenkins',
      server: 'jenkins',
      body: { username: 'ada}{x', api_key: REFERENCE },
      name: 'JENKINS_AUTH',
      value: `Basic ${basic('ada}{x')}`,
    },
    {
      id: 'azure_devops',
      server: 'azure-devops',
      body: { organization: 'example-org', auth: 'pat', pat: REFERENCE },
      name: 'PERSONAL_ACCESS_TOKEN',
      value: basic('ops-console'),
    },
  ];

  it.each(cases)('is stored for $id, kept by a Reconnect, and read when the server starts', async (one_) => {
    const { id, server, body, name, value } = one_;
    const health = http.createServer((_req, res) => res.end('{}'));
    await new Promise<void>((resolve) => health.listen(0, '127.0.0.1', resolve));
    hostedServers.push({ close: () => new Promise((resolve) => health.close(() => resolve())) });
    const url = `http://127.0.0.1:${(health.address() as AddressInfo).port}`;
    const ctx = await start({ op: OP });
    const connect = async (sent: Record<string, string>) => {
      expect((await api(ctx.daemon).post(`/connectors/${id}/connect`, sent)).status).toBe(202);
      await until(
        () => one(ctx, id),
        (row) => row.status === 'ok' && row.sign_in === null,
        'the connect',
      );
    };
    /** What the launcher starts the server with. */
    const startedWith = async () => {
      const stored = await resolvingKeychain(ctx.keychain, async () => OP).get(`mcp:${server}`);
      return (await materialize(parseEnv(stored ?? ''), [])).env;
    };
    await connect(id === 'jenkins' ? { ...body, url } : body);

    // What the server was sent, printed in its own error.
    for (const dir of ctx.dirs) ctx.probe.set(dir, server, { status: 'failed', error: `refused <${value}>` });
    await api(ctx.daemon).post(`/mcp-servers/${server}/checks`);
    const refused = await until(
      () => mcpServer(ctx, server),
      (row) => row?.status === 'fail',
      'the failed check',
    );
    expect(refused?.status_detail).toContain('refused <');
    expect(JSON.stringify(refused)).not.toContain(value.replace(/^\w+ /, ''));
    for (const dir of ctx.dirs) ctx.probe.set(dir, server, {});

    expect(await startedWith()).toEqual({ [name]: value });
    expect((await mcpServer(ctx, server))?.env_keys).toEqual([name]);
    const kept = ctx.keychain.values.get(`mcp:${server}`);
    await connect({});
    expect(ctx.keychain.values.get(`mcp:${server}`)).toBe(kept);

    // The whole header in 1Password, set on the MCP Servers page.
    await api(ctx.daemon).patch(`/mcp-servers/${server}`, { env: { [name]: REFERENCE } });
    await connect({});
    expect(parseEnv(ctx.keychain.values.get(`mcp:${server}`) ?? '')[name]).toBe(REFERENCE);
    expect(JSON.stringify([...ctx.keychain.values])).not.toContain(SECRET);
  });
});

describe('Jenkins Connector', () => {
  const TOKEN = 'jnk_marker7Qz93kLmWp2xVbN8';
  const NEW_TOKEN = 'jnk_marker4Tj61sDfHq0yCaE5';
  const ENV_KEY = 'mcp:jenkins';
  const NO_PLUGIN =
    'This Jenkins has no MCP Server plugin. Install it from Manage Jenkins › Plugins; it needs Jenkins 2.541.3 or later.';
  const basic = (user: string, token: string) => `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;
  const serverIn = (dir: string) => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.jenkins : undefined;
  };
  const held = (ctx: Ctx) => JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}');

  type Seen = { url: string; authorization: string | undefined };
  /**
   * A stand-in Jenkins: `/mcp-health` answers `health` with no sign-in, as the plugin's does; `drop` closes the
   * connection with no answer. The MCP endpoint itself is the fake Claude Code's to read.
   */
  async function standIn(): Promise<{ url: string; health: number | 'drop'; seen: Seen[] }> {
    const state: { url: string; health: number | 'drop'; seen: Seen[] } = { url: '', health: 200, seen: [] };
    const server = http.createServer((req, res) => {
      state.seen.push({ url: req.url ?? '', authorization: req.headers.authorization });
      if (state.health === 'drop') {
        req.socket.destroy();
        return;
      }
      if (!req.url?.endsWith('/mcp-health') || state.health === 404) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(state.health, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ mcpServerStatus: state.health === 503 ? 'shutting_down' : 'ok' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    hostedServers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
    state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return state;
  }

  const connect = (ctx: Ctx, body: Record<string, unknown>) =>
    api(ctx.daemon).post('/connectors/jenkins/connect', body);
  const ready = (ctx: Ctx, why: string) =>
    until(
      () => one(ctx, 'jenkins'),
      (row) => row.status === 'ok' && row.sign_in === null,
      why,
    );
  const settledAs = (ctx: Ctx, status: string, why: string) =>
    until(
      () => one(ctx, 'jenkins'),
      (row) => row.status === status && row.sign_in === null,
      why,
    );
  /** Every file under the data folder, the database and its journal included, that holds `text`. */
  const filesHolding = async (root: string, text: string): Promise<string[]> => {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.isFile() && (await readFile(file)).includes(text)) found.push(file);
      }
    };
    await walk(root);
    return found;
  };

  it('lists Jenkins before AWS, off, with a URL and username that change only through Connect', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-6)).toMatchObject({
      id: 'jenkins',
      name: 'Jenkins',
      via: 'Jenkins MCP plugin',
      status: 'off',
      config: { url: '', username: '' },
    });
    for (const config of [{ url: 'https://ci.example.com' }, { username: 'ops' }, { api_key: TOKEN }]) {
      const bad = await api(ctx.daemon).patch('/connectors/jenkins', { config });
      expect(bad.status, JSON.stringify(config)).toBe(400);
      expect(bad.body.error.code).toBe('validation_failed');
      expect(JSON.stringify(bad.body)).not.toContain(TOKEN);
    }
    expect((await one(ctx, 'jenkins')).config).toEqual({ url: '', username: '' });
  });

  it('refuses a URL, username or token of the wrong shape before anything starts', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    const good = { url: jenkins.url, username: 'ops', api_key: TOKEN };
    for (const body of [
      {},
      { username: 'ops', api_key: TOKEN },
      { ...good, url: 'ci.example.com' },
      { ...good, url: 'ftp://ci.example.com' },
      { ...good, url: `http://ops:${TOKEN}@ci.example.com` },
      { ...good, url: 'https://ci.example.com/?view=all' },
      { ...good, url: 'https://ci.example.com/#jobs' },
      { url: jenkins.url, api_key: TOKEN },
      { ...good, username: '  ' },
      { ...good, username: 'ops:admin' },
      { ...good, username: 'u'.repeat(201) },
      { url: jenkins.url, username: 'ops' },
      { ...good, api_key: '' },
      { ...good, api_key: 'k'.repeat(7) },
      { ...good, api_key: 'k'.repeat(201) },
    ]) {
      const refused = await connect(ctx, body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(refused.body.error.code).toBe('validation_failed');
      expect(JSON.stringify(refused.body)).not.toContain(TOKEN);
    }
    expect(await one(ctx, 'jenkins')).toMatchObject({
      status: 'off',
      sign_in: null,
      config: { url: '', username: '' },
    });
    expect(jenkins.seen).toEqual([]);
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    expect(await mcpServer(ctx, 'jenkins')).toBeUndefined();
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
  });

  it('reads /mcp-health with no sign-in, then registers the server through the launcher in every account, the header only in the Keychain', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    expect(
      (await connect(ctx, { url: `${jenkins.url}/jenkins/`, username: 'ops', api_key: `  ${TOKEN}  ` })).status,
    ).toBe(202);
    await ready(ctx, 'the connect');
    expect(jenkins.seen).toEqual([{ url: '/jenkins/mcp-health', authorization: undefined }]);
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({
        command: '/opt/ops-console',
        args: [
          'mcp-exec',
          'jenkins',
          '--',
          'npx',
          '-y',
          'mcp-remote',
          `${jenkins.url}/jenkins/mcp-server/mcp`,
          '--transport',
          'http-only',
          '--no-oauth',
          '--allow-http',
          '--header',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
          'Authorization:${JENKINS_AUTH}',
        ],
      });
    }
    // The whole header value is held, so a space is never in an argument.
    expect(held(ctx)).toEqual({ JENKINS_AUTH: basic('ops', TOKEN) });
    expect(await one(ctx, 'jenkins')).toMatchObject({ config: { url: `${jenkins.url}/jenkins`, username: 'ops' } });
    expect(await mcpServer(ctx, 'jenkins')).toMatchObject({
      transport: 'stdio',
      used_by: 'jenkins',
      env_keys: ['JENKINS_AUTH'],
    });

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'jenkins', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/jenkins/checks', {});
    await settledAs(ctx, 'fail', 'the failed check');
  });

  it('stops Connect with fail when Jenkins has no plugin, is shutting down or does not answer, and registers nothing', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    const body = { url: jenkins.url, username: 'ops', api_key: TOKEN };
    for (const [health, detail] of [
      [404, NO_PLUGIN],
      [503, 'Jenkins is shutting down; try again'],
      ['drop', /did not answer/],
    ] as const) {
      jenkins.health = health;
      expect((await connect(ctx, body)).status, String(health)).toBe(202);
      const down = await settledAs(ctx, 'fail', `the ${health} answer`);
      if (typeof detail === 'string') expect(down.status_detail).toBe(detail);
      else expect(down.status_detail).toMatch(detail);
      expect(ctx.keychain.values.has(ENV_KEY), String(health)).toBe(false);
      expect(await mcpServer(ctx, 'jenkins'), String(health)).toBeUndefined();
    }
    // Nothing is held, so a Connect with no token has nothing to use.
    const refused = await connect(ctx, { url: jenkins.url, username: 'ops' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('validation_failed');

    const closed = await standIn();
    const { port } = new URL(closed.url);
    await hostedServers.pop()?.close();
    await connect(ctx, { url: `http://127.0.0.1:${port}`, username: 'ops', api_key: TOKEN });
    const refusedConnection = await settledAs(ctx, 'fail', 'the refused connection');
    expect(refusedConnection.status_detail).toMatch(/refused/);
    // The next Health check keeps the reason: nothing was registered and no address was kept to read.
    const rechecked = (await api(ctx.daemon).post('/connectors/jenkins/checks', {})).body.data;
    expect(rechecked).toMatchObject({ status: 'fail', status_detail: refusedConnection.status_detail });
  });

  it('leaves auth with the reason when Jenkins refuses the token, and Reconnect with a new token recovers', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'jenkins', { status: 'failed', error: 'Error POSTing to endpoint (HTTP 401): Unauthorized' });
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    const refused = await settledAs(ctx, 'auth', 'the refusal');
    expect(refused.status_detail).toContain('HTTP 401');

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'jenkins', {});
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: NEW_TOKEN });
    await ready(ctx, 'the new token');
    expect(held(ctx)).toEqual({ JENKINS_AUTH: basic('ops', NEW_TOKEN) });
  });

  it('reconnects with the token held, registers again for a new URL, and takes a new username only with a token', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    await ready(ctx, 'the connect');

    expect((await connect(ctx, { url: jenkins.url, username: 'ops' })).status).toBe(202);
    await ready(ctx, 'the reconnect');
    expect(held(ctx)).toEqual({ JENKINS_AUTH: basic('ops', TOKEN) });

    const moved = await standIn();
    expect((await connect(ctx, { url: `${moved.url}/ci`, username: 'ops' })).status).toBe(202);
    await until(
      async () => ctx.dirs.map((dir) => serverIn(dir)?.args?.[6]),
      (targets) => targets.every((target) => target === `${moved.url}/ci/mcp-server/mcp`),
      'the server registered at the new address',
    );
    await ready(ctx, 'the move');
    expect(held(ctx)).toEqual({ JENKINS_AUTH: basic('ops', TOKEN) });
    expect((await one(ctx, 'jenkins')).config).toEqual({ url: `${moved.url}/ci`, username: 'ops' });

    // The held header names the old user.
    const refused = await connect(ctx, { url: `${moved.url}/ci`, username: 'release' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('validation_failed');
    expect((await one(ctx, 'jenkins')).config).toEqual({ url: `${moved.url}/ci`, username: 'ops' });

    await connect(ctx, { url: `${moved.url}/ci`, username: 'release', api_key: NEW_TOKEN });
    await until(
      async () => held(ctx).JENKINS_AUTH,
      (header) => header === basic('release', NEW_TOKEN),
      'the new user',
    );
    await ready(ctx, 'the new user');
    expect((await one(ctx, 'jenkins')).config).toEqual({ url: `${moved.url}/ci`, username: 'release' });
  });

  it('never lets the token out: not in a response, an event, the log, a row, a config file or an error', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    const { events, close } = await listen(ctx.daemon);
    const bodies: unknown[] = [];
    const header = basic('ops', TOKEN);
    // A server that echoes the whole header, its credential or the token alone, in its failure, reads without any.
    for (const dir of ctx.dirs) {
      ctx.probe.set(dir, 'jenkins', {
        status: 'failed',
        error: `401 for Authorization: ${header} (credential ${header.slice(6)}, token ${TOKEN})`,
      });
    }
    bodies.push((await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN })).body);
    await settledAs(ctx, 'auth', 'the refused token');
    bodies.push((await api(ctx.daemon).post('/connectors/jenkins/checks', {})).body);
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).get('/mcp-servers/jenkins')).body);
    bodies.push((await connect(ctx, { url: jenkins.url, username: 'ops', api_key: 'k'.repeat(201) + TOKEN })).body);
    bodies.push((await api(ctx.daemon).patch('/connectors/jenkins', { config: { api_key: TOKEN } })).body);
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'jenkins', {});
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    await ready(ctx, 'the second connect');
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).delete('/connectors/jenkins/credentials')).body);
    await ctx.daemon.app.get(McpServersService).settled();
    close();

    for (const secret of [TOKEN, header.slice(6)]) {
      expect(JSON.stringify(bodies)).not.toContain(secret);
      expect(JSON.stringify(events)).not.toContain(secret);
      expect(ctx.daemon.log.join('\n')).not.toContain(secret);
      expect(await filesHolding(ctx.daemon.dataDir, secret)).toEqual([]);
    }
    // The health read carries no sign-in.
    expect(jenkins.seen.every((request) => request.authorization === undefined)).toBe(true);
  });

  it('reads fail when the server is turned off, and Connect turns it back on', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    await ready(ctx, 'the connect');
    await api(ctx.daemon).patch('/mcp-servers/jenkins', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/jenkins/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'jenkins is turned off in MCP servers',
    });
    await connect(ctx, { url: jenkins.url, username: 'ops' });
    await ready(ctx, 'the connect again');
    expect(await mcpServer(ctx, 'jenkins')).toMatchObject({ enabled: true });
  });

  it('turns fail at the Health check when Jenkins stops answering, and back to connected once it answers', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    await ready(ctx, 'the connect');
    const check = async () => (await api(ctx.daemon).post('/connectors/jenkins/checks', {})).body.data;

    jenkins.health = 'drop';
    expect(await check()).toMatchObject({ status: 'fail', status_detail: expect.stringMatching(/did not answer/) });
    jenkins.health = 503;
    expect(await check()).toMatchObject({ status: 'fail', status_detail: 'Jenkins is shutting down; try again' });
    // A list read follows the server, which still answers; the Health check's fail stays until the next check.
    expect((await list(ctx)).find((row) => row.id === 'jenkins')).toMatchObject({
      status: 'fail',
      status_detail: 'Jenkins is shutting down; try again',
    });
    jenkins.health = 200;
    expect(await check()).toMatchObject({ status: 'ok', status_detail: null });
    // Each read of /mcp-health carried no sign-in.
    expect(jenkins.seen.filter((request) => request.url === '/mcp-health').length).toBeGreaterThanOrEqual(4);
    expect(jenkins.seen.every((request) => request.authorization === undefined)).toBe(true);
  });

  it('removes the server, the stored header, the URL and the username on Disconnect, and leaves the other Connectors', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    await api(ctx.daemon).post('/connectors/render/connect', { api_key: 'rnd_marker7Qz93kLmWp2xVbN8' });
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the render connect',
    );
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    await ready(ctx, 'the connect');
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(true);

    const off = await api(ctx.daemon).delete('/connectors/jenkins/credentials');
    expect(off.body.data).toMatchObject({
      status: 'off',
      status_detail: null,
      login: null,
      account_label: null,
      config: { url: '', username: '' },
    });
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await mcpServer(ctx, 'jenkins')).toMatchObject({ registered: false });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    // Render's key and server stay.
    expect(ctx.keychain.values.has('mcp:render')).toBe(true);
    expect((await one(ctx, 'render')).status).toBe('ok');
    // Once disconnected, nothing is held and a Connect needs a token again.
    const refused = await connect(ctx, { url: jenkins.url, username: 'ops' });
    expect(refused.status).toBe(400);
  });

  it('Delete removes the server, the header with its token, the URL and the username, and leaves the other Connectors', async () => {
    const ctx = await start();
    const jenkins = await standIn();
    await api(ctx.daemon).post('/connectors/render/connect', { api_key: 'rnd_marker7Qz93kLmWp2xVbN8' });
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the render connect',
    );
    await connect(ctx, { url: jenkins.url, username: 'ops', api_key: TOKEN });
    await ready(ctx, 'the connect');
    // A Connector's server is deleted from its Connector, which clears what it keeps beside the server.
    const refused = await api(ctx.daemon).delete('/mcp-servers/jenkins');
    expect([refused.status, refused.body.error.code]).toEqual([409, 'invalid_state']);
    await deleted(ctx, ConnectorId.Jenkins, 'jenkins', [TOKEN, basic('ops', TOKEN)]);
    expect(await filesHolding(ctx.daemon.dataDir, TOKEN)).toEqual([]);
    expect(ctx.keychain.values.has('mcp:render')).toBe(true);
    expect((await one(ctx, 'render')).status).toBe('ok');
  });
});

describe('AWS Connector', () => {
  const UVX = ['mcp-exec', 'aws', '--', 'uvx'];
  const PROXY = ['mcp-proxy-for-aws-cli@latest'];
  const ROLE_ARN = 'arn:aws:sts::123456789012:assumed-role/ShopReadOnly/ops-session';
  const body = { profile: 'ops', server_region: 'us-east-1', region: 'eu-north-1', allow_writes: false };
  const connect = (ctx: Ctx, sent: Record<string, unknown>) => api(ctx.daemon).post('/connectors/aws/connect', sent);
  const check = async (ctx: Ctx) => (await api(ctx.daemon).post('/connectors/aws/checks')).body.data;
  /** The profiles on this Mac, `ops` signed in. */
  const onThisMac = (ctx: Ctx, signedIn = true) => {
    ctx.tools.awsConfigured = [
      { name: 'default', region: null },
      { name: 'ops', region: 'eu-north-1' },
      { name: 'shop-eu', region: 'eu-west-1' },
    ];
    if (signedIn) ctx.tools.awsSignedInProfiles.add('ops');
    ctx.tools.awsIdentities.set('ops', { account: '123456789012', arn: ROLE_ARN });
  };
  const serverIn = (dir: string, name = 'aws') => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.[name] : undefined;
  };
  const settledAs = (ctx: Ctx, status: string, why: string) =>
    until(
      () => one(ctx, 'aws'),
      (row) => row.status === status && row.sign_in === null,
      why,
    );

  it('lists AWS before Azure DevOps, off, writes on, with a profile, two regions and a switch that change only through Connect', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-5)).toMatchObject({
      id: 'aws',
      name: 'AWS',
      via: 'aws CLI + AWS MCP',
      status: 'off',
      sign_in: null,
      config: { profile: '', server_region: '', region: '', allow_writes: true },
    });
    for (const config of [{ profile: 'ops' }, { region: 'eu-west-1' }, { allow_writes: true }]) {
      const bad = await api(ctx.daemon).patch('/connectors/aws', { config });
      expect([bad.status, bad.body.error.code], JSON.stringify(config)).toEqual([400, 'validation_failed']);
    }
  });

  it('connects at once to a signed-in profile and registers the proxy, read-only, in every Claude account, with no AWS key kept', async () => {
    const ctx = await start();
    onThisMac(ctx);
    expect((await connect(ctx, body)).status).toBe(202);
    expect(await one(ctx, 'aws')).toMatchObject({
      status: 'ok',
      status_detail: null,
      account_label: '123456789012',
      login: 'role ShopReadOnly',
      sign_in: null,
      config: body,
    });
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({
        command: '/opt/ops-console',
        args: [
          ...UVX,
          ...PROXY,
          'https://aws-mcp.us-east-1.api.aws/mcp',
          '--profile',
          'ops',
          '--metadata',
          'AWS_REGION=eu-north-1',
          '--read-only',
        ],
      });
    }
    expect(await mcpServer(ctx, 'aws')).toMatchObject({ transport: 'stdio', used_by: 'aws' });
    expect(ctx.tools.awsLogins).toEqual([]);
    // Only the command the launcher may start is kept: no AWS key.
    expect([...ctx.keychain.values.keys()]).toEqual(['mcp-argv:aws']);
  });

  it("takes the profile's own region, and the server region from it when it is one of the eight, us-east-1 otherwise", async () => {
    const ctx = await start();
    onThisMac(ctx);
    ctx.tools.awsSignedInProfiles.add('shop-eu');
    await connect(ctx, { profile: 'shop-eu' });
    expect((await one(ctx, 'aws')).config).toEqual({
      profile: 'shop-eu',
      server_region: 'eu-west-1',
      region: 'eu-west-1',
      // Left out at the first Connect, the switch is on: the profile's IAM rights are the bound.
      allow_writes: true,
    });
    await connect(ctx, { profile: 'ops' });
    expect((await one(ctx, 'aws')).config).toMatchObject({ server_region: 'us-east-1', region: 'eu-north-1' });
  });

  it('lets Sessions change AWS with the switch on, keeps it on a Reconnect that leaves it out, and registers again for a change', async () => {
    const ctx = await start();
    onThisMac(ctx);
    await connect(ctx, { ...body, allow_writes: true });
    expect(await one(ctx, 'aws')).toMatchObject({ via: 'aws CLI + AWS MCP', config: { allow_writes: true } });
    for (const dir of ctx.dirs) expect(serverIn(dir).args).not.toContain('--read-only');

    await connect(ctx, { profile: 'ops', server_region: 'eu-west-1', region: 'eu-west-1' });
    expect((await one(ctx, 'aws')).config).toEqual({
      profile: 'ops',
      server_region: 'eu-west-1',
      region: 'eu-west-1',
      allow_writes: true,
    });
    for (const dir of ctx.dirs) {
      expect(serverIn(dir).args).toEqual([
        ...UVX,
        ...PROXY,
        'https://aws-mcp.eu-west-1.api.aws/mcp',
        '--profile',
        'ops',
        '--metadata',
        'AWS_REGION=eu-west-1',
      ]);
    }
    await connect(ctx, { allow_writes: false });
    for (const dir of ctx.dirs) expect(serverIn(dir).args.at(-1)).toBe('--read-only');
    expect((await one(ctx, 'aws')).via).toBe('aws CLI + AWS MCP · read-only');
  });

  it('refuses a profile the CLI does not list, a server region not of the eight and a malformed region, storing nothing', async () => {
    const ctx = await start();
    onThisMac(ctx);
    for (const sent of [
      { ...body, profile: 'nobody' },
      { ...body, server_region: 'eu-north-1' },
      { ...body, region: 'Europe North' },
      { ...body, region: 'eu-north-1; rm -rf' },
    ]) {
      const refused = await connect(ctx, sent);
      expect([refused.status, refused.body.error.code], JSON.stringify(sent)).toEqual([400, 'validation_failed']);
    }
    expect(await one(ctx, 'aws')).toMatchObject({ status: 'off', config: { profile: '', region: '' } });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
  });

  it('stops and names the missing tool and its install command when aws or uvx is not on the PATH', async () => {
    const ctx = await start();
    onThisMac(ctx);
    ctx.tools.missing = new Set(['aws']);
    const noAws = await connect(ctx, body);
    expect([noAws.status, noAws.body.error.code]).toEqual([422, ErrorCode.ToolMissing]);
    expect(noAws.body.error.message).toContain('brew install awscli');
    ctx.tools.missing = new Set(['uvx']);
    const noUvx = await connect(ctx, body);
    expect([noUvx.status, noUvx.body.error.code]).toEqual([422, ErrorCode.ToolMissing]);
    expect(noUvx.body.error.message).toContain('brew install uv');
    expect(await one(ctx, 'aws')).toMatchObject({ status: 'off', config: { profile: '' } });
    expect(ctx.tools.brewed).toEqual([]);
  });

  it('signs an Identity Center profile in with aws sso login, offers Cancel while it waits, and connects after with no MCP server', async () => {
    const ctx = await start();
    onThisMac(ctx, false);
    ctx.tools.awsSsoProfiles.add('ops');
    ctx.tools.next = 'hang';
    expect((await connect(ctx, body)).status).toBe(202);
    await until(
      () => one(ctx, 'aws'),
      (row) => row.sign_in !== null,
      'the waiting sign-in',
    );
    expect(ctx.tools.awsLoginKinds).toEqual(['sso']);
    // A second Connect during the wait changes nothing.
    await connect(ctx, body);
    expect(ctx.tools.awsLogins).toEqual(['ops']);
    const cancelled = await api(ctx.daemon).delete('/connectors/aws/sign-in');
    expect(cancelled.body.data).toMatchObject({ status: 'off', sign_in: null });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();

    ctx.tools.next = 'ok';
    await connect(ctx, body);
    await settledAs(ctx, 'ok', 'the sign-in');
    expect(await one(ctx, 'aws')).toMatchObject({ account_label: '123456789012', login: 'role ShopReadOnly' });
    for (const dir of ctx.dirs) expect(serverIn(dir).args.slice(0, 4)).toEqual(UVX);
  });

  it('adds an Identity Center profile that Connect then signs in with aws sso login, and refuses a name taken or a bad field', async () => {
    const ctx = await start();
    onThisMac(ctx, false);
    const sso = {
      profile: 'portal',
      start_url: 'https://d-0123456789.awsapps.com/start',
      sso_region: 'us-east-1',
      account_id: '123456789012',
      role_name: 'AdministratorAccess',
      region: 'eu-north-1',
    };
    const added = await api(ctx.daemon).post('/connectors/cloudwatch_logs/profiles', sso);
    expect([added.status, added.body.data]).toEqual([201, { name: 'portal', region: 'eu-north-1' }]);
    expect(ctx.tools.awsSsoAdded).toEqual([sso]);
    const taken = await api(ctx.daemon).post('/connectors/cloudwatch_logs/profiles', { ...sso, profile: 'ops' });
    expect([taken.status, taken.body.error.code]).toEqual([409, 'duplicate']);
    for (const bad of [
      { account_id: '1234' },
      { start_url: 'https://example.com/start\n[default]' },
      { profile: '' },
    ]) {
      const refused = await api(ctx.daemon).post('/connectors/cloudwatch_logs/profiles', { ...sso, ...bad });
      expect([refused.status, refused.body.error.code]).toEqual([400, 'validation_failed']);
    }
    expect(ctx.tools.awsSsoAdded).toHaveLength(1);

    // Identity Center's role for a permission set reads as the permission set.
    ctx.tools.awsIdentities.set('portal', {
      account: '123456789012',
      arn: 'arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_DevOpsAccess_0123456789abcdef/operator',
    });
    await connect(ctx, { ...body, profile: 'portal' });
    expect(await settledAs(ctx, 'ok', 'the sign-in')).toMatchObject({
      login: 'role DevOpsAccess',
      account_label: '123456789012',
    });
    expect(ctx.tools.awsLoginKinds).toEqual(['sso']);
    expect(ctx.tools.awsLogins).toEqual(['portal']);
  });

  it('signs any other profile in with aws login, and stops on a CLI too old for it, naming the version and the update', async () => {
    const ctx = await start();
    onThisMac(ctx, false);
    ctx.tools.awsCliVersion = '2.31.9';
    const refused = await connect(ctx, body);
    expect([refused.status, refused.body.error.code]).toEqual([409, ErrorCode.InvalidState]);
    expect(refused.body.error.message).toContain('2.31.9');
    expect(refused.body.error.message).toContain('brew upgrade awscli');
    expect(ctx.tools.awsLogins).toEqual([]);
    expect((await one(ctx, 'aws')).status).toBe('off');

    ctx.tools.awsCliVersion = '2.32.1';
    await connect(ctx, body);
    await settledAs(ctx, 'ok', 'the sign-in');
    expect(ctx.tools.awsLoginKinds).toEqual(['console']);
    expect(ctx.tools.awsLoginRegions).toEqual(['eu-north-1']);
  });

  it('reads the account and the role or user, auth once the profile is signed out, and Reconnect signs in again', async () => {
    const ctx = await start();
    onThisMac(ctx);
    ctx.tools.awsIdentities.set('ops', { account: '123456789012', arn: 'arn:aws:iam::123456789012:user/ops-bot' });
    await connect(ctx, body);
    expect(await check(ctx)).toMatchObject({ status: 'ok', account_label: '123456789012', login: 'user ops-bot' });
    ctx.tools.awsSignedInProfiles.clear();
    expect(await check(ctx)).toMatchObject({ status: 'auth', status_detail: 'The AWS profile ops is signed out.' });
    await connect(ctx, {});
    await settledAs(ctx, 'ok', 'the sign-in again');
    expect(ctx.tools.awsLogins).toEqual(['ops']);
    ctx.tools.missing = new Set(['aws']);
    expect(await check(ctx)).toMatchObject({ status: 'fail', status_detail: expect.stringContaining('aws') });
  });

  it('reads fail when the server is turned off or gone, and Connect turns it back on', async () => {
    const ctx = await start();
    onThisMac(ctx);
    await connect(ctx, body);
    await api(ctx.daemon).delete('/mcp-servers/aws/credentials');
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await check(ctx)).toMatchObject({ status: 'fail', status_detail: 'aws is not registered' });
    await connect(ctx, {});
    await api(ctx.daemon).patch('/mcp-servers/aws', { enabled: false });
    expect(await check(ctx)).toMatchObject({ status: 'fail', status_detail: 'aws is turned off in MCP servers' });
    await connect(ctx, {});
    expect(await mcpServer(ctx, 'aws')).toMatchObject({ enabled: true });
    expect((await one(ctx, 'aws')).status).toBe('ok');
  });

  it('refuses to connect over an MCP server the operator registered as aws, and leaves it as it was', async () => {
    const ctx = await start();
    onThisMac(ctx);
    const own = { name: 'aws', transport: 'stdio', target: 'node /opt/mine/aws.js', scope: 'user' };
    expect((await api(ctx.daemon).post('/mcp-servers', own)).status).toBe(201);
    const refused = await connect(ctx, body);
    expect([refused.status, refused.body.error.code]).toEqual([409, ErrorCode.Duplicate]);
    expect(refused.body.error.message).toContain('aws');
    for (const dir of ctx.dirs)
      expect(serverIn(dir)).toMatchObject(launched('/opt/ops-console', 'aws', 'node', '/opt/mine/aws.js'));
  });

  it('removes the server and the config on Disconnect, and leaves the profile signed in and CloudWatch logs as it was', async () => {
    const ctx = await start();
    onThisMac(ctx);
    ctx.tools.awsGroups = ['/ecs/shop-api'];
    await api(ctx.daemon).post('/connectors/cloudwatch_logs/connect', {
      profile: 'ops',
      region: 'eu-north-1',
      log_groups: [{ name: '/ecs/shop-api', service: 'shop-api', env: 'prod' }],
    });
    await connect(ctx, body);
    const off = await api(ctx.daemon).delete('/connectors/aws/credentials');
    expect(off.body.data).toMatchObject({
      status: 'off',
      account_label: null,
      login: null,
      config: { profile: '', server_region: '', region: '', allow_writes: true },
    });
    await ctx.daemon.app.get(McpServersService).settled();
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
    expect(ctx.tools.awsSignedInProfiles.has('ops')).toBe(true);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'ok', config: { profile: 'ops' } });
  });
});

describe('Azure DevOps Connector', () => {
  const NPX = (...args: string[]) => launched('/opt/ops-console', 'azure-devops', 'npx', ...args);
  const PAT = 'adopat7Qz93kLmWp2xVbN8marker';
  const NEW_PAT = 'adopat4Tj61sDfHq0yCaE5marker';
  const ENV_KEY = 'mcp:azure-devops';
  const DEFAULT = { organization: '', auth: 'interactive' };
  /** What the server's `PERSONAL_ACCESS_TOKEN` holds: the base64 of a label, a colon and the token. */
  const encoded = (pat: string) => Buffer.from(`ops-console:${pat}`).toString('base64');
  const serverIn = (dir: string) => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.['azure-devops'] : undefined;
  };
  const held = (ctx: Ctx) => JSON.parse(ctx.keychain.values.get(ENV_KEY) ?? '{}');
  const connect = (ctx: Ctx, body: Record<string, unknown>) =>
    api(ctx.daemon).post('/connectors/azure_devops/connect', body);
  const settledAs = (ctx: Ctx, status: string, why: string) =>
    until(
      () => one(ctx, 'azure_devops'),
      (row) => row.status === status && row.sign_in === null,
      why,
    );
  const ready = (ctx: Ctx, why: string) => settledAs(ctx, 'ok', why);
  /** Every file under the data folder, the database and its journal included, that holds `text`. */
  const filesHolding = async (root: string, text: string): Promise<string[]> => {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.isFile() && (await readFile(file)).includes(text)) found.push(file);
      }
    };
    await walk(root);
    return found;
  };

  it('lists Azure DevOps before Outlook, off, on the Microsoft sign-in, with fields that change only through Connect', async () => {
    const ctx = await start();
    expect((await list(ctx)).at(-4)).toMatchObject({
      id: 'azure_devops',
      name: 'Azure DevOps',
      via: 'Azure DevOps MCP',
      status: 'off',
      sign_in: null,
      config: DEFAULT,
    });
    for (const config of [{ organization: 'example-org' }, { auth: 'pat' }, { pat: PAT }]) {
      const bad = await api(ctx.daemon).patch('/connectors/azure_devops', { config });
      expect([bad.status, bad.body.error.code], JSON.stringify(config)).toEqual([400, 'validation_failed']);
      expect(JSON.stringify(bad.body)).not.toContain(PAT);
    }
    expect((await one(ctx, 'azure_devops')).config).toEqual(DEFAULT);
  });

  it('refuses an organization, a sign-in choice or a token of the wrong shape before anything starts', async () => {
    const ctx = await start();
    const org = 'example-org';
    for (const body of [
      {},
      { organization: '' },
      { organization: '-a' },
      { organization: 'example_org' },
      { organization: 'https://github.com/example-org' },
      { organization: 'x'.repeat(51) },
      { organization: org, auth: 'azcli' },
      { organization: org, auth: 'pat' },
      { organization: org, auth: 'pat', pat: '' },
      { organization: org, auth: 'pat', pat: 'p'.repeat(19) },
      { organization: org, auth: 'pat', pat: 'p'.repeat(201) },
      { organization: org, auth: 'interactive', pat: PAT },
      // Left out, the sign-in choice is the kept one: the Microsoft sign-in, which takes no token.
      { organization: org, pat: PAT },
    ]) {
      const refused = await connect(ctx, body);
      expect([refused.status, refused.body.error?.code], JSON.stringify(body)).toEqual([400, 'validation_failed']);
      expect(JSON.stringify(refused.body)).not.toContain(PAT);
    }
    expect(await one(ctx, 'azure_devops')).toMatchObject({ status: 'off', sign_in: null, config: DEFAULT });
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    expect(await mcpServer(ctx, 'azure-devops')).toBeUndefined();
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
  });

  it("registers Microsoft's server for the organization in every account on the Microsoft sign-in, holding no credential, and follows it", async () => {
    const ctx = await start();
    expect((await connect(ctx, { organization: 'https://dev.azure.com/example-org/Shop/_git/api' })).status).toBe(202);
    const row = await ready(ctx, 'the connect');
    expect(row).toMatchObject({
      via: 'Azure DevOps MCP',
      config: { organization: 'example-org', auth: 'interactive' },
    });
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject(NPX('-y', '@azure-devops/mcp', 'example-org'));
    }
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    expect(await mcpServer(ctx, 'azure-devops')).toMatchObject({
      transport: 'stdio',
      used_by: 'azure_devops',
      env_keys: [],
      target: 'npx -y @azure-devops/mcp example-org',
    });

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'azure-devops', { status: 'failed', error: 'connection refused' });
    await api(ctx.daemon).post('/mcp-servers/azure-devops/checks', {});
    const down = await settledAs(ctx, 'fail', 'the failed check');
    expect(down.status_detail).toContain('connection refused');
  });

  it('registers it through the launcher on the token route, the token only in the Keychain as the base64 of a label and the token', async () => {
    const ctx = await start();
    const body = { organization: 'https://example-org.visualstudio.com/', auth: 'pat', pat: `  ${PAT}  ` };
    expect((await connect(ctx, body)).status).toBe(202);
    const row = await ready(ctx, 'the connect');
    expect(row).toMatchObject({
      via: 'Azure DevOps MCP · token',
      config: { organization: 'example-org', auth: 'pat' },
    });
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({
        command: '/opt/ops-console',
        args: ['mcp-exec', 'azure-devops', '--', 'npx', '-y', '@azure-devops/mcp', 'example-org', '-a', 'pat'],
      });
    }
    expect(held(ctx)).toEqual({ PERSONAL_ACCESS_TOKEN: encoded(PAT) });
    expect(Buffer.from(held(ctx).PERSONAL_ACCESS_TOKEN, 'base64').toString('utf8')).toBe(`ops-console:${PAT}`);
    expect(await mcpServer(ctx, 'azure-devops')).toMatchObject({
      transport: 'stdio',
      used_by: 'azure_devops',
      env_keys: ['PERSONAL_ACCESS_TOKEN'],
    });
  });

  it('leaves auth with the reason when Azure DevOps refuses the token or the sign-in, and Reconnect recovers', async () => {
    const ctx = await start();
    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'azure-devops', { status: 'failed', error: 'TF400813: 401 Unauthorized' });
    await connect(ctx, { organization: 'example-org', auth: 'pat', pat: PAT });
    const refused = await settledAs(ctx, 'auth', 'the refused token');
    expect(refused.status_detail).toContain('TF400813: 401 Unauthorized');

    for (const dir of ctx.dirs) ctx.probe.set(dir, 'azure-devops', {});
    await connect(ctx, { organization: 'example-org', auth: 'pat', pat: NEW_PAT });
    await ready(ctx, 'the new token');
    expect(held(ctx)).toEqual({ PERSONAL_ACCESS_TOKEN: encoded(NEW_PAT) });

    for (const dir of ctx.dirs)
      ctx.probe.set(dir, 'azure-devops', { status: 'failed', error: 'Request failed with status 403 Forbidden' });
    await connect(ctx, { organization: 'example-org', auth: 'interactive' });
    const declined = await settledAs(ctx, 'auth', 'the refused sign-in');
    expect(declined.status_detail).toContain('403 Forbidden');
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'azure-devops', {});
    await connect(ctx, { organization: 'example-org' });
    await ready(ctx, 'the sign-in again');
  });

  it('reconnects with the token held, registers again for a new organization, and drops the token on a switch to the Microsoft sign-in', async () => {
    const ctx = await start();
    await connect(ctx, { organization: 'example-org', auth: 'pat', pat: PAT });
    await ready(ctx, 'the connect');

    expect((await connect(ctx, { organization: 'example-org', auth: 'pat' })).status).toBe(202);
    await ready(ctx, 'the reconnect');
    expect(held(ctx)).toEqual({ PERSONAL_ACCESS_TOKEN: encoded(PAT) });

    // Left out, the sign-in choice is the kept one, and so is the token.
    expect((await connect(ctx, { organization: 'other-org' })).status).toBe(202);
    await until(
      async () => ctx.dirs.map((dir) => serverIn(dir)?.args?.slice(6)),
      (args) => args.every((words) => JSON.stringify(words) === JSON.stringify(['other-org', '-a', 'pat'])),
      'the server registered for the new organization',
    );
    await ready(ctx, 'the move');
    expect(held(ctx)).toEqual({ PERSONAL_ACCESS_TOKEN: encoded(PAT) });
    expect((await one(ctx, 'azure_devops')).config).toEqual({ organization: 'other-org', auth: 'pat' });

    expect((await connect(ctx, { organization: 'other-org', auth: 'interactive' })).status).toBe(202);
    await until(
      async () => ctx.dirs.map((dir) => serverIn(dir)),
      (entries) => entries.every((entry) => entry?.args?.at(-1) === 'other-org'),
      'the server registered for the Microsoft sign-in',
    );
    const signedIn = await ready(ctx, 'the switch');
    expect(signedIn).toMatchObject({
      via: 'Azure DevOps MCP',
      config: { organization: 'other-org', auth: 'interactive' },
    });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toMatchObject(NPX('-y', '@azure-devops/mcp', 'other-org'));
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);

    // The token went with the switch: the token route needs one again.
    const refused = await connect(ctx, { organization: 'other-org', auth: 'pat' });
    expect([refused.status, refused.body.error.code]).toEqual([400, 'validation_failed']);
  });

  it('never lets the token out: not in a response, an event, the log, a row, a config file or an error', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    const bodies: unknown[] = [];
    // A server that echoes the variable's value, or the token alone, in its failure reads without either.
    for (const dir of ctx.dirs) {
      ctx.probe.set(dir, 'azure-devops', {
        status: 'failed',
        error: `401 for PERSONAL_ACCESS_TOKEN=${encoded(PAT)} (token ${PAT})`,
      });
    }
    const body = { organization: 'example-org', auth: 'pat', pat: PAT };
    bodies.push((await connect(ctx, body)).body);
    await settledAs(ctx, 'auth', 'the refused token');
    bodies.push((await api(ctx.daemon).post('/connectors/azure_devops/checks', {})).body);
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).get('/mcp-servers/azure-devops')).body);
    bodies.push((await connect(ctx, { ...body, pat: 'p'.repeat(201) + PAT })).body);
    bodies.push((await connect(ctx, { organization: 'example-org', auth: 'interactive', pat: PAT })).body);
    bodies.push((await api(ctx.daemon).patch('/connectors/azure_devops', { config: { pat: PAT } })).body);
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'azure-devops', {});
    await connect(ctx, body);
    await ready(ctx, 'the second connect');
    bodies.push((await api(ctx.daemon).get('/connectors')).body, (await api(ctx.daemon).get('/mcp-servers')).body);
    bodies.push((await api(ctx.daemon).delete('/connectors/azure_devops/credentials')).body);
    await ctx.daemon.app.get(McpServersService).settled();
    close();

    for (const secret of [PAT, encoded(PAT)]) {
      expect(JSON.stringify(bodies)).not.toContain(secret);
      expect(JSON.stringify(events)).not.toContain(secret);
      expect(ctx.daemon.log.join('\n')).not.toContain(secret);
      expect(await filesHolding(ctx.daemon.dataDir, secret)).toEqual([]);
    }
  });

  it('reads fail when the server is turned off, and Connect turns it back on', async () => {
    const ctx = await start();
    await connect(ctx, { organization: 'example-org' });
    await ready(ctx, 'the connect');
    await api(ctx.daemon).patch('/mcp-servers/azure-devops', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/azure_devops/checks', {})).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'azure-devops is turned off in MCP servers',
    });
    await connect(ctx, { organization: 'example-org' });
    await ready(ctx, 'the connect again');
    expect(await mcpServer(ctx, 'azure-devops')).toMatchObject({ enabled: true });
  });

  it('removes the server, the held token and the organization on Disconnect, and leaves the other Connectors', async () => {
    const ctx = await start();
    await api(ctx.daemon).post('/connectors/render/connect', { api_key: 'rnd_marker7Qz93kLmWp2xVbN8' });
    await until(
      () => one(ctx, 'render'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the render connect',
    );
    await connect(ctx, { organization: 'example-org', auth: 'pat', pat: PAT });
    await ready(ctx, 'the connect');
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(true);

    const off = await api(ctx.daemon).delete('/connectors/azure_devops/credentials');
    expect(off.body.data).toMatchObject({
      status: 'off',
      status_detail: null,
      login: null,
      account_label: null,
      via: 'Azure DevOps MCP',
      config: DEFAULT,
    });
    await ctx.daemon.app.get(McpServersService).settled();
    expect(await mcpServer(ctx, 'azure-devops')).toMatchObject({ registered: false });
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
    expect(ctx.keychain.values.has(ENV_KEY)).toBe(false);
    // Render's key and server stay.
    expect(ctx.keychain.values.has('mcp:render')).toBe(true);
    expect((await one(ctx, 'render')).status).toBe('ok');
    // Once disconnected, nothing is held and the token route needs a token again.
    const refused = await connect(ctx, { organization: 'example-org', auth: 'pat' });
    expect(refused.status).toBe(400);
  });
});

describe('Outlook and Teams Connectors', () => {
  const TARGET = 'npx -y @softeria/ms-365-mcp-server --org-mode --preset outlook';
  const CONSENT = "Your tenant's admin must grant consent to the app; Connect works once they have.";
  const EXPIRED =
    'Outlook sign-in did not finish within 15 minutes. That code has expired. Press Connect for a new code. If Microsoft said the code expired as soon as you entered it, you signed in with a personal Microsoft account: choose Personal and Connect again.';
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const serverIn = (dir: string, name = 'outlook') => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.[name] : undefined;
  };
  const connect = (ctx: Ctx, id = 'outlook') => api(ctx.daemon).post(`/connectors/${id}/connect`, {});
  const settledAs = (ctx: Ctx, status: string, why: string, id = 'outlook') =>
    until(
      () => one(ctx, id),
      (row) => row.status === status && row.sign_in === null,
      why,
    );
  const waiting = (ctx: Ctx, id = 'outlook') =>
    until(
      () => one(ctx, id),
      (row) => {
        const prompt = row.sign_in as { code: string | null; url: string | null } | null;
        return prompt?.code != null && prompt.url != null;
      },
      'the device code and link',
    );
  /** Connect, the code entered at Microsoft, and the Connector connected. */
  const signIn = async (ctx: Ctx, id = 'outlook') => {
    expect((await connect(ctx, id)).status).toBe(202);
    await waiting(ctx, id);
    ctx.ms365.set({ finish: 'ok' });
    return settledAs(ctx, 'ok', 'the sign-in', id);
  };
  const signedIn = (ctx: Ctx) => ctx.ms365.state().signedIn;
  /** The server leaves every account in the background after Disconnect answers; MCP servers keeps it as removed. */
  const gone = async (ctx: Ctx) => {
    await until(
      async () => [(await mcpServer(ctx, 'outlook'))?.registered, ...ctx.dirs.map((dir) => serverIn(dir))],
      (left) => left.every((entry) => entry === undefined || entry === false),
      'the server removed',
    );
  };
  const flags = (ctx: Ctx) => ctx.ms365.state().runs.map((args) => args.filter((arg) => arg.startsWith('--')));

  it('lists Outlook and Teams after Azure DevOps, off, with an empty config any field of which is refused', async () => {
    const ctx = await start();
    const rows = await list(ctx);
    expect(rows.slice(-4, -1).map((row) => row.id)).toEqual(['azure_devops', 'outlook', 'teams']);
    for (const [id, name] of [
      ['outlook', 'Outlook'],
      ['teams', 'Teams'],
    ]) {
      expect(rows.find((row) => row.id === id)).toMatchObject({
        id,
        name,
        via: `${name} MCP (Softeria)`,
        status: 'off',
        account_label: null,
        sign_in: null,
        config: id === 'outlook' ? { account: 'work' } : {},
        customized: false,
      });
      const bad = await api(ctx.daemon).patch(`/connectors/${id}`, { config: { client_id: 'x' } });
      expect([bad.status, bad.body.error.code]).toEqual([400, 'validation_failed']);
    }
    expect(ctx.ms365.state().runs).toEqual([]);
  });

  it("shows the device code and Microsoft's link while the sign-in waits, then registers outlook in every account and reads connected as the email", async () => {
    const ctx = await start();
    expect((await connect(ctx)).status).toBe(202);
    expect((await waiting(ctx)).sign_in).toEqual({ code: 'FX7Q2M9KD', url: 'https://microsoft.com/devicelogin' });
    expect(await mcpServer(ctx, 'outlook')).toBeUndefined();

    ctx.ms365.set({ finish: 'ok' });
    const row = await settledAs(ctx, 'ok', 'the sign-in');
    expect(row).toMatchObject({
      account_label: 'operator@example.com',
      login: 'operator@example.com',
      status_detail: null,
      config: { account: 'work' },
    });
    expect(flags(ctx)).toEqual([
      ['--org-mode', '--preset', '--login'],
      ['--org-mode', '--preset', '--verify-login'],
    ]);
    expect(ctx.ms365.state().runs.every((args) => args[args.indexOf('--preset') + 1] === 'outlook')).toBe(true);
    // The server is started by the launcher, with the env naming Outlook's own token files.
    for (const dir of ctx.dirs) {
      expect(serverIn(dir)).toMatchObject({
        command: '/opt/ops-console',
        args: [
          'mcp-exec',
          'outlook',
          '--',
          'npx',
          '-y',
          '@softeria/ms-365-mcp-server',
          '--org-mode',
          '--preset',
          'outlook',
        ],
      });
    }
    expect(await mcpServer(ctx, 'outlook')).toMatchObject({
      target: TARGET,
      used_by: 'outlook',
      env_keys: ['MS365_MCP_SELECTED_ACCOUNT_PATH', 'MS365_MCP_TOKEN_CACHE_PATH'],
    });
    // The console stores no token: only where the server keeps Outlook's sign-in.
    expect(JSON.parse((await ctx.keychain.get('mcp:outlook')) as string)).toEqual(microsoftTokenEnv('outlook'));
  });

  it('signs a personal account in without org mode, and moves the server to org mode when work is chosen', async () => {
    const ctx = await start();
    // A choice is kept only once its sign-in lands: one cancelled leaves the account as it was, and PATCH cannot change it.
    await api(ctx.daemon).post('/connectors/outlook/connect', { microsoft_account: 'personal' });
    await waiting(ctx);
    await api(ctx.daemon).delete('/connectors/outlook/sign-in');
    expect(await one(ctx, 'outlook')).toMatchObject({ config: { account: 'work' }, sign_in: null });
    const patched = await api(ctx.daemon).patch('/connectors/outlook', { config: { account: 'personal' } });
    expect([patched.status, patched.body.error.code]).toEqual([400, 'validation_failed']);
    ctx.ms365.set({ runs: [] });

    expect((await api(ctx.daemon).post('/connectors/outlook/connect', { microsoft_account: 'personal' })).status).toBe(
      202,
    );
    await waiting(ctx);
    ctx.ms365.set({ finish: 'ok' });
    expect(await settledAs(ctx, 'ok', 'the sign-in')).toMatchObject({ config: { account: 'personal' } });
    expect(flags(ctx)).toEqual([
      ['--preset', '--login'],
      ['--preset', '--verify-login'],
    ]);
    expect(await mcpServer(ctx, 'outlook')).toMatchObject({
      target: 'npx -y @softeria/ms-365-mcp-server --preset outlook',
    });
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({ status: 'ok' });
    expect(flags(ctx).at(-1)).toEqual(['--preset', '--verify-login']);

    expect((await api(ctx.daemon).post('/connectors/outlook/connect', { microsoft_account: 'work' })).status).toBe(202);
    await waiting(ctx);
    ctx.ms365.set({ finish: 'ok' });
    expect(await settledAs(ctx, 'ok', 'the second sign-in')).toMatchObject({ config: { account: 'work' } });
    await until(
      () => mcpServer(ctx, 'outlook'),
      (server) => server?.registered === true && server.target === TARGET,
      'the server in org mode',
    );
  });

  it('signs Teams in on its own: its preset, its token file, its server; signing Outlook out leaves Teams signed in', async () => {
    const ctx = await start();
    await signIn(ctx);
    const teams = await signIn(ctx, 'teams');
    expect(teams).toMatchObject({ account_label: 'operator@example.com', config: {} });
    expect(signedIn(ctx)).toEqual({ outlook: true, teams: true });
    expect(
      ctx.ms365
        .state()
        .runs.slice(-2)
        .map((args) => args.slice(-3)),
    ).toEqual([
      ['--preset', 'teams', '--login'],
      ['--preset', 'teams', '--verify-login'],
    ]);
    expect(await mcpServer(ctx, 'teams')).toMatchObject({
      target: 'npx -y @softeria/ms-365-mcp-server --org-mode --preset teams',
      used_by: 'teams',
    });
    expect(JSON.parse((await ctx.keychain.get('mcp:teams')) as string)).toEqual(microsoftTokenEnv('teams'));
    for (const dir of ctx.dirs) expect(serverIn(dir, 'teams')).toBeDefined();

    await api(ctx.daemon).delete('/connectors/outlook/credentials');
    expect(signedIn(ctx)).toEqual({ outlook: false, teams: true });
    expect(ctx.ms365.state().runs.at(-1)?.slice(-3)).toEqual(['--preset', 'outlook', '--logout']);
    expect((await api(ctx.daemon).post('/connectors/teams/checks')).body.data).toMatchObject({ status: 'ok' });
    await gone(ctx);
    for (const dir of ctx.dirs) expect(serverIn(dir, 'teams')).toBeDefined();
  });

  it('reads the code and link when the output words them another way', async () => {
    const ctx = await start();
    ctx.ms365.set({ prompt: 'reordered' });
    await connect(ctx);
    expect((await waiting(ctx)).sign_in).toEqual({ code: 'FX7Q2M9KD', url: 'https://login.microsoft.com/device' });
  });

  it('Cancel stops a waiting sign-in and keeps the status the Connector had', async () => {
    const ctx = await start();
    await connect(ctx);
    await waiting(ctx);
    const cancelled = await api(ctx.daemon).delete('/connectors/outlook/sign-in');
    expect(cancelled.body.data).toMatchObject({ status: 'off', status_detail: null, sign_in: null });
    // Windows ends the command with `taskkill`, which takes a moment to start.
    await until(
      () => ctx.ms365.state().logins.filter(alive),
      (left) => left.length === 0,
      'the stopped sign-in to end',
    );
    // The stopped command signs nobody in when Microsoft finishes afterwards.
    ctx.ms365.set({ finish: 'ok' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(signedIn(ctx).outlook).toBe(false);
    expect(await one(ctx, 'outlook')).toMatchObject({ status: 'off', sign_in: null });

    ctx.ms365.set({ finish: null });
    await signIn(ctx);
    await connect(ctx);
    await waiting(ctx);
    const kept = await api(ctx.daemon).delete('/connectors/outlook/sign-in');
    expect(kept.body.data).toMatchObject({ status: 'ok', account_label: 'operator@example.com', sign_in: null });
  });

  it("stops a sign-in not finished while Microsoft's code lives, drops the code and reads auth with Connect for a new one", async () => {
    const ctx = await start({ signInMs: 400 });
    await connect(ctx);
    expect(await settledAs(ctx, 'auth', 'the timeout')).toMatchObject({
      status_detail: EXPIRED,
      sign_in: null,
    });
    expect(await mcpServer(ctx, 'outlook')).toBeUndefined();
  });

  it('a second Connect stops the waiting --login, and only its own code shows', async () => {
    const ctx = await start();
    await connect(ctx);
    await waiting(ctx);
    const [first] = ctx.ms365.state().logins;
    ctx.ms365.set({ code: 'NW3R8T6YP' });
    expect((await connect(ctx)).status).toBe(202);
    const row = await until(
      () => one(ctx, 'outlook'),
      (row) => (row.sign_in as { code: string | null } | null)?.code === 'NW3R8T6YP',
      'the second code',
    );
    expect(row.sign_in).toEqual({ code: 'NW3R8T6YP', url: 'https://microsoft.com/devicelogin' });
    await until(
      async () => alive(first as number),
      (running) => !running,
      'the first --login stopped',
    );

    ctx.ms365.set({ finish: 'ok' });
    await settledAs(ctx, 'ok', 'the second sign-in');
    expect(flags(ctx)).toEqual([
      ['--org-mode', '--preset', '--login'],
      ['--org-mode', '--preset', '--login'],
      ['--org-mode', '--preset', '--verify-login'],
    ]);
  });

  it("ends auth with Microsoft's reason and the admin's part when the tenant refuses consent, registering nothing", async () => {
    const ctx = await start();
    await connect(ctx);
    await waiting(ctx);
    ctx.ms365.set({ finish: 'refuse' });
    const row = await settledAs(ctx, 'auth', 'the refusal');
    expect(row.status_detail).toContain('AADSTS65001: The user or administrator has not consented');
    expect(row.status_detail).toContain(CONSENT);
    expect(row.status_detail).not.toContain('npm warn');
    expect(await mcpServer(ctx, 'outlook')).toBeUndefined();
    for (const dir of ctx.dirs) expect(serverIn(dir)).toBeUndefined();
  });

  it('reads fail with its own reason when npx cannot fetch the server, or the server cannot save the sign-in', async () => {
    const ctx = await start();
    await connect(ctx);
    await waiting(ctx);
    ctx.ms365.set({ finish: 'npm' });
    const npx = await settledAs(ctx, 'fail', 'the npx failure');
    expect(npx.status_detail).toBe('npx could not start the Outlook server: npm error code ENOTFOUND');

    ctx.ms365.set({ finish: null });
    await connect(ctx);
    await waiting(ctx);
    ctx.ms365.set({ finish: 'unsaved' });
    const unsaved = await settledAs(ctx, 'fail', 'the unsaved sign-in');
    expect(unsaved.status_detail).toMatch(
      /^The Outlook server signed in but could not save the sign-in: .*refresh token was not written/,
    );
    expect(await mcpServer(ctx, 'outlook')).toBeUndefined();
  });

  it('reads fail, not auth, when the server is signed in but Graph does not answer', async () => {
    const ctx = await start();
    await signIn(ctx);
    ctx.ms365.set({ verify: 'graph' });
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'Login successful but Graph API access failed: 503',
    });
  });

  it('stops a command that ignores SIGTERM, so a sign-in past its limit and a stuck check both settle', async () => {
    const ctx = await start({ signInMs: 400 });
    ctx.ms365.set({ ignoreTerm: true });
    await connect(ctx);
    expect(await settledAs(ctx, 'auth', 'the timeout')).toMatchObject({ status_detail: EXPIRED });

    ctx.ms365.set({ ignoreTerm: false, finish: null });
    ctx.daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(connectors).set({ status: HealthStatus.Ok }).where(eq(connectors.id, ConnectorId.Outlook)).run();
    });
    await ctx.daemon.app.get(McpServersService).ensureRegistered({
      name: 'outlook',
      transport: McpTransport.Stdio,
      target: TARGET,
    });
    ctx.ms365.set({ ignoreTerm: true, verify: 'hang' });
    const started = Date.now();
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'fail',
    });
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('refuses Connect without npx, and a Health check then reads fail with the reason', async () => {
    const ctx = await start();
    ctx.tools.missing.add('npx');
    const refused = await connect(ctx);
    expect([refused.status, refused.body.error.code]).toEqual([422, ErrorCode.ToolMissing]);
    expect(refused.body.error.message).toMatch(/^npx is not installed: install Node\.js/);
    expect(ctx.ms365.state().runs).toEqual([]);

    ctx.tools.missing.delete('npx');
    await signIn(ctx);
    ctx.tools.missing.add('npx');
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'fail',
      status_detail: refused.body.error.message,
    });
  });

  it('checks with --verify-login: signed out by the agent, or refused at Microsoft, reads auth, and Reconnect starts a new code', async () => {
    const ctx = await start();
    await signIn(ctx);
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'ok',
      account_label: 'operator@example.com',
    });
    // The agent called the server's `logout` tool: the server's store is empty.
    ctx.ms365.set({ signedIn: { outlook: false, teams: false } });
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'auth',
      status_detail: 'Outlook needs signing in again',
      account_label: null,
    });
    // A command that cannot run reads fail with what failed.
    ctx.ms365.set({ verify: 'crash' });
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'fail',
    });
    ctx.ms365.set({ verify: 'ok' });

    await connect(ctx);
    expect((await waiting(ctx)).sign_in).toMatchObject({ code: 'FX7Q2M9KD' });
    ctx.ms365.set({ finish: 'ok' });
    await settledAs(ctx, 'ok', 'the new sign-in');
  });

  it('checks a connected Outlook again in the background when its last check is older than 10 minutes', async () => {
    const ctx = await start();
    await signIn(ctx);
    ctx.ms365.set({ signedIn: { outlook: false, teams: false } });
    const age = (minutes: number) =>
      ctx.daemon.app.get<Store>(STORE).write((tx) => {
        tx.update(connectors)
          .set({ lastCheckedAt: new Date(Date.now() - minutes * 60_000).toISOString() })
          .where(eq(connectors.id, ConnectorId.Outlook))
          .run();
      });
    age(5);
    await list(ctx);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await one(ctx, 'outlook')).status).toBe('ok');
    age(11);
    await list(ctx);
    await settledAs(ctx, 'auth', 'the background check');
  });

  it('reads fail while outlook is turned off in MCP servers, and Connect turns it back on', async () => {
    const ctx = await start();
    await signIn(ctx);
    await api(ctx.daemon).patch('/mcp-servers/outlook', { enabled: false });
    expect((await api(ctx.daemon).post('/connectors/outlook/checks')).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'outlook is turned off in MCP servers',
    });
    await signIn(ctx);
    expect(await mcpServer(ctx, 'outlook')).toMatchObject({ enabled: true });
  });

  it('Disconnect signs the server out, removes it from every account and sets the Connector off; a failed --logout does not stop it', async () => {
    const ctx = await start();
    await signIn(ctx);
    const off = await api(ctx.daemon).delete('/connectors/outlook/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', status_detail: null, account_label: null, login: null });
    expect(flags(ctx).at(-1)).toEqual(['--org-mode', '--preset', '--logout']);
    expect(signedIn(ctx).outlook).toBe(false);
    await gone(ctx);

    ctx.ms365.set({ finish: null });
    await signIn(ctx);
    ctx.ms365.set({ logout: 'fail' });
    const kept = await api(ctx.daemon).delete('/connectors/outlook/credentials');
    expect(kept.body.data).toMatchObject({ status: 'off', account_label: null });
    expect(kept.body.data.status_detail).toMatch(/saved sign-in may remain/);
    expect(signedIn(ctx).outlook).toBe(true);
    await gone(ctx);
  });

  it('Delete runs --logout and removes the server from every account and MCP servers; a failed --logout says so', async () => {
    const ctx = await start();
    await signIn(ctx);
    await deleted(ctx, ConnectorId.Outlook, 'outlook');
    expect(flags(ctx).at(-1)).toEqual(['--org-mode', '--preset', '--logout']);
    expect(signedIn(ctx).outlook).toBe(false);

    ctx.ms365.set({ finish: null });
    await signIn(ctx);
    ctx.ms365.set({ logout: 'fail' });
    const kept = await api(ctx.daemon).delete('/connectors/outlook');
    expect(kept.body.data).toMatchObject({ status: 'off', account_label: null });
    expect(kept.body.data.status_detail).toMatch(/saved sign-in may remain/);
    expect(await mcpServer(ctx, 'outlook')).toBeUndefined();
  });
});

describe('Connectors connected at the same moment', () => {
  const serversIn = (dir: string): string[] =>
    Object.keys(JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers ?? {}).sort();

  it('register every server in every account, none lost to another registration under way', async () => {
    for (let round = 0; round < 3; round++) {
      const ctx = await start();
      const ids = ['jira', 'sentry', 'figma', 'notion'];
      await Promise.all(ids.map((id) => api(ctx.daemon).post(`/connectors/${id}/connect`, {})));
      for (const id of ids) {
        await until(
          () => one(ctx, id),
          (row) => row.sign_in === null && row.status !== 'off',
          `the ${id} sign-in`,
        );
      }
      for (const dir of ctx.dirs) {
        expect(serversIn(dir), `round ${round}, ${path.basename(dir)}`).toEqual(
          expect.arrayContaining(['atlassian', 'figma', 'notion', 'sentry']),
        );
      }
    }
  });
});

describe('OpenTelemetry logs Connector', () => {
  const folder = async () => mkdtemp(path.join(os.tmpdir(), 'ops-console-logs-'));
  const connect = (ctx: Ctx, body: Record<string, unknown>) =>
    api(ctx.daemon).post('/connectors/otel_logs/connect', body);

  it('is listed first of the log sources, off, with an empty Log folder and no CLI or MCP server', async () => {
    const ctx = await start();
    expect(await one(ctx, 'otel_logs')).toMatchObject({
      name: 'OpenTelemetry logs',
      status: 'off',
      sign_in: null,
      config: { folder: '', environments: ['prod'], daily_scan_time: '09:00', default_interval: '24h' },
    });
    // Found by name, so a Connector added later does not move the window.
    const ids = (await list(ctx)).map((row) => row.id);
    expect(ids.slice(ids.indexOf('otel_logs'), ids.indexOf('otel_logs') + 4)).toEqual([
      'otel_logs',
      'cloudwatch_logs',
      'loki_logs',
      'new_relic_logs',
    ]);
  });

  it('opens the folder dialog the Repos page uses, and answers the folder chosen or none, storing nothing', async () => {
    const ctx = await start();
    const logs = await folder();
    ctx.folder.next = [logs];
    const chosen = await api(ctx.daemon).post('/connectors/otel_logs/pick-folder');
    expect([chosen.status, chosen.body.data]).toEqual([200, { path: logs }]);
    expect(await one(ctx, 'otel_logs')).toMatchObject({ status: 'off', config: { folder: '' } });
    ctx.folder.next = [];
    expect((await api(ctx.daemon).post('/connectors/otel_logs/pick-folder')).body.data).toEqual({ path: null });
    ctx.folder.next = [logs];
    await connect(ctx, { folder: (await api(ctx.daemon).post('/connectors/otel_logs/pick-folder')).body.data.path });
    expect(await one(ctx, 'otel_logs')).toMatchObject({ status: 'ok', config: { folder: logs } });
  });

  it('connects at once to a folder that exists and can be read, with no sign-in, empty or not', async () => {
    const ctx = await start();
    const logs = await folder();
    expect((await connect(ctx, { folder: logs })).status).toBe(202);
    expect(await one(ctx, 'otel_logs')).toMatchObject({
      status: 'ok',
      status_detail: null,
      sign_in: null,
      config: { folder: logs },
    });
    expect((await api(ctx.daemon).get('/mcp-servers')).body.data.map((s: Row) => s.name)).not.toContain('otel_logs');
  });

  it('refuses a folder that does not exist, and changes nothing', async () => {
    const ctx = await start();
    const missing = path.join(await folder(), 'nope');
    const refused = await connect(ctx, { folder: missing });
    expect([refused.status, refused.body.error.code]).toEqual([422, ErrorCode.FolderNotFound]);
    expect(await one(ctx, 'otel_logs')).toMatchObject({ status: 'off', config: { folder: '' } });
    const none = await connect(ctx, {});
    expect(none.status).toBe(400);
  });

  it('reads down with the reason when the folder goes missing or cannot be read, and connected again when it is back', async () => {
    const ctx = await start();
    const logs = await folder();
    await connect(ctx, { folder: logs });
    await rm(logs, { recursive: true });
    expect((await api(ctx.daemon).post('/connectors/otel_logs/checks')).body.data).toMatchObject({
      status: 'fail',
      status_detail: 'Folder not found',
    });
    await mkdir(logs);
    // chmod takes no read access away on Windows, where only an ACL refuses a read.
    if (process.platform !== 'win32') {
      await chmod(logs, 0o000);
      try {
        expect((await api(ctx.daemon).post('/connectors/otel_logs/checks')).body.data).toMatchObject({
          status: 'fail',
          status_detail: 'Folder not readable',
        });
      } finally {
        await chmod(logs, 0o755);
      }
    }
    expect((await api(ctx.daemon).post('/connectors/otel_logs/checks')).body.data).toMatchObject({
      status: 'ok',
      status_detail: null,
    });
  });

  it('leaves the folder and its files alone when it is disconnected', async () => {
    const ctx = await start();
    const logs = await folder();
    const file = path.join(logs, 'logs.jsonl');
    await writeFile(file, '{}\n');
    await connect(ctx, { folder: logs });
    const off = await api(ctx.daemon).delete('/connectors/otel_logs/credentials');
    expect(off.body.data).toMatchObject({ status: 'off' });
    expect(await readFile(file, 'utf8')).toBe('{}\n');
  });
});

/** The `cloudwatch` server earlier releases registered for CloudWatch logs, as a Claude config holds it. */
const EARLIER_CLOUDWATCH = {
  type: 'stdio',
  command: 'env',
  args: [
    'AWS_PROFILE=ops',
    'AWS_REGION=us-east-1',
    'FASTMCP_LOG_LEVEL=ERROR',
    'uvx',
    'awslabs.cloudwatch-mcp-server@latest',
  ],
  env: {},
};

/** The `cloudwatch` entry of each folder's Claude config; undefined where there is none. */
const cloudWatchIn = (dirs: string[]) =>
  dirs.map((dir) => {
    const file = path.join(dir, '.claude.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.cloudwatch : undefined;
  });

/** Writes the server an earlier release registered into each folder's Claude config. */
function registerEarlierCloudWatch(dirs: string[]): void {
  for (const dir of dirs) {
    const file = path.join(dir, '.claude.json');
    const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    config.mcpServers = { ...config.mcpServers, cloudwatch: EARLIER_CLOUDWATCH };
    writeFileSync(file, JSON.stringify(config));
  }
}

describe('CloudWatch logs Connector', () => {
  const GROUPS = [
    { name: '/ecs/shop-api', service: 'shop-api', env: 'prod' },
    { name: '/ecs/billing-api', service: 'billing-api', env: 'staging' },
  ];
  const connect = (ctx: Ctx, body: Record<string, unknown>) =>
    api(ctx.daemon).post('/connectors/cloudwatch_logs/connect', body);
  const signedIn = (ctx: Ctx, profile = 'ops') => {
    ctx.tools.awsSignedInProfiles.add(profile);
    ctx.tools.awsGroups = ['/ecs/shop-api', '/ecs/billing-api', '/ecs/worker'];
  };
  const registered = (ctx: Ctx) => cloudWatchIn(ctx.dirs);

  it('is listed last, off, with an empty profile and region, no groups, and no AWS key', async () => {
    const ctx = await start();
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({
      name: 'CloudWatch logs',
      via: 'aws CLI',
      status: 'off',
      sign_in: null,
      config: {
        profile: '',
        region: '',
        log_groups: [],
        environments: ['prod'],
        daily_scan_time: '09:00',
        default_interval: '24h',
        rapid_errors_per_10m: 100,
        failing_errors_per_hour: 5,
        ignore: [],
        reports_folder: 'reports',
      },
    });
  });

  it('connects at once to a signed-in profile and registers no MCP server', async () => {
    const ctx = await start();
    signedIn(ctx);
    expect((await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: GROUPS })).status).toBe(202);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({
      status: 'ok',
      status_detail: null,
      account_label: 'ops',
      sign_in: null,
      config: { profile: 'ops', region: 'us-east-1', log_groups: GROUPS },
    });
    expect(registered(ctx)).toEqual(ctx.dirs.map(() => undefined));
    expect(await mcpServer(ctx, 'cloudwatch')).toBeUndefined();
    // A profile name is no secret: nothing goes to the Keychain.
    expect(ctx.keychain.values.size).toBe(0);
  });

  it('stops and names the missing tool and its install command when aws is not on the PATH, and needs no uvx', async () => {
    const ctx = await start();
    signedIn(ctx);
    const body = { profile: 'ops', region: 'us-east-1', log_groups: GROUPS };
    ctx.tools.missing = new Set(['aws']);
    const noAws = await connect(ctx, body);
    expect([noAws.status, noAws.body.error.code]).toEqual([422, ErrorCode.ToolMissing]);
    expect(noAws.body.error.message).toContain('aws');
    expect(noAws.body.error.message).toContain('brew install awscli');
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'off', config: { profile: '', log_groups: [] } });
    expect(ctx.tools.brewed).toEqual([]);
    ctx.tools.missing = new Set(['uvx']);
    expect((await connect(ctx, body)).status).toBe(202);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'ok', config: { profile: 'ops' } });
  });

  it('refuses two picked groups with one Service name and env, and a group the account does not have, and stores nothing', async () => {
    const ctx = await start();
    signedIn(ctx);
    const twice = await connect(ctx, {
      profile: 'ops',
      region: 'us-east-1',
      log_groups: [GROUPS[0], { name: '/ecs/shop-api-2', service: 'shop-api', env: 'prod' }],
    });
    expect([twice.status, twice.body.error.code]).toEqual([422, ErrorCode.DuplicateService]);
    // The same name in another env is a second Service.
    const other = await api(ctx.daemon).patch('/connectors/cloudwatch_logs', {
      config: { log_groups: [GROUPS[0], { name: '/ecs/shop-api-2', service: 'shop-api', env: 'staging' }] },
    });
    expect(other.status).toBe(200);
    const patched = await api(ctx.daemon).patch('/connectors/cloudwatch_logs', {
      config: { log_groups: [GROUPS[0], { name: '/ecs/shop-api-2', service: 'shop-api', env: 'prod' }] },
    });
    expect([patched.status, patched.body.error.code]).toEqual([422, ErrorCode.DuplicateService]);

    const missing = await connect(ctx, {
      profile: 'ops',
      region: 'us-east-1',
      log_groups: [{ name: '/ecs/gone', service: 'gone', env: 'prod' }],
    });
    expect([missing.status, missing.body.error.code]).toEqual([422, ErrorCode.LogGroupNotFound]);
    expect(missing.body.error.message).toContain('/ecs/gone');
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'off', config: { profile: '' } });
    expect(registered(ctx).every((entry) => entry === undefined)).toBe(true);
  });

  it('reads connected when the profile answers, and needs auth for any failure, with the command to run', async () => {
    const ctx = await start();
    signedIn(ctx);
    await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: GROUPS });
    const check = async () => (await api(ctx.daemon).post('/connectors/cloudwatch_logs/checks')).body.data;
    expect(await check()).toMatchObject({ status: 'ok', account_label: 'ops' });
    ctx.tools.awsSignedInProfiles.clear();
    expect(await check()).toMatchObject({
      status: 'auth',
      status_detail: 'AWS profile ops is signed out. Connect to sign in again.',
    });
    ctx.tools.awsSsoProfiles.add('ops');
    expect(await check()).toMatchObject({
      status: 'auth',
      status_detail: 'The AWS session for ops has expired. Connect to sign in again.',
    });
    ctx.tools.missing = new Set(['aws']);
    expect(await check()).toMatchObject({
      status: 'fail',
      status_detail: expect.stringContaining('aws is not installed'),
    });
  });

  it('signs an Identity Center profile in with aws sso login, offers Cancel while it waits, and connects after with no MCP server', async () => {
    const ctx = await start();
    ctx.tools.awsSsoProfiles.add('ops');
    ctx.tools.awsGroups = ['/ecs/shop-api'];
    ctx.tools.next = 'hang';
    const body = { profile: 'ops', region: 'us-east-1', log_groups: [GROUPS[0]] };
    expect((await connect(ctx, body)).status).toBe(202);
    await until(
      () => one(ctx, 'cloudwatch_logs'),
      (row) => row.sign_in !== null,
      'the waiting sign-in',
    );
    expect(ctx.tools.awsLogins).toEqual(['ops']);
    expect(ctx.tools.awsLoginKinds).toEqual(['sso']);
    // A second Connect during the wait changes nothing.
    expect((await connect(ctx, body)).status).toBe(202);
    expect(ctx.tools.awsLogins).toEqual(['ops']);
    // Cancel leaves the Connector as it was before Connect, with the choices kept.
    const cancelled = await api(ctx.daemon).delete('/connectors/cloudwatch_logs/sign-in');
    expect(cancelled.body.data).toMatchObject({ status: 'off', sign_in: null, config: { profile: 'ops' } });

    ctx.tools.next = 'ok';
    await connect(ctx, body);
    await until(
      () => one(ctx, 'cloudwatch_logs'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    expect(registered(ctx)).toEqual(ctx.dirs.map(() => undefined));
  });

  it('signs a profile with no Identity Center session in with aws login, in the region chosen, and connects after with no MCP server', async () => {
    const ctx = await start();
    ctx.tools.awsGroups = ['/ecs/shop-api'];
    expect((await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: [GROUPS[0]] })).status).toBe(202);
    await until(
      () => one(ctx, 'cloudwatch_logs'),
      (row) => row.status === 'ok' && row.sign_in === null,
      'the sign-in',
    );
    expect(ctx.tools.awsLogins).toEqual(['ops']);
    expect(ctx.tools.awsLoginKinds).toEqual(['console']);
    expect(ctx.tools.awsLoginRegions).toEqual(['us-east-1']);
    expect(registered(ctx)).toEqual(ctx.dirs.map(() => undefined));
  });

  it('stops Connect and names the version and the update command when the AWS CLI is too old for aws login, starting nothing', async () => {
    const ctx = await start();
    ctx.tools.awsCliVersion = '2.31.9';
    const refused = await connect(ctx, { profile: 'ops', region: 'us-east-1' });
    expect([refused.status, refused.body.error.code]).toEqual([409, ErrorCode.InvalidState]);
    expect(refused.body.error.message).toContain('2.31.9');
    expect(refused.body.error.message).toContain('brew upgrade awscli');
    expect(ctx.tools.awsLogins).toEqual([]);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'off', sign_in: null });
    // An Identity Center profile signs in with aws sso login, which an old CLI has.
    ctx.tools.awsSsoProfiles.add('ops');
    expect((await connect(ctx, { profile: 'ops', region: 'us-east-1' })).status).toBe(202);
    await until(
      () => ctx.tools.awsLogins.length,
      (count) => count === 1,
      'aws sso login',
    );
  });

  it('creates the default profile through the sign-in when none exists, and takes the region of the profile chosen', async () => {
    const ctx = await start();
    ctx.tools.awsGroups = [];
    expect((await connect(ctx, { region: 'eu-west-1' })).status).toBe(202);
    await until(
      () => one(ctx, 'cloudwatch_logs'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(ctx.tools.awsLogins).toEqual(['default']);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ config: { profile: 'default', region: 'eu-west-1' } });

    const other = await start();
    other.tools.awsConfigured = [{ name: 'ops', region: 'ap-south-1' }];
    expect((await connect(other, { profile: 'ops' })).status).toBe(202);
    await until(
      () => one(other, 'cloudwatch_logs'),
      (row) => row.status === 'ok',
      'the sign-in',
    );
    expect(await one(other, 'cloudwatch_logs')).toMatchObject({ config: { profile: 'ops', region: 'ap-south-1' } });
    const noRegion = await start();
    const refused = await connect(noRegion, { profile: 'ops' });
    expect(refused.status).toBe(400);
  });

  it('lists the AWS profiles on this Mac with their regions, and says when aws is missing', async () => {
    const ctx = await start();
    ctx.tools.awsConfigured = [
      { name: 'default', region: null },
      { name: 'ops', region: 'us-east-1' },
    ];
    const listed = await api(ctx.daemon).get('/connectors/cloudwatch_logs/profiles');
    expect(listed.body).toEqual({
      data: [
        { name: 'default', region: null },
        { name: 'ops', region: 'us-east-1' },
      ],
      meta: { next_cursor: null },
    });
    ctx.tools.missing = new Set(['aws']);
    const missing = await api(ctx.daemon).get('/connectors/cloudwatch_logs/profiles');
    expect([missing.status, missing.body.error.code]).toEqual([422, ErrorCode.ToolMissing]);
  });

  it('reads down with the reason when a picked group is gone after the sign-in', async () => {
    const ctx = await start();
    ctx.tools.awsSsoProfiles.add('ops');
    ctx.tools.awsGroups = [];
    await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: [GROUPS[0]] });
    await until(
      () => one(ctx, 'cloudwatch_logs'),
      (row) => row.status === 'fail',
      'the failure',
    );
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({
      status_detail: expect.stringContaining('/ecs/shop-api'),
    });
  });

  it('checks the new profile when the profile or region changes, and registers no server', async () => {
    const ctx = await start();
    signedIn(ctx);
    signedIn(ctx, 'audit');
    await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: [GROUPS[0]] });
    const changed = await api(ctx.daemon).patch('/connectors/cloudwatch_logs', { config: { profile: 'audit' } });
    expect(changed.status).toBe(200);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'ok', account_label: 'audit' });
    ctx.tools.awsSignedInProfiles.delete('audit');
    await api(ctx.daemon).patch('/connectors/cloudwatch_logs', { config: { region: 'eu-west-1' } });
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'auth', config: { region: 'eu-west-1' } });
    expect(registered(ctx)).toEqual(ctx.dirs.map(() => undefined));
  });

  it('stores a changed profile while the Connector is not connected, and stays off', async () => {
    const ctx = await start();
    const changed = await api(ctx.daemon).patch('/connectors/cloudwatch_logs', {
      config: { profile: 'audit', region: 'eu-west-1' },
    });
    expect(changed.status).toBe(200);
    expect(await one(ctx, 'cloudwatch_logs')).toMatchObject({ status: 'off', config: { profile: 'audit' } });
  });

  it('connects beside an MCP server the operator registered as cloudwatch, and leaves it there through Disconnect', async () => {
    const ctx = await start();
    signedIn(ctx);
    const own = { name: 'cloudwatch', transport: 'stdio', target: 'node /opt/mine/cloudwatch.js', scope: 'user' };
    expect((await api(ctx.daemon).post('/mcp-servers', own)).status).toBe(201);
    expect((await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: [GROUPS[0]] })).status).toBe(202);
    expect((await one(ctx, 'cloudwatch_logs')).status).toBe('ok');
    for (const entry of registered(ctx)) expect(entry).toMatchObject(OWN_CLOUDWATCH);
    await api(ctx.daemon).delete('/connectors/cloudwatch_logs/credentials');
    await ctx.daemon.app.get(McpServersService).settled();
    for (const entry of registered(ctx)) expect(entry).toMatchObject(OWN_CLOUDWATCH);
  });

  it('leaves the profile, region and groups on Disconnect, and removes the server an earlier release registered', async () => {
    const ctx = await start();
    signedIn(ctx);
    await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: GROUPS });
    registerEarlierCloudWatch(ctx.dirs);
    const off = await api(ctx.daemon).delete('/connectors/cloudwatch_logs/credentials');
    expect(off.body.data).toMatchObject({
      status: 'off',
      config: { profile: 'ops', region: 'us-east-1', log_groups: GROUPS },
    });
    await ctx.daemon.app.get(McpServersService).settled();
    expect(registered(ctx)).toEqual(ctx.dirs.map(() => undefined));
    expect(await mcpServer(ctx, 'cloudwatch')).toBeUndefined();
    expect(ctx.tools.awsSignedInProfiles.has('ops')).toBe(true);
  });

  it('Delete clears the profile, region and groups and leaves the AWS profile signed in', async () => {
    const ctx = await start();
    signedIn(ctx);
    await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: GROUPS });
    registerEarlierCloudWatch(ctx.dirs);
    await deleted(ctx, ConnectorId.CloudWatchLogs, 'cloudwatch');
    expect(ctx.tools.awsSignedInProfiles.has('ops')).toBe(true);
  });

  describe('the log group list', () => {
    const groups = (ctx: Ctx, query = '') => api(ctx.daemon).get(`/connectors/cloudwatch_logs/log-groups${query}`);

    it('lists the groups of the profile and region the pane has typed, or the stored ones', async () => {
      const ctx = await start();
      signedIn(ctx);
      const typed = await groups(ctx, '?profile=ops&region=eu-west-1');
      expect(typed.status).toBe(200);
      expect(typed.body).toEqual({
        data: [{ name: '/ecs/shop-api' }, { name: '/ecs/billing-api' }, { name: '/ecs/worker' }],
        meta: { next_cursor: null },
      });
      expect(ctx.tools.awsListed).toEqual([{ profile: 'ops', region: 'eu-west-1' }]);
      await connect(ctx, { profile: 'ops', region: 'us-east-1', log_groups: [GROUPS[0]] });
      await groups(ctx);
      expect(ctx.tools.awsListed.at(-1)).toEqual({ profile: 'ops', region: 'us-east-1' });
    });

    it('fails upstream_failed when the profile is signed out, tool_missing without aws, and 400 without a profile', async () => {
      const ctx = await start();
      const out = await groups(ctx, '?profile=ops&region=us-east-1');
      expect([out.status, out.body.error.code]).toEqual([502, ErrorCode.UpstreamFailed]);
      ctx.tools.missing = new Set(['aws']);
      const none = await groups(ctx, '?profile=ops&region=us-east-1');
      expect([none.status, none.body.error.code]).toEqual([422, ErrorCode.ToolMissing]);
      ctx.tools.missing = new Set();
      expect((await groups(ctx)).status).toBe(400);
    });
  });
});

describe('Loki logs Connector', () => {
  const connect = (ctx: Ctx, body: Record<string, unknown> = {}) =>
    api(ctx.daemon).post('/connectors/loki_logs/connect', body);
  const status = (ctx: Ctx, want: string) =>
    until(
      () => one(ctx, 'loki_logs'),
      (row) => row.status === want && row.sign_in === null,
      `Loki logs to read ${want}`,
    );
  /** The Grafana sign-in page the pane shows, and the operator finishing it in the browser. */
  const page = async (ctx: Ctx): Promise<string> =>
    (
      (
        await until(
          () => one(ctx, 'loki_logs'),
          (row) => (row.sign_in as { url: string | null } | null)?.url != null,
          'the sign-in page',
        )
      ).sign_in as { url: string }
    ).url;
  const finish = async (ctx: Ctx) => ctx.grafana.visit(await page(ctx));
  const registered = (ctx: Ctx) =>
    ctx.dirs.flatMap((dir) => {
      const file = path.join(dir, '.claude.json');
      return existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcpServers ?? {}) : [];
    });
  /** Everything the daemon says or keeps outside the Keychain. */
  const everywhere = async (ctx: Ctx, events: WsEvent[]) =>
    JSON.stringify([
      await list(ctx),
      events,
      ctx.daemon.log,
      new Database(path.join(ctx.daemon.dataDir, 'state.db'), { readonly: true })
        .prepare('SELECT * FROM connectors')
        .all(),
    ]);

  it('is listed last but one, off, with its route, data source and setups in its config and no sign-in', async () => {
    const ctx = await start();
    expect(await one(ctx, 'loki_logs')).toMatchObject({
      name: 'Loki logs',
      via: 'Grafana Cloud MCP',
      status: 'off',
      sign_in: null,
      config: {
        route: 'grafana_cloud',
        datasource_uid: '',
        url: '',
        org_id: '',
        active_setup: 'prod',
        parked: { route: 'direct', url: 'http://localhost:3100', status: 'off', status_detail: null, checked_at: null },
        environments: ['prod'],
        daily_scan_time: '09:00',
        default_interval: '24h',
        rapid_errors_per_10m: 100,
        failing_errors_per_hour: 5,
        ignore: [],
        reports_folder: 'reports',
      },
    });
    expect(Object.keys((await one(ctx, 'loki_logs')).config as object).sort()).toEqual([
      'active_setup',
      'daily_scan_time',
      'datasource_uid',
      'default_interval',
      'environments',
      'failing_errors_per_hour',
      'ignore',
      'org_id',
      'parked',
      'rapid_errors_per_10m',
      'reports_folder',
      'route',
      'url',
    ]);
    expect(ctx.keychain.values.size).toBe(0);
  });

  it('signs in to Grafana Cloud through the daemon, shows the page, reads the one Loki data source, and registers Grafana’s server for the agent', async () => {
    const ctx = await start();
    expect((await connect(ctx)).status).toBe(202);
    const waiting = await page(ctx);
    expect((await one(ctx, 'loki_logs')).sign_in).toEqual({ code: null, url: waiting });
    expect(ctx.tools.opened).toEqual([waiting]);
    const redirect = new URL(new URL(waiting).searchParams.get('redirect_uri') as string);
    expect(redirect.hostname).toBe('127.0.0.1');
    // A request that does not carry the state is not the sign-in coming back.
    expect((await fetch(`${redirect}?code=forged&state=wrong`)).status).toBe(404);
    expect((await one(ctx, 'loki_logs')).sign_in).not.toBeNull();
    expect(await ctx.grafana.visit(waiting)).toBe(200);
    expect(await status(ctx, 'ok')).toMatchObject({
      status_detail: null,
      account_label: 'Loki (prod)',
      config: { datasource_uid: 'loki-main' },
    });
    // The listener ended with the callback.
    await expect(fetch(redirect)).rejects.toThrow();
    expect([...ctx.keychain.values.keys()]).toEqual(['connection:loki_logs_oauth']);
    expect(registered(ctx)).toContain('grafana');
    const server = await api(ctx.daemon).get('/mcp-servers');
    expect(server.body.data.find((one: Row) => one.name === 'grafana')).toMatchObject({
      transport: 'http',
      target: 'https://mcp.grafana.com/mcp',
    });
  });

  it('answers only the first valid callback: a replay of it is refused', async () => {
    const ctx = await start();
    await connect(ctx);
    const authorize = await fetch(await page(ctx), { redirect: 'manual' });
    const back = authorize.headers.get('location') as string;
    const answers = await Promise.all(
      [fetch(back), fetch(back)].map((one) =>
        one.then(
          (r) => r.status,
          () => 0,
        ),
      ),
    );
    expect(answers.filter((status) => status === 200)).toHaveLength(1);
    expect(await status(ctx, 'ok')).toMatchObject({ account_label: 'Loki (prod)' });
  });

  it('keeps the tokens only in the Keychain: in no response, event, log or database row', async () => {
    const ctx = await start();
    const { events, close } = await listen(ctx.daemon);
    await connect(ctx);
    await finish(ctx);
    await status(ctx, 'ok');
    await api(ctx.daemon).post('/connectors/loki_logs/checks');
    close();
    const tokens = [...ctx.grafana.accepted];
    expect(tokens.length).toBeGreaterThan(0);
    const saved = ctx.keychain.values.get('connection:loki_logs_oauth') as string;
    expect(saved).toContain(tokens[0]);
    const everything = await everywhere(ctx, events);
    for (const token of tokens) expect(everything).not.toContain(token);
    expect(everything).not.toMatch(/refresh-/);
  });

  it('asks which data source to read when the stack has several, finishes when one is picked, and keeps the pick for the next Connect', async () => {
    const ctx = await start();
    ctx.grafana.datasource('loki-eu', 'Loki (eu)').datasource('prom-main', 'Prometheus', 'prometheus');
    await connect(ctx);
    await finish(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({
      status_detail: 'Choose a Loki data source to finish connecting.',
      config: { datasource_uid: '' },
      pick: 'data_source',
    });
    const listed = await api(ctx.daemon).get('/connectors/loki_logs/datasources');
    expect(listed.body).toEqual({
      data: [
        { id: 'loki-main', name: 'Loki (prod)' },
        { id: 'loki-eu', name: 'Loki (eu)' },
      ],
      meta: { next_cursor: null },
    });
    const none = await connect(ctx);
    expect([none.status, none.body.error.code]).toEqual([409, ErrorCode.PickRequired]);
    const wrong = await connect(ctx, { datasource_uid: 'prom-main' });
    expect([wrong.status, wrong.body.error.code]).toEqual([422, ErrorCode.ValidationFailed]);
    const opened = ctx.tools.opened.length;
    expect((await connect(ctx, { datasource_uid: 'loki-eu' })).status).toBe(202);
    expect(await status(ctx, 'ok')).toMatchObject({
      account_label: 'Loki (eu)',
      config: { datasource_uid: 'loki-eu' },
    });
    // The pick used the sign-in already held: no second browser step.
    expect(ctx.tools.opened).toHaveLength(opened);

    await api(ctx.daemon).delete('/connectors/loki_logs/credentials');
    await connect(ctx);
    await finish(ctx);
    expect(await status(ctx, 'ok')).toMatchObject({
      account_label: 'Loki (eu)',
      config: { datasource_uid: 'loki-eu' },
    });
  });

  it('says so and stays needs auth when the stack has no Loki data source', async () => {
    const ctx = await start();
    ctx.grafana.datasources([]);
    await connect(ctx);
    await finish(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({
      status_detail: expect.stringContaining('no Loki data source'),
    });
  });

  it('refuses a pick and the picker list while the Connector is not signed in', async () => {
    const ctx = await start();
    const listed = await api(ctx.daemon).get('/connectors/loki_logs/datasources');
    expect([listed.status, listed.body.error.code]).toEqual([409, ErrorCode.InvalidState]);
    const picked = await connect(ctx, { datasource_uid: 'loki-main' });
    expect([picked.status, picked.body.error.code]).toEqual([409, ErrorCode.InvalidState]);
  });

  it('leaves a second Connect during the wait alone, and Cancel ends the wait and the listener, keeping the status it had', async () => {
    const ctx = await start();
    await connect(ctx);
    const waiting = await page(ctx);
    expect((await connect(ctx)).status).toBe(202);
    expect(ctx.tools.opened).toEqual([waiting]);
    expect((await one(ctx, 'loki_logs')).sign_in).toEqual({ code: null, url: waiting });
    const redirect = new URL(waiting).searchParams.get('redirect_uri') as string;
    const cancelled = await api(ctx.daemon).delete('/connectors/loki_logs/sign-in');
    expect(cancelled.body.data).toMatchObject({ status: 'off', sign_in: null });
    await expect(fetch(redirect)).rejects.toThrow();
    expect(ctx.keychain.values.size).toBe(0);
  });

  it('ends needs auth with the reason when the operator declines, and when the wait runs out', async () => {
    const ctx = await start({ signInMs: 300 });
    ctx.grafana.deny = true;
    await connect(ctx);
    await finish(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({ status_detail: 'Grafana did not sign you in' });
    ctx.grafana.deny = false;
    await connect(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({
      status_detail: 'Grafana sign-in did not finish within 5 minutes',
    });
    expect(ctx.keychain.values.size).toBe(0);
  });

  it('has no pick pending on a row that needs a sign-in: one migrated to auth with no data source, and one whose first Connect failed', async () => {
    const ctx = await start();
    ctx.daemon.app
      .get<Store>(STORE)
      .write((tx) =>
        tx
          .update(connectors)
          .set({ status: HealthStatus.Auth, statusDetail: 'Sign in again to use Grafana Cloud.' })
          .where(eq(connectors.id, ConnectorId.LokiLogs))
          .run(),
      );
    expect(await one(ctx, 'loki_logs')).toMatchObject({ status: 'auth', config: { datasource_uid: '' }, pick: null });
    ctx.grafana.deny = true;
    await connect(ctx);
    await finish(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({ pick: null });
  });

  it('keeps the note a self-hosted Loki was left with until Reconnect connects Grafana Cloud, history and settings kept', async () => {
    const ctx = await start();
    const note = 'Loki on Grafana Cloud only: the self-hosted URL is no longer read.';
    ctx.daemon.app
      .get<Store>(STORE)
      .write((tx) =>
        tx
          .update(connectors)
          .set({ status: HealthStatus.Auth, statusDetail: note })
          .where(eq(connectors.id, ConnectorId.LokiLogs))
          .run(),
      );
    const checked = (await api(ctx.daemon).post('/connectors/loki_logs/checks')).body.data;
    expect([checked.status, checked.status_detail]).toEqual(['auth', note]);
    await connect(ctx);
    await finish(ctx);
    expect(await status(ctx, 'ok')).toMatchObject({ status_detail: null, account_label: 'Loki (prod)' });
  });

  it('removes the console’s token and Grafana’s server on Disconnect, and keeps the data source for the next Connect', async () => {
    const ctx = await start();
    await connect(ctx);
    await finish(ctx);
    await status(ctx, 'ok');
    const off = await api(ctx.daemon).delete('/connectors/loki_logs/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', config: { datasource_uid: 'loki-main' } });
    expect(ctx.keychain.values.size).toBe(0);
    await ctx.daemon.app.get(McpServersService).settled();
    expect(registered(ctx)).not.toContain('grafana');
  });

  it("Delete removes Grafana's server, the console's sign-in and both setups' tokens, and both setups' settings", async () => {
    const ctx = await start();
    await connect(ctx);
    await finish(ctx);
    await status(ctx, 'ok');
    await api(ctx.daemon).patch('/connectors/loki_logs', {
      config: { parked: { url: 'http://localhost:3100', org_id: 'local-tenant' } },
    });
    ctx.keychain.values.set('connection:loki_logs_token_local', 'local-token-marker');
    ctx.keychain.values.set('connection:loki_logs_token_prod', 'prod-token-marker');
    expect(ctx.keychain.values.has('connection:loki_logs_oauth')).toBe(true);
    await deleted(ctx, ConnectorId.LokiLogs, 'grafana', ['local-token-marker', 'prod-token-marker']);
    expect([...ctx.keychain.values.keys()]).toEqual([]);
  });

  describe('the health check', () => {
    const check = async (ctx: Ctx) => (await api(ctx.daemon).post('/connectors/loki_logs/checks')).body.data;
    const connected = async () => {
      const ctx = await start();
      await connect(ctx);
      await finish(ctx);
      await status(ctx, 'ok');
      return ctx;
    };

    it('reads connected through the hosted server, with the data source’s name', async () => {
      const ctx = await connected();
      expect(await check(ctx)).toMatchObject({ status: 'ok', account_label: 'Loki (prod)' });
      expect(ctx.grafana.commands().at(-1)).toBe('list_datasources');
    });

    it('refreshes an expired access token itself and keeps the new tokens in the Keychain', async () => {
      const ctx = await connected();
      const before = ctx.keychain.values.get('connection:loki_logs_oauth');
      ctx.grafana.expireAccessTokens();
      expect(await check(ctx)).toMatchObject({ status: 'ok' });
      expect(ctx.keychain.values.get('connection:loki_logs_oauth')).not.toBe(before);
    });

    it('reads needs auth when the sign-in is refused and cannot be refreshed', async () => {
      const ctx = await connected();
      ctx.grafana.expireAccessTokens();
      ctx.grafana.revokeRefreshTokens();
      expect(await check(ctx)).toMatchObject({ status: 'auth' });
      ctx.keychain.values.clear();
      expect(await check(ctx)).toMatchObject({ status: 'auth', status_detail: 'Sign in again to use Grafana Cloud.' });
    });

    it('reads down with the reason when the server does not answer, and failed with its message for an unknown tool', async () => {
      const ctx = await connected();
      ctx.grafana.behave('unreachable');
      expect(await check(ctx)).toMatchObject({
        status: 'fail',
        status_detail: expect.stringContaining('Could not reach'),
      });
      ctx.grafana.behave('unknownTool');
      const odd = await check(ctx);
      expect(odd.status).toBe('fail');
      expect(odd.status_detail).toMatch(/list_datasources|unknown tool|not found/i);
    });

    it('reads down when the picked data source is gone from the stack', async () => {
      const ctx = await connected();
      ctx.grafana.datasources([{ uid: 'other', name: 'Other', type: 'loki' }]);
      expect(await check(ctx)).toMatchObject({
        status: 'fail',
        status_detail: expect.stringContaining('not in this Grafana stack'),
      });
    });
  });
});

describe('New Relic logs Connector', () => {
  const connect = (ctx: Ctx, body: Record<string, unknown> = {}) =>
    api(ctx.daemon).post('/connectors/new_relic_logs/connect', body);
  const status = (ctx: Ctx, want: string) =>
    until(
      () => one(ctx, 'new_relic_logs'),
      (row) => row.status === want && row.sign_in === null,
      `New Relic logs to read ${want}`,
    );
  const TOKEN = 'nr-token-example';
  /** Claude Code's MCP sign-in for the server needs the operator; the stand-in finishes it as `claude mcp login` does. */
  const needsSignIn = (ctx: Ctx) => {
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'newrelic', { status: 'needs-auth' });
    ctx.newrelic.grant(TOKEN);
    ctx.claude.hold('newrelic', TOKEN);
  };
  const registeredServer = (ctx: Ctx): ({ type: string; url: string } | undefined)[] =>
    ctx.dirs.map((dir) => {
      const file = path.join(dir, '.claude.json');
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.newrelic : undefined;
    });

  it('is listed last of the log sources, off, with only the Region, the route and the account in its config', async () => {
    const ctx = await start();
    expect(await one(ctx, 'new_relic_logs')).toMatchObject({
      name: 'New Relic logs',
      via: 'New Relic MCP',
      status: 'off',
      sign_in: null,
      config: { account_id: '', region: 'US', route: 'mcp', environments: ['prod'], daily_scan_time: '09:00' },
    });
    expect(Object.keys((await one(ctx, 'new_relic_logs')).config as object).sort()).toEqual([
      'account_id',
      'daily_scan_time',
      'default_interval',
      'environments',
      'failing_errors_per_hour',
      'ignore',
      'rapid_errors_per_10m',
      'region',
      'reports_folder',
      'route',
    ]);
    expect((await list(ctx)).at(-15)?.id).toBe('new_relic_logs');
  });

  it('signs in through Claude Code with the Region’s address, reads the one account, and never signs in itself', async () => {
    const ctx = await start();
    needsSignIn(ctx);
    expect((await connect(ctx, { region: 'EU' })).status).toBe(202);
    expect(await status(ctx, 'ok')).toMatchObject({
      status_detail: null,
      account_label: 'Example Prod (1234567)',
      config: { account_id: '1234567', region: 'EU' },
    });
    for (const entry of registeredServer(ctx)) {
      expect(entry).toMatchObject({ type: 'http', url: 'https://mcp.eu.newrelic.com/mcp/' });
    }
    // Claude Code's browser step, only the active account's.
    const [active, other] = ctx.dirs as [string, string];
    expect(existsSync(path.join(active, 'fake-mcp-auth.json'))).toBe(true);
    expect(existsSync(path.join(other, 'fake-mcp-auth.json'))).toBe(false);
    // The console opened no page of its own and keeps nothing in the Keychain.
    expect(ctx.tools.opened).toEqual([]);
    expect(ctx.keychain.values.size).toBe(0);
    expect(ctx.claude.reads.length).toBeGreaterThan(0);
  });

  it('asks which account to read when the sign-in sees several, and finishes when one is picked', async () => {
    const ctx = await start();
    needsSignIn(ctx);
    ctx.newrelic.accounts([
      { id: 1234567, name: 'Example Prod' },
      { id: 7654321, name: 'Example Staging' },
    ]);
    await connect(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({
      status_detail: 'Choose a New Relic account to finish connecting.',
      config: { account_id: '' },
      pick: 'account',
    });
    const listed = await api(ctx.daemon).get('/connectors/new_relic_logs/accounts');
    expect(listed.body).toEqual({
      data: [
        { id: '1234567', name: 'Example Prod' },
        { id: '7654321', name: 'Example Staging' },
      ],
      meta: { next_cursor: null },
    });
    const none = await connect(ctx);
    expect([none.status, none.body.error.code]).toEqual([409, ErrorCode.PickRequired]);
    const wrong = await connect(ctx, { account_id: '999' });
    expect([wrong.status, wrong.body.error.code]).toEqual([422, ErrorCode.ValidationFailed]);
    expect((await connect(ctx, { account_id: '7654321' })).status).toBe(202);
    expect(await status(ctx, 'ok')).toMatchObject({
      account_label: 'Example Staging (7654321)',
      config: { account_id: '7654321' },
      pick: null,
    });
  });

  it('refuses a Region outside US, EU and JP, and registers the server again at the address of a new Region', async () => {
    const ctx = await start();
    needsSignIn(ctx);
    const refused = await connect(ctx, { region: 'AU' });
    expect([refused.status, refused.body.error.code]).toEqual([422, ErrorCode.ValidationFailed]);
    expect(registeredServer(ctx).every((entry) => entry === undefined)).toBe(true);
    await connect(ctx, { region: 'JP' });
    await status(ctx, 'ok');
    for (const entry of registeredServer(ctx)) expect(entry?.url).toBe('https://mcp.jp.newrelic.com/mcp/');
    await connect(ctx, { region: 'US' });
    await until(
      () => registeredServer(ctx),
      (entries) => entries.every((entry) => entry?.url === 'https://mcp.newrelic.com/mcp/'),
      'the server at the US address',
    );
  });

  it('reads needs auth when macOS refuses the read of Claude Code’s sign-in, or Claude Code holds none', async () => {
    const ctx = await start();
    needsSignIn(ctx);
    ctx.claude.refused = true;
    await connect(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({ status_detail: expect.stringContaining('macOS'), pick: null });
    expect(ctx.newrelic.calls()).toEqual([]);
  });

  it('removes the server on Disconnect and keeps the Region and the account for the next Connect', async () => {
    const ctx = await start();
    needsSignIn(ctx);
    await connect(ctx, { region: 'EU' });
    await status(ctx, 'ok');
    const off = await api(ctx.daemon).delete('/connectors/new_relic_logs/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', config: { region: 'EU', account_id: '1234567' } });
    await ctx.daemon.app.get(McpServersService).settled();
    expect(registeredServer(ctx).every((entry) => entry === undefined)).toBe(true);
  });

  describe('the health check', () => {
    const check = async (ctx: Ctx) => (await api(ctx.daemon).post('/connectors/new_relic_logs/checks')).body.data;
    const connected = async () => {
      const ctx = await start();
      needsSignIn(ctx);
      await connect(ctx);
      await status(ctx, 'ok');
      return ctx;
    };

    it('reads connected through the hosted server, with the account', async () => {
      const ctx = await connected();
      expect(await check(ctx)).toMatchObject({ status: 'ok', account_label: 'Example Prod (1234567)' });
    });

    it('asks Claude Code to reconnect the one server when the token ended, reads again, and reads needs auth when that fails too', async () => {
      const ctx = await connected();
      ctx.claude.hold('newrelic', 'ended-token', Date.now() - 1_000);
      ctx.probe.afterProbe = () => ctx.claude.hold('newrelic', TOKEN);
      expect(await check(ctx)).toMatchObject({ status: 'ok' });
      expect(ctx.probe.ones + ctx.probe.runs).toBeGreaterThan(0);
      ctx.probe.afterProbe = null;
      ctx.claude.hold('newrelic', 'ended-token', Date.now() - 1_000);
      expect(await check(ctx)).toMatchObject({ status: 'auth' });
    });

    it('reads down with the reason when the server does not answer, and failed with its message for an unknown tool', async () => {
      const ctx = await connected();
      ctx.newrelic.behave('unreachable');
      expect(await check(ctx)).toMatchObject({
        status: 'fail',
        status_detail: expect.stringContaining('Could not reach'),
      });
      ctx.newrelic.behave('unknownTool');
      const odd = await check(ctx);
      expect(odd.status).toBe('fail');
      expect(odd.status_detail).toMatch(/list_available_new_relic_accounts|unknown tool|not found/i);
    });

    it('reads down when the sign-in cannot read the account any more', async () => {
      const ctx = await connected();
      ctx.newrelic.accounts([{ id: 7654321, name: 'Other' }]);
      expect(await check(ctx)).toMatchObject({ status: 'fail', status_detail: expect.stringContaining('cannot read') });
    });
  });
});

describe('New Relic logs Connector with a User API key', () => {
  const KEY = 'NRAK-EXAMPLEKEY0123456789';
  const KEYCHAIN_ITEM = 'connection:new_relic_logs';
  const connect = (ctx: Ctx, body: Record<string, unknown> = {}) =>
    api(ctx.daemon).post('/connectors/new_relic_logs/connect', body);
  const withKey = (ctx: Ctx, body: Record<string, unknown> = {}) => connect(ctx, { api_key: KEY, ...body });
  const status = (ctx: Ctx, want: string) =>
    until(
      () => one(ctx, 'new_relic_logs'),
      (row) => row.status === want && row.sign_in === null,
      `New Relic logs to read ${want}`,
    );
  const check = async (ctx: Ctx) => (await api(ctx.daemon).post('/connectors/new_relic_logs/checks')).body.data;
  const registered = (ctx: Ctx) =>
    ctx.dirs.map((dir) => {
      const file = path.join(dir, '.claude.json');
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers?.newrelic : undefined;
    });
  /** The pane has no way to see the key again: nothing the daemon sends holds it. */
  const nothingHoldsTheKey = async (ctx: Ctx, ...answers: unknown[]) => {
    for (const answer of [...answers, await list(ctx)]) expect(JSON.stringify(answer)).not.toContain(KEY);
  };
  const TOKEN = 'nr-token-example';
  const signedInByMcp = (ctx: Ctx) => {
    for (const dir of ctx.dirs) ctx.probe.set(dir, 'newrelic', { status: 'needs-auth' });
    ctx.newrelic.grant(TOKEN);
    ctx.claude.hold('newrelic', TOKEN);
  };

  it('validates the key with the account list, keeps it in the Keychain, reads the one account, and touches neither Claude Code nor a browser', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    const sent = await withKey(ctx, { region: 'EU' });
    expect(sent.status).toBe(202);
    expect(await status(ctx, 'ok')).toMatchObject({
      via: 'New Relic API',
      account_label: 'Example Prod (1234567)',
      config: { account_id: '1234567', region: 'EU', route: 'key' },
    });
    expect(ctx.keychain.values.get(KEYCHAIN_ITEM)).toBe(KEY);
    // A User key goes in New Relic's header, to its API only.
    expect(ctx.nerdgraph.calls().map((call) => [call.key, call.path])).toEqual([[KEY, '/graphql']]);
    expect(registered(ctx).every((entry) => entry === undefined)).toBe(true);
    expect(ctx.claude.reads).toEqual([]);
    expect(ctx.tools.opened).toEqual([]);
    expect(ctx.newrelic.calls()).toEqual([]);
    await nothingHoldsTheKey(ctx, sent.body);
  });

  it('refuses a key New Relic rejects with its reason, and stores and changes nothing', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant('NRAK-ANOTHER');
    const refused = await withKey(ctx);
    expect([refused.status, refused.body.error.code]).toEqual([422, ErrorCode.ValidationFailed]);
    expect(refused.body.error.message).toMatch(/New Relic refused the User API key/);
    expect(JSON.stringify(refused.body)).not.toContain(KEY);
    expect(ctx.keychain.values.has(KEYCHAIN_ITEM)).toBe(false);
    expect(await one(ctx, 'new_relic_logs')).toMatchObject({ status: 'off', config: { route: 'mcp' } });
  });

  it('refuses a Region outside US, EU and JP before any request leaves, and an empty key', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    const region = await withKey(ctx, { region: 'evil.example.com' });
    expect([region.status, region.body.error.code]).toEqual([422, ErrorCode.ValidationFailed]);
    expect((await withKey(ctx, { api_key: '  ' })).status).toBe(400);
    expect(ctx.nerdgraph.calls()).toEqual([]);
  });

  it('maps a throttled API to rate_limited and a failing one to upstream_failed, never with the key', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    ctx.nerdgraph.behave('throttle');
    const throttled = await withKey(ctx);
    expect([throttled.status, throttled.body.error.code]).toEqual([429, ErrorCode.RateLimited]);
    ctx.nerdgraph.behave('leakyError');
    const leaky = await withKey(ctx);
    expect([leaky.status, leaky.body.error.code]).toEqual([502, ErrorCode.UpstreamFailed]);
    expect(leaky.body.error.message).toContain('Bad request from [key]');
    ctx.nerdgraph.behave('unreadable');
    expect((await withKey(ctx)).body.error.code).toBe(ErrorCode.UpstreamFailed);
    await nothingHoldsTheKey(ctx, throttled.body, leaky.body);
    expect(ctx.keychain.values.has(KEYCHAIN_ITEM)).toBe(false);
  });

  it('asks which account to read when the key sees several, lists them with the key, and finishes when one is picked', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY).accounts([
      { id: 1234567, name: 'Example Prod' },
      { id: 7654321, name: 'Example Staging' },
    ]);
    await withKey(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({
      status_detail: 'Choose a New Relic account to finish connecting.',
      pick: 'account',
      config: { account_id: '', route: 'key' },
    });
    const listed = await api(ctx.daemon).get('/connectors/new_relic_logs/accounts');
    expect(listed.body.data).toEqual([
      { id: '1234567', name: 'Example Prod' },
      { id: '7654321', name: 'Example Staging' },
    ]);
    const wrong = await connect(ctx, { account_id: '999' });
    expect([wrong.status, wrong.body.error.code]).toEqual([422, ErrorCode.ValidationFailed]);
    expect((await connect(ctx, { account_id: '7654321' })).status).toBe(202);
    expect(await status(ctx, 'ok')).toMatchObject({
      account_label: 'Example Staging (7654321)',
      config: { account_id: '7654321', route: 'key' },
      pick: null,
    });
    expect(ctx.keychain.values.get(KEYCHAIN_ITEM)).toBe(KEY);
    expect(ctx.claude.reads).toEqual([]);
  });

  it('reads a key that can read no account as needs auth with a reason', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY).accounts([]);
    await withKey(ctx);
    expect(await status(ctx, 'auth')).toMatchObject({ status_detail: expect.stringContaining('can read no account') });
  });

  describe('the health check', () => {
    const connected = async () => {
      const ctx = await start();
      ctx.nerdgraph.grant(KEY);
      await withKey(ctx);
      await status(ctx, 'ok');
      return ctx;
    };

    it('reads connected through the API, with the account', async () => {
      const ctx = await connected();
      expect(await check(ctx)).toMatchObject({ status: 'ok', account_label: 'Example Prod (1234567)' });
    });

    it('reads needs auth when New Relic refuses the key now, or the Keychain item is gone', async () => {
      const ctx = await connected();
      ctx.nerdgraph.revokeKeys();
      expect(await check(ctx)).toMatchObject({ status: 'auth', status_detail: expect.stringContaining('refused') });
      ctx.nerdgraph.grant(KEY);
      expect(await check(ctx)).toMatchObject({ status: 'ok' });
      ctx.keychain.values.delete(KEYCHAIN_ITEM);
      expect(await check(ctx)).toMatchObject({ status: 'auth' });
    });

    it('reads down with the reason for a throttle or an error, with the key scrubbed from it', async () => {
      const ctx = await connected();
      ctx.nerdgraph.behave('throttle');
      expect(await check(ctx)).toMatchObject({ status: 'fail', status_detail: expect.stringContaining('rate limit') });
      ctx.nerdgraph.behave('leakyError');
      const leaky = await check(ctx);
      expect(leaky.status).toBe('fail');
      expect(leaky.status_detail).toContain('[key]');
      await nothingHoldsTheKey(ctx, leaky);
    });
  });

  it('replaces the MCP sign-in when a key connects, and the key when the MCP sign-in connects', async () => {
    const ctx = await start();
    signedInByMcp(ctx);
    await connect(ctx, {});
    await status(ctx, 'ok');
    expect(registered(ctx).some((entry) => entry !== undefined)).toBe(true);
    expect(ctx.keychain.values.has(KEYCHAIN_ITEM)).toBe(false);

    ctx.nerdgraph.grant(KEY);
    await withKey(ctx);
    await until(
      () => registered(ctx),
      (entries) => entries.every((entry) => entry === undefined),
      'the MCP server removed',
    );
    expect(await status(ctx, 'ok')).toMatchObject({ via: 'New Relic API', config: { route: 'key' } });
    expect(ctx.keychain.values.get(KEYCHAIN_ITEM)).toBe(KEY);

    await connect(ctx, {});
    await until(
      () => ctx.keychain.values.has(KEYCHAIN_ITEM),
      (held) => !held,
      'the key removed',
    );
    expect(await status(ctx, 'ok')).toMatchObject({ via: 'New Relic MCP', config: { route: 'mcp' } });
    expect(registered(ctx).some((entry) => entry !== undefined)).toBe(true);
  });

  it('keeps the key and the account when an MCP sign-in does not finish', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    await withKey(ctx);
    await status(ctx, 'ok');
    signedInByMcp(ctx);
    ctx.claude.refused = true;
    await connect(ctx, {});
    await status(ctx, 'auth');
    expect(ctx.keychain.values.get(KEYCHAIN_ITEM)).toBe(KEY);
    expect((await one(ctx, 'new_relic_logs')).config).toMatchObject({ route: 'key', account_id: '1234567' });
  });

  it('clears the Keychain key on Disconnect and keeps the Region and the account for the next Connect', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    await withKey(ctx, { region: 'JP' });
    await status(ctx, 'ok');
    const off = await api(ctx.daemon).delete('/connectors/new_relic_logs/credentials');
    expect(off.body.data).toMatchObject({
      status: 'off',
      config: { region: 'JP', account_id: '1234567', route: 'mcp' },
    });
    expect(ctx.keychain.values.has(KEYCHAIN_ITEM)).toBe(false);
  });

  it('Delete removes the key, and the Region, the account and the route go back to their defaults', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    await withKey(ctx, { region: 'JP' });
    await status(ctx, 'ok');
    await deleted(ctx, ConnectorId.NewRelicLogs, 'newrelic', [KEY]);
    expect(ctx.keychain.values.has(KEYCHAIN_ITEM)).toBe(false);
  });

  it('keeps the key across a daemon restart and reads through it', async () => {
    const ctx = await start();
    ctx.nerdgraph.grant(KEY);
    await withKey(ctx);
    await status(ctx, 'ok');
    const { dataDir, keychain } = { dataDir: ctx.daemon.dataDir, keychain: ctx.keychain };
    await ctx.daemon.stop();
    running.splice(running.indexOf(ctx.daemon), 1);
    const again = await startAgentDaemon({
      dataDir,
      keychain,
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
        ConnectorsModule.forRoot({
          tools: new FakeConnectorTools(),
          hosts: { newRelicApi: { US: ctx.nerdgraph.url } },
        }),
      ],
    });
    running.push(again);
    const checked = await api(again).post('/connectors/new_relic_logs/checks');
    expect(checked.body.data).toMatchObject({ status: 'ok', account_label: 'Example Prod (1234567)' });
  });
});

describe('first start after the typed forms', () => {
  it('deletes the old Loki Keychain item once, keeps the New Relic User API key, and does nothing when neither is there', async () => {
    const keychain = new FakeKeychain();
    keychain.values.set('connection:loki_logs', 'glc_example_secret');
    keychain.values.set('connection:new_relic_logs', 'NRAK-EXAMPLE');
    keychain.values.set('connection:datadog', 'kept');
    const ctx = await start({ keychain });
    expect([...ctx.keychain.values.keys()].sort()).toEqual(['connection:datadog', 'connection:new_relic_logs']);
    const dataDir = ctx.daemon.dataDir;
    await ctx.daemon.stop();
    running.splice(running.indexOf(ctx.daemon), 1);
    const again = await startAgentDaemon({
      dataDir,
      keychain,
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ],
    });
    running.push(again);
    expect([...keychain.values.keys()].sort()).toEqual(['connection:datadog', 'connection:new_relic_logs']);
  });
});

describe('first start after CloudWatch logs had its own MCP server', () => {
  /** Stops `ctx`'s daemon, runs `between`, and starts a daemon again on the same data folder. */
  async function restart(ctx: Ctx, between: () => void = () => {}): Promise<AgentDaemon> {
    const dataDir = ctx.daemon.dataDir;
    await ctx.daemon.stop();
    running.splice(running.indexOf(ctx.daemon), 1);
    between();
    const again = await startAgentDaemon({
      dataDir,
      keychain: ctx.keychain,
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ],
    });
    running.push(again);
    return again;
  }

  it('removes the cloudwatch server the console registered from every Claude account, and lists it nowhere', async () => {
    const ctx = await start();
    const again = await restart(ctx, () => registerEarlierCloudWatch(ctx.dirs));
    expect(cloudWatchIn(ctx.dirs)).toEqual(ctx.dirs.map(() => undefined));
    const listed = (await api(again).get('/mcp-servers')).body.data as Row[];
    expect(listed.find((server) => server.name === 'cloudwatch')).toBeUndefined();
  });

  it('leaves a server the operator added as cloudwatch with another command', async () => {
    const ctx = await start();
    const own = { name: 'cloudwatch', transport: 'stdio', target: 'node /opt/mine/cloudwatch.js', scope: 'user' };
    expect((await api(ctx.daemon).post('/mcp-servers', own)).status).toBe(201);
    await restart(ctx);
    for (const entry of cloudWatchIn(ctx.dirs)) expect(entry).toMatchObject(OWN_CLOUDWATCH);
  });
});
