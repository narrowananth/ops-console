import {
  AGENT_MODELS,
  AGENT_ORDER,
  Agent,
  type AgentModel,
  Effort,
  type Harness,
  type Message,
  Model,
  type SkillCopy,
} from '@ops-console/shared';
import type { AccountRow } from '../../accounts/accounts.service';
import type { GoalControl, Run } from '../runs';
import type { SessionRow } from '../sessions.service';

/** How one attempt of a run ended, as the runtime reads it for its retries, account moves and Run outcome. */
export type AttemptResult =
  | 'done'
  | 'stopped'
  | 'rate_limited'
  | 'unauthorized'
  | 'upstream_failed'
  | 'keychain_timeout';

/** The console features an agent may lack; the console offers each only where the Session's driver supports it. */
export type DriverSupport = {
  /** Rewinding its conversation to just before a sent prompt: edit, delete and Edit from here. */
  edit: boolean;
  /** A spare agent process started ahead of the next message. */
  warm: boolean;
  /**
   * How a Steer reaches the running turn: `native` through the run's `steerInto`, which the driver sets while a turn can
   * take one; `restart` by stopping the run and starting the next with the message.
   */
  steer: 'native' | 'restart';
  /** Plan mode: the agent reads and proposes a plan, changes nothing, and the plan reaches the operator as a card. */
  plan: boolean;
  /**
   * `/goal`: `native` when the agent keeps goals itself and takes the command as a prompt (Claude Code), `controls` when
   * the console sets, shows, clears, pauses and resumes it through the agent's API (Codex), `none` without goals.
   */
  goals: 'none' | 'native' | 'controls';
  /** `/compact`: as a prompt (Claude Code) or through the agent's API (Codex). */
  compact: boolean;
};

/**
 * What runs one agent for the console (ADR 0005). The runtime owns a run's life: its place, retries, account moves,
 * the watchdog and its outcome. A driver runs each attempt with the agent's own SDK or CLI and turns the agent's events
 * into the run's parts, steps, Approvals, subagents and usage.
 */
export interface AgentDriver {
  readonly agent: Agent;
  readonly supports: DriverSupport;
  models(): AgentModel[];
  /**
   * One attempt of `run` with `prompt` on `account`; resolves when the agent's turn ends or the run is stopped. It gives
   * the program the console's rules (`systemAppend`), whichever way the program takes instructions.
   */
  attempt(run: Run, prompt: string, account: AccountRow): Promise<AttemptResult>;
  /**
   * `supports.warm`: starts a spare agent process for the Session's next message, for the run `draft` makes. Best
   * effort; the runtime has checked the Session takes messages and has no run going.
   */
  warm?(session: SessionRow, draft: (options: { lines: string | null; skills: SkillCopy[] }) => Run): void;
  /** `supports.warm`: the draft run of the Session's spare process with the process on it, now the caller's. */
  takeWarm?(sessionId: string): Run | null;
  /** `supports.warm`: closes the Session's spare process, if it has one. */
  dropWarm?(sessionId: string): void;
  /**
   * `supports.edit`: rewinds the Session's conversation to just before `messageId`, one of its prompts; that prompt and
   * everything after it go. Throws when the agent refuses; the files are the runtime's (Turn checkpoints).
   */
  rewind?(session: SessionRow, messageId: string): Promise<void>;
  /**
   * The Session's conversation as the agent keeps it, oldest first, for an agent whose transcript is not Claude Code's.
   * While a run streams, the turn it is on shows only its prompt: the runtime adds the streaming reply.
   */
  messages?(session: SessionRow, running: boolean): Promise<Message[]>;
  /** `supports.goals` `controls`: pauses, clears or reads the Session's goal with no run going. */
  goal?(session: SessionRow, op: GoalControl): Promise<void>;
  /**
   * Has the agent delete these threads from its own databases too. It finds a thread by its file, so this goes before
   * the console deletes that. It never rejects: an agent that does not answer must not keep the files on disk.
   */
  deleteThreads?(ids: string[]): Promise<void>;
}

/** What each agent supports, for code that only needs to know, such as a Session's view. */
export const SUPPORTS: Record<Agent, DriverSupport> = {
  [Agent.Claude]: { edit: true, warm: true, steer: 'native', plan: true, goals: 'native', compact: true },
  // Codex rewinds its thread with the app-server's `thread/revert` (ADR 0011).
  [Agent.Codex]: { edit: true, warm: false, steer: 'native', plan: true, goals: 'controls', compact: true },
  // A harness agent's run is Claude Code, so its transcript rewinds as Claude's; the spare process is started for Claude
  // accounts only.
  [Agent.Gemini]: { edit: true, warm: false, steer: 'native', plan: false, goals: 'native', compact: true },
  [Agent.Grok]: { edit: true, warm: false, steer: 'native', plan: false, goals: 'native', compact: true },
  [Agent.DeepSeek]: { edit: true, warm: false, steer: 'native', plan: false, goals: 'native', compact: true },
  [Agent.Antigravity]: { edit: true, warm: false, steer: 'native', plan: false, goals: 'native', compact: true },
  // ACP has no rewind: Cursor drops its session, and the next turn starts a new one with the kept turns (T3 Code's ACP).
  [Agent.Cursor]: { edit: true, warm: false, steer: 'restart', plan: false, goals: 'none', compact: false },
};

/**
 * What a Session offers on `harness` with `agent`'s model: Codex and Cursor as on their own agent, Claude Code as for
 * Claude, but the warm start and plan mode only with a Claude model (docs/specs/agents-and-accounts.md).
 */
export function supportsOf(harness: Harness, agent: Agent): DriverSupport {
  if (harness === Agent.Codex) return SUPPORTS[Agent.Codex];
  if (harness === Agent.Cursor) return SUPPORTS[Agent.Cursor];
  return agent === Agent.Claude ? SUPPORTS[Agent.Claude] : SUPPORTS[Agent.Gemini];
}

/** The agents the console has a driver for, in the order the pickers list them: by name. */
export const AGENT_DRIVERS_SUPPORTED: readonly Agent[] = AGENT_ORDER;

const EFFORTS = Object.values(Effort);

/** The efforts an agent's models take where the agent offers fewer than Claude Code. */
export const AGENT_EFFORTS: Partial<Record<Agent, Effort[]>> = {
  // Cursor's model id names its effort: no effort to pick.
  [Agent.Cursor]: [Effort.Medium],
  [Agent.DeepSeek]: [Effort.Low, Effort.Medium, Effort.High],
  [Agent.Grok]: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh],
  [Agent.Gemini]: [Effort.Low, Effort.Medium, Effort.High],
  [Agent.Antigravity]: [Effort.Low, Effort.Medium, Effort.High],
};

/** The Codex models a free ChatGPT plan includes; a paid plan includes every one. */
const FREE_CODEX_MODELS: readonly Model[] = [Model.GptLuna];

/** The models of `agent`, from the shared list, for an account on `plan` (its provider's name for it). */
export const modelsOf = (agent: Agent, plan: string | null = null): AgentModel[] =>
  AGENT_MODELS.filter(
    (one) => one.agent === agent && (agent !== Agent.Codex || plan !== 'free' || FREE_CODEX_MODELS.includes(one.id)),
  ).map((one) => ({ ...one, efforts: AGENT_EFFORTS[agent] ?? EFFORTS }));
