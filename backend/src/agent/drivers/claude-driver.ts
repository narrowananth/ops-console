import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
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
  Agent,
  type AgentModel,
  ApprovalKind,
  ApprovalStatus,
  CONNECTOR_SERVERS,
  ConnectorId,
  type EditedMessage,
  Effort,
  HealthStatus,
  type LogSource,
  type Part,
  RunPurpose,
  SessionState,
  type SkillCopy,
  type Subagent,
  SubagentStatus,
} from '@ops-console/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { type AccountRow, AccountsService, rateLimitInfoSchema } from '../../accounts/accounts.service';
import { CliProxyService } from '../../accounts/cliproxy.service';
import { ConsoleRelay } from '../../accounts/console-relay';
import { ActionLogService } from '../../action-log/action-log.service';
import { type ApprovalRequest, ApprovalsService, type Decision } from '../../action-log/approvals.service';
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
import { AGENT_CONFIG, type AgentConfig } from '../agent-config';
import { Attachments } from '../attachments';
import { ConnectionLookup } from '../connection-lookup';
import { type IntegrationInput, integrationInputSchema, runCli } from '../integration-cli';
import { LocalToolsNote } from '../local-tools-note';
import { mcpScope, offersNewRelicQuery } from '../mcp-scope';
import { NEW_RELIC_QUERY_TOOL } from '../new-relic-tool';
import { OutputFiles, saveFileInputSchema } from '../output-files';
import { blockParts, contentSchema, EDIT_TOOLS, questionInputSchema, stepText } from '../parts';
import { mergeLines, type UsageLine } from '../pricing';
import { systemAppend } from '../prompts';
import {
  CONSOLE_TOOLS_SERVER,
  consoleToolsServer,
  JOIN_REPO_TOOL,
  joinRepoInputSchema,
  prActionOfTool,
  type RepoJoiner,
  RUN_INTEGRATION_TOOL,
  SAVE_FILE_TOOL,
  SPAWN_SESSIONS_TOOL,
  spawnSessionsInputSchema,
} from '../pull-request-tool';
import { ReachableConnections } from '../reachable-connections';
import { saidIn } from '../run-failure';
import { RunStepsLog } from '../run-steps';
import { isOperatorChat, isTriggerRun, type Run, RunRegistry } from '../runs';
import { SessionKinds } from '../session-kinds';
import {
  BROWSER_EVALUATE_TOOL,
  BROWSER_QUIET_TOOLS,
  browserEvaluateInputSchema,
  PROCESS_OUTPUT_TOOL,
  START_PROCESS_TOOL,
  STOP_PROCESS_TOOL,
  startProcessInputSchema,
} from '../session-tools';
import { extraRepoIds, type SessionRow, SessionsService } from '../sessions.service';
import { parseSetupCall, SETUP_INSTRUCTIONS, setupToolOf } from '../setup-tools';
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
import { Transcripts } from '../transcripts';
import { type AgentDriver, type AttemptResult, modelsOf, type RewindAt, SUPPORTS } from './agent-driver';
import { ConsoleTools } from './console-tools';
import { RunHost } from './run-host';

/**
 * Claude Code starts a run's MCP servers in the background and lets the model in before they connect; a server
 * that takes seconds to start (Firebase through npx) then reads as "still connecting" for the whole turn. Runs
 * wait for the servers they start, up to this long; a run that starts none waits for nothing.
 */
const MCP_STARTUP_WAIT_MS = '10000';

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

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The Claude driver: runs each attempt on the Claude Agent SDK, which starts Claude Code with the run's options, and
 * turns its messages into the run's parts, steps, Approvals, subagents and usage.
 */
@Injectable()
export class ClaudeDriver implements AgentDriver, OnModuleDestroy {
  readonly agent = Agent.Claude;
  readonly supports = SUPPORTS[Agent.Claude];
  private readonly logger = new Logger('agent');
  private closing = false;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(ConnectionLookup) private readonly connections: ConnectionLookup,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
    @Inject(LocalToolsNote) private readonly localTools: LocalToolsNote,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(TriggersService) private readonly triggers: TriggersService,
    @Inject(ConsoleTools) private readonly tools: ConsoleTools,
    @Inject(RunHost) private readonly host: RunHost,
    @Optional() @Inject(SIGN_IN_CHECKS) private readonly signInChecks?: SignInChecks,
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

  /** Puts back the files the agent changed with its edit tools since `at.messageId`. */
  async rewind({
    messageId,
    sdkSessionId,
    workingDir,
    configDir,
  }: RewindAt): Promise<Pick<EditedMessage, 'reverted' | 'revert_error'>> {
    const rewind = await this.config.sdk
      .rewindFiles(messageId, {
        cwd: workingDir,
        resume: sdkSessionId,
        env: claudeEnv(configDir),
        enableFileCheckpointing: true,
      })
      .catch((error: unknown) => ({ canRewind: false, error: error instanceof Error ? error.message : String(error) }));
    // Claude Code names files by their real path; the operator reads them from the working directory.
    const real = await realpath(workingDir).catch(() => workingDir);
    const shown = (file: string) => {
      const relative = path.relative(real, file);
      return relative.startsWith('..') || path.isAbsolute(relative) ? file : relative;
    };
    const reverted =
      rewind.canRewind && 'filesChanged' in rewind
        ? {
            files: (rewind.filesChanged ?? []).map(shown),
            insertions: rewind.insertions ?? 0,
            deletions: rewind.deletions ?? 0,
          }
        : null;
    return { reverted, revert_error: reverted ? null : (rewind.error ?? 'Claude Code could not put the files back') };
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
    return ids.flatMap((id) => folders.get(id) ?? []).filter((folder) => folder !== workingDir);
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

  async attempt(run: Run, text: string, account: AccountRow): Promise<AttemptResult> {
    const began = performance.now();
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
    const { options, skillFolder, defaultsFolder, key, unsigned } = await this.buildOptions(run, session, account);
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
    try {
      for await (const message of spare ? spare.query(text) : this.config.sdk.query(text, options)) {
        run.lastMessageAt = Date.now();
        if (message.type === 'system' && message.subtype === 'init') initAt ??= performance.now();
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
            if (!this.cliProxy.enabled() && !this.relay.on()) this.accounts.recordUsage(account.id, info.data);
            rejected ||= info.data.status === 'rejected';
            if (info.data.status === 'rejected') this.noteLimit(run, info.data.resetsAt);
          }
        } else if (message.type === 'result') {
          for (const denial of message.permission_denials) {
            const row = run.toolRows.get(denial.tool_use_id);
            if (row) this.actionLog.finish(row, ActionOutcome.Denied);
          }
          failed = message.is_error;
          reportedCost += message.total_cost_usd ?? 0;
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
      // A reply that needed no tool never waited for the code update: the run still ends after it.
      await run.fetching;
      // Through the Console relay the run counts for the account that served most of its requests.
      run.accountId = (this.relay.on() ? this.relay.servedMost(run.sessionId) : null) ?? run.accountId;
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
    let resume = session.sdkSessionId;
    if (resume !== null) {
      // The conversation carries over (Behavior 23): its newest copy, in the Claude Code home, this account's folder or
      // the folder of the account the Session last ran on, moves to the folder this run works in.
      await this.carryTranscript(resume, configDir, account, session.accountId);
      // A transcript deleted outside the console starts a new SDK session (Behavior 6).
      if (!(await this.transcripts.exists(resume, configDir))) resume = null;
      // Claude Code finds a conversation by its folder: one begun in a scratch copy moves to this run's folder.
      else await this.transcripts.place(resume, configDir, run.workingDir);
    }
    // The Setup tools: the operator's chat in any Session, never a job or a pull request Round.
    const setup = isOperatorChat(run) && this.tools.setupTools?.offers(run.sessionId) ? this.tools.setupTools : null;
    const connectionsNote = run.purpose === RunPurpose.Chat ? (kind?.connectionsNote?.() ?? undefined) : undefined;
    const instructions = [kind?.instructions, connectionsNote, setup ? SETUP_INSTRUCTIONS : undefined]
      .filter((part) => part !== undefined)
      .join('\n\n');

    const attached = this.attachments.existingFolder(run.sessionId);
    // A run the operator started writes its files for them in the Session's output folder (a `readOnly` run has none).
    const outputFolder = run.onFinish === null && !run.readOnly ? this.outputs.ensure(run.sessionId) : null;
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
    const logSource = this.logSourceOf(session.alertId);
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
    // The console tools this run offers, for `key`: the servers' own objects cannot be compared.
    const tools: string[] = [];
    const options: Options = {
      cwd: run.workingDir,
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
      model: session.model,
      effort: SDK_EFFORT[session.effort],
      permissionMode: PERMISSION_MODES[session.accessMode],
      allowDangerouslySkipPermissions: session.accessMode === AccessMode.Full,
      ...(resume === null ? {} : { resume, ...(run.resumeAt === null ? {} : { resumeSessionAt: run.resumeAt }) }),
      // Each message gets a file checkpoint, so editing it can put the agent's file edits back (Behavior 8a).
      enableFileCheckpointing: true,
      env: {
        ...claudeEnv(configDir),
        ...(await this.cliProxy.env()),
        ...(await this.relay.envFor(session.id)),
        ...(await this.githubEnv()),
        CLAUDE_CODE_MCP_STARTUP_WAIT_MS: scope.none ? '0' : MCP_STARTUP_WAIT_MS,
        ...(run.resumeTurn ? { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '1' } : {}),
      },
      includePartialMessages: true,
      abortController: run.abort,
      // The console's own tools: the agent asks, the daemon pushes and opens the pull request as the operator.
      ...(() => {
        const opener =
          run.prAction === null && this.tools.opener?.offers(run.sessionId, run.workingDir) ? this.tools.opener : null;
        // A PR Session's tools: the calls that end each kind of Round.
        const prAction = run.prAction !== null && this.tools.prActionTools ? { tools: this.tools.prActionTools } : null;
        // Only a run the operator started: a job's run or a Verification in an Anonymous Session stays where it is.
        const repoJoiner = run.onFinish === null && this.tools.joiner?.offers(run.sessionId) ? this.tools.joiner : null;
        const joiner: RepoJoiner | null = repoJoiner && {
          offers: (sessionId) => repoJoiner.offers(sessionId),
          // Once the Session moved, the run's next turn starts in the Repo's folder.
          join: async (sessionId, input) => {
            const joined = await repoJoiner.join(sessionId, input);
            run.joinedRepo = true;
            return joined;
          },
        };
        // A chat the operator started, in a Session no other Session spawned.
        const spawner =
          run.onFinish === null &&
          run.purpose === RunPurpose.Chat &&
          run.prAction === null &&
          this.tools.spawner?.offers(run.sessionId)
            ? this.tools.spawner
            : null;
        // The browser and the Session's processes: only a chat the operator started, never a job (ADR 0007).
        const operatorChat = isOperatorChat(run);
        const browser = operatorChat && this.tools.browserTools?.offers(run.sessionId) ? this.tools.browserTools : null;
        const processes =
          operatorChat && this.tools.processTools?.offers(run.sessionId) ? this.tools.processTools : null;
        const saver = outputFolder === null ? null : this.outputs;
        // The integration CLIs run in the daemon, as the operator, in the Session's output folder.
        const integrations =
          outputFolder === null
            ? null
            : {
                run: (input: IntegrationInput) => runCli(input.cli, input.args, outputFolder),
              };
        // New Relic read with a User API key has no MCP server: the daemon runs the query with the key.
        const newRelic =
          offersNewRelicQuery(run.purpose, logSource) && this.tools.newRelicQuery?.offers()
            ? this.tools.newRelicQuery
            : null;
        tools.push(
          ...Object.entries({
            opener,
            prAction,
            joiner,
            spawner,
            saver,
            integrations,
            newRelic,
            browser,
            processes,
            setup,
          })
            .filter(([, offered]) => offered)
            .map(([name]) => name),
        );
        return opener ||
          prAction ||
          joiner ||
          spawner ||
          saver ||
          integrations ||
          newRelic ||
          browser ||
          processes ||
          setup
          ? {
              mcpServers: {
                [CONSOLE_TOOLS_SERVER]: consoleToolsServer(
                  {
                    opener,
                    prAction,
                    joiner,
                    spawner,
                    spawnCallId: () => run.spawnCallIds.shift() ?? '',
                    saver,
                    integrations,
                    newRelic,
                    browser,
                    processes,
                    setup,
                    signal: run.abort.signal,
                  },
                  run.sessionId,
                ),
              },
            }
          : {};
      })(),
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
      settings: { deniedMcpServers: deniedServers.map((name) => ({ serverName: name })) },
      hooks: {
        PreToolUse: [{ hooks: [this.beforeTool(run)] }],
        PostToolUse: [{ hooks: [this.afterTool(run)] }],
        PostToolUseFailure: [{ hooks: [this.afterTool(run)] }],
      },
      canUseTool: this.permissionPrompt(run),
    };
    return { options, skillFolder, defaultsFolder, key: optionsKey(options, tools), unsigned };
  }

  /** Copies the newest copy of a conversation into `configDir` when the copy there is older or missing. */
  private async carryTranscript(
    sdkSessionId: string,
    configDir: string,
    account: AccountRow,
    lastAccountId: string | null,
  ): Promise<void> {
    const last = lastAccountId === null ? null : this.accounts.all().find((one) => one.id === lastAccountId);
    const sources = [...new Set([this.relay.home, this.accounts.configDir(account), last?.configDir])].filter(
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
      const from = run.growing ?? run.parts.length;
      run.parts.splice(from, run.growing === null ? 0 : 1, ...parts);
      run.growing = null;
      for (let index = from; index < from + parts.length; index++) this.host.output(run, index);
      for (const part of parts) run.onPart?.(part);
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
        const logged = this.consoleToolCall(run, input.tool_name, toolInput, input.tool_use_id);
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

  /**
   * What the Action Log records for a call to one of the console's own tools; null for a call it does not record here:
   * opening a pull request (the opener records its push), joining a Repo, spawning Sessions, saving a file, and a call
   * whose input the tool refuses.
   */
  private consoleToolCall(
    run: Run,
    toolName: string,
    toolInput: Record<string, unknown>,
    stepId: string,
  ): { kind: ActionKind; target: string; command: string } | null {
    if (toolName === SPAWN_SESSIONS_TOOL) {
      const parsed = spawnSessionsInputSchema.safeParse(toolInput);
      if (!parsed.success) return null;
      // The tool reads its call id from here, to tie each Session it starts to this step.
      run.spawnCallIds.push(stepId);
      const repos = parsed.data.sessions.map((entry) => entry.repo);
      return { kind: ActionKind.Query, target: repos.join(', '), command: `spawn_sessions ${repos.join(', ')}` };
    }
    if (toolName === JOIN_REPO_TOOL) {
      const parsed = joinRepoInputSchema.safeParse(toolInput);
      return parsed.success
        ? { kind: ActionKind.Query, target: parsed.data.repo, command: `join_repo ${parsed.data.repo}` }
        : null;
    }
    if (toolName === SAVE_FILE_TOOL) {
      const parsed = saveFileInputSchema.safeParse(toolInput);
      return parsed.success
        ? {
            kind: ActionKind.Shell,
            target: parsed.data.folder,
            command: `save_file ${parsed.data.name} to ${parsed.data.folder}`,
          }
        : null;
    }
    const round = run.prAction === null ? undefined : prActionOfTool(toolName);
    if (round !== undefined) {
      return {
        kind: ActionKind.Query,
        target: 'pull request',
        command: `submit the results of ${round.replace('_', ' ')}`,
      };
    }
    const setupTool = setupToolOf(toolName);
    if (setupTool) {
      const parsed = parseSetupCall(setupTool, toolInput);
      if ('error' in parsed || !this.tools.setupTools) return null;
      try {
        const { target, command } = this.tools.setupTools.plan(run.sessionId, parsed.call);
        return { kind: ActionKind.Query, target, command };
      } catch {
        // The call cannot run: the tool answers why, and nothing leaves the console.
        return null;
      }
    }
    if (toolName === RUN_INTEGRATION_TOOL) {
      const parsed = integrationInputSchema.safeParse(toolInput);
      if (!parsed.success) return null;
      const { cli, args } = parsed.data;
      // The CLI runs in the output folder: make sure it is still there.
      this.outputs.ensure(run.sessionId);
      const command = redact(`${cli} ${args.map((arg) => (/[\s"']/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`);
      return { kind: ActionKind.Shell, target: cli, command: `in the console: ${command}` };
    }
    if (toolName === START_PROCESS_TOOL) {
      const parsed = startProcessInputSchema.safeParse(toolInput);
      return parsed.success
        ? { kind: ActionKind.Shell, target: 'session process', command: parsed.data.command }
        : null;
    }
    if (toolName === BROWSER_EVALUATE_TOOL) {
      const parsed = browserEvaluateInputSchema.safeParse(toolInput);
      return parsed.success
        ? {
            kind: ActionKind.Query,
            target: 'session browser',
            command: `browser_evaluate ${parsed.data.script.slice(0, 500)}`,
          }
        : null;
    }
    if (toolName === NEW_RELIC_QUERY_TOOL) {
      return { kind: ActionKind.Query, target: 'New Relic', command: `NRQL ${redact(String(toolInput.nrql ?? ''))}` };
    }
    if (BROWSER_QUIET_TOOLS.has(toolName) || toolName === PROCESS_OUTPUT_TOOL || toolName === STOP_PROCESS_TOOL) {
      return { kind: ActionKind.Query, target: 'session browser', command: stepText(toolName, toolInput) };
    }
    return null;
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
      if (input.hook_event_name === 'PostToolUse') this.steps.finish(input.tool_use_id, { ok: true });
      else this.steps.finish(input.tool_use_id, { ok: false, error: input.error });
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

  /** Permission prompts: the agent's questions, and edits and commands the access mode asks about. */
  private permissionPrompt(run: Run): CanUseTool {
    return async (toolName, input, { toolUseID, agentID }) => {
      if (toolName === 'AskUserQuestion') {
        const answer = await this.question(run, toolUseID);
        const parsed = questionInputSchema.safeParse(input);
        const questions = parsed.success ? parsed.data.questions : [];
        return {
          behavior: 'allow',
          updatedInput: {
            ...input,
            answers: Object.fromEntries(questions.map((question) => [question.question, answer])),
          },
        };
      }
      const isEdit = EDIT_TOOLS.has(toolName);
      const decision = await this.ask(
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

  /** The Session waits for the operator's next message, which answers the question (Behavior 8). */
  private async question(run: Run, stepId: string): Promise<string> {
    const since = Date.now();
    run.waitingSince ??= since;
    const answer = new Promise<string>((resolve) => {
      run.answer = (text) => {
        run.answer = null;
        resolve(text);
      };
    });
    this.sessions.setState(run.sessionId, SessionState.WaitingInput);
    const text = await answer;
    this.steps.waited(stepId, Date.now() - since);
    this.resume(run);
    return text;
  }

  /** An Approval for an edit or a command the Session's Access mode asks about; Full access asks about nothing. */
  private async ask(run: Run, request: ApprovalRequest, stepId: string): Promise<Decision> {
    if (run.accessMode === AccessMode.Full) return ApprovalStatus.Approved;
    const since = Date.now();
    run.waitingSince ??= since;
    run.waits++;
    this.sessions.setState(run.sessionId, SessionState.WaitingApproval);
    const decision = await this.approvals.request({
      ...request,
      subagentId: request.subagentId ?? run.toolAgents.get(stepId) ?? null,
    });
    run.waits--;
    this.steps.waited(stepId, Date.now() - since);
    this.resume(run);
    return decision;
  }

  /** Back to `working` once nothing is left to wait on. */
  private resume(run: Run): void {
    if (run.waits === 0 && run.answer === null) {
      run.waitingSince = null;
      this.sessions.setState(run.sessionId, SessionState.Working);
    }
  }
}
