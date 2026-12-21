import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type AdminAccess,
  adminAccessChangeSchema,
  Scope,
} from '@ops-console/shared';
import { ActionLogService } from '../action-log/action-log.service';
import { parseInput } from '../common/errors';
import { RequiresScope, TakesSecret } from '../remote/route-scope';
import { AdminAccessService } from './admin-access';

/** Administrator access, shown on Settings › Accounts under On this machine. */
@RequiresScope(Scope.Settings)
@Controller('machine')
export class AdminController {
  constructor(
    @Inject(AdminAccessService) private readonly admin: AdminAccessService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
  ) {}

  @Get('admin')
  async state(): Promise<{ data: AdminAccess }> {
    return { data: await this.admin.state() };
  }

  /** Turns it on or off. The Action Log row names the command, never the password. */
  @Put('admin')
  @TakesSecret(['password'])
  async change(@Body() body: unknown): Promise<{ data: AdminAccess }> {
    const { on, password, record_only: recordOnly = false } = parseInput(adminAccessChangeSchema, body, 'body');
    const row = this.actionLog.start({
      sessionId: null,
      kind: ActionKind.Shell,
      target: 'this machine',
      command: this.admin.commandFor(on, recordOnly),
      actor: ActionActor.Operator,
    });
    try {
      const state = await this.admin.turn(on, password, recordOnly);
      this.actionLog.finish(row, ActionOutcome.Ok);
      return { data: state };
    } catch (error) {
      this.actionLog.finish(row, ActionOutcome.Failed, error instanceof Error ? error.message : 'it failed');
      throw error;
    }
  }
}
