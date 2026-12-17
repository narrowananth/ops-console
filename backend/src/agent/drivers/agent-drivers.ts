import { Inject, Injectable } from '@nestjs/common';
import { AGENT_NAME, Agent, ErrorCode } from '@ops-console/shared';
import { ApiError } from '../../common/errors';
import type { AgentDriver } from './agent-driver';
import { ClaudeDriver } from './claude-driver';
import { CodexDriver } from './codex-driver';

/** Each agent's driver. */
@Injectable()
export class AgentDrivers {
  private readonly drivers: Partial<Record<Agent, AgentDriver>>;

  constructor(@Inject(ClaudeDriver) claude: ClaudeDriver, @Inject(CodexDriver) codex: CodexDriver) {
    this.drivers = { [Agent.Claude]: claude, [Agent.Codex]: codex };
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
