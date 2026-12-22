import { createHash } from 'node:crypto';
import path from 'node:path';
import type {
  CanUseTool,
  EffortLevel,
  HookCallback,
  HookJSONOutput,
  Options,
  PermissionMode,
  SDKAPIRetryMessage,
  SDKAssistantMessage,
  SDKMessage,
  SDKTaskNotificationMessage,
  SDKTaskStartedMessage,
  WarmQuery,
} from '@anthropic-ai/claude-agent-sdk';
import { Inject, Injectable, Logger, type OnModuleDestroy, Optional } from '@nestjs/common';
import {
  AccessMode,
  ActionKind,
  ActionOutcome,
  AGENT_NAME,
  Agent,
  type AgentModel,
  ApprovalKind,
  ApprovalStatus,
  CONNECTOR_SERVERS,
  ConnectorId,
  DEFAULT_MODEL_OPTIONS,
  Effort,
  effectiveOptions,
  HealthStatus,
  InteractionMode,
  type LogSource,
  mcpAppToolResourceUri,
  type Part,
  parseCliArgs,
  RunPurpose,
  type SkillCopy,
  type Subagent,
  SubagentStatus,
  ultrathinkInPrompt,
  withUltrathink,
} from '@ops-console/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { type AccountRow, AccountsService, rateLimitInfoSchema } from '../../accounts/accounts.service';
import { CliProxyService, viaCliProxy } from '../../accounts/cliproxy.service';
import { ConsoleRelay } from '../../accounts/console-relay';
import { ActionLogService } from '../../action-log/action-log.service';
import { classifyCall, mcpTool } from '../../action-log/classify';
import { redact } from '../../action-log/redact';
import { claudeEnv } from '../../claude-cli/claude-cli';
import { alerts, connectors, disabledMcpServers, repos as repoRows } from '../../db/schema';
import { STORE, type Store } from '../../db/store';
import { KEYCHAIN, type Keychain } from '../../keychain/keychain';
import { storedEnvVar } from '../../mcp/launcher';
import { SIGN_IN_CHECKS, type SignInChecks } from '../../mcp/sign-in-checks';
import { lokiLogsConfig } from '../../monitor/log-source-config';
import { TriggersService } from '../../triggers/triggers.service';
import { RUN_HOST_ENV, type RunHostEnv } from '../../workspace/host-access';
import { AGENT_CONFIG, type AgentConfig } from '../agent-config';
import { AgentRuntimeSettings } from '../agent-runtime-settings';
import { Attachments } from '../attachments';
import { ClaudeTasks } from '../claude-tasks';
import { CompactedCopies } from '../compacted-copies';
import { ConnectionLookup } from '../connection-lookup';
import { goalOf, goalRow, isGoalAcknowledgement, nextClaudeGoal } from '../goals';
import { HandoffSettings } from '../handoff-settings';
import { LocalToolsNote } from '../local-tools-note';
import { McpApps } from '../mcp-apps';
import { mcpScope } from '../mcp-scope';
import { OutputFiles } from '../output-files';
import { partialObject } from '../partial-json';
import {
  abandonedStep,
  attachResult,
  blockParts,
  contentSchema,
  EDIT_TOOLS,
  questionInputSchema,
  resultText,
  stepText,
  streamingStep,
  toolResults,
} from '../parts';
import { mergeLines, type UsageLine } from '../pricing';
import { systemAppend } from '../prompts';
import { CONSOLE_TOOLS_SERVER } from '../pull-request-tool';
import { claudeQuestion, QUESTION_DISMISSED } from '../questions';
import { ReachableConnections } from '../reachable-connections';
import { saidIn } from '../run-failure';
import { RunStepsLog } from '../run-steps';
import { isOperatorChat, isTriggerRun, type Run, RunRegistry } from '../runs';
import { SessionKinds } from '../session-kinds';
import { extraRepoIds, modelOptionsOf, type SessionRow, SessionsService } from '../sessions.service';
import { SETUP_INSTRUCTIONS } from '../setup-tools';
import {
  bundledSkillDenials,
  defaultSkillNames,
  defaultSkillsFolder,
  removeSkillPlugin,
  skillNames,
  skillRunsDir,
  writeDefaultSkills,
  writeSkillPlugin,
} from '../skill-plugin';
import { CONSOLE_SUBAGENTS } from '../subagents';
import { CLASSED_SERVERS, callSummary, isClassedTool, toolNote } from '../tool-classes';
import { ToolImages } from '../tool-images';
import { Transcripts } from '../transcripts';
import { type AgentDriver, type AttemptResult, modelsOf, SUPPORTS } from './agent-driver';
import {
  appQueryOf,
  type ClaudeAppQuery,
  callToolResult,
  claudeAppCall,
  claudeAppHost,
  claudeSupportsMcpApps,
} from './claude-mcp-apps';
import { ClaudeModels } from './claude-models';
import { ConsoleTools } from './console-tools';
import { OperatorWaits } from './operator-waits';
import { RunHost } from './run-host';
import { SteerInput } from './steer-input';

/**
 * Claude Code starts a run's MCP servers in the background and lets the model in before they connect; a server
 * that takes seconds to start (Firebase through npx) then reads as "still connecting" for the whole turn. Runs
 * wait for the servers they start, up to this long; a run that starts none waits for nothing.
 */
const MCP_STARTUP_WAIT_MS = '10000';

/** Past this many characters a streaming call's input is read again only until its step can name what it works on. */
const STREAMED_INPUT_REREAD = 16_000;

/** A spare process nobody used is closed after this long. */
const WARM_TTL_MS = 60_000;
const MAX_WARM = 2;

type Warmed = { run: Run; query: WarmQuery; key: string; timer: NodeJS.Timeout | null };

const PERMISSION_MODES: Record<AccessMode, PermissionMode> = {
  [AccessMode.Supervised]: 'default',
  [AccessMode.AcceptEdits]: 'acceptEdits',
  [AccessMode.Auto]: 'auto',
  [AccessMode.Full]: 'bypassPermissions',
};

/** What the agent is told when it calls `ExitPlanMode`: the plan is on the operator's screen (t3code's words). */
export const PLAN_CAPTURED =
  "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.";

const SDK_EFFORT: Record<Effort, EffortLevel> = {
  [Effort.Low]: 'low',
  [Effort.Medium]: 'medium',
  [Effort.High]: 'high',
  [Effort.XHigh]: 'xhigh',
  [Effort.Max]: 'max',
  [Effort.Ultrathink]: 'max',
};

const HIDDEN_TEXT_WARNING =
  'Part of this command is hidden as a secret, and it runs as written. Deny it unless you know what the hidden part does.';

/** What an Approval shows for a command. Redaction can hide a script inside a secret-looking assignment: say so. */
function commandSummary(toolName: string, input: Record<string, unknown>): string {
  const shown = stepText(toolName, input);
  return toolName === 'Bash' && shown !== `$ ${String(input.command ?? '')}`
    ? `${shown}\n${HIDDEN_TEXT_WARNING}`
    : shown;
}

/** The servers needing a sign-in, as far as a check says within 3 seconds; one that fails or hangs holds up no run. */
function signInsWithin(checks: SignInChecks, accountId: string, except: string[]): Promise<{ label: string }[]> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<{ label: string }[]>((resolve) => {
    timer = setTimeout(() => resolve([]), 3_000);
  });
  return Promise.race([checks.needsSignIn(accountId, except).catch(() => []), late]).finally(() => clearTimeout(timer));
}

/**
 * A name for the process `options` start: equal keys mean a process started for one serves the other. Hooks, the
 * permission callback, the abort signal and the in-process tool servers belong to a run and are left out; the tools
 * they offer come in as `tools`.
 */
function optionsKey(options: Options, tools: string[]): string {
  const { hooks, canUseTool, abortController, mcpServers, ...rest } = options;
  const text = JSON.stringify([rest, tools], (_key, value: unknown) => (typeof value === 'function' ? null : value));
  return createHash('sha256').update(text).digest('hex');
}

/**
 * A run of a harness agent on Claude Code (ADR 0012): its relay key is bound to the agent and the run's account, and
 * Claude Code's model aliases name the agent's models, so no request goes to Anthropic.
 */
export type HarnessRun = { agent: Agent; smallModel: string };

/** Claude Code's model aliases for a harness run on `model`: the small, fast requests go to the route's small model. */
const harnessModels = (model: string, smallModel: string): Record<string, string> => ({
  ANTHROPIC_DEFAULT_OPUS_MODEL: model,
  ANTHROPIC_DEFAULT_SONNET_MODEL: model,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: smallModel,
  ANTHROPIC_SMALL_FAST_MODEL: smallModel,
});

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The Claude driver: runs each attempt on the Claude Agent SDK, which starts Claude Code with the run's options, and
 * turns its messages into the run's parts, steps, Approvals, subagents and usage.
 */
/** A message that may say what became of the Session's goal: a synthetic reply, a Stop hook's feedback, a notice. */
function mayTouchGoal(message: SDKMessage): boolean {
  const record = message as { type: string; subtype?: string; isSynthetic?: boolean; message?: { model?: string } };
  return (
    (record.type === 'assistant' && record.message?.model === '<synthetic>') ||
    (record.type === 'user' && record.isSynthetic === true) ||
    (record.type === 'system' && record.subtype === 'informational')
  );
}

/** How long a run waits for an MCP App's page before it shows the call as a plain step. */
const APP_CAPTURE_TIMEOUT_MS = 20_000;

@Injectable()
export class ClaudeDriver implements AgentDriver, OnModuleDestroy {
  readonly agent = Agent.Claude;
  readonly supports = SUPPORTS[Agent.Claude];
  private readonly logger = new Logger('agent');
  /** What each Session's transcript held at its run's last main-agent request, kept to the run's end. */
  private readonly context = new Map<string, number>();
  /** Each run's query, once its Claude Code process said it serves MCP Apps. */
  private readonly appQueries = new WeakMap<Run, ClaudeAppQuery>();
  private closing = false;
  /** Background shells and workflows of the runs under way. */
  private readonly tasks = new ClaudeTasks<Run>((run, index) => this.host.output(run, index));

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(ToolImages) private readonly images: ToolImages,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(ConnectionLookup) private readonly connections: ConnectionLookup,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
    @Inject(LocalToolsNote) private readonly localTools: LocalToolsNote,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(TriggersService) private readonly triggers: TriggersService,
    @Inject(ConsoleTools) private readonly tools: ConsoleTools,
    @Inject(RunHost) private readonly host: RunHost,
    @Inject(OperatorWaits) private readonly waits: OperatorWaits,
    @Inject(HandoffSettings) private readonly handoff: HandoffSettings,
    @Inject(McpApps) private readonly mcpApps: McpApps,
    @Inject(ClaudeModels) private readonly claudeModels: ClaudeModels,
    @Inject(CompactedCopies) private readonly copies: CompactedCopies,
    @Inject(AgentRuntimeSettings) private readonly runtimeSettings: AgentRuntimeSettings,
    @Optional() @Inject(SIGN_IN_CHECKS) private readonly signInChecks?: SignInChecks,
    @Optional() @Inject(RUN_HOST_ENV) private readonly hostEnv?: RunHostEnv,
  ) {}

  models(): AgentModel[] {
    return modelsOf(Agent.Claude);
  }

  /** The daemon is stopping: every spare process closes, and none starts. */
  onModuleDestroy(): void {
    this.closing = true;
    for (const id of [...this.warmed.keys()]) this.dropWarm(id);
  }

  /** Spare Claude Code processes by Session, started by `warm` for the next message. */
  private readonly warmed = new Map<string, Warmed>();
  /** Sessions whose spare process is still starting. */
  private readonly warming = new Set<string>();

  /**
   * Starts a Claude Code process for the Session's next chat message, so the message does not wait for the process to
   * start. The process is made for the options the message would get now; a message that would start it differently
   * (another account, model or skill, an edit) closes it and starts its own. An unused one is closed after
   * `WARM_TTL_MS`. Needs no run going; a job's run never has one. Best effort: a failure is only logged.
   */
  warm(session: SessionRow, draft: (options: { lines: string | null; skills: SkillCopy[] }) => Run): void {
    const sessionId = session.id;
    const had = this.warmed.get(sessionId);
    if (had) {
      this.expireWarm(sessionId, had);
      return;
    }
    if (this.warming.has(sessionId) || this.closing) return;
    this.warming.add(sessionId);
    void this.startWarm(session, draft)
      .catch((error: unknown) => {
        this.logger.debug(
          `no spare process for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => this.warming.delete(sessionId));
  }

  private async startWarm(
    session: SessionRow,
    makeDraft: (options: { lines: string | null; skills: SkillCopy[] }) => Run,
  ): Promise<void> {
    const { lines, skills } = this.triggers.forSession(session);
    // The skills' plugin folder is written when the run starts.
    if (skills.length > 0) return;
    const draft = makeDraft({ lines, skills });
    const account = this.accounts.get(draft.accountId);
    const { options, defaultsFolder, key } = await this.buildOptions(draft, session, account);
    if (defaultsFolder !== null) await writeDefaultSkills(defaultsFolder);
    const query = await this.config.sdk.startup(options);
    // A message sent while the process started took its own; the process is no use.
    if (this.runs.get(session.id) || this.closing) {
      query.close();
      return;
    }
    // At most this many Sessions hold a spare process: each one is a whole Claude Code process.
    while (this.warmed.size >= MAX_WARM) {
      const oldest = this.warmed.keys().next().value;
      if (oldest === undefined) break;
      this.dropWarm(oldest);
    }
    const warmed: Warmed = { run: draft, query, key, timer: null };
    this.warmed.set(session.id, warmed);
    this.expireWarm(session.id, warmed);
  }

  private expireWarm(sessionId: string, warmed: Warmed): void {
    if (warmed.timer) clearTimeout(warmed.timer);
    warmed.timer = setTimeout(() => this.dropWarm(sessionId), this.config.warmTtlMs ?? WARM_TTL_MS);
    warmed.timer.unref();
  }

  /** Closes the Session's spare process, if it has one. */
  dropWarm(sessionId: string): void {
    const warmed = this.warmed.get(sessionId);
    if (!warmed) return;
    this.warmed.delete(sessionId);
    if (warmed.timer) clearTimeout(warmed.timer);
    warmed.query.close();
    // The spare's relay key goes with it, unless a run of the Session holds the same key.
    if (!this.runs.get(sessionId)) this.relay.end(sessionId);
  }

  /** The Session's spare process on the draft run it was started for, now the caller's to use or close. */
  takeWarm(sessionId: string): Run | null {
    const warmed = this.warmed.get(sessionId);
    if (!warmed) return null;
    this.warmed.delete(sessionId);
    if (warmed.timer) clearTimeout(warmed.timer);
    warmed.run.warm = { query: warmed.query, key: warmed.key };
    return warmed.run;
  }

  /**
   * Rewinds the Session's transcript to just before the prompt `messageId`: the Session goes on from a copy cut there,
   * or anew when nothing comes before it. The auto-memory writes of the rewound turns are undone.
   */
  async rewind(session: SessionRow, messageId: string): Promise<void> {
    const kind = this.kinds.get(session.kind);
    if (session.sdkSessionId === null || session.accountId === null || !kind) {
      throw new Error('the Session has no Claude Code conversation to rewind');
    }
    const workingDir = kind.workingDir(session);
    const configDir = this.relay.runDir(session.accountId);
    // Notes the rewound turns wrote to Claude's auto-memory go too, as t3code's rollback does.
    await this.transcripts.undoAutoMemory(session.sdkSessionId, workingDir, configDir, messageId);
    const cut = await this.transcripts.cutBefore(session.sdkSessionId, workingDir, configDir, messageId);
    this.sessions.write(session.id, { sdkSessionId: cut });
  }

  /**
   * A run signs `gh` in through `GH_TOKEN` with the copy the GitHub Connector holds, so `gh` works in a run even where
   * the operator never signed `gh` in. With no Connector there is none to give.
   */
  private async githubEnv(): Promise<Record<string, string>> {
    const server = CONNECTOR_SERVERS[ConnectorId.Github];
    const token = server ? await storedEnvVar(this.keychain, server.name, 'GITHUB_PERSONAL_ACCESS_TOKEN') : null;
    return token ? { GH_TOKEN: token } : {};
  }

  /** The log source of the Alert the Session works on; null for a Session with none. */
  private logSourceOf(alertId: string | null): LogSource | null {
    if (alertId === null) return null;
    return (
      this.store.db.select({ connector: alerts.connector }).from(alerts).where(eq(alerts.id, alertId)).get()
        ?.connector ?? null
    );
  }

  /** The checkouts of the Repos the operator opened to the Session, apart from the folder the run works in. */
  private openedRepoFolders(session: SessionRow, workingDir: string): string[] {
    const ids = extraRepoIds(session);
    if (ids.length === 0) return [];
    const folders = new Map(
      this.store.db
        .select({ id: repoRows.id, path: repoRows.path })
        .from(repoRows)
        .where(and(inArray(repoRows.id, ids), isNull(repoRows.removedAt)))
        .all()
        .map((repo) => [repo.id, repo.path]),
    );
    return ids
      .flatMap((id) => {
        const folder = folders.get(id);
        return folder === undefined ? [] : [this.kinds.openedRepoFolder(session, id, folder)];
      })
      .filter((folder) => folder !== workingDir);
  }

  /** The MCP servers of the Connectors that are connected. */
  private connectedServers(): string[] {
    return this.store.db
      .select({ id: connectors.id })
      .from(connectors)
      .where(eq(connectors.status, HealthStatus.Ok))
      .all()
      .flatMap(({ id }) => CONNECTOR_SERVERS[id]?.name ?? []);
  }

  attempt(run: Run, text: string, account: AccountRow): Promise<AttemptResult> {
    const session = this.sessions.get(run.sessionId);
    return this.attemptAs(run, withUltrathink(text, session.model, session.effort), account, null);
  }

  /**
   * One attempt of `run` as Claude Code runs it: a Claude run, or with `harness` a harness agent's run. Its prompt goes
   * as streaming input, so a Steer can follow it into the turn while the attempt goes.
   */
  async attemptAs(run: Run, text: string, account: AccountRow, harness: HarnessRun | null): Promise<AttemptResult> {
    const input = new SteerInput(text);
    run.steerInto = async (steer) => {
      const uuid = input.steer(steer);
      // The run shows the steer as a part; the transcript's copy is left out while it goes.
      if (uuid !== null) run.sdkUuids.add(uuid);
      return uuid !== null;
    };
    // Steers sent while the run started go in after its prompt.
    for (const steer of run.startSteers ?? []) void run.steerInto(steer);
    run.startSteers = null;
    try {
      return await this.attemptWith(run, input, account, harness);
    } finally {
      run.steerInto = null;
      run.unreadSteers.push(...input.close());
    }
  }

  private async attemptWith(
    run: Run,
    input: SteerInput,
    account: AccountRow,
    harness: HarnessRun | null,
  ): Promise<AttemptResult> {
    const began = performance.now();
    // A harness agent has no plan mode through the relay: its run works as usual (`PLAN_MODE_UNAVAILABLE`).
    if (harness !== null) run.interactionMode = InteractionMode.Default;
    const session = this.sessions.get(run.sessionId);
    const kind = this.kinds.get(session.kind);
    // The Session's own folder first: for a Repo Session, its worktree at the newest code. Other folders are ready.
    if (kind?.prepare && run.workingDir === kind.workingDir(session)) {
      await kind.prepare(session).catch((error: unknown) => {
        run.failure = error instanceof Error && error.message ? error.message : 'the Session folder is not ready';
        throw error;
      });
    }
    // The code update runs beside the rest of the start-up; `beforeTool` holds the first tool until it ends.
    run.fetching = kind?.refresh && run.workingDir === kind.workingDir(session) ? kind.refresh(session) : null;
    const { options, skillFolder, defaultsFolder, key, unsigned } = await this.buildOptions(
      run,
      session,
      account,
      harness,
    );
    // A harness run has no way to its provider but the Console relay or CLIProxy.
    if (harness !== null && options.env?.ANTHROPIC_BASE_URL === undefined) {
      run.failure = `${AGENT_NAME[harness.agent]} runs go through the Console relay, which is not running`;
      return 'upstream_failed';
    }
    const folders = [skillFolder, defaultsFolder].filter((folder) => folder !== null);
    if (session.accountId !== account.id) this.sessions.write(run.sessionId, { accountId: account.id });
    for (const server of unsigned) {
      run.parts.push({
        kind: 'step',
        text: `${server.label} needs a sign-in for ${account.label}: sign in from Integrations`,
      });
      this.host.output(run, run.parts.length - 1);
    }

    // A spare process started by `warm` serves the run when it was started for the same options; otherwise it is dropped.
    const warm = run.warm;
    run.warm = null;
    if (warm && warm.key !== key) warm.query.close();
    const spare = warm && warm.key === key ? warm.query : null;

    // Stop can land while the transcript moves, before the query listens for the abort.
    if (run.stopped) {
      spare?.close();
      return 'stopped';
    }
    if (folders.length > 0) {
      try {
        if (skillFolder !== null) await writeSkillPlugin(skillFolder, run.skills);
        if (defaultsFolder !== null) await writeDefaultSkills(defaultsFolder);
      } catch (error) {
        await Promise.all(folders.map(removeSkillPlugin));
        run.failure = `could not hand the Skills to the run: ${error instanceof Error ? error.message : String(error)}`;
        return 'upstream_failed';
      }
    }
    let rejected = false;
    let signInFailed = false;
    let failed = false;
    // A retry on another account starts clean: the error that ends the run is this attempt's.
    run.error = undefined;
    let apiError: string | null = null;
    let reportedCost = 0;
    let reportedTokens = 0;
    // Where the wait before the first token went: the daemon's own set-up, Claude Code and its MCP servers, the model.
    const ready = performance.now();
    let initAt: number | null = null;
    let firstTokenAt: number | null = null;
    run.lastMessageAt = Date.now();
    // Claude Code reports its background tasks per process and sends nothing at start: a new process has none yet.
    run.background = 0;
    const unwatch = this.host.watchSilence(run);
    let detachApps = () => {};
    try {
      const query = spare ? spare.query(input) : this.config.sdk.query(input, options);
      for await (const message of query) {
        run.lastMessageAt = Date.now();
        input.see(message);
        if (message.type === 'system' && message.subtype === 'init') {
          initAt ??= performance.now();
          // MCP Apps reach their servers through this process while the run lasts.
          const appQuery = appQueryOf(query);
          if (appQuery !== null && claudeSupportsMcpApps(message.capabilities) && !this.appQueries.has(run)) {
            this.appQueries.set(run, appQuery);
            detachApps = this.mcpApps.attach(run.sessionId, claudeAppHost(appQuery));
          }
        }
        if (firstTokenAt === null && (message.type === 'stream_event' || message.type === 'assistant')) {
          firstTokenAt = performance.now();
          const ms = (from: number, to: number | null) => (to === null ? 'n/a' : `${Math.round(to - from)} ms`);
          this.logger.log(
            `run of session ${run.sessionId} (${run.purpose}): set-up ${ms(began, ready)}, Claude Code and MCP servers ${ms(ready, initAt)}, model ${ms(initAt ?? ready, firstTokenAt)}`,
          );
        }
        if (message.type === 'rate_limit_event') {
          // An event whose shape changed in an SDK release leaves the last usage in place (Not required: exact usage).
          const info = rateLimitInfoSchema.safeParse(message.rate_limit_info);
          if (info.success) {
            // Through CLIProxy the numbers are of whichever account CLIProxy picked, not this one.
            // Through the Console relay the relay reads each answer's numbers for the account that served it.
            // A harness run's limits are its provider's, which the relay reads.
            if (harness === null && !this.cliProxy.enabled() && !this.relay.on())
              this.accounts.recordUsage(account.id, info.data);
            rejected ||= info.data.status === 'rejected';
            if (info.data.status === 'rejected') this.noteLimit(run, info.data.resetsAt);
          }
        } else if (message.type === 'result') {
          for (const denial of message.permission_denials) {
            const row = run.toolRows.get(denial.tool_use_id);
            if (row) this.actionLog.finish(row, ActionOutcome.Denied);
          }
          failed = message.is_error;
          // Claude Code prices a harness agent's model as it guesses; the console counts its tokens only.
          if (harness === null) reportedCost += message.total_cost_usd ?? 0;
          // Each model's window and what the transcript holds, for the room a later handoff has.
          for (const [model, used] of Object.entries(message.modelUsage ?? {})) {
            this.handoff.noteWindow(model, used.contextWindow);
          }
          const held = this.context.get(run.sessionId);
          if (held !== undefined) this.sessions.noteContext(run.sessionId, Agent.Claude, held);
          this.context.delete(run.sessionId);
          const used = message.usage;
          reportedTokens +=
            (used?.input_tokens ?? 0) +
            (used?.output_tokens ?? 0) +
            (used?.cache_read_input_tokens ?? 0) +
            (used?.cache_creation_input_tokens ?? 0);
          const said = message.subtype === 'success' ? message.result : message.errors?.join('; ');
          // Every failure's words go to its Run outcome, with the code of the API error that came before them.
          if (failed && typeof said === 'string' && said !== '') {
            run.error = {
              message: said,
              code: apiError ?? (message.subtype === 'success' ? null : message.subtype),
            };
          }
        } else {
          if (message.type === 'assistant') {
            this.noteUsage(run, message);
            if (message.error === 'rate_limit') this.noteLimit(run, undefined);
            if (message.error) {
              apiError = message.error;
              run.error = { message: saidIn(message.message.content) || message.error, code: message.error };
            }
          }
          rejected ||= message.type === 'assistant' && message.error === 'rate_limit';
          signInFailed ||= message.type === 'assistant' && message.error === 'authentication_failed';
          this.stream(run, message);
        }
      }
    } catch (error) {
      if (!rejected && !signInFailed && !run.stopped) throw error;
    } finally {
      unwatch();
      detachApps();
      this.abandonCalls(run);
      this.tasks.stop(run);
      this.appQueries.delete(run);
      // A reply that needed no tool never waited for the code update: the run still ends after it.
      await run.fetching;
      // Through the Console relay the run counts for the account that served most of its requests.
      run.accountId =
        (this.relay.on() || harness !== null ? this.relay.servedMost(run.sessionId) : null) ?? run.accountId;
      // Saved even when the query threw: a run the limit cut off still used what it used.
      this.steps.addUsage(
        run,
        reportedCost,
        this.takeUsage(run),
        reportedTokens,
        this.accounts.attributedTo(run.accountId),
        run.purpose,
      );
      await Promise.all(folders.map(removeSkillPlugin));
    }
    for (const row of run.toolRows.values()) {
      this.actionLog.finish(row, ActionOutcome.Failed, run.stopped ? 'stopped' : 'no result');
    }
    if (run.stopped) return 'stopped';
    if (rejected) return 'rate_limited';
    if (signInFailed) return 'unauthorized';
    return failed ? 'upstream_failed' : 'done';
  }

  /**
   * What a run's Claude Code process starts with: its transcript in the account's folder, its folders, MCP servers,
   * hooks and prompt. `key` says whether two builds would start the same process, for `warm`.
   */
  private async buildOptions(
    run: Run,
    session: SessionRow,
    account: AccountRow,
    harness: HarnessRun | null = null,
  ): Promise<{
    options: Options;
    skillFolder: string | null;
    defaultsFolder: string | null;
    key: string;
    unsigned: { label: string }[];
  }> {
    const kind = this.kinds.get(session.kind);
    // Through the Console relay every run works in the one shared home, which already holds the transcript.
    const configDir = this.relay.runDir(account.id);
    // Background compaction prepared a compacted copy: the run starts on it once the conversation needs it.
    let resume =
      session.sdkSessionId === null ? null : ((await this.copies.take(session, configDir)) ?? session.sdkSessionId);
    if (resume !== null) {
      // The conversation carries over (Behavior 23): its newest copy, in the Claude Code home, this account's folder or
      // the folder of the account the Session last ran on, moves to the folder this run works in.
      await this.carryTranscript(resume, configDir, account, session.accountId);
      // A transcript deleted outside the console starts a new SDK session (Behavior 6).
      if (!(await this.transcripts.exists(resume, configDir))) resume = null;
      // Claude Code finds a conversation by its folder: one begun in a scratch copy moves to this run's folder.
      else await this.transcripts.place(resume, configDir, run.workingDir);
    }
    // A run the operator started writes its files for them in the Session's output folder (a `readOnly` run has none).
    const outputFolder = run.onFinish === null && !run.readOnly ? this.outputs.ensure(run.sessionId) : null;
    const logSource = this.logSourceOf(session.alertId);
    const consoleTools = this.tools.forRun(run, outputFolder, logSource);
    const connectionsNote = run.purpose === RunPurpose.Chat ? (kind?.connectionsNote?.() ?? undefined) : undefined;
    const sessionNotes = run.purpose === RunPurpose.Chat ? this.kinds.notesFor(session) : undefined;
    const instructions = [
      kind?.instructions,
      connectionsNote,
      sessionNotes,
      consoleTools.setup ? SETUP_INSTRUCTIONS : undefined,
    ]
      .filter((part) => part !== undefined)
      .join('\n\n');

    const attached = this.attachments.existingFolder(run.sessionId);
    // The run's Trigger skill, or a skill message's own.
    const held = run.skills;
    // The run's skills sit in a folder of their own.
    const skillFolder = held.length > 0 ? path.join(skillRunsDir(), crypto.randomUUID()) : null;
    // The default skills for documents and diagrams load in every run but a pull request action's, from a copy of their own.
    const defaultsFolder = run.prAction === null ? defaultSkillsFolder(run.sessionId) : null;
    // A Trigger run sees only the skills it is given. A Session message sees every skill in reach, and a skill message
    // adds its own.
    const trigger = isTriggerRun(run);
    const skillList = trigger ? [...skillNames(held), ...(defaultsFolder === null ? [] : defaultSkillNames())] : null;
    // The other Repos the operator opened to this Session, for a run of their own only (the output folder's rule).
    const repoFolders = outputFolder === null ? [] : this.openedRepoFolders(session, run.workingDir);
    const extraDirs = [attached, outputFolder, ...repoFolders].filter((folder) => folder !== null);
    const lokiDirect =
      (logSource === null || logSource === ConnectorId.LokiLogs) &&
      lokiLogsConfig(this.store.db).route !== 'grafana_cloud';
    const scope = mcpScope(run.purpose, logSource, lokiDirect);
    // Servers the operator disabled, and Connections with Access Level none, stay out of the run.
    const deniedServers = [
      ...this.store.db
        .select()
        .from(disabledMcpServers)
        .all()
        .map(({ name }) => name),
      ...this.reachable.outOfReach(),
      ...scope.withoutConnectors,
    ];
    // A Connector server's note goes only to a run that starts it, for a Connector that is connected.
    const connected = this.connectedServers();
    const readNotes = scope.none
      ? []
      : CLASSED_SERVERS.filter((name) => connected.includes(name) && !deniedServers.includes(name)).flatMap(
          (name) => toolNote(name) ?? [],
        );
    // A server the run starts that the last Signed-in check found signed out for this account: the agent says so.
    const unsigned =
      scope.none || !this.signInChecks ? [] : await signInsWithin(this.signInChecks, account.id, deniedServers);
    const signInNote =
      unsigned.length === 0
        ? ''
        : `These MCP servers need a sign-in for this Claude account: ${unsigned.map((server) => server.label).join(', ')}. When a call to one fails for its sign-in, tell the operator to sign in from Integrations; do not retry it.`;
    // An account on a Custom endpoint reaches it through the Console relay, whatever the hub; with the relay down the
    // run does not start, as nothing bypasses the relay (ADR 0005).
    const endpointEnv =
      harness === null && account.endpointBaseUrl !== null
        ? await this.relay.envFor(session.id, { agent: Agent.Claude, accountId: account.id })
        : null;
    if (endpointEnv !== null && Object.keys(endpointEnv).length === 0) {
      throw new Error(`${account.label} sends to a Custom endpoint through the Console relay, which is not listening`);
    }
    // The account's Launch arguments as Claude Code flags; a bare word has no flag to go with and is left out.
    const launchFlags = parseCliArgs(account.launchArgs ?? '').flags;
    // The Model options the Session's model takes (a harness agent's model takes none), and the 1M window as its id.
    const chosen =
      harness === null
        ? effectiveOptions(modelOptionsOf(session), this.claudeModels.capabilities(session.model))
        : DEFAULT_MODEL_OPTIONS;
    const runModel = chosen.context_1m ? `${session.model}[1m]` : session.model;
    const compactWindow = this.runtimeSettings.read().auto_compact_window;
    const options: Options = {
      cwd: run.workingDir,
      ...(account.program === null ? {} : { pathToClaudeCodeExecutable: account.program }),
      ...(Object.keys(launchFlags).length === 0 ? {} : { extraArgs: launchFlags }),
      // A folder that holds pull request code never adds its own settings, hooks, servers or memory to the run.
      ...(run.projectSettings ? {} : { settingSources: ['user' as const] }),
      ...(scope.none ? { strictMcpConfig: true } : {}),
      // The operator's attached files sit outside the working folder; the agent reads them without asking.
      ...(extraDirs.length === 0 ? {} : { additionalDirectories: extraDirs }),
      ...(skillFolder === null && defaultsFolder === null
        ? {}
        : {
            plugins: [skillFolder, defaultsFolder]
              .filter((folder) => folder !== null)
              .map((folder) => ({ type: 'local' as const, path: folder, skipMcpDiscovery: true })),
          }),
      ...(skillList === null ? {} : { skills: skillList }),
      model: harness !== null && this.cliProxy.enabled() ? viaCliProxy(runModel) : runModel,
      // Ultrathink goes in the prompt as a keyword on the models that take it there, with no effort beside it.
      ...(ultrathinkInPrompt(session.model, session.effort) ? {} : { effort: SDK_EFFORT[session.effort] }),
      ...(chosen.thinking ? {} : { thinking: { type: 'disabled' as const } }),
      // Plan mode reads and proposes; Claude Code asks the permission callback for every write, in any Access mode.
      ...(run.interactionMode === InteractionMode.Plan
        ? { permissionMode: 'plan' as const }
        : {
            permissionMode: PERMISSION_MODES[session.accessMode],
            allowDangerouslySkipPermissions: session.accessMode === AccessMode.Full,
          }),
      ...(resume === null ? {} : { resume, ...(run.resumeAt === null ? {} : { resumeSessionAt: run.resumeAt }) }),
      env: {
        ...claudeEnv(configDir),
        // The account's own Environment, under the names the console sets for the run (docs/specs/agent-instances.md).
        ...(await this.accounts.envFor(account)),
        ...(endpointEnv !== null
          ? endpointEnv
          : harness === null
            ? { ...(await this.cliProxy.env()), ...(await this.relay.envFor(session.id)) }
            : this.cliProxy.enabled()
              ? // Through CLIProxy, which picks the agent's account and answers in Claude's format.
                {
                  ...(await this.cliProxy.env()),
                  ...harnessModels(viaCliProxy(session.model), viaCliProxy(harness.smallModel)),
                }
              : {
                  ...(await this.relay.envFor(session.id, { agent: harness.agent, accountId: account.id })),
                  ...harnessModels(session.model, harness.smallModel),
                }),
        ...(await this.githubEnv()),
        // The Repo's Git host account, when it has one, wins over the GitHub Connector's token.
        ...(session.repoId === null ? {} : ((await this.hostEnv?.forRepo(session.repoId)) ?? {})),
        CLAUDE_CODE_MCP_STARTUP_WAIT_MS: scope.none ? '0' : MCP_STARTUP_WAIT_MS,
        ...(compactWindow === null ? {} : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactWindow) }),
        ...(run.resumeTurn ? { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '1' } : {}),
      },
      includePartialMessages: true,
      abortController: run.abort,
      // The console's own tools: the agent asks, the daemon pushes and opens the pull request as the operator.
      ...(consoleTools.server === null ? {} : { mcpServers: { [CONSOLE_TOOLS_SERVER]: consoleTools.server } }),
      agents: CONSOLE_SUBAGENTS,
      // A Session message gets none: `Skill(ship)` would stop the Ops Console pack's `ship` too. The console refuses a
      // `/ship` or `/steward` it has no skill for (`SkillMenuService.resolve`).
      disallowedTools: trigger ? bundledSkillDenials(held) : [],
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: systemAppend(
          [instructions, ...readNotes, signInNote].filter(Boolean).join('\n\n'),
          run.lines,
          outputFolder,
          repoFolders,
          this.localTools.text(isOperatorChat(run)),
        ),
      },
      settings: {
        deniedMcpServers: deniedServers.map((name) => ({ serverName: name })),
        ...(chosen.fast ? { fastMode: true } : {}),
        ...(chosen.thinking ? {} : { alwaysThinkingEnabled: false }),
        ...(chosen.ultracode ? { ultracode: true } : {}),
        ...(compactWindow === null ? {} : { autoCompactWindow: compactWindow }),
      },
      hooks: {
        PreToolUse: [{ hooks: [this.beforeTool(run)] }],
        PostToolUse: [{ hooks: [this.afterTool(run)] }],
        PostToolUseFailure: [{ hooks: [this.afterTool(run)] }],
      },
      canUseTool: this.permissionPrompt(run),
    };
    return { options, skillFolder, defaultsFolder, key: optionsKey(options, consoleTools.names), unsigned };
  }

  /** Copies the newest copy of a conversation into `configDir` when the copy there is older or missing. */
  private async carryTranscript(
    sdkSessionId: string,
    configDir: string,
    account: AccountRow,
    lastAccountId: string | null,
  ): Promise<void> {
    const claude = this.accounts.all();
    const last = lastAccountId === null ? null : claude.find((one) => one.id === lastAccountId);
    // A harness agent's account has no folder of its own: its runs are always in the home.
    const own = account.agent === Agent.Claude ? this.accounts.configDir(account) : undefined;
    // After a Codex run the last account holds no transcript: any Claude account's folder may.
    const others = lastAccountId !== null && !last ? claude.map((one) => one.configDir) : [];
    const sources = [...new Set([this.relay.home, own, last?.configDir, ...others])].filter(
      (dir): dir is string => dir !== undefined && dir !== configDir,
    );
    let newest: { dir: string; at: number } | null = null;
    for (const dir of sources) {
      const at = await this.transcripts.modifiedAt(sdkSessionId, dir);
      if (at !== null && (newest === null || at > newest.at)) newest = { dir, at };
    }
    if (newest && newest.at > ((await this.transcripts.modifiedAt(sdkSessionId, configDir)) ?? -1)) {
      await this.transcripts.copy(sdkSessionId, newest.dir, configDir);
    }
  }

  /**
   * Keeps what a model message used, once per message id. The subagent it came from is found by the Agent call that
   * started it, which may be an earlier run's: a resumed subagent, or one still going in the background, names that call.
   */
  private noteUsage(run: Run, message: SDKAssistantMessage): void {
    const { id, model, usage } = message.message;
    if (!id || !usage) return;
    const agentId = message.parent_tool_use_id === null ? null : this.taskOfCall(run, message.parent_tool_use_id);
    const subagent = agentId === null ? undefined : run.subagents.get(agentId);
    if (subagent && subagent.model === null) {
      subagent.model = String(model);
      this.sessions.write(run.sessionId, { runSubagents: JSON.stringify([...run.subagents.values()]) });
    }
    // What the conversation holds now: the main agent's last request, read in, cached and written to the cache.
    if (agentId === null) {
      this.context.set(
        run.sessionId,
        (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
      );
    }
    run.messageUsage.set(id, {
      agentId,
      model: String(model),
      tokens: {
        input: usage.input_tokens ?? 0,
        output: usage.output_tokens ?? 0,
        cache_read: usage.cache_read_input_tokens ?? 0,
        cache_write: usage.cache_creation_input_tokens ?? 0,
      },
    });
  }

  /** The subagent `toolUseId` started in this run or an earlier one of the Session; the call itself when none did. */
  private taskOfCall(run: Run, toolUseId: string): string {
    const known = run.taskOfToolUse.get(toolUseId);
    if (known !== undefined) return known;
    const task = this.steps.taskOfCall(run.sessionId, toolUseId) ?? toolUseId;
    run.taskOfToolUse.set(toolUseId, task);
    return task;
  }

  /** The usage of the messages seen since the last save, summed per agent and model; the messages are forgotten. */
  private takeUsage(run: Run): UsageLine[] {
    const lines = [...run.messageUsage.values()].map((one) => {
      const subagent = one.agentId === null ? undefined : run.subagents.get(one.agentId);
      return {
        agent_id: one.agentId,
        model: one.model,
        ...(subagent ? { agent_type: subagent.type, agent_description: subagent.description.slice(0, 120) } : {}),
        ...one.tokens,
      };
    });
    run.messageUsage.clear();
    return mergeLines(lines);
  }

  /** The run hit the account's usage limit: when, and when the window resets (the SDK gives seconds). */
  private noteLimit(run: Run, resetsAtSeconds: number | undefined): void {
    const resets = resetsAtSeconds === undefined ? null : new Date(resetsAtSeconds * 1000).toISOString();
    if (run.limitSince !== null && resets === null) return;
    run.limitSince ??= new Date().toISOString();
    this.sessions.write(run.sessionId, {
      runLimitSince: run.limitSince,
      ...(resets === null ? {} : { runLimitResetsAt: resets }),
    });
  }

  /** Turns SDK messages into parts. Text grows from stream deltas, then is replaced by its finished block. */
  private stream(run: Run, message: SDKMessage): void {
    // Claude Code keeps `/goal` itself and says what became of it only in its replies (docs/specs/goals-and-compact.md).
    if (mayTouchGoal(message)) {
      const current = goalOf(this.sessions.get(run.sessionId).goal);
      const next = nextClaudeGoal(current, message);
      if (next !== undefined) this.sessions.write(run.sessionId, { goal: goalRow(next) });
      // The goal row above the composer shows the change; the reply that only acknowledges it does not.
      if (isGoalAcknowledgement(message)) return;
    }
    if ((message as { type: string; subtype?: string }).subtype === 'compact_boundary') {
      run.parts.push({ kind: 'step', text: 'Compacted the conversation' });
      this.host.output(run, run.parts.length - 1);
      return;
    }
    if (message.type === 'system' && message.subtype === 'init') {
      const session = this.sessions.get(run.sessionId);
      if (session.sdkSessionId !== message.session_id) {
        this.sessions.write(run.sessionId, { sdkSessionId: message.session_id });
      }
      this.reportServers(run, message.mcp_servers);
      return;
    }
    if (message.type === 'system' && (message.subtype === 'task_started' || message.subtype === 'task_notification')) {
      this.trackSubagent(run, message);
      if (message.subtype === 'task_started') this.tasks.started(run, message);
      else void this.tasks.ended(run, message);
      return;
    }
    if (message.type === 'system' && message.subtype === 'task_progress') {
      this.tasks.progress(run, message);
      return;
    }
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      run.background = message.tasks.filter((task) => task.ambient !== true).length;
      return;
    }
    if (message.type === 'system' && message.subtype === 'api_retry') {
      this.noteRetry(run, message);
      return;
    }
    if (run.retry !== null && (message.type === 'stream_event' || message.type === 'assistant')) {
      run.retry = null;
      run.retryPart = null;
    }
    if (message.type === 'stream_event' && message.parent_tool_use_id === null) {
      const event = message.event;
      if (event.type === 'content_block_start' && event.content_block.type === 'text') {
        run.growing = run.parts.push({ kind: 'text', text: '' }) - 1;
      } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta' && run.growing !== null) {
        const part = run.parts[run.growing];
        if (part?.kind === 'text') {
          part.text += event.delta.text;
          this.host.output(run, run.growing);
        }
      } else if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
        const { id, name } = event.content_block;
        const part = run.parts.push(streamingStep(name, {}, id, run.serverLabel)) - 1;
        run.streamingCalls.push({ block: event.index, id, name, json: '', part });
        this.host.output(run, part);
      } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
        const call = run.streamingCalls.findLast((each) => each.block === event.index);
        if (call) this.growInput(run, call, event.delta.partial_json);
      }
      return;
    }
    if (message.type === 'assistant' && message.parent_tool_use_id === null) {
      run.sdkUuids.add(message.uuid);
      const content = contentSchema.parse(message.message.content);
      run.said.push(
        ...(typeof content === 'string'
          ? [content]
          : content.flatMap((block) => ('text' in block && block.type === 'text' ? [block.text] : []))),
      );
      const parts =
        typeof content === 'string'
          ? blockParts({ type: 'text', text: content })
          : content.flatMap((block) => blockParts(block, run.serverLabel));
      const ids = new Set(
        typeof content === 'string' ? [] : content.flatMap((block) => ('id' in block ? [block.id] : [])),
      );
      this.placeBlock(run, parts, ids);
      for (const part of parts) run.onPart?.(part);
      return;
    }
    // A tool's result goes on the step of its call, for the work log to show.
    if (message.type === 'user' && message.parent_tool_use_id === null) {
      for (const result of toolResults(contentSchema.safeParse(message.message.content).data ?? [])) {
        const index = attachResult(run.parts, result.id, result.content, result.failed, this.images.keep);
        if (index >= 0) this.host.output(run, index);
        this.tasks.toolResult(run, result.id, resultText(result.content));
      }
    }
  }

  /** Input JSON streams onto its call's step. A long input is read again only while the step has nothing to name. */
  private growInput(run: Run, call: Run['streamingCalls'][number], delta: string): void {
    call.json += delta;
    const shown = run.parts[call.part];
    if (call.json.length > STREAMED_INPUT_REREAD && shown?.kind === 'step' && shown.text !== call.name) return;
    const input = partialObject(call.json);
    if (!input) return;
    run.parts[call.part] = streamingStep(call.name, input, call.id, run.serverLabel);
    this.host.output(run, call.part);
  }

  /**
   * A whole assistant message's parts take the places of what streamed for it: its growing text and the steps of its
   * calls whose input streamed. With nothing streamed they go at the end.
   */
  private placeBlock(run: Run, parts: Part[], callIds: ReadonlySet<string>): void {
    const replaced = run.streamingCalls.filter((call) => callIds.has(call.id)).map((call) => call.part);
    if (run.growing !== null) replaced.push(run.growing);
    run.growing = null;
    run.streamingCalls = run.streamingCalls.filter((call) => !callIds.has(call.id));
    if (replaced.length === 0) {
      const from = run.parts.length;
      run.parts.push(...parts);
      for (let index = from; index < run.parts.length; index++) this.host.output(run, index);
      return;
    }
    replaced.sort((a, b) => b - a);
    for (const index of replaced) run.parts.splice(index, 1);
    const from = replaced[replaced.length - 1] as number;
    run.parts.splice(from, 0, ...parts);
    for (const call of run.streamingCalls) {
      if (call.part < from) continue;
      call.part += parts.length - replaced.filter((index) => index < call.part).length;
    }
    for (let index = from; index < run.parts.length; index++) this.host.output(run, index);
  }

  /** Calls whose input never arrived whole by the run's end did not run: their steps say so. */
  private abandonCalls(run: Run): void {
    for (const call of run.streamingCalls.splice(0)) {
      const part = run.parts[call.part];
      if (!part) continue;
      run.parts[call.part] = abandonedStep(part);
      this.host.output(run, call.part);
    }
  }

  /** Claude Code waits to send a failed request again: one step says which try comes next, and in how long. */
  private noteRetry(run: Run, message: SDKAPIRetryMessage): void {
    run.retry = {
      attempt: message.attempt,
      max_retries: message.max_retries,
      retry_at: new Date(Date.now() + message.retry_delay_ms).toISOString(),
    };
    const part: Part = {
      kind: 'step',
      text: `Retrying ${message.attempt}/${message.max_retries} in ${Math.ceil(message.retry_delay_ms / 1000)}s`,
    };
    if (run.retryPart === null) run.retryPart = run.parts.push(part) - 1;
    else run.parts[run.retryPart] = part;
    this.host.output(run, run.retryPart);
  }

  /**
   * Keeps the run's subagents for the tray: one per `task_started` that names a subagent, ended by its notification.
   * A subagent the agent resumed by its id starts again under the same task id.
   */
  private trackSubagent(run: Run, message: SDKTaskStartedMessage | SDKTaskNotificationMessage): void {
    if (message.subtype === 'task_started') {
      const known = run.subagents.get(message.task_id);
      if (!known && message.subagent_type === undefined && message.spawn_depth === undefined) return;
      if (message.tool_use_id) run.taskOfToolUse.set(message.tool_use_id, message.task_id);
      if (known) {
        known.status = SubagentStatus.Working;
        known.started_at = new Date().toISOString();
        known.finished_at = null;
      } else {
        run.subagents.set(message.task_id, {
          id: message.task_id,
          parent_id: message.parent_task_id ?? null,
          description: message.description,
          type: message.subagent_type ?? null,
          model: null,
          status: SubagentStatus.Working,
          started_at: new Date().toISOString(),
          finished_at: null,
        });
      }
      this.steps.agentStarted(run, run.subagents.get(message.task_id) as Subagent, message.tool_use_id ?? null);
    } else {
      const task = run.subagents.get(message.task_id);
      if (!task) return;
      task.status =
        message.status === 'completed'
          ? SubagentStatus.Done
          : message.status === 'failed'
            ? SubagentStatus.Failed
            : SubagentStatus.Stopped;
      task.finished_at = new Date().toISOString();
      this.steps.agentEnded(run, task, message.status === 'failed' ? message.summary : null);
    }
    this.sessions.write(run.sessionId, { runSubagents: JSON.stringify([...run.subagents.values()]) });
  }

  /**
   * A Connection's server that is down or needs a login is named in a step and skipped; the run goes on with the
   * others. Servers left out of this run are not reported.
   */
  private reportServers(run: Run, servers: { name: string; status: string }[]): void {
    const denied = new Set(this.reachable.outOfReach());
    const from = run.parts.length;
    for (const { name, status } of servers) {
      if ((status !== 'failed' && status !== 'needs-auth') || denied.has(name) || !this.connections.find(name))
        continue;
      const label = run.serverLabel?.(name) ?? name;
      run.parts.push({
        kind: 'step',
        text: `${label}: ${status === 'needs-auth' ? 'needs a login' : 'is down'}, skipped`,
      });
    }
    for (let index = from; index < run.parts.length; index++) this.host.output(run, index);
  }

  /**
   * `PreToolUse` runs before every other permission step, in every mode: it opens the call's run step and writes the
   * Action Log row for a Bash or MCP call before the call runs. It holds back nothing. The console's own tools run at
   * once in every Access mode; any other call goes on to Claude Code's own permission step.
   */
  private beforeTool(run: Run): HookCallback {
    return async (input): Promise<HookJSONOutput> => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      await run.fetching;
      const toolInput = asRecord(input.tool_input);
      if (input.agent_id) run.toolAgents.set(input.tool_use_id, input.agent_id);
      this.steps.start(run, {
        id: input.tool_use_id,
        agentId: input.agent_id ?? null,
        tool: input.tool_name,
        summary: stepText(input.tool_name, toolInput),
      });
      const mcp = mcpTool(input.tool_name);
      if (mcp?.server === CONSOLE_TOOLS_SERVER) {
        const logged = this.tools.loggedCall(run, input.tool_name, toolInput, input.tool_use_id);
        if (logged) this.logCall(run, input.tool_use_id, logged);
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            permissionDecisionReason: "The console's own tools run at once.",
          },
        };
      }
      const call = classifyCall(input.tool_name, toolInput, run.workingDir);
      if (!call) return {};
      const connection = mcp ? this.connections.find(mcp.server) : null;
      this.logCall(run, input.tool_use_id, {
        ...call,
        // A Connector server that carries page content is logged by its tool and main inputs, never the whole call.
        ...(mcp && isClassedTool(input.tool_name) ? { command: callSummary(mcp.server, mcp.tool, toolInput) } : {}),
        ...(connection ? { connectionId: connection.id } : {}),
      });
      return {};
    };
  }

  /** The call's Action Log row, before it runs. */
  private logCall(
    run: Run,
    stepId: string,
    call: { kind: ActionKind; target: string; command: string; connectionId?: string },
  ): void {
    run.toolRows.set(stepId, this.actionLog.start({ sessionId: run.sessionId, ...call }));
  }

  private afterTool(run: Run): HookCallback {
    return async (input): Promise<HookJSONOutput> => {
      if (input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') return {};
      // The call's end is word from Claude Code: the silence watchdog counts from it, not from the call's start.
      run.lastMessageAt = Date.now();
      if (input.hook_event_name === 'PostToolUse') {
        this.steps.finish(input.tool_use_id, { ok: true });
        void this.captureApp(run, input.tool_use_id, input.tool_name, input.tool_input, input.tool_response);
      } else this.steps.finish(input.tool_use_id, { ok: false, error: input.error });
      // A failed call to a Connection's server checks it again, so a bad credential shows in the Sessions that use it.
      if (input.hook_event_name === 'PostToolUseFailure') {
        const mcp = mcpTool(input.tool_name);
        const connection = mcp ? this.connections.find(mcp.server) : null;
        if (connection) this.connections.failed(connection.id);
      }
      const row = run.toolRows.get(input.tool_use_id);
      if (!row) return {};
      if (input.hook_event_name === 'PostToolUse') this.actionLog.finish(row, ActionOutcome.Ok);
      else this.actionLog.finish(row, ActionOutcome.Failed, redact(input.error).slice(0, 500));
      return {};
    };
  }

  /**
   * The MCP App of a finished MCP tool call, when its tool names a `ui://` page: the page is read through the run's
   * process and the app drawn after the call. A capture that fails or takes too long leaves the plain step.
   */
  private async captureApp(
    run: Run,
    callId: string,
    toolName: string,
    toolInput: unknown,
    response: unknown,
  ): Promise<void> {
    const query = this.appQueries.get(run);
    if (query === undefined) return;
    try {
      const work = (async () => {
        const call = await claudeAppCall(query, toolName);
        if (call === null) return null;
        return this.mcpApps.capture(
          run.sessionId,
          {
            callId,
            server: call.server,
            tool: call.tool,
            input: asRecord(toolInput),
            result: callToolResult(response),
          },
          mcpAppToolResourceUri(call.definition._meta),
        );
      })();
      const part = await Promise.race([
        work,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), APP_CAPTURE_TIMEOUT_MS).unref()),
      ]);
      if (part === null || this.runs.get(run.sessionId) !== run) return;
      run.parts.push(part);
      this.host.output(run, run.parts.length - 1);
    } catch (error) {
      this.logger.warn(`could not capture an MCP App: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Permission prompts: the agent's questions, its plan, and edits and commands the Access mode asks about. In plan
   * mode every edit and command Claude Code asks about reaches the operator, in Full access too (ADR 0006).
   */
  private permissionPrompt(run: Run): CanUseTool {
    return async (toolName, input, { toolUseID, agentID }) => {
      // The plan shows as a card from the tool call itself (`blockParts`); Claude Code stays in plan mode and stops.
      if (toolName === 'ExitPlanMode') {
        this.steps.finish(toolUseID, { ok: true });
        return { behavior: 'deny', message: PLAN_CAPTURED };
      }
      if (toolName === 'AskUserQuestion') {
        const parsed = questionInputSchema.safeParse(input);
        const questions = parsed.success ? parsed.data.questions : [];
        const answers = await this.waits.question(run, toolUseID, questions.map(claudeQuestion));
        if (answers === null) return { behavior: 'deny', message: QUESTION_DISMISSED };
        // Claude Code takes one string per question, keyed by its text; several picks go as a list.
        return {
          behavior: 'allow',
          updatedInput: {
            ...input,
            answers: Object.fromEntries(
              questions.map((question) => [question.question, (answers[question.question] ?? []).join(', ')]),
            ),
          },
        };
      }
      const isEdit = EDIT_TOOLS.has(toolName);
      const decision = await this.waits.ask(
        run,
        {
          actionLogId: isEdit ? null : (run.toolRows.get(toolUseID) ?? null),
          sessionId: run.sessionId,
          kind: isEdit ? ApprovalKind.Edit : ApprovalKind.Command,
          summary: isEdit
            ? `Edit ${String(input.file_path ?? input.notebook_path ?? '')}`
            : commandSummary(toolName, input),
          subagentId: agentID ?? null,
        },
        toolUseID,
      );
      if (decision !== ApprovalStatus.Approved)
        this.steps.finish(toolUseID, { ok: false, error: 'denied by the operator' });
      return decision === ApprovalStatus.Approved
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: 'The operator denied this.' };
    };
  }
}
