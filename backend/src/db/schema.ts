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
  ApprovalStatus,
  type CheckInterval,
  type ConnectionType,
  type ConnectorId,
  type Effort,
  type EndpointAuth,
  type FailureClass,
  type FeedbackKind,
  type FeedbackSource,
  type FixStage,
  type FixStatus,
  type GitHost,
  type Harness,
  type HealthStatus,
  InteractionMode,
  type LogSource,
  type McpScope,
  type McpTransport,
  type ModelId,
  type PrAction,
  type RepoActionInput,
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
  type ServerAuth,
  type SessionKind,
  SessionState,
  type SettledBy,
  type Severity,
  type SpawnRole,
  type SubagentStatus,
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

/** The usage windows a provider last reported for an account, by name; `five_hour` and `weekly` are the ones the console ranks by. */
export type ReportedUsage = {
  seenAt?: string | null;
  windows?: Partial<Record<'five_hour' | 'weekly', { pct: number; resetsAt: string | null }>>;
};

/** What the operator set on an account. A key is there only when its value is not the default. */
export type AccountSetup = {
  /** The account's own Program: an absolute path; none runs the agent's CLI from the login PATH. */
  program?: string | null;
  /** The account's Check timeout in seconds; none keeps each check's own wait. */
  checkTimeoutS?: number | null;
  /** The name the account shows by; none keeps its label. */
  displayName?: string | null;
  /** `#RRGGBB` for the account's badge; none keeps the colour Usage gives it. */
  accentColor?: string | null;
  /** Arguments added to the agent's CLI at every run, as typed. */
  launchArgs?: string | null;
  /** The API the account's runs go to through the Console relay; none for the agent's own service. */
  endpointBaseUrl?: string | null;
  /** `x-api-key` or `bearer`: how the endpoint takes its key. */
  endpointAuth?: EndpointAuth | null;
  /** Whether `account-endpoint:<id>` holds the endpoint's key; the key itself is never here. */
  endpointHasKey?: boolean;
  /** Off, the console never reads the account's usage from its provider; its runs still report theirs. */
  readUsage?: boolean;
  /** The account's Custom models, in order; `id` is as the picker sends it, `efforts` null for the agent's. */
  models?: { id: string; name: string | null; efforts: Effort[] | null }[];
};

/**
 * An Agent account of any provider. What a query reads by has its own column; what the provider reported and what the
 * operator set are JSON, so an agent with other limits or settings needs no new column. `accounts/account-rows.ts`
 * reads and writes the rows.
 */
export const providerAccounts = sqliteTable(
  'provider_accounts',
  {
    id: text().primaryKey().notNull(),
    /** The agent the account runs: `claude`, `codex`. */
    agent: text().$type<Agent>().notNull().default(Agent.Claude),
    label: text().notNull(),
    position: integer().notNull(),
    /** The agent's own folder for the account, under the data directory. Every row has one. */
    configDir: text('config_dir'),
    signedIn: bool('signed_in').notNull().default(false),
    /** A disabled account stays signed in, but no run starts or moves onto it. */
    enabled: bool('enabled').notNull().default(true),
    email: text(),
    plan: text(),
    lastCheckedAt: text('last_checked_at'),
    createdAt: text('created_at').notNull().default(nowIso),
    usage: text({ mode: 'json' }).$type<ReportedUsage>().notNull().default({}),
    setup: text({ mode: 'json' }).$type<AccountSetup>().notNull().default({}),
  },
  (table) => [
    uniqueIndex('provider_accounts_config_dir_idx').on(sql`ifnull(${table.configDir}, '')`),
    index('provider_accounts_agent_idx').on(table.agent, table.position),
    check('provider_accounts_signed_in_bool', sql`${table.signedIn} IN (0, 1)`),
    check('provider_accounts_usage_json', sql`json_valid(${table.usage})`),
    check('provider_accounts_setup_json', sql`json_valid(${table.setup})`),
    check(
      'provider_accounts_check_timeout',
      sql`coalesce(json_extract(${table.setup}, '$.checkTimeoutS') BETWEEN 5 AND 300, 1)`,
    ),
  ],
);

/** An Agent account's Environment variables. A secret's value is in the Keychain (`account-variable:<id>:<name>`). */
export const providerVariables = sqliteTable(
  'provider_variables',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => providerAccounts.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** Null for a secret. */
    value: text(),
    secret: bool('secret').notNull().default(false),
    position: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.name] }),
    check('provider_variables_secret_bool', sql`${table.secret} IN (0, 1)`),
    check(
      'provider_variables_secret_value',
      sql`(${table.secret} = 1 AND ${table.value} IS NULL) OR (${table.secret} = 0 AND ${table.value} IS NOT NULL)`,
    ),
  ],
);

/**
 * Agent accounts the operator removed, kept so their usage still reads by email. No key: the history rows hold the
 * id. An account added back gets a new id, so the row keeps naming what the old one spent.
 */
export const removedProviderAccounts = sqliteTable('removed_provider_accounts', {
  id: text().primaryKey().notNull(),
  agent: text().$type<Agent>().notNull().default(Agent.Claude),
  email: text(),
  label: text().notNull(),
  removedAt: text('removed_at').notNull(),
});

/** What the `spawn_sessions` call that started a Session gave it, and what came back. */
export type SpawnRecord = {
  /** That call's tool-use id; null when it was not known. */
  callId: string | null;
  /** The kind of work the Session was given; null when the call named none. */
  role: SpawnRole | null;
  /** The Session's reply when its last run ended, cut, and when it ended. */
  result?: string;
  resultAt?: string;
  /** When the starting Session's agent got that result: a wait, a status read or a report message. */
  deliveredAt?: string;
};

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
    accountId: text('account_id').references(() => providerAccounts.id, { onDelete: 'restrict' }),
    /** The agent of the Session's next run: its first run's, then the agent its model names; null before the first. */
    agent: text().$type<Agent>(),
    /** The Claude Code transcript, which Claude Code and the harness agents share. */
    sdkSessionId: text('sdk_session_id'),
    /** The Codex thread; a Session that moves keeps both. */
    codexThreadId: text('codex_thread_id'),
    /** The Cursor session its ACP server resumes (docs/specs/agents-and-accounts.md). */
    cursorSessionId: text('cursor_session_id'),
    /** The agent the Session's last run went on, so the next one on another agent names the move. */
    lastRunAgent: text('last_run_agent').$type<Agent>(),
    /**
     * The agent program the Session's runs go through (Claude Code, Codex or Cursor): kept across moves the Console relay
     * can carry; null before its first run (docs/specs/agents-and-accounts.md).
     */
    harness: text().$type<Harness>(),
    /** The program of the Session's last run, so a run on another program hands over what its store has not seen. */
    lastRunHarness: text('last_run_harness').$type<Harness>(),
    /** JSON: the tokens each program's store last held for this Session, as its last run reported them. */
    contextTokens: text('context_tokens'),
    /** `repo` and `pr_review` Sessions run in a Repo; the service enforces which kind has which column. */
    repoId: text('repo_id').references((): AnySQLiteColumn => repos.id, { onDelete: 'restrict' }),
    branch: text(),
    /** The pull request whose code the Session works on: a `pr_review` or PR Session's, or a Fix session's. */
    prNumber: integer('pr_number'),
    /** JSON array of the other Repos' ids the operator opened to this Session's agent; null for none. */
    extraRepoIds: text('extra_repo_ids'),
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
    /** The Session whose agent started this one through `spawn_sessions`; null for any other Session. */
    spawnedBySessionId: text('spawned_by_session_id').references((): AnySQLiteColumn => sessions.id, {
      onDelete: 'set null',
    }),
    /** What that call gave it and what came back; null for any other Session. */
    spawn: text({ mode: 'json' }).$type<SpawnRecord>(),
    createdAt: text('created_at').notNull().default(nowIso),
    lastActiveAt: text('last_active_at').notNull().default(nowIso),
    /** Lifecycle (docs/specs/sessions.md). Pinned order, lowest first. */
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
    /**
     * The Session a side chat asks beside (docs/specs/composer-and-conversation.md): it works in that Session's folder and is deleted
     * or archived with it; null for any other Session.
     */
    sideChatOf: text('side_chat_of').references((): AnySQLiteColumn => sessions.id, { onDelete: 'cascade' }),
    /** JSON `SessionGoal`: the goal the agent works toward across turns; null with none (docs/specs/composer-and-conversation.md). */
    goal: text(),
    /** Where a Session in a Repo works: its Session worktree or the Repo folder (docs/specs/git-and-diffs.md). */
    workspaceMode: text('workspace_mode').$type<WorkspaceMode>().notNull().default(WorkspaceMode.Worktree),
    /** JSON `ModelOptions`: fast mode, thinking, the 1M window and ultracode; null for the defaults. */
    modelOptions: text('model_options'),
  },
  (table) => [
    index('sessions_archived_idx').on(table.archivedAt),
    index('sessions_side_chat_idx').on(table.sideChatOf),
    check('sessions_settled_by', sql`${table.settledBy} IN ('operator', 'inactive', 'pull_request')`),
    index('sessions_spawned_by_idx').on(table.spawnedBySessionId),
    index('sessions_alert_idx').on(table.alertId),
    index('sessions_state_idx').on(table.state),
    index('sessions_run_outcome_idx').on(table.runOutcome),
    index('sessions_active_idx').on(sql`${table.lastActiveAt} DESC`),
    index('sessions_repo_idx').on(table.repoId, sql`${table.lastActiveAt} DESC`),
    uniqueIndex('sessions_one_pr_review_idx').on(table.repoId, table.prNumber).where(sql`${table.kind} = 'pr_review'`),
  ],
);

/** The current Round of a PR Session, which the next press replaces; a Session with no row never ran one. */
export const sessionRounds = sqliteTable(
  'session_rounds',
  {
    sessionId: text('session_id')
      .primaryKey()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The button it was started from. */
    action: text().$type<PrAction>().notNull(),
    /** The commit it works at: the pull request's head when it began. */
    headSha: text('head_sha').notNull(),
    /** JSON of each thread's outcome and what is posted for it, for Address comments and Check replies; for a review, the note and the baseline it compared with. */
    threads: text(),
    /** The commit the push made; null before, and when nothing was committed. */
    commitSha: text('commit_sha'),
    /** Set once the tool call has posted everything. */
    submittedAt: text('submitted_at'),
  },
  (table) => [
    check('session_rounds_action', sql`${table.action} IN ('address_comments', 'check_replies', 'review')`),
    check('session_rounds_threads_json', sql`${table.threads} IS NULL OR json_valid(${table.threads})`),
  ],
);

/** One check of a Connection, Connector, MCP server or Server, kept for the history stripe and to tell a break from a recovery. */
export const healthChecks = sqliteTable(
  'health_checks',
  {
    id: integer().primaryKey(),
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
    // Holds the status too, so the history stripe and the last-seen reads never open the rows.
    index('health_checks_target_idx').on(table.target, table.targetId, table.checkedAt, table.status),
    // Retention deletes the oldest rows first.
    index('health_checks_checked_idx').on(table.checkedAt),
  ],
);

/** Why a run failed, beside its class. */
export type FailureDetail = {
  /** The exact error: the SDK's words, what was thrown, or the failed step's error. Cut to 500 characters. */
  message: string | null;
  /** The SDK's error code or subtype, or the console's own `ErrorCode`. */
  code: string | null;
  /** Whether a Retry may work with nothing changed; null when the console cannot tell. */
  retryable: boolean | null;
  /** When the account's usage window resets, for a usage limit. */
  resetsAt: string | null;
  /** The tool of the run's last failed step. */
  failedTool: string | null;
  /** The subagent that made that step; null for the main agent. */
  failedAgentId: string | null;
};

/**
 * One run of a Session: what it used and how it ended. Its steps and subagents hang off it. The row is made by the first
 * thing the run saves, so a run still going has one: `finished_at` is null until usage is saved, `ended_at` until the
 * run ends. Kept 90 days, past its Session: the title and kind are copied when the run ends.
 */
export const runs = sqliteTable(
  'runs',
  {
    id: text().primaryKey().notNull(),
    /** No key: a run's history outlives its Session. */
    sessionId: text('session_id').notNull(),
    /** The run's start (`sessions.run_started_at`). */
    startedAt: text('started_at').notNull(),
    /** The account the run ended on, `cliproxy` through CLIProxy; null when no account can be named. No key: a removed account's runs stay. */
    accountId: text('account_id'),
    /** What the run was for (`RunPurpose`); null for a run kept before purposes were recorded. */
    purpose: text(),
    /** When its usage was last saved; null while none was. */
    finishedAt: text('finished_at'),
    /** What the SDK reported; the page prices the raw tokens in `breakdown` itself. */
    costUsd: real('cost_usd').notNull().default(0),
    /** Every token of the run: input, output, cache read and cache write. */
    tokens: integer().notNull().default(0),
    /** Null while the run goes, and for a run kept without its Run outcome. */
    endedAt: text('ended_at'),
    outcome: text().$type<RunOutcome>(),
    sessionTitle: text('session_title'),
    sessionKind: text('session_kind'),
    /** `FailureClass`; null for a run that did not fail. */
    failureClass: text('failure_class').$type<FailureClass>(),
    /** The rest of why it failed; null for a run that did not. */
    failure: text({ mode: 'json' }).$type<FailureDetail>(),
    /**
     * JSON array of `ToolTally`: the run's steps added up per agent and tool as it ended, so Insights reads a run and not
     * its steps. Null while the run goes, and for a run kept without its Run outcome.
     */
    toolCalls: text('tool_calls'),
    /**
     * JSON array of `UsageLine`: raw token counts per agent and model. Null for a run kept before they were. Last, as the
     * one large value: SQLite walks past it to reach any column after it.
     */
    breakdown: text(),
  },
  (table) => [
    uniqueIndex('runs_session_started').on(table.sessionId, table.startedAt),
    index('runs_finished_idx').on(table.finishedAt),
    // The failures list reads newest first.
    index('runs_ended_idx').on(table.endedAt),
    // Retention deletes the oldest runs first, by the last thing each one saved.
    index('runs_age_idx').on(sql`coalesce(${table.endedAt}, ${table.finishedAt}, ${table.startedAt})`),
    check('runs_ended', sql`(${table.endedAt} IS NULL) = (${table.outcome} IS NULL)`),
  ],
);

/** One tool call of a run, kept so the Agent runs page can say where the time went and what was slow. */
export const runSteps = sqliteTable(
  'run_steps',
  {
    /** The SDK's tool call id. */
    id: text().primaryKey().notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    /** The subagent that made the call; null for the main agent. */
    agentId: text('agent_id'),
    tool: text().notNull(),
    summary: text().notNull(),
    phase: text().$type<RunPhase>().notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    /** Time the call spent waiting for an Approval or an answer. */
    waitedMs: integer('waited_ms').notNull().default(0),
    ok: bool('ok'),
    error: text(),
  },
  (table) => [
    index('run_steps_run_idx').on(table.runId, table.startedAt),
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
    runId: text('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    /** The SDK's task id; the `agent_id` of this subagent's steps and usage lines. */
    taskId: text('task_id').notNull(),
    /** The subagent that started this one; null when the main agent did. */
    parentId: text('parent_id'),
    type: text(),
    /** Cut to 200 characters. */
    description: text().notNull(),
    status: text().$type<SubagentStatus>().notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    /** Why a failed subagent failed, when the SDK said: cut to 500 characters. */
    error: text(),
    /**
     * The tool call that started the subagent in this run: its Agent call, or the SendMessage that resumed it. Its model
     * messages name the Agent call in every later run, so usage finds the subagent by it.
     */
    toolUseId: text('tool_use_id'),
  },
  (table) => [
    uniqueIndex('run_agents_task').on(table.runId, table.taskId),
    index('run_agents_started_idx').on(table.startedAt),
    index('run_agents_call_idx').on(table.toolUseId),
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
    command: text().notNull(),
    outcome: text().$type<ActionOutcome>().notNull().default(ActionOutcome.Pending),
    errorMessage: text('error_message'),
    finishedAt: text('finished_at'),
    /** The Connection a database query was for. */
    connectionId: text('connection_id').references((): AnySQLiteColumn => connections.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('action_log_at_idx').on(sql`${table.at} DESC`),
    index('action_log_session_idx').on(table.sessionId, table.at),
    index('action_log_connection_idx').on(table.connectionId),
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
    status: text().$type<ApprovalStatus>().notNull().default(ApprovalStatus.Pending),
    requestedAt: text('requested_at').notNull().default(nowIso),
    decidedAt: text('decided_at'),
  },
  (table) => [
    index('approvals_pending_idx').on(table.requestedAt).where(sql`${table.status} = 'pending'`),
    index('approvals_session_idx').on(table.sessionId),
  ],
);

/** A removed server as it was registered. `target` is its command or URL; env vars and headers are not kept. */
export type RemovedMcpServer = { scope: McpScope; transport: McpTransport; target: string };

/** What the console keeps of an MCP server beside its registration, by name. No row: registered or unknown, and on. */
export const mcpServerStates = sqliteTable(
  'mcp_server_states',
  {
    name: text().primaryKey().notNull(),
    /** Left out of every session the console starts. */
    disabled: bool('disabled').notNull().default(false),
    /** Set once the operator removed it: its config is gone from every account, and this keeps it listed to sign in again. */
    removed: text({ mode: 'json' }).$type<RemovedMcpServer>(),
  },
  (table) => [
    check('mcp_server_states_disabled_bool', sql`${table.disabled} IN (0, 1)`),
    check('mcp_server_states_removed_json', sql`${table.removed} IS NULL OR json_valid(${table.removed})`),
  ],
);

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

/** A machine the console reaches over SSH. Its password, pasted key and passphrase are in the Keychain. */
export const servers = sqliteTable(
  'servers',
  {
    id: text().primaryKey().notNull(),
    name: text().notNull().unique(),
    /** A host, an IP or a `Host` of `~/.ssh/config`. */
    address: text().notNull(),
    /** Null leaves it to `ssh`, as `user` does. */
    port: integer(),
    user: text(),
    auth: text().$type<ServerAuth>().notNull(),
    keyPath: text('key_path'),
    access: text().$type<AccessLevel>().notNull(),
    /** The trusted host key, `type base64`; null until the operator trusts one. */
    hostKey: text('host_key'),
    /** What the machine last showed, while it is not `host_key`. */
    seenHostKey: text('seen_host_key'),
    status: text()
      .$type<HealthStatus>()
      .notNull()
      .default('off' as HealthStatus),
    statusDetail: text('status_detail'),
    latencyMs: integer('latency_ms'),
    lastCheckedAt: text('last_checked_at'),
    /** `ServerOverview` as the last check read it. */
    overview: text(),
    overviewAt: text('overview_at'),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [check('servers_overview_json', sql`${table.overview} is null or json_valid(${table.overview})`)],
);

/** What one check of a Server measured, kept 30 days for its trends. */
export const serverSamples = sqliteTable(
  'server_samples',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    at: text().notNull(),
    cpuPercent: real('cpu_percent'),
    memoryPercent: real('memory_percent'),
    /** Of the fullest disk. */
    diskPercent: real('disk_percent'),
    /** Over the last minute. */
    load: real(),
    /** Bytes a second. */
    received: real(),
    sent: real(),
  },
  (table) => [primaryKey({ columns: [table.serverId, table.at] })],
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
    /** The Server it goes through, and the database's container there. */
    serverId: text('server_id').references(() => servers.id),
    container: text(),
    createdAt: text('created_at').notNull().default(nowIso),
  },
  (table) => [check('connections_config_json', sql`json_valid(${table.config})`)],
);

/** How the operator set a Repo up. A key is there only once set. */
export type RepoPreferences = {
  /** The operator's Issue tracker address for the Repo; none works it out from the folder's `origin` remote. */
  issueTrackerUrl?: string | null;
  /** The Repo's own Actions, in order. */
  actions?: RepoActionInput[] | null;
  /** A theme accent name for its badge; none for the default (docs/specs/git-and-diffs.md). */
  color?: string | null;
  /** An emoji for its badge; none for the monogram, or the Project file's icon. */
  icon?: string | null;
  /** Pinned Repos sort first; hidden ones stay out of New Session and the Repo filter. */
  pinnedAt?: string | null;
  hiddenAt?: string | null;
  /** The Repo group it lists under. */
  groupName?: string | null;
  /** Moves the clean folder forward to origin's default branch after each background fetch. */
  autoPull?: boolean;
  /** New Session's Access mode for this Repo; none takes the console's. */
  defaultAccessMode?: AccessMode | null;
};

/** A local git repository, identified by its top folder. Branch and dirty state are read from git, never stored. */
export const repos = sqliteTable(
  'repos',
  {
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
    preferences: text({ mode: 'json' }).$type<RepoPreferences>().notNull().default({}),
  },
  (table) => [check('repos_preferences_json', sql`json_valid(${table.preferences})`)],
);

/** Files of a pull request the operator ticked Viewed, on a host that keeps no ticks of its own. */
export const prViewedFiles = sqliteTable(
  'pr_viewed_files',
  {
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    prNumber: integer('pr_number').notNull(),
    path: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.prNumber, table.path] })],
);

/**
 * The `pre-push` hook of a Repo the operator approved, by the SHA-256 over its files' names and text: one changed byte
 * asks again (docs/specs/git-and-diffs.md).
 */
export const pushHookApprovals = sqliteTable('push_hook_approvals', {
  repoId: text('repo_id')
    .primaryKey()
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' }),
  digest: text().notNull(),
});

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

/**
 * What one Scan found on one Route. The table is its own index (`WITHOUT ROWID`, which only the migration can say): a
 * Route's results lie together, newest first, so its newest few are one short read.
 */
export const scanRouteResults = sqliteTable(
  'scan_route_results',
  {
    routeId: text('route_id')
      .notNull()
      .references(() => routes.id, { onDelete: 'cascade' }),
    scannedAt: text('scanned_at').notNull(),
    scanId: text('scan_id')
      .notNull()
      .references(() => scans.id, { onDelete: 'cascade' }),
    errorCount: integer('error_count').notNull(),
    state: text().$type<RouteState>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.routeId, table.scannedAt, table.scanId] }),
    uniqueIndex('scan_route_results_scan_route').on(table.scanId, table.routeId),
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
    eventCount: integer('event_count').notNull(),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    resolvedAt: text('resolved_at'),
    /** The latest Scan that covered the Alert's Service and did not see it: a healthy sighting. */
    clearedAt: text('cleared_at'),
    regressionCount: integer('regression_count').notNull().default(0),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
    title: text().notNull(),
    /** Message of the newest Sample. */
    logLine: text('log_line').notNull(),
  },
  (table) => [
    index('alerts_status_idx').on(table.status, sql`${table.lastSeenAt} DESC`),
    index('alerts_route_idx').on(table.routeId, table.status),
    // The sidebar badge counts open Alerts from this index alone.
    index('alerts_summary_idx').on(table.status, table.httpStatus),
  ],
);

/** An Alert's Samples and where they came from, one row per Alert: most of the database's bytes, read only by one Alert's page. */
export const alertSamples = sqliteTable(
  'alert_samples',
  {
    alertId: text('alert_id')
      .primaryKey()
      .notNull()
      .references(() => alerts.id, { onDelete: 'cascade' }),
    /** Datadog: the query string. OpenTelemetry logs: a JSON filter `{service, env, status, method, path}`. CloudWatch logs: `{log_group, status, method, path}`. */
    sourceQuery: text('source_query').notNull(),
    samples: text().notNull().default('[]'),
  },
  (table) => [
    check(
      'alert_samples_json',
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
 * agent's own stores it used, so they go with the Session (docs/specs/composer-and-conversation.md).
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
 * in the folder's repository. Ordinal 0 is the folder before the first turn. A row with a `repo_id` is an Opened Repo's
 * folder after the same turn, a commit in that Repo under `refs/ops-console/checkpoints/<session>/repos/<repo>/<n>`.
 */
export const sessionCheckpoints = sqliteTable(
  'session_checkpoints',
  {
    id: text().primaryKey().notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The Opened Repo the checkpoint is of; null for the Session's own folder. */
    repoId: text('repo_id').references(() => repos.id, { onDelete: 'cascade' }),
    ordinal: integer().notNull(),
    /** The prompt turn `ordinal` began with, as the agent's store names it; null for 0 and for an Opened Repo's. */
    messageId: text('message_id'),
    status: text().$type<'ready' | 'missing'>().notNull(),
    /** Null when `missing`. */
    commitSha: text('commit_sha'),
    /** JSON `[{ path, additions, deletions }]` against checkpoint `ordinal - 1`. */
    files: text().notNull().default('[]'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('session_checkpoints_ordinal').on(table.sessionId, table.ordinal).where(sql`${table.repoId} IS NULL`),
    uniqueIndex('session_checkpoints_repo_ordinal')
      .on(table.sessionId, table.repoId, table.ordinal)
      .where(sql`${table.repoId} IS NOT NULL`),
    // A Session's delete and a rewind take both kinds, which neither unique index can find alone.
    index('session_checkpoints_session_idx').on(table.sessionId, table.ordinal),
    check('session_checkpoints_status', sql`${table.status} IN ('ready', 'missing')`),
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

/**
 * A Repo's override of one daemon setting, or of one field of it (docs/specs/settings-and-appearance.md). No row: the Repo
 * inherits the daemon's value.
 */
export const repoSettingOverrides = sqliteTable(
  'repo_setting_overrides',
  {
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    /** A `RepoSettingId`, such as `session_defaults.model`. */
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

/**
 * A Feedback report, kept on this machine only: nothing sends it. `trace` is JSON, the tool names of the Session's last
 * turns and how each ended, never what went in or came out.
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

/** What the operator typed and has not sent, under the key the page stores it by (docs/specs/composer-and-conversation.md). */
export const drafts = sqliteTable('drafts', {
  key: text().primaryKey().notNull(),
  /** Null for a comment on a pull request. */
  sessionId: text('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
  /** JSON; null once sent or cleared, kept so a window that was away learns of it. */
  value: text(),
  changedAt: text('changed_at').notNull(),
});
