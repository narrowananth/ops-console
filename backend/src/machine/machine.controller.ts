import { Body, Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type DiskAccess,
  ErrorCode,
  Scope,
  type StartAtLogin,
  startAtLoginChangeSchema,
} from '@ops-console/shared';
import { ActionLogService } from '../action-log/action-log.service';
import { ApiError, parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { DISK_ACCESS, type DiskAccessGate } from './disk-access';
import { START_AT_LOGIN, type StartAtLoginGate } from './start-at-login';

/** What the daemon needs from this machine, shown on Settings › Accounts under On this machine. */
@RequiresScope(Scope.Settings)
@Controller('terminals')
export class MachineController {
  constructor(
    @Inject(DISK_ACCESS) private readonly diskAccess: DiskAccessGate,
    @Inject(START_AT_LOGIN) private readonly startAtLogin: StartAtLoginGate,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
  ) {}

  @Get('disk-access')
  async checkDiskAccess(): Promise<{ data: DiskAccess }> {
    return { data: await this.diskAccess.check() };
  }

  @Post('disk-access/settings')
  @HttpCode(204)
  async openDiskAccessSettings(): Promise<void> {
    await this.diskAccess.openSettings();
  }

  @Get('start-at-login')
  async checkStartAtLogin(): Promise<{ data: StartAtLogin }> {
    return { data: await this.startAtLogin.check() };
  }

  /**
   * Turns starting at login on or off on Linux and Windows: the systemd unit or the scheduled task. The running daemon
   * keeps running either way. macOS switches it in Login Items, so it is 409 there, as it is before `ops-console start`
   * has set anything up.
   */
  @Put('start-at-login')
  async changeStartAtLogin(@Body() body: unknown): Promise<{ data: StartAtLogin }> {
    const { on } = parseInput(startAtLoginChangeSchema, body, 'body');
    const command = await this.startAtLogin.switchCommand(on);
    if (command === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        (await this.startAtLogin.check()).os === 'darwin'
          ? 'On macOS, switch Ops Console in Login Items'
          : 'Nothing starts at login yet: run ops-console start first',
      );
    }
    const row = this.actionLog.start({
      sessionId: null,
      kind: ActionKind.Shell,
      target: 'this machine',
      command: command.join(' '),
      actor: ActionActor.Operator,
    });
    try {
      await this.startAtLogin.turn(on);
    } catch {
      const message = `${command[0]} could not turn Start at login ${on ? 'on' : 'off'}`;
      this.actionLog.finish(row, ActionOutcome.Failed, message);
      throw new ApiError(502, ErrorCode.UpstreamFailed, message);
    }
    this.actionLog.finish(row, ActionOutcome.Ok);
    return { data: await this.startAtLogin.check() };
  }

  @Post('start-at-login/settings')
  @HttpCode(204)
  async openLoginItemsSettings(): Promise<void> {
    await this.startAtLogin.openSettings();
  }
}
