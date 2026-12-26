import type { WarmQuery } from '@anthropic-ai/claude-agent-sdk';
import {
  type AccessMode,
  type Agent,
  type AgentRun,
  type Harness,
  type InteractionMode,
  type Part,
  type PrAction,
  type QuestionAnswers,
  type QuestionRequest,
  RunPurpose,
  type SkillCopy,
  type Subagent,
  type TokenCounts,
} from '@ops-console/shared';
import type { RunError } from './run-failure';

/** An Agent question the run waits on. `settle` ends it with the answers, or with null when it is dismissed or the run ends. */
export type OpenQuestion = { request: QuestionRequest; settle: (answers: QuestionAnswers | null) => void };

/** A run in progress. It lives in memory only: a daemon restart ends it (Behavior 18). */
/** A command a driver runs through its agent's API rather than as a prompt. */
export type NativeCommand = { kind: 'goal'; objective: string | null } | { kind: 'compact' };

/** What `/goal` asks of a goal the agent keeps: pause it, clear it, or read it again. */
export type GoalControl = 'pause' | 'clear' | 'show';

export type Run = {
  sessionId: string;
  /** The in-flight agent message `session.output` streams into. */
  messageId: string;
  accountId: string;
  workingDir: string;
  /** The Session's Access mode when the run began; a change applies from the next run. */
  accessMode: AccessMode;
  /**
   * The Session's interaction mode when the run began, for an operator's message; `default` for any other run. A
   * driver with no plan mode runs `plan` as `default`.
   */
  interactionMode: InteractionMode;
  /** The console's lines for the run's Trigger; null for none. */
  lines: string | null;
  /** The skills the run may load: its Trigger skill, or a skill message's own. */
  skills: SkillCopy[];
  /** The run loads the folder's own `.claude` settings, `.mcp.json` and CLAUDE.md; false for a folder that holds pull request code. */
  projectSettings: boolean;
  /** The button this run's Session was opened from, when it is a PR action Session. */
  prAction: PrAction | null;
  /** The run only answers: it gets no output folder and none of an operator chat's tools. */
  readOnly: boolean;
  /** What the run is for, kept with its usage. */
  purpose: RunPurpose;
  parts: Part[];
  /** The text part growing from stream deltas, until its block arrives whole. */
  growing: number | null;
  /**
   * Tool calls whose input still streams, by the content block they stream in: the step part each shows as, and the
   * input's JSON so far. A call whose whole block arrives leaves; one left when the run ends was abandoned.
   */
  streamingCalls: { block: number; id: string; name: string; json: string; part: number }[];
  /** Part indexes changed since their last `session.output`; sent together once per `OUTPUT_EVERY_MS`. */
  outputDirty: Set<number>;
  /** Fires the next send of `outputDirty`; null when nothing waits. */
  outputTimer: ReturnType<typeof setTimeout> | null;
  /** Transcript entries this run wrote; listing serves them from `parts` instead. */
  sdkUuids: Set<string>;
  /** Action Log row per tool call. */
  toolRows: Map<string, string>;
  /** The subagent that made each tool call, for the calls a subagent made. */
  toolAgents: Map<string, string>;
  /**
   * The agent's text blocks as it wrote them, for the run's summary. Parts split fences out for display, which would
   * cut a JSON answer whose string holds a fenced block of its own.
   */
  said: string[];
  /** The Agent questions the run waits on, by request id, oldest first. */
  questions: Map<string, OpenQuestion>;
  /** Approvals the run waits on. */
  waits: number;
  createdAt: string;
  /** Set when the console started the run itself, with no operator message. */
  onFinish: ((summary: RunSummary) => void) | null;
  /** Called with each whole part the agent finishes, in order; set by the code that started the run. */
  onPart: ((part: Part) => void) | null;
  /** How steps name an MCP server, from the Session's kind. */
  serverLabel: ((server: string) => string | null) | null;
  /** Aborts the SDK query when the operator stops the run. */
  abort: AbortController;
  /** Set when the operator stopped the run, so its end reads as stopped, not failed. */
  stopped: boolean;
  /** Set when the operator paused the run: it ends like a stopped one, kept in the tray for Play. */
  paused: boolean;
  /** Set when an Approval or the agent's question waits on the operator: since when (epoch ms). */
  waitingSince: number | null;
  /** Set when the agent moved the Session into a Repo: the next turn starts there once this run ends. */
  joinedRepo: boolean;
  /** The tool-use ids of the `spawn_sessions` calls the tool has not run yet, oldest first. */
  spawnCallIds: string[];
  /** The tool-use ids of the `html_render` calls the tool has not run yet, oldest first. */
  renderCallIds: string[];
  /** Set when Send now or a restart Steer stopped the run: the oldest Queued message goes out as the run ends. */
  sendQueuedAfter: boolean;
  /**
   * Puts a Steer into the running turn; resolves false when the turn cannot take it. Set by a `native` steer driver
   * while an attempt can take one, null otherwise.
   */
  steerInto: ((text: string) => Promise<boolean>) | null;
  /** Steers the agent had not read when its attempt ended, oldest first: they go back to the front of the queue. */
  unreadSteers: string[];
  /**
   * Steers sent before the run's first attempt opened its turn (while its Turn checkpoint or a free place is awaited),
   * oldest first: a `native` driver puts them in as its turn opens, and sets this null.
   */
  startSteers: string[] | null;
  /** The subagents the run started, by task id. */
  subagents: Map<string, Subagent>;
  /**
   * The subagent each Agent call started, this run's and the earlier ones its messages named: the call's tool use id to
   * the subagent's task id, or to itself when no subagent of the Session has it.
   */
  taskOfToolUse: Map<string, string>;
  /**
   * What each model message used, by message id, not yet saved. A message arrives once per content block with the same
   * id, so a later copy replaces an earlier one instead of adding to it.
   */
  messageUsage: Map<string, { agentId: string | null; model: string; tokens: TokenCounts }>;
  /** When the run began to wait on the usage limit (ISO); null until it does. */
  limitSince: string | null;
  /** Set while Claude Code waits to send a failed API request again; null once a reply streams. */
  retry: AgentRun['retry'];
  /** The step part that says so, updated in place at each try; null before the first. */
  retryPart: number | null;
  /** The conversation resumes from this transcript entry, dropping what came after it; null for all of it. */
  resumeAt: string | null;
  /** Sets `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`: Claude Code resumes the subagents of the turn the last run cut off. */
  resumeTurn: boolean;
  /** The run carries on one an earlier run or attempt cut off, so its interrupted subagents may still need a resume. */
  carriesOn: boolean;
  /** The agent the Session's last run went on, when this run goes on another: its first attempt names the move. */
  movedFrom: Agent | null;
  /** The agent the run goes on; a move on a limit changes it. */
  movedTo: Agent;
  /** The program of the Session's last run, when `movedFrom` is set; a handoff goes only where the program changes. */
  fromHarness: Harness | null;
  /** The program the run goes through; a move the relay cannot carry changes it. */
  harness: Harness;
  /** The run opened with a handoff: it may read what the handoff left out with `read_session`. */
  handedOver: boolean;
  /**
   * A command the agent's own API runs in place of a prompt (Codex): set or resume a goal, or compact the thread. The
   * turn the agent starts for it is the run's (docs/specs/composer-and-conversation.md).
   */
  nativeCommand: NativeCommand | null;
  /** While a Codex turn runs: pauses, clears or reads the Session's goal through the run's own app-server. */
  goalControl: ((op: GoalControl) => Promise<void>) | null;
  /** The one follow-up about unresumed subagents went out. */
  nudged: boolean;
  /** How many more times a Round's opening turn that ends with no submit call that passed is reminded of the call. */
  reminders: number;
  /** When the last SDK message arrived (epoch ms), for the silence watchdog. */
  lastMessageAt: number;
  /**
   * The live background tasks (shells, Monitors, background subagents) Claude Code's process last reported, ambient
   * ones left out: while any runs, the agent waits on it and the silence watchdog leaves the turn alone.
   */
  background: number;
  /** The silence watchdog cut the turn: it ends as a transport error, for the automatic retry. */
  silent: boolean;
  /** Why the run failed, when the console can say, such as the Keychain did not answer. */
  failure: string | null;
  /** The exact error the run ended on, every kind, for its Run outcome; unset when there was none. */
  error?: RunError | undefined;
  /** The title the console gave a new Session from its first message; null when the Session was already named. */
  autoTitle: string | null;
  /** The code update that runs while the run starts; no tool starts before it ends. Null when there is none. */
  fetching: Promise<void> | null;
  /** A spare Claude Code process `warm` started for this run; used once, by the first `query`. */
  warm: { query: WarmQuery; key: string } | null;
};

/** How a run ended, for the code that started it. `stopped` is set when the operator stopped it. */
export type RunSummary = { ok: boolean; stopped: boolean; text: string; failure: string | null };

/** Why a job failed when the operator stopped its run. */
export const STOPPED = 'stopped by the operator';

/** Why a run that did not finish failed, in the words a job shows. */
export const failedBecause = (summary: RunSummary): string =>
  summary.stopped ? STOPPED : (summary.failure ?? 'the agent run failed');

/**
 * The operator's own chat run: a message they sent in a Session, not a job's run, a review, a reply or a PR action
 * Session's work on pull request code. Only this run has the browser and process tools.
 */
export const isOperatorChat = (run: {
  onFinish: unknown;
  purpose: RunPurpose;
  readOnly: boolean;
  prAction: PrAction | null;
}): boolean => run.onFinish === null && run.purpose === RunPurpose.Chat && !run.readOnly && run.prAction === null;

/** A run for a Trigger: a job's turn, a Reply in thread or a pull request action Round. It sees only the skills it is given. */
export const isTriggerRun = (run: { purpose: RunPurpose; prAction: PrAction | null }): boolean =>
  run.purpose !== RunPurpose.Chat || run.prAction !== null;

/**
 * The run may read and save the notes its agent keeps between runs. Every run of a Repo shares them, so a run that works
 * on text other people wrote, a Verification or a folder that holds pull request code, has none.
 */
export const keepsNotes = (run: { purpose: RunPurpose; projectSettings: boolean }): boolean =>
  run.projectSettings && run.purpose !== RunPurpose.Verify;

export class RunRegistry {
  private readonly runs = new Map<string, Run>();

  get(sessionId: string): Run | undefined {
    return this.runs.get(sessionId);
  }

  add(run: Run): void {
    this.runs.set(run.sessionId, run);
  }

  remove(sessionId: string): void {
    this.runs.delete(sessionId);
  }

  all(): Run[] {
    return [...this.runs.values()];
  }

  /** The Sessions with a run going. */
  sessionIds(): string[] {
    return [...this.runs.keys()];
  }

  onAccount(accountId: string): boolean {
    return [...this.runs.values()].some((run) => run.accountId === accountId);
  }
}
