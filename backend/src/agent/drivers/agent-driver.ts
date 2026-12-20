import {
  AGENT_MODELS,
  AGENT_ORDER,
  Agent,
  type AgentModel,
  type EditedMessage,
  Effort,
  type Message,
  Model,
  type SkillCopy,
} from '@ops-console/shared';
import type { AccountRow } from '../../accounts/accounts.service';
import type { Run } from '../runs';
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
  /** Edit and delete of a sent message, with the agent's file changes since put back. */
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
  /** One attempt of `run` with `prompt` on `account`; resolves when the agent's turn ends or the run is stopped. */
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
  /** `supports.edit`: puts back the files the agent changed since `at.messageId`, the Session's last prompt. */
  rewind?(at: RewindAt): Promise<Pick<EditedMessage, 'reverted' | 'revert_error'>>;
  /**
   * The Session's conversation as the agent keeps it, oldest first, for an agent whose transcript is not Claude Code's.
   * While a run streams, the turn it is on shows only its prompt: the runtime adds the streaming reply.
   */
  messages?(session: SessionRow, running: boolean): Promise<Message[]>;
}

/** Where a rewind goes back to: a prompt in the agent's conversation, run in `workingDir` from `configDir`. */
export type RewindAt = { messageId: string; sdkSessionId: string; workingDir: string; configDir: string };

/** What each agent supports, for code that only needs to know, such as a Session's view. */
export const SUPPORTS: Record<Agent, DriverSupport> = {
  [Agent.Claude]: { edit: true, warm: true, steer: 'native', plan: true },
  [Agent.Codex]: { edit: false, warm: false, steer: 'native', plan: true },
  // A harness agent's run is Claude Code, so edit with file rewind works as on Claude; the spare process is started for
  // Claude accounts only.
  [Agent.Gemini]: { edit: true, warm: false, steer: 'native', plan: false },
  [Agent.Grok]: { edit: true, warm: false, steer: 'native', plan: false },
  [Agent.DeepSeek]: { edit: true, warm: false, steer: 'native', plan: false },
  [Agent.Antigravity]: { edit: true, warm: false, steer: 'native', plan: false },
  [Agent.Cursor]: { edit: false, warm: false, steer: 'restart', plan: false },
};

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
