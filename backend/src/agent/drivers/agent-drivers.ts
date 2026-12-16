import { Inject, Injectable } from '@nestjs/common';
import { Agent } from '@ops-console/shared';
import type { AgentDriver } from './agent-driver';
import { ClaudeDriver } from './claude-driver';

/** Each agent's driver. */
@Injectable()
export class AgentDrivers {
  private readonly drivers: Record<Agent, AgentDriver>;

  constructor(@Inject(ClaudeDriver) claude: ClaudeDriver) {
    this.drivers = { [Agent.Claude]: claude };
  }

  of(agent: Agent): AgentDriver {
    return this.drivers[agent];
  }

  all(): AgentDriver[] {
    return Object.values(this.drivers);
  }
}
