import { Inject, Injectable } from '@nestjs/common';
import { AGENT_NAME, Agent, ErrorCode, HARNESS_AGENTS } from '@ops-console/shared';
import { HarnessRoutes } from '../../accounts/harness/harness-routes';
import { ApiError } from '../../common/errors';
import type { AgentDriver } from './agent-driver';
import { ClaudeDriver } from './claude-driver';
import { CodexDriver } from './codex-driver';
import { CursorDriver } from './cursor-driver';
import { HarnessDriver } from './harness-driver';

/** Each agent's driver: Claude Code's, Codex's, Cursor's, and one on Claude Code for each harness agent with a route. */
@Injectable()
export class AgentDrivers {
  private readonly drivers: Partial<Record<Agent, AgentDriver>>;

  constructor(
    @Inject(ClaudeDriver) claude: ClaudeDriver,
    @Inject(CodexDriver) codex: CodexDriver,
    @Inject(CursorDriver) cursor: CursorDriver,
    @Inject(HarnessRoutes) routes: HarnessRoutes,
  ) {
    this.drivers = { [Agent.Claude]: claude, [Agent.Codex]: codex, [Agent.Cursor]: cursor };
    for (const agent of HARNESS_AGENTS) {
      const route = routes.of(agent);
      if (route) this.drivers[agent] = new HarnessDriver(route, claude);
    }
  }

  of(agent: Agent): AgentDriver {
    const driver = this.drivers[agent];
    if (!driver)
      throw new ApiError(409, ErrorCode.InvalidState, `Sessions on ${AGENT_NAME[agent]} are not available yet`);
    return driver;
  }

  all(): AgentDriver[] {
    return Object.values(this.drivers).filter((driver) => driver !== undefined);
  }
}
