import { Inject, Injectable } from '@nestjs/common';
import { AGENT_NAME, Agent, ErrorCode, HARNESS_AGENTS, type Harness } from '@ops-console/shared';
import { HarnessRoutes } from '../../accounts/harness/harness-routes';
import { ApiError } from '../../common/errors';
import type { AgentDriver } from './agent-driver';
import { ClaudeDriver } from './claude-driver';
import { CodexDriver } from './codex-driver';
import { CursorDriver } from './cursor-driver';
import { HarnessDriver } from './harness-driver';

/**
 * Each agent's driver: Claude Code's, Codex's, Cursor's, and one on Claude Code for each agent with a relay route (the
 * harness agents', and Codex's models on a ChatGPT account). `for` picks by the Session's harness.
 */
@Injectable()
export class AgentDrivers {
  private readonly drivers: Partial<Record<Agent, AgentDriver>>;
  /** The Claude Code harness for an agent that is not Claude: the relay sends its requests on the agent's route. */
  private readonly onClaudeCode = new Map<Agent, AgentDriver>();

  constructor(
    @Inject(ClaudeDriver) claude: ClaudeDriver,
    @Inject(CodexDriver) private readonly codex: CodexDriver,
    @Inject(CursorDriver) cursor: CursorDriver,
    @Inject(HarnessRoutes) routes: HarnessRoutes,
  ) {
    this.drivers = { [Agent.Claude]: claude, [Agent.Codex]: codex, [Agent.Cursor]: cursor };
    for (const agent of [...HARNESS_AGENTS, Agent.Codex]) {
      const route = routes.of(agent);
      if (!route) continue;
      const driver = new HarnessDriver(route, claude);
      this.onClaudeCode.set(agent, driver);
      if (HARNESS_AGENTS.includes(agent)) this.drivers[agent] = driver;
    }
  }

  /** The driver of an agent on its own program. */
  of(agent: Agent): AgentDriver {
    const driver = this.drivers[agent];
    if (!driver)
      throw new ApiError(409, ErrorCode.InvalidState, `Sessions on ${AGENT_NAME[agent]} are not available yet`);
    return driver;
  }

  /** The driver that runs `agent`'s model on `harness`: Codex runs every agent's, Claude Code every one with a route. */
  for(harness: Harness, agent: Agent): AgentDriver {
    if (harness === Agent.Codex) return this.codex;
    if (harness === Agent.Claude && agent !== Agent.Claude) {
      const driver = this.onClaudeCode.get(agent);
      if (!driver) {
        throw new ApiError(409, ErrorCode.InvalidState, `Claude Code cannot run ${AGENT_NAME[agent]}'s models`);
      }
      return driver;
    }
    return this.of(harness === Agent.Cursor ? Agent.Cursor : agent);
  }

  all(): AgentDriver[] {
    return Object.values(this.drivers).filter((driver) => driver !== undefined);
  }
}
