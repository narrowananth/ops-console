import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  AGENT_NAME,
  Agent,
  type AgentAccountsSetting,
  agentAccountsSettingSchema,
  CLIPROXY_ACCOUNT_ID,
  type ClaudeAccount,
  ErrorCode,
  type RemovedClaudeAccount,
  SignInVia,
  type SmartPick,
  SwitchReason,
  type UsageRead,
} from '@ops-console/shared';
import { asc, eq, max, ne } from 'drizzle-orm';
import { z } from 'zod';
import { RunRegistry } from '../agent/runs';
import { emitSessionUpdated } from '../agent/sessions.service';
import { Transcripts } from '../agent/transcripts';
import { type AuthLogin, CLAUDE_CLI, type ClaudeCli, LOGIN_TIMEOUT_MS } from '../claude-cli/claude-cli';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { StartupQueue } from '../common/startup-queue';
import { claudeAccounts, nowIso, removedClaudeAccounts, sessions } from '../db/schema';
import { type Emit, STORE, type Store, type Tx } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { CliProxyService } from './cliproxy.service';
import { AgentSignIns } from './sign-in/agent-sign-ins';
import { type AccountUsage, effectivePct, formatNumber, freeAt, smartRank, usedUp } from './smart-rank';
import { USAGE_SOURCE, type UsageReading, type UsageSource, usageFailure } from './usage-source';

const AGENT_ACCOUNTS = 'agent_accounts';

/** The Held account: the operator's Use, which Smart usage and Auto-switch leave alone until it is used up. */
const HELD_ACCOUNT = 'agent_account_hold';
const heldSchema = z.string().min(1).nullable();

/** The operator's Use for each agent other than Claude Code, by agent; Claude Code's lives in `agent_accounts`. */
const OTHER_ACTIVE = 'agent_active_accounts';
const otherActiveSchema = z.record(z.string(), z.string());

/** Until the account signs in; then its label is the email Claude reports. */
const NEW_ACCOUNT_LABEL = 'New account';

/**
 * How often each signed-in account's usage is read, so idle accounts show it too. Anthropic's usage endpoint answers
 * 429 to a client that asks every few seconds, and Claude Code then holds off for minutes.
 */
const USAGE_POLL_MS = 5 * 60_000;
/** An account whose usage could not be read is left alone for twice as long each time, up to this. */
const USAGE_BACKOFF_MAX_MS = 60 * 60_000;
/** The operator's Refresh asks Anthropic about an account at most this often; inside the window it returns the last read. */
const USAGE_READ_GAP_MS = 30_000;
/** Rate-limit events arrive with every message; Auto-switch looks at most this often for them. */
const AUTO_SWITCH_EVERY_MS = 10_000;

export type AccountRow = typeof claudeAccounts.$inferSelect;

const windowSchema = z.object({ utilization: z.number(), resetsAt: z.number() });

/**
 * The SDK's rate-limit event. Its documented fields carry one window at a time; the per-window numbers in
 * `unifiedWindows` are undocumented and may be missing, in which case the last values stay.
 */
export const rateLimitInfoSchema = z
  .object({
    status: z.enum(['allowed', 'allowed_warning', 'rejected']),
    resetsAt: z.number().optional(),
    rateLimitType: z.string().optional(),
    utilization: z.number().optional(),
    unifiedWindows: z
      .object({ five_hour: windowSchema.optional(), seven_day: windowSchema.optional() })
      .loose()
      .optional(),
  })
  .loose();

export type RateLimitInfo = z.infer<typeof rateLimitInfoSchema>;

type Window = z.infer<typeof windowSchema>;

function windowOf(info: RateLimitInfo, name: 'five_hour' | 'seven_day'): Window | undefined {
  const fromWindows = info.unifiedWindows?.[name];
  if (fromWindows) return fromWindows;
  if (info.rateLimitType === name && info.utilization !== undefined && info.resetsAt !== undefined) {
    return { utilization: info.utilization, resetsAt: info.resetsAt };
  }
  return undefined;
}

/**
 * How long a sign-in by link waits. Longer than one in this Mac's browser: the link goes to someone else, who signs in
 * and sends the code back.
 */
const LINK_LOGIN_TIMEOUT_MS = 15 * 60_000;

/** How long a pasted code waits for the CLI's answer before the request returns with the sign-in still going. */
const CODE_ANSWER_MS = 60_000;

type Login = {
  abort: AbortController;
  cli: AuthLogin;
  /** Set for a sign-in by link. */
  link: { url: string | null; expiresAt: string } | null;
  /** A code went to the CLI: a failure is the code turned down, and `submitCode` starts a new link. */
  codeSent: boolean;
  outcome: Promise<ApiError | Error | null>;
};

const signInLink = (login: Login | undefined): ClaudeAccount['sign_in_link'] =>
  login?.link ? { url: login.link.url, expires_at: login.link.expiresAt } : null;

/**
 * The code to hand the CLI: as pasted, or `<code>#<state>` from the address of the page Anthropic showed it on.
 * Anything else is passed on as it is, for the CLI to turn down.
 */
function signInCode(pasted: string): string {
  const text = pasted.trim();
  if (!/^https?:\/\//.test(text)) return text;
  try {
    const url = new URL(text);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (code && state) return `${code}#${state}`;
  } catch {}
  return text;
}

const usageOf = (row: AccountRow): AccountUsage => ({
  id: row.id,
  signedIn: row.signedIn,
  enabled: row.enabled,
  fiveHourPct: row.fiveHourPct,
  fiveHourResetsAt: row.fiveHourResetsAt,
  weeklyPct: row.weeklyPct,
  weeklyResetsAt: row.weeklyResetsAt,
});

@Injectable()
export class AccountsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('accounts');
  /** Sign-ins waiting on the operator, by account id. */
  private readonly logins = new Map<string, Login>();
  private usageTimer: NodeJS.Timeout | undefined;
  /** Usage reads waiting or going. Reads run one at a time, in the order asked. */
  private reads = 0;
  private readsTail: Promise<unknown> = Promise.resolve();
  /** Per account, when its usage was last asked of Anthropic and why that failed, if it did. */
  private readonly usageReadAt = new Map<string, number>();
  private readonly usageErrors = new Map<string, ClaudeAccount['usage_error']>();
  /** Accounts whose last usage read failed: how many in a row, and when the timer may try again. */
  private readonly usageFailures = new Map<string, { count: number; retryAt: number }>();
  /** Per account, when a rate-limit event last ran Auto-switch, and the run waiting for the quiet time to pass. */
  private readonly eventSwitchAt = new Map<string, number>();
  private readonly eventSwitchTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(CLAUDE_CLI) private readonly claude: ClaudeCli,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(USAGE_SOURCE) private readonly usageSource: UsageSource,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(StartupQueue) private readonly startup: StartupQueue,
    @Inject(AgentSignIns) private readonly signIns: AgentSignIns,
  ) {
    registry.register({
      key: AGENT_ACCOUNTS,
      schema: agentAccountsSettingSchema,
      default: { active_account_id: null, auto_switch: true, threshold: 95, smart_usage: true },
      // The operator turned Smart usage or Auto-switch on or off, or moved the threshold: that choice replaces the hold.
      onChange: () => {
        this.hold(null);
        this.autoSwitch();
      },
    });
    registry.register({ key: HELD_ACCOUNT, schema: heldSchema, default: null });
    registry.register({ key: OTHER_ACTIVE, schema: otherActiveSchema, default: {} });
  }

  onApplicationBootstrap(): void {
    this.startup.add('first usage read', () => this.pollUsage(true));
    this.usageTimer = setInterval(() => void this.pollUsage(true), USAGE_POLL_MS);
    this.usageTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.usageTimer);
    for (const timer of this.eventSwitchTimers.values()) clearTimeout(timer);
    for (const login of this.logins.values()) login.abort.abort();
    this.signIns.cancelAll();
  }

  /** Auto-switch or Smart usage is on: runs move between accounts, and a run every account stopped resumes at reset. */
  switching(): boolean {
    const setting = this.setting();
    return setting.auto_switch || setting.smart_usage;
  }

  setting(): AgentAccountsSetting {
    return this.settings.get(AGENT_ACCOUNTS, agentAccountsSettingSchema);
  }

  get(id: string): AccountRow {
    const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Claude account');
    return row;
  }

  /** The account runs go under. */
  active(): AccountRow {
    const row = this.activeRow();
    if (!row?.signedIn || !row.enabled) {
      const disabled = this.rows().some((one) => one.signedIn && !one.enabled);
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        disabled && !this.rows().some((one) => one.signedIn && one.enabled)
          ? 'every Claude account is disabled; enable one in Settings › Accounts'
          : 'no Claude account is signed in; add one in Settings › Accounts',
      );
    }
    return row;
  }

  /**
   * The account a run of `agent` goes under. Through CLIProxy a Claude Code run's need not be signed in: CLIProxy signs
   * the run in, and the account only lends its folder, which holds the conversations and the MCP servers. Another
   * agent's run goes under that agent's active account.
   */
  forRun(agent: Agent = Agent.Claude): AccountRow {
    if (agent !== Agent.Claude) {
      const id = this.otherActive(agent);
      if (id === null) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `no ${AGENT_NAME[agent]} account is signed in and enabled; add one in Settings › Accounts`,
        );
      }
      return this.get(id);
    }
    if (!this.cliProxy.enabled()) return this.active();
    this.cliProxy.assertReady();
    const row = this.activeRow() ?? this.rows()[0];
    if (!row) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        "runs through CLIProxy keep their conversations and MCP servers in a Claude account's folder: add one first",
      );
    }
    return row;
  }

  /** The id of the account runs go under, signed in or not; `null` before the first account. */
  activeId(): string | null {
    return this.setting().active_account_id;
  }

  /** Every account with its config dir, in list order. */
  all(): { id: string; label: string; configDir: string; signedIn: boolean }[] {
    return this.rows().map((row) => ({
      id: row.id,
      label: row.label,
      configDir: this.configDir(row),
      signedIn: row.signedIn,
    }));
  }

  /** The account's `CLAUDE_CONFIG_DIR`. */
  configDir(account: AccountRow): string {
    if (account.configDir === null) throw new Error(`Claude account ${account.id} has no config dir`);
    return account.configDir;
  }

  list(): {
    data: ClaudeAccount[];
    meta: {
      next_cursor: null;
      active_account_id: string | null;
      smart_pick: SmartPick | null;
      active_by_agent: Record<Agent, string | null>;
      smart_pick_by_agent: Record<Agent, SmartPick | null>;
      removed: RemovedClaudeAccount[];
    };
  } {
    const setting = this.setting();
    const rows = this.rows();
    const now = new Date();
    const { ranked, notes } = smartRank(rows.map(usageOf), setting.threshold, now);
    const top = ranked[0];
    const smartPick =
      setting.smart_usage && top
        ? {
            account_id: top.id,
            reason: `${formatNumber(top.weeklyLeft)}% of its weekly quota is left and it resets in ${formatNumber(top.days)} days, use it first`,
          }
        : null;
    return {
      data: [
        ...rows.map((row) => ({
          ...this.view(row, now),
          is_active: row.id === setting.active_account_id,
          ...(setting.smart_usage ? { smart_note: notes.get(row.id) ?? '' } : {}),
        })),
        ...this.otherRows().map((row) => ({
          ...this.view(row, now),
          is_active: row.id === this.otherActive(row.agent),
        })),
      ],
      meta: {
        next_cursor: null,
        active_account_id: setting.active_account_id,
        smart_pick: smartPick,
        active_by_agent: Object.fromEntries(
          Object.values(Agent).map((agent) => [
            agent,
            agent === Agent.Claude ? setting.active_account_id : this.otherActive(agent),
          ]),
        ) as Record<Agent, string | null>,
        smart_pick_by_agent: Object.fromEntries(
          Object.values(Agent).map((agent) => [agent, agent === Agent.Claude ? smartPick : null]),
        ) as Record<Agent, SmartPick | null>,
        removed: this.removed(),
      },
    };
  }

  /** The accounts the operator removed, kept so the usage they spent still reads by email. */
  removed(): RemovedClaudeAccount[] {
    return this.store.db
      .select()
      .from(removedClaudeAccounts)
      .orderBy(asc(removedClaudeAccounts.removedAt))
      .all()
      .map((row) => ({ id: row.id, email: row.email, label: row.label, removed_at: row.removedAt }));
  }

  one(id: string): ClaudeAccount {
    const account = this.list().data.find((row) => row.id === id);
    if (!account) throw new ApiError(404, ErrorCode.NotFound, 'no such Claude account');
    return account;
  }

  /** Called with an account's id when it is added and when it turns signed in. */
  private readonly readyListeners: ((id: string) => Promise<void>)[] = [];

  /**
   * `listener` runs when an account is added and when it turns signed in, before either answers: MCP Servers
   * registers every server there.
   */
  onAccountReady(listener: (id: string) => Promise<void>): void {
    this.readyListeners.push(listener);
  }

  private async ready(id: string): Promise<void> {
    await Promise.all(this.readyListeners.map((listener) => listener(id)));
  }

  /** Usage reads and token refreshes under way, by account: Claude Code refreshes the token as it reads usage. */
  private readonly accountLocks = new Map<string, Promise<unknown>>();

  /** Runs `work` once no other usage read or token refresh of the account is under way, so two never race. */
  lockedRead<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const before = this.accountLocks.get(accountId) ?? Promise.resolve();
    const run = before.then(work, work);
    const tail = run.catch(() => {});
    this.accountLocks.set(accountId, tail);
    void tail.then(() => {
      if (this.accountLocks.get(accountId) === tail) this.accountLocks.delete(accountId);
    });
    return run;
  }

  /**
   * A new account with its own folder under the data directory. A Claude Code account signs in with Anthropic's own
   * flow; any other agent's through the console's sign-in.
   */
  async add(agent: Agent = Agent.Claude): Promise<{ account: ClaudeAccount; sign_in_command: string | null }> {
    const id = crypto.randomUUID();
    const configDir = path.join(this.dataDir, 'accounts', id);
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    this.store.write((tx) => {
      const last = tx
        .select({ position: max(claudeAccounts.position) })
        .from(claudeAccounts)
        .get();
      tx.insert(claudeAccounts)
        .values({ id, agent, label: NEW_ACCOUNT_LABEL, configDir, position: (last?.position ?? 0) + 1 })
        .run();
    });
    if (agent !== Agent.Claude) return { account: this.one(id), sign_in_command: null };
    await this.ready(id);
    return { account: this.one(id), sign_in_command: `CLAUDE_CONFIG_DIR='${configDir}' claude auth login` };
  }

  /**
   * Starts Anthropic's sign-in for the account; the account is checked when it finishes. `browser` opens the page in
   * a browser tab on this Mac. `link` opens nothing: the account carries a link to sign in on from any browser, and
   * the code Anthropic shows there comes back through `submitCode`. One already waiting is stopped and replaced.
   */
  async startLogin(id: string, via: SignInVia = SignInVia.Browser, apiKey?: string): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (this.signIns.handles(account.agent)) return this.startAgentLogin(account, via, apiKey);
    this.logins.get(id)?.abort.abort();
    const abort = new AbortController();
    const byLink = via === SignInVia.Link;
    const timeoutMs = byLink ? LINK_LOGIN_TIMEOUT_MS : LOGIN_TIMEOUT_MS;
    const cli = this.claude.authLogin(this.configDir(account), abort.signal, { openBrowser: !byLink, timeoutMs });
    const login: Login = {
      abort,
      cli,
      link: byLink ? { url: null, expiresAt: new Date(Date.now() + timeoutMs).toISOString() } : null,
      codeSent: false,
      outcome: Promise.resolve(null),
    };
    this.logins.set(id, login);
    login.outcome = this.login(account, login);
    if (login.link) {
      cli.link.then(
        (url) => {
          if (this.logins.get(id) !== login || !login.link) return;
          login.link.url = url;
          this.emitCurrent(id);
        },
        () => {},
      );
    }
    this.emitCurrent(id);
    return this.one(id);
  }

  /**
   * The console's own sign-in for an agent other than Claude Code (ported from CLIProxyAPI): the account carries the
   * page to open and any code, and is checked once the provider answers. The tokens go to the Keychain.
   */
  private async startAgentLogin(account: AccountRow, via: SignInVia, apiKey?: string): Promise<ClaudeAccount> {
    const agent = account.agent;
    if (!this.signIns.handles(agent)) throw new Error('Claude Code signs in through its CLI');
    const sign = await this.signIns.start(agent, account.id, via, apiKey);
    void sign.done
      .then(async (tokens) => {
        if (this.signIns.waiting(account.id) !== sign) return;
        await this.signIns.save(agent, account.id, tokens);
        this.signIns.settled(account.id, sign);
        await this.check(account.id);
      })
      .catch(async (error: unknown) => {
        const current = this.signIns.waiting(account.id) === sign;
        this.signIns.settled(account.id, sign);
        if (current) {
          this.logger.warn(
            `signing in "${account.label}" failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          await this.discardIfNew(account.id);
        }
      })
      .finally(() => this.emitCurrent(account.id));
    this.emitCurrent(account.id);
    return this.one(account.id);
  }

  /** Stops the sign-in. An account that never signed in is deleted with it. */
  async cancelLogin(id: string): Promise<void> {
    this.get(id);
    this.logins.get(id)?.abort.abort();
    this.signIns.cancel(id);
    await this.discardIfNew(id);
  }

  /**
   * Hands the CLI the code Anthropic showed after a sign-in through the account's link, and answers once the CLI
   * took it or turned it down. The CLI ends its sign-in on a code it turns down, so the account gets a new link.
   */
  async submitCode(id: string, pasted: string): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (this.signIns.handles(account.agent)) {
      this.signIns.submit(id, pasted.trim());
      return this.one(id);
    }
    const login = this.logins.get(id);
    if (!login?.link) throw new ApiError(409, ErrorCode.InvalidState, 'no sign-in by link is waiting for this account');
    login.codeSent = true;
    login.cli.sendCode(signInCode(pasted));
    const failure = await Promise.race([
      login.outcome,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), CODE_ANSWER_MS).unref()),
    ]);
    if (failure === null) return this.one(id);
    // An account that signed in as one already added is signed out, and deleted when new.
    if (failure instanceof ApiError && failure.status === 409) throw failure;
    if (login.abort.signal.aborted) throw new ApiError(409, ErrorCode.InvalidState, 'the sign-in was stopped');
    await this.startLogin(id, SignInVia.Link);
    throw new ApiError(
      422,
      ErrorCode.ValidationFailed,
      `${failure.message} The old link no longer works: send the new one.`,
    );
  }

  /** Ends with `null` once the account signed in and was checked, or with why it did not. */
  private async login(account: AccountRow, login: Login): Promise<ApiError | Error | null> {
    let failure: ApiError | Error | null = null;
    try {
      await login.cli.done;
      await this.check(account.id);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      if (!login.abort.signal.aborted) this.logger.warn(`signing in "${account.label}" failed: ${failure.message}`);
    } finally {
      // A replaced sign-in must not clear the one that replaced it.
      if (this.logins.get(account.id) === login) this.logins.delete(account.id);
      this.emitCurrent(account.id);
    }
    // A cancel deletes through `cancelLogin`, and a turned-down code starts a new link through `submitCode`. A
    // sign-in the operator declined, or that failed or timed out, ends here.
    if (failure && !login.abort.signal.aborted && !login.codeSent) await this.discardIfNew(account.id);
    return failure;
  }

  /** Deletes an account that was added but never signed in, so an abandoned sign-in leaves no row behind. */
  private async discardIfNew(id: string): Promise<void> {
    const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
    if (!row || row.signedIn || row.email !== null || row.label !== NEW_ACCOUNT_LABEL) return;
    try {
      await this.remove(id);
    } catch (error) {
      this.logger.warn(`removing "${row.label}" failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Reads the account's sign-in. A signed-in account forgets its last failed read and the pause after it, and its usage
   * is read next, waiting behind a read going. `readAfter` is off for the check a read makes of an account that
   * answered as someone else, so the two cannot call each other in a loop.
   */
  async check(id: string, readAfter = true): Promise<ClaudeAccount> {
    const before = this.get(id);
    if (this.signIns.handles(before.agent)) return this.checkAgent(before);
    const status = await this.claude.authStatus(this.configDir(before));
    const same = (a: string | null, b: string | null) =>
      a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
    // A Claude account is added once: an account that signs in as one already signed in elsewhere is signed out again.
    const twin = status.signedIn
      ? this.rows().find((row) => row.id !== id && row.signedIn && same(row.email, status.email))
      : undefined;
    if (twin && !same(before.email, status.email)) return this.rejectTwin(before, status.email ?? '');
    if (status.signedIn && readAfter) {
      this.usageErrors.delete(id);
      this.usageFailures.delete(id);
    }
    this.store.write((tx, emit) => {
      const row = tx
        .update(claudeAccounts)
        .set({
          signedIn: status.signedIn,
          email: status.email,
          plan: status.plan,
          lastCheckedAt: nowIso,
          ...(status.email ? { label: status.email } : {}),
        })
        .where(eq(claudeAccounts.id, id))
        .returning()
        .get();
      if (row) this.emitUpdated(emit, row);
    });
    // The active account is always signed in: the first account to sign in becomes active, and so does one that signs
    // in while the active one is signed out. An active account that signs out hands over, or leaves none active.
    const active = this.activeRow();
    if (status.signedIn && this.get(id).enabled && id !== active?.id && !active?.signedIn)
      this.switchTo(id, SwitchReason.Manual);
    else if (!status.signedIn) this.handOver(id);
    if (status.signedIn && readAfter) void this.enqueueRead(() => this.readUsage(id, 'forced'));
    if (status.signedIn && !before.signedIn) await this.ready(id);
    this.autoSwitch();
    return this.one(id);
  }

  /**
   * Signs `account` out of what it just signed in as, deletes it when it is new. Its usage goes too: readings since
   * the twin signed in there were the twin's.
   */
  private async rejectTwin(account: AccountRow, email: string): Promise<never> {
    await this.claude.authLogout(this.configDir(account));
    this.store.write((tx, emit) => {
      const row = tx
        .update(claudeAccounts)
        .set({
          signedIn: false,
          email: null,
          plan: null,
          lastCheckedAt: nowIso,
          fiveHourPct: null,
          fiveHourResetsAt: null,
          weeklyPct: null,
          weeklyResetsAt: null,
          usageSeenAt: null,
        })
        .where(eq(claudeAccounts.id, account.id))
        .returning()
        .get();
      if (row) this.emitUpdated(emit, row);
    });
    this.handOver(account.id);
    await this.discardIfNew(account.id);
    throw new ApiError(409, ErrorCode.InvalidState, `${email} is already added`);
  }

  /**
   * An account the console signs in itself: signed in while the Keychain holds its tokens, refreshed first when they
   * are near their end. A refresh the provider refuses signs it out. An email already signed in for the same agent is
   * signed out again, and the new account removed.
   */
  private async checkAgent(before: AccountRow): Promise<ClaudeAccount> {
    const agent = before.agent;
    if (!this.signIns.handles(agent)) throw new Error('Claude Code accounts are checked through its CLI');
    const tokens = await this.signIns.fresh(agent, before.id);
    const twin =
      tokens === null
        ? undefined
        : this.otherRows().find(
            (row) =>
              row.agent === agent &&
              row.id !== before.id &&
              row.signedIn &&
              row.email?.toLowerCase() === tokens.email.toLowerCase(),
          );
    if (tokens !== null && twin && before.email?.toLowerCase() !== tokens.email.toLowerCase()) {
      await this.signIns.drop(agent, before.id);
      await this.discardIfNew(before.id);
      throw new ApiError(409, ErrorCode.InvalidState, `${tokens.email} is already added`);
    }
    this.store.write((tx, emit) => {
      const row = tx
        .update(claudeAccounts)
        .set({
          signedIn: tokens !== null,
          email: tokens?.email ?? before.email,
          plan: tokens?.plan ?? null,
          lastCheckedAt: nowIso,
          ...(tokens ? { label: tokens.email } : {}),
        })
        .where(eq(claudeAccounts.id, before.id))
        .returning()
        .get();
      if (row) this.emitUpdated(emit, row);
    });
    return this.one(before.id);
  }

  /** Every account of agents other than Claude Code, in list order. Claude Code's switching never sees them. */
  private otherRows(): AccountRow[] {
    return this.store.db
      .select()
      .from(claudeAccounts)
      .where(ne(claudeAccounts.agent, Agent.Claude))
      .orderBy(asc(claudeAccounts.position))
      .all();
  }

  /** The operator's Use for the agent while that account is signed in and enabled; else its first such account. */
  private otherActive(agent: Agent): string | null {
    const usable = this.otherRows().filter((row) => row.agent === agent && row.signedIn && row.enabled);
    const picked = this.settings.get(OTHER_ACTIVE, otherActiveSchema)[agent];
    return usable.find((row) => row.id === picked)?.id ?? usable[0]?.id ?? null;
  }

  /** Refreshes each signed-in account the console signs in itself whose tokens near their end; one failing skips. */
  private async refreshAgentSignIns(): Promise<void> {
    for (const row of this.otherRows()) {
      if (!row.signedIn) continue;
      await this.checkAgent(row).catch((error: unknown) => {
        this.logger.debug(
          `sign-in of "${row.label}" not checked: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  /** An active account that signed out hands over to the next signed-in one, or leaves none active. */
  private handOver(id: string): void {
    if (id !== this.activeRow()?.id) return;
    const next = this.rows().find((row) => row.id !== id && row.signedIn && row.enabled);
    if (next) this.switchTo(next.id, SwitchReason.Manual);
    else this.clearActive();
  }

  /** Signs the account out of its config dir. */
  async logout(id: string): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (this.signIns.handles(account.agent)) {
      this.signIns.cancel(id);
      await this.signIns.drop(account.agent, id);
      return this.check(id);
    }
    if (this.runs.onAccount(id))
      throw new ApiError(409, ErrorCode.InvalidState, 'a run on this account is still going');
    this.logins.get(id)?.abort.abort();
    await this.claude.authLogout(this.configDir(account));
    return this.check(id);
  }

  /**
   * The operator's Enable or Disable. A disabled account stays signed in; no run starts or moves onto it. Disabling the
   * active account hands over to the account Auto-switch would pick, else any enabled signed-in one, else none.
   * Enabling with no account active makes this one active, so runs can start again.
   */
  setEnabled(id: string, enabled: boolean): ClaudeAccount {
    if (this.cliProxy.enabled()) throw new ApiError(409, ErrorCode.InvalidState, 'CLIProxy picks the account');
    const account = this.get(id);
    if (account.enabled === enabled) return this.one(id);
    this.store.write((tx, emit) => {
      const row = tx.update(claudeAccounts).set({ enabled }).where(eq(claudeAccounts.id, id)).returning().get();
      if (row) this.emitUpdated(emit, row);
    });
    if (account.agent !== Agent.Claude) return this.one(id);
    if (!enabled && id === this.setting().active_account_id) {
      const next = this.candidate(id) ?? this.rows().find((row) => row.id !== id && row.signedIn && row.enabled)?.id;
      if (next) this.switchTo(next, SwitchReason.Disabled);
      else this.clearActive();
    } else if (enabled && account.signedIn && this.setting().active_account_id === null) {
      this.switchTo(id, SwitchReason.Manual);
    }
    this.autoSwitch();
    return this.one(id);
  }

  /** The account a run's usage counts for: `cliproxy` for a Claude Code run through CLIProxy, which picks the account itself. */
  attributedTo(accountId: string): string {
    if (!this.cliProxy.enabled()) return accountId;
    const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, accountId)).get();
    return row && row.agent !== Agent.Claude ? accountId : CLIPROXY_ACCOUNT_ID;
  }

  /**
   * The operator's Use: `smart` when the account is the Smart pick, `manual` otherwise. A manual Use makes it the Held
   * account; Use of the Smart pick hands the choice back to Smart usage.
   */
  activate(id: string): ClaudeAccount {
    const account = this.get(id);
    if (!account.signedIn) throw new ApiError(409, ErrorCode.InvalidState, 'the account is not signed in');
    if (!account.enabled) throw new ApiError(409, ErrorCode.InvalidState, 'the account is disabled; enable it first');
    if (account.agent !== Agent.Claude) {
      const picked = this.settings.get(OTHER_ACTIVE, otherActiveSchema);
      this.store.write((tx: Tx, emit) => {
        this.settings.set(tx, OTHER_ACTIVE, { ...picked, [account.agent]: id });
        emit('settings.updated', { keys: [OTHER_ACTIVE] });
        const row = tx.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
        if (row) this.emitUpdated(emit, row);
      });
      return this.one(id);
    }
    const smart = this.list().meta.smart_pick?.account_id === id;
    const held = smart ? null : id;
    if (id !== this.setting().active_account_id)
      this.switchTo(id, smart ? SwitchReason.Smart : SwitchReason.Manual, held);
    else this.hold(held);
    return this.one(id);
  }

  /** Records a rate-limit event from a run under `accountId`; may move the active account (Behavior 24). */
  recordUsage(accountId: string, info: RateLimitInfo): void {
    const fiveHour = windowOf(info, 'five_hour');
    const weekly = windowOf(info, 'seven_day');
    const asWindow = (window: Window | undefined) =>
      window ? { pct: window.utilization * 100, resetsAt: new Date(window.resetsAt * 1000).toISOString() } : null;
    const changed = this.writeUsage(accountId, { fiveHour: asWindow(fiveHour), weekly: asWindow(weekly) }, true);
    // A rejected run switches with reason `rate_limited` when it ends (Behavior 26).
    if (changed && info.status !== 'rejected') this.autoSwitchSoon(accountId);
  }

  /** Records the windows a run of an agent other than Claude Code reported for `accountId`; a missing one keeps its last values. */
  recordWindows(accountId: string, reading: Omit<UsageReading, 'email'>): void {
    this.writeUsage(accountId, reading, true);
  }

  /** Auto-switch for an account's stream of events: the first goes at once, the rest wait until the quiet time passed. */
  private autoSwitchSoon(accountId: string): void {
    if (this.eventSwitchTimers.has(accountId)) return;
    const wait = (this.eventSwitchAt.get(accountId) ?? 0) + AUTO_SWITCH_EVERY_MS - Date.now();
    const run = () => {
      this.eventSwitchAt.set(accountId, Date.now());
      this.autoSwitch();
    };
    if (wait <= 0) {
      run();
      return;
    }
    const timer = setTimeout(() => {
      this.eventSwitchTimers.delete(accountId);
      run();
    }, wait);
    timer.unref();
    this.eventSwitchTimers.set(accountId, timer);
  }

  /**
   * The timer's read (`scheduled`) and a read that ignores both waits, for tests and the read after a sign-in. Both leave
   * the read going alone. The timer's also leaves an account alone for longer after each failure, and for 30 seconds
   * after any read of it.
   */
  async pollUsage(scheduled = false): Promise<void> {
    await this.refreshAgentSignIns();
    if (this.reads > 0) return;
    await this.enqueueRead(() => this.readUsage(null, scheduled ? 'scheduled' : 'forced'));
  }

  /**
   * The operator's Refresh: one account, or every signed-in one with `null`. Waits behind a read going, ignores the
   * failure backoff, and leaves an account read in the last `USAGE_READ_GAP_MS` as it is.
   */
  async refreshUsage(id: string | null): Promise<UsageRead> {
    if (id !== null) this.get(id);
    const { asked, held } = await this.enqueueRead(() => this.readUsage(id, 'manual'));
    const accounts = this.list().data.filter((account) => id === null || account.id === id);
    const readAt = Math.max(0, ...accounts.map((account) => this.usageReadAt.get(account.id) ?? 0));
    return {
      accounts,
      read_at: readAt > 0 ? new Date(readAt).toISOString() : null,
      throttled: asked === 0 && held > 0,
    };
  }

  private enqueueRead<T>(read: () => Promise<T>): Promise<T> {
    this.reads++;
    const run = this.readsTail.then(read).finally(() => this.reads--);
    this.readsTail = run.catch(() => {});
    return run;
  }

  /**
   * Reads the usage of the signed-in accounts from Anthropic (Behavior 22a), one after another. An account with a run
   * going is skipped: its run reports usage itself. One failing account keeps its last values and its error.
   */
  private async readUsage(
    only: string | ReadonlySet<string> | null,
    mode: 'scheduled' | 'forced' | 'manual',
    decideAfter = true,
  ): Promise<{ asked: number; held: number }> {
    let asked = 0;
    let held = 0;
    const picked = (id: string) => only === null || (typeof only === 'string' ? id === only : only.has(id));
    const rows = this.rows().filter((row) => row.signedIn && row.configDir !== null && picked(row.id));
    for (const row of rows) {
      if (this.runs.onAccount(row.id)) continue;
      if (mode === 'scheduled' && (this.usageFailures.get(row.id)?.retryAt ?? 0) > Date.now()) continue;
      if (mode !== 'forced' && Date.now() - (this.usageReadAt.get(row.id) ?? 0) < USAGE_READ_GAP_MS) {
        held++;
        continue;
      }
      asked++;
      this.usageReadAt.set(row.id, Date.now());
      try {
        const reading = await this.lockedRead(row.id, () => this.usageSource.read(this.configDir(row)));
        if (!reading) continue;
        // The folder signed in as someone else, such as through a `/login`: the numbers are not this account's.
        if (reading.email && row.email && reading.email.toLowerCase() !== row.email.toLowerCase()) {
          this.logger.warn(`"${row.label}" is signed in as ${reading.email}; checking it again`);
          await this.check(row.id, false);
          continue;
        }
        this.usageFailures.delete(row.id);
        this.usageErrors.delete(row.id);
        this.writeUsage(row.id, reading);
      } catch (error) {
        const count = (this.usageFailures.get(row.id)?.count ?? 0) + 1;
        const wait = Math.min(USAGE_POLL_MS * 2 ** count, USAGE_BACKOFF_MAX_MS);
        this.usageFailures.set(row.id, { count, retryAt: Date.now() + wait });
        const failure = usageFailure(error);
        this.usageErrors.set(row.id, { ...failure, at: new Date().toISOString() });
        this.emitCurrent(row.id);
        this.logger.debug(`usage of "${row.label}" not read: ${failure.message}`);
      }
    }
    if (decideAfter) this.decide();
    return { asked, held };
  }

  /**
   * The live check before an account counts as spent or is picked: a fresh read of every signed-in account but those in
   * `exclude`, queued behind any read going. An account read in the last `USAGE_READ_GAP_MS` keeps that read.
   */
  async liveCheck(exclude: ReadonlySet<string> = new Set()): Promise<void> {
    const ids = new Set(this.rows().flatMap((row) => (exclude.has(row.id) ? [] : [row.id])));
    await this.enqueueRead(() => this.readUsage(ids, 'manual', false));
  }

  /**
   * A full read from Anthropic carries both windows, so it replaces what was stored, a limit included. Windows missing
   * from a partial reading (a run's rate-limit event) keep their last values. With `skipSame`, numbers equal to the
   * stored ones write nothing. Returns whether the numbers changed.
   */
  private writeUsage(accountId: string, reading: UsageReading, skipSame = false): boolean {
    if (skipSame) {
      const had = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, accountId)).get();
      const same = (window: UsageReading['fiveHour'], pct: number | null, resetsAt: string | null) =>
        window === null || (window.pct === pct && window.resetsAt === resetsAt);
      if (
        had &&
        same(reading.fiveHour, had.fiveHourPct, had.fiveHourResetsAt) &&
        same(reading.weekly, had.weeklyPct, had.weeklyResetsAt)
      )
        return false;
    }
    this.store.write((tx, emit) => {
      const row = tx
        .update(claudeAccounts)
        .set({
          ...(reading.fiveHour
            ? { fiveHourPct: reading.fiveHour.pct, fiveHourResetsAt: reading.fiveHour.resetsAt }
            : {}),
          ...(reading.weekly ? { weeklyPct: reading.weekly.pct, weeklyResetsAt: reading.weekly.resetsAt } : {}),
          usageSeenAt: nowIso,
        })
        .where(eq(claudeAccounts.id, accountId))
        .returning()
        .get();
      if (row) this.emitUpdated(emit, row);
    });
    return true;
  }

  /**
   * After a run was rejected for a limit: the account to resume on, or `null` when Auto-switch and Smart usage are off or every account
   * the run has not `tried` (the rejected one among them) is used up. The active account comes first while it has room,
   * since the operator or another run picked it; then the best-ranked; then the accounts with no usage read yet; once
   * every one is past the threshold, the one with the most room left below 100%. A live read of each account comes
   * first, so a limit stored before a reset does not count. Moving makes the account active with reason `rate_limited`.
   */
  async switchAfterRejection(tried: ReadonlySet<string>): Promise<AccountRow | null> {
    if (!this.switching()) return null;
    await this.liveCheck(tried);
    const setting = this.setting();
    const { ranked, unread } = this.order(tried);
    // Every account is past the threshold: the second pass spends what each has left.
    const open = ranked.length + unread.length > 0 ? [...ranked, ...unread] : this.spare(tried);
    const active = setting.active_account_id;
    const next = active !== null && open.includes(active) ? active : (open[0] ?? null);
    if (next === null) return null;
    if (next !== active) this.switchTo(next, SwitchReason.RateLimited);
    return this.get(next);
  }

  /** When the first used-up account has room again, for a run that found none; null when neither Auto-switch nor Smart usage is on, or no reset is known. */
  earliestReset(): string | null {
    return this.switching() ? (this.firstFree()?.at ?? null) : null;
  }

  /** The spent account (100%) that has room again first, and when; null when none is spent or no reset is known. */
  firstFree(now = new Date()): { at: string; accountId: string } | null {
    const free = this.rows()
      .filter((row) => row.signedIn && row.enabled)
      .flatMap((row) => {
        const at = freeAt(usageOf(row), 100, now);
        return at === null ? [] : [{ at, accountId: row.id }];
      });
    return free.sort((a, b) => a.at.localeCompare(b.at))[0] ?? null;
  }

  /**
   * For a run resuming at a reset: the active account when it has room at `now`, else the best account with room, made
   * active with reason `auto`. Null when every account is still used up; one with no usage read does not count.
   */
  roomAt(now: Date): AccountRow | null {
    const { ranked } = this.order(new Set(), now);
    const open = ranked.length > 0 ? ranked : this.spare(new Set(), now);
    const active = this.setting().active_account_id;
    if (active !== null && open.includes(active)) return this.get(active);
    const next = open[0];
    if (next === undefined) return null;
    this.switchTo(next, SwitchReason.Auto);
    return this.get(next);
  }

  /**
   * After a run under `accountId` failed to authenticate: its saved sign-in no longer works, though `claude auth
   * status` may still read signed in (an expired token that cannot refresh). Marks it signed out, hands the active
   * role to the account Auto-switch would pick, else any signed-in one, with reason `sign_in_failed`, and returns the account to resume on, or `null`.
   */
  signInFailed(accountId: string): AccountRow | null {
    this.store.write((tx, emit) => {
      const row = tx
        .update(claudeAccounts)
        .set({ signedIn: false, lastCheckedAt: nowIso })
        .where(eq(claudeAccounts.id, accountId))
        .returning()
        .get();
      if (row) this.emitUpdated(emit, row);
    });
    if (accountId === this.activeRow()?.id) {
      // The account Auto-switch would pick, else any signed-in one: one under its limit beats the first in the list.
      const next =
        this.candidate(accountId) ?? this.rows().find((row) => row.id !== accountId && row.signedIn && row.enabled)?.id;
      if (next) this.switchTo(next, SwitchReason.SignInFailed);
      else this.clearActive();
    }
    const active = this.activeRow();
    return active?.signedIn && active.id !== accountId ? active : null;
  }

  /**
   * Each Session on the account moves its transcript to the account that stays active first (Behavior 27). Removing
   * the active account hands over to another signed-in one, or leaves none active.
   */
  async remove(id: string): Promise<void> {
    const account = this.get(id);
    if (this.signIns.handles(account.agent)) {
      if (this.runs.onAccount(id))
        throw new ApiError(409, ErrorCode.InvalidState, 'a run on this account is still going');
      this.signIns.cancel(id);
      this.store.write((tx, emit) => {
        // Its Sessions keep their conversation; their next run goes on the agent's active account.
        const updated = tx
          .update(sessions)
          .set({ accountId: null })
          .where(eq(sessions.accountId, id))
          .returning()
          .all();
        for (const session of updated) emitSessionUpdated(emit, session);
        tx.delete(claudeAccounts).where(eq(claudeAccounts.id, id)).run();
        if (account.email !== null || account.label !== NEW_ACCOUNT_LABEL) {
          tx.insert(removedClaudeAccounts)
            .values({ id, agent: account.agent, email: account.email, label: account.label, removedAt: nowIso })
            .run();
        }
        emit('account.removed', { account_id: id });
      });
      await this.signIns.drop(account.agent, id);
      await rm(this.configDir(account), { recursive: true, force: true });
      return;
    }
    if (this.runs.onAccount(id))
      throw new ApiError(409, ErrorCode.InvalidState, 'a run on this account is still going');
    this.logins.get(id)?.abort.abort();
    const wasActive = id === this.setting().active_account_id;
    const target = wasActive
      ? (this.rows().find((row) => row.id !== id && row.signedIn && row.enabled) ?? null)
      : this.activeRow();
    const moved = this.store.db.select().from(sessions).where(eq(sessions.accountId, id)).all();
    for (const session of moved) {
      if (session.sdkSessionId !== null && target) {
        await this.transcripts.copy(session.sdkSessionId, this.configDir(account), this.configDir(target));
      }
    }
    if (account.signedIn) await this.claude.authLogout(this.configDir(account));
    if (wasActive) {
      if (target) this.switchTo(target.id, SwitchReason.Manual);
      else this.clearActive();
    }
    this.store.write((tx, emit) => {
      const updated = tx
        .update(sessions)
        .set({ accountId: target?.id ?? null })
        .where(eq(sessions.accountId, id))
        .returning()
        .all();
      for (const session of updated) emitSessionUpdated(emit, session);
      tx.delete(claudeAccounts).where(eq(claudeAccounts.id, id)).run();
      // One that never signed in spent nothing, so there is no history to name.
      if (account.email !== null || account.label !== NEW_ACCOUNT_LABEL) {
        tx.insert(removedClaudeAccounts)
          .values({ id, email: account.email, label: account.label, removedAt: nowIso })
          .run();
      }
      emit('account.removed', { account_id: id });
    });
    await rm(this.configDir(account), { recursive: true, force: true });
  }

  /**
   * Smart usage moves to the Smart pick on its own; otherwise Auto-switch moves off an account once it is used up. The
   * Held account stays until it is used up; then the hold ends and the usual pick follows.
   */
  private autoSwitch(): void {
    this.decide();
    // An account counts as spent on stored numbers only until a live read says otherwise, as after a reset on claude.ai.
    const setting = this.setting();
    const now = new Date();
    const limited = this.rows().some(
      (row) => row.signedIn && row.enabled && usedUp(usageOf(row), setting.threshold, now),
    );
    if (!limited || !this.switching() || this.cliProxy.enabled()) return;
    void this.liveCheck()
      .then(() => this.decide())
      .catch((error: unknown) => {
        this.logger.debug(`live usage check failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  /** The move Smart usage or Auto-switch makes on the numbers stored now. */
  private decide(): void {
    // CLIProxy picks the account itself.
    if (this.cliProxy.enabled()) return;
    const setting = this.setting();
    const active = this.activeRow();
    const now = new Date();
    if (active && this.held() === active.id) {
      if (!usedUp(usageOf(active), setting.threshold, now)) return;
      this.hold(null);
    }
    const pick = setting.smart_usage ? this.list().meta.smart_pick : null;
    if (pick && pick.account_id !== setting.active_account_id) {
      this.switchTo(pick.account_id, SwitchReason.Smart);
      return;
    }
    if (!this.switching() || !active) return;
    const failed = this.signInRefused(active.id);
    if (!failed && !usedUp(usageOf(active), setting.threshold, now)) return;
    const next = this.candidate(active.id);
    if (next !== null) {
      this.switchTo(next, SwitchReason.Auto);
      return;
    }
    // Second pass: every account is past the threshold. The active one is spent to 100%, then the one with most room.
    if (!failed && !usedUp(usageOf(active), 100, now)) return;
    const spare = this.spare(new Set([active.id]), now)[0];
    if (spare !== undefined) this.switchTo(spare, SwitchReason.Auto);
  }

  /** The account's last usage read failed because its sign-in no longer works: no run goes on it. */
  private signInRefused(id: string): boolean {
    return this.usageErrors.get(id)?.reason === 'auth';
  }

  /**
   * The second pass, once every account is past the threshold: the signed-in, enabled accounts not in `exclude` with
   * room left below 100%, most room first.
   */
  private spare(exclude: ReadonlySet<string>, now = new Date()): string[] {
    return this.rows()
      .filter(
        (row) =>
          !exclude.has(row.id) &&
          row.signedIn &&
          row.enabled &&
          !this.signInRefused(row.id) &&
          row.fiveHourPct !== null &&
          !usedUp(usageOf(row), 100, now),
      )
      .map((row) => {
        const fiveHour = effectivePct(row.fiveHourPct, row.fiveHourResetsAt, now) ?? 0;
        const weekly = effectivePct(row.weeklyPct, row.weeklyResetsAt, now) ?? 0;
        return { id: row.id, room: 100 - Math.max(fiveHour, weekly) };
      })
      .sort((a, b) => b.room - a.room)
      .map((one) => one.id);
  }

  /** Whether any account not in `exclude` is signed in and enabled, used up or not. */
  anyUsable(exclude: ReadonlySet<string>): boolean {
    return this.rows().some((row) => !exclude.has(row.id) && row.signedIn && row.enabled);
  }

  /**
   * The account a request moves to when the active one cannot take it: the best ranked of the signed-in, enabled
   * accounts not in `exclude`, then one with no usage read yet, then the one with most room below 100%. It is not made
   * active. Null when none is left.
   */
  bestOther(exclude: ReadonlySet<string>): AccountRow | null {
    const { ranked, unread } = this.order(exclude);
    const id = ranked[0] ?? unread[0] ?? this.spare(exclude)[0] ?? null;
    return id === null ? null : this.get(id);
  }

  /** The best account to move to that is not `excludeId`, among those with known usage; null when none has room. */
  private candidate(excludeId: string): string | null {
    return this.order(new Set([excludeId])).ranked[0] ?? null;
  }

  /**
   * The signed-in, enabled accounts not in `exclude` and not used up. `ranked` holds those with usage read, best first:
   * the Smart rank when Smart usage is on, otherwise lowest 5-hour usage first. `unread` holds the rest.
   */
  private order(exclude: ReadonlySet<string>, now = new Date()): { ranked: string[]; unread: string[] } {
    const setting = this.setting();
    const open = this.rows().filter(
      (row) =>
        !exclude.has(row.id) &&
        row.signedIn &&
        row.enabled &&
        !this.signInRefused(row.id) &&
        !usedUp(usageOf(row), setting.threshold, now),
    );
    const read = (row: AccountRow) => row.fiveHourPct !== null && (!setting.smart_usage || row.weeklyPct !== null);
    const ranked = setting.smart_usage
      ? smartRank(open.map(usageOf), setting.threshold, now).ranked.map((one) => one.id)
      : open
          .filter(read)
          .map((row) => ({ id: row.id, used: effectivePct(row.fiveHourPct, row.fiveHourResetsAt, now) ?? 0 }))
          .sort((a, b) => a.used - b.used)
          .map((one) => one.id);
    return { ranked, unread: open.filter((row) => !read(row)).map((row) => row.id) };
  }

  private held(): string | null {
    return this.settings.get(HELD_ACCOUNT, heldSchema);
  }

  /** Sets or ends the Held account. */
  private hold(id: string | null): void {
    if (this.held() === id) return;
    this.store.write((tx: Tx, emit) => {
      this.settings.set(tx, HELD_ACCOUNT, id);
      emit('settings.updated', { keys: [HELD_ACCOUNT] });
    });
  }

  /** Makes `to` the active account; `held` is the Held account after it, so any other move ends the hold. */
  private switchTo(to: string, reason: SwitchReason, held: string | null = null): void {
    const setting = this.setting();
    const from = this.activeRow();
    this.store.write((tx: Tx, emit) => {
      this.settings.set(tx, AGENT_ACCOUNTS, { ...setting, active_account_id: to });
      this.settings.set(tx, HELD_ACCOUNT, held);
      // The first sign-in has no account to move from.
      if (from) {
        emit('account.switched', {
          from: from.id,
          to,
          reason,
          five_hour_pct: effectivePct(from.fiveHourPct, from.fiveHourResetsAt, new Date()),
        });
      }
      emit('settings.updated', { keys: [AGENT_ACCOUNTS, HELD_ACCOUNT] });
    });
  }

  private clearActive(): void {
    const setting = this.setting();
    this.store.write((tx: Tx, emit) => {
      this.settings.set(tx, AGENT_ACCOUNTS, { ...setting, active_account_id: null });
      emit('settings.updated', { keys: [AGENT_ACCOUNTS] });
    });
  }

  /** Claude Code's accounts in list order: the ones its runs, usage reads and switching work on. */
  private rows(): AccountRow[] {
    return this.store.db
      .select()
      .from(claudeAccounts)
      .where(eq(claudeAccounts.agent, Agent.Claude))
      .orderBy(asc(claudeAccounts.position))
      .all();
  }

  private activeRow(): AccountRow | null {
    const id = this.setting().active_account_id;
    return id === null ? null : this.get(id);
  }

  private view(row: AccountRow, now: Date): Omit<ClaudeAccount, 'is_active' | 'smart_note'> {
    const waiting = this.signIns.waiting(row.id);
    return {
      id: row.id,
      agent: row.agent,
      label: row.label,
      position: row.position,
      signed_in: row.signedIn,
      signing_in: this.logins.has(row.id) || waiting !== null,
      enabled: row.enabled,
      sign_in_link: waiting ? { url: waiting.url, expires_at: waiting.expiresAt } : signInLink(this.logins.get(row.id)),
      sign_in_code: waiting?.code ?? null,
      sign_in_paste: waiting?.paste ?? false,
      email: row.email,
      plan: row.plan,
      five_hour_pct: effectivePct(row.fiveHourPct, row.fiveHourResetsAt, now),
      five_hour_resets_at: row.fiveHourResetsAt,
      weekly_pct: effectivePct(row.weeklyPct, row.weeklyResetsAt, now),
      weekly_resets_at: row.weeklyResetsAt,
      usage_seen_at: row.usageSeenAt,
      usage_error: this.usageErrors.get(row.id) ?? null,
      last_checked_at: row.lastCheckedAt,
      created_at: row.createdAt,
    };
  }

  private emitCurrent(id: string): void {
    this.store.write((_tx, emit) => {
      const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
      if (row) this.emitUpdated(emit, row);
    });
  }

  private emitUpdated(emit: Emit, row: AccountRow): void {
    const now = new Date();
    emit('account.updated', {
      account_id: row.id,
      signed_in: row.signedIn,
      enabled: row.enabled,
      five_hour_pct: effectivePct(row.fiveHourPct, row.fiveHourResetsAt, now),
      weekly_pct: effectivePct(row.weeklyPct, row.weeklyResetsAt, now),
      usage_seen_at: row.usageSeenAt,
    });
  }
}
