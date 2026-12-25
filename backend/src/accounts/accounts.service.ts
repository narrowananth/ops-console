import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  type AccountEndpointPut,
  type AccountSettings,
  AGENT_NAME,
  Agent,
  type AgentAccountsSetting,
  agentAccountsSettingSchema,
  agentOf,
  CLIPROXY_ACCOUNT_ID,
  type ClaudeAccount,
  EMPTY_ACCOUNT_SETTINGS,
  ErrorCode,
  Model,
  type ModelId,
  type RemovedClaudeAccount,
  type ResetCreditOption,
  RUNNABLE_AGENTS,
  SignInVia,
  type SmartPick,
  SwitchReason,
  type UsageRead,
} from '@ops-console/shared';
import { asc, eq, isNotNull, max } from 'drizzle-orm';
import { z } from 'zod';
import { modelsOf } from '../agent/drivers/agent-driver';
import { RunRegistry } from '../agent/runs';
import { emitSessionUpdated, SessionsService } from '../agent/sessions.service';
import { Transcripts } from '../agent/transcripts';
import {
  type AccountRun,
  type AuthLogin,
  CLAUDE_CLI,
  type ClaudeCli,
  LOGIN_TIMEOUT_MS,
} from '../claude-cli/claude-cli';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { StartupQueue } from '../common/startup-queue';
import { claudeAccounts, nowIso, removedClaudeAccounts, sessions } from '../db/schema';
import { type Emit, STORE, type Store, type Tx } from '../db/store';
import { ManagedPolicy } from '../policy/managed-policy';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { AccountSettingsStore } from './account-settings';
import { CliProxyService } from './cliproxy.service';
import { AgentSignIns, type SignInGiven } from './sign-in/agent-sign-ins';
import type { AccountCli } from './sign-in/provider-sign-in';
import { type AccountUsage, effectivePct, formatNumber, freeAt, smartRank, usedUp } from './smart-rank';
import { USAGE_SOURCE, USAGE_TIMEOUT_MS, type UsageReading, type UsageSource, usageFailure } from './usage-source';

/** `PATCH /agent-accounts/:id`: what the operator may change on an account. */
export type AccountPatch = {
  enabled?: boolean;
  read_usage?: boolean;
  display_name?: string | null;
  accent_color?: string | null;
  launch_args?: string | null;
  program?: string | null;
  check_timeout_s?: number | null;
};

const AGENT_ACCOUNTS = 'agent_accounts';

/** The Held account: the operator's Use, which Smart usage and Auto-switch leave alone until it is used up. */
const HELD_ACCOUNT = 'agent_account_hold';
const heldSchema = z.string().min(1).nullable();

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
/** Agents whose runs report their account's usage windows, so a read outside the run is not needed. */
const REPORTS_IN_RUNS: ReadonlySet<Agent> = new Set([Agent.Claude, Agent.Codex]);

/**
 * Reads one account's usage outside runs, for an agent other than Claude Code: null when the provider names no
 * windows for it. Throws when the provider does not answer.
 */
export type UsageReader = (account: {
  id: string;
  label: string;
  configDir: string | null;
  plan: string | null;
}) => Promise<UsageReading | null>;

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
 * How long a sign-in by link waits. Longer than one in this machine's browser: the link goes to someone else, who signs in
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

/** A run of `agent` found no account: the message names the agent and says what to do in Settings › Accounts. */
function noAccount(agent: Agent, disabled: boolean): ApiError {
  const name = AGENT_NAME[agent];
  return new ApiError(
    409,
    ErrorCode.NoAccount,
    disabled
      ? `Every ${name} account is turned off. Turn one on in Settings › Accounts to send messages in this Session.`
      : `No ${name} account is signed in. Add one in Settings › Accounts to send messages in this Session.`,
  );
}

@Injectable()
export class AccountsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('accounts');
  /** Sign-ins waiting on the operator, by account id. */
  private readonly logins = new Map<string, Login>();
  /** Why a new account's sign-in failed, while its removal runs: the `account.removed` event carries it. */
  private readonly removalReasons = new Map<string, string>();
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
  /** Accounts a provider limited with no usage window to show it (`noteLimited`), skipped until when (epoch ms). */
  private readonly limitedUntil = new Map<string, number>();
  /** How the usage of an agent other than Claude Code is read outside its runs (`readUsageWith`), by agent. */
  private readonly usageReaders = new Map<Agent, UsageReader>();
  /** Reads a Claude account's reset credits after its usage (`readResetCreditsWith`); none until one is set. */
  private resetCreditsReader: ((configDir: string) => Promise<ResetCreditOption[]>) | null = null;
  /** Each Claude account's reset credits from its last usage read. */
  private readonly resetCredits = new Map<string, ResetCreditOption[]>();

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
    @Inject(SessionsService) sessionsService: SessionsService,
    @Inject(AccountSettingsStore) private readonly accountSettings: AccountSettingsStore,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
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
    sessionsService.useDefaultModel((model, repoOwn) => this.newSessionModel(model, repoOwn));
  }

  onApplicationBootstrap(): void {
    this.startup.add('first usage read', () => this.pollUsage(true));
    this.armUsagePolls();
  }

  /** How often the scheduled usage and sign-in reads run, and whether one is skipped: Background activity's to set. */
  private usagePolling: { everyMs: number | null; paused: () => boolean } = {
    everyMs: USAGE_POLL_MS,
    paused: () => false,
  };
  private usagePollsArmed = false;

  /** Sets the provider check interval, null for none, and the pause; the next scheduled read waits the new interval. */
  setUsagePolling(everyMs: number | null, paused: () => boolean): void {
    const changed = everyMs !== this.usagePolling.everyMs;
    this.usagePolling = { everyMs, paused };
    if (changed && this.usagePollsArmed) this.armUsagePolls();
  }

  private armUsagePolls(): void {
    this.usagePollsArmed = true;
    clearInterval(this.usageTimer);
    if (this.usagePolling.everyMs === null) return;
    this.usageTimer = setInterval(() => {
      if (!this.usagePolling.paused()) void this.pollUsage(true);
    }, this.usagePolling.everyMs);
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

  /** The account, or `null` once it is removed. */
  find(id: string): AccountRow | null {
    const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
    return row ? this.accountSettings.pinned(row) : null;
  }

  /** The accounts on a Custom endpoint: each serves only the runs started on it, so no automatic pick takes one. */
  onEndpoints(): Set<string> {
    return new Set(
      this.store.db
        .select({ id: claudeAccounts.id })
        .from(claudeAccounts)
        .where(isNotNull(claudeAccounts.endpointBaseUrl))
        .all()
        .map((row) => row.id),
    );
  }

  get(id: string): AccountRow {
    const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Claude account');
    return this.accountSettings.pinned(row);
  }

  /**
   * The Claude Code account its runs go under: the active account when it is Claude Code's, else its best one. A run on
   * a Custom model (`model`) goes only on an account that lists it.
   */
  active(model?: string): AccountRow {
    const row = this.runAccount(Agent.Claude, this.accountSettings.notServing(model));
    if (!row) {
      const claude = this.rows(Agent.Claude);
      throw noAccount(
        Agent.Claude,
        claude.some((one) => one.signedIn && !one.enabled),
      );
    }
    return row;
  }

  /**
   * The account a run of `agent` goes under: the active account when it is `agent`'s, else `agent`'s best. Through
   * CLIProxy a Claude Code run's need not be signed in: CLIProxy signs the run in, and the account only lends its
   * folder, which holds the conversations and the MCP servers.
   */
  forRun(agent: Agent = Agent.Claude, model?: string): AccountRow {
    // Through CLIProxy every agent's run goes on CLIProxy's accounts; the folder only keeps the conversation
    // (docs/specs/agents-and-accounts.md). DeepSeek and Cursor have no CLIProxy sign-in, so they wait for it to be off.
    if (this.cliProxy.enabled()) {
      if (agent === Agent.DeepSeek || agent === Agent.Cursor) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `${AGENT_NAME[agent]} has no CLIProxy sign-in: turn off Use CLIProxy, or pick another agent`,
        );
      }
      this.cliProxy.assertReady();
      const row = this.claudeFolder();
      if (!row) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          "runs through CLIProxy keep their conversations and MCP servers in a Claude account's folder: add one first",
        );
      }
      return row;
    }
    if (agent === Agent.Claude) return this.active(model);
    const row = this.runAccount(agent, this.accountSettings.notServing(model));
    if (!row)
      throw noAccount(
        agent,
        this.rows(agent).some((one) => one.signedIn && !one.enabled),
      );
    return row;
  }

  /** The id of the Claude Code account its runs go under, signed in or not; `null` before the first Claude account. */
  activeId(): string | null {
    return this.claudeFolder()?.id ?? null;
  }

  /** The Claude Code account its runs go under, else, signed in or not, the active one or the first. */
  private claudeFolder(): AccountRow | null {
    const active = this.activeRow();
    return (
      this.runAccount(Agent.Claude) ?? (active?.agent === Agent.Claude ? active : (this.rows(Agent.Claude)[0] ?? null))
    );
  }

  /**
   * The signed-in, enabled account a run of `agent` goes under, not in `exclude`: the active account when it is
   * `agent`'s, else `agent`'s best ranked, then one with no usage read, then the one with most room, then any, used up
   * or not, one on a Custom endpoint last. Null when `agent` has none. It is not made active.
   */
  private runAccount(agent: Agent, exclude: ReadonlySet<string> = new Set()): AccountRow | null {
    const active = this.activeRow();
    if (active?.agent === agent && active.signedIn && active.enabled && !exclude.has(active.id)) return active;
    const usable = this.rows(agent).filter((row) => !exclude.has(row.id) && row.signedIn && row.enabled);
    return this.bestOther(exclude, agent) ?? usable.find((row) => row.endpointBaseUrl === null) ?? usable[0] ?? null;
  }

  /**
   * The model a new Session that names none starts on, on the agent `newSessionAgent` picks. `model`, the Session
   * defaults' or a Repo's own, when it is that agent's and the account's plan has it; else Sonnet for Claude Code, the
   * plan's first for another.
   */
  newSessionModel(model: ModelId, repoOwn = false): ModelId {
    // A Repo's own model is the operator's pick for that Repo: it stays while its agent has an account that can run.
    const agent = this.newSessionAgent(agentOf(model), repoOwn);
    return this.modelFor(agent, model, this.runAccount(agent)?.plan ?? null);
  }

  /**
   * The agent a new Session runs on: the active account's while it can run, else `wanted` (the defaults' model's) when
   * it has an account that can, else the first agent that has one. Claude Code only when no account can run at all.
   */
  private newSessionAgent(wanted: Agent, wantedFirst: boolean): Agent {
    const ready = (row: AccountRow) => row.signedIn && row.enabled;
    if (wantedFirst && this.rows(wanted).some(ready)) return wanted;
    const active = this.activeRow();
    if (active !== null && ready(active) && RUNNABLE_AGENTS.includes(active.agent)) return active.agent;
    const all = this.rows().filter(ready);
    if (all.some((row) => row.agent === wanted)) return wanted;
    return all[0]?.agent ?? active?.agent ?? wanted;
  }

  /** `model` when it is `agent`'s and `plan` has it; else Sonnet for Claude Code, the plan's first for another agent. */
  modelFor(agent: Agent, model: ModelId, plan: string | null = null): ModelId {
    if (agent === Agent.Claude) return agentOf(model) === Agent.Claude ? model : Model.Sonnet;
    const offered = modelsOf(agent, plan);
    return offered.some((one) => one.id === model) ? model : (offered[0]?.id ?? model);
  }

  /** Every Claude Code account with its config dir, in list order. */
  all(): { id: string; label: string; configDir: string; signedIn: boolean }[] {
    return this.rows(Agent.Claude).map((row) => ({
      id: row.id,
      label: row.label,
      configDir: this.configDir(row),
      signedIn: row.signedIn,
    }));
  }

  /** The Codex homes in the data folder: the one every run shares, and each Codex account's folder. */
  codexHomes(): string[] {
    return [path.join(this.dataDir, 'codex-home'), ...this.ownFolders(Agent.Codex)];
  }

  /** Each Cursor account's folder in the data folder, the home its CLI runs with. */
  cursorHomes(): string[] {
    return this.ownFolders(Agent.Cursor);
  }

  /** The folders of the agent's accounts that are in the data folder, so never one of the operator's own. */
  private ownFolders(agent: Agent): string[] {
    const accounts = path.join(this.dataDir, 'accounts');
    return this.rows(agent).flatMap(({ configDir }) =>
      configDir !== null && path.dirname(configDir) === accounts ? [configDir] : [],
    );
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
    const active = this.activeRow();
    const ordinary = rows.filter((row) => row.endpointBaseUrl === null);
    const { ranked, notes } = smartRank(ordinary.map(usageOf), setting.threshold, now);
    const settings = this.accountSettings.all();
    const top = ranked[0];
    const smartPick =
      setting.smart_usage && top
        ? {
            account_id: top.id,
            reason: `${formatNumber(top.weeklyLeft)}% of its weekly quota is left and it resets in ${formatNumber(top.days)} days, use it first`,
          }
        : null;
    return {
      data: this.allRows().map((row) =>
        RUNNABLE_AGENTS.includes(row.agent)
          ? {
              ...this.view(row, now, settings.get(row.id)),
              is_active: row.id === active?.id,
              ...(setting.smart_usage ? { smart_note: notes.get(row.id) ?? 'Custom endpoint, skipped' } : {}),
            }
          : { ...this.view(row, now, settings.get(row.id)), is_active: false },
      ),
      meta: {
        next_cursor: null,
        active_account_id: active?.id ?? null,
        smart_pick: smartPick,
        active_by_agent: Object.fromEntries(
          Object.values(Agent).map((agent) => [agent, active?.agent === agent ? active.id : null]),
        ) as Record<Agent, string | null>,
        smart_pick_by_agent: Object.fromEntries(
          Object.values(Agent).map((agent) => [
            agent,
            smartPick && rows.find((row) => row.id === smartPick.account_id)?.agent === agent ? smartPick : null,
          ]),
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
  async add(
    agent: Agent = Agent.Claude,
    displayName?: string,
  ): Promise<{ account: ClaudeAccount; sign_in_command: string | null }> {
    const id = crypto.randomUUID();
    const configDir = path.join(this.dataDir, 'accounts', id);
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    this.store.write((tx) => {
      const last = tx
        .select({ position: max(claudeAccounts.position) })
        .from(claudeAccounts)
        .get();
      tx.insert(claudeAccounts)
        .values({
          id,
          agent,
          label: NEW_ACCOUNT_LABEL,
          configDir,
          position: (last?.position ?? 0) + 1,
          displayName: displayName ?? null,
        })
        .run();
    });
    if (agent !== Agent.Claude) return { account: this.one(id), sign_in_command: null };
    await this.ready(id);
    return { account: this.one(id), sign_in_command: `CLAUDE_CONFIG_DIR='${configDir}' claude auth login` };
  }

  /**
   * Starts Anthropic's sign-in for the account; the account is checked when it finishes. `browser` opens the page in
   * a browser tab on this machine. `link` opens nothing: the account carries a link to sign in on from any browser, and
   * the code Anthropic shows there comes back through `submitCode`. One already waiting is stopped and replaced.
   */
  async startLogin(id: string, via: SignInVia = SignInVia.Browser, given: SignInGiven = {}): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (this.signIns.handles(account.agent)) return this.startAgentLogin(account, via, given);
    this.logins.get(id)?.abort.abort();
    const abort = new AbortController();
    const byLink = via === SignInVia.Link;
    const timeoutMs = byLink ? LINK_LOGIN_TIMEOUT_MS : LOGIN_TIMEOUT_MS;
    const cli = this.claude.authLogin(this.configDir(account), abort.signal, {
      openBrowser: !byLink,
      timeoutMs,
      env: await this.accountSettings.envFor(account),
    });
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
  private async startAgentLogin(account: AccountRow, via: SignInVia, given: SignInGiven): Promise<ClaudeAccount> {
    const agent = account.agent;
    if (!this.signIns.handles(agent)) throw new Error('Claude Code signs in through its CLI');
    const home = account.configDir ?? undefined;
    const run = await this.cliRun(account);
    const sign = await this.signIns
      .start(agent, account.id, via, { ...given, home, account: run })
      .catch(async (error: unknown) => {
        // A sign-in that never started leaves no new account behind; a busy port keeps it for the link offered instead.
        if (!(error instanceof ApiError && error.code === ErrorCode.PortBusy)) await this.discardIfNew(account.id);
        throw error;
      });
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

  /**
   * Stops the sign-in. An account that never signed in is deleted with it, unless `keep` (Skip for now): it then stays,
   * not signed in, for Sign in later.
   */
  async cancelLogin(id: string, keep = false): Promise<void> {
    this.get(id);
    this.logins.get(id)?.abort.abort();
    this.signIns.cancel(id);
    if (!keep) await this.discardIfNew(id);
    this.emitCurrent(id);
  }

  /**
   * The operator's Check all: every signed-in account's sign-in, one after another; a Claude Code account's usage is
   * read after it, unless reading is off. One that fails keeps its last state.
   */
  async checkAll(): Promise<ClaudeAccount[]> {
    for (const row of this.allRows().filter((one) => one.signedIn)) {
      await this.check(row.id).catch((error: unknown) => {
        this.logger.warn(`checking "${row.label}" failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    return this.list().data;
  }

  /** Reset to defaults: every Account setting back to none; the sign-in and usage stay. */
  async resetSettings(id: string): Promise<ClaudeAccount> {
    await this.accountSettings.reset(this.get(id));
    this.emitCurrent(id);
    return this.one(id);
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
    if (failure && !login.abort.signal.aborted && !login.codeSent) await this.discardIfNew(account.id, failure.message);
    return failure;
  }

  /** Deletes an account that was added but never signed in, so an abandoned sign-in leaves no row behind. */
  private async discardIfNew(id: string, reason?: string): Promise<void> {
    const row = this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, id)).get();
    if (!row || row.signedIn || row.email !== null || row.label !== NEW_ACCOUNT_LABEL) return;
    if (reason !== undefined) this.removalReasons.set(id, reason);
    try {
      await this.remove(id);
    } catch (error) {
      this.logger.warn(`removing "${row.label}" failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.removalReasons.delete(id);
    }
  }

  /**
   * Reads the account's sign-in. A signed-in account forgets its last failed read and the pause after it, and its usage
   * is read next, waiting behind a read going. `readAfter` is off for the check a read makes of an account that
   * answered as someone else, so the two cannot call each other in a loop.
   */
  async check(id: string, readAfter = true): Promise<ClaudeAccount> {
    const before = this.get(id);
    if (before.endpointBaseUrl !== null) return this.checkEndpoint(before);
    if (this.signIns.handles(before.agent)) return this.checkAgent(before);
    const status = await this.claude.authStatus(this.configDir(before), await this.claudeRun(before));
    const same = (a: string | null, b: string | null) =>
      a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
    // A Claude account is added once: an account that signs in as one already signed in elsewhere is signed out again.
    const twin = status.signedIn
      ? this.rows(Agent.Claude).find((row) => row.id !== id && row.signedIn && same(row.email, status.email))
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
    this.settleActive(id, status.signedIn);
    if (status.signedIn && readAfter) void this.enqueueRead(() => this.readUsage(id, 'forced'));
    if (status.signedIn && !before.signedIn) await this.ready(id);
    this.autoSwitch();
    return this.one(id);
  }

  /**
   * The active account is always signed in: the first account of an agent with a driver to sign in becomes active, and
   * so does one that signs in while the active one is signed out. An active account that signs out hands over, or
   * leaves none active.
   */
  private settleActive(id: string, signedIn: boolean): void {
    const row = this.get(id);
    if (!RUNNABLE_AGENTS.includes(row.agent)) return;
    const active = this.activeRow();
    if (signedIn && row.enabled && id !== active?.id && !active?.signedIn) this.switchTo(id, SwitchReason.Manual);
    else if (!signedIn) this.handOver(id);
  }

  /**
   * Signs `account` out of what it just signed in as, deletes it when it is new. Its usage goes too: readings since
   * the twin signed in there were the twin's.
   */
  private async rejectTwin(account: AccountRow, email: string): Promise<never> {
    await this.claude.authLogout(this.configDir(account), await this.claudeRun(account));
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
        : this.allRows().find(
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
    this.settleActive(before.id, tokens !== null);
    if ((tokens !== null) !== before.signedIn) this.autoSwitch();
    return this.one(before.id);
  }

  /**
   * An account with a Custom endpoint is signed in by it: its runs reach that API through the Console relay, with the
   * endpoint's key, and no sign-in of the provider's is read. Its usage is not read either: the endpoint names none.
   */
  private checkEndpoint(before: AccountRow): ClaudeAccount {
    this.store.write((tx, emit) => {
      const row = tx
        .update(claudeAccounts)
        .set({ signedIn: true, plan: 'Custom endpoint', lastCheckedAt: nowIso })
        .where(eq(claudeAccounts.id, before.id))
        .returning()
        .get();
      if (row) this.emitUpdated(emit, row);
    });
    this.settleActive(before.id, true);
    if (!before.signedIn) this.autoSwitch();
    return this.one(before.id);
  }

  /** Sets the account's Custom endpoint; the account is then signed in by it. */
  async putEndpoint(id: string, input: AccountEndpointPut): Promise<ClaudeAccount> {
    await this.accountSettings.putEndpoint(this.get(id), input);
    return this.check(id);
  }

  /** Clears the account's Custom endpoint; its own sign-in, if any, is read again. */
  async dropEndpoint(id: string): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (account.endpointBaseUrl === null)
      throw new ApiError(404, ErrorCode.NotFound, `${account.label} has no Custom endpoint`);
    await this.accountSettings.dropEndpoint(account);
    if (account.configDir === null && !this.signIns.handles(account.agent)) return this.one(id);
    return this.check(id).catch(() => this.one(id));
  }

  /** Refreshes each signed-in account the console signs in itself whose tokens near their end; one failing skips. */
  private async refreshAgentSignIns(): Promise<void> {
    for (const row of this.allRows()) {
      if (!row.signedIn || !this.signIns.handles(row.agent) || row.endpointBaseUrl !== null) continue;
      await this.checkAgent(row).catch((error: unknown) => {
        this.logger.debug(
          `sign-in of "${row.label}" not checked: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  /** An active account that signed out hands over to the next signed-in one of any agent with a driver, or leaves none active. */
  private handOver(id: string): void {
    if (id !== this.activeRow()?.id) return;
    const next = this.successor(id);
    if (next) this.switchTo(next.id, SwitchReason.Manual);
    else this.clearActive();
  }

  /** The first signed-in, enabled account to take the active role from `id`; none on a Custom endpoint. */
  private successor(id: string): AccountRow | undefined {
    return this.rows().find((row) => row.id !== id && row.signedIn && row.enabled && row.endpointBaseUrl === null);
  }

  /** Signs the account out of its config dir. */
  async logout(id: string): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (this.signIns.handles(account.agent)) {
      this.signIns.cancel(id);
      if (account.configDir !== null)
        await this.signIns.signOut(account.agent, id, account.configDir, await this.cliRun(account));
      else await this.signIns.drop(account.agent, id);
      return this.check(id);
    }
    if (this.runs.onAccount(id))
      throw new ApiError(409, ErrorCode.InvalidState, 'a run on this account is still going');
    this.logins.get(id)?.abort.abort();
    await this.claude.authLogout(this.configDir(account), await this.claudeRun(account));
    return this.check(id);
  }

  /**
   * The operator's Enable or Disable. A disabled account stays signed in; no run starts or moves onto it. Disabling the
   * active account hands over to the account Auto-switch would pick, else any enabled signed-in one, else none.
   * Enabling with no account active makes this one active, so runs can start again.
   */
  /**
   * The operator's changes to an account: Enable or Disable, and its Program and Check timeout. A setting takes effect
   * at the account's next run, sign-in or check; a process already running keeps what it started with.
   */
  async patch(id: string, body: AccountPatch): Promise<ClaudeAccount> {
    const account = this.get(id);
    if (body.program !== undefined) await this.accountSettings.setProgram(account, body.program);
    if (body.launch_args !== undefined) this.accountSettings.setLaunchArgs(account, body.launch_args);
    if (body.display_name !== undefined || body.accent_color !== undefined) {
      this.accountSettings.setIdentity(account, { displayName: body.display_name, accentColor: body.accent_color });
    }
    if (body.check_timeout_s !== undefined) this.accountSettings.setCheckTimeout(account, body.check_timeout_s);
    if (body.read_usage !== undefined) this.setReadUsage(account, body.read_usage);
    if (body.enabled !== undefined) return this.setEnabled(id, body.enabled);
    this.emitCurrent(id);
    return this.one(id);
  }

  /** Turning reading off forgets the last read's failure, as none will follow; the last numbers stay until a run's. */
  private setReadUsage(account: AccountRow, on: boolean): void {
    this.store.write((tx) => {
      tx.update(claudeAccounts).set({ readUsage: on }).where(eq(claudeAccounts.id, account.id)).run();
    });
    if (!on) {
      this.usageErrors.delete(account.id);
      this.usageFailures.delete(account.id);
    }
  }

  /** A change to the account's Environment or Custom models: the pages read the account again. */
  settingsChanged(id: string): ClaudeAccount {
    this.emitCurrent(id);
    return this.one(id);
  }

  setEnabled(id: string, enabled: boolean): ClaudeAccount {
    if (this.cliProxy.enabled()) throw new ApiError(409, ErrorCode.InvalidState, 'CLIProxy picks the account');
    const account = this.get(id);
    if (account.enabled === enabled) return this.one(id);
    this.store.write((tx, emit) => {
      const row = tx.update(claudeAccounts).set({ enabled }).where(eq(claudeAccounts.id, id)).returning().get();
      if (row) this.emitUpdated(emit, row);
    });
    if (!RUNNABLE_AGENTS.includes(account.agent)) return this.one(id);
    if (!enabled && id === this.activeRow()?.id) {
      const next = this.candidate(id) ?? this.successor(id)?.id;
      if (next) this.switchTo(next, SwitchReason.Disabled);
      else this.clearActive();
    } else if (enabled && account.signedIn && this.activeRow() === null) {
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
   * The operator's Use, of any agent with a driver: `smart` when the account is the Smart pick, `manual` otherwise. A
   * manual Use makes it the Held account; Use of the Smart pick hands the choice back to Smart usage.
   */
  activate(id: string): ClaudeAccount {
    const account = this.get(id);
    if (!RUNNABLE_AGENTS.includes(account.agent))
      throw new ApiError(409, ErrorCode.InvalidState, `${AGENT_NAME[account.agent]} runs no Session yet`);
    if (!account.signedIn) throw new ApiError(409, ErrorCode.InvalidState, 'the account is not signed in');
    if (!account.enabled) throw new ApiError(409, ErrorCode.InvalidState, 'the account is disabled; enable it first');
    const smart = this.list().meta.smart_pick?.account_id === id;
    const held = smart ? null : id;
    if (id !== this.activeRow()?.id) this.switchTo(id, smart ? SwitchReason.Smart : SwitchReason.Manual, held);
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

  /**
   * Records the windows a run of an agent other than Claude Code reported for `accountId`; a missing one keeps its
   * last values. May move the active account, as a rate-limit event does.
   */
  recordWindows(accountId: string, reading: Omit<UsageReading, 'email'>): void {
    if (this.writeUsage(accountId, reading, true)) this.autoSwitchSoon(accountId);
  }

  /**
   * A provider that reports no usage windows (a harness agent's) answered a rate limit for the account: switching skips
   * it until `until` (epoch ms), and the active account moves off it as off a used-up one. Its bars stay as they were.
   */
  noteLimited(accountId: string, until: number): void {
    this.limitedUntil.set(accountId, until);
    this.autoSwitch();
  }

  /** Whether a provider limited the account (`noteLimited`) and the wait has not passed. */
  isLimited(accountId: string, now = new Date()): boolean {
    const until = this.limitedUntil.get(accountId);
    if (until === undefined) return false;
    if (until > now.getTime()) return true;
    this.limitedUntil.delete(accountId);
    return false;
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
   * Reads the usage of `agent`'s accounts outside runs with `reader`, on the timer that reads Claude Code's and on the
   * operator's Refresh, with the same backoff after a failure. Codex, Cursor and Antigravity register one.
   */
  readUsageWith(agent: Agent, reader: UsageReader): void {
    this.usageReaders.set(agent, reader);
  }

  /** Reads a Claude account's reset credits with `reader` after each usage read of it that worked. */
  readResetCreditsWith(reader: (configDir: string) => Promise<ResetCreditOption[]>): void {
    this.resetCreditsReader = reader;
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

  /** Reads one account's usage (and its reset credits) now, past the read gap: after a claimed reset changed both. */
  async readUsageNow(id: string): Promise<void> {
    this.get(id);
    await this.enqueueRead(() => this.readUsage(id, 'forced'));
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
    // An account on a Custom endpoint has no Anthropic usage to read; one with reading off is never asked.
    const rows = this.allRows().filter(
      (row) =>
        (row.agent === Agent.Claude ? row.configDir !== null : this.usageReaders.has(row.agent)) &&
        row.signedIn &&
        row.readUsage &&
        row.endpointBaseUrl === null &&
        picked(row.id),
    );
    for (const row of rows) {
      // A run of Claude Code or Codex reports its account's windows itself.
      if (REPORTS_IN_RUNS.has(row.agent) && this.runs.onAccount(row.id)) continue;
      if (mode === 'scheduled' && (this.usageFailures.get(row.id)?.retryAt ?? 0) > Date.now()) continue;
      if (mode !== 'forced' && Date.now() - (this.usageReadAt.get(row.id) ?? 0) < USAGE_READ_GAP_MS) {
        held++;
        continue;
      }
      asked++;
      this.usageReadAt.set(row.id, Date.now());
      try {
        const reader = this.usageReaders.get(row.agent);
        const reading = reader
          ? await reader({ id: row.id, label: row.label, configDir: row.configDir, plan: row.plan })
          : await this.lockedRead(row.id, async () =>
              this.usageSource.read(this.configDir(row), await this.claudeRun(row, USAGE_TIMEOUT_MS)),
            );
        if (!reading) continue;
        // The folder signed in as someone else, such as through a `/login`: the numbers are not this account's.
        if (reading.email && row.email && reading.email.toLowerCase() !== row.email.toLowerCase()) {
          this.logger.warn(`"${row.label}" is signed in as ${reading.email}; checking it again`);
          await this.check(row.id, false);
          continue;
        }
        this.usageFailures.delete(row.id);
        this.usageErrors.delete(row.id);
        if (row.agent === Agent.Claude && this.resetCreditsReader) {
          const credits = await this.resetCreditsReader(this.configDir(row)).catch(() => []);
          const had = JSON.stringify(this.resetCredits.get(row.id) ?? []);
          this.resetCredits.set(row.id, credits);
          if (had !== JSON.stringify(credits)) this.emitCurrent(row.id);
        }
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
   * The live check before an account counts as spent or is picked: a fresh read of every signed-in Claude Code account
   * but those in `exclude`, queued behind any read going. An account read in the last `USAGE_READ_GAP_MS` keeps that
   * read. Another agent's usage comes only from its runs.
   */
  async liveCheck(exclude: ReadonlySet<string> = new Set()): Promise<void> {
    const ids = new Set(this.rows(Agent.Claude).flatMap((row) => (exclude.has(row.id) ? [] : [row.id])));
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
   * After a run of `agent` was rejected for a limit: the account of `agent` to resume on, or `null` when Auto-switch
   * and Smart usage are off or every one the run has not `tried` (the rejected one among them) is used up; then
   * `switchAcross` may move the run to another agent. The active account comes first while it is `agent`'s and has room,
   * since the operator or another run picked it; then the best-ranked; then the accounts with no usage read yet; once
   * every one is past the threshold, the one with the most room left below 100%. A live read of each account comes
   * first, so a limit stored before a reset does not count. Moving makes the account active with reason
   * `rate_limited` while the active one is `agent`'s; an active account of another agent or on a Custom endpoint stays.
   */
  async switchAfterRejection(
    given: ReadonlySet<string>,
    agent: Agent = Agent.Claude,
    model?: string,
  ): Promise<AccountRow | null> {
    if (!this.switching()) return null;
    // A run on a Custom model moves only among the accounts that list it.
    const tried = new Set([...given, ...this.accountSettings.notServing(model)]);
    await this.liveCheck(tried);
    const { ranked, unread } = this.order(tried, new Date(), agent);
    // Every account is past the threshold: the second pass spends what each has left.
    const open = ranked.length + unread.length > 0 ? [...ranked, ...unread] : this.spare(tried, new Date(), agent);
    const active = this.activeRow();
    const own = active?.agent === agent && active.endpointBaseUrl === null ? active.id : null;
    const next = own !== null && open.includes(own) ? own : (open[0] ?? null);
    if (next === null) return null;
    if (next !== own && (active === null || own !== null)) this.switchTo(next, SwitchReason.RateLimited);
    return this.get(next);
  }

  /**
   * After a run of `leaving` found no account of its agent with room: the best account of any other agent with a
   * driver, ranked as the one active account is, made active with reason `rate_limited`; the run carries on there
   * (docs/specs/composer-and-conversation.md). Null when Auto-switch and Smart usage are off or no other agent has room.
   */
  async switchAcross(tried: ReadonlySet<string>, leaving: Agent): Promise<AccountRow | null> {
    if (!this.switching() || this.cliProxy.enabled()) return null;
    const skip = new Set([...tried, ...this.rows(leaving).map((row) => row.id)]);
    await this.liveCheck(skip);
    const { ranked, unread } = this.order(skip, new Date());
    const next = [...ranked, ...unread][0] ?? this.spare(skip, new Date())[0] ?? null;
    if (next === null) return null;
    this.switchTo(next, SwitchReason.RateLimited);
    return this.get(next);
  }

  /**
   * The account a Session of `agent` moves to before its run starts: when Auto-switch or Smart usage is on and no
   * account of `agent` can take a run (each is used up, at its limit, signed out, off, or `refused` by its provider now),
   * the active account if it is another agent's with room, else the best account of another agent; null when `agent`
   * can run, when the run would go on a Custom endpoint, or when none can take it. Nothing is made active
   * (docs/specs/composer-and-conversation.md).
   */
  carrierFor(agent: Agent, given: ReadonlySet<string> = new Set(), model?: string): AccountRow | null {
    if (!this.switching() || this.cliProxy.enabled()) return null;
    const refused = new Set([...given, ...this.accountSettings.notServing(model)]);
    const now = new Date();
    const own = this.order(refused, now, agent);
    if (own.ranked.length + own.unread.length > 0 || this.spare(refused, now, agent).length > 0) return null;
    const stays = this.runAccount(agent, this.accountSettings.notServing(model));
    if (stays !== null && stays.endpointBaseUrl !== null) return null;
    const skip = new Set([...refused, ...this.rows(agent).map((row) => row.id)]);
    const { ranked, unread } = this.order(skip, now);
    const open = [...ranked, ...unread];
    const active = this.activeRow();
    const id = active !== null && open.includes(active.id) ? active.id : (open[0] ?? this.spare(skip, now)[0] ?? null);
    return id === null ? null : this.get(id);
  }

  /**
   * When the first used-up account of `agent` has room again, for a run that found none; null when neither
   * Auto-switch nor Smart usage is on, or no reset is known.
   */
  earliestReset(agent: Agent = Agent.Claude): string | null {
    return this.switching() ? (this.firstFree(new Date(), agent)?.at ?? null) : null;
  }

  /** The spent account (100%) of `agent` that has room again first, and when; null when none is spent or no reset is known. */
  firstFree(now = new Date(), agent: Agent = Agent.Claude): { at: string; accountId: string } | null {
    const free = this.rows(agent)
      .filter((row) => row.signedIn && row.enabled)
      .flatMap((row) => {
        const at = freeAt(usageOf(row), 100, now);
        return at === null ? [] : [{ at, accountId: row.id }];
      });
    return free.sort((a, b) => a.at.localeCompare(b.at))[0] ?? null;
  }

  /**
   * For a run of `agent` resuming at a reset: the active account when it is `agent`'s and has room at `now` or is on a
   * Custom endpoint, else `agent`'s best account with room, made active with reason `auto` unless the active account is
   * another agent's. Null when every account of `agent` is still used up; one with no usage read does not count.
   */
  roomAt(now: Date, agent: Agent = Agent.Claude): AccountRow | null {
    const { ranked } = this.order(new Set(), now, agent);
    const open = ranked.length > 0 ? ranked : this.spare(new Set(), now, agent);
    const active = this.activeRow();
    if (active?.agent === agent && (open.includes(active.id) || active.endpointBaseUrl !== null)) return active;
    const next = open[0];
    if (next === undefined) return null;
    if (active === null || active.agent === agent) this.switchTo(next, SwitchReason.Auto);
    return this.get(next);
  }

  /**
   * After a run under `accountId` failed to authenticate: its saved sign-in no longer works, though `claude auth
   * status` may still read signed in (an expired token that cannot refresh). Marks it signed out, hands the active
   * role to the account Auto-switch would pick, else any signed-in one, with reason `sign_in_failed`, and returns the
   * account of the same agent to resume on, or `null`.
   */
  signInFailed(accountId: string, model?: string): AccountRow | null {
    const { agent } = this.get(accountId);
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
      const next = this.candidate(accountId) ?? this.successor(accountId)?.id;
      if (next) this.switchTo(next, SwitchReason.SignInFailed);
      else this.clearActive();
    }
    return this.runAccount(
      agent,
      new Set([accountId, ...this.accountSettings.notServing(model), ...this.onEndpoints()]),
    );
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
      this.handOver(id);
      // The row goes last: a token or a folder that could not be deleted leaves the account in the list, to remove again.
      const home = this.configDir(account);
      // Its Environment may name a secret that can't be read now; the provider's sign-out goes without it.
      await this.signIns.signOut(account.agent, id, home, await this.cliRun(account).catch(() => ({})));
      await this.accountSettings.drop(id);
      await rm(home, { recursive: true, force: true });
      this.store.write((tx, emit) => {
        // Its Sessions keep their conversation; their next run goes on the agent's best account.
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
        emit('account.removed', { account_id: id, reason: this.removalReasons.get(id) ?? null });
      });
      return;
    }
    if (this.runs.onAccount(id))
      throw new ApiError(409, ErrorCode.InvalidState, 'a run on this account is still going');
    this.logins.get(id)?.abort.abort();
    // The Claude Code account its Sessions move to: a conversation cannot carry to another agent.
    const target = this.runAccount(Agent.Claude, new Set([id]));
    const moved = this.store.db.select().from(sessions).where(eq(sessions.accountId, id)).all();
    for (const session of moved) {
      if (session.sdkSessionId !== null && target) {
        await this.transcripts.copy(session.sdkSessionId, this.configDir(account), this.configDir(target));
      }
    }
    if (account.signedIn) await this.claude.authLogout(this.configDir(account), await this.claudeRun(account));
    this.handOver(id);
    await this.accountSettings.drop(id);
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
      emit('account.removed', { account_id: id, reason: this.removalReasons.get(id) ?? null });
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
    const failed = this.signInRefused(active.id) || this.isLimited(active.id, now);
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
   * room left below 100%, most room first. None on a Custom endpoint.
   */
  private spare(exclude: ReadonlySet<string>, now = new Date(), agent?: Agent): string[] {
    return this.rows(agent)
      .filter(
        (row) =>
          !exclude.has(row.id) &&
          row.signedIn &&
          row.enabled &&
          row.endpointBaseUrl === null &&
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

  /** Whether any account of `agent` not in `exclude` is signed in and enabled, used up or not. */
  anyUsable(exclude: ReadonlySet<string>, agent: Agent = Agent.Claude, model?: string): boolean {
    const skip = this.accountSettings.notServing(model);
    return this.rows(agent).some((row) => !exclude.has(row.id) && !skip.has(row.id) && row.signedIn && row.enabled);
  }

  /**
   * The account of `agent` a request moves to when the active one cannot take it: the best ranked of the signed-in,
   * enabled accounts not in `exclude`, then one with no usage read yet, then the one with most room below 100%. It is
   * not made active. Null when none is left.
   */
  bestOther(exclude: ReadonlySet<string>, agent: Agent = Agent.Claude): AccountRow | null {
    const now = new Date();
    const { ranked, unread } = this.order(exclude, now, agent);
    const id = ranked[0] ?? unread[0] ?? this.spare(exclude, now, agent)[0] ?? null;
    return id === null ? null : this.get(id);
  }

  /** The best account to move to that is not `excludeId`, among those with known usage; null when none has room. */
  private candidate(excludeId: string): string | null {
    return this.order(new Set([excludeId])).ranked[0] ?? null;
  }

  /**
   * The signed-in, enabled accounts not in `exclude` and not used up, of `agent` or of every agent with a driver. One on
   * a Custom endpoint is left out, the active one too: it serves only the runs started on it (ADR 0005).
   * `ranked` holds those with usage read, best first: the Smart rank when Smart usage is on, otherwise lowest 5-hour
   * usage first. `unread` holds the rest.
   */
  private order(exclude: ReadonlySet<string>, now = new Date(), agent?: Agent): { ranked: string[]; unread: string[] } {
    const setting = this.setting();
    const open = this.rows(agent).filter(
      (row) =>
        !exclude.has(row.id) &&
        row.signedIn &&
        row.enabled &&
        row.endpointBaseUrl === null &&
        !this.signInRefused(row.id) &&
        !this.isLimited(row.id, now) &&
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

  /** Every account, of every agent, in list order. */
  private allRows(): AccountRow[] {
    return this.store.db
      .select()
      .from(claudeAccounts)
      .orderBy(asc(claudeAccounts.position))
      .all()
      .map((row) => this.accountSettings.pinned(row));
  }

  /** The accounts of `agent`, else of every agent with a driver, in list order: the ones runs and switching work on. */
  private rows(agent?: Agent): AccountRow[] {
    // An agent the Managed policy leaves out takes no runs, and no Session moves to it.
    return this.allRows().filter(
      (row) =>
        (agent === undefined ? RUNNABLE_AGENTS.includes(row.agent) : row.agent === agent) &&
        this.policy.allowsAgent(row.agent),
    );
  }

  /** The one active account, of any agent with a driver; null before the first sign-in. */
  private activeRow(): AccountRow | null {
    const id = this.setting().active_account_id;
    return id === null ? null : this.get(id);
  }

  private view(
    row: AccountRow,
    now: Date,
    settings: AccountSettings = EMPTY_ACCOUNT_SETTINGS,
  ): Omit<ClaudeAccount, 'is_active' | 'smart_note'> {
    const waiting = this.signIns.waiting(row.id);
    return {
      settings,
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
      reset_credits: this.resetCredits.get(row.id) ?? [],
      last_checked_at: row.lastCheckedAt,
      read_usage: row.readUsage,
      created_at: row.createdAt,
    };
  }

  /** The account's Environment for a process starting now: every agent's run process gets it over the daemon's. */
  envFor(account: AccountRow): Promise<Record<string, string>> {
    return this.accountSettings.envFor(account);
  }

  /** How long a check of the account waits: its Check timeout, else `fallbackMs`. */
  checkWaitMs(account: AccountRow, fallbackMs: number): number {
    return this.accountSettings.timeoutMs(account, fallbackMs);
  }

  /** For a Custom model, the accounts of its agent that do not list it: a request on it never goes on one of those. */
  notServing(model: string | undefined): Set<string> {
    return this.accountSettings.notServing(model);
  }

  /** Whether any account lists a Custom model. */
  anyCustomModel(): boolean {
    return this.accountSettings.anyCustom();
  }

  /** Whether an account lists `model` as a Custom model. */
  isCustomModel(model: string): boolean {
    return this.accountSettings.isCustom(model);
  }

  /** What a `claude` run as the account adds: its Environment, and its Check timeout, else `fallbackMs`. */
  private async claudeRun(account: AccountRow, fallbackMs?: number): Promise<AccountRun> {
    const timeoutMs = account.checkTimeoutS === null ? fallbackMs : account.checkTimeoutS * 1000;
    return { env: await this.accountSettings.envFor(account), ...(timeoutMs === undefined ? {} : { timeoutMs }) };
  }

  /** What the provider CLI a sign-in runs as the account adds: its Program, Environment and Check timeout. */
  private async cliRun(account: AccountRow): Promise<AccountCli> {
    return {
      program: account.program,
      env: await this.accountSettings.envFor(account),
      ...(account.checkTimeoutS === null ? {} : { timeoutMs: account.checkTimeoutS * 1000 }),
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
