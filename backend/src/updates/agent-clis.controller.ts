import { Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { AgentCliId, type AgentClis, Scope } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { AgentClisService } from './agent-clis.service';

const params = z.object({ id: z.enum(AgentCliId) });

/** The agents' CLIs: versions, the newest ones, and Update by how each was installed. */
@RequiresScope(Scope.Settings)
@Controller('updates/agent-clis')
export class AgentClisController {
  constructor(@Inject(AgentClisService) private readonly clis: AgentClisService) {}

  /** What the last check found; the first read checks. */
  @Get()
  async get(): Promise<{ data: AgentClis }> {
    const state = this.clis.state();
    return { data: state.checked_at === null ? await this.clis.check() : state };
  }

  @Post('checks')
  @HttpCode(200)
  async check(): Promise<{ data: AgentClis }> {
    return { data: await this.clis.check(true) };
  }

  /** Starts the update; `agent_clis.changed` follows as it ends. */
  @Post(':id')
  @HttpCode(202)
  async update(@Param() raw: unknown): Promise<{ data: AgentClis }> {
    return { data: await this.clis.update(parseInput(params, raw, 'params').id) };
  }

  /** Starts removing the CLI with the package manager that installed it; `agent_clis.changed` follows as it ends. */
  @Delete(':id')
  @HttpCode(202)
  async remove(@Param() raw: unknown): Promise<{ data: AgentClis }> {
    return { data: await this.clis.remove(parseInput(params, raw, 'params').id) };
  }
}
