import {
  type AccessLevel,
  type AccessMode,
  type ActionActor,
  type ActionKind,
  ActionOutcome,
  type ActionRole,
  Agent,
  type AlertActor,
  type AlertEventKind,
  type AlertSource,
  type AlertStatus,
  type ApprovalKind,
  type ApprovalRemember,
  ApprovalStatus,
  type CheckInterval,
  type ConnectionType,
  type ConnectorId,
  type DelegatedTaskState,
  type Effort,
  type EndpointAuth,
  type FailureClass,
  type FeedbackKind,
  type FeedbackSource,
  type FixStage,
  type FixStatus,
  type GitHost,
  type GuestProposalState,
  type Harness,
  type HealthStatus,
  type HostAccountStatus,
  type HostAuth,
  InteractionMode,
  type LayoutCommandKind,
  type LinkKind,
  type LinkRequestState,
  type LogSource,
  type McpClientKind,
  type McpScope,
  type McpTransport,
  type ModelId,
  PairedDeviceKind,
  type PairedDeviceRoute,
  type PrAction,
  type ReportKind,
  type ReviewDecision,
  type ReviewVerdict,
  type RouteState,
  type RunOutcome,
  type RunPhase,
  type RunStatus,
  type ScanStatus,
  type ScanTrigger,
  type ScanWindow,
  type SessionKind,
  SessionState,
  type SettledBy,
  type Severity,
  type SpawnRole,
  type SubagentStatus,
  type TextGeneratorKind,
  WorkspaceMode,
} from '@ops-console/shared';
import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * What a job copied when it started: `skill` is the Trigger skill it follows, as JSON `{ name, source, description,
 * instructions }`; null on a job from before Trigger skills.
 */
function jobCopyColumns() {
  return { skill: text() };
}

export const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/** A row exists only once the operator changes a value; registered defaults fill the rest. */
export const settings = sqliteTable(
  'settings',
  {
    key: text().primaryKey().notNull(),
    value: text().notNull(),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (table) => [check('settings_value_json', sql`json_valid(${table.value})`)],
);

const bool = (name: string) => integer(name, { mode: 'boolean' });

/** A browser on another machine that paired with a Pairing code (ADR 0003). Expiry is read from `last_seen_at`. */
export const pairedDevices = sqliteTable(
  'paired_devices',
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    /** SHA-256 of the Device token, hex; the token itself is never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    /** JSON array of Scope names; always holds `read`. */
    scopes: text().notNull(),
    route: text().$type<PairedDeviceRoute>().notNull(),
    userAgent: text('user_agent'),
    /** The address its last request came from; loopback behind Tailscale Serve. */
    lastAddress: text('last_address'),
    createdAt: text('created_at').notNull().default(nowIso),
    lastSeenAt: text('last_seen_at').notNull().default(nowIso),
    /** Set by Revoke or Forget this console. */
    revokedAt: text('revoked_at'),
    /** Null while the device waits for approval on the console's machine. */
    approvedAt: text('approved_at'),
    /** Thumbprint of the Device key its token is bound to; null for a plain bearer token. */
    dpopJkt: text('dpop_jkt'),
    /** `console` for another console that paired to make a Link here. */
    kind: text().$type<PairedDeviceKind>().notNull().default(PairedDeviceKind.Browser),
  },
  (table) => [index('paired_devices_seen_idx').on(table.lastSeenAt)],
);

/** Outside MCP clients and Client tokens (docs/specs/mcp-policy.md). The daemon keeps only token hashes. */
export const mcpClients = sqliteTable('mcp_clients', {
  /** The OAuth `client_id`. */
  id: text().primaryKey().notNull(),
  name: text().notNull(),
  kind: text().$type<McpClientKind>().notNull(),
  /** JSON array of the redirect addresses an OAuth client registered; empty for a Client token. */
  redirectUris: text('redirect_uris').notNull().default('[]'),
  /** SHA-256 of the access token or Client token, hex. */
  accessHash: text('access_hash').unique(),
  /** Null for a Client token, which does not expire. */
  accessExpiresAt: text('access_expires_at'),
  refreshHash: text('refresh_hash').unique(),
  /** Null for a registration the operator has not allowed. */
  approvedAt: text('approved_at'),
  lastUsedAt: text('last_used_at'),
  createdAt: text('created_at').notNull().default(nowIso),
});

/** Sign-ins: browsers on the console's machine signed in through `ops-console open` (ADR 0003). */
export const signIns = sqliteTable('sign_ins', {
  id: text().primaryKey().notNull(),
  /** SHA-256 of the Sign-in token, hex. */
  tokenHash: text('token_hash').notNull().unique(),
  userAgent: text('user_agent'),
  /** Thumbprint of the Device key its token is bound to; null for a plain bearer token. */
  dpopJkt: text('dpop_jkt'),
  createdAt: text('created_at').notNull().default(nowIso),
  lastSeenAt: text('last_seen_at').notNull().default(nowIso),
  revokedAt: text('revoked_at'),
});

/** Pairing codes not yet used. Used, cancelled and expired ones are deleted. */
export const pairingCodes = sqliteTable('pairing_codes', {
  id: text().primaryKey().notNull(),
  /** SHA-256 of the link's secret, hex. */
  secretHash: text('secret_hash').notNull().unique(),
  /** SHA-256 of the typed code as normalized, hex. */
  typedHash: text('typed_hash').notNull().unique(),
  /** JSON array of Scope names; always holds `read`. */
  scopes: text().notNull(),
  label: text(),
  /** The address its link names. */
  address: text().notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
  expiresAt: text('expires_at').notNull(),
});

/** Script tokens: scoped bearer tokens for scripts, made on the console's machine. */
export const scriptTokens = sqliteTable('script_tokens', {
  id: text().primaryKey().notNull(),
  name: text().notNull(),
  /** SHA-256 of the token, hex. */
  tokenHash: text('token_hash').notNull().unique(),
  /** JSON array of Scope names; always holds `read`. */
  scopes: text().notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
  expiresAt: text('expires_at').notNull(),
  lastUsedAt: text('last_used_at'),
  revokedAt: text('revoked_at'),
});

export const claudeAccounts = sqliteTable(
  'claude_accounts',
  {
    id: text().primaryKey().notNull(),
    /** The agent the account runs: `claude`, `codex`. */
    agent: text().$type<Agent>().notNull().default(Agent.Claude),
    label: text().notNull(),
    /** `CLAUDE_CONFIG_DIR`: one folder per account under the data directory. Every row has one. */
    configDir: text('config_dir'),
    position: integer().notNull(),
    signedIn: bool('signed_in').notNull().default(false),
    /** A disabled account stays signed in, but no run starts or moves onto it. */
    enabled: bool('enabled').notNull().default(true),
    email: text(),
    plan: text(),
    fiveHourPct: real('five_hour_pct'),
    fiveHourResetsAt: text('five_hour_resets_at'),
    weeklyPct: real('weekly_pct'),
    weeklyResetsAt: text('weekly_resets_at'),
    usageSeenAt: text('usage_seen_at'),
    lastCheckedAt: text('last_checked_at'),
    createdAt: text('created_at').notNull().default(nowIso),
    /** The account's own Program: an absolute path; null runs the agent's CLI from the login PATH. */
    program: text(),
    /** The account's Check timeout in seconds; null keeps each check's own wait. */
    checkTimeoutS: integer('check_timeout_s'),
    /** The name the account shows by; null keeps its label. */
    displayName: text('display_name'),
    /** `#RRGGBB` for the account's badge; null keeps the colour Usage gives it. */
    accentColor: text('accent_color'),
    /** Arguments added to the agent's CLI at every run, as typed. */
    launchArgs: text('launch_args'),
    /** The API the account's runs go to through the Console relay; null for the agent's own service. */
    endpointBaseUrl: text('endpoint_base_url'),
    /** `x-api-key` or `bearer`: how the endpoint takes its key. */
    endpointAuth: text('endpoint_auth').$type<EndpointAuth>(),
    /** Whether `account-endpoint:<id>` holds the endpoint's key; the key itself is never here. */
    endpointHasKey: integer('endpoint_has_key', { mode: 'boolean' }).notNull().default(false),
    /** Off, the console never reads the account's usage from its provider; its runs still report theirs. */
    readUsage: bool('read_usage').notNull().default(true),
  },
  (table) => [
    uniqueIndex('claude_accounts_config_dir_idx').on(sql`ifnull(${table.configDir}, '')`),
    check('claude_accounts_signed_in_bool', sql`${table.signedIn} IN (0, 1)`),
    check(
      'claude_accounts_check_timeout',
      sql`${table.checkTimeoutS} IS NULL OR ${table.checkTimeoutS} BETWEEN 5 AND 300`,
    ),
    index('claude_accounts_agent_idx').on(table.agent, table.position),
  ],
);

/** An Agent account's Environment variables. A secret's value is in the Keychain (`account-variable:<id>:<name>`). */
export const accountVariables = sqliteTable(
  'account_variables',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => claudeAccounts.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** Null for a secret. */
    value: text(),
    secret: bool('secret').notNull().default(false),
    position: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.name] }),
    check('account_variables_secret_bool', sql`${table.secret} IN (0, 1)`),
    check(
      'account_variables_secret_value',
      sql`(${table.secret} = 1 AND ${table.value} IS NULL) OR (${table.secret} = 0 AND ${table.value} IS NOT NULL)`,
    ),
  ],
);

/** An Agent account's Custom models. */
export const accountModels = sqliteTable(
  'account_models',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => claudeAccounts.id, { onDelete: 'cascade' }),
    /** The id as the picker sends it, with the console's prefix where the agent has one. */
    model: text().notNull(),
    name: text(),
    /** JSON array of Effort; null for the agent's efforts. */
    efforts: text(),
    position: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.model] }),
    index('account_models_model_idx').on(table.model),
  ],
);

/**
 * Claude accounts the operator removed, kept so their usage still reads by email. No key: the history rows hold the
 * id. An account added back gets a new id, so the row keeps naming what the old one spent.
 */
export const removedClaudeAccounts = sqliteTable('removed_claude_accounts', {
  id: text().primaryKey().notNull(),
  agent: text().$type<Agent>().notNull().default(Agent.Claude),
  email: text(),
  label: text().notNull(),
  removedAt: text('removed_at').notNull(),
});

/** Session groups: Sessions with a shared goal kept together in the inbox, across Repos (t3code's thread groups). */
export const sessionGroups = sqliteTable('session_groups', {
  id: text().primaryKey().notNull(),
  name: text().notNull(),
  /** An emoji or a short mark the operator or an agent picked; null for none. */
  icon: text(),
  /** Where the group lists among groups, lowest first. */
  position: real().notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
});

export const sessions = sqliteTable(
  'sessions',
  {
    id: text().primaryKey().notNull(),
    kind: text().$type<SessionKind>().notNull(),
    title: text().notNull(),
    model: text().$type<ModelId>().notNull(),
    effort: text().$type<Effort>().notNull(),
    accessMode: text('access_mode').$type<AccessMode>().notNull(),
    /** Plan or default, beside the Access mode; read at each run's start. */
    interactionMode: text('interaction_mode').$type<InteractionMode>().notNull().default(InteractionMode.Default),
    /** Holds the transcript; null before the first run. */
    accountId: text('account_id').references(() => claudeAccounts.id, { onDelete: 'restrict' }),
    /** The agent of the Session's next run: its first run's, then the agent its model names; null before the first. */
    agent: text().$type<Agent>(),
    /** The Claude Code transcript, which Claude Code and the harness agents share. */
    sdkSessionId: text('sdk_session_id'),
    /** The Codex thread; a Session that moves keeps both. */
    codexThreadId: text('codex_thread_id'),
    /** The Cursor session its ACP server resumes (docs/specs/cursor-agent.md). */
    cursorSessionId: text('cursor_session_id'),
    /** The agent the Session's last run went on, so the next one on another agent names the move. */
    lastRunAgent: text('last_run_agent').$type<Agent>(),
    /**
     * The agent program the Session's runs go through (Claude Code, Codex or Cursor): kept across moves the Console relay
     * can carry; null before its first run (docs/specs/relay-shared-accounts.md).
     */
    harness: text().$type<Harness>(),
    /** The program of the Session's last run, so a run on another program hands over what its store has not seen. */
    lastRunHarness: text('last_run_harness').$type<Harness>(),
    /** JSON: the tokens each program's store last held for this Session, as its last run reported them. */
    contextTokens: text('context_tokens'),
    /** `repo` and `pr_review` Sessions run in a Repo; the service enforces which kind has which column. */
    repoId: text('repo_id').references((): AnySQLiteColumn => repos.id, { onDelete: 'restrict' }),
    branch: text(),
    prNumber: integer('pr_number'),
    /** The button the current Round of a PR Session was started from; null for any other Session. */
    prAction: text('pr_action').$type<PrAction>(),
    /** The commit the current Round works at: the pull request's head then. */
    prActionHeadSha: text('pr_action_head_sha'),
    /** JSON of each thread's outcome and what is posted for it, for Address comments and Check replies; for a review, the note and the baseline it compared with. */
    prActionThreads: text('pr_action_threads'),
    /** The commit the push made; null before, and when nothing was committed. */
    prActionCommitSha: text('pr_action_commit_sha'),
    /** Set once the tool call has posted everything. */
    prActionSubmittedAt: text('pr_action_submitted_at'),
    /** JSON array of the other Repos' ids the operator opened to this Session's agent; null for none. */
    extraRepoIds: text('extra_repo_ids'),
    /** JSON array of the integration CLIs whose writes the operator stopped being asked about in this Session; null for none. */
    trustedClis: text('trusted_clis'),
    /** The Alert a Verification or Fix runs for. */
    alertId: text('alert_id').references((): AnySQLiteColumn => alerts.id, { onDelete: 'set null' }),
    state: text().$type<SessionState>().notNull().default(SessionState.Idle),
    lastMessagePreview: text('last_message_preview'),
    /** The last run's start, end and outcome; null outcome while the first run goes or once the operator dismissed it. */
    runStartedAt: text('run_started_at'),
    runFinishedAt: text('run_finished_at'),
    runOutcome: text('run_outcome').$type<RunOutcome>(),
    /** JSON array of the last run's `Subagent`s. */
    runSubagents: text('run_subagents'),
    /** When the last run began to wait on the account's usage limit, and when the window resets (ISO). */
    runLimitSince: text('run_limit_since'),
    runLimitResetsAt: text('run_limit_resets_at'),
    /** The Session whose agent started this one through `spawn_sessions`, and that call's tool-use id; null for any other Session. */
    spawnedBySessionId: text('spawned_by_session_id').references((): AnySQLiteColumn => sessions.id, {
      onDelete: 'set null',
    }),
    spawnCallId: text('spawn_call_id'),
    /** The kind of work a Spawned Session was given (`SpawnRole`); null for any other Session. */
    spawnRole: text('spawn_role').$type<SpawnRole>(),
    /** A Spawned Session's reply when its last run ended, masked and cut, and when it ended. */
    spawnResult: text('spawn_result'),
    spawnResultAt: text('spawn_result_at'),
    /** When the starting Session's agent got that result (a wait, a status read or a report message); null until then. */
    spawnDeliveredAt: text('spawn_delivered_at'),
    createdAt: text('created_at').notNull().default(nowIso),
    lastActiveAt: text('last_active_at').notNull().default(nowIso),
    /** Lifecycle (docs/specs/session-lifecycle.md). Pinned order, lowest first. */
    pinnedAt: text('pinned_at'),
    pinOrder: real('pin_order'),
    /** A place in Active the operator dragged to, highest first; null sorts by last activity. */
    activeOrder: real('active_order'),
    settledAt: text('settled_at'),
    settledBy: text('settled_by').$type<SettledBy>(),
    /** The operator reopened it; auto-settle skips it until the next run starts. */
    reopenedAt: text('reopened_at'),
    archivedAt: text('archived_at'),
    /**
     * When the operator last saw the Session: a run that finished after it leaves the Session unread. Null is marked
     * unread, or never read.
     */
    readAt: text('read_at'),
    /** False is the per-Session Never. */
    autoSettle: bool('auto_settle').notNull().default(true),
    /** The Session group it lists in (docs/specs/session-groups.md); null for none. */
    groupId: text('group_id').references(() => sessionGroups.id, { onDelete: 'set null' }),
    /** Its place in the group, lowest first: a Session that joins goes last. */
    groupOrder: real('group_order'),
    /**
     * The Session a side chat asks beside (docs/specs/side-chats.md): it works in that Session's folder and is deleted
     * or archived with it; null for any other Session.
     */
    sideChatOf: text('side_chat_of').references((): AnySQLiteColumn => sessions.id, { onDelete: 'cascade' }),
    /** JSON `SessionGoal`: the goal the agent works toward across turns; null with none (docs/specs/goals-and-compact.md). */
    goal: text(),
    /** Where a Session in a Repo works: its Session worktree or the Repo folder (docs/specs/git-actions.md). */
    workspaceMode: text('workspace_mode').$type<WorkspaceMode>().notNull().default(WorkspaceMode.Worktree),
    /** JSON `ModelOptions`: fast mode, thinking, the 1M window and ultracode; null for the defaults. */
    modelOptions: text('model_options'),
    /**
     * Background compaction: the Claude Code conversation a compacted copy was prepared from, and the copy's id. The next
     * run starts on the copy while the Session's conversation is still the one it was made from.
     */
    preparedFrom: text('prepared_from'),
    preparedCopy: text('prepared_copy'),
  },
  (table) => [
    index('sessions_archived_idx').on(table.archivedAt),
    index('sessions_side_chat_idx').on(table.sideChatOf),
    index('sessions_group_idx').on(table.groupId),
    check('sessions_settled_by', sql`${table.settledBy} IN ('operator', 'inactive', 'pull_request')`),
    index('sessions_spawned_by_idx').on(table.spawnedBySessionId),
    index('sessions_alert_idx').on(table.alertId),
    index('sessions_state_idx').on(table.state),
    index('sessions_run_outcome_idx').on(table.runOutcome),
    index('sessions_active_idx').on(sql`${table.lastActiveAt} DESC`),
    index('sessions_repo_idx').on(table.repoId, sql`${table.lastActiveAt} DESC`),
    index('sessions_pr_session_idx').on(table.repoId, table.prNumber).where(sql`${table.prAction} IS NOT NULL`),
    check('sessions_pr_action', sql`${table.prAction} IN ('address_comments', 'check_replies', 'review')`),
    check(
      'sessions_pr_action_threads_json',
      sql`${table.prActionThreads} IS NULL OR json_valid(${table.prActionThreads})`,
    ),
    uniqueIndex('sessions_one_pr_review_idx').on(table.repoId, table.prNumber).where(sql`${table.kind} = 'pr_review'`),
  ],
);

/** One check of a Connection, Connector or MCP server, kept for the history stripe and to tell a break from a recovery. */
export const healthChecks = sqliteTable(
  'health_checks',
  {
    id: text().primaryKey().notNull(),
    /** `CheckTarget`. */
    target: text().notNull(),
    targetId: text('target_id').notNull(),
    /** `HealthStatus`: `ok`, `fail` or `auth`. */
    status: text().notNull(),
    detail: text(),
    latencyMs: integer('latency_ms'),
    checkedAt: text('checked_at').notNull(),
  },
  (table) => [
    index('health_checks_target_idx').on(table.target, table.targetId, table.checkedAt),
    // Retention deletes the oldest rows first.
    index('health_checks_checked_idx').on(table.checkedAt),
  ],
);

/** One tool call of a run, kept so the Agent runs page can say where the time went and what was slow. */
export const runSteps = sqliteTable(
  'run_steps',
  {
    /** The SDK's tool call id. */
    id: text().primaryKey().notNull(),
    /** No key: a run's history outlives its Session. */
    sessionId: text('session_id').notNull(),
    /** The run's start (`sessions.run_started_at`), which ties the step to its run. */
    runStartedAt: text('run_started_at').notNull(),
    /** The subagent that made the call; null for the main agent. */
    agentId: text('agent_id'),
    tool: text().notNull(),
    /** Redacted. */
    summary: text().notNull(),
    phase: text().$type<RunPhase>().notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    /** Time the call spent waiting for an Approval or an answer. */
    waitedMs: integer('waited_ms').notNull().default(0),
    ok: bool('ok'),
    /** Redacted. */
    error: text(),
  },
  (table) => [
    index('run_steps_session_idx').on(table.sessionId, table.startedAt),
    // Retention deletes the oldest steps first, in small batches.
    index('run_steps_started_idx').on(table.startedAt),
    // The command history reads finished `Bash` steps, newest first.
    index('run_steps_tool_idx').on(table.tool, table.startedAt),
  ],
);

/** One subagent a run started, kept after the run so account usage can say what each subagent did and how it ended. */
export const runAgents = sqliteTable(
  'run_agents',
  {
    id: text().primaryKey().notNull(),
    /** No key: a run's history outlives its Session. */
    sessionId: text('session_id').notNull(),
    /** The run's start (`sessions.run_started_at`), which ties the subagent to its run. */
    runStartedAt: text('run_started_at').notNull(),
    /** The SDK's task id; the `agent_id` of this subagent's steps and usage lines. */
    taskId: text('task_id').notNull(),
    /** The subagent that started this one; null when the main agent did. */
    parentId: text('parent_id'),
    type: text(),
    /** Redacted, cut to 200 characters. */
    description: text().notNull(),
    status: text().$type<SubagentStatus>().notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    /** Why a failed subagent failed, when the SDK said: redacted, cut to 500 characters. */
    error: text(),
    /**
     * The tool call that started the subagent in this run: its Agent call, or the SendMessage that resumed it. Its model
     * messages name the Agent call in every later run, so usage finds the subagent by it.
     */
    toolUseId: text('tool_use_id'),
  },
  (table) => [
    unique('run_agents_task').on(table.sessionId, table.runStartedAt, table.taskId),
    index('run_agents_started_idx').on(table.startedAt),
    index('run_agents_call_idx').on(table.sessionId, table.toolUseId),
  ],
);

/** What each run used: raw token counts per agent and model, and the cost the SDK reported. */
export const runUsage = sqliteTable(
  'run_usage',
  {
    id: text().primaryKey().notNull(),
    /** No key: a run's history outlives its Session. */
    sessionId: text('session_id').notNull(),
    runStartedAt: text('run_started_at').notNull(),
    finishedAt: text('finished_at').notNull(),
    /** The account the run ended on, `cliproxy` through CLIProxy; null for runs kept before this column. No key: a removed account's runs stay. */
    accountId: text('account_id'),
    /** What the run was for (`RunPurpose`); null for a run kept before purposes were recorded. */
    purpose: text(),
    /** What the SDK reported; the page prices the raw tokens in `breakdown` itself. */
    costUsd: real('cost_usd').notNull(),
    /** Every token of the run: input, output, cache read and cache write. */
    tokens: integer().notNull(),
    /** JSON array of `UsageLine`: raw token counts per agent and model. Null for a run kept before they were. */
    breakdown: text(),
  },
  (table) => [
    index('run_usage_finished_idx').on(table.finishedAt),
    index('run_usage_account_idx').on(table.accountId, table.finishedAt),
    unique('run_usage_run').on(table.sessionId, table.runStartedAt),
  ],
);

/**
 * How each run ended, one row per ended run, with why a failed one failed. Kept 90 days, past its Session: the title and
 * kind are copied when the run ends.
 */
export const runOutcomes = sqliteTable(
  'run_outcomes',
  {
    id: text().primaryKey().notNull(),
    /** No key: the row outlives its Session. */
    sessionId: text('session_id').notNull(),
    sessionTitle: text('session_title').notNull(),
    sessionKind: text('session_kind').notNull(),
    runStartedAt: text('run_started_at').notNull(),
    endedAt: text('ended_at').notNull(),
    /** As `run_usage.account_id`: `cliproxy` through CLIProxy, null when no account can be named. */
    accountId: text('account_id'),
    /** `RunPurpose`. */
    purpose: text().notNull(),
    outcome: text().$type<RunOutcome>().notNull(),
    /** `FailureClass`; null for a run that did not fail. */
    failureClass: text('failure_class').$type<FailureClass>(),
    /** The exact error: the SDK's words, what was thrown, or the failed step's error. Redacted, 500 characters. */
    message: text(),
    /** The SDK's error code or subtype, or the console's own `ErrorCode`. */
    code: text(),
    /** Whether a Retry may work with nothing changed; null when the console cannot tell. */
    retryable: bool('retryable'),
    /** When the account's usage window resets, for a usage limit. */
    resetsAt: text('resets_at'),
    /** The tool of the run's last failed step. */
    failedTool: text('failed_tool'),
    /** The subagent that made that step; null for the main agent. */
    failedAgentId: text('failed_agent_id'),
  },
  (table) => [
    unique('run_outcomes_run').on(table.sessionId, table.runStartedAt),
    // Retention deletes the oldest rows first; the failures list reads newest first.
    index('run_outcomes_ended_idx').on(table.endedAt),
  ],
);

/**
 * Usage history: the tokens, cost and agents of ended runs, added up per local day and per everything the Usage page
 * groups by. Kept forever: no key to a Session, never pruned, never touched by a delete.
 */
export const usageDaily = sqliteTable(
  'usage_daily',
  {
    /** The machine's local day the run ended, `YYYY-MM-DD`. */
    day: text().notNull(),
    /** The account the run ended on, `cliproxy` through CLIProxy; `''` when no account can be named. */
    accountId: text('account_id').notNull(),
    /** `''` for tokens the SDK did not split by model, and for the agent counts. */
    model: text().notNull(),
    /** `RunPurpose`; `''` for a run kept before purposes were recorded. */
    purpose: text().notNull(),
    sessionKind: text('session_kind').notNull(),
    /** The subagent type; `''` for the main agent, `?` for a subagent whose type was not kept. */
    agentType: text('agent_type').notNull(),
    /** The prices `cost_usd` was worked out at, when the row was written. */
    priceVersion: integer('price_version').notNull(),
    input: integer().notNull().default(0),
    output: integer().notNull().default(0),
    cacheRead: integer('cache_read').notNull().default(0),
    cacheWrite: integer('cache_write').notNull().default(0),
    /** Every token, including runs whose tokens were kept only as a total. */
    tokens: integer().notNull().default(0),
    costUsd: real('cost_usd').notNull().default(0),
    agentsRun: integer('agents_run').notNull().default(0),
    agentsFailed: integer('agents_failed').notNull().default(0),
    /** Milliseconds the timed agents took, together. */
    agentMs: integer('agent_ms').notNull().default(0),
    agentsTimed: integer('agents_timed').notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.accountId,
        table.model,
        table.purpose,
        table.sessionKind,
        table.agentType,
        table.priceVersion,
      ],
    }),
  ],
);

/** Usage history: ended runs and their subagents, counted per local day, account, work and outcome. Kept forever. */
export const runDaily = sqliteTable(
  'run_daily',
  {
    day: text().notNull(),
    /** As `usage_daily.account_id`. */
    accountId: text('account_id').notNull(),
    /** As `usage_daily.purpose`. */
    purpose: text().notNull(),
    sessionKind: text('session_kind').notNull(),
    /** `RunOutcome`; `''` for a run counted before outcomes were kept. */
    outcome: text().notNull(),
    runs: integer().notNull().default(0),
    subagents: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.accountId, table.purpose, table.sessionKind, table.outcome] })],
);

export const actionLog = sqliteTable(
  'action_log',
  {
    id: text().primaryKey().notNull(),
    at: text().notNull().default(nowIso),
    actor: text().$type<ActionActor>().notNull(),
    kind: text().$type<ActionKind>().notNull(),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    target: text().notNull(),
    /** Redacted. */
    command: text().notNull(),
    outcome: text().$type<ActionOutcome>().notNull().default(ActionOutcome.Pending),
    errorMessage: text('error_message'),
    finishedAt: text('finished_at'),
    /** The Connection a database query was for. */
    connectionId: text('connection_id').references((): AnySQLiteColumn => connections.id, { onDelete: 'set null' }),
    alertId: text('alert_id').references((): AnySQLiteColumn => alerts.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('action_log_at_idx').on(sql`${table.at} DESC`),
    index('action_log_session_idx').on(table.sessionId, table.at),
    index('action_log_connection_idx').on(table.connectionId),
    index('action_log_alert_idx').on(table.alertId),
  ],
);

export const approvals = sqliteTable(
  'approvals',
  {
    id: text().primaryKey().notNull(),
    /** Null for an edit: the Action Log does not record edits. */
    actionLogId: text('action_log_id')
      .unique()
      .references(() => actionLog.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    kind: text().$type<ApprovalKind>().notNull(),
    summary: text().notNull(),
    /** The subagent whose tool call asked; null when the main agent did, and for Approvals before this column. */
    subagentId: text('subagent_id'),
    /** The integration CLI the operator may stop being asked about for the Session; null when the Approval offers no such choice. */
    trustCli: text('trust_cli'),
    status: text().$type<ApprovalStatus>().notNull().default(ApprovalStatus.Pending),
    /** How long the operator's yes lasts: `session` or `always` added an Approval grant; null for once, or a no. */
    remember: text().$type<ApprovalRemember>(),
    requestedAt: text('requested_at').notNull().default(nowIso),
    decidedAt: text('decided_at'),
  },
  (table) => [
    index('approvals_pending_idx').on(table.requestedAt).where(sql`${table.status} = 'pending'`),
    index('approvals_session_idx').on(table.sessionId),
  ],
);

/** Servers the operator removed. Their config is gone from every account; the row keeps them listed to sign in again. */
export const removedMcpServers = sqliteTable('removed_mcp_servers', {
  name: text().primaryKey().notNull(),
  scope: text().$type<McpScope>().notNull(),
  transport: text().$type<McpTransport>().notNull(),
  /** Command or URL. Env vars and headers are not kept. */
  target: text().notNull(),
  removedAt: text('removed_at').notNull().default(nowIso),
});

/** Servers left out of every session the console starts. */
export const disabledMcpServers = sqliteTable('disabled_mcp_servers', {
  name: text().primaryKey().notNull(),
  disabledAt: text('disabled_at').notNull().default(nowIso),
});

/** One row per Connector, seeded by the migration. `config` never holds a secret. */
export const connectors = sqliteTable(
  'connectors',
  {
    id: text().$type<ConnectorId>().primaryKey().notNull(),
    status: text()
      .$type<HealthStatus>()
      .notNull()
      .default('off' as HealthStatus),
    statusDetail: text('status_detail'),
    /** Site, workspace or org shown in the list. */
    accountLabel: text('account_label'),
    /** Signed-in user on a Git host. */
    login: text(),
    config: text().notNull().default('{}'),
    lastCheckedAt: text('last_checked_at'),
  },
  (table) => [check('connectors_config_json', sql`json_valid(${table.config})`)],
);

/** A database the agent can reach. The server is registered under the same name; `config` never holds a secret. */
export const connections = sqliteTable(
  'connections',
  {
    id: text().primaryKey().notNull(),
    name: text().notNull().unique(),
    type: text().$type<ConnectionType>().notNull(),
    access: text()
      .$type<AccessLevel>()
      .notNull()
      .default('read' as AccessLevel),
    config: text().notNull().default('{}'),
    status: text()
      .$type<HealthStatus>()
      .notNull()
      .default('off' as HealthStatus),
    statusDetail: text('status_detail'),
    latencyMs: integer('latency_ms'),
    lastCheckedAt: text('last_checked_at'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [check('connections_config_json', sql`json_valid(${table.config})`)],
);

/** A local git repository, identified by its top folder. Branch and dirty state are read from git, never stored. */
export const repos = sqliteTable('repos', {
  id: text().primaryKey().notNull(),
  name: text().notNull(),
  path: text().notNull().unique(),
  host: text().$type<GitHost>().notNull(),
  /** `owner/name` on the host; null for local. */
  remoteSlug: text('remote_slug'),
  /** The `owner/name` the folder's `origin` named when the console last read it; `remote_slug` follows it until the host says otherwise. */
  originSlug: text('origin_slug'),
  defaultBranch: text('default_branch').notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
  /** Set when the operator removed it and kept its Sessions; importing the folder again clears it. */
  removedAt: text('removed_at'),
  /** The operator's Issue tracker address for the Repo; null works it out from the folder's `origin` remote. */
  issueTrackerUrl: text('issue_tracker_url'),
  /** JSON array of the Repo's own Actions (`RepoActionInput`), in order; null for none. */
  actions: text(),
  /** A theme accent name for its badge; null for the default (docs/specs/git-actions.md). */
  color: text(),
  /** An emoji for its badge; null for the monogram, or the Project file's icon. */
  icon: text(),
  /** Pinned Repos sort first; hidden ones stay out of New Session and the Repo filter. */
  pinnedAt: text('pinned_at'),
  hiddenAt: text('hidden_at'),
  /** The Repo group it lists under; null for none. */
  groupName: text('group_name'),
  /** Moves the clean folder forward to origin's default branch after each background fetch. */
  autoPull: bool('auto_pull').notNull().default(false),
  /** New Session's choices for this Repo; null takes the console's. */
  defaultWorkspaceMode: text('default_workspace_mode').$type<WorkspaceMode>(),
  defaultAccessMode: text('default_access_mode').$type<AccessMode>(),
  /** The self-hosted server it lives on; null on the host's public server. */
  hostServer: text('host_server'),
  /** The Git host account its pull requests go through; null for the host CLI's own sign-in. */
  hostAccountId: text('host_account_id').references((): AnySQLiteColumn => gitHostAccounts.id, {
    onDelete: 'set null',
  }),
});

/**
 * A Git host account: one sign-in on one server. A token account's token is in the Keychain as
 * `git-host-token:<id>` (ADR 0005); a CLI account names the CLI's login.
 */
export const gitHostAccounts = sqliteTable('git_host_accounts', {
  id: text().primaryKey().notNull(),
  host: text().$type<GitHost>().notNull(),
  server: text().notNull(),
  login: text(),
  auth: text().$type<HostAuth>().notNull(),
  status: text().$type<HostAccountStatus>().notNull(),
  error: text(),
  createdAt: text('created_at').notNull().default(nowIso),
});

/** Files of a pull request the operator ticked Viewed, on a host that keeps no ticks of its own. */
export const prViewedFiles = sqliteTable(
  'pr_viewed_files',
  {
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    prNumber: integer('pr_number').notNull(),
    path: text().notNull(),
    viewedAt: text('viewed_at').notNull().default(nowIso),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.prNumber, table.path] })],
);

/** A saved view of the Pull requests list: a name and its filters, as JSON (`PrListFilters`). */
export const prSavedViews = sqliteTable('pr_saved_views', {
  id: text().primaryKey().notNull(),
  name: text().notNull(),
  filters: text().notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
});

/**
 * The `pre-push` hook of a Repo the operator approved, by the SHA-256 over its files' names and text: one changed byte
 * asks again (docs/specs/git-actions.md).
 */
export const pushHookApprovals = sqliteTable('push_hook_approvals', {
  repoId: text('repo_id')
    .primaryKey()
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' }),
  digest: text().notNull(),
  approvedAt: text('approved_at').notNull().default(nowIso),
});

/**
 * A `worktreeLayout` command of a Repo's Project file the operator approved on this machine, by the SHA-256 of its exact
 * text: one changed character asks again.
 */
export const layoutCommandApprovals = sqliteTable(
  'layout_command_approvals',
  {
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    kind: text().$type<LayoutCommandKind>().notNull(),
    commandHash: text('command_hash').notNull(),
    approvedAt: text('approved_at').notNull().default(nowIso),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.kind] })],
);

/** The agent's submitted review of a pull request, tied to the commit it read. Written once `submit_review` succeeds. */
export const prAgentReviews = sqliteTable(
  'pr_agent_reviews',
  {
    id: text().primaryKey().notNull(),
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    prNumber: integer('pr_number').notNull(),
    headSha: text('head_sha').notNull(),
    sessionId: text('session_id').references((): AnySQLiteColumn => sessions.id, { onDelete: 'set null' }),
    decision: text().$type<ReviewVerdict>(),
    verdict: text(),
    /** The production branch the change was compared with, and its commit then. */
    baseBranch: text('base_branch'),
    baseSha: text('base_sha'),
    /** What the operator told the agent when starting the review; null when empty. */
    note: text(),
    /** The full review as Markdown. */
    report: text(),
    findings: text().notNull().default('[]'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [
    index('pr_agent_reviews_pr_idx').on(table.repoId, table.prNumber, sql`${table.createdAt} DESC`),
    check('pr_agent_reviews_findings_json', sql`json_valid(${table.findings})`),
  ],
);

/** Comments the agent posted on the Git host. Everything else about a pull request's comments comes from the host. */
export const agentComments = sqliteTable(
  'agent_comments',
  {
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    prNumber: integer('pr_number').notNull(),
    /** The host's comment id. */
    commentId: text('comment_id').notNull(),
    /** Null for a thread reply. */
    agentReviewId: text('agent_review_id').references(() => prAgentReviews.id, { onDelete: 'set null' }),
    postedAt: text('posted_at').notNull().default(nowIso),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.prNumber, table.commentId] })],
);

/** The log source a row belongs to: a `LogSource`. The code validates it. */
const connectorColumn = () =>
  text('connector')
    .$type<LogSource>()
    .notNull()
    .default('datadog' as LogSource);

/** A service of one log source in one env. Found by a Scan; the operator links it to a Repo. */
export const services = sqliteTable(
  'services',
  {
    id: text().primaryKey().notNull(),
    connector: connectorColumn(),
    /** The service name in the log source. */
    name: text().notNull(),
    /** The env in the log source. */
    env: text().notNull(),
    repoId: text('repo_id').references(() => repos.id, { onDelete: 'set null' }),
    /** The Git host URL of the code: from the logs' `git.repository_url` tag, or set by the operator. */
    repoUrl: text('repo_url'),
    /** Null: the Connector's default. */
    checkInterval: text('check_interval').$type<CheckInterval>(),
    /** When the code finder last looked for this Service's code and found none; null before it has looked. */
    codeLookedAt: text('code_looked_at'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [unique('services_connector_name_env').on(table.connector, table.name, table.env)],
);

export const routes = sqliteTable(
  'routes',
  {
    id: text().primaryKey().notNull(),
    serviceId: text('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    method: text().notNull(),
    path: text().notNull(),
    ignored: bool('ignored').notNull().default(false),
    /** Why it is ignored or expected to fail. */
    note: text(),
  },
  (table) => [
    unique('routes_service_method_path').on(table.serviceId, table.method, table.path),
    check('routes_ignored_bool', sql`${table.ignored} IN (0, 1)`),
  ],
);

export const scans = sqliteTable(
  'scans',
  {
    id: text().primaryKey().notNull(),
    connector: connectorColumn(),
    triggeredBy: text('triggered_by').$type<ScanTrigger>().notNull(),
    /** Null: every Service. */
    serviceId: text('service_id').references(() => services.id, { onDelete: 'cascade' }),
    windowSize: text('window_size').$type<ScanWindow>().notNull(),
    /** JSON array of the Datadog environments read. */
    envs: text().notNull().default('[]'),
    /** JSON array of the Datadog Service names read; null for every Service with failing requests. */
    services: text(),
    /** JSON array of the HTTP status codes read; empty for every code from 400 up. */
    statusCodes: text('status_codes').notNull().default('[]'),
    status: text()
      .$type<ScanStatus>()
      .notNull()
      .default('running' as ScanStatus),
    /** `interrupted` when the daemon stopped mid-Scan. */
    errorCode: text('error_code'),
    /** Why a Scan failed; on an `ok` Scan, its notes one to a line (lines skipped, a read stopped at the cap). */
    errorMessage: text('error_message'),
    startedAt: text('started_at').notNull().default(nowIso),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('scans_started_idx').on(sql`${table.startedAt} DESC`),
    index('scans_service_idx').on(table.serviceId, sql`${table.startedAt} DESC`),
  ],
);

export const scanRouteResults = sqliteTable(
  'scan_route_results',
  {
    scanId: text('scan_id')
      .notNull()
      .references(() => scans.id, { onDelete: 'cascade' }),
    routeId: text('route_id')
      .notNull()
      .references(() => routes.id, { onDelete: 'cascade' }),
    scannedAt: text('scanned_at').notNull(),
    errorCount: integer('error_count').notNull(),
    state: text().$type<RouteState>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scanId, table.routeId] }),
    index('scan_route_results_route_idx').on(table.routeId, sql`${table.scannedAt} DESC`),
  ],
);

/** One per Fingerprint. Its status moves only through the Verification, Review and Fix flows. */
export const alerts = sqliteTable(
  'alerts',
  {
    id: text().primaryKey().notNull(),
    routeId: text('route_id')
      .notNull()
      .references(() => routes.id, { onDelete: 'cascade' }),
    connector: connectorColumn(),
    fingerprint: text().notNull().unique(),
    /** The HTTP status code its logs answered with; null for Alerts from before Scans read codes. */
    httpStatus: integer('http_status'),
    source: text()
      .$type<AlertSource>()
      .notNull()
      .default('scan' as AlertSource),
    severity: text().$type<Severity>().notNull(),
    status: text()
      .$type<AlertStatus>()
      .notNull()
      .default('open' as AlertStatus),
    title: text().notNull(),
    /** Message of the newest Sample. */
    logLine: text('log_line').notNull(),
    eventCount: integer('event_count').notNull(),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    resolvedAt: text('resolved_at'),
    /** The latest Scan that covered the Alert's Service and did not see it: a healthy sighting. */
    clearedAt: text('cleared_at'),
    regressionCount: integer('regression_count').notNull().default(0),
    samples: text().notNull().default('[]'),
    /** Datadog: the query string. OpenTelemetry logs: a JSON filter `{service, env, status, method, path}`. CloudWatch logs: `{log_group, status, method, path}`. */
    sourceQuery: text('source_query').notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (table) => [
    index('alerts_status_idx').on(table.status, sql`${table.lastSeenAt} DESC`),
    index('alerts_route_idx').on(table.routeId),
    // The sidebar badge counts open Alerts from this index alone, with no walk over the Alerts' Samples.
    index('alerts_summary_idx').on(table.status, table.httpStatus),
    check(
      'alerts_samples_json',
      sql`json_valid(${table.samples}) AND json_type(${table.samples}) = 'array' AND json_array_length(${table.samples}) <= 25`,
    ),
  ],
);

export const alertEvents = sqliteTable(
  'alert_events',
  {
    id: text().primaryKey().notNull(),
    alertId: text('alert_id')
      .notNull()
      .references(() => alerts.id, { onDelete: 'cascade' }),
    kind: text().$type<AlertEventKind>().notNull(),
    actor: text().$type<AlertActor>().notNull(),
    data: text().notNull().default('{}'),
    at: text().notNull().default(nowIso),
  },
  (table) => [
    index('alert_events_alert_idx').on(table.alertId, table.at),
    // Retention deletes the oldest events first.
    index('alert_events_at_idx').on(table.at),
    check('alert_events_data_json', sql`json_valid(${table.data})`),
  ],
);

export const reports = sqliteTable(
  'reports',
  {
    id: text().primaryKey().notNull(),
    alertId: text('alert_id')
      .notNull()
      .references(() => alerts.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    status: text()
      .$type<RunStatus>()
      .notNull()
      .default('running' as RunStatus),
    /** The agent's recommendation. */
    kind: text().$type<ReportKind>(),
    /** Short name; ends the fix branch. */
    slug: text(),
    /** The Verification's agent run. */
    sdkSessionId: text('sdk_session_id'),
    steps: text().notNull().default('[]'),
    replay: text(),
    rootCause: text('root_cause'),
    proposedFix: text('proposed_fix'),
    diff: text(),
    markdown: text(),
    /** Set once the Report file is written. */
    markdownPath: text('markdown_path'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull().default(nowIso),
    /** When the latest attempt began: a retry starts the clock again. Null until the first retry: then `created_at`. */
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    ...jobCopyColumns(),
    /** The scratch copy's folder; null once removed. */
    scratchPath: text('scratch_path'),
  },
  (table) => [
    unique('reports_alert_version').on(table.alertId, table.version),
    uniqueIndex('reports_one_running_idx').on(table.alertId).where(sql`${table.status} = 'running'`),
    check('reports_steps_json', sql`json_valid(${table.steps})`),
    check('reports_replay_json', sql`${table.replay} IS NULL OR json_valid(${table.replay})`),
    check('reports_diff_json', sql`${table.diff} IS NULL OR json_valid(${table.diff})`),
    check('reports_skill_json', sql`${table.skill} IS NULL OR json_valid(${table.skill})`),
  ],
);

export const reviews = sqliteTable(
  'reviews',
  {
    id: text().primaryKey().notNull(),
    reportId: text('report_id')
      .notNull()
      .references(() => reports.id, { onDelete: 'cascade' }),
    decision: text().$type<ReviewDecision>().notNull(),
    /** Set when confirmed. */
    kind: text().$type<ReportKind>(),
    decidedAt: text('decided_at').notNull().default(nowIso),
    undoneAt: text('undone_at'),
  },
  (table) => [
    index('reviews_report_idx').on(table.reportId),
    uniqueIndex('reviews_one_active_idx').on(table.reportId).where(sql`${table.undoneAt} IS NULL`),
    check('reviews_kind_with_decision', sql`(${table.decision} = 'confirmed') = (${table.kind} IS NOT NULL)`),
  ],
);

export const fixes = sqliteTable(
  'fixes',
  {
    id: text().primaryKey().notNull(),
    reviewId: text('review_id')
      .notNull()
      .unique()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    stage: text()
      .$type<FixStage>()
      .notNull()
      .default('branch' as FixStage),
    status: text()
      .$type<FixStatus>()
      .notNull()
      .default('running' as FixStatus),
    /** `fix/<slug>`, set at the Branch stage. */
    branch: text(),
    prNumber: integer('pr_number'),
    prUrl: text('pr_url'),
    errorMessage: text('error_message'),
    startedAt: text('started_at').notNull().default(nowIso),
    finishedAt: text('finished_at'),
    ...jobCopyColumns(),
  },
  (table) => [
    index('fixes_session_idx').on(table.sessionId),
    check('fixes_skill_json', sql`${table.skill} IS NULL OR json_valid(${table.skill})`),
  ],
);

/** The pull requests the console opened for a `repo` Session, one row per number; the list shown is newest first. */
export const sessionPullRequests = sqliteTable(
  'session_pull_requests',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    url: text().notNull(),
    /** The branch the pull request came from. */
    branch: text().notNull(),
    /** When the console recorded it. */
    createdAt: text('created_at').notNull(),
    /** The head commit and `PrState` as the host last reported them, for Worktree cleanup's merged rule. */
    headSha: text('head_sha'),
    state: text(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.number] })],
);

/** The issues linked to a Session, by hand or because the Session started from one (docs/specs/issues.md). */
export const sessionIssues = sqliteTable(
  'session_issues',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The Repo whose issue tracker holds the issue. */
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    /** The tracker's own id: `12`, `OPS-7`. */
    key: text().notNull(),
    /** `IssueTrackerKind` when it was linked. */
    tracker: text().notNull(),
    url: text().notNull(),
    title: text().notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.repoId, table.key] }),
    index('session_issues_issue_idx').on(table.repoId, table.key),
  ],
);

/** A token the operator gave the console for one issue tracker account; the token itself is in the Keychain. */
export const issueTrackerAccounts = sqliteTable(
  'issue_tracker_accounts',
  {
    /** `IssueTrackerKind`. */
    kind: text().notNull(),
    /** The host, organization or workspace the token is for. */
    account: text().notNull(),
    /** Jira Cloud's sign-in email; null elsewhere. Not a secret. */
    email: text(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [primaryKey({ columns: [table.kind, table.account] })],
);

/**
 * The worktree of a deleted Session, left for Worktree cleanup to remove once it is safe ("Delete worktrees with
 * deleted Sessions"). The row goes when the folder does.
 */
export const deletedSessionWorktrees = sqliteTable('deleted_session_worktrees', {
  path: text().primaryKey().notNull(),
  /** No key: the Session row is gone. */
  sessionId: text('session_id').notNull(),
  repoId: text('repo_id').notNull(),
  branch: text(),
  title: text().notNull(),
  deletedAt: text('deleted_at').notNull(),
  /** The Session's last activity before it was deleted. */
  lastActivityAt: text('last_activity_at').notNull(),
});

/** The last Storage cleanup report of each trigger. */
export const storageCleanupRuns = sqliteTable(
  'storage_cleanup_runs',
  {
    trigger: text().primaryKey().notNull(),
    finishedAt: text('finished_at').notNull(),
    /** JSON `CleanupReport`. */
    report: text().notNull(),
  },
  (table) => [
    check('storage_cleanup_runs_trigger', sql`${table.trigger} IN ('automatic', 'manual')`),
    check('storage_cleanup_runs_report_json', sql`json_valid(${table.report})`),
  ],
);

/** A Queued message: one the operator queued behind the Session's run, in the Session's queue order. */
export const queuedMessages = sqliteTable(
  'queued_messages',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The message as the console sends it: the operator's words, then the file list and element blocks it appends. */
    text: text().notNull(),
    /** Order in the Session's queue, lowest first; the front takes one below the lowest. */
    position: integer().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('queued_messages_session_idx').on(table.sessionId, table.position)],
);

/** A Custom Skill: a named instruction document the operator writes; a run loads it when it is the run's to load. */
export const skills = sqliteTable(
  'skills',
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    instructions: text().notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (table) => [uniqueIndex('skills_name_idx').on(sql`${table.name} COLLATE NOCASE`)],
);

/** The Skill packs the operator installed. The catalog of packs lives in code. */
export const installedSkillPacks = sqliteTable('installed_skill_packs', {
  packId: text('pack_id').primaryKey().notNull(),
  installedAt: text('installed_at').notNull().default(nowIso),
});

/**
 * The turns of a Session's runs on Cursor, as the console showed them when each run ended: Cursor's CLI replays a
 * session with no times, so the console keeps its own record to show them among other agents' turns.
 */
export const cursorTurns = sqliteTable(
  'cursor_turns',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    role: text().$type<'user' | 'agent'>().notNull(),
    /** JSON array of the turn's parts. */
    parts: text().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('cursor_turns_session_idx').on(table.sessionId, table.createdAt),
    check('cursor_turns_role', sql`${table.role} IN ('user', 'agent')`),
  ],
);

/**
 * A conversation `/clear` closed: the Session's messages up to it, kept to show above the New session line, and the
 * agent's own stores it used, so they go with the Session (docs/specs/goals-and-compact.md).
 */
export const clearedConversations = sqliteTable(
  'cleared_conversations',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** JSON array of the `Message`s as the Session page showed them. */
    messages: text().notNull(),
    sdkSessionId: text('sdk_session_id'),
    codexThreadId: text('codex_thread_id'),
    clearedAt: text('cleared_at').notNull(),
  },
  (table) => [index('cleared_conversations_session_idx').on(table.sessionId, table.clearedAt)],
);

/**
 * A Session's Turn checkpoints: its folder after each turn as a commit under `refs/ops-console/checkpoints/<session>/<n>`
 * in the folder's repository. Ordinal 0 is the folder before the first turn.
 */
export const sessionCheckpoints = sqliteTable(
  'session_checkpoints',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ordinal: integer().notNull(),
    /** The prompt turn `ordinal` began with, as the agent's store names it; null for 0. */
    messageId: text('message_id'),
    status: text().$type<'ready' | 'missing'>().notNull(),
    /** Null when `missing`. */
    commitSha: text('commit_sha'),
    /** JSON `[{ path, additions, deletions }]` against checkpoint `ordinal - 1`. */
    files: text().notNull().default('[]'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('session_checkpoints_ordinal').on(table.sessionId, table.ordinal),
    check('session_checkpoints_status', sql`${table.status} IN ('ready', 'missing')`),
  ],
);

/**
 * An Opened Repo's folder after one turn of a Session, saved as a commit in a hidden ref of that Repo
 * (`refs/ops-console/checkpoints/<session>/repos/<repo>/<n>`). `ordinal` is the Session's own Turn checkpoint's.
 */
export const openedRepoCheckpoints = sqliteTable(
  'opened_repo_checkpoints',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    ordinal: integer().notNull(),
    status: text().$type<'ready' | 'missing'>().notNull(),
    /** Null when `missing`. */
    commitSha: text('commit_sha'),
    /** JSON `[{ path, additions, deletions }]` against the Repo's checkpoint before it. */
    files: text().notNull().default('[]'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('opened_repo_checkpoints_ordinal').on(table.sessionId, table.repoId, table.ordinal),
    check('opened_repo_checkpoints_status', sql`${table.status} IN ('ready', 'missing')`),
  ],
);

/**
 * A Claude Code or Codex conversation imported from its own store into a Session. One per conversation: importing it
 * again opens the same Session.
 */
export const importedSessions = sqliteTable(
  'imported_sessions',
  {
    id: text().primaryKey().notNull(),
    agent: text().$type<'claude' | 'codex'>().notNull(),
    /** The conversation's id in its agent's store: Claude Code's session id, Codex's thread id. */
    nativeId: text('native_id').notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    importedAt: text('imported_at').notNull(),
  },
  (table) => [
    uniqueIndex('imported_sessions_native').on(table.agent, table.nativeId),
    check('imported_sessions_agent', sql`${table.agent} IN ('claude', 'codex')`),
  ],
);

/**
 * The skill a Session message was sent with. The transcript keeps only the prompt the agent got, so a row holds that
 * prompt to find its message again, and the text the operator typed to show in its place.
 */
export const messageSkills = sqliteTable(
  'message_skills',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    prompt: text().notNull(),
    typed: text().notNull(),
    kind: text().$type<'builtin' | 'custom' | 'project' | 'agent'>().notNull(),
    name: text().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('message_skills_session_idx').on(table.sessionId, table.createdAt),
    check('message_skills_kind', sql`${table.kind} IN ('builtin', 'custom', 'project')`),
  ],
);

/** A command the daemon runs for a Session as the operator. Running state lives in memory; after a daemon restart every row is stopped. */
export const sessionProcesses = sqliteTable(
  'session_processes',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    command: text().notNull(),
    folder: text().notNull(),
    startedBy: text('started_by').notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    /** JSON of the variables an Action's process gets beside the login environment; null for none. */
    env: text(),
    /** The Action this process runs (`script.<id>.run`); null for a terminal or another script. */
    actionId: text('action_id'),
    /** `setup` or `settle` when the console started it for the worktree or the settle; null otherwise. */
    role: text().$type<ActionRole>(),
    /** The process stops when its Session settles. */
    stopOnSettle: integer('stop_on_settle', { mode: 'boolean' }).notNull().default(false),
    previewUrl: text('preview_url'),
  },
  (table) => [index('session_processes_session_idx').on(table.sessionId, table.createdAt)],
);

/** A model API the console calls to write titles, branch names, commit messages and pull request text. */
export const textGenerators = sqliteTable(
  'text_generators',
  {
    id: text().primaryKey().notNull(),
    kind: text().$type<TextGeneratorKind>().notNull(),
    label: text(),
    /** Empty for an Agent account generator. */
    baseUrl: text('base_url').notNull(),
    /** The Agent account an `agent_account` generator writes with; null for the API kinds. */
    accountId: text('account_id'),
    /** The model it writes with; null until picked. */
    model: text(),
    enabled: bool('enabled').notNull().default(true),
    /** Whether `text-generator:<id>` in the Keychain holds a key; the key itself is never here. */
    hasKey: bool('has_key').notNull().default(false),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [check('text_generators_kind', sql`${table.kind} IN ('openai_compatible', 'anthropic', 'agent_account')`)],
);

/**
 * A Repo's override of one daemon setting, or of one field of it (docs/specs/settings-scopes.md). No row: the Repo
 * inherits the daemon's value.
 */
export const repoSettingOverrides = sqliteTable(
  'repo_setting_overrides',
  {
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    /** A `RepoSettingId`, such as `text_generation.style` or `worktree_cleanup`. */
    settingId: text('setting_id').notNull(),
    /** JSON, checked against the setting's schema when written. */
    value: text().notNull(),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.settingId] })],
);

/** A page the agent published with `html_render`; its HTML is a file in the data folder's `html-renders/<session>/`. */
export const htmlRenders = sqliteTable(
  'html_renders',
  {
    /** The `html_render` call's id. */
    callId: text('call_id').primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    /** The height the agent gave, clamped to 80 to 2000. */
    height: integer().notNull(),
    /** JSON `[width, height][]` the daemon measured in Chrome; `[]` when it could not. */
    heights: text().notNull().default('[]'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [index('html_renders_session_idx').on(table.sessionId)],
);

/** An MCP App captured under a tool call: its `ui://` page is a file in the data folder's `mcp-apps/<session>/`. */
export const mcpApps = sqliteTable(
  'mcp_apps',
  {
    /** The tool call's id. */
    callId: text('call_id').primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    server: text().notNull(),
    tool: text().notNull(),
    resourceUri: text('resource_uri').notNull(),
    /** JSON of the resource's `ui.csp`, its well-formed origins only; null when it declares none. */
    csp: text(),
    /** JSON array of the device features the frame may ask for. */
    permissions: text().notNull().default('[]'),
    prefersBorder: bool('prefers_border'),
    /** JSON of the call's arguments and of its result, which the app gets once it starts. */
    toolInput: text('tool_input').notNull().default('{}'),
    toolResult: text('tool_result'),
    /** What the app last told the agent (`ui/update-model-context`); null when it said nothing or cleared it. */
    modelContext: text('model_context'),
    modelContextAt: text('model_context_at'),
    /** The `model_context` the agent last got with a prompt, so it gets each note once. */
    deliveredContext: text('delivered_context'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [index('mcp_apps_session_idx').on(table.sessionId)],
);

/**
 * A Command receipt: the answer the console gave a Session command that carried a client's Command id, so the same
 * request sent again gets that answer instead of starting the work twice. Kept 24 hours.
 */
export const commandReceipts = sqliteTable(
  'command_receipts',
  {
    /** The client's Command id. */
    id: text().primaryKey().notNull(),
    /** What the id was used for: the route and the Session or Approval it named. A repeat for anything else is refused. */
    command: text().notNull(),
    /** JSON of the `data` the command answered with; `null` for a command that answers 204. */
    response: text().notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [
    index('command_receipts_created_idx').on(table.createdAt),
    check('command_receipts_response_json', sql`json_valid(${table.response})`),
  ],
);

/** A Repo's own model for new Sessions (t3code's project default model); a null column inherits the Session defaults. */
export const repoSessionDefaults = sqliteTable('repo_session_defaults', {
  repoId: text('repo_id')
    .primaryKey()
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' }),
  model: text().$type<ModelId>(),
  effort: text().$type<Effort>(),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

/**
 * An Approval grant: a yes the operator chose to remember. The same request in its Session, or in every Session when
 * `session_id` is null, runs without asking until the Session is deleted or the operator removes the grant.
 */
export const approvalGrants = sqliteTable(
  'approval_grants',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    kind: text().$type<ApprovalKind>().notNull(),
    /** The command or write as its Approval showed it, secrets hidden; `*` for every file edit. */
    match: text().notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [index('approval_grants_match_idx').on(table.kind, table.match)],
);

/**
 * A Feedback report, kept on this machine only: nothing sends it. The text is scrubbed before it is stored; `trace`
 * is JSON, the tool names of the Session's last turns and how each ended, never what went in or came out.
 */
export const feedbackReports = sqliteTable(
  'feedback_reports',
  {
    id: text().primaryKey().notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    source: text().$type<FeedbackSource>().notNull(),
    /** No key: a report outlives its Session. */
    sessionId: text('session_id'),
    kind: text().$type<FeedbackKind>().notNull(),
    subject: text().notNull(),
    expected: text().notNull(),
    actual: text().notNull(),
    workaround: text().notNull(),
    version: text().notNull(),
    platform: text().notNull(),
    trace: text().notNull().default('[]'),
  },
  (table) => [index('feedback_reports_created_idx').on(table.createdAt)],
);

/** Linked environments: other consoles this one reaches (docs/specs/environments.md). */
export const linkedEnvironments = sqliteTable('linked_environments', {
  id: text().primaryKey().notNull(),
  kind: text().$type<LinkKind>().notNull(),
  label: text().notNull(),
  /** JSON of the link's target: a console's address, an SSH host, a WSL distribution. Never a credential. */
  target: text().notNull(),
  /** What the other console reported last time it answered. */
  remoteId: text('remote_id'),
  remoteVersion: text('remote_version'),
  machineKind: text('machine_kind'),
  platform: text(),
  /** JSON array of its capabilities. */
  capabilities: text().notNull().default('[]'),
  /** JSON array of the Scopes the link holds there. */
  scopes: text().notNull().default('[]'),
  /** The Paired device id the other console gave this console's Link; null for SSH and WSL. */
  remoteDeviceId: text('remote_device_id'),
  createdAt: text('created_at').notNull().default(nowIso),
  lastConnectedAt: text('last_connected_at'),
});

/** Delegated tasks: Sessions an agent here started on a Linked environment, followed until they end. */
export const delegatedTasks = sqliteTable(
  'delegated_tasks',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    environmentId: text('environment_id').notNull(),
    remoteSessionId: text('remote_session_id').notNull(),
    repo: text().notNull(),
    task: text().notNull(),
    state: text().$type<DelegatedTaskState>().notNull(),
    lastReply: text('last_reply'),
    question: text(),
    /** The state the parent Session was last told about, so each change reaches it once. */
    toldState: text('told_state'),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (table) => [index('delegated_tasks_session_idx').on(table.sessionId)],
);

/** Sessions here a Link started, so a Link below every Scope changes only those (Linked-environment fencing). */
export const linkDelegations = sqliteTable('link_delegations', {
  sessionId: text('session_id')
    .primaryKey()
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  deviceId: text('device_id').notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
});

/** Link requests: an agent asked the operator to link a machine. */
export const linkRequests = sqliteTable('link_requests', {
  id: text().primaryKey().notNull(),
  sessionId: text('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  reason: text().notNull(),
  kind: text().$type<LinkKind>(),
  host: text(),
  state: text().$type<LinkRequestState>().notNull(),
  environmentId: text('environment_id'),
  createdAt: text('created_at').notNull().default(nowIso),
});

/** Guest links: 24-hour watch links of one Session. The Guest token is signed, never stored. */
export const guestShares = sqliteTable('guest_shares', {
  id: text().primaryKey().notNull(),
  sessionId: text('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull().default(nowIso),
  expiresAt: text('expires_at').notNull(),
  revokedAt: text('revoked_at'),
});

/** Messages a guest proposed, which the operator sends or dismisses. */
export const guestProposals = sqliteTable(
  'guest_proposals',
  {
    id: text().primaryKey().notNull(),
    shareId: text('share_id')
      .notNull()
      .references(() => guestShares.id, { onDelete: 'cascade' }),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    text: text().notNull(),
    /** JSON array of { name, type, size, path }: images saved in the data folder. */
    attachments: text().notNull().default('[]'),
    state: text().$type<GuestProposalState>().notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [index('guest_proposals_session_idx').on(table.sessionId)],
);
