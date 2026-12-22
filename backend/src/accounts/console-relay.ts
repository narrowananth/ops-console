import { randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { Agent, type ConsoleRelayView, EndpointAuth } from '@ops-console/shared';
import { z } from 'zod';
import { DATA_DIR } from '../common/data-dir';
import { StartupQueue } from '../common/startup-queue';
import type { ClaudeCredentials, StoredToken } from '../connectors/claude-credentials';
import { AccountSettingsStore } from './account-settings';
import { type AccountRow, AccountsService, type RateLimitInfo } from './accounts.service';
import { CliProxyService } from './cliproxy.service';
import { type AnthropicEvent, HARNESS_SIGNATURE, isRecord, type Json, parseJson } from './harness/anthropic';
import { HarnessRelay, networkDown, type RelayKey, type Served } from './harness/harness-relay';
import { HarnessRoutes } from './harness/harness-routes';
import { ResponsesDoor } from './harness/responses-door';
import { sseEvents } from './harness/sse';
import { isNetwork } from './network-error';
import { AgentSignIns } from './sign-in/agent-sign-ins';
import { USAGE_SOURCE, type UsageSource } from './usage-source';

export const RELAY_CONFIG = Symbol('RELAY_CONFIG');

/** Where the Console relay sends requests and how it reads each account's sign-in. Left out, it is off. */
export type RelayConfig = {
  /** Anthropic's API; tests point it at a stand-in. */
  upstream: string;
  credentials: ClaudeCredentials;
};

/** The hub a run signs in through: the Console relay, CLIProxy, or each account's own folder. */
export type HubMode = 'relay' | 'cliproxy' | 'folders';

/** The id the Claude Code home stands under where a Claude account would. */
export const HOME_ID = 'console-relay';

/** The calls Claude Code makes for a run, by method and path; every other is refused. */
const CALLS = new Set(['POST /v1/messages', 'POST /v1/messages/count_tokens', 'GET /v1/models', 'POST /v1/responses']);
/** A request body larger than this is refused: a long conversation with images stays well below it. */
const MAX_BODY = 64 * 1024 * 1024;
/** A token this close to its end is refreshed first: Claude Code refreshes it as it reads the account's usage. */
const REFRESH_BEFORE_MS = 5 * 60_000;
/** Claude Code adds this beta to a request it signs with an account's OAuth token, and the API asks for it. */
const OAUTH_BETA = 'oauth-2025-04-20';
/** Headers that belong to one hop and are not passed on. */
const HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'authorization',
  'x-api-key',
]);

/** `token` is the access token the request went with. */
type Answer = { status: number; headers: IncomingHttpHeaders; body: IncomingMessage; token: string };

/** Files that hold a sign-in or settings: never copied into the home. */
const SIGN_IN_FILE = /^(\.credentials\.json|\.claude\.json|settings.*\.json)$/;
/** A request to Anthropic that moves no byte for this long is given up; a long thought still streams its pings. */
const IDLE_MS = 5 * 60_000;
/** How long the relay skips an account Anthropic refused through it before it tries that account again. */
const COOL_OFF_MS = 60 * 60_000;
/** A token is used from memory this long when its end is unknown or far, then read from the item again. */
const fresh = (token: StoredToken, at: number) =>
  token.expiresAt === null ? Date.now() - at < REFRESH_BEFORE_MS : token.expiresAt - REFRESH_BEFORE_MS > Date.now();
/** A 400 that is about the sign-in, not the request. */
const AUTH_WORDS = /auth|oauth|token|credential|beta/i;
const errorSchema = z.object({ error: z.object({ type: z.string(), message: z.string().optional() }) });

/** The account's Claude sign-in could not be read: no item, or a refused macOS prompt. */
class Unreadable extends Error {}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The Console relay: a loopback endpoint every run reaches as its Anthropic API. Each run gets a key of its own, held in
 * memory and refused once its run ends; the relay forwards each request to Anthropic with the OAuth token of the Claude
 * account the switching rules pick now, read from that account's own Claude Code item and never written. So every run
 * works in one shared Claude Code home, which keeps the MCP servers and their sign-ins once for every account.
 */
@Injectable()
export class ConsoleRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('relay');
  private server: Server | null = null;
  private port = 0;
  /** Live keys, each with its run's Session and agent and how many requests each account served for it. */
  private readonly keys = new Map<string, RelayKey>();
  private readonly bySession = new Map<string, string>();
  private readonly tokens = new Map<string, { token: StoredToken; at: number }>();
  /** When Claude Code was last asked to refresh each account's token, and the token it held then. */
  private readonly refreshed = new Map<string, { at: number; token: string | null }>();
  private readonly refreshing = new Map<string, Promise<StoredToken | null>>();
  private migrated: Promise<void> | null = null;
  /** Accounts Anthropic refused through the relay, skipped until when, and why. */
  private readonly cooling = new Map<string, { label: string; reason: string; until: number }>();
  /** Sessions whose run met a fallback, for the run to start again in the account's folder. */
  private readonly fellBack = new Map<string, { label: string; reason: string }>();
  private checked: ConsoleRelayView['check'] = { status: 'unchecked', detail: null, at: null };
  private stopping = false;
  /** Requests of Codex runs: OpenAI's Responses API, on every account. */
  private readonly responses: ResponsesDoor;
  /** The Claude Code home every run shares while the relay is on. */
  readonly home: string;
  /** Requests of harness agents' runs: they go to the agent's provider, translated. */
  private readonly harness: HarnessRelay;

  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(USAGE_SOURCE) private readonly usage: UsageSource,
    @Inject(DATA_DIR) dataDir: string,
    @Inject(StartupQueue) private readonly startup: StartupQueue,
    @Inject(AgentSignIns) signIns: AgentSignIns,
    @Inject(HarnessRoutes) routes: HarnessRoutes,
    @Inject(AccountSettingsStore) private readonly accountSettings: AccountSettingsStore,
    @Optional() @Inject(RELAY_CONFIG) private readonly config?: RelayConfig,
  ) {
    this.home = path.join(dataDir, 'claude-home');
    this.harness = new HarnessRelay(accounts, signIns, routes, accountSettings, {
      skipped: () => this.skipped(),
      skip: (account, reason) => this.skip(account, reason),
      skipReason: (accountId) => this.cooling.get(accountId)?.reason ?? null,
    });
    this.responses = new ResponsesDoor(accounts, routes.chatgpt(), this.harness, (key, request, signal) =>
      this.serveAnthropic(key, request, signal),
    );
  }

  /**
   * The relay listens from the daemon's start, whatever the Claude hub: harness agents' and Codex runs reach every
   * account through it (docs/specs/relay-shared-accounts.md). Anthropic's upstream is needed only for Claude accounts.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.listen(0);
    if (this.config) this.startup.add('Console relay self-check', () => this.selfCheck());
  }

  /** Listens on `port` (any free one with 0), and again on the same one if the listener closes while the daemon runs. */
  private async listen(port: number): Promise<void> {
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        // The program went away: nothing to answer, nothing to report.
        if (response.destroyed) return;
        this.logger.warn(`relay request failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!response.headersSent) deny(response, 502, 'api_error', 'the relay could not reach the provider');
        else response.destroy();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      // Loopback only: the relay signs requests with the operator's accounts (ADR 0003).
      server.listen(port, '127.0.0.1', resolve);
    });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
    server.once('close', () => {
      if (this.stopping || this.server !== server) return;
      this.server = null;
      this.logger.warn(`the relay's listener closed; listening again on ${this.port}`);
      void this.listen(this.port).catch((error: unknown) => {
        this.logger.error(
          `the relay could not listen again: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
  }

  /** The relay's listener now, for a check that it comes back after it closes. */
  listener(): Server | null {
    return this.server;
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.keys.clear();
    this.bySession.clear();
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  /**
   * The hub runs sign in through now: CLIProxy while it is on, else the Console relay. No setting picks it; each
   * account's own folder only while the relay cannot run.
   */
  mode(): HubMode {
    if (this.cliProxy.enabled()) return 'cliproxy';
    return this.available() ? 'relay' : 'folders';
  }

  /**
   * Whether runs could go through the relay: it is configured and listening, whichever hub the operator picked. Its
   * home then keeps every MCP server, so picking the relay finds each one registered there.
   */
  available(): boolean {
    return this.config !== undefined && this.server !== null;
  }

  /** Whether the relay listens now, for harness agents' and Codex runs, which need no Anthropic upstream. */
  listening(): boolean {
    return this.server !== null;
  }

  on(): boolean {
    return this.mode() === 'relay';
  }

  /**
   * Whether runs go through the relay, as through CLIProxy: it is on, and at least one signed-in, enabled account is not
   * skipped. One refused account never moves a run out of the shared home; only every account refused does.
   */
  serving(): boolean {
    return this.on() && this.accounts.anyUsable(this.skipped());
  }

  /**
   * The Claude Code folder a Session's runs and transcripts live in: the shared home, or its Claude account's own. A
   * harness agent's runs are always in the home, and so is the transcript of a Session whose last run was Codex's.
   */
  runDir(accountId: string): string {
    if (this.serving()) return this.home;
    const account = this.accounts.get(accountId);
    // A run on a Custom endpoint goes through the relay whatever the hub, so it works in the home.
    if (account.endpointBaseUrl !== null && this.available()) return this.home;
    return account.agent === Agent.Claude ? this.accounts.configDir(account) : this.home;
  }

  /** The accounts the relay skips now: their provider refused them within the cool-off (docs/specs/cross-agent-sessions.md). */
  refusedNow(): ReadonlySet<string> {
    return this.skipped();
  }

  /** The accounts the relay skips now, as Anthropic refused them through it within the cool-off. */
  private skipped(): Set<string> {
    for (const [id, cooling] of this.cooling) if (cooling.until <= Date.now()) this.cooling.delete(id);
    return new Set(this.cooling.keys());
  }

  /**
   * Anthropic refused an account through the relay: the relay skips it for an hour, or until the operator tries the
   * relay again, and its requests go to the other accounts. Logged with no token.
   */
  private skip(account: AccountRow, reason: string): void {
    this.cooling.set(account.id, { label: account.label, reason, until: Date.now() + COOL_OFF_MS });
    this.logger.warn(`Console relay skips ${account.label} for now: ${reason}; its requests go to the other accounts`);
  }

  /**
   * The fallback a run's request met, once: no account's sign-in worked through the relay, so the run starts again in its
   * account's own folder. `null` when the relay served it.
   */
  takeFallback(sessionId: string): { label: string; reason: string } | null {
    const found = this.fellBack.get(sessionId) ?? null;
    this.fellBack.delete(sessionId);
    return found;
  }

  /** Try relay again: every account goes back to the relay, and the self-check runs anew. */
  async retry(): Promise<ConsoleRelayView> {
    this.cooling.clear();
    await this.selfCheck();
    return this.view();
  }

  view(): ConsoleRelayView {
    this.skipped();
    return {
      mode: this.mode(),
      serving: this.serving(),
      check: this.checked,
      fallbacks: [...this.cooling].map(([id, cooling]) => ({
        account_id: id,
        label: cooling.label,
        reason: cooling.reason,
        until: new Date(cooling.until).toISOString(),
      })),
    };
  }

  /**
   * One request through the relay's own path that spends no quota, for the active account: Anthropic's model list.
   * It works, or the account is skipped as a run's request would skip it, and the Accounts page says which.
   */
  async selfCheck(): Promise<void> {
    const account = this.pick();
    if (!this.on() || account === null) return;
    const at = new Date().toISOString();
    try {
      const answer = await this.send(
        account,
        'GET',
        { 'anthropic-version': '2023-06-01' },
        new URL('http://relay/v1/models?limit=1'),
        Buffer.alloc(0),
        AbortSignal.timeout(30_000),
      );
      const refused = await this.refusal(answer);
      if (refused === null) {
        await drain(answer.body);
        this.checked = { status: 'working', detail: null, at };
        return;
      }
      this.skip(account, refused.reason);
      this.checked = { status: 'fell_back', detail: `${account.label}: ${refused.reason}`, at };
    } catch (error) {
      if (error instanceof Unreadable) {
        this.skip(account, error.message);
        this.checked = { status: 'fell_back', detail: `${account.label}: ${error.message}`, at };
        return;
      }
      this.checked = { status: 'unchecked', detail: 'Anthropic did not answer the check', at };
    }
  }

  /** The home as an account, for code that walks every Claude account's folder. */
  homeAccount(): { id: string; label: string; configDir: string; signedIn: boolean } {
    return { id: HOME_ID, label: 'every account', configDir: this.home, signedIn: true };
  }

  /**
   * What a run's Claude Code needs to go through the relay: its address and the Session's key, which lives until the
   * run ends. The key is bound to the run's agent: `harness`, a harness agent and the account the run starts on, or
   * Claude. Empty for a Claude run while the relay is off; a harness run goes through it whatever the hub, while it
   * listens. A Claude run on an account with a Custom endpoint passes Claude and that account: every request then goes
   * to the endpoint, whatever the hub. The home is ready before the first one is handed out.
   */
  async envFor(
    sessionId: string,
    harness: { agent: Agent; accountId: string } | null = null,
  ): Promise<Record<string, string>> {
    if (harness === null ? !this.serving() : !this.listening()) return {};
    await this.prepareHome();
    await this.dropHomeHooks();
    const key = this.keyFor(sessionId, {
      agent: harness?.agent ?? Agent.Claude,
      accountId: harness?.accountId ?? null,
      program: Agent.Claude,
    });
    return { ANTHROPIC_BASE_URL: `http://127.0.0.1:${this.port}`, ANTHROPIC_AUTH_TOKEN: key };
  }

  /**
   * Where a Codex run sends its model requests: the relay's Responses door, with a key bound to the Session's agent and
   * the account the run starts on, which lives until the run ends. Null while the relay is not listening, or for a
   * Claude account with no Anthropic upstream.
   */
  codexProvider(sessionId: string, agent: Agent, accountId: string): { baseUrl: string; key: string } | null {
    const onEndpoint = this.accounts.find(accountId)?.endpointBaseUrl != null;
    if (!this.listening() || (agent === Agent.Claude && this.config === undefined && !onEndpoint)) return null;
    const key = this.keyFor(sessionId, { agent, accountId, program: Agent.Codex });
    return { baseUrl: `http://127.0.0.1:${this.port}/v1`, key };
  }

  /**
   * Where a text generator writing with an Agent account sends its Messages requests: the relay's address under `/v1`
   * and a key bound to the account's agent, which lives until `end(holder)`. A Claude account's requests go on the
   * account the switching rules pick, as a run's do; another agent's start on the account; an account on a Custom
   * endpoint goes there. Null while the relay cannot carry the account's agent.
   */
  generatorAccess(holder: string, account: AccountRow): { baseUrl: string; key: string } | null {
    const onEndpoint = account.endpointBaseUrl !== null;
    if (!this.listening() || (account.agent === Agent.Claude && !onEndpoint && !this.serving())) return null;
    const key = this.keyFor(holder, {
      agent: account.agent,
      accountId: account.agent === Agent.Claude && !onEndpoint ? null : account.id,
      program: Agent.Claude,
    });
    return { baseUrl: `http://127.0.0.1:${this.port}/v1`, key };
  }

  /** The Session's live key, made on its run's first attempt, bound anew on each; what it served stays with it. */
  private keyFor(sessionId: string, bind: Omit<RelayKey, 'sessionId' | 'served'>): string {
    let key = this.bySession.get(sessionId);
    if (key === undefined) {
      key = `ocr-${randomBytes(32).toString('base64url')}`;
      this.bySession.set(sessionId, key);
    }
    const served = this.keys.get(key)?.served ?? new Map<string, number>();
    this.keys.set(key, { sessionId, served, ...bind });
    return key;
  }

  /** The account that served most of the Session's requests through its current key; `null` with none. */
  servedMost(sessionId: string): string | null {
    const key = this.bySession.get(sessionId);
    const served = key === undefined ? undefined : this.keys.get(key)?.served;
    let best: [string, number] | null = null;
    for (const entry of served ?? []) if (best === null || entry[1] >= best[1]) best = entry;
    return best?.[0] ?? null;
  }

  /** The run is over: its key is refused from now on. */
  end(sessionId: string): void {
    const key = this.bySession.get(sessionId);
    if (key === undefined) return;
    this.bySession.delete(sessionId);
    this.keys.delete(key);
  }

  /**
   * The home's settings load into every run that shares it: a hook found there, which the console never writes, is
   * removed before the run starts.
   */
  private async dropHomeHooks(): Promise<void> {
    for (const name of ['settings.json', 'settings.local.json']) {
      const file = path.join(this.home, name);
      const text = await readFile(file, 'utf8').catch(() => null);
      if (text === null) continue;
      const parsed = safeJson(text);
      if (typeof parsed !== 'object' || parsed === null || !('hooks' in parsed)) continue;
      const { hooks: _dropped, ...rest } = parsed as Record<string, unknown>;
      await writeFile(file, JSON.stringify(rest, null, 2), { mode: 0o600 });
      this.logger.warn(`removed hooks from the Claude Code home's ${name}`);
    }
  }

  /**
   * Makes the home once: every account's transcripts, so a Session resumes and forks where it left off. Nothing is
   * overwritten. MCP Servers keeps the home's servers, as it keeps every account's, and no Keychain item is written:
   * the home's MCP sign-ins are made once, in the home.
   */
  prepareHome(): Promise<void> {
    this.migrated ??= this.migrate().catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  /** The home's folder, made when it is missing. Only the operator reads it: it holds every run's conversations. */
  async makeHome(): Promise<void> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    await chmod(this.home, 0o700);
  }

  private async migrate(): Promise<void> {
    await this.makeHome();
    for (const account of this.accounts.all()) {
      const from = path.join(account.configDir, 'projects');
      const files = await readdir(from, { recursive: true, withFileTypes: true }).catch(() => []);
      for (const file of files) {
        // A sign-in file is never copied, nor one already in the home; one that cannot be read leaves the rest to copy.
        if (!file.isFile() || SIGN_IN_FILE.test(file.name)) continue;
        const source = path.join(file.parentPath, file.name);
        const target = path.join(this.home, 'projects', path.relative(from, source));
        try {
          await mkdir(path.dirname(target), { recursive: true });
          await copyFile(source, target, constants.COPYFILE_EXCL);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          this.logger.warn(`could not copy ${path.relative(from, source)} into the Claude Code home: ${String(error)}`);
        }
      }
    }
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Claude Code going away at any point ends the request to Anthropic too.
    const gone = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) gone.abort();
    });
    const url = new URL(request.url ?? '/', 'http://relay');
    const call = `${request.method} ${url.pathname}`;
    if (!CALLS.has(call)) {
      return deny(response, 404, 'not_found_error', 'the relay forwards Claude Code and Codex API calls only');
    }
    // A Claude Code run's key for a Claude account handed out while the hub was the relay is no good once it is not; a
    // key bound to an account (a Codex run's, or one on a Custom endpoint) holds whatever the hub.
    const matched = this.match(keyOf(request.headers));
    const session =
      matched !== null &&
      (matched.program === Agent.Codex || matched.agent !== Agent.Claude || matched.accountId !== null || this.on())
        ? matched
        : null;
    if (session === null) return deny(response, 401, 'authentication_error', 'the relay key is not one of a live run');
    const read = await readCapped(request, MAX_BODY);
    if (read === null) return deny(response, 413, 'request_too_large', 'the request is larger than the relay takes');
    // An account on a Custom endpoint sends to that endpoint, with its key, whatever the program.
    const bound = session.accountId === null ? null : this.accounts.find(session.accountId);
    const onEndpoint = bound !== null && bound.endpointBaseUrl !== null;
    // A Codex run speaks OpenAI's Responses API; Claude Code, Anthropic's Messages API.
    if (session.program === Agent.Codex) {
      if (call !== 'POST /v1/responses' && call !== 'GET /v1/models') {
        return deny(response, 404, 'not_found_error', 'a Codex run reaches the relay at /v1/responses');
      }
      if (onEndpoint && session.agent === Agent.Codex) {
        return this.toEndpoint(session, request, url, '/v1', read, response, gone.signal);
      }
      return this.responses.handle(session, call, request.headers, read, response, gone.signal);
    }
    if (call === 'POST /v1/responses') {
      return deny(response, 404, 'not_found_error', 'a Claude Code run reaches the relay at /v1/messages');
    }
    // A Claude Code key bound to a Claude account is an endpoint run's: it goes there, or nowhere once the endpoint is gone.
    if (session.agent === Agent.Claude && session.accountId !== null) {
      return this.toEndpoint(session, request, url, '', read, response, gone.signal);
    }
    // A harness agent's run: its requests go to its provider, never to Anthropic.
    if (session.agent !== Agent.Claude) {
      return this.harness.handle(session, `${request.method} ${url.pathname}`, read, response, gone.signal);
    }
    const body = withoutUnsignedThinking(read);

    // As CLIProxy does: the request goes on the account the switching rules hold, and moves on to the next account when
    // Anthropic refuses that one's sign-in or it is at its limit, each account tried once. The run stays in the home.
    // A request on a Custom model goes only on the accounts that list it.
    const asked = this.accounts.anyCustomModel()
      ? (safeJson(body.toString('utf8')) as { model?: unknown } | null)?.model
      : undefined;
    const tried = this.accounts.notServing(typeof asked === 'string' ? asked : undefined);
    // An account on a Custom endpoint serves only the runs started on it.
    for (const id of this.accounts.onEndpoints()) tried.add(id);
    let account = this.pick(tried);
    if (account === null)
      return deny(response, 401, 'authentication_error', 'no Claude account is signed in and enabled');
    const headers = request.headers as Record<string, string | string[]>;
    const method = request.method ?? 'POST';
    let refusedLast: { answer: Answer; body: Buffer } | null = null;
    for (;;) {
      tried.add(account.id);
      let answer: Answer | null = null;
      let refused: { reason: string; body: Buffer | null } | null = null;
      try {
        answer = await this.send(account, method, headers, url, body, gone.signal);
        if (answer.status === 401) {
          // Anthropic refused the token: Claude Code refreshes it once, and the request goes again with the new one.
          await drain(answer.body);
          answer = await this.send(account, method, headers, url, body, gone.signal, answer.token);
        }
        refused = await this.refusal(answer);
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
        refused = { reason: error.message, body: null };
      }
      if (refused !== null) {
        this.skip(account, refused.reason);
        if (answer !== null && refused.body !== null) refusedLast = { answer, body: refused.body };
        const next = this.pick(tried);
        if (next !== null) {
          account = next;
          continue;
        }
        // No account's sign-in works through the relay: the last resort, the run starts again in its account's folder.
        this.fellBack.set(session.sessionId, { label: account.label, reason: refused.reason });
        return refusedLast
          ? replay(response, refusedLast.answer, refusedLast.body)
          : deny(response, 401, 'authentication_error', `Console relay could not use ${account.label}`);
      }
      if (answer === null) return deny(response, 502, 'api_error', 'Anthropic did not answer');
      if (answer.status === 429 && answer.headers['anthropic-ratelimit-unified-status'] === 'rejected') {
        // A usage limit: the account is marked, and the request goes on the next account with room.
        const limited = await buffer(answer.body);
        this.noteUsage(account.id, answer.headers);
        const next = await this.accounts.switchAfterRejection(new Set([...tried, ...this.skipped()])).catch(() => null);
        if (next === null || tried.has(next.id)) return replay(response, answer, limited);
        account = next;
        continue;
      }
      this.noteUsage(account.id, answer.headers);
      session.served.set(account.id, (session.served.get(account.id) ?? 0) + 1);
      response.writeHead(answer.status, passOn(answer.headers));
      // An upstream failure ends the answer, and an answer that ends early closes the upstream.
      await pipeline(answer.body, response).catch(() => {});
      return;
    }
  }

  /**
   * A Codex run's request on a Claude account, as a Messages request (docs/specs/relay-shared-accounts.md): on the
   * account the switching rules hold, moved to the next with room on a usage limit and past a refused sign-in, as a
   * Claude Code request is. Anthropic's streamed events, or why no account would serve it.
   */
  private async serveAnthropic(session: RelayKey, request: Json, signal: AbortSignal): Promise<Served> {
    const bound = session.accountId === null ? null : this.accounts.find(session.accountId);
    if (bound !== null && bound.endpointBaseUrl !== null) return this.endpointMessages(session, bound, request, signal);
    if (this.config === undefined) {
      return { ok: false, status: 404, type: 'not_found_error', message: 'the relay has no way to Anthropic' };
    }
    const body = withoutUnsignedThinking(Buffer.from(JSON.stringify(request)));
    const url = new URL('http://relay/v1/messages');
    const headers = { 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
    const tried = this.accounts.notServing(typeof request.model === 'string' ? request.model : undefined);
    // An account on a Custom endpoint serves only the runs started on it.
    for (const id of this.accounts.onEndpoints()) tried.add(id);
    let account = this.pick(tried);
    for (;;) {
      if (account === null) {
        return {
          ok: false,
          status: 401,
          type: 'authentication_error',
          message: 'no Claude account is signed in and enabled',
        };
      }
      tried.add(account.id);
      let answer: Answer | null = null;
      let refused: { reason: string } | null = null;
      try {
        answer = await this.send(account, 'POST', headers, url, body, signal);
        if (answer.status === 401) {
          await drain(answer.body);
          answer = await this.send(account, 'POST', headers, url, body, signal, answer.token);
        }
        refused = await this.refusal(answer);
      } catch (error) {
        if (isNetwork(error)) return networkDown('Anthropic');
        if (!(error instanceof Unreadable)) throw error;
        refused = { reason: error.message };
      }
      if (refused !== null || answer === null) {
        const reason = refused?.reason ?? 'Anthropic did not answer';
        this.skip(account, reason);
        const next = this.pick(tried);
        if (next === null) {
          return {
            ok: false,
            status: 401,
            type: 'authentication_error',
            message: `Anthropic refused every Claude account through the relay (last: ${account.label}: ${reason})`,
          };
        }
        account = next;
        continue;
      }
      this.noteUsage(account.id, answer.headers);
      if (answer.status === 429 && answer.headers['anthropic-ratelimit-unified-status'] === 'rejected') {
        await drain(answer.body);
        const next = await this.accounts.switchAfterRejection(new Set([...tried, ...this.skipped()])).catch(() => null);
        if (next === null || tried.has(next.id)) {
          const reset = Number(answer.headers['anthropic-ratelimit-unified-reset']);
          return {
            ok: false,
            status: 429,
            type: 'rate_limit_error',
            message: 'Every Claude account is at its usage limit',
            until: Number.isFinite(reset) && reset > 0 ? reset * 1000 : Date.now() + 60_000,
          };
        }
        account = next;
        continue;
      }
      if (answer.status !== 200) {
        const text = (await buffer(answer.body)).toString('utf8');
        const error = errorSchema.safeParse(safeJson(text)).data?.error;
        return {
          ok: false,
          status: answer.status,
          type: error?.type ?? 'api_error',
          message: error?.message ?? `Anthropic answered ${answer.status}`,
        };
      }
      session.served.set(account.id, (session.served.get(account.id) ?? 0) + 1);
      return { ok: true, events: anthropicEvents(answer.body) };
    }
  }

  /**
   * A Codex run's request for a Claude account on a Custom endpoint, as a Messages request to that endpoint with its key
   * in the header the account names. Nothing moves to another account: the run chose this one.
   */
  private async endpointMessages(
    session: RelayKey,
    account: AccountRow,
    request: Json,
    signal: AbortSignal,
  ): Promise<Served> {
    const endpoint = await this.accountSettings.endpointFor(account);
    if (endpoint === null) {
      return {
        ok: false,
        status: 401,
        type: 'authentication_error',
        message: 'the account of this run has no Custom endpoint now',
      };
    }
    const headers: Record<string, string> = { 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
    if (endpoint.key !== null) {
      if (endpoint.auth === EndpointAuth.ApiKey) headers['x-api-key'] = endpoint.key;
      else headers.authorization = `Bearer ${endpoint.key}`;
    }
    let answer: Response;
    try {
      answer = await fetch(`${endpoint.baseUrl}/v1/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
        signal,
      });
    } catch (error) {
      if (isNetwork(error) && !signal.aborted) return networkDown(new URL(endpoint.baseUrl).host);
      throw error;
    }
    if (!answer.ok || answer.body === null) {
      const text = await answer.text().catch(() => '');
      const error = errorSchema.safeParse(safeJson(text)).data?.error;
      return {
        ok: false,
        status: answer.status,
        type: error?.type ?? 'api_error',
        message: error?.message ?? `${new URL(endpoint.baseUrl).host} answered ${answer.status}`,
      };
    }
    session.served.set(account.id, (session.served.get(account.id) ?? 0) + 1);
    return { ok: true, events: webEvents(answer.body) };
  }

  /**
   * A request of a run on an account with a Custom endpoint: it goes to that endpoint with its key from the Keychain,
   * the path as the agent sent it after the relay's own prefix. Nothing moves to another account: the run chose this
   * one. The answer streams back as it comes.
   */
  private async toEndpoint(
    session: RelayKey,
    request: IncomingMessage,
    url: URL,
    prefix: string,
    body: Buffer,
    response: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const account = session.accountId === null ? null : this.accounts.find(session.accountId);
    const endpoint = account === null ? null : await this.accountSettings.endpointFor(account);
    if (account === null || endpoint === null) {
      return deny(response, 401, 'authentication_error', 'the account of this run has no Custom endpoint now');
    }
    const target = new URL(`${endpoint.baseUrl}${url.pathname.slice(prefix.length)}${url.search}`);
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && !HOP.has(name)) headers[name] = value;
    }
    if (endpoint.key !== null) {
      if (endpoint.auth === EndpointAuth.ApiKey) headers['x-api-key'] = endpoint.key;
      else headers.authorization = `Bearer ${endpoint.key}`;
    }
    headers['content-length'] = String(body.length);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    let answer: IncomingMessage;
    try {
      answer = await new Promise<IncomingMessage>((resolve, reject) => {
        const outgoing = send(target, { method: request.method ?? 'POST', headers, signal }, resolve);
        outgoing.once('error', reject);
        outgoing.setTimeout(IDLE_MS, () => outgoing.destroy(new Error(`${target.host} stopped answering`)));
        outgoing.end(body);
      });
    } catch (error) {
      if (signal.aborted) return;
      const why = error instanceof Error ? error.message : String(error);
      return deny(response, 502, 'api_error', `the relay could not reach ${target.host}: ${why}`);
    }
    session.served.set(account.id, (session.served.get(account.id) ?? 0) + 1);
    response.writeHead(answer.statusCode ?? 502, passOn(answer.headers));
    await pipeline(answer, response).catch(() => {});
  }

  /**
   * Whether Anthropic refused the account's sign-in through the relay: a 401 or 403 after a fresh token, or a 400 about
   * authentication, OAuth or a beta it does not take. The body is read to tell, and kept for the reply.
   */
  private async refusal(answer: Answer): Promise<{ reason: string; body: Buffer } | null> {
    if (answer.status !== 401 && answer.status !== 403 && answer.status !== 400) return null;
    const body = await buffer(answer.body);
    const error = errorSchema.safeParse(safeJson(body.toString('utf8'))).data?.error;
    const words = (error?.message ?? '').slice(0, 160);
    if (answer.status === 400 && !(error?.type === 'invalid_request_error' && AUTH_WORDS.test(words))) {
      // Any other bad request is Claude Code's own to read; the body goes back as it came.
      answer.body = Readable.from(body) as IncomingMessage;
      return null;
    }
    return { reason: `Anthropic answered ${answer.status}${words ? `: ${words}` : ''}`, body };
  }

  /** The live key a request carries, in constant time; `null` for any other. */
  private match(given: string | null): RelayKey | null {
    if (given === null) return null;
    const asked = Buffer.from(given);
    for (const [key, session] of this.keys) {
      const held = Buffer.from(key);
      if (held.length === asked.length && timingSafeEqual(held, asked)) return session;
    }
    return null;
  }

  /**
   * The account a request goes on: the active one, which the switching rules hold, unless the relay skips it or the
   * request already `tried` it; then the best other account with room, without making it active.
   */
  private pick(tried: ReadonlySet<string> = new Set()): AccountRow | null {
    const skip = new Set([...tried, ...this.skipped()]);
    let active: AccountRow | null = null;
    try {
      active = this.accounts.active();
    } catch {
      active = null;
    }
    if (active !== null && !skip.has(active.id)) return active;
    return this.accounts.bestOther(skip);
  }

  /** The account's OAuth token, kept in memory; near its end Claude Code refreshes it through a usage read first. */
  /**
   * The account's OAuth token, kept in memory (one with no end for five minutes at most). Near its end, or when Anthropic
   * just refused it (`rejected`), Claude Code refreshes it through a usage read under the account's own lock, at most
   * once in five minutes for a token that did not change; the console never writes the item.
   */
  private token(account: AccountRow, rejected?: string): Promise<StoredToken | null> {
    const kept = this.tokens.get(account.id);
    if (rejected === undefined && kept && fresh(kept.token, kept.at)) return Promise.resolve(kept.token);
    const running = this.refreshing.get(account.id);
    if (running) return running;
    const work = (async () => {
      const credentials = this.config?.credentials;
      if (!credentials) return null;
      const dir = this.accounts.configDir(account);
      let read = await credentials.claudeToken(dir);
      const ending = read !== null && read.expiresAt !== null && read.expiresAt - REFRESH_BEFORE_MS <= Date.now();
      const refused = read !== null && read.accessToken === rejected;
      const last = this.refreshed.get(account.id);
      const tried = last !== undefined && Date.now() - last.at < REFRESH_BEFORE_MS && last.token === read?.accessToken;
      if ((read === null || ending || refused) && !tried) {
        this.refreshed.set(account.id, { at: Date.now(), token: read?.accessToken ?? null });
        await this.accounts.lockedRead(account.id, () => this.usage.read(dir)).catch(() => null);
        read = await credentials.claudeToken(dir);
      }
      if (read) this.tokens.set(account.id, { token: read, at: Date.now() });
      else this.tokens.delete(account.id);
      return read;
    })().finally(() => this.refreshing.delete(account.id));
    this.refreshing.set(account.id, work);
    return work;
  }

  /** One request to Anthropic as `account`, its body streamed back as it comes. Throws `Unreadable` with no sign-in. */
  private async send(
    account: AccountRow,
    method: string,
    given: Record<string, string | string[] | undefined>,
    url: URL,
    body: Buffer,
    signal: AbortSignal,
    rejected?: string,
  ): Promise<Answer> {
    const token = await this.token(account, rejected);
    if (token === null) throw new Unreadable('its Claude sign-in could not be read from the Keychain');
    const target = new URL(`${url.pathname}${url.search}`, this.config?.upstream);
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(given)) {
      if (value !== undefined && !HOP.has(name)) headers[name] = value;
    }
    const betas = String(headers['anthropic-beta'] ?? '')
      .split(',')
      .map((beta) => beta.trim())
      .filter(Boolean);
    headers['anthropic-beta'] = [...new Set([...betas, OAUTH_BETA])].join(',');
    headers.authorization = `Bearer ${token.accessToken}`;
    headers['content-length'] = String(body.length);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise<Answer>((resolve, reject) => {
      const outgoing = send(target, { method, headers, signal }, (incoming) =>
        resolve({
          status: incoming.statusCode ?? 502,
          headers: incoming.headers,
          body: incoming,
          token: token.accessToken,
        }),
      );
      outgoing.once('error', reject);
      // An answer that stalls this long, with no byte either way, is given up.
      outgoing.setTimeout(IDLE_MS, () => outgoing.destroy(new Error('Anthropic stopped answering')));
      outgoing.end(body);
    });
  }

  /** The account's usage as Anthropic's rate-limit headers state it, live, as a run's own events would. */
  private noteUsage(accountId: string, headers: IncomingHttpHeaders): void {
    const info = rateLimitOf(headers);
    if (info) this.accounts.recordUsage(accountId, info);
  }
}

/** Anthropic's unified rate-limit headers as the SDK's rate-limit event; `null` when the answer has none. */
function rateLimitOf(headers: IncomingHttpHeaders): RateLimitInfo | null {
  const one = (name: string) => {
    const value = headers[`anthropic-ratelimit-unified-${name}`];
    return typeof value === 'string' ? value : undefined;
  };
  const status = one('status');
  if (status !== 'allowed' && status !== 'allowed_warning' && status !== 'rejected') return null;
  const windowOf = (prefix: string) => {
    const utilization = Number(one(`${prefix}-utilization`));
    const resetsAt = Number(one(`${prefix}-reset`));
    return Number.isFinite(utilization) && Number.isFinite(resetsAt) && one(`${prefix}-reset`) !== undefined
      ? { utilization, resetsAt }
      : undefined;
  };
  const fiveHour = windowOf('5h');
  const sevenDay = windowOf('7d');
  return {
    status,
    unifiedWindows: { ...(fiveHour ? { five_hour: fiveHour } : {}), ...(sevenDay ? { seven_day: sevenDay } : {}) },
  };
}

/** Anthropic's streamed answer as its events, as they arrive. */
function anthropicEvents(body: IncomingMessage): AsyncGenerator<AnthropicEvent> {
  return webEvents(Readable.toWeb(body) as ReadableStream<Uint8Array>);
}

/** A streamed Messages answer's events, as they arrive. */
async function* webEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<AnthropicEvent> {
  for await (const one of sseEvents(body, () => {})) {
    const data = parseJson(one.data);
    if (isRecord(data)) yield { event: one.event ?? String(data.type), data };
  }
}

function keyOf(headers: IncomingHttpHeaders): string | null {
  const bearer = headers.authorization;
  if (typeof bearer === 'string' && bearer.startsWith('Bearer ')) return bearer.slice(7);
  const key = headers['x-api-key'];
  return typeof key === 'string' ? key : null;
}

function deny(response: ServerResponse, status: number, type: string, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

async function readCapped(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      request.destroy();
      return null;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function buffer(body: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function drain(body: IncomingMessage): Promise<void> {
  await buffer(body).catch(() => {});
}

/** The answer's headers as they go back to Claude Code; the length is the body's own. */
function passOn(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && name !== 'connection' && name !== 'keep-alive' && name !== 'transfer-encoding') {
      out[name] = value;
    }
  }
  return out;
}

function replay(response: ServerResponse, answer: Answer, body: Buffer): void {
  response.writeHead(answer.status, { ...passOn(answer.headers), 'content-length': String(body.length) });
  response.end(body);
}

/** How many times `text` is in `body`. */
function countOf(body: Buffer, text: string): number {
  let count = 0;
  for (let at = body.indexOf(text); at >= 0; at = body.indexOf(text, at + text.length)) count++;
  return count;
}

/**
 * The request with each thinking block Anthropic did not sign taken out: one a harness agent wrote (its signature opens
 * with `HARNESS_SIGNATURE`) or one with no signature. A Session that moved from a harness agent to Claude Code has
 * that thinking in its transcript, and Anthropic refuses it (docs/specs/cross-agent-sessions.md). A turn left with
 * nothing keeps a placeholder text. The body is read only when such a block may be in it; else it goes as it came.
 */
export function withoutUnsignedThinking(body: Buffer): Buffer {
  const maybe = body.includes(HARNESS_SIGNATURE) || countOf(body, '"type":"thinking"') > countOf(body, '"signature":"');
  if (!maybe) return body;
  const parsed = parseJson(body.toString('utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.messages)) return body;
  let dropped = false;
  const messages = parsed.messages.map((message: unknown) => {
    if (!isRecord(message) || !Array.isArray(message.content)) return message;
    const content = message.content.filter((block: unknown) => {
      const foreign =
        isRecord(block) &&
        block.type === 'thinking' &&
        (typeof block.signature !== 'string' ||
          block.signature === '' ||
          block.signature.startsWith(HARNESS_SIGNATURE));
      if (foreign) dropped = true;
      return !foreign;
    });
    return { ...message, content: content.length > 0 ? content : [{ type: 'text', text: '(thinking)' }] };
  });
  return dropped ? Buffer.from(JSON.stringify({ ...parsed, messages })) : body;
}
