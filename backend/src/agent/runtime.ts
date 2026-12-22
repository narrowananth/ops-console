import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  AGENT_MODELS,
  AGENT_NAME,
  Agent,
  type AnswerAttachments,
  agentOf,
  type DeletedPrompt,
  type EditedMessage,
  Effort,
  ErrorCode,
  FailureClass,
  type FollowUp,
  GoalStatus,
  HARNESS_AGENTS,
  type Harness,
  harnessesFor,
  harnessOf,
  InteractionMode,
  type Message,
  messageSchema,
  ownHarness,
  type Part,
  PlannedRestartReason,
  parseGoalCommand,
  type QuestionAnswers,
  type QuestionRequest,
  type QueuedMessage,
  type RegeneratedTitle,
  type RewoundMessage,
  RunOutcome,
  RunPurpose,
  runsOnClaudeCode,
  SessionKind,
  SessionState,
  type SkillCopy,
  type SkillRef,
  type Subagent,
  SubagentStatus,
  splitAttachments,
  splitSessionMessage,
} from '@ops-console/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type AccountRow, AccountsService } from '../accounts/accounts.service';
import { CliProxyService } from '../accounts/cliproxy.service';
import { ConsoleRelay } from '../accounts/console-relay';
import { ApprovalsService } from '../action-log/approvals.service';
import { ApiError } from '../common/errors';
import { StartupRecovery } from '../common/recovery';
import { StartupQueue } from '../common/startup-queue';
import { clearedConversations, cursorTurns, messageSkills, nowIso, repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KeychainTimeout } from '../keychain/keychain';
import { ManagedPolicy } from '../policy/managed-policy';
import { maskSecrets } from '../secrets/secret-values';
import { RestartContinuation } from '../settings/restart-continuation';
import { TextGenerationService, type TitleRepo } from '../text-generation/text-generation.service';
import { TriggersService } from '../triggers/triggers.service';
import { refuseAboveCeiling } from './access-ceiling';
import { AGENT_CONFIG, type AgentConfig } from './agent-config';
import { conversationText } from './conversation-text';
import type { SessionDelegation } from './delegation-tools';
import type { DeviceTools } from './device-tools';
import {
  AGENT_EFFORTS,
  type AgentDriver,
  type AttemptResult,
  type DriverSupport,
  modelsOf,
} from './drivers/agent-driver';
import { AgentDrivers } from './drivers/agent-drivers';
import { ConsoleTools } from './drivers/console-tools';
import { RunHost } from './drivers/run-host';
import type { EnvironmentAgentTools } from './environment-tools';
import type { FeedbackRecorder } from './feedback-tool';
import { goalOf } from './goals';
import {
  buildHandoff,
  handoffBudget,
  inTimeOrder,
  itemsOf,
  messageTooLarge,
  type ReadSessionAnswer,
  type ReadSessionInput,
  readItems,
  type SessionItem,
  unseenTurns,
  withoutHandoff,
} from './handoff';
import { HandoffSettings } from './handoff-settings';
import { McpApps, withMcpApps } from './mcp-apps';
import { type Intercepted, MessageInterceptors } from './message-interceptors';
import type { NewRelicQuery } from './new-relic-tool';
import {
  PR_ACTION_TOOLS,
  type PrActionTools,
  type PullRequestOpener,
  type RepoJoiner,
  type SessionSpawner,
} from './pull-request-tool';
import { checkAnswers, withAnswerFiles } from './questions';
import { ReachableConnections } from './reachable-connections';
import { ResumeAtReset } from './resume-at-reset';
import { classOf } from './run-failure';
import { activityOf } from './run-insight';
import { DEFAULT_JOB_RUN_LIMIT, RunSlots } from './run-slots';
import { RESTARTED, RunStepsLog } from './run-steps';
import { type NativeCommand, type OpenQuestion, type Run, RunRegistry, type RunSummary } from './runs';
import { type SessionKindHandler, SessionKinds } from './session-kinds';
import { sessionTitle, shortTitle } from './session-title';
import type { BrowserTools, ProcessTools } from './session-tools';
import {
  emitSessionUpdated,
  NEW_SESSION_TITLE,
  refuseArchived,
  type SessionRow,
  SessionsService,
  subagentsOf,
} from './sessions.service';
import type { SetupTools } from './setup-tools';
import { SIDE_CHAT_TITLE, sideChatNote } from './side-chat-note';
import { type ResolvedSkill, SkillMenuService } from './skill-menu.service';
import { type CutSubagent, carryOnText, MOVED_TEXT, REFUSED_TEXT, SWITCHED_TEXT } from './subagents';
import type { ThemeTools } from './theme-tools';
import { Transcripts } from './transcripts';
import { SHARED_FOLDER_MESSAGE, TurnCheckpoints } from './turn-checkpoints';

/** When to look for Claude Code's name for a new Session after its first run ends. */
const TITLE_WAITS_MS = [0, 2000, 5000];

/** Changes to a run's parts reach the pages at most this often. */
const OUTPUT_EVERY_MS = 100;

/** Each send carries the whole part, so a long text goes out less often: the cost of a send grows with its length. */
function outputEveryMs(part: Part | undefined): number {
  const length = part?.kind === 'text' ? part.text.length : 0;
  return length > 32_000 ? 1000 : length > 8000 ? 400 : OUTPUT_EVERY_MS;
}

/** A shutdown waits this long for aborted runs to end. */
const SHUTDOWN_WAIT_MS = 10_000;

/** How a run the console starts itself differs from an operator's message. */
export type RunOptions = {
  /** Runs in this folder instead of the Session's own. */
  cwd?: string;
  /** The console's lines for the run's Trigger. */
  lines?: string | null;
  /** The skills the run may load: a job's copy of its Trigger skill, or a skill message's own. */
  skills?: SkillCopy[];
  /** The opening turn of a pull request Round: it is reminded of its submit call when it ends without one that passed. */
  round?: boolean;
  /** Starts a new agent conversation instead of resuming the Session's. */
  fresh?: boolean;
  /** Resumes the conversation from this transcript entry, dropping what came after it. */
  resumeAt?: string;
  /** False for a folder that holds pull request code: no `.claude` settings, `.mcp.json` or CLAUDE.md from it. */
  projectSettings?: boolean;
  /** The run only answers: it gets no output folder and none of an operator chat's tools. */
  readOnly?: boolean;
  /** What the run is for; a chat message when absent. */
  purpose?: RunPurpose;
  /** What the agent gets in place of the message text, for a message that names a skill. */
  prompt?: string;
  /** The agent started this turn, not the operator: the kick-off message of a Session `spawn_sessions` made. */
  spawned?: boolean;
  /** Subagents the last run cut off: the Session keeps them listed for the agent to resume. */
  carry?: Subagent[];
  /** Claude Code runs the Agent calls of the turn the last run cut off again, each resuming its subagent. */
  resumeTurn?: boolean;
  /** A line the run's message opens with, such as why the console started it on its own. */
  notice?: string;
  /** A command the agent's own API runs in place of the prompt (Codex `/goal`, `/compact`). */
  nativeCommand?: NativeCommand;
};

type RunResult =
  | 'done'
  | 'stopped'
  | ErrorCode.RateLimited
  | ErrorCode.Unauthorized
  | ErrorCode.UpstreamFailed
  | ErrorCode.KeychainTimeout;

/** How each attempt's end reads for the run. */
const RUN_RESULTS: Record<AttemptResult, RunResult> = {
  done: 'done',
  stopped: 'stopped',
  rate_limited: ErrorCode.RateLimited,
  unauthorized: ErrorCode.Unauthorized,
  upstream_failed: ErrorCode.UpstreamFailed,
  keychain_timeout: ErrorCode.KeychainTimeout,
};

/** What Play and Retry say to the agent. */
const PLAY_TEXT = 'Carry on from where you stopped.';
const JOINED_TEXT =
  "You are now in the Repo, in its own folder. Carry on with what the operator asked. Do the work on a new branch, not on the default branch: make one with git switch -c, commit the change (the repo's commit hooks run and must pass), and when the work is done call the open_pull_request tool. The console pushes the branch and opens the pull request at once. If that tool is not in your tool list, the Repo has no Git host the console can open on: say so, and leave the commit on its branch.";
const RETRY_TEXT = 'Your last run ended before it finished. Try again and carry on from where it stopped.';

/** How long a run waits before each automatic retry of a failure that passes on its own; one retry per entry. */
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];
/**
 * With no SDK message for this long, no tool or background task going and nothing asked of the operator, the turn
 * counts as cut off.
 */
const SILENCE_MS = 10 * 60_000;

/** What an automatic retry after a passing failure tells the agent. */
const TRANSIENT_TEXT =
  'Your last turn was cut short by an error between the console and Claude. Continue where you left off.';
/** What the run that carries on after a console restart tells the agent, and the line the Session shows above it. */
const RESTART_TEXT =
  'The console restarted. Continue where you left off. Before you repeat anything that changes state, confirm it did not take effect.';
const RESTART_NOTICE = 'Resumed after the console restarted';

/** The one follow-up a resume gets when the agent ended its turn with cut-off subagents neither resumed nor done. */
function nudgeText(left: CutSubagent[]): string {
  const lines = left.map((one) => `- \`${one.id}\`${one.type ? ` (${one.type})` : ''}: ${one.description}`);
  return [
    'These subagents are still unfinished:',
    ...lines,
    'Resume each with SendMessage by its id; do not start them again.',
  ].join('\n');
}

/** How many times a Round's opening turn that ends with no submit call that passed is reminded of the call. */
const ROUND_REMINDERS = 2;

/** What a Round's agent is told when its turn ended with no submit call that passed. */
const reminderText = (tool: string) =>
  `Nothing was posted: this Round ends only with a ${tool} call that passes the console's check. Call it now with your results. When a call was refused, fix what it said and call again.`;

/** The texts the console sends in the operator's place: a handoff does not count them as the operator's instructions. */
const CARRY_ONS = [
  PLAY_TEXT,
  RETRY_TEXT,
  TRANSIENT_TEXT,
  RESTART_TEXT,
  JOINED_TEXT,
  SWITCHED_TEXT,
  MOVED_TEXT,
  REFUSED_TEXT,
  'These subagents are still unfinished:',
  'Nothing was posted: this Round ends',
];
const isCarryOn = (text: string): boolean => CARRY_ONS.some((one) => text.startsWith(one));

/** A model as the pickers name it, or its id. */
const modelName = (model: string): string => AGENT_MODELS.find((one) => one.id === model)?.name ?? model;

/** Automatic resumes after a limit or a failed sign-in, per Session: at most this many within the window. */
const AUTO_RESUMES = 3;
const AUTO_RESUME_WINDOW_MS = 5 * 60_000;

/**
 * The runs Play and Retry carry on whose turn was cut mid-way, not ended by a failed request: Claude Code may resume
 * such a turn's subagents itself. Undocumented, so the prompt names them as well.
 */
const RESUMES_TURN = new Set([RunOutcome.Stopped, RunOutcome.Paused, RunOutcome.Interrupted]);

/** A Steer that went into the running turn. */
const STEERED: FollowUp = { steered: true, queued: false, id: null, note: null };

/** Why a Steer went to the queue instead (Behavior 4 of `steer-follow-ups`). */
const COMMAND_NOTE = 'Commands wait for the turn to end, so this one is queued.';
/** The line `/clear` leaves between a closed conversation and the next. */
const NEW_SESSION_DIVIDER = 'New session';
const GOAL_NOTE = 'The goal stops the current turn and starts next.';

/** The console's slash commands, as `SessionCommands` runs them. */
export type SessionCommandHandler = {
  /** Runs the command, or answers null for a message that is none of the console's. Throws to refuse it. */
  run: (session: SessionRow, text: string) => Promise<Intercepted | null>;
  /** Refuses, before it waits in the queue, a command the Session's agent cannot take. */
  check: (session: SessionRow, text: string) => void;
};
const WAITING_NOTE = 'The agent waits on you for an Approval or an answer, so this is queued.';
const BETWEEN_NOTE = 'The run is between attempts and has no turn to take it, so this is queued.';
const REFUSED_NOTE = 'The turn did not take it (it was ending, or cannot be steered), so this is queued.';

/** How a run that ended with `result` reads in the tray. */
function outcomeOf(result: RunResult, paused: boolean): RunOutcome {
  switch (result) {
    case 'done':
      return RunOutcome.Done;
    case 'stopped':
      return paused ? RunOutcome.Paused : RunOutcome.Stopped;
    case ErrorCode.RateLimited:
      return RunOutcome.RateLimited;
    case ErrorCode.Unauthorized:
      return RunOutcome.SignedOut;
    default:
      return RunOutcome.Failed;
  }
}

/** Two sets of a run's lines as one, either of which may be absent. */
const joinLines = (one: string | null, two: string | null): string | null =>
  [one, two].filter((lines): lines is string => lines !== null && lines.trim() !== '').join('\n\n') || null;

const firstLine = (text: string, max: number) => (text.trim().split('\n')[0] ?? '').slice(0, max);

/** Runs Sessions through their agents' drivers: one run per Session at a time, Sessions side by side. */
/** Where an agent keeps a Session's conversation: Claude Code's transcript, Codex's thread or Cursor's turns. */
type Conversation = 'claude' | 'codex' | 'cursor';

const storeOf = (agent: Agent): Conversation =>
  agent === Agent.Codex ? 'codex' : agent === Agent.Cursor ? 'cursor' : 'claude';

/** The turns of every store but `own`, in time order. */
const othersOf = (turns: Record<Conversation, Message[]>, own: Conversation): Message[] =>
  (['claude', 'codex', 'cursor'] as const)
    .filter((store) => store !== own)
    .reduce<Message[]>((all, store) => inTimeOrder(turns[store], all), []);

/** A user message another Session's agent sent, unwrapped and marked with that Session. */
function withSender(message: Message): Message {
  const [only] = message.parts;
  if (message.role !== 'user' || message.parts.length !== 1 || only?.kind !== 'text') return message;
  const { from, text } = splitSessionMessage(only.text);
  return from === null ? message : { ...message, parts: [{ kind: 'text', text }], from_session: from };
}

@Injectable()
export class AgentRuntime implements OnModuleDestroy {
  private readonly logger = new Logger('agent');

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(MessageInterceptors) private readonly interceptors: MessageInterceptors,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(TriggersService) private readonly triggers: TriggersService,
    @Inject(SkillMenuService) private readonly skillMenu: SkillMenuService,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
    @Inject(StartupRecovery) recovery: StartupRecovery,
    @Inject(ResumeAtReset) private readonly resumes: ResumeAtReset,
    @Inject(StartupQueue) private readonly startup: StartupQueue,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(HandoffSettings) private readonly handoff: HandoffSettings,
    @Inject(AgentDrivers) private readonly drivers: AgentDrivers,
    @Inject(ConsoleTools) private readonly tools: ConsoleTools,
    @Inject(TextGenerationService) private readonly textGeneration: TextGenerationService,
    @Inject(TurnCheckpoints) private readonly checkpoints: TurnCheckpoints,
    @Inject(RunHost) host: RunHost,
    @Inject(RestartContinuation) private readonly continuation: RestartContinuation,
    @Inject(McpApps) private readonly mcpApps: McpApps,
  ) {
    recovery.register('agent sessions and approvals', () => this.recover());
    host.use({ output: (run, index) => this.output(run, index), watchSilence: (run) => this.watchSilence(run) });
    this.tools.sessionReader = { read: (sessionId, input) => this.readSession(sessionId, input) };
    // A resume at reset is an automatic resume: it counts toward the cap, then carries on as Play does.
    resumes.use(async (sessionId) => {
      if (this.mayResume(sessionId)) await this.resumeRun(sessionId);
    });
    // The conversation goes with its Session, from the Console relay's home and every account folder it was copied to,
    // and so does a resume at the reset waiting for its run.
    sessions.onRemoved(async (id, row, cleared) => {
      for (const driver of this.drivers.all()) driver.dropWarm?.(id);
      this.resumes.cancel(id);
      // The transcripts of the conversations `/clear` closed go too.
      for (const sdkSessionId of [row.sdkSessionId, ...cleared]) {
        if (sdkSessionId === null) continue;
        await this.transcripts.remove(sdkSessionId, [
          this.relay.home,
          ...this.accounts.all().map((account) => account.configDir),
        ]);
      }
    });
    this.slots = new RunSlots(config.jobRunLimit ?? DEFAULT_JOB_RUN_LIMIT);
  }

  /** Places for the runs a job starts; an operator's own message never waits for one. */
  private readonly slots: RunSlots;
  /** Every run's `execute`, until it ends, so a shutdown can wait for them. */
  private readonly executing = new Set<Promise<void>>();
  /** Why new runs are held, as a reclaim holds them; null while runs may start. */
  private held: string | null = null;
  /** Runs whose turn began, each one Turn checkpoint once it ends; a run stopped while it waited for a place has none. */
  private readonly turns = new WeakSet<Run>();
  /** When each Session's run last resumed on its own after a limit or a failed sign-in (epoch ms), for the cap. */
  private readonly autoResumes = new Map<string, number[]>();
  private closing = false;

  /**
   * The daemon is stopping: every run aborts and is waited for, so none writes to the database after it closes. A run
   * cut off this way is left as it is, `working`, and start-up recovery fails it, as for a daemon that was killed.
   */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    // A stop on purpose: the runs it cuts carry on at the next start without counting as a crash (an Update has
    // already recorded itself).
    if (this.runs.all().length > 0) {
      try {
        this.continuation.markPlanned(PlannedRestartReason.Stop);
      } catch (error) {
        this.logger.warn(
          `could not record the planned stop: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    for (const run of this.runs.all()) {
      run.abort.abort();
    }
    await Promise.race([
      Promise.allSettled([...this.executing]),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref()),
    ]);
  }

  /** Who opens a pull request when the agent asks. Set once by the Workspace, which this module does not import. */
  setPullRequestOpener(opener: PullRequestOpener): void {
    this.tools.opener = opener;
  }

  /** Who posts a PR action Session's results when its agent calls the submit tool. Set once by the Workspace. */
  setPrActionTools(tools: PrActionTools): void {
    this.tools.prActionTools = tools;
  }

  /** Who moves an Anonymous Session into a Repo when the agent asks. Set once by the Workspace. */
  setRepoJoiner(joiner: RepoJoiner): void {
    this.tools.joiner = joiner;
  }

  /** Who starts Sessions in several Repos when the agent asks. Set once by the Workspace. */
  setSessionSpawner(spawner: SessionSpawner): void {
    this.tools.spawner = spawner;
  }

  /** Who runs the device tools. Set once by the Devices module. */
  setDeviceTools(tools: DeviceTools): void {
    this.tools.deviceTools = tools;
  }

  /** Who follows Spawned Sessions and messages other Sessions when the agent asks. Set once by the Workspace. */
  setSessionDelegation(delegation: SessionDelegation): void {
    this.tools.delegation = delegation;
  }

  /** Who runs the browser tools. Set once by the Browser module. */
  setBrowserTools(tools: BrowserTools): void {
    this.tools.browserTools = tools;
  }

  /** Who keeps the agent's Feedback reports. Set once by the Feedback module. */
  setFeedback(recorder: FeedbackRecorder): void {
    this.tools.feedback = recorder;
  }

  /** Who runs the New Relic query tool, with the User API key only the daemon holds. Set once by the Monitor module. */
  setNewRelicQuery(query: NewRelicQuery): void {
    this.tools.newRelicQuery = query;
  }

  /** Who runs the setup tools of an Anonymous Session. Set once by the Anonymous tools module. */
  setSetupTools(tools: SetupTools): void {
    this.tools.setupTools = tools;
  }

  /** Who runs the Environment tools. Set once by the Environments module. */
  setEnvironmentTools(tools: EnvironmentAgentTools): void {
    this.tools.environmentTools = tools;
  }

  /** Who runs the process tools. Set once by the Processes module. */
  setProcessTools(tools: ProcessTools): void {
    this.tools.processTools = tools;
  }

  /** Who reads and sets the Environment theme for `read_theme` and `set_theme`. Set once by the Themes module. */
  setThemeTools(tools: ThemeTools): void {
    this.tools.themeTools = tools;
  }

  /** The Session's agent: the one it ran on, or the one its model names before its first run. */
  private agentOfSession(session: SessionRow): Agent {
    return session.agent ?? agentOf(session.model);
  }

  /**
   * The program the Session's next run goes through: the one it keeps while the Console relay (or CLIProxy) can carry
   * its agent there now, else the agent's own (docs/specs/relay-shared-accounts.md).
   */
  private harnessOfSession(session: SessionRow): Harness {
    const agent = this.agentOfSession(session);
    const kept = harnessOf(session.harness, agent);
    return this.carries(kept, agent) ? kept : ownHarness(agent);
  }

  /** Whether `harness` can run `agent`'s models now: its own always; another through CLIProxy or the listening relay. */
  private carries(harness: Harness, agent: Agent): boolean {
    if (harness === ownHarness(agent)) return true;
    if (!harnessesFor(agent).includes(harness)) return false;
    if (this.cliProxy.enabled()) return agent !== Agent.DeepSeek;
    if (!this.relay.listening()) return false;
    return agent !== Agent.Claude || this.relay.available();
  }

  /** The driver of the Session's agent on its program. */
  private driverFor(session: SessionRow): AgentDriver {
    return this.drivers.for(this.harnessOfSession(session), this.agentOfSession(session));
  }

  /** The Session's driver, refused with `invalid_state` when its agent does not support `feature`. */
  private driverWith(session: SessionRow, feature: keyof DriverSupport, what: string): AgentDriver {
    const driver = this.driverFor(session);
    if (!driver.supports[feature]) {
      throw new ApiError(409, ErrorCode.InvalidState, `this Session's agent does not support ${what}`);
    }
    return driver;
  }

  /**
   * Starts an agent process for the Session's next chat message, so the message does not wait for the process to
   * start, where the Session's agent supports it. Needs no run going; a job's run never has one. Best effort: a
   * failure is only logged.
   */
  warm(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    const driver = this.driverWith(session, 'warm', 'the warm start');
    const kind = this.kinds.get(session.kind);
    if (!kind?.acceptsMessages) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} session takes no messages`);
    }
    if (this.runs.get(sessionId)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    driver.warm?.(session, (options) =>
      this.newRun(session, kind, this.accounts.forRun(this.agentOfSession(session), session.model).id, {
        onFinish: null,
        onPart: null,
        options,
        spare: null,
      }),
    );
  }

  /** A run does not survive a restart: its Session fails and its Approvals expire (Behavior 18). */
  private recover(): void {
    const planned = this.continuation.takePlanned();
    // What each cut run was doing: one waiting on the operator does not carry on without them, as t3code's.
    const waited = new Set(
      this.store.db
        .select({ id: sessions.id })
        .from(sessions)
        .where(inArray(sessions.state, [SessionState.WaitingInput, SessionState.WaitingApproval]))
        .all()
        .map((row) => row.id),
    );
    const interrupted = this.store.write((tx, emit) => {
      const rows = tx
        .update(sessions)
        .set({
          state: SessionState.Failed,
          runOutcome: RunOutcome.Interrupted,
          runFinishedAt: new Date().toISOString(),
        })
        .where(inArray(sessions.state, [SessionState.Working, SessionState.WaitingInput, SessionState.WaitingApproval]))
        .returning()
        .all();
      for (const row of rows) {
        // Its working subagents were cut off with it, for Retry to resume.
        const subagents = subagentsOf(row).map((one) =>
          one.status === SubagentStatus.Working
            ? { ...one, status: SubagentStatus.Interrupted, finished_at: row.runFinishedAt }
            : one,
        );
        const runSubagents = subagents.length > 0 ? JSON.stringify(subagents) : null;
        tx.update(sessions).set({ runSubagents }).where(eq(sessions.id, row.id)).run();
        emitSessionUpdated(emit, { ...row, runSubagents });
      }
      return rows;
    });
    this.steps.endInterrupted(
      interrupted.flatMap((row) =>
        row.runStartedAt === null
          ? []
          : [
              {
                sessionId: row.id,
                runStartedAt: row.runStartedAt,
                accountId: row.accountId === null ? null : this.accounts.attributedTo(row.accountId),
              },
            ],
      ),
    );
    this.steps.closeAllOpen(RESTARTED);
    this.approvals.expirePending();
    // Once the daemon is up, each run the restart cut off carries on by itself.
    const cut = interrupted
      .filter((row) => !waited.has(row.id))
      .map((row) => ({ id: row.id, runStartedAt: row.runStartedAt }));
    if (cut.length > 0) {
      this.startup.add('carry on runs the restart cut off', () => this.carryOnAfterRestart(cut, planned !== null));
    }
  }

  /**
   * Carries on each run the restart cut off, as Play does, with the interrupted subagents named, while Auto-switch or
   * Smart usage is on. A Session the operator moved on (a new message, a dismiss), one whose kind takes no messages,
   * and one past `AUTO_RESUMES` restarts within the window stay as they are.
   */
  private async carryOnAfterRestart(
    cut: { id: string; runStartedAt: string | null }[],
    planned: boolean,
  ): Promise<void> {
    for (const { id, runStartedAt } of cut) {
      const session = this.store.db.select().from(sessions).where(eq(sessions.id, id)).get();
      if (
        !session ||
        !this.continuation.enabled(session.repoId) ||
        session.runOutcome !== RunOutcome.Interrupted ||
        session.runStartedAt !== runStartedAt ||
        this.runs.get(id) ||
        !this.kinds.get(session.kind)?.acceptsMessages ||
        // A planned stop (an Update, `ops-console stop`) never counts toward the crash cap.
        (!planned && !this.resumes.mayContinue(id))
      )
        continue;
      const carry = subagentsOf(session).filter((one) => one.status === SubagentStatus.Interrupted);
      try {
        this.send(id, carryOnText(RESTART_TEXT, this.cutOf(id, carry)), this.skillOfRun(session) ?? undefined, {
          carry,
          resumeTurn: true,
          notice: RESTART_NOTICE,
        });
      } catch (error) {
        this.logger.warn(
          `run of session ${id} did not carry on after the restart: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * The operator's Resume on one interrupted subagent: a message that has the agent resume it by its id. The other
   * interrupted subagents stay listed.
   */
  resumeSubagent(sessionId: string, taskId: string): { message_id: string } {
    const session = this.sessions.get(sessionId);
    if (this.runs.get(sessionId)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    const carry = subagentsOf(session).filter((one) => one.status === SubagentStatus.Interrupted);
    const one = carry.find((task) => task.id === taskId);
    if (!one) throw new ApiError(404, ErrorCode.NotFound, 'no interrupted subagent with that id');
    return this.send(sessionId, nudgeText(this.cutOf(sessionId, [one])), undefined, { carry });
  }

  /**
   * Starts a run. The reply streams as `session.output` under the returned message id. A run waiting on an Agent
   * question is still going: the question is answered in its panel, not by a message.
   */
  send(sessionId: string, text: string, picked?: SkillRef, extra: RunOptions = {}): Intercepted {
    const session = this.sessions.get(sessionId);
    const kind = this.kinds.get(session.kind);
    if (!kind?.acceptsMessages) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} session takes no messages`);
    }
    refuseArchived(session, 'messages');
    // The operator's message is never shortened: one the model cannot take with room to work is refused up front.
    if (messageTooLarge(text, this.handoff.windowOf(session.model))) {
      throw new ApiError(
        422,
        ErrorCode.MessageTooLarge,
        `This message is larger than ${modelName(session.model)} can take. Shorten it or pick a model with a larger window.`,
      );
    }
    const intercepted = this.interceptors.handle(session, text);
    if (intercepted !== null) return intercepted;
    // A Repo it tags with &name is opened to the Session like a tick in the Repos menu, in the same Sessions.
    const repoIds =
      extra.spawned ||
      session.prAction !== null ||
      (session.kind !== SessionKind.Repo && session.kind !== SessionKind.Anonymous)
        ? null
        : this.sessions.withRepoMentions(session, text);
    if (repoIds) this.sessions.update(sessionId, { extra_repo_ids: repoIds });
    return { message_id: this.beginMessage(session, text, picked, extra).messageId };
  }

  /**
   * Starts the run for an operator message. A message that names a skill runs that skill alone, with no Trigger lines;
   * any other message runs with its Trigger's lines and skills, read at each turn so a change applies from the next.
   */
  private beginMessage(session: SessionRow, text: string, picked?: SkillRef, extra: RunOptions = {}): Run {
    const named = this.skillMenu.resolve(session, text, picked);
    const sideChat = this.sideChatLines(session);
    if (!named) {
      const { lines, skills } = this.triggers.forSession(session);
      return this.begin(session.id, text, null, null, { lines: joinLines(lines, sideChat), skills, ...extra });
    }
    const run = this.begin(session.id, text, null, null, {
      lines: sideChat,
      skills: named.copies,
      prompt: named.prompt,
      ...extra,
    });
    this.rememberSkill(session.id, text, named, run.createdAt);
    return run;
  }

  /** A side chat's note on the Session it asks beside; null for any other Session (docs/specs/side-chats.md). */
  private sideChatLines(session: SessionRow): string | null {
    if (session.sideChatOf === null) return null;
    try {
      const parent = this.sessions.get(session.sideChatOf);
      return sideChatNote({ id: parent.id, title: parent.title });
    } catch {
      return null;
    }
  }

  /** Keeps which skill a message was sent with: the transcript holds only the prompt the agent got. */
  private rememberSkill(sessionId: string, typed: string, named: ResolvedSkill, createdAt: string): void {
    this.store.write((tx) => {
      tx.insert(messageSkills)
        .values({
          id: crypto.randomUUID(),
          sessionId,
          prompt: named.prompt,
          typed,
          kind: named.ref.kind,
          name: named.ref.name,
          createdAt,
        })
        .run();
    });
  }

  /**
   * Edits the Session's last prompt and runs it again (Behavior 8a): the conversation rewinds to just before it, the
   * files go back from the Turn checkpoint before it on `restoreFiles` (left out, when they can), and the new text
   * runs. Only the last prompt, and only while no run is going. A skill picked in the edit box runs as a sent one does;
   * with none, a leading `/name` names it again (Behavior 21).
   */
  async edit(
    sessionId: string,
    messageId: string,
    text: string,
    picked?: SkillRef,
    restoreFiles?: boolean,
  ): Promise<EditedMessage> {
    const session = this.sessions.get(sessionId);
    // A picked skill that is gone, or a `/ship` with no console skill to take it, is refused before anything rewinds.
    this.skillMenu.resolve(session, text, picked);
    const rewound = await this.rewindTo(session, messageId, restoreFiles, 'edited');
    const run = this.beginMessage(this.sessions.get(sessionId), text, picked);
    return { message_id: run.messageId, ...rewound };
  }

  /**
   * Deletes the Session's last prompt and the agent's reply after it, while no run is going: the conversation rewinds
   * to just before it and the files go back as an edit puts them. No run starts.
   */
  async deletePrompt(sessionId: string, messageId: string, restoreFiles?: boolean): Promise<DeletedPrompt> {
    const session = this.sessions.get(sessionId);
    const rewound = await this.rewindTo(session, messageId, restoreFiles, 'deleted');
    this.dropLastRun(session);
    return rewound;
  }

  /**
   * Edit from here: rewinds the Session's conversation to just before any of its prompts, with the files too when
   * `restoreFiles`. No run starts; the operator gets the prompt back in the composer.
   */
  async rewind(sessionId: string, messageId: string, restoreFiles: boolean): Promise<RewoundMessage> {
    const session = this.sessions.get(sessionId);
    const rewound = await this.rewindTo(session, messageId, restoreFiles, 'rewound');
    this.dropLastRun(session);
    return rewound;
  }

  /**
   * The run of a prompt rewound away goes with it: its failure, its place in the tray and its Play, a resume at the
   * reset, the subagents it cut and the messages held for it. Its history rows stay.
   */
  private dropLastRun(session: SessionRow): void {
    this.sessions.setFailure(session.id, null);
    this.resumes.cancel(session.id);
    this.sessions.clearQueue(session.id);
    this.sessions.write(session.id, {
      runOutcome: null,
      runSubagents: null,
      runLimitSince: null,
      runLimitResetsAt: null,
      ...(session.state === SessionState.Failed ? { state: SessionState.Idle } : {}),
    });
  }

  /**
   * Rewinds the Session to just before the prompt `messageId` (T3 Code's `thread.checkpoint.revert`): refusals first,
   * in the spec's order, then the agent's conversation, then the files from the Turn checkpoint before the prompt.
   * Edit and delete take only the last prompt; Edit from here any of them. With `restoreFiles` left out the files go
   * back only when they can, as T3 Code offers Revert files too only there: the conversation rewinds either way.
   */
  private async rewindTo(
    session: SessionRow,
    messageId: string,
    asked: boolean | undefined,
    verb: 'edited' | 'deleted' | 'rewound',
  ): Promise<RewoundMessage> {
    const kind = this.kinds.get(session.kind);
    if (!kind?.acceptsMessages) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} session takes no messages`);
    }
    if (this.runs.get(session.id)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    const driver = this.driverWith(session, 'edit', 'rewinding its conversation');
    // Codex's thread and the Claude Code transcript cannot go back together (ADR 0014).
    const stores = [session.sdkSessionId, session.codexThreadId, session.cursorSessionId].filter((id) => id !== null);
    if (stores.length > 1) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `a message of a Session that moved to or from Codex or Cursor cannot be ${verb}`,
      );
    }
    // The last turn's checkpoint is saved before anything reads or rewinds the checkpoints.
    await this.checkpoints.settled(session.id);
    const prompts = await this.promptsOf(session);
    const at = prompts.indexOf(messageId);
    if (at < 0) throw new ApiError(404, ErrorCode.NotFound, 'no such message in this session');
    if (verb !== 'rewound' && at !== prompts.length - 1) {
      throw new ApiError(409, ErrorCode.InvalidState, `only the last message can be ${verb}`);
    }
    const restoreFiles =
      asked ?? (this.checkpoints.before(session.id, messageId) !== null && (await this.checkpoints.isolated(session)));
    const target = restoreFiles ? this.checkpoints.before(session.id, messageId) : null;
    if (restoreFiles && target === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'no Turn checkpoint before that message holds the files: rewind without restoring them',
      );
    }
    if (restoreFiles && !(await this.checkpoints.isolated(session))) {
      throw new ApiError(409, ErrorCode.InvalidState, SHARED_FOLDER_MESSAGE);
    }
    try {
      await driver.rewind?.(session, messageId);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const why = error instanceof Error && error.message ? error.message : 'the agent refused';
      throw new ApiError(502, ErrorCode.UpstreamFailed, `the conversation did not rewind: ${why}`);
    }
    const restored = target === null ? null : await this.checkpoints.restore(session, target);
    await this.checkpoints.discard(session, prompts.slice(at));
    return { reverted: restored?.reverted ?? null, unrestored: restored?.unrestored ?? [] };
  }

  /** The ids of the Session's prompts in its agent's conversation store, oldest first. */
  private async promptsOf(session: SessionRow): Promise<string[]> {
    const turns = await this.storeTurns(session, false);
    return turns[storeOf(this.harnessOfSession(session))]
      .filter((message) => message.role === 'user')
      .map((message) => message.id);
  }

  /**
   * Starts a run the console asks for itself, in a Session that takes no operator messages. Throws `session_busy`
   * while the Session's run is going; `finished` settles when the run ends.
   */
  runFor(
    sessionId: string,
    text: string,
    onPart: ((part: Part) => void) | null = null,
    options: RunOptions = {},
  ): { finished: Promise<RunSummary> } {
    let settle: (summary: RunSummary) => void = () => {};
    const finished = new Promise<RunSummary>((resolve) => {
      settle = resolve;
    });
    this.begin(sessionId, text, settle, onPart, options);
    return { finished };
  }

  private begin(
    sessionId: string,
    text: string,
    onFinish: ((summary: RunSummary) => void) | null,
    onPart: ((part: Part) => void) | null = null,
    options: RunOptions = {},
  ): Run {
    const session = this.sessions.get(sessionId);
    const kind = this.kinds.get(session.kind);
    if (!kind) throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} session cannot run`);
    refuseArchived(session, 'messages');
    if (this.runs.get(sessionId)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    if (this.held !== null) throw new ApiError(409, ErrorCode.InvalidState, this.held);
    refuseAboveCeiling(this.policy, session.accessMode, true);
    this.policy.refuseAgent(this.agentOfSession(session));
    // The Session's agent has no account that can take the run: it moves to the agent the switching rules hold first.
    const carrier = this.accounts.carrierFor(this.agentOfSession(session), this.relay.refusedNow(), session.model);
    if (carrier !== null) {
      this.moveSession(sessionId, carrier);
      return this.begin(sessionId, text, onFinish, onPart, options);
    }
    // A spare process `warm` started for the Session serves the message; its run takes the message's fields.
    const spare = onFinish === null ? (this.driverFor(session).takeWarm?.(sessionId) ?? null) : null;
    const made = this.newRun(session, kind, this.accounts.forRun(this.agentOfSession(session), session.model).id, {
      onFinish,
      onPart,
      options,
      spare: spare && { run: spare },
    });
    const run = spare ? Object.assign(spare, made, { warm: spare.warm }) : made;
    this.runs.add(run);
    this.sessions.setFailure(sessionId, null);
    if (options.fresh) {
      this.sessions.write(sessionId, { sdkSessionId: null, codexThreadId: null, cursorSessionId: null });
      // Cursor's turns are the console's own rows, read whatever its session: a new conversation drops them too.
      this.store.write((tx) => tx.delete(cursorTurns).where(eq(cursorTurns.sessionId, sessionId)).run());
    }
    // A side chat's first message names it as a new Session's does, though it may hold its Session's conversation.
    const isFirst =
      (session.title === NEW_SESSION_TITLE &&
        session.sdkSessionId === null &&
        session.codexThreadId === null &&
        session.cursorSessionId === null) ||
      (session.sideChatOf !== null && session.runStartedAt === null && session.title === SIDE_CHAT_TITLE);
    const agent = this.agentOfSession(session);
    const harness = this.harnessOfSession(session);
    const lastHarness =
      session.lastRunAgent === null ? null : (session.lastRunHarness ?? ownHarness(session.lastRunAgent));
    if (session.lastRunAgent !== null && (session.lastRunAgent !== agent || lastHarness !== harness)) {
      run.movedFrom = session.lastRunAgent;
      run.fromHarness = lastHarness;
    }
    run.movedTo = agent;
    run.harness = harness;
    if (isFirst) {
      run.autoTitle = sessionTitle(text) ?? NEW_SESSION_TITLE;
      run.titling = this.titleFromGenerator(sessionId, text, run.autoTitle);
    }
    this.sessions.write(sessionId, {
      state: SessionState.Working,
      title: run.autoTitle ?? session.title,
      lastActiveAt: run.createdAt,
      runStartedAt: run.createdAt,
      runFinishedAt: null,
      runOutcome: null,
      runSubagents: options.carry?.length ? JSON.stringify(options.carry) : null,
      runLimitSince: null,
      runLimitResetsAt: null,
      agent,
      harness,
      // A new message reactivates a settled Session and brings it to the top of Active.
      settledAt: null,
      settledBy: null,
      reopenedAt: null,
      activeOrder: null,
    });
    const executing = this.execute(run, options.prompt ?? text).finally(() => this.executing.delete(executing));
    this.executing.add(executing);
    return run;
  }

  /** A Run for a message in the Session; `spare` is the draft a warm process was started for, whose abort it keeps. */
  private newRun(
    session: SessionRow,
    kind: SessionKindHandler,
    accountId: string,
    input: {
      onFinish: ((summary: RunSummary) => void) | null;
      onPart: ((part: Part) => void) | null;
      options: RunOptions;
      spare: { run: Run } | null;
    },
  ): Run {
    const { onFinish, onPart, options, spare } = input;
    return {
      sessionId: session.id,
      messageId: crypto.randomUUID(),
      accountId,
      accessMode: session.accessMode,
      // Plan mode is for the operator's own messages; a Trigger, a Verification or a PR Round runs as usual.
      interactionMode:
        onFinish === null && (options.purpose ?? RunPurpose.Chat) === RunPurpose.Chat && !options.readOnly
          ? session.interactionMode
          : InteractionMode.Default,
      workingDir: options.cwd ?? kind.workingDir(session),
      lines: options.lines ?? null,
      skills: options.skills ?? [],
      parts: options.notice ? [{ kind: 'step', text: options.notice }] : [],
      growing: null,
      streamingCalls: [],
      outputDirty: new Set(),
      outputTimer: null,
      sdkUuids: new Set(),
      toolRows: new Map(),
      toolAgents: new Map(),
      said: [],
      questions: new Map(),
      waits: 0,
      createdAt: new Date().toISOString(),
      onFinish,
      onPart,
      serverLabel: this.serverLabel,
      abort: spare?.run.abort ?? new AbortController(),
      stopped: false,
      paused: false,
      waitingSince: null,
      sendQueuedAfter: false,
      steerInto: null,
      unreadSteers: [],
      startSteers: [],
      joinedRepo: false,
      spawnCallIds: [],
      renderCallIds: [],
      subagents: new Map((options.carry ?? []).map((one) => [one.id, one])),
      taskOfToolUse: new Map(),
      messageUsage: new Map(),
      limitSince: null,
      retry: null,
      retryPart: null,
      resumeAt: options.resumeAt ?? null,
      resumeTurn: options.resumeTurn ?? false,
      carriesOn: (options.carry?.length ?? 0) > 0,
      movedFrom: null,
      movedTo: this.agentOfSession(session),
      fromHarness: null,
      handedOver: false,
      harness: this.harnessOfSession(session),
      nudged: false,
      reminders: options.round ? ROUND_REMINDERS : 0,
      lastMessageAt: Date.now(),
      background: 0,
      silent: false,
      // A PR action Session works on pull request code: it loads none of that code's settings, hooks or servers.
      projectSettings: options.projectSettings ?? session.prAction === null,
      prAction: session.prAction,
      readOnly: options.readOnly ?? false,
      purpose: options.purpose ?? RunPurpose.Chat,
      failure: null,
      autoTitle: null,
      titling: null,
      fetching: null,
      warm: null,
      nativeCommand: options.nativeCommand ?? null,
      goalControl: null,
    };
  }

  /**
   * Ends the Session's run where it is: the SDK query aborts, its pending Approvals expire, its Agent questions end
   * unanswered, and the Session goes back to `idle`. Refused with `invalid_state` when no run is going. A paused run ends the same way, and its tray entry
   * offers Play.
   */
  stop(sessionId: string, paused = false): void {
    this.sessions.get(sessionId);
    const run = this.runs.get(sessionId);
    if (!run) throw new ApiError(409, ErrorCode.InvalidState, 'the session has no run going');
    // Stopping pauses a Codex goal; Claude Code keeps its goal for the next message (t3code).
    if (run.goalControl !== null && goalOf(this.sessions.get(sessionId).goal)?.status === GoalStatus.Active) {
      void run.goalControl('pause').catch(() => undefined);
    }
    run.stopped = true;
    run.paused = paused;
    run.abort.abort();
    this.approvals.expirePending(sessionId);
  }

  /** The Agent questions the Session's run waits on, oldest first. None once the run ends. */
  questions(sessionId: string): QuestionRequest[] {
    this.sessions.get(sessionId);
    return [...(this.runs.get(sessionId)?.questions.values() ?? [])].map((open) => open.request);
  }

  /**
   * The operator's answers to one Agent question, one per question. A secret answer is kept in the daemon and the agent
   * gets its Secret placeholder.
   */
  answerQuestion(
    sessionId: string,
    requestId: string,
    answers: QuestionAnswers,
    files?: { attachments: AnswerAttachments; folder: string },
  ): void {
    const open = this.openQuestion(sessionId, requestId);
    let checked = checkAnswers(open.request.questions, answers);
    if (files) checked = withAnswerFiles(open.request.questions, checked, files.attachments, files.folder);
    const setup = this.tools.setupTools;
    for (const question of open.request.questions) {
      if (!question.secret) continue;
      if (!setup) throw new ApiError(409, ErrorCode.InvalidState, 'this Session cannot keep a secret');
      checked[question.id] = (checked[question.id] ?? []).map((value) => setup.keepSecret(sessionId, value));
    }
    open.settle(checked);
  }

  /** Ends one Agent question without an answer: the agent is told the operator dismissed it, and carries on. */
  dismissQuestion(sessionId: string, requestId: string): void {
    this.openQuestion(sessionId, requestId).settle(null);
  }

  private openQuestion(sessionId: string, requestId: string): OpenQuestion {
    this.sessions.get(sessionId);
    const open = this.runs.get(sessionId)?.questions.get(requestId);
    if (!open)
      throw new ApiError(404, ErrorCode.NotFound, 'no such question: it was answered, dismissed or its run ended');
    return open;
  }

  /**
   * Queue: adds the message at the end of the Session's queue. With no run going the queue is held, and a new message
   * releases it: the oldest starts now, which is this one when the queue was empty.
   */
  queue(sessionId: string, text: string): FollowUp {
    const session = this.takingMessages(this.sessions.get(sessionId));
    this.commands?.check(session, text);
    const message = this.sessions.enqueue(sessionId, text);
    if (!this.runs.get(sessionId)) this.releaseQueued(sessionId);
    const waits = this.sessions.queuedFor(sessionId).some((one) => one.id === message.id);
    return { steered: false, queued: waits, id: waits ? message.id : null, note: null };
  }

  /**
   * Steer: puts the message into the turn the Session's run is on, or queues it with why when the turn cannot take it.
   * With no run going it is a Queue.
   */
  async steer(sessionId: string, text: string): Promise<FollowUp> {
    const session = this.takingMessages(this.sessions.get(sessionId));
    const run = this.runs.get(sessionId);
    if (!run) return this.queue(sessionId, text);
    this.commands?.check(session, text);
    // A goal command is the one command that does not wait for the turn (t3code `composer.md` "Goals").
    const goal = parseGoalCommand(text);
    const current = goalOf(session.goal);
    if (goal !== null) {
      const working = current?.status === GoalStatus.Active;
      const interrupts =
        goal.type === 'set' ||
        goal.type === 'resume' ||
        ((goal.type === 'clear' || goal.type === 'pause') && working && run.goalControl === null);
      if (run.goalControl !== null && (goal.type === 'clear' || goal.type === 'pause' || goal.type === 'show')) {
        await run.goalControl(goal.type);
        return { steered: false, queued: false, id: null, note: null };
      }
      if (interrupts) {
        const queued = this.sessions.enqueue(sessionId, text, 'front');
        run.sendQueuedAfter = true;
        this.stop(sessionId);
        return { steered: false, queued: true, id: queued.id, note: GOAL_NOTE };
      }
    }
    const note = await this.steerRun(session, run, text);
    if (note === null) return STEERED;
    return { steered: false, queued: true, id: this.sessions.enqueue(sessionId, text).id, note };
  }

  /** Changes a Queued message's text; it keeps its place. */
  editQueued(sessionId: string, messageId: string, text: string): QueuedMessage {
    this.sessions.get(sessionId);
    return this.sessions.editQueued(sessionId, messageId, text);
  }

  /** Moves a Queued message before another, or to the end. */
  moveQueued(sessionId: string, messageId: string, beforeId: string | null): void {
    this.sessions.get(sessionId);
    this.sessions.moveQueued(sessionId, messageId, beforeId);
  }

  /** Remove: the message leaves the queue and is not sent. One already gone is no error. */
  removeQueued(sessionId: string, messageId: string): void {
    this.sessions.get(sessionId);
    this.sessions.dequeue(sessionId, messageId);
  }

  /**
   * Send now on one Queued message: with a run going it is steered into the turn, and goes back to the front of the
   * queue when the turn cannot take it; with none it starts, and the rest of the queue follows it.
   */
  async sendQueuedNow(sessionId: string, messageId: string): Promise<FollowUp> {
    const session = this.sessions.get(sessionId);
    // Out of the queue before anything waits, so the end of the run cannot send it too.
    const message = this.sessions.dequeue(sessionId, messageId);
    if (message === null) throw new ApiError(404, ErrorCode.NotFound, 'that message is no longer queued');
    const run = this.runs.get(sessionId);
    if (!run) {
      try {
        await this.sendOperator(sessionId, message.text);
      } catch (error) {
        this.sessions.enqueue(sessionId, message.text, 'front');
        throw error;
      }
      return { steered: false, queued: false, id: null, note: null };
    }
    const note = await this.steerRun(session, run, message.text);
    if (note === null) return STEERED;
    return { steered: false, queued: true, id: this.sessions.enqueue(sessionId, message.text, 'front').id, note };
  }

  /** Resume on a held queue: the oldest Queued message starts. Nothing happens while a run goes. */
  resumeQueue(sessionId: string): void {
    this.sessions.get(sessionId);
    if (!this.runs.get(sessionId)) this.releaseQueued(sessionId);
  }

  /**
   * Puts `text` into the run's turn; null when it went in, else why it did not. A `restart` driver's run stops, and the
   * message goes first in the queue for the run after it.
   */
  private async steerRun(session: SessionRow, run: Run, text: string): Promise<string | null> {
    if (/^\s*[/$][A-Za-z0-9:-]+/.test(text)) return COMMAND_NOTE;
    if (run.waits > 0 || run.questions.size > 0) return WAITING_NOTE;
    if (this.driverFor(session).supports.steer === 'restart') {
      this.sessions.enqueue(session.id, text, 'front');
      run.sendQueuedAfter = true;
      this.stop(session.id);
      return null;
    }
    if (run.steerInto === null) {
      // A run still starting has a turn to come: the steer waits for it.
      if (run.startSteers === null) return BETWEEN_NOTE;
      run.startSteers.push(text);
    } else {
      const notes = this.mcpApps.pendingNotes(session.id);
      if (!(await run.steerInto(notes === null ? text : `${notes.text}\n\n${text}`))) return REFUSED_NOTE;
      notes?.delivered();
    }
    run.parts.push({ kind: 'steer', text });
    this.output(run, run.parts.length - 1);
    return null;
  }

  /** The Session, once it is sure the Session's kind takes messages. */
  private takingMessages(session: SessionRow): SessionRow {
    if (!this.kinds.get(session.kind)?.acceptsMessages) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} session takes no messages`);
    }
    return session;
  }

  /** Takes the oldest Queued message out and starts the run it asks for; one that cannot start goes back in front. */
  private releaseQueued(sessionId: string): void {
    const oldest = this.sessions.queuedFor(sessionId)[0];
    if (!oldest) return;
    this.sessions.dequeue(sessionId, oldest.id);
    void this.sendOperator(sessionId, oldest.text).catch((error: unknown) => {
      this.logger.error(
        `queued message of session ${sessionId} did not start: ${error instanceof Error ? error.message : String(error)}`,
      );
      // A command the Session's agent refuses does not go back to wait again: its reason is the Session's failure.
      if (error instanceof ApiError && error.status < 500 && error.code !== ErrorCode.SessionBusy) {
        this.sessions.setFailure(sessionId, error.message);
        try {
          this.sessions.write(sessionId, { state: SessionState.Failed });
        } catch {
          // Deleted meanwhile.
        }
        return;
      }
      try {
        this.sessions.enqueue(sessionId, oldest.text, 'front');
      } catch {
        // Deleted meanwhile.
      }
    });
  }

  /** The console's slash commands (`/goal`, `/compact`, `/clear`); set once by `SessionCommands`. */
  /** Called once each run has ended and its Session row is written: compaction and prompt suggestions follow it. */
  private readonly ended: ((session: SessionRow, done: boolean, run: Run) => void)[] = [];

  afterRuns(listener: (session: SessionRow, done: boolean, run: Run) => void): void {
    this.ended.push(listener);
  }

  private commands: SessionCommandHandler | null = null;

  useCommands(handler: SessionCommandHandler): void {
    this.commands = handler;
  }

  /**
   * An operator's message: the console's own slash command when it is one, else a run (`send`). Refusals of a command
   * the Session's agent cannot take are thrown before anything changes.
   */
  async sendOperator(sessionId: string, text: string, picked?: SkillRef): Promise<Intercepted> {
    const session = this.sessions.get(sessionId);
    const handled = this.commands === null ? null : await this.commands.run(session, text);
    return handled ?? this.send(sessionId, text, picked);
  }

  /**
   * Starts the run again from the conversation as it stands, for Play on a paused or stopped run and Retry on one that
   * failed. Refused while a run is going. A Session that takes no messages runs its last failed job again instead.
   */
  async resumeRun(sessionId: string): Promise<{ message_id: string }> {
    const session = this.sessions.get(sessionId);
    if (this.runs.get(sessionId)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    // A kind that takes no messages, such as a pull request review, runs its last job again its own way.
    const again = this.kinds.retryOf(session.kind);
    if (again && !this.kinds.get(session.kind)?.acceptsMessages) {
      await again(session);
      return { message_id: crypto.randomUUID() };
    }
    const retry = session.runOutcome !== RunOutcome.Paused && session.runOutcome !== RunOutcome.Stopped;
    // A dismissed run leaves its cut subagents behind.
    const carry =
      session.runOutcome === null
        ? []
        : subagentsOf(session).filter((one) => one.status === SubagentStatus.Interrupted);
    const text = carryOnText(retry ? RETRY_TEXT : PLAY_TEXT, this.cutOf(sessionId, carry));
    // A run that began with a skill goes on with it (Behavior 21).
    const had = this.skillOfRun(session);
    const resumeTurn = session.runOutcome !== null && RESUMES_TURN.has(session.runOutcome);
    return this.send(sessionId, text, had ?? undefined, { carry, resumeTurn });
  }

  /** The cut-off subagents as the prompt names them, each with the last step it took. */
  private cutOf(sessionId: string, subagents: Subagent[]): CutSubagent[] {
    if (subagents.length === 0) return [];
    const last = this.steps.lastSteps(
      sessionId,
      subagents.map((one) => one.id),
    );
    return subagents.map((one) => {
      const step = last.get(one.id);
      return { id: one.id, type: one.type, description: one.description, lastStep: step ? activityOf(step) : null };
    });
  }

  /** Ends the run's working subagents as interrupted and returns every interrupted one, for the resume's prompt. */
  private interruptSubagents(run: Run): CutSubagent[] {
    const finishedAt = new Date().toISOString();
    for (const task of run.subagents.values()) {
      if (task.status !== SubagentStatus.Working) continue;
      task.status = SubagentStatus.Interrupted;
      task.finished_at = finishedAt;
      this.steps.agentEnded(run, task);
    }
    this.sessions.write(run.sessionId, { runSubagents: JSON.stringify([...run.subagents.values()]) });
    return this.cutOf(
      run.sessionId,
      [...run.subagents.values()].filter((one) => one.status === SubagentStatus.Interrupted),
    );
  }

  /** Counts an automatic resume of the Session's run; false once it had `AUTO_RESUMES` within the window. */
  private mayResume(sessionId: string): boolean {
    const now = Date.now();
    const recent = (this.autoResumes.get(sessionId) ?? []).filter((at) => now - at < AUTO_RESUME_WINDOW_MS);
    const allowed = recent.length < AUTO_RESUMES;
    this.autoResumes.set(sessionId, allowed ? [...recent, now] : recent);
    return allowed;
  }

  /** The skill the Session's last run was sent with, if any. */
  private skillOfRun(session: SessionRow): SkillRef | null {
    if (session.runStartedAt === null) return null;
    const row = this.store.db
      .select({ kind: messageSkills.kind, name: messageSkills.name })
      .from(messageSkills)
      .where(and(eq(messageSkills.sessionId, session.id), eq(messageSkills.createdAt, session.runStartedAt)))
      .get();
    return row ? { kind: row.kind as SkillRef['kind'], name: row.name } : null;
  }

  /** Refuses every new run with `reason` until called with null. */
  holdRuns(reason: string | null): void {
    this.held = reason;
  }

  /** True while the Session's run is going. */
  busy(sessionId: string): boolean {
    return this.runs.get(sessionId) !== undefined;
  }

  /** The transcript, oldest first, with the in-flight message last while a run streams. */
  async messages(sessionId: string): Promise<Message[]> {
    return [...this.clearedMessages(sessionId), ...(await this.currentMessages(sessionId))].map(withSender);
  }

  /** What a subagent of the Session's Claude Code conversation said and did; 404 when it left no transcript. */
  async subagentMessages(sessionId: string, agentId: string): Promise<Message[]> {
    const session = this.sessions.get(sessionId);
    const said =
      session.sdkSessionId === null
        ? null
        : await this.transcripts.subagentMessages(
            session.sdkSessionId,
            await this.transcriptDir(session.sdkSessionId, session.accountId),
            agentId,
            this.serverLabel,
          );
    if (said === null) throw new ApiError(404, ErrorCode.NotFound, 'no transcript for that subagent');
    return said;
  }

  /** The conversations `/clear` closed, oldest first, each followed by its New session line. */
  private clearedMessages(sessionId: string): Message[] {
    const rows = this.store.db
      .select()
      .from(clearedConversations)
      .where(eq(clearedConversations.sessionId, sessionId))
      .orderBy(asc(clearedConversations.clearedAt))
      .all();
    return rows.flatMap((row): Message[] => {
      const kept = z.array(messageSchema).safeParse(JSON.parse(row.messages));
      return [
        ...(kept.success ? kept.data : []),
        {
          id: `cleared-${row.id}`,
          role: 'agent',
          status: 'done',
          parts: [{ kind: 'divider', text: NEW_SESSION_DIVIDER }],
          created_at: row.clearedAt,
        },
      ];
    });
  }

  /**
   * `/clear`: the next message starts a fresh agent conversation in the same Session. What was said stays on the page
   * above a New session line; the goal goes, and no handoff carries the old conversation over.
   */
  async clear(sessionId: string): Promise<void> {
    const session = this.takingMessages(this.sessions.get(sessionId));
    refuseArchived(session, 'messages');
    if (this.runs.get(sessionId)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    const said = await this.currentMessages(sessionId);
    if (said.length === 0) return;
    for (const driver of this.drivers.all()) driver.dropWarm?.(sessionId);
    this.store.write((tx) => {
      tx.insert(clearedConversations)
        .values({
          id: crypto.randomUUID(),
          sessionId,
          messages: JSON.stringify(said),
          sdkSessionId: session.sdkSessionId,
          codexThreadId: session.codexThreadId,
          clearedAt: new Date().toISOString(),
        })
        .run();
      tx.delete(cursorTurns).where(eq(cursorTurns.sessionId, sessionId)).run();
    });
    this.sessions.write(sessionId, {
      sdkSessionId: null,
      codexThreadId: null,
      cursorSessionId: null,
      goal: null,
      contextTokens: null,
      lastRunAgent: null,
      lastRunHarness: null,
      runOutcome: null,
      runSubagents: null,
    });
  }

  /**
   * Restart agent session: the Session's next message starts a new agent process, so it picks up skills, plugins and
   * MCP servers changed since. The conversation goes on.
   */
  restartAgent(sessionId: string): void {
    this.takingMessages(this.sessions.get(sessionId));
    if (this.runs.get(sessionId)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    for (const driver of this.drivers.all()) driver.dropWarm?.(sessionId);
  }

  /** Closes the Session's spare agent processes: the next message starts one with the options it needs then. */
  dropSpares(sessionId: string): void {
    for (const driver of this.drivers.all()) driver.dropWarm?.(sessionId);
  }

  /** The Session's conversation since its last `/clear`, with the streaming reply last. */
  private async currentMessages(sessionId: string): Promise<Message[]> {
    const session = this.sessions.get(sessionId);
    const run = this.runs.get(sessionId);
    // A Session that moved between Codex and the other agents has turns in both stores, shown in time order.
    const turns = await this.storeTurns(session, run !== undefined);
    const own = storeOf(this.harnessOfSession(session));
    let messages = this.withSkills(sessionId, inTimeOrder(turns[own], othersOf(turns, own)));
    const last = messages.at(-1);
    if (!run && session.state === SessionState.Failed && last?.role === 'agent') {
      messages = [...messages.slice(0, -1), { ...last, status: 'failed' }];
    }
    if (run) {
      messages = [
        ...messages,
        {
          id: run.messageId,
          role: 'agent',
          status: 'streaming',
          parts: [...run.parts],
          created_at: run.createdAt,
        },
      ];
    }
    // An MCP App captured under a tool call is drawn after the call's step.
    return withMcpApps(messages, this.mcpApps.byCall(sessionId));
  }

  /**
   * The Session's turns in each store: the Claude Code transcript Claude Code and the harness agents share, the Codex
   * thread and the Cursor turns. `running` is whether the Session's run is going.
   */
  private async storeTurns(session: SessionRow, running: boolean): Promise<Record<Conversation, Message[]>> {
    const kind = this.kinds.get(session.kind);
    const onCodex = this.harnessOfSession(session) === Agent.Codex;
    const onClaudeCode = this.harnessOfSession(session) === Agent.Claude;
    const cursorDriver = this.drivers.of(Agent.Cursor);
    // Cursor's turns are the console's own rows: a rewind drops the Cursor session but keeps the turns before it.
    const cursor = cursorDriver.messages ? await cursorDriver.messages(session, running) : [];
    const codexDriver = this.drivers.of(Agent.Codex);
    const codex =
      session.codexThreadId !== null && codexDriver.messages
        ? await codexDriver.messages(session, onCodex && running)
        : [];
    const run = this.runs.get(session.id);
    const claude =
      session.sdkSessionId !== null && kind
        ? await this.transcripts.messages(
            session.sdkSessionId,
            kind.workingDir(session),
            await this.transcriptDir(session.sdkSessionId, session.accountId),
            onClaudeCode ? run?.sdkUuids : undefined,
            this.serverLabel,
          )
        : [];
    return {
      claude: claude.map(withoutHandoff),
      codex: codex.map(withoutHandoff),
      cursor: cursor.map(withoutHandoff),
    };
  }

  /**
   * The folder of the Session's Claude Code transcript: its account's run folder while that account runs on Claude
   * Code; after a Codex run, the newest copy among the home and the Claude accounts' folders.
   */
  private async transcriptDir(sdkSessionId: string, accountId: string | null): Promise<string> {
    const account = accountId === null ? null : this.accounts.find(accountId);
    if (account !== null && runsOnClaudeCode(account.agent)) return this.relay.runDir(account.id);
    let newest = { dir: this.relay.home, at: (await this.transcripts.modifiedAt(sdkSessionId, this.relay.home)) ?? -1 };
    for (const { configDir } of this.accounts.all()) {
      const at = await this.transcripts.modifiedAt(sdkSessionId, configDir);
      if (at !== null && at > newest.at) newest = { dir: configDir, at };
    }
    return newest.dir;
  }

  /**
   * Shows a skill message as the operator typed it, with its skill, in place of the prompt the agent got. The
   * transcript's messages are shared between reads, so a changed message is a copy.
   */
  private withSkills(sessionId: string, messages: Message[]): Message[] {
    const pool = this.store.db
      .select()
      .from(messageSkills)
      .where(eq(messageSkills.sessionId, sessionId))
      .orderBy(asc(messageSkills.createdAt))
      .all();
    return messages.map((message) => {
      if (message.role !== 'user') return message;
      const first = message.parts[0];
      const at = first?.kind === 'text' ? pool.findIndex((row) => row.prompt === first.text) : -1;
      const row = at < 0 ? undefined : pool.splice(at, 1)[0];
      if (!row) return { ...message, skill: null };
      return {
        ...message,
        parts: [{ kind: 'text', text: row.typed }],
        skill: { kind: row.kind as SkillRef['kind'], name: row.name },
      };
    });
  }

  /** Runs a job's run once a place is free; any other run starts at once. */
  private async execute(run: Run, text: string): Promise<void> {
    if (run.onFinish === null) return this.executeNow(run, text);
    let release: () => void;
    try {
      release = await this.slots.acquire(run.abort.signal, (ahead) => this.noteWaiting(run, ahead));
    } catch {
      // Stopped, or the daemon is stopping, while it waited.
      return this.finish(run, 'stopped');
    }
    try {
      await this.executeNow(run, text);
    } finally {
      release();
    }
  }

  /** Says in the run's steps that it waits for a place, so the page shows why nothing happens yet. */
  private noteWaiting(run: Run, ahead: number): void {
    const text = `Waiting for a free place: ${ahead} job run${ahead === 1 ? '' : 's'} ahead`;
    run.parts.push({ kind: 'step', text });
    this.output(run, run.parts.length - 1);
  }

  private async executeNow(run: Run, text: string): Promise<void> {
    // The turn before has its checkpoint saved, and a first turn the folder before it, before this turn changes a file.
    await this.checkpoints.settled(run.sessionId);
    await this.checkpoints
      .beforeTurn(this.sessions.get(run.sessionId), run.workingDir)
      .then(() => this.turns.add(run))
      .catch(() => undefined);
    let result: RunResult;
    // Every account was used up: the run resumes on its own at the first reset (Resume at reset).
    let allUsedUp = false;
    const delays = this.config.retryDelaysMs ?? RETRY_DELAYS_MS;
    let retries = 0;
    try {
      let account = this.accounts.get(run.accountId);
      // The accounts this run went on, so a limit moves it to one it has not tried (Behavior 26).
      const tried = new Set<string>();
      // What the Session's MCP Apps told the agent since its last message goes before the prompt.
      let prompt = this.mcpApps.withNotes(
        run.sessionId,
        run.movedFrom === null ? text : await this.moveIn(run, run.movedFrom, run.fromHarness ?? run.harness, text),
      );
      let relayFellBack = false;
      for (;;) {
        tried.add(account.id);
        let thrown = false;
        try {
          // The agent the attempt goes on is the Session's last run's from here; a run that never reached it keeps the
          // move for the next run.
          const last = this.sessions.get(run.sessionId);
          if (last.lastRunAgent !== run.movedTo || last.lastRunHarness !== run.harness) {
            this.sessions.write(run.sessionId, { lastRunAgent: run.movedTo, lastRunHarness: run.harness });
          }
          result = RUN_RESULTS[await this.driverFor(this.sessions.get(run.sessionId)).attempt(run, prompt, account)];
        } catch (error) {
          if (run.stopped || this.closing) return this.finish(run, 'stopped');
          if (!this.transient(run, true) || retries >= delays.length) throw error;
          thrown = true;
          result = ErrorCode.UpstreamFailed;
          if (!run.silent) run.error = { message: error instanceof Error ? error.message : String(error), code: null };
        }
        // Anthropic refused every account through the Console relay: the run starts again in its account's own folder.
        const fellBack = this.relay.takeFallback(run.sessionId);
        if (fellBack !== null && !relayFellBack) {
          relayFellBack = true;
          run.parts.push({
            kind: 'step',
            text: `No Claude account works through the Console relay now (last: ${fellBack.label}: ${fellBack.reason}). Using that account's own folder until the relay is tried again; integrations there need their own sign-in.`,
          });
          this.output(run, run.parts.length - 1);
          run.resumeAt = null;
          run.resumeTurn = false;
          prompt = carryOnText(SWITCHED_TEXT, this.interruptSubagents(run), true);
          continue;
        }
        // A failure that passes on its own (an overloaded or failing API, a broken connection, a crashed or silent
        // Claude Code) is tried again on the same conversation after a wait, up to `delays.length` times.
        if (result === ErrorCode.UpstreamFailed && (thrown || this.transient(run, false)) && retries < delays.length) {
          const delay = delays[retries] ?? 0;
          retries++;
          if (!this.mayResume(run.sessionId)) {
            run.failure = `The console retried this run ${AUTO_RESUMES} times in ${AUTO_RESUME_WINDOW_MS / 60_000} minutes and stopped there. Retry carries on.`;
            break;
          }
          if (!(await this.backoff(run, retries, delays.length, delay))) return this.finish(run, 'stopped');
          run.resumeAt = null;
          run.resumeTurn = false;
          prompt = carryOnText(TRANSIENT_TEXT, this.interruptSubagents(run), true);
          continue;
        }
        // A resume whose turn ended with cut-off subagents neither resumed nor done gets one follow-up.
        if (result === 'done' && !run.nudged && run.carriesOn) {
          const left = [...run.subagents.values()].filter((one) => one.status === SubagentStatus.Interrupted);
          if (left.length > 0) {
            run.nudged = true;
            prompt = nudgeText(this.cutOf(run.sessionId, left));
            continue;
          }
        }
        // A Round's opening turn that ended with no submit call that passed is reminded of the call.
        if (
          result === 'done' &&
          run.reminders > 0 &&
          run.prAction !== null &&
          this.sessions.get(run.sessionId).prActionSubmittedAt === null
        ) {
          run.reminders--;
          run.resumeAt = null;
          run.resumeTurn = false;
          prompt = reminderText(PR_ACTION_TOOLS[run.prAction]);
          continue;
        }
        // A run rejected for a limit resumes on the next account of its agent with room (Behavior 26); with none left it
        // moves to the best account of another agent (docs/specs/cross-agent-sessions.md). One whose Claude sign-in no
        // longer works resumes on the next signed-in account (Behavior 26a). Through CLIProxy a Claude Code limit or
        // refused key is CLIProxy's to handle: no account switch, no account signed out.
        const agent = this.agentOfSession(this.sessions.get(run.sessionId));
        const model = this.sessions.get(run.sessionId).model;
        // Through CLIProxy every agent's limit and refused key is CLIProxy's to handle.
        const proxied = this.cliProxy.enabled();
        let next = proxied
          ? null
          : result === ErrorCode.RateLimited
            ? await this.accounts.switchAfterRejection(tried, agent, model)
            : result === ErrorCode.Unauthorized && agent === Agent.Claude
              ? this.accounts.signInFailed(account.id, model)
              : null;
        const limited = result === ErrorCode.RateLimited && !proxied;
        // Every account of the agent refused (a harness agent's, by its provider through the relay) or signed out (a
        // Codex or Cursor run): no account of the agent can carry the run, so another agent's does, as on a limit.
        const refusedAll =
          !proxied &&
          next === null &&
          ((result === ErrorCode.UpstreamFailed &&
            HARNESS_AGENTS.includes(agent) &&
            !this.accounts.anyUsable(this.relay.refusedNow(), agent, model)) ||
            (result === ErrorCode.Unauthorized &&
              agent !== Agent.Claude &&
              !this.accounts.anyUsable(new Set([...tried, ...this.relay.refusedNow()]), agent, model)));
        if ((limited || refusedAll) && next === null) {
          next = await this.accounts.switchAcross(new Set([...tried, ...this.relay.refusedNow()]), agent);
        }
        if (limited && next === null && agent === Agent.Claude) {
          this.noteEarliestReset(run);
          allUsedUp = this.accounts.switching();
        }
        if (next === null || tried.has(next.id)) break;
        if (!this.mayResume(run.sessionId)) {
          run.failure = `The console moved this run to another account ${AUTO_RESUMES} times in ${AUTO_RESUME_WINDOW_MS / 60_000} minutes and stopped there. Retry carries on.`;
          break;
        }
        account = next;
        run.accountId = next.id;
        // The next try goes on from the transcript as the cut one left it, and ended on a failed request.
        run.resumeAt = null;
        run.resumeTurn = false;
        run.carriesOn = true;
        if (next.agent === agent) {
          prompt = carryOnText(SWITCHED_TEXT, this.interruptSubagents(run), true);
        } else {
          const fromHarness = run.harness;
          this.moveSession(run.sessionId, next);
          run.movedTo = next.agent;
          run.harness = this.harnessOfSession(this.sessions.get(run.sessionId));
          // Another program's store cannot resume this one's subagents by id.
          const cut = this.interruptSubagents(run);
          const carry = carryOnText(limited ? MOVED_TEXT : REFUSED_TEXT, fromHarness === run.harness ? cut : [], true);
          prompt = await this.moveIn(run, agent, fromHarness, carry);
        }
      }
    } catch (error) {
      if (run.stopped || this.closing) return this.finish(run, 'stopped');
      this.logger.error(
        `run of session ${run.sessionId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (error instanceof KeychainTimeout) run.failure = error.message;
      result = error instanceof KeychainTimeout ? ErrorCode.KeychainTimeout : ErrorCode.UpstreamFailed;
      // The watchdog's cut keeps its own words; the abort it caused says nothing useful.
      if (!run.silent) {
        run.error = {
          message: error instanceof Error ? error.message : String(error),
          code: result === ErrorCode.KeychainTimeout ? result : null,
        };
      }
    }
    this.finish(run, result);
    if (allUsedUp && result === ErrorCode.RateLimited && !this.closing)
      this.resumes.arm(this.sessions.get(run.sessionId));
  }

  /** What a step shows for an MCP server that is a Connection: its name and Access Level. */
  private readonly serverLabel = (server: string): string | null => this.reachable.label(server);

  /**
   * The attempt failed in a way that passes on its own: the silence watchdog cut it, Claude Code's process died
   * (`thrown`, with no error the console can name), or the API was overloaded, failing or out of reach. A failure the
   * console already explained (the Keychain, the Session folder, the Skills) is not.
   */
  private transient(run: Run, thrown: boolean): boolean {
    if (run.silent) return true;
    if (run.failure !== null) return false;
    const found = run.error ? classOf(run.error) : null;
    if (found === null) return thrown;
    return (
      found.retryable === true &&
      (found.failureClass === FailureClass.ProviderError || found.failureClass === FailureClass.TransportError)
    );
  }

  /**
   * Waits `ms` before automatic retry `attempt` of `of`, saying so on the run; false when the operator stopped the run
   * meanwhile. A turn the watchdog cut aborted the run's controller, so the next try gets a new one.
   */
  private async backoff(run: Run, attempt: number, of: number, ms: number): Promise<boolean> {
    if (run.abort.signal.aborted) run.abort = new AbortController();
    run.silent = false;
    run.failure = null;
    const part: Part = { kind: 'step', text: `Retrying ${attempt}/${of} in ${Math.ceil(ms / 1000)}s` };
    run.retry = { attempt, max_retries: of, retry_at: new Date(Date.now() + ms).toISOString() };
    if (run.retryPart === null) run.retryPart = run.parts.push(part) - 1;
    else run.parts[run.retryPart] = part;
    this.output(run, run.retryPart);
    const signal = run.abort.signal;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    run.retry = null;
    run.retryPart = null;
    return !run.stopped && !this.closing;
  }

  /**
   * The silence watchdog: no SDK message for `SILENCE_MS` while no tool or background task runs and nothing waits on
   * the operator cuts the turn, which then ends as a transport error for the retry. Returns the stop for when the
   * attempt ends.
   */
  private watchSilence(run: Run): () => void {
    const silence = this.config.silenceMs ?? SILENCE_MS;
    const timer = setInterval(
      () => {
        if (Date.now() - run.lastMessageAt < silence || run.waits > 0 || run.questions.size > 0 || run.background > 0) {
          return;
        }
        if (this.steps.hasOpen(run)) return;
        this.logger.warn(
          `run of session ${run.sessionId} heard nothing for ${Math.round(silence / 1000)} s; cutting it`,
        );
        run.silent = true;
        run.error = { message: 'no message from Claude Code', code: FailureClass.TransportError };
        run.abort.abort();
      },
      Math.min(60_000, Math.max(10, silence / 4)),
    );
    timer.unref();
    return () => clearInterval(timer);
  }

  /** Every account is used up: the run waits on whichever has room first. */
  /**
   * Moves the Session to `agent` for the rest of its run and after: the operator's default model when it is the
   * agent's, else the agent's first; the effort stays when the model takes it, else High, else its highest.
   */
  private moveSession(sessionId: string, account: AccountRow): void {
    const { agent } = account;
    const session = this.sessions.get(sessionId);
    const model = this.accounts.modelFor(agent, this.sessions.defaultsModel(), account.plan);
    const efforts =
      modelsOf(agent).find((one) => one.id === model)?.efforts ?? AGENT_EFFORTS[agent] ?? Object.values(Effort);
    const effort = efforts.includes(session.effort)
      ? session.effort
      : efforts.includes(Effort.High)
        ? Effort.High
        : (efforts.at(-1) ?? session.effort);
    // The Session keeps its program, and so its conversation, wherever the relay can carry the new agent there. One that
    // has not run yet and was given none starts on the new agent's own.
    const kept = session.harness === null ? null : this.harnessOfSession(session);
    const harness = kept !== null && this.carries(kept, agent) ? kept : ownHarness(agent);
    this.sessions.write(sessionId, { agent, model, effort, harness });
  }

  /**
   * The prompt of a run's first attempt on the agent the Session moved to from `from`: the move as a step, and when
   * the move crosses between stores (Claude Code's transcript, Codex's thread, Cursor's turns), the turns the new
   * agent's store has not seen before `prompt`.
   */
  private async moveIn(run: Run, from: Agent, fromHarness: Harness, prompt: string): Promise<string> {
    const session = this.sessions.get(run.sessionId);
    const to = this.agentOfSession(session);
    const harness = run.harness;
    const on = harness === ownHarness(to) ? '' : ` (on ${AGENT_NAME[harness]})`;
    const step: Part & { kind: 'step' } = {
      kind: 'step',
      text:
        from === to
          ? `Moved from ${AGENT_NAME[fromHarness]} to ${AGENT_NAME[harness]}`
          : `Moved from ${AGENT_NAME[from]} to ${AGENT_NAME[to]}${on}`,
    };
    const index = run.parts.push(step) - 1;
    // The same program keeps its conversation: nothing to hand over (docs/specs/relay-shared-accounts.md).
    if (storeOf(fromHarness) === storeOf(harness)) {
      this.output(run, index);
      return prompt;
    }
    const own = storeOf(harness);
    const turns = await this.storeTurns(session, false);
    const unseen = unseenTurns(turns[own], othersOf(turns, own));
    const budget = handoffBudget({
      cap: this.handoff.cap(),
      window: this.handoff.windowOf(session.model),
      used: this.sessions.contextOf(session, harness),
      message: prompt,
    });
    const built = buildHandoff(
      from === to ? fromHarness : from,
      from === to ? harness : to,
      this.itemsOf(turns, unseen),
      budget,
    );
    if (built !== null) run.handedOver = true;
    if (built !== null && built.left > 0) step.tip = `Handed over ${built.handed} items, left out ${built.left}`;
    this.output(run, index);
    return built === null ? prompt : `${built.text}\n\n${prompt}`;
  }

  /** `messages` as handoff and `read_session` items, each named by the program whose store holds it. */
  private itemsOf(turns: Record<Conversation, Message[]>, messages: Message[]): SessionItem[] {
    const writer = new Map<Message, string>();
    for (const store of ['claude', 'codex', 'cursor'] as const) {
      for (const message of turns[store]) writer.set(message, AGENT_NAME[store as Harness]);
    }
    return itemsOf(messages, (message) => writer.get(message) ?? 'Agent', isCarryOn);
  }

  /**
   * The Session's conversation as `read_session` gives it: every store's turns in time order, as the Session page
   * shows them, a page at a time; masked.
   */
  async readSession(sessionId: string, input: ReadSessionInput): Promise<ReadSessionAnswer> {
    const session = this.sessions.get(sessionId);
    const turns = await this.storeTurns(session, false);
    const own = storeOf(this.harnessOfSession(session));
    const messages = this.withSkills(sessionId, inTimeOrder(turns[own], othersOf(turns, own)));
    const answer = readItems(this.itemsOf(turns, messages), input);
    return { ...answer, items: answer.items.map((item) => ({ ...item, text: maskSecrets(item.text) })) };
  }

  private noteEarliestReset(run: Run): void {
    const earliest = this.accounts.earliestReset(this.agentOfSession(this.sessions.get(run.sessionId)));
    if (earliest === null) return;
    const own = this.sessions.get(run.sessionId).runLimitResetsAt;
    if (own === null || earliest < own) this.sessions.write(run.sessionId, { runLimitResetsAt: earliest });
  }

  /**
   * Tells the pages part `index` changed. A token arrives every few milliseconds and each event carries the whole
   * part, so sending every one would cost the daemon's one thread more with each agent running. Changes within
   * `OUTPUT_EVERY_MS` go out together (longer for a long text), each part as it stands then; nothing is lost.
   */
  private output(run: Run, index: number): void {
    run.outputDirty.add(index);
    run.outputTimer ??= setTimeout(() => this.flushOutput(run), outputEveryMs(run.parts[index]));
  }

  /** Sends the parts changed since the last send, in order. Called when the run ends, so nothing is left behind. */
  private flushOutput(run: Run): void {
    if (run.outputTimer) clearTimeout(run.outputTimer);
    run.outputTimer = null;
    const indexes = [...run.outputDirty].sort((a, b) => a - b);
    run.outputDirty.clear();
    for (const index of indexes) {
      const part = run.parts[index];
      if (part) {
        this.store.emit('session.output', {
          session_id: run.sessionId,
          message_id: run.messageId,
          part_index: index,
          part,
        });
      }
    }
  }

  private finish(run: Run, result: RunResult): void {
    this.flushOutput(run);
    this.runs.remove(run.sessionId);
    // The run's relay key is refused from now on.
    this.relay.end(run.sessionId);
    // Steers the agent never read go back in front of the queue, in order, even when the daemon is stopping.
    for (const text of [...(run.startSteers ?? []), ...run.unreadSteers].reverse()) {
      try {
        this.sessions.enqueue(run.sessionId, text, 'front');
      } catch {
        // The Session was deleted mid-run.
      }
    }
    if (this.closing) return;
    this.sessions.setFailure(run.sessionId, run.failure);
    // A run the operator stopped ends `idle`, like one that finished; the job that started it still sees it fail.
    const failed = result !== 'done' && result !== 'stopped';
    const finishedAt = new Date().toISOString();
    // Subagents still going end with a run that finished; any other end cuts them off, for Play or Retry to resume.
    const ending = result === 'done' ? SubagentStatus.Done : SubagentStatus.Interrupted;
    const subagents: Subagent[] = [...run.subagents.values()].map((task) =>
      task.status === SubagentStatus.Working ? { ...task, status: ending, finished_at: finishedAt } : task,
    );
    for (const task of subagents)
      if (run.subagents.get(task.id)?.status === SubagentStatus.Working) this.steps.agentEnded(run, task);
    this.steps.closeOpen(run.sessionId, run.stopped ? 'stopped' : 'no result');
    this.steps.endRuns([
      {
        sessionId: run.sessionId,
        runStartedAt: run.createdAt,
        endedAt: finishedAt,
        outcome: outcomeOf(result, run.paused),
        accountId: this.accounts.attributedTo(run.accountId),
        purpose: run.purpose,
        error: run.error ?? (run.failure === null ? null : { message: run.failure, code: null }),
      },
    ]);
    // The agent's first words in the message; its tool steps make a poor preview.
    const newest = run.parts.find((part): part is Extract<Part, { kind: 'text' }> => part.kind === 'text');
    this.store.write((tx, emit) => {
      const row = tx
        .update(sessions)
        .set({
          state: failed ? SessionState.Failed : SessionState.Idle,
          runFinishedAt: finishedAt,
          runOutcome: outcomeOf(result, run.paused),
          runSubagents: subagents.length > 0 ? JSON.stringify(subagents) : null,
          ...(newest ? { lastMessagePreview: firstLine(newest.text, 200) } : {}),
          lastActiveAt: nowIso,
        })
        .where(eq(sessions.id, run.sessionId))
        .returning()
        .get();
      if (row) emitSessionUpdated(emit, row);
      emit('session.finished', {
        session_id: run.sessionId,
        message_id: run.messageId,
        status: failed ? 'failed' : 'done',
        state: failed ? SessionState.Failed : SessionState.Idle,
        error_code: failed ? result : null,
        started_by: run.onFinish ? 'console' : 'operator',
        outcome: outcomeOf(result, run.paused),
      });
    });
    // A Session deleted mid-run has nothing to look at after it.
    const session = (() => {
      try {
        return this.sessions.get(run.sessionId);
      } catch {
        return null;
      }
    })();
    // The turn's checkpoint, saved before the Session's next turn starts.
    if (session && this.turns.delete(run)) {
      this.checkpoints.afterTurn(session, run.workingDir, () => this.promptsOf(session));
    }
    if (session && run.autoTitle !== null) {
      const autoTitle = run.autoTitle;
      const onClaude = this.harnessOfSession(session) === Agent.Claude;
      // The text generator's title wins; Claude Code's name only when it gave none.
      void (run.titling ?? Promise.resolve(false))
        // A side chat's transcript may carry its Session's name: only the generator or its first sentence names it.
        .then((named) =>
          named || !onClaude || session.sideChatOf !== null ? undefined : this.nameForTask(run.sessionId, autoTitle),
        )
        .catch(() => {});
    }
    if (session) for (const listener of this.ended) listener(session, result === 'done', run);
    const after = session ? this.kinds.get(session.kind)?.afterRun : undefined;
    if (session && after) void after(session, { startedAt: run.createdAt, workingDir: run.workingDir }).catch(() => {});
    run.onFinish?.({
      ok: result === 'done',
      stopped: result === 'stopped',
      text: run.said.join('\n'),
      failure: run.failure,
    });
    // A run that moved the Session into a Repo hands over: its next turn starts in the Repo's folder.
    if (session && run.joinedRepo && result === 'done') {
      try {
        this.send(run.sessionId, JOINED_TEXT);
        return;
      } catch (error) {
        this.logger.error(
          `session ${run.sessionId} joined a Repo but its next turn did not start: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    // The oldest Queued message goes out after a run that ended done, or one Send now stopped. After a Stop, a pause or a
    // failure the whole queue is held until Resume or a new message.
    if (session && (result === 'done' || run.sendQueuedAfter)) this.releaseQueued(run.sessionId);
  }

  /**
   * Regenerate title: the text generator reads the Session's whole conversation and its title, and keeps or replaces
   * it. A rename by the operator while it wrote wins; so does a title the generator gave back unchanged.
   */
  async regenerateTitle(sessionId: string): Promise<RegeneratedTitle> {
    const session = this.sessions.get(sessionId);
    if (session.archivedAt !== null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'This Session is archived. Unarchive it first.');
    }
    const messages = conversationText(await this.messages(sessionId));
    const written = await this.textGeneration.regenerateTitle({
      messages,
      previousTitle: session.title,
      repo: this.titleRepo(session.repoId),
    });
    const now = this.sessions.get(sessionId);
    const title = written === null ? null : shortTitle(written);
    if (
      title === null ||
      title === NEW_SESSION_TITLE ||
      title === session.title.trim() ||
      now.title !== session.title
    ) {
      return { outcome: 'unchanged', title: now.title };
    }
    this.sessions.write(sessionId, { title });
    return { outcome: 'renamed', title };
  }

  /** The Repo a Session's title is written for: its own text generation settings, and its name to leave out. */
  private titleRepo(repoId: string | null): TitleRepo {
    if (repoId === null) return { repoId: null };
    const repo = this.store.db.select({ name: repos.name }).from(repos).where(eq(repos.id, repoId)).get();
    return { repoId, repoName: repo?.name };
  }

  /**
   * A new Session's title from the chosen text generator, written unless the operator renamed the Session meanwhile.
   * True once it named the Session; false with Default chosen or when the generator failed.
   */
  private async titleFromGenerator(sessionId: string, text: string, autoTitle: string): Promise<boolean> {
    const title = await this.textGeneration
      .sessionTitle(splitAttachments(text).text, this.titleRepo(this.sessions.get(sessionId).repoId))
      .catch(() => null);
    if (title === null) return false;
    const session = (() => {
      try {
        return this.sessions.get(sessionId);
      } catch {
        return null;
      }
    })();
    if (session?.title !== autoTitle) return false;
    this.sessions.write(sessionId, { title: shortTitle(title) });
    return true;
  }

  /**
   * After a new Session's first run: the name Claude Code gave the conversation replaces the first-sentence title,
   * unless the operator renamed the Session meanwhile. Claude Code may write it just after the run ends, so it is
   * looked for again a few times.
   */
  private async nameForTask(sessionId: string, autoTitle: string): Promise<void> {
    for (const wait of TITLE_WAITS_MS) {
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait).unref());
      const session = this.sessions.get(sessionId);
      if (session.title !== autoTitle) return;
      if (session.sdkSessionId === null || session.accountId === null) continue;
      const configDir = this.relay.runDir(session.accountId);
      const title = await this.transcripts.aiTitle(session.sdkSessionId, configDir);
      if (title === null) continue;
      if (this.sessions.get(sessionId).title === autoTitle)
        this.sessions.write(sessionId, { title: shortTitle(title) });
      return;
    }
  }
}
