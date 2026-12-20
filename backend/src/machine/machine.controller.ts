import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import type { DiskAccess, StartAtLogin } from '@ops-console/shared';
import { Scope } from '@ops-console/shared';
import { RequiresScope } from '../remote/route-scope';
import { DISK_ACCESS, type DiskAccessGate } from './disk-access';
import { START_AT_LOGIN, type StartAtLoginGate } from './start-at-login';

/** What the daemon needs from this Mac, shown on Settings › Accounts under On this machine. */
@RequiresScope(Scope.Settings)
@Controller('terminals')
export class MachineController {
  constructor(
    @Inject(DISK_ACCESS) private readonly diskAccess: DiskAccessGate,
    @Inject(START_AT_LOGIN) private readonly startAtLogin: StartAtLoginGate,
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

  @Post('start-at-login/settings')
  @HttpCode(204)
  async openLoginItemsSettings(): Promise<void> {
    await this.startAtLogin.openSettings();
  }
}
