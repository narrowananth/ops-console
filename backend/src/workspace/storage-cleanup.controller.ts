import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { type CleanupReport, Scope, type StorageCleanupState } from '@ops-console/shared';
import { RequiresScope } from '../remote/route-scope';
import { StorageCleanupService } from './storage-cleanup.service';

/** Settings › Worktrees and Maintenance: the last Storage cleanup reports, and Delete now. */
@Controller('storage-cleanup')
export class StorageCleanupController {
  constructor(@Inject(StorageCleanupService) private readonly cleanup: StorageCleanupService) {}

  @RequiresScope(Scope.Read)
  @Get()
  get(): { data: StorageCleanupState } {
    return { data: this.cleanup.state() };
  }

  /** Delete now: sweeps after any sweep going, and answers its report. 409 `invalid_state` with no rule on. */
  @RequiresScope(Scope.Settings)
  @Post('runs')
  @HttpCode(200)
  async run(): Promise<{ data: CleanupReport }> {
    return { data: await this.cleanup.runNow() };
  }
}
