import { randomBytes } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  CheckTarget,
  CONNECTOR_NAMES,
  CONNECTOR_SERVERS,
  type ConnectorId,
  type CreateMcpServer,
  createMcpServerSchema,
  ErrorCode,
  HealthStatus,
  isSecretReference,
  McpAuth,
  type McpOAuthClient,
  McpScope,
  type McpServer,
  type McpSignIn,
  McpTransport,
  type SignedInCheck,
  SignedInResult,
  SignInHolder,
  type UpdateMcpServer,
} from '@ops-console/shared';
import { and, eq } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { ConsoleRelay, HOME_ID, type HubMode } from '../accounts/console-relay';
import { CLAUDE_CLI, type ClaudeCli, type McpServerToAdd, type McpTarget } from '../claude-cli/claude-cli';
import { bounded } from '../common/bounded';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { withoutCmd } from '../common/platform';
import { StartupQueue } from '../common/startup-queue';
import { WsHub } from '../common/ws-hub';
import type { ClaudeCredentials } from '../connectors/claude-credentials';
import { HostedAuthError, type HostedOpen, HostedUnreachable, hostedMcp } from '../connectors/hosted-mcp';
import { disabledMcpServers, healthChecks, removedMcpServers } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN_HANDOVER, type KeychainHandoverTracker } from '../keychain/handover-state';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { ReposService } from '../repos/repos.service';
import { headerSecrets } from '../secrets/header-secrets';
import { rememberKeychainValue } from '../secrets/keychain-secrets';
import { storedText } from '../secrets/secret-references';
import { scrubValues } from '../secrets/secret-values';
import {
  configFile,
  type RegisteredServer,
  readEntry,
  readProject,
  readRawEntries,
  readRegistered,
  writeEntries,
  writeEntry,
  writeHeaders,
} from './claude-config';
import { joinCommand, splitCommand } from './command-line';
import { BRIDGE_ENV, bridgedServer, bridgeTarget } from './hosted-bridge';
import { RegistrationRefused } from './hosted-sign-in';
import { type HostedConfig, HostedSignIns, type IdentityReading } from './hosted-sign-ins';
import {
  argvKey,
  helperArgv,
  helperNamed,
  launcherArgv,
  parseEnv,
  SECRET_ENTRY,
  secretsKey,
  unwrapLauncher,
  withSecret,
} from './launcher';
import { onDemandPlaces, readStartList, writeStartList } from './on-demand';
import { PROBE, type Probe, type ProbedServer, RETRY_WAIT_MS } from './probe';
import type { SignInChecks } from './sign-in-checks';

/** Names of the servers that back a Connection. Settings › Connections owns them; the MCP list leaves them out. */
@Injectable()
export class ConnectionServers {
  private source: () => string[] = () => [];

  use(source: () => string[]): void {
    this.source = source;
  }

  names(): Set<string> {
    return new Set(this.source());
  }
}

export const MCP_CONFIG = Symbol('MCP_CONFIG');

export type McpConfig = {
  probe: Probe;
  /** The `ops-console` command a stdio server with env vars is registered through. */
  launcher: string;
  /** The Daemon sign-in for hosted servers; left out, each one signs in per Claude account through Claude Code. */
  hosted?: HostedConfig;
  /** Claude Code's own sign-ins, read for the Signed-in check of a per-account server; left out, the Probe speaks. */
  claudeCredentials?: ClaudeCredentials;
};

/** The active account's Probe is reused this long; a registration change asks again. */
const PROBE_TTL_MS = 5 * 60_000;
/** Another account's kept Probe is read again after this long; it is first read when the account becomes active. */
const OTHER_PROBE_TTL_MS = 10 * 60_000;
/** A Signed-in check is reused this long when the Integrations page opens; Connect, Reconnect and the health watch run a new one. */
const SIGNED_IN_TTL_MS = 2 * 60_000;
/** A Remove or registration still queued this long after a stop is left for the next start. */
const STOP_WAIT_MS = 5_000;
/** The setting that moves runs between the Console relay and CLIProxy: CLIProxy turned on or off. */
const HUB_SETTINGS = ['cliproxy'];

type Account = ReturnType<AccountsService['all']>[number];
/** How a read treats the kept Probes: `fresh` runs a new one and waits, `lazy` runs one in the background when due, `kept` runs none. */
type Read = 'fresh' | 'lazy' | 'kept';
/** `servers` is `null` when Claude Code did not answer. */
/** `asked` holds the names the config registered when the Probe ran, so a name Claude Code leaves out is not asked about again. */
type Probed = { servers: Map<string, ProbedServer> | null; at: number; asked: Set<string>; stale?: boolean };

@Injectable()
export class McpServersService implements OnApplicationBootstrap, OnModuleDestroy, SignInChecks {
  private readonly logger = new Logger('mcp');
  private readonly probes = new Map<string, Probed>();
  /** Probes under way, by account and folder. */
  private readonly probing = new Map<string, Promise<Probed>>();
  /**
   * Probes start every server in a config, many through `npx`: run side by side for each account, they slow each
   * other past the Probe's wait. They run one after another.
   */
  private probeTurn: Promise<unknown> = Promise.resolve();
  /** Env vars of launcher servers as the Keychain holds them, by server. */
  private readonly envs = new Map<string, Record<string, string>>();
  /** Servers a background Remove is taking out; they list as removed while their config still holds them. */
  private readonly leaving = new Set<string>();
  /** Background Removes, one after another. */
  private queue: Promise<void> = Promise.resolve();
  /**
   * Writes to the config files, one after another (`inTurn`): registrations, copies between folders and removals. Each
   * reads and writes a whole `.claude.json`, so two at once can overwrite each other and lose a server.
   */
  private registering: Promise<void> = Promise.resolve();
  /** Bumped when the config changes, so a Probe started before then is not kept. */
  private generation = 0;
  private readonly logins = new Set<AbortController>();
  /** Ends the Probes under way when the daemon stops. */
  private readonly stopping = new AbortController();
  /** The last Signed-in check of each server. */
  private readonly checks = new Map<string, SignedInCheck>();
  /** Signed-in checks under way, by server and the accounts they read. */
  private readonly checking = new Map<string, Promise<void>>();
  /** A per-account server's sign-in in each Claude account, by server and account id, as the last check read it. */
  private readonly accountReads = new Map<string, Map<string, boolean>>();
  /** The hub the readings were last made for; `null` before the first. */
  private hub: HubMode | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CLAUDE_CLI) private readonly claude: ClaudeCli,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(PROBE) private readonly probe: Probe,
    @Inject(MCP_CONFIG) private readonly config: McpConfig,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(ConnectionServers) private readonly connectionServers: ConnectionServers,
    @Inject(KEYCHAIN_HANDOVER) private readonly handover: KeychainHandoverTracker,
    @Inject(StartupQueue) private readonly startup: StartupQueue,
    @Inject(HostedSignIns) private readonly hosted: HostedSignIns,
    @Inject(WsHub) events: WsHub,
    @Optional() @Inject(ConsoleRelay) private readonly relay?: ConsoleRelay,
    @Optional() @Inject(ReposService) private readonly repos?: ReposService,
  ) {
    // The new account gets every server, and the per-account sign-ins are read again so their rows name it.
    accounts.onAccountReady((id) =>
      this.registerIn(id)
        .then(() => this.checkSignedInWhenDue())
        .catch((error) => this.logger.warn(`registering servers in a new account failed: ${error}`)),
    );
    events.tap((event) => {
      if (event.event !== 'settings.updated' || !event.data.keys.some((key) => HUB_SETTINGS.includes(key))) return;
      void this.hubChanged().catch((error) => this.logger.warn(`reading the servers for the new hub failed: ${error}`));
    });
  }

  /**
   * Starts the first Probe, so the list has a reading before Settings opens; it waits for the Keychain handover. Every
   * folder gets the servers it lacks first, so none reads missing in the folder runs use.
   */
  onApplicationBootstrap(): void {
    this.startup.add('bind launcher items to their commands', () =>
      this.bindLaunched().catch((error) => this.logger.warn(`binding launcher items failed: ${String(error)}`)),
    );
    this.startup.add('first Probe', async () => {
      await this.fill().catch((error) => this.logger.warn(`copying servers between folders failed: ${String(error)}`));
      this.hub = this.relay?.mode() ?? null;
      await this.servers().catch((error) => this.logger.warn(`first Probe failed: ${String(error)}`));
    });
  }

  /**
   * The hub runs sign in through changed: every folder gets the servers it lacks, the readings of the old hub's folder
   * stop speaking, the folder runs use now is read at once, and its sign-ins are checked again. Each server whose
   * reading moved sends `connection.checked`.
   */
  private async hubChanged(): Promise<void> {
    const mode = this.relay?.mode() ?? null;
    if (mode === this.hub) return;
    this.hub = mode;
    // A copy that fails leaves the folders as they were; the readings below still follow the hub.
    await this.fill().catch((error) => this.logger.warn(`copying servers between folders failed: ${String(error)}`));
    this.invalidate();
    const [active] = this.activeAccounts();
    if (active) {
      const local = await this.localDir();
      const names = (await readRegistered(active.configDir, local)).map((entry) => entry.name);
      await this.probeOf(active, local, names, 'fresh');
    }
    await this.checkSignedInWhenDue();
  }

  /**
   * An item stored before its values were bound to a command gets the command its server is registered with, so the
   * launcher keeps starting it.
   */
  private async bindLaunched(): Promise<void> {
    const done = new Set<string>();
    for (const entry of await this.registered()) {
      if (done.has(entry.name) || unwrapLauncher(this.config.launcher, entry.command, entry.args) === null) continue;
      done.add(entry.name);
      if ((await this.keychain.get(secretsKey(entry.name))) === null) continue;
      if ((await this.keychain.get(argvKey(entry.name))) !== null) continue;
      await this.keychain.set(argvKey(entry.name), JSON.stringify(entry.args.slice(3)));
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.abortInFlight();
    await bounded(this.settled(), STOP_WAIT_MS);
  }

  /** Ends the Probes, sign-ins and `claude` calls under way; the daemon is stopping. */
  abortInFlight(): void {
    this.stopping.abort();
    this.claude.stopAll();
    for (const login of this.logins) login.abort();
  }

  /** `probe: false` answers from the kept readings alone and starts none. */
  async list(
    options: { probe?: boolean } = {},
  ): Promise<{ data: McpServer[]; meta: { next_cursor: null; connection_server_count: number } }> {
    const hidden = this.connectionServers.names();
    const all = await this.servers(options.probe === false);
    return {
      data: all.filter((server) => !hidden.has(server.name)),
      meta: { next_cursor: null, connection_server_count: all.filter((server) => hidden.has(server.name)).length },
    };
  }

  async get(name: string): Promise<McpServer> {
    return this.require(await this.servers(), name);
  }

  async create(body: CreateMcpServer): Promise<McpServer> {
    this.assertNotConsole(body.transport, body.target, body.env);
    const repo = this.repoFor(body.scope, body.repo_id);
    const existing = await this.servers();
    if (existing.some((server) => server.name === body.name) || this.connectionNames().has(body.name)) {
      throw new ApiError(409, ErrorCode.Duplicate, `${body.name} is already used`);
    }
    await this.register(
      body.name,
      body.scope,
      body.transport,
      body.target,
      body.env ?? {},
      body.headers ?? {},
      null,
      repo,
    );
    return this.checkLater(body.name);
  }

  async update(name: string, body: UpdateMcpServer): Promise<McpServer> {
    const current = this.require(await this.servers(), name);
    this.assertNotConsole(body.transport ?? current.transport, body.target, body.env);
    if (body.start_with_session !== undefined) await this.setStartWithSession(current, body.start_with_session);
    if (body.enabled !== undefined) this.setEnabled(name, body.enabled);
    const changesConfig = [body.transport, body.target, body.scope, body.env, body.headers].some(
      (v) => v !== undefined,
    );
    if (!changesConfig) return this.get(name);

    const transport = body.transport ?? current.transport;
    if (body.transport !== undefined && body.transport !== current.transport && body.target === undefined) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'a new transport needs a new command or URL');
    }
    const moves = body.scope !== undefined && body.scope !== current.scope;
    if (moves && (body.scope === McpScope.Project || current.scope === McpScope.Project)) {
      throw new ApiError(
        400,
        ErrorCode.ValidationFailed,
        'a server cannot move to or from project scope; add it again',
      );
    }
    const scope = body.scope ?? current.scope;
    const repo = this.repoFor(scope, current.repo_id ?? undefined);
    const previous = await this.registrations(name);
    const first = previous[0]?.entry;
    const target = body.target ?? current.target;
    const env = transport === McpTransport.Stdio ? await this.mergedEnv(name, body.env ?? {}) : {};
    const headers = { ...(first?.headers ?? {}), ...nonBlank(body.headers ?? {}) };
    await this.register(
      name,
      scope,
      transport,
      target,
      env,
      transport === McpTransport.Stdio ? {} : headers,
      previous,
      repo,
    );
    return this.checkLater(name);
  }

  /**
   * Reconnect: registers the server in each folder that lacks it, the Claude Code home included whatever the hub, then
   * reads that one server in the active account.
   */
  async reconnect(name: string): Promise<McpServer> {
    const current = this.require(await this.servers(), name);
    if (!current.registered)
      throw new ApiError(409, ErrorCode.InvalidState, `${name} is removed; authenticate to add it again`);
    await this.fill(this.folders(), name);
    return this.checkLater(name);
  }

  /**
   * Starts the browser sign-in: the Daemon sign-in when the server lets the console register, else Claude Code's in
   * each account whose Probe reads `auth`. `connection.checked` reports the result.
   */
  async authenticate(name: string): Promise<void> {
    await this.authenticatePrepare(name);
    const target = await this.canHold(name);
    if (target && (await this.holdsWorking(name))) {
      void this.checkOne(name).catch(() => {});
      return;
    }
    const signIn = target
      ? this.inBackground((signal) => this.holdOrFallBack(name, target, signal, () => this.signInAccounts(name)))
      : this.signInAccounts(name).then((accounts) => this.signIn(name, accounts));
    void signIn.catch((error) => {
      this.logger.error(`checking ${name} after sign-in failed: ${String(error)}`);
    });
  }

  /**
   * Use for every account: moves a per-account server to the Daemon sign-in. `invalid_state` when the console cannot
   * hold its sign-in; otherwise the sign-in runs in the background and `connection.checked` reports it.
   */
  async share(name: string): Promise<void> {
    this.require(await this.servers(true), name);
    const target = await this.canHold(name);
    if (!target) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        this.hosted.refusal(name) ?? `${labelOf(name)} cannot be signed in once for every account`,
      );
    }
    void this.inBackground((signal) => this.holdOrFallBack(name, target, signal, async () => [])).catch((error) => {
      this.logger.warn(`signing in to ${name} for every account failed: ${String(error)}`);
    });
  }

  /**
   * Sign in for the other accounts: Claude Code's sign-in in each signed-in account the last check did not read signed
   * in, one after another. `connection.checked` reports each.
   */
  async signInOthers(name: string): Promise<void> {
    const server = this.require(await this.servers(true), name);
    if (server.sign_in?.holder !== SignInHolder.PerAccount) {
      throw new ApiError(409, ErrorCode.InvalidState, `${name} has no per-account sign-in`);
    }
    // Through the Console relay the one missing is the Claude Code home, named every account.
    const missing = this.accountList().filter(
      (account) => account.signedIn && server.sign_in?.accounts_missing.includes(account.label),
    );
    void this.signIn(name, missing).catch((error) => {
      this.logger.warn(`signing in to ${name} in the other accounts failed: ${String(error)}`);
    });
  }

  /** Runs `work` with a stop signal the daemon's shutdown also ends. */
  private async inBackground<T>(work: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): Promise<T> {
    const abort = new AbortController();
    const stop = () => abort.abort();
    outer?.addEventListener('abort', stop, { once: true });
    this.logins.add(abort);
    try {
      return await work(abort.signal);
    } finally {
      outer?.removeEventListener('abort', stop);
      this.logins.delete(abort);
    }
  }

  /**
   * A server added or edited from the API never runs the console's own command nor sets its env vars: the launcher would
   * hand that command the Keychain secrets of another server, such as a Hosted bridge's key.
   */
  private assertNotConsole(
    transport: McpTransport,
    target: string | undefined,
    env: Record<string, string> | undefined,
  ): void {
    if (Object.keys(env ?? {}).some((key) => key.startsWith('OPS_CONSOLE_'))) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'OPS_CONSOLE_ env vars belong to the console');
    }
    if (transport !== McpTransport.Stdio || target === undefined) return;
    const [command = ''] = splitCommand(target);
    if (command === this.config.launcher || /^ops-console(\.cmd)?$/i.test(path.basename(command))) {
      throw new ApiError(400, ErrorCode.ValidationFailed, "a server cannot run the console's own ops-console command");
    }
  }

  /**
   * The http or sse address of a server the console may sign in to itself: OAuth with no pinned client, the
   * Daemon sign-in configured, and no refusal kept. `null` for the rest.
   */
  private async canHold(name: string): Promise<{ transport: 'http' | 'sse'; url: string } | null> {
    if (!this.hosted.enabled || this.hosted.refusal(name) !== null) return null;
    const server = (await this.servers(true)).find((item) => item.name === name);
    if (!server?.registered || server.sign_in === null) return null;
    const entry = (await this.registrations(name))[0]?.entry;
    if (entry?.oauth) return null;
    return { transport: server.transport === McpTransport.Sse ? 'sse' : 'http', url: server.target };
  }

  /**
   * The Daemon sign-in, then the Hosted bridge in every account in place of the server. A server that turns the
   * console's client away is kept refused and signs in through Claude Code, in the accounts `fallBack` names; the
   * server is left as it was until a sign-in finishes.
   */
  private async holdOrFallBack(
    name: string,
    target: { transport: 'http' | 'sse'; url: string },
    signal: AbortSignal,
    fallBack: () => Promise<Account[]>,
    onUrl?: (url: string) => void,
  ): Promise<McpServer> {
    try {
      await this.hosted.of(name, labelOf(name)).signIn(
        signal,
        (url) => {
          onUrl?.(url);
          void this.hosted.openPage(url).catch(() => {
            // The Connector pane shows the page's link.
          });
        },
        target.url,
      );
    } catch (error) {
      if (!(error instanceof RegistrationRefused)) throw error;
      await this.unbridge(name, target);
      if (error.lasting) this.hosted.refuse(name, error.message);
      return this.signIn(name, await fallBack(), signal);
    }
    if (signal.aborted) return this.get(name);
    await this.registerBridge(name, target);
    this.checks.delete(name);
    this.accountReads.delete(name);
    return this.checkOne(name);
  }

  /**
   * Puts a bridged server back at its own address, as Claude Code signs in to it, and drops the Daemon sign-in: a
   * server that turned the console away is signed in per account from then on.
   */
  private async unbridge(name: string, target: { transport: 'http' | 'sse'; url: string }): Promise<void> {
    const previous = await this.registrations(name);
    if (previous.some((item) => this.bridgeOf(item.entry) !== null)) {
      const scope = previous[0]?.entry.scope === McpScope.Local ? McpScope.Local : McpScope.User;
      const transport = target.transport === 'sse' ? McpTransport.Sse : McpTransport.Http;
      await this.register(name, scope, transport, target.url, {}, {}, previous);
    }
    await this.hosted.forget(name);
    this.checks.delete(name);
  }

  /** Whether the server is on a Daemon sign-in the last reading does not say needs signing in again. */
  private async holdsWorking(name: string): Promise<boolean> {
    const server = (await this.servers(true)).find((item) => item.name === name);
    return (
      server?.sign_in?.holder === SignInHolder.Console &&
      server.status !== HealthStatus.Auth &&
      (await this.hosted.held(name))
    );
  }

  /** Registers the Hosted bridge for `target` in every account, in the scope the server had. */
  private async registerBridge(name: string, target: { transport: 'http' | 'sse'; url: string }): Promise<void> {
    const previous = await this.registrations(name);
    const held = await this.storedEnv(name);
    const env = {
      // The key the bridge proves itself with; a server already bridged keeps its own.
      [BRIDGE_ENV.key]: held[BRIDGE_ENV.key] ?? randomBytes(32).toString('base64url'),
      [BRIDGE_ENV.runtime]: path.join(this.dataDir, 'runtime.json'),
    };
    const scope = previous[0]?.entry.scope === McpScope.Local ? McpScope.Local : McpScope.User;
    await this.register(
      name,
      scope,
      McpTransport.Stdio,
      bridgeTarget(name, target.transport, target.url),
      env,
      {},
      previous.length > 0 ? previous : null,
    );
    this.registeredAgain(name);
  }

  /**
   * An access token for a Hosted bridge: `key` must be the one the launcher handed it. The daemon is the one writer of
   * the sign-in, so a bridge never refreshes; `refused` names the token the server just turned away.
   */
  async bridgeToken(name: string, key: string, url: string, refused?: string): Promise<string> {
    const bridged = (await this.registrations(name)).some((item) => this.bridgeOf(item.entry) !== null);
    if (!bridged || !HostedSignIns.sameKey(key, (await this.storedEnv(name))[BRIDGE_ENV.key])) {
      throw new ApiError(403, ErrorCode.Unauthorized, `${name} is not a bridge of this console`);
    }
    const signIn = this.hosted.of(name, labelOf(name));
    // A token goes only to the address it was signed in for, whatever a config file now names.
    if (!(await signIn.boundTo(url))) {
      throw new ApiError(403, ErrorCode.Unauthorized, `${name}'s sign-in is not for ${url}`);
    }
    try {
      return await signIn.accessToken(refused);
    } catch (error) {
      if (error instanceof HostedUnreachable) {
        throw new ApiError(502, ErrorCode.UpstreamFailed, `${labelOf(name)} ${error.message}`);
      }
      if (!(error instanceof HostedAuthError)) throw error;
      // A run found the sign-in gone before any check did: the row says so at once.
      this.keepCheck(name, { result: SignedInResult.NeedsSignIn, detail: error.message }, null);
      void this.answered(name).catch(() => {});
      throw new ApiError(409, ErrorCode.InvalidState, `${error.message}: sign in again in Ops Console`);
    }
  }

  /**
   * A session with hosted server `name` at `url` on the console's own Daemon sign-in, for the daemon's calls (the Issues
   * page's Jira and Shortcut); null when the console holds no sign-in made for that address. A token the server turns
   * away is refreshed once, here, as a bridge's would be.
   */
  async daemonSignedIn(name: string, url: string): Promise<HostedOpen | null> {
    if (!(await this.hosted.held(name))) return null;
    const signIn = this.hosted.of(name, labelOf(name));
    if (!(await signIn.boundTo(url))) return null;
    return async (use, signal) => {
      const first = await signIn.accessToken();
      try {
        return await hostedMcp(url, { bearer: first })(use, signal);
      } catch (error) {
        if (!(error instanceof HostedAuthError)) throw error;
        return hostedMcp(url, { bearer: await signIn.accessToken(first) })(use, signal);
      }
    };
  }

  /** The hosted server a registered entry bridges to; `null` for any other entry. */
  private bridgeOf(entry: RegisteredServer): { transport: 'http' | 'sse'; url: string } | null {
    const unwrapped = unwrapLauncher(this.config.launcher, entry.command, entry.args);
    return unwrapped && unwrapped.command === this.config.launcher ? bridgedServer(unwrapped.args) : null;
  }

  /**
   * Copies every server another folder registers into the account `id` when it lacks it: an account added after a
   * server, or signed in again, gets the servers and the Hosted bridges at once. Claude Code's own sign-ins stay per
   * account.
   */
  private async registerIn(id: string): Promise<void> {
    const account = this.folders().find((item) => item.id === id);
    if (account) await this.fill([account]);
  }

  /**
   * Copies into each of `targets` every server another folder registers under a name it lacks, or only `only`: the
   * Claude Code home and every Claude account then hold the same servers, so a change of hub or of account finds each
   * one there. A folder can lack one when it was registered under another hub, or when Claude Code rewrote the file
   * meanwhile. The copy is the entry as the first folder holding it wrote it, the active account's first; nothing a
   * folder holds is overwritten, and sign-ins stay where they were made. Left out: a server being removed, one the
   * operator removed, and a launcher entry whose Keychain item went with its server (a deleted Connection's). A removed
   * server only the home still holds is left from a Remove made before the home kept every server, and leaves the home.
   * A server some folders reach through its Hosted bridge and others at the same address directly is set the same in
   * all: the bridge while the console holds its sign-in, the address else.
   */
  private async fill(targets: Account[] = this.folders(), only?: string): Promise<void> {
    await this.homeReady();
    await this.inTurn(async () => {
      const local = await this.localDir();
      const sources = this.registrationOrder();
      const read = async (folder: Account) => ({
        entries: await readRegistered(folder.configDir, local),
        raw: await readRawEntries(folder.configDir, local),
      });
      const held = new Map(await Promise.all(sources.map(async (source) => [source.id, await read(source)] as const)));
      const holders = new Map<string, { folder: Account; entry: RegisteredServer }[]>();
      for (const source of sources) {
        for (const entry of held.get(source.id)?.entries ?? []) {
          if (only !== undefined && entry.name !== only) continue;
          holders.set(entry.name, [...(holders.get(entry.name) ?? []), { folder: source, entry }]);
        }
      }
      const removed = new Set(
        this.store.db
          .select()
          .from(removedMcpServers)
          .all()
          .map((row) => row.name),
      );
      const changes = new Map<string, { scope: McpScope; name: string; entry: unknown | null; keep?: boolean }[]>();
      const change = (
        folder: Account,
        item: { scope: McpScope; name: string; entry: unknown | null; keep?: boolean },
      ) => changes.set(folder.id, [...(changes.get(folder.id) ?? []), item]);
      const rawOf = (folder: Account, entry: RegisteredServer) =>
        held.get(folder.id)?.raw.find((item) => item.scope === entry.scope && item.name === entry.name)?.entry ?? null;

      for (const [name, all] of holders) {
        if (this.leaving.has(name)) continue;
        if (removed.has(name)) {
          for (const { folder, entry } of all) {
            if (all.every((one) => one.folder.id === HOME_ID) && targets.some((target) => target.id === HOME_ID))
              change(folder, { scope: entry.scope, name, entry: null });
          }
          continue;
        }
        const pick = await this.canonical(name, all);
        if (pick === null) continue;
        const copy = rawOf(pick.folder, pick.entry);
        if (copy === null) continue;
        for (const target of targets) {
          const there = (held.get(target.id)?.entries ?? []).filter((entry) => entry.name === name);
          if (there.length === 0) {
            change(target, { scope: pick.entry.scope, name, entry: copy, keep: true });
            continue;
          }
          // The other kind, bridge or address, of the same server at the same address: it becomes the one kept.
          for (const entry of there) {
            if (
              !pick.replaces ||
              !this.sameServer(entry, pick.entry) ||
              this.bridged(entry) === this.bridged(pick.entry)
            )
              continue;
            if (entry.scope !== pick.entry.scope) change(target, { scope: entry.scope, name, entry: null });
            change(target, { scope: pick.entry.scope, name, entry: copy });
          }
        }
      }

      let copied = false;
      for (const target of targets) {
        const list = changes.get(target.id) ?? [];
        // One write per folder: Claude Code rewrites the file too, and each write is a chance to cross one of its own.
        if (list.length === 0) continue;
        try {
          await writeEntries(target.configDir, local, list);
          copied = true;
        } catch (error) {
          // A file Claude Code is writing reads as no JSON and is left alone; the next fill copies again.
          this.logger.warn(`could not copy MCP servers into ${target.label}'s config: ${String(error)}`);
        }
      }
      if (copied) this.invalidate();
    });
  }

  /**
   * The entry every folder should hold for `name`, from the folders holding it in order: the first one, or where some
   * reach the same address through the Hosted bridge and others directly, the first of the kind the console's sign-in
   * calls for (`replaces`). `null` for a launcher entry whose Keychain item is gone, or a Keychain that does not answer.
   */
  private async canonical(
    name: string,
    all: { folder: Account; entry: RegisteredServer }[],
  ): Promise<{ folder: Account; entry: RegisteredServer; replaces: boolean } | null> {
    const [first] = all;
    if (!first) return null;
    let pick = first;
    let replaces = false;
    const mixed = all.some(
      (one) => this.bridged(one.entry) !== this.bridged(first.entry) && this.sameServer(one.entry, first.entry),
    );
    if (mixed) {
      const bridge = await this.hosted.held(name).catch(() => null);
      const found = bridge === null ? undefined : all.find((one) => this.bridged(one.entry) === bridge);
      if (found) {
        pick = found;
        replaces = true;
      }
    }
    if (unwrapLauncher(this.config.launcher, pick.entry.command, pick.entry.args) === null)
      return { ...pick, replaces };
    try {
      // The launcher hands a server the values of its Keychain item: wait until the items are this app's.
      await this.handover.idle();
      const held =
        Object.keys(await this.storedEnv(name)).length > 0 || (await this.keychain.get(argvKey(name))) !== null;
      return held ? { ...pick, replaces } : null;
    } catch {
      return null;
    }
  }

  /** Whether an entry is a Hosted bridge. */
  private bridged(entry: RegisteredServer): boolean {
    return this.bridgeOf(entry) !== null;
  }

  /** Whether two entries reach the same hosted address, one through the bridge or both directly. */
  private sameServer(a: RegisteredServer, b: RegisteredServer): boolean {
    const address = (entry: RegisteredServer) => this.bridgeOf(entry)?.url ?? entry.url;
    const one = address(a);
    const two = address(b);
    return one !== null && two !== null && trimSlash(one) === trimSlash(two);
  }

  /** The Claude Code home's folder, made when the relay could serve runs: entries are written into it under any hub. */
  private async homeReady(): Promise<void> {
    if (this.relay?.available()) await this.relay.makeHome();
  }

  /** A removed http or sse server is registered again from its row; a stdio one needs its env vars first. */
  private async authenticatePrepare(name: string): Promise<void> {
    const current = this.require(await this.servers(), name);
    if (current.registered) return;
    if (current.transport === McpTransport.Stdio) {
      throw new ApiError(409, ErrorCode.InvalidState, `${name} has no sign-in; add it again with its env vars`);
    }
    const repo = this.repoFor(current.scope, current.repo_id ?? undefined);
    await this.register(name, current.scope, current.transport, current.target, {}, {}, null, repo);
  }

  /**
   * Authenticate, waiting for the sign-in and the check; `signal` stops the sign-in. Connectors follow the result. A
   * server `added` just now holds no sign-in yet, so the active account's browser sign-in opens without reading it
   * first.
   */
  async authenticateAndCheck(
    name: string,
    options: { signal?: AbortSignal; added?: boolean; onUrl?: (url: string) => void } = {},
  ): Promise<McpServer> {
    await this.authenticatePrepare(name);
    const accounts = async () => (options.added ? this.activeAccounts() : await this.signInAccounts(name));
    const target = await this.canHold(name);
    // A Daemon sign-in that still works is not asked again, as a per-account one that reads signed in is not.
    if (target && (await this.holdsWorking(name))) return this.checkOne(name);
    if (target) {
      return this.inBackground(
        (signal) => this.holdOrFallBack(name, target, signal, accounts, options.onUrl),
        options.signal,
      );
    }
    return this.signIn(name, await accounts(), options.signal);
  }

  /** The active account, else the first signed in. */
  private activeAccounts(): Account[] {
    // Through the Console relay every run works in the shared home: its sign-ins serve every account.
    if (this.relay?.on()) return [this.relay.homeAccount()];
    const all = this.accountList().filter((account) => account.signedIn);
    const active = all.find((account) => account.id === this.accounts.activeId()) ?? all[0];
    return active ? [active] : [];
  }

  /** Reads one server alone in the active account and sends `connection.checked`: a second or two. */
  async checkOne(name: string): Promise<McpServer> {
    const started = Date.now();
    const [account] = this.activeAccounts();
    if (account) await this.probeServer(account, await this.localDir(), name);
    await this.checkSignedIn(name, 'active');
    return this.answered(name, started);
  }

  /**
   * Runs the Signed-in check of every hosted server whose last one is older than `SIGNED_IN_TTL_MS`, in the
   * background, reading each Claude account of a per-account server: the Integrations page asks for it when it opens.
   */
  async checkSignedInWhenDue(): Promise<void> {
    for (const server of await this.servers(true)) {
      if (!server.registered || !server.enabled || server.sign_in === null) continue;
      const last = this.checks.get(server.name);
      const reads = this.accountReads.get(server.name);
      const unread =
        server.sign_in.holder === SignInHolder.PerAccount &&
        this.accountList().some((account) => account.signedIn && !reads?.has(account.id));
      if (!unread && last && Date.now() - Date.parse(last.checked_at) < SIGNED_IN_TTL_MS) continue;
      void this.checkSignedIn(server.name, 'every')
        .then(() => this.answered(server.name))
        .catch((error) => this.logger.warn(`checking the sign-in of ${server.name} failed: ${String(error)}`));
    }
  }

  async needsSignIn(accountId: string, except: string[], waitMs = 3_000): Promise<{ name: string; label: string }[]> {
    const [active] = this.activeAccounts();
    const servers = (await this.servers(true)).filter(
      (server) => server.registered && server.enabled && server.sign_in !== null && !except.includes(server.name),
    );
    // Through the Console relay a run on any account works in the Claude Code home, whose sign-ins it reads.
    const runsIn = this.relay?.serving() ? active?.id : accountId;
    // Only the active account is checked anew; a run on another one reads what is kept.
    if (active !== undefined && active.id === runsIn) {
      const due = servers.filter((server) => {
        const last = this.checkOf(server.name);
        return last === null || Date.now() - Date.parse(last.checked_at) >= SIGNED_IN_TTL_MS;
      });
      const checked = Promise.all(due.map((server) => this.checkSignedIn(server.name, 'active'))).catch(() => {});
      await Promise.race([checked, new Promise((resolve) => setTimeout(resolve, waitMs).unref())]);
    }
    const label = this.accountList().find((account) => account.id === runsIn)?.label;
    return servers.flatMap((server) => {
      // A name a config file holds reaches the run's system prompt: only a plain one does.
      if (!createMcpServerSchema.shape.name.safeParse(server.name).success) return [];
      const check = this.checks.get(server.name);
      const forRun = check && (check.account === null || check.account === label);
      return forRun && check.result === SignedInResult.NeedsSignIn
        ? [{ name: server.name, label: labelOf(server.name) }]
        : [];
    });
  }

  /** The last Signed-in check of a server while it speaks for the account runs use; `null` otherwise. */
  checkOf(name: string): SignedInCheck | null {
    const kept = this.checks.get(name);
    const active = this.activeAccounts()[0]?.label ?? null;
    return kept && (kept.account === null || kept.account === active) ? kept : null;
  }

  /**
   * The Signed-in check of one server, one at a time per server. The Daemon sign-in makes a real identity call with
   * the console's client, refreshing once when the server refuses the token. A per-account sign-in is Claude Code's and
   * the console never holds its token, so its check reads the account a run uses from the Probe (`active`), or every
   * signed-in account (`every`), and is never more than reachable.
   */
  private checkSignedIn(name: string, accounts: 'active' | 'every'): Promise<void> {
    const key = `${name}\n${accounts}`;
    const running = this.checking.get(key);
    if (running) return running;
    const run = this.runSignedInCheck(name, accounts).finally(() => this.checking.delete(key));
    this.checking.set(key, run);
    return run;
  }

  private async runSignedInCheck(name: string, accounts: 'active' | 'every'): Promise<void> {
    const entry = (await this.registrations(name))[0]?.entry;
    if (!entry) return;
    const label = labelOf(name);
    const bridged = this.bridgeOf(entry);
    if (bridged) {
      const signIn = this.hosted.of(name, label);
      const bound = await signIn.url();
      if (bound === null || !(await signIn.boundTo(bridged.url))) {
        const detail = bound === null ? `${label} needs signing in` : `${label}'s bridge names another address`;
        this.keepCheck(name, { result: SignedInResult.NeedsSignIn, detail: `${detail}: sign in again` }, null);
        return;
      }
      let reading: IdentityReading;
      try {
        // Only the address the sign-in was made for gets the token.
        let token = await signIn.accessToken();
        reading = await this.hosted.identity(bound, bridged.transport, token, label);
        if (reading.result === SignedInResult.NeedsSignIn) {
          token = await signIn.accessToken(token);
          reading = await this.hosted.identity(bound, bridged.transport, token, label);
        }
      } catch (error) {
        if (!(error instanceof HostedAuthError)) return;
        reading = { result: SignedInResult.NeedsSignIn, detail: error.message };
      }
      this.keepCheck(name, reading, null);
      return;
    }
    if (entry.transport === McpTransport.Stdio || Object.keys(entry.headers).length > 0) return;
    const [active] = this.activeAccounts();
    if (!active) return;
    const reads = this.accountReads.get(name) ?? new Map<string, boolean>();
    this.accountReads.set(name, reads);
    const server = {
      name,
      transport: entry.transport === McpTransport.Sse ? 'sse' : 'http',
      url: entry.url ?? '',
    } as const;
    const targets =
      accounts === 'every' && !this.relay?.on()
        ? [active, ...this.accountList().filter((item) => item.signedIn && item.id !== active.id)]
        : [active];
    for (const account of targets) {
      const reading = await this.accountCheck(server, label, account, account.id === active.id, accounts === 'every');
      if (reading === null) continue;
      reads.set(account.id, reading.signedIn);
      if (account.id === active.id) this.keepCheck(name, reading, active.label);
    }
  }

  /**
   * One account's sign-in to a per-account server. With Claude Code's item readable, the token it holds makes one
   * identity call through the console's client, held in memory for that call; the item is never written and the token
   * never refreshed here (ADR 0005). A token past its end has Claude Code reconnect the server, which refreshes it, and
   * is read again. Without a readable item the Probe speaks, and never for more than reachable. `null` when the server
   * did not answer.
   */
  private async accountCheck(
    server: { name: string; transport: 'http' | 'sse'; url: string },
    label: string,
    account: Account,
    active: boolean,
    probeActive: boolean,
  ): Promise<(IdentityReading & { signedIn: boolean }) | null> {
    const needs = {
      result: SignedInResult.NeedsSignIn,
      detail: `${label} needs a sign-in for ${account.label}`,
    } as const;
    const reader = this.config.claudeCredentials;
    let unread = 'the console reads no Claude Code sign-in here';
    if (reader) {
      let stored = await reader.mcpSignIn(server.name, server.url, account.configDir);
      if ('token' in stored && stored.token.expiresAt !== null && stored.token.expiresAt - 60_000 < Date.now()) {
        await this.probeRead(server, account, active, true);
        stored = await reader.mcpSignIn(server.name, server.url, account.configDir);
      }
      if ('none' in stored) return { ...needs, signedIn: false };
      if ('token' in stored) {
        if (stored.token.expiresAt !== null && stored.token.expiresAt < Date.now()) {
          unread = "Claude Code's token has ended and it did not refresh it";
        } else {
          const reading = await this.hosted
            .identity(server.url, server.transport, stored.token.accessToken, label)
            .catch(() => null);
          if (reading === null) return null;
          // A token the server took on listing, with no identity call to make, still counts as signed in.
          return reading.result === SignedInResult.NeedsSignIn
            ? { ...needs, signedIn: false }
            : { ...reading, signedIn: true };
        }
      } else {
        unread = stored.unread;
      }
    }
    const read = await this.probeRead(server, account, active, probeActive);
    if (read === 'needs-auth') return { ...needs, signedIn: false };
    if (read !== 'connected') return null;
    return {
      result: SignedInResult.NotChecked,
      detail: `${label} answered for ${account.label}; sign-in not checked: ${unread}`,
      signedIn: true,
    };
  }

  /** What Claude Code reads of the one server in an account: the kept Probe of the active one, a new one-server read else. */
  private async probeRead(
    server: { name: string; transport: 'http' | 'sse'; url: string },
    account: Account,
    active: boolean,
    fresh: boolean,
  ): Promise<ProbedServer['status'] | null> {
    if (active) {
      if (fresh) await this.probeServer(account, await this.localDir(), server.name);
      const state = (await this.views('kept')).find((view) => view.account.id === account.id)?.state(server.name);
      return state?.status === HealthStatus.Ok
        ? 'connected'
        : state?.status === HealthStatus.Auth
          ? 'needs-auth'
          : null;
    }
    const read = await this.probe
      .one(account.configDir, { ...server, headers: {} }, { signal: this.stopping.signal })
      .catch(() => null);
    return read?.status ?? 'failed';
  }

  private keepCheck(name: string, reading: IdentityReading, account: string | null): void {
    this.checks.set(name, {
      result: reading.result as SignedInResult,
      detail: reading.detail,
      account,
      checked_at: new Date().toISOString(),
    });
  }

  /**
   * The active account, when its Probe reads `auth`. The others sign in when they become active: each account keeps
   * its own token, and signing in all of them would open one browser sign-in per account on every Connect.
   */
  private async signInAccounts(name: string): Promise<Account[]> {
    const [account] = this.activeAccounts();
    if (!account) return [];
    const pick = (views: Awaited<ReturnType<typeof this.views>>) =>
      views.find((view) => view.account.id === account.id);
    let view = pick(await this.views('kept'));
    // No kept reading yet: connect this one server alone, not every server in the account.
    if (view?.state(name)?.status === HealthStatus.Checking) {
      await this.probeServer(account, await this.localDir(), name);
      view = pick(await this.views('kept'));
    }
    return view?.state(name)?.status === HealthStatus.Auth ? [account] : [];
  }

  /** Reads one server in one account into the kept Probe: it connects alone in a second or two. */
  private async probeServer(account: Account, local: string, name: string): Promise<void> {
    const entry = (await readRegistered(account.configDir, local)).find((item) => item.name === name);
    if (!entry) {
      // A Repo's `.mcp.json` server loads only through that folder, after the operator approves it there.
      for (const repo of this.repos?.folders() ?? []) {
        const names = (await readProject(repo.path)).map((item) => item.name);
        if (!names.includes(name)) continue;
        await this.probeOf(account, repo.path, names, 'fresh');
        return;
      }
    }
    if (!entry || (entry.transport !== McpTransport.Stdio && entry.url === null)) {
      await this.probeOf(account, local, entry ? [name] : [], 'fresh');
      return;
    }
    const key = `${account.configDir}\n${local}`;
    const generation = this.generation;
    const server =
      entry.transport === McpTransport.Stdio
        ? {
            name,
            transport: 'stdio' as const,
            command: entry.command,
            args: entry.args,
            env: entry.env ?? {},
            cwd: local,
          }
        : {
            name,
            transport: entry.transport === McpTransport.Sse ? ('sse' as const) : ('http' as const),
            url: entry.url ?? '',
            headers: entry.headers,
          };
    let read: ProbedServer;
    try {
      await this.handover.idle();
      const signal = this.stopping.signal;
      read = await this.probe.one(account.configDir, server, { signal });
      // A stdio server's first start may download it (`npx -y`) and close before it answers; the second start is warm.
      if (server.transport === 'stdio' && read.status === 'failed')
        read = await this.probe.one(account.configDir, server, { signal, waitMs: RETRY_WAIT_MS });
    } catch {
      // The daemon is stopping: nothing is kept.
      if (this.stopping.signal.aborted) return;
      read = { name, status: 'failed', error: 'The agent did not answer', tools: [] };
    }
    if (generation !== this.generation) return;
    this.keep(key, read);
  }

  /** Puts one server's reading into the account's kept Probe, making one if none has answered yet. */
  private keep(key: string, read: ProbedServer): void {
    const kept = this.probes.get(key);
    if (kept?.servers) {
      kept.servers.set(read.name, read);
      kept.asked.add(read.name);
      return;
    }
    // The others read `checking` until the account's Probe answers.
    this.probes.set(key, { servers: new Map([[read.name, read]]), at: 0, asked: new Set([read.name]), stale: true });
  }

  /**
   * Registers the server a Connector rides on when it is missing or was removed, and turns it on: Connect asks for it.
   * With a changed `env`, a registered one is registered again, so a new token takes its place. True when it was
   * registered just now.
   */
  async ensureRegistered(
    spec: { name: string; transport: McpTransport; target: string; oauth?: McpOAuthClient },
    env?: Record<string, string>,
  ): Promise<boolean> {
    const found = (await this.servers()).find((server) => server.name === spec.name);
    if (found && !found.enabled) {
      this.setEnabled(spec.name, true);
      this.invalidate();
    }
    const same = env === undefined || JSON.stringify(await this.storedEnv(spec.name)) === JSON.stringify(env);
    const previous = found?.registered ? await this.registrations(spec.name) : [];
    // A server registered before it had its OAuth app signs in with dynamic registration, which it refuses.
    const oauth = spec.oauth ?? null;
    const sameOAuth = previous.every((item) => JSON.stringify(item.entry.oauth) === JSON.stringify(oauth));
    // A hosted server moved to another address, as Atlassian's did from v1 to v2, registers again at the new one.
    const addressOf = (entry: RegisteredServer) => entry.url ?? this.bridgeOf(entry)?.url ?? null;
    const sameAddress =
      spec.transport !== McpTransport.Http ||
      previous.every((item) => {
        const at = addressOf(item.entry);
        return at === null || trimSlash(at) === trimSlash(spec.target);
      });
    if (found?.registered && same && sameOAuth && sameAddress) {
      // Registered, but maybe not in every folder: the one runs use must hold it for Connect to sign in there.
      await this.fill(this.folders(), spec.name);
      return false;
    }
    // A bridge to the old address goes, with the sign-in made for it: the new address is signed in to again.
    if (!sameAddress && previous.some((item) => this.bridgeOf(item.entry) !== null)) {
      await this.hosted.forget(spec.name);
      this.checks.delete(spec.name);
    }
    await this.register(
      spec.name,
      McpScope.User,
      spec.transport,
      spec.target,
      env ?? {},
      {},
      previous.length > 0 ? previous : null,
      null,
      oauth,
    );
    this.registeredAgain(spec.name);
    return true;
  }

  /** The server as it reads now, without a new Probe; `null` when it is unknown. */
  async find(name: string): Promise<McpServer | null> {
    return (await this.servers()).find((server) => server.name === name) ?? null;
  }

  /** Reads the one server again and sends `connection.checked`. */
  recheck(name: string): Promise<McpServer> {
    return this.checked(name);
  }

  private async signIn(name: string, accounts: Account[], outer?: AbortSignal): Promise<McpServer> {
    const abort = new AbortController();
    // A Connector's Disconnect or second Connect stops this `claude mcp login`; left running, it holds the sign-in open.
    const stop = () => abort.abort();
    outer?.addEventListener('abort', stop, { once: true });
    this.logins.add(abort);
    try {
      const local = await this.localDir();
      let failure: unknown = null;
      for (const account of accounts) {
        if (abort.signal.aborted) break;
        try {
          await this.claude.mcpLogin(name, account.configDir, abort.signal);
          this.markConnected(account, local, name);
          this.accountReads.get(name)?.set(account.id, true);
          if (this.checks.get(name)?.result === SignedInResult.NeedsSignIn) this.checks.delete(name);
          void this.probeServer(account, local, name)
            .then(() => this.answered(name))
            .catch(() => {
              // The daemon stopped first; the next read probes again.
            });
        } catch (error) {
          failure = error;
          this.logger.warn(`sign-in to ${name} did not finish in account ${account.label}`);
        }
      }
      const server = await this.answered(name);
      // The reason reaches the Connector pane instead of a bare `auth`.
      if (failure && server.status === HealthStatus.Auth) throw failure;
      return server;
    } finally {
      outer?.removeEventListener('abort', stop);
      this.logins.delete(abort);
    }
  }

  /**
   * A finished `claude mcp login` stored the token, so the kept reading turns connected at once; a one-server read
   * brings the tools a second or two later. A Probe already under way read the server before the sign-in, so it is
   * not kept.
   */
  private markConnected(account: Account, local: string, name: string): void {
    this.generation += 1;
    this.probing.clear();
    const tools = this.probes.get(`${account.configDir}\n${local}`)?.servers?.get(name)?.tools ?? [];
    this.keep(`${account.configDir}\n${local}`, { name, status: 'connected', error: null, tools });
  }

  /** The server from the kept Probes, sent as `connection.checked` without waiting for a new Probe. */
  private async answered(name: string, started = Date.now()): Promise<McpServer> {
    const server = this.require(await this.servers(), name);
    this.store.write((_tx, emit) =>
      emit('connection.checked', {
        target: CheckTarget.McpServer,
        id: name,
        status: server.status,
        detail: server.status_detail,
        latency_ms: Date.now() - started,
      }),
    );
    return server;
  }

  /**
   * Remove: keeps it listed as removed and answers at once; signing out and unregistering in every account runs in
   * the background, and `connection.checked` follows. A failure lists it as registered again with why.
   */
  async remove(name: string): Promise<McpServer> {
    const current = this.require(await this.servers(), name);
    if (!current.registered) return current;
    const repo = this.repoFor(current.scope, current.repo_id ?? undefined);
    // Leaving before anything is awaited, so no copy between folders puts it back while it goes.
    this.leaving.add(name);
    this.store.write((tx) => {
      tx.insert(removedMcpServers)
        .values({ name, scope: current.scope, transport: current.transport, target: current.target })
        .onConflictDoNothing()
        .run();
    });
    this.queue = this.queue.then(async () =>
      this.announceRemoval(name, await this.removeInTurn(name, current.scope, repo)),
    );
    return this.get(name);
  }

  /**
   * Delete from MCP servers: Remove, waited for, and then everything the console keeps for the server goes, so it
   * leaves the list. Refuses a name the list does not hold, and a Connector's server: the Connector's Delete clears
   * what the Connector keeps beside it.
   */
  async delete(name: string): Promise<void> {
    if (this.connectionNames().has(name)) throw new ApiError(404, ErrorCode.NotFound, `no MCP server named ${name}`);
    const server = this.require(await this.servers(), name);
    if (server.used_by !== null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `${name} belongs to the ${labelOf(name)} Connector: delete it from the Connector`,
      );
    }
    await this.purge(name);
  }

  /**
   * Signs Claude Code out of `name` and removes it wherever it is registered, then drops every Keychain item the console
   * holds for it (env vars, the registered command, the Daemon sign-in, the client secret), its refusal, its Removed and
   * Disabled rows and its check history. A name nothing registers has only what is kept dropped. Throws
   * `upstream_failed` when a removal fails; the server then lists as registered again, as after a failed Remove.
   */
  async purge(name: string): Promise<void> {
    // A Remove still running in the background (a Disconnect's) finishes first, so this answers once it is gone.
    await this.queue;
    const current = (await this.servers()).find((server) => server.name === name);
    if (current?.registered) {
      const repo = this.repoFor(current.scope, current.repo_id ?? undefined);
      this.leaving.add(name);
      // Listed as removed while it goes, so no copy between folders puts it back.
      this.store.write((tx) => {
        tx.insert(removedMcpServers)
          .values({ name, scope: current.scope, transport: current.transport, target: current.target })
          .onConflictDoNothing()
          .run();
      });
      const removal = this.queue.then(() => this.removeInTurn(name, current.scope, repo));
      this.queue = removal.then(() => undefined);
      const failure = await removal;
      if (failure !== null) throw new ApiError(502, ErrorCode.UpstreamFailed, `${name} was not deleted: ${failure}`);
    }
    await this.dropEnv(name);
    await this.dropStartWithSession(name);
    await this.hosted.forget(name);
    this.hosted.unrefuse(name);
    this.checks.delete(name);
    this.accountReads.delete(name);
    this.store.write((tx) => {
      tx.delete(removedMcpServers).where(eq(removedMcpServers.name, name)).run();
      tx.delete(disabledMcpServers).where(eq(disabledMcpServers.name, name)).run();
      tx.delete(healthChecks)
        .where(and(eq(healthChecks.target, CheckTarget.McpServer), eq(healthChecks.targetId, name)))
        .run();
    });
    this.invalidate();
  }

  /** Where it is registered is read in turn, once every write queued before has landed. */
  private removeInTurn(
    name: string,
    scope: McpScope,
    repo: { id: string; path: string } | null,
  ): Promise<string | null> {
    return this.inTurn(() => this.unregister(name, scope, repo));
  }

  /** Resolves once every background Remove has finished. */
  settled(): Promise<void> {
    return this.queue;
  }

  /** The reason it failed, or `null` once it is gone from every folder. */
  private async unregister(
    name: string,
    scope: McpScope,
    repo: { id: string; path: string } | null,
  ): Promise<string | null> {
    let failure: string | null = null;
    try {
      const registered = await this.registrations(name);
      const signedOut = repo ? this.folders() : registered.map(({ account }) => account);
      // Project scope is one file in the Repo, so one `claude mcp remove` removes it for every account.
      const removeIn = repo ? registered.slice(0, 1) : registered;
      await Promise.all(
        signedOut.map((account) =>
          this.claude.mcpLogout(name, account.configDir).catch(() => {
            // Servers without a sign-in have nothing to clear.
          }),
        ),
      );
      await Promise.all(
        // Each folder in the scope it holds the server in.
        removeIn.map(async ({ account, entry }) =>
          this.claude.mcpRemove(name, repo ? scope : entry.scope, await this.target(account, repo)),
        ),
      );
      await this.dropEnv(name);
      await this.hosted.forget(name);
      this.hosted.unrefuse(name);
      this.checks.delete(name);
      this.accountReads.delete(name);
    } catch (error) {
      failure = error instanceof ApiError ? error.message : 'claude mcp remove failed';
      this.dropRemoved(name);
    } finally {
      this.leaving.delete(name);
      this.invalidate();
    }
    return failure;
  }

  /** What a background Remove ended with. */
  private announceRemoval(name: string, failure: string | null): void {
    this.store.write((_tx, emit) =>
      emit('connection.checked', {
        target: CheckTarget.McpServer,
        id: name,
        status: failure ? HealthStatus.Fail : HealthStatus.Auth,
        detail: failure ? `not removed: ${failure}` : null,
        latency_ms: null,
      }),
    );
  }

  /** Adds (or, when `previous` is given, replaces) the server in every account; a failure undoes the accounts done. */
  private register(...args: Parameters<McpServersService['registerNow']>): Promise<void> {
    return this.inTurn(() => this.registerNow(...args));
  }

  /**
   * Runs `work` once every write to the config files queued before it has finished: a registration, a copy between
   * folders or a removal. Each reads a whole `.claude.json` and writes it back, so two at once can lose an entry. A
   * failure rejects the caller and leaves the next one free to start.
   */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.registering.then(work);
    this.registering = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async registerNow(
    name: string,
    scope: McpScope,
    transport: McpTransport,
    target: string,
    env: Record<string, string>,
    headers: Record<string, string>,
    previous: { account: Account; entry: RegisteredServer }[] | null,
    repo: { id: string; path: string } | null = null,
    oauth: McpOAuthClient | null = null,
  ): Promise<void> {
    if (transport === McpTransport.Stdio && Object.keys(headers).length > 0) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'headers are for http and sse servers');
    }
    if (transport !== McpTransport.Stdio && Object.keys(env).length > 0) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'env vars are for stdio servers');
    }
    const spec = await this.specOf(name, scope, transport, target, env, headers, oauth);
    const touched: Account[] = [];
    const local = await this.localDir();
    await this.homeReady();
    try {
      // A launcher server's values are bound to the command registered here, word for word.
      const launched = spec.transport === 'stdio' && unwrapLauncher(this.config.launcher, spec.command, spec.args);
      if (Object.keys(env).length > 0) await this.saveEnv(name, env, launched ? spec.args.slice(3) : []);
      else if (launched) await this.bindArgv(name, spec.args.slice(3));
      else await this.dropEnv(name);
      // Project scope is one `.mcp.json` in the Repo, written once. Otherwise the active account registers through
      // `claude mcp`, and the others get the entry it wrote copied into their config files.
      const [first, ...others] = repo ? this.folders().slice(0, 1) : this.registrationOrder();
      if (first) {
        const where = await this.target(first, repo);
        const old = previous?.find((item) => item.account.id === first.id) ?? (repo ? previous?.[0] : undefined);
        if (old) await this.claude.mcpRemove(name, old.entry.scope, where);
        await this.claude.mcpAdd(spec, where);
        touched.push(first);
        await this.addHeaders(first, spec, repo);
      }
      const written = first && !repo ? await readEntry(first.configDir, local, spec.scope, name) : null;
      const results = await Promise.allSettled(
        others.map(async (account) => {
          const old = previous?.find((item) => item.account.id === account.id);
          if (written === null) {
            const where = await this.target(account);
            if (old) await this.claude.mcpRemove(name, old.entry.scope, where);
            await this.claude.mcpAdd(spec, where);
            await this.addHeaders(account, spec, null);
          } else {
            try {
              if (old && old.entry.scope !== spec.scope)
                await writeEntry(account.configDir, local, old.entry.scope, name, null);
              await writeEntry(account.configDir, local, spec.scope, name, written);
            } catch {
              throw new ApiError(502, ErrorCode.UpstreamFailed, `could not write ${account.label}'s MCP config`);
            }
          }
          touched.push(account);
        }),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    } catch (error) {
      // A new server leaves no trace (Behavior 5); an edit that fails part way is for the operator to retry.
      if (previous === null) {
        for (const account of touched) {
          if (account.id === touched[0]?.id) {
            await this.claude.mcpRemove(name, spec.scope, await this.target(account, repo)).catch(() => {});
          } else {
            await writeEntry(account.configDir, local, spec.scope, name, null).catch(() => {});
          }
        }
        await this.dropEnv(name);
      }
      throw error;
    } finally {
      this.invalidate();
    }
  }

  /** Writes a new registration's headers into its config, as `claude mcp add` gets none on its command line. */
  private async addHeaders(account: Account, spec: McpServerToAdd, repo: { path: string } | null): Promise<void> {
    if (spec.transport === 'stdio' || Object.keys(spec.headers).length === 0) return;
    const at = repo
      ? { repoPath: repo.path }
      : { configDir: account.configDir, localDir: await this.localDir(), scope: spec.scope };
    await writeHeaders(at, spec.name, spec.headers);
  }

  /** The folders read for a server's state: every Claude account's, and with the Console relay on the shared home first. */
  private accountList(): Account[] {
    return this.relay?.on() ? [this.relay.homeAccount(), ...this.accounts.all()] : this.accounts.all();
  }

  /**
   * The folders a server is registered in and removed from: every Claude account's, and the Claude Code home whenever
   * the relay could serve runs, whichever hub runs use now. Each holds every server, so a change of hub needs none added.
   * The folders runs use come first, as `accountList` orders them: code that reads one entry reads theirs.
   */
  private folders(): Account[] {
    if (!this.relay?.available()) return this.accounts.all();
    const home = this.relay.homeAccount();
    return this.relay.on() ? [home, ...this.accounts.all()] : [...this.accounts.all(), home];
  }

  /** Every folder, the active account first: it is registered through `claude mcp` and the rest copy its entry. */
  private registrationOrder(): Account[] {
    const all = this.folders();
    const active = all.find((account) => account.id === this.accounts.activeId());
    return active ? [active, ...all.filter((account) => account !== active)] : all;
  }

  private async specOf(
    name: string,
    scope: McpScope,
    transport: McpTransport,
    target: string,
    env: Record<string, string>,
    headers: Record<string, string>,
    oauth: McpOAuthClient | null = null,
  ): Promise<McpServerToAdd> {
    if (transport === McpTransport.Stdio) {
      const [first, ...words] = splitCommand(target);
      if (!first) throw new ApiError(400, ErrorCode.ValidationFailed, 'a stdio server needs a command');
      // The console's own command, by the path of the launcher that runs it.
      const helper = first === 'ops-console' ? helperNamed(words[0] ?? '') : null;
      const own = first === 'ops-console';
      const [command, args] = helper
        ? helperArgv(this.config.launcher, helper, words.slice(1))
        : [own ? this.config.launcher : first, words];
      // The console's own helpers start as they are; every other command goes through the launcher, which hands it
      // its Keychain values and starts it on demand (`on-demand.ts`).
      if (own && Object.keys(env).length === 0) return { name, scope, transport: 'stdio', command, args };
      // A project server lives in the Repo's shared `.mcp.json`: with no values to hand it, it keeps its own command,
      // not this machine's launcher path.
      if (scope === McpScope.Project && Object.keys(env).length === 0) {
        return { name, scope, transport: 'stdio', command, args };
      }
      const [launcher, launcherArgs] = launcherArgv(this.config.launcher, name, command, args);
      return { name, scope, transport: 'stdio', command: launcher, args: launcherArgs };
    }
    try {
      new URL(target);
    } catch {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'an http or sse server needs a URL');
    }
    return { name, scope, transport, url: target, headers, oauth };
  }

  private async mergedEnv(name: string, changes: Record<string, string>): Promise<Record<string, string>> {
    return { ...(await this.storedEnv(name)), ...nonBlank(changes) };
  }

  private async saveEnv(name: string, env: Record<string, string>, argv: string[]): Promise<void> {
    await this.keychain.set(secretsKey(name), JSON.stringify(env));
    await this.keychain.set(argvKey(name), JSON.stringify(argv));
    this.envs.set(name, env);
    if (Object.values(env).some(isSecretReference)) {
      await this.maskReferences(name).catch(() => {
        // The server's own start reads the same reference, and its status says why it cannot.
      });
    }
  }

  /** Reads the secrets behind an env's references, so they and the values the launcher makes of them are masked. */
  private async maskReferences(name: string): Promise<void> {
    rememberKeychainValue(secretsKey(name), JSON.stringify(withSecret(await this.envOf(name))));
  }

  /** A launcher server with no values: only its command is kept, so `canonical` copies it into every folder. */
  private async bindArgv(name: string, argv: string[]): Promise<void> {
    await this.keychain.delete(secretsKey(name));
    await this.keychain.set(argvKey(name), JSON.stringify(argv));
    this.envs.set(name, {});
  }

  private async dropEnv(name: string): Promise<void> {
    await this.keychain.delete(secretsKey(name));
    await this.keychain.delete(argvKey(name));
    this.envs.set(name, {});
  }

  /** The env vars the console holds for a server, with the secrets: a Connector uses its sign-in from them. */
  async envOf(name: string): Promise<Record<string, string>> {
    return parseEnv((await this.keychain.get(secretsKey(name))) ?? '');
  }

  /**
   * The env vars as stored, Secret references and all, so an edit saves them as they were. Read once from the Keychain,
   * then from memory: every write to `mcp:<name>` goes through this service.
   */
  async storedEnv(name: string): Promise<Record<string, string>> {
    const kept = this.envs.get(name);
    if (kept) return kept;
    await this.maskReferences(name);
    const env = parseEnv((await storedText(this.keychain, secretsKey(name))) ?? '');
    this.envs.set(name, env);
    return env;
  }

  /** The list `mcp-exec` reads to start a server at once rather than at a Session's first call to it. */
  private get startListFile(): string {
    return onDemandPlaces(this.dataDir).startList;
  }

  private async setStartWithSession(server: McpServer, on: boolean): Promise<void> {
    if (!server.on_demand) {
      throw new ApiError(
        400,
        ErrorCode.ValidationFailed,
        `${server.name} always starts with every Session: only a stdio server the console starts can wait for its first call`,
      );
    }
    const others = (await readStartList(this.startListFile)).filter((name) => name !== server.name);
    await writeStartList(this.startListFile, on ? [...others, server.name] : others);
  }

  private async dropStartWithSession(name: string): Promise<void> {
    const list = await readStartList(this.startListFile);
    if (list.includes(name))
      await writeStartList(
        this.startListFile,
        list.filter((other) => other !== name),
      );
  }

  private setEnabled(name: string, enabled: boolean): void {
    this.store.write((tx) => {
      if (enabled) tx.delete(disabledMcpServers).where(eq(disabledMcpServers.name, name)).run();
      else tx.insert(disabledMcpServers).values({ name }).onConflictDoNothing().run();
    });
  }

  /** A Remove made while it registered is queued after it and keeps its Removed row. */
  private registeredAgain(name: string): void {
    if (!this.leaving.has(name)) this.dropRemoved(name);
  }

  private dropRemoved(name: string): void {
    this.store.write((tx) => {
      tx.delete(removedMcpServers).where(eq(removedMcpServers.name, name)).run();
    });
  }

  private connectionNames(): Set<string> {
    return this.connectionServers.names();
  }

  /** Whether any account registers a server of this name, hidden or not. */
  async exists(name: string): Promise<boolean> {
    return (await this.registered()).some((entry) => entry.name === name);
  }

  /**
   * What the accounts and Repos register, from the config files alone: name, scope, transport and URL. Headers and
   * env stay out. An Anonymous Session's agent reads it to skip a server the console has.
   */
  async registeredServers(): Promise<{ name: string; scope: string; transport: McpTransport; url: string | null }[]> {
    const project = (await Promise.all((this.repos?.folders() ?? []).map((repo) => readProject(repo.path)))).flat();
    const seen = new Map<string, RegisteredServer>();
    for (const entry of [...(await this.registered()), ...project])
      if (!seen.has(entry.name)) seen.set(entry.name, entry);
    return [...seen.values()].map(({ name, scope, transport, url }) => ({ name, scope, transport, url }));
  }

  private async registered(): Promise<RegisteredServer[]> {
    const local = await this.localDir();
    return (await Promise.all(this.folders().map((account) => readRegistered(account.configDir, local)))).flat();
  }

  /** Registers a Connection's server in every account, replacing the one there. The env vars go to the Keychain. */
  async registerConnectionServer(name: string, target: string, env: Record<string, string>): Promise<void> {
    const previous = await this.registrations(name);
    await this.register(
      name,
      McpScope.User,
      McpTransport.Stdio,
      target,
      env,
      {},
      previous.length > 0 ? previous : null,
    );
  }

  /**
   * Removes a Connection's server from every account and the Keychain; no row is kept. Rejects when an account keeps
   * its entry. The Keychain items go then too, so that entry starts with no secret and `fill` copies it nowhere.
   */
  async unregisterConnectionServer(name: string): Promise<void> {
    await this.inTurn(async () => {
      // Each account has its own config file, so the removals cannot clash.
      const results = await Promise.allSettled(
        (await this.registrations(name)).map(async ({ account, entry }) =>
          this.claude.mcpRemove(name, entry.scope, await this.target(account)),
        ),
      );
      await this.dropEnv(name);
      this.invalidate();
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    });
  }

  /**
   * Removes `name` from every folder whose entry's command line `ours` accepts, and keeps no Removed row: a server the
   * console once registered and no longer uses. An entry of that name with another command stays.
   */
  async unregisterRetired(name: string, ours: (commandLine: string) => boolean): Promise<void> {
    await this.inTurn(async () => {
      const local = await this.localDir();
      const found = await Promise.all(
        this.folders().map(async (account) =>
          (await readRegistered(account.configDir, local))
            .filter((entry) => entry.name === name && ours(joinCommand([entry.command, ...entry.args])))
            .map((entry) => ({ account, entry })),
        ),
      );
      const retired = found.flat();
      await Promise.all(
        retired.map(async ({ account, entry }) => this.claude.mcpRemove(name, entry.scope, await this.target(account))),
      );
      if (retired.length > 0) this.invalidate();
    });
  }

  private async localDir(): Promise<string> {
    const dir = path.join(this.dataDir, 'mcp-local');
    await mkdir(dir, { recursive: true });
    return realpath(dir);
  }

  private async target(account: Account, repo: { path: string } | null = null): Promise<McpTarget> {
    return { configDir: account.configDir, cwd: repo?.path ?? (await this.localDir()) };
  }

  /** The Repo a project scope server belongs to; other scopes have none. */
  private repoFor(scope: McpScope, repoId: string | undefined): { id: string; path: string } | null {
    if (scope !== McpScope.Project) return null;
    const repo = repoId === undefined ? undefined : this.repos?.folders().find((item) => item.id === repoId);
    if (!repo) throw new ApiError(400, ErrorCode.ValidationFailed, 'project scope needs a Repo: invalid body: repo_id');
    return repo;
  }

  /** Reads the config files only: the Probe takes seconds and says nothing about where a server is registered. */
  private async registrations(name: string): Promise<{ account: Account; entry: RegisteredServer }[]> {
    const accounts = this.folders();
    for (const repo of this.repos?.folders() ?? []) {
      const entry = (await readProject(repo.path)).find((item) => item.name === name);
      if (entry && accounts[0]) return [{ account: accounts[0], entry }];
    }
    const local = await this.localDir();
    const found = await Promise.all(
      accounts.map(async (account) => {
        const entry = (await readRegistered(account.configDir, local)).find((item) => item.name === name);
        return entry ? [{ account, entry }] : [];
      }),
    );
    return found.flat();
  }

  /**
   * Every account with what its config registers and what the Probe reports. The last Probe is used as it is. `lazy`
   * asks again in the background when the active account's is due or another's is old; `kept` starts none.
   */
  private async views(read: Read) {
    const local = await this.localDir();
    const active = this.activeAccounts()[0]?.id;
    return Promise.all(
      this.accountList().map(async (account) => {
        const entries = new Map((await readRegistered(account.configDir, local)).map((entry) => [entry.name, entry]));
        const probed = account.signedIn ? await this.probeOf(account, local, [...entries.keys()], read) : null;
        return {
          account,
          entries,
          probed,
          /** This account's reading of one server; `null` when the account does not register it, is signed out or has not been read. */
          state(name: string): Reading | null {
            if (!entries.has(name) || probed === null) return null;
            // Another account is read when it becomes active: until then it says nothing.
            if (probed === undefined && account.id !== active) return null;
            if (probed === undefined || !probed.asked.has(name)) {
              return { status: HealthStatus.Checking, detail: null, tools: [] };
            }
            return readServer(account, probed, name);
          },
        };
      }),
    );
  }

  /** The kept Probe, or with `fresh` a new one; `undefined` when none has run yet. `lazy` starts one in the background when due. */
  private async probeOf(account: Account, cwd: string, names: string[], read: 'fresh'): Promise<Probed>;
  private async probeOf(account: Account, cwd: string, names: string[], read: Read): Promise<Probed | undefined>;
  private async probeOf(account: Account, cwd: string, names: string[], read: Read): Promise<Probed | undefined> {
    const key = `${account.configDir}\n${cwd}`;
    if (read === 'fresh') return this.runProbe(key, account, cwd, names);
    const kept = this.probes.get(key);
    if (read === 'lazy' && this.due(account, kept, names)) void this.runProbe(key, account, cwd, names).catch(() => {});
    return kept;
  }

  /**
   * The active account is read when it has no Probe, a server is missing from it (added outside the console,
   * Behavior 14), the config changed, or it is `PROBE_TTL_MS` old. Another account is read again only once a Probe it
   * has is `OTHER_PROBE_TTL_MS` old: its first one comes when it becomes active.
   */
  private due(account: Account, kept: Probed | undefined, names: string[]): boolean {
    const age = kept ? Date.now() - kept.at : Number.POSITIVE_INFINITY;
    if (account.id !== this.activeAccounts()[0]?.id) return kept !== undefined && age >= OTHER_PROBE_TTL_MS;
    return !kept || kept.stale === true || names.some((name) => !kept.asked.has(name)) || age >= PROBE_TTL_MS;
  }

  /** The config changed: a Probe under way is not kept, and the kept ones stay shown until new ones answer. */
  private invalidate(): void {
    this.generation += 1;
    this.probing.clear();
    for (const [key, probed] of this.probes) this.probes.set(key, { ...probed, stale: true });
  }

  /** One Probe per account and folder at a time; a changed reading sends `connection.checked`. */
  private runProbe(key: string, account: Account, cwd: string, names: string[]): Promise<Probed> {
    const running = this.probing.get(key);
    if (running) return running;
    const generation = this.generation;
    const run = (async () => {
      let result: Probed;
      try {
        const turn = this.probeTurn.then(async () => {
          await this.handover.idle();
          return this.probe.run(account.configDir, cwd, this.stopping.signal);
        });
        this.probeTurn = turn.catch(() => {});
        const servers = await turn;
        result = {
          servers: new Map(servers.map((server) => [server.name, server])),
          at: Date.now(),
          asked: new Set(names),
        };
      } catch {
        result = { servers: null, at: Date.now(), asked: new Set(names) };
      }
      if (generation !== this.generation) return result;
      const before = this.probes.get(key);
      this.probes.set(key, result);
      await this.announce(before, result, names);
      return result;
    })().finally(() => {
      if (this.probing.get(key) === run) this.probing.delete(key);
    });
    this.probing.set(key, run);
    return run;
  }

  /** `connection.checked` for each server whose reading moved, so an open list reads again. */
  private async announce(before: Probed | undefined, after: Probed, names: string[]): Promise<void> {
    const read = (probed: Probed | undefined, name: string) => {
      const server = probed?.servers?.get(name);
      return probed === undefined ? 'unread' : `${probed.servers === null}|${server?.status}|${server?.tools.length}`;
    };
    const moved = names.filter((name) => read(before, name) !== read(after, name));
    if (moved.length === 0) return;
    // The keys are read from the Keychain, not the in-memory copy: after a restart that copy is empty until first used.
    const secrets = new Map(
      await Promise.all(moved.map(async (name) => [name, envSecrets(await this.storedEnv(name))] as const)),
    );
    this.store.write((_tx, emit) => {
      for (const name of moved) {
        const server = after.servers?.get(name);
        emit('connection.checked', {
          target: CheckTarget.McpServer,
          id: name,
          status:
            server?.status === 'connected'
              ? HealthStatus.Ok
              : server?.status === 'needs-auth'
                ? HealthStatus.Auth
                : HealthStatus.Fail,
          detail: server?.error ? scrubValues(server.error, secrets.get(name) ?? []) : null,
          latency_ms: null,
        });
      }
    });
  }

  /** The servers in each Repo's `.mcp.json`, with each signed-in account's reading. A name a user or local server holds wins. */
  private async projectItems(read: Read) {
    const accounts = this.accountList();
    const items: { name: string; entry: RegisteredServer; repoId: string; file: string; states: Reading[] }[] = [];
    for (const repo of this.repos?.folders() ?? []) {
      const entries = await readProject(repo.path);
      const names = entries.map((entry) => entry.name);
      for (const entry of entries) {
        const states: Reading[] = [];
        for (const account of accounts.filter((item) => item.signedIn)) {
          const probed = await this.probeOf(account, repo.path, names, read);
          // Another account is read when it becomes active.
          if (probed === undefined && account.id !== this.activeAccounts()[0]?.id) continue;
          states.push(
            probed === undefined || !probed.asked.has(entry.name)
              ? { status: HealthStatus.Checking, detail: null, tools: [] }
              : probed.servers !== null && !probed.servers.has(entry.name)
                ? {
                    status: HealthStatus.Auth,
                    detail: `${account.label}: pending approval in Claude Code`,
                    tools: [],
                    account: account.id,
                  }
                : readServer(account, probed, entry.name),
          );
        }
        items.push({ name: entry.name, entry, repoId: repo.id, file: path.join(repo.path, '.mcp.json'), states });
      }
    }
    return items;
  }

  /** Every server as the kept Probes read it; `peek` starts no Probe. */
  private async servers(peek = false): Promise<McpServer[]> {
    const read: Read = peek ? 'kept' : 'lazy';
    // What a Remove has done is read before anything is awaited, as the config below is. A check that began before a
    // Remove and ends after it sees the server in the config and no longer leaving: read at its end, the Removed row
    // would pass for a server added again outside the console and be dropped.
    const leaving = new Set(this.leaving);
    const removed = this.store.db.select().from(removedMcpServers).all();
    const views = await this.views(read);
    const disabled = new Set(
      this.store.db
        .select()
        .from(disabledMcpServers)
        .all()
        .map((row) => row.name),
    );
    const startList = new Set(await readStartList(this.startListFile));
    // A removed server only the Claude Code home still holds is left from a Remove made before the home kept every
    // server, not one added again: it stays removed, and the next copy between folders takes it out of the home.
    const leftover = (name: string) =>
      removed.some((row) => row.name === name) &&
      views.every((view) => view.account.id === HOME_ID || !view.entries.has(name));
    const userNames = [...new Set(views.flatMap((view) => [...view.entries.keys()]))].filter(
      (name) => !leaving.has(name) && !leftover(name),
    );
    const project = (await this.projectItems(read)).filter(
      (item) => !userNames.includes(item.name) && !leaving.has(item.name),
    );
    const names = [...userNames, ...project.map((item) => item.name)];
    const out: McpServer[] = [];
    const activeLabel = this.activeAccounts()[0]?.label ?? null;

    for (const name of names) {
      const owner = views.find((view) => view.entries.has(name));
      const projectItem = project.find((item) => item.name === name);
      const entry = owner?.entries.get(name) ?? projectItem?.entry;
      if (!entry) continue;
      const unwrapped = unwrapLauncher(this.config.launcher, entry.command, entry.args);
      const own = unwrapped ?? withoutCmd(entry.command, entry.args);
      // A Hosted bridge reads as the hosted server it relays to.
      const bridged = this.bridgeOf(entry);
      const transport = bridged ? (bridged.transport as McpTransport) : entry.transport;
      const target = bridged
        ? bridged.url
        : entry.transport === McpTransport.Stdio
          ? joinCommand([own.command, ...own.args])
          : (entry.url ?? '');
      const envKeys = unwrapped && !bridged ? shownEnvKeys(await this.storedEnv(name)) : [];
      const states =
        projectItem?.states ??
        views.flatMap((view) => {
          const state = view.state(name);
          return state ? [state] : [];
        });
      // Only the active account's `auth` counts: the others sign in when they become active.
      const active = this.activeAccounts()[0]?.id ?? null;
      const worst =
        states.find((s) => s.status === HealthStatus.Fail) ??
        states.find((s) => s.status === HealthStatus.Auth && (active === null || s.account === active));
      // An account still `checking` waits on its Probe; one that answered connected speaks for the server meanwhile.
      const probed = worst ??
        states.find((s) => s.status === HealthStatus.Ok) ??
        states.find((s) => s.status !== HealthStatus.Auth) ??
        states[0] ?? { status: HealthStatus.Fail, detail: 'no signed-in Claude account', tools: [] as string[] };
      const enabled = !disabled.has(name);
      const onDemand = unwrapped !== null && !bridged && entry.transport === McpTransport.Stdio;
      const secrets = [...Object.values(entry.headers), ...envSecrets(unwrapped ? await this.storedEnv(name) : {})];
      const hasHeaders = Object.keys(entry.headers).length > 0;
      const signIn: McpSignIn | null = bridged
        ? {
            holder: SignInHolder.Console,
            accounts_signed_in: [],
            accounts_missing: [],
            can_share: false,
            refused: null,
          }
        : entry.transport === McpTransport.Stdio || hasHeaders || projectItem
          ? null
          : this.perAccount(name, views, entry.oauth !== null);
      // A per-account check speaks for the account it read while that account is the one runs use.
      const kept = signIn === null ? undefined : this.checks.get(name);
      const check = kept && (kept.account === null || kept.account === activeLabel) ? kept : null;
      // A sign-in the server refused on a real call reads `auth`, whatever the Probe read.
      const reading =
        check?.result === SignedInResult.NeedsSignIn &&
        (probed.status === HealthStatus.Ok || probed.status === HealthStatus.Fail)
          ? { ...probed, status: HealthStatus.Auth, detail: check.detail }
          : probed;
      out.push({
        name,
        scope: projectItem ? McpScope.Project : entry.scope,
        repo_id: projectItem?.repoId ?? null,
        transport,
        target: scrubValues(target, secrets),
        config_file: projectItem
          ? projectItem.file
          : configFile((owner as NonNullable<typeof owner>).account.configDir),
        auth: hasHeaders ? McpAuth.Headers : transport === McpTransport.Stdio ? McpAuth.None : McpAuth.Oauth,
        status: enabled ? reading.status : HealthStatus.Off,
        status_detail: enabled && reading.detail !== null ? scrubValues(reading.detail, secrets) : null,
        tools: enabled && reading.status === HealthStatus.Ok ? reading.tools : [],
        tool_count: enabled && reading.status === HealthStatus.Ok ? reading.tools.length : 0,
        env_keys: envKeys,
        has_headers: hasHeaders,
        enabled,
        on_demand: onDemand,
        start_with_session: !onDemand || startList.has(name),
        registered: true,
        used_by: usedBy(name),
        sign_in: signIn,
        check,
      });
    }

    for (const row of removed) {
      if (names.includes(row.name)) {
        // Added again outside the console.
        this.dropRemoved(row.name);
        continue;
      }
      out.push({
        name: row.name,
        scope: row.scope,
        repo_id: null,
        transport: row.transport,
        target: row.target,
        config_file: '',
        auth: row.transport === McpTransport.Stdio ? McpAuth.None : McpAuth.Oauth,
        status: HealthStatus.Auth,
        status_detail: null,
        tools: [],
        tool_count: 0,
        env_keys: [],
        has_headers: false,
        enabled: true,
        on_demand: false,
        start_with_session: true,
        registered: false,
        used_by: usedBy(row.name),
        sign_in: null,
        check: null,
      });
    }
    return out;
  }

  /**
   * Which signed-in Claude accounts hold Claude Code's sign-in to a server: the last check of each account, else its
   * kept Probe. An account read neither way counts as missing.
   */
  private perAccount(name: string, views: Awaited<ReturnType<typeof this.views>>, pinned: boolean): McpSignIn {
    const reads = this.accountReads.get(name);
    const signedIn: string[] = [];
    const missing: string[] = [];
    // Through the Console relay one home holds the sign-in for every account.
    const relayed = this.relay?.on() === true;
    for (const view of views.filter((item) => item.account.signedIn && (!relayed || item.account.id === HOME_ID))) {
      const read = reads?.get(view.account.id) ?? view.state(name)?.status === HealthStatus.Ok;
      (read ? signedIn : missing).push(view.account.label);
    }
    const refused = this.hosted.refusal(name);
    return {
      holder: SignInHolder.PerAccount,
      accounts_signed_in: signedIn,
      accounts_missing: missing,
      can_share: this.hosted.enabled && !pinned && refused === null,
      refused,
    };
  }

  /** The server as it reads now, with a read of that one server in the background; `connection.checked` reports it. */
  private async checkLater(name: string): Promise<McpServer> {
    void this.checked(name).catch((error) => this.logger.warn(`checking ${name} failed: ${String(error)}`));
    return this.get(name);
  }

  /** Reads the one server in the active account, sends `connection.checked`, and answers as it reads now. */
  private async checked(name: string): Promise<McpServer> {
    this.require(await this.servers(true), name);
    return this.checkOne(name);
  }

  private require(servers: McpServer[], name: string): McpServer {
    const server = servers.find((item) => item.name === name);
    if (!server) throw new ApiError(404, ErrorCode.NotFound, `no MCP server named ${name}`);
    return server;
  }
}

/** The name a server goes by in messages: its Connector's, else its own. */
function labelOf(name: string): string {
  const connector = usedBy(name);
  return connector ? CONNECTOR_NAMES[connector] : name;
}

/** The Connector whose server this is. */
function usedBy(name: string): ConnectorId | null {
  const found = Object.entries(CONNECTOR_SERVERS).find(([, server]) => server?.name === name);
  return (found?.[0] as ConnectorId | undefined) ?? null;
}

/** `account` is the id of the account that read it. */
type Reading = { status: HealthStatus; detail: string | null; tools: string[]; account?: string };

/** One account's reading of a server from its Probe. */
function readServer(account: Account, probed: Probed, name: string): Reading {
  return { ...readOf(account, probed, name), account: account.id };
}

function readOf(account: Account, probed: Probed, name: string): Reading {
  if (probed.servers === null) {
    return { status: HealthStatus.Fail, detail: `${account.label}: Claude did not answer`, tools: [] };
  }
  const server = probed.servers.get(name);
  if (!server || server.status === 'disabled') {
    return { status: HealthStatus.Fail, detail: `${account.label}: Claude Code did not load it`, tools: [] };
  }
  if (server.status === 'connected') return { status: HealthStatus.Ok, detail: null, tools: server.tools };
  if (server.status === 'needs-auth') {
    return { status: HealthStatus.Auth, detail: `${account.label}: needs authentication`, tools: [] };
  }
  return {
    status: HealthStatus.Fail,
    detail: `${account.label}: ${server.error ?? 'did not finish starting'}`,
    tools: [],
  };
}

/** A blank value in an edit keeps the stored one. */
function nonBlank(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));
}

/** The names of the env vars a server is started with. */
const shownEnvKeys = (env: Record<string, string>): string[] =>
  Object.keys(env)
    .filter((key) => key !== SECRET_ENTRY)
    .sort();

/** The env var values to scrub, and the parts of a credential value a server may echo by itself. A Secret reference is no secret. */
function envSecrets(env: Record<string, string>): string[] {
  const values = Object.values(env).filter((value) => !isSecretReference(value));
  return [...values, ...values.flatMap(headerSecrets)];
}

/** An address without its closing slash, so `https://host/mcp` and `https://host/mcp/` read as one. */
function trimSlash(address: string): string {
  return address.replace(/\/+$/, '');
}
