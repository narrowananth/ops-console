import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  type ActionLogRow,
  type Approval,
  type ApprovalGrant,
  ApprovalStatus,
  actionLogQuerySchema,
  approvalDecisionSchema,
  approvalListQuerySchema,
  type Page,
  Scope,
} from '@ops-console/shared';
import { z } from 'zod';
import { CommandReceipts } from '../agent/command-receipts';
import { RunRegistry } from '../agent/runs';
import { AgentRuntime } from '../agent/runtime';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { ActionLogService } from './action-log.service';
import { ApprovalsService } from './approvals.service';

/** Read only: no route updates or deletes an Action Log row (Behavior 16). */
@RequiresScope(Scope.Read)
@Controller('action-log')
export class ActionLogController {
  constructor(@Inject(ActionLogService) private readonly actionLog: ActionLogService) {}

  @Get()
  list(@Query() query: unknown): Page<ActionLogRow> {
    return this.actionLog.list(parseInput(actionLogQuerySchema, query, 'query'));
  }
}

@RequiresScope(Scope.Sessions)
@Controller('approvals')
export class ApprovalsController {
  constructor(
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(CommandReceipts) private readonly receipts: CommandReceipts,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
  ) {}

  @Get()
  list(@Query() query: unknown): Page<Approval> {
    return this.approvals.list(parseInput(approvalListQuerySchema, query, 'query'));
  }

  /** The remembered yeses (Approval grants), newest first. */
  @Get('grants')
  grants(): { data: ApprovalGrant[]; meta: { next_cursor: null } } {
    return { data: this.approvals.grants(), meta: { next_cursor: null } };
  }

  @Delete('grants/:id')
  @HttpCode(204)
  removeGrant(@Param() params: unknown): void {
    this.approvals.removeGrant(parseInput(z.object({ id: z.string().min(1) }), params, 'params').id);
  }

  /** Yes or no; a yes may be remembered for the Session or always, and a no with `cancel` stops the agent's turn too. */
  @Post(':id/decision')
  async decide(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Approval }> {
    const { id } = parseInput(z.object({ id: z.string().min(1) }), params, 'params');
    const { decision, remember, cancel, command_id } = parseInput(approvalDecisionSchema, body, 'body');
    const decided = await this.receipts.once(command_id, `approval ${id}`, () =>
      this.approvals.decide(id, { decision, remember }),
    );
    if (cancel && decided.status === ApprovalStatus.Denied && decided.session_id !== null) {
      if (this.runs.get(decided.session_id)) this.runtime.stop(decided.session_id);
    }
    return { data: decided };
  }
}
