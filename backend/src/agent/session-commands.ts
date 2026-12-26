import { Inject, Injectable } from '@nestjs/common';
import {
  Agent,
  agentOf,
  ErrorCode,
  harnessOf,
  InteractionMode,
  isClearCommand,
  isCompactCommand,
  MAX_GOAL_OBJECTIVE,
  parseGoalCommand,
} from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { type DriverSupport, supportsOf } from './drivers/agent-driver';
import { AgentDrivers } from './drivers/agent-drivers';
import type { Intercepted } from './message-interceptors';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import type { SessionRow } from './sessions.service';

const refuse = (message: string) => new ApiError(409, ErrorCode.InvalidState, message);

const NO_GOALS = "This Session's agent has no goals: /goal works with Claude Code and Codex.";
const NO_COMPACT = "This Session's agent cannot compact its conversation.";
const CLAUDE_KEEPS_GOAL =
  'Claude Code cannot pause or resume a goal: Stop ends the turn and keeps the goal for your next message, and /goal clear removes it.';
const GOAL_LEAVES_PLAN =
  'This Session is in plan mode, and Codex works toward a goal outside plan mode. Leave plan mode, then send /goal again.';

/**
 * The console's conversation commands (docs/specs/composer-and-conversation.md), t3code's: `/goal`, `/compact` and `/clear`.
 * Claude Code takes `/goal` and `/compact` as prompts of its own; Codex takes them through its app-server; `/clear`
 * is the console's own for every agent.
 */
@Injectable()
export class SessionCommands {
  constructor(
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentDrivers) private readonly drivers: AgentDrivers,
  ) {
    runtime.useCommands({
      run: (session, text) => this.run(session, text),
      check: (session, text) => this.check(session, text),
    });
  }

  private supports(session: SessionRow): DriverSupport {
    const agent = session.agent ?? agentOf(session.model);
    return supportsOf(harnessOf(session.harness, agent), agent);
  }

  /** Refuses a command the Session's agent cannot take, before it is sent or waits in the queue. */
  check(session: SessionRow, text: string): void {
    const supports = this.supports(session);
    if (isCompactCommand(text) && !supports.compact) throw refuse(NO_COMPACT);
    const goal = parseGoalCommand(text);
    if (goal === null) return;
    if (supports.goals === 'none') throw refuse(NO_GOALS);
    if (supports.goals === 'native' && (goal.type === 'pause' || goal.type === 'resume'))
      throw refuse(CLAUDE_KEEPS_GOAL);
    // Codex starts a goal's turns itself, and the goal names no plan mode for them.
    if (
      supports.goals === 'controls' &&
      session.interactionMode === InteractionMode.Plan &&
      (goal.type === 'set' || goal.type === 'resume')
    )
      throw refuse(GOAL_LEAVES_PLAN);
    if (supports.goals === 'controls' && goal.type === 'set' && goal.objective.length > MAX_GOAL_OBJECTIVE) {
      throw refuse(
        `The goal is ${goal.objective.length} characters; Codex takes at most ${MAX_GOAL_OBJECTIVE}. Shorten it and send /goal again. The current goal was not changed.`,
      );
    }
  }

  /** Runs the command with no run going; null for a message the agent takes as it is. */
  async run(session: SessionRow, text: string, typed?: string): Promise<Intercepted | null> {
    const handled = { message_id: crypto.randomUUID() };
    if (isClearCommand(text)) {
      await this.runtime.clear(session.id);
      return handled;
    }
    const compact = isCompactCommand(text);
    const goal = parseGoalCommand(text);
    if (!compact && goal === null) return null;
    this.check(session, text);
    // Claude Code runs both as prompts of its own.
    if (this.supports(session).goals !== 'controls') return null;
    if (compact) return this.runtime.send(session.id, text, undefined, { typed, nativeCommand: { kind: 'compact' } });
    if (goal === null) return null;
    if (goal.type === 'set' || goal.type === 'resume') {
      return this.runtime.send(session.id, text, undefined, {
        typed,
        nativeCommand: { kind: 'goal', objective: goal.type === 'set' ? goal.objective : null },
      });
    }
    const live = this.runs.get(session.id)?.goalControl;
    if (live) await live(goal.type);
    else await this.drivers.of(Agent.Codex).goal?.(session, goal.type);
    return handled;
  }
}
