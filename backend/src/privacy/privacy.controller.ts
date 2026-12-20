import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import {
  type CleanedLeftovers,
  type CompactedMonitor,
  compactMonitorSchema,
  type DeletedSessions,
  deleteSessionsSchema,
  Scope,
  type StorageReport,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { PrivacyService } from './privacy.service';

/** The Privacy tab: what the console keeps on this machine, and the ways to delete it. */
@RequiresScope(Scope.Settings)
@Controller('privacy')
export class PrivacyController {
  constructor(@Inject(PrivacyService) private readonly privacy: PrivacyService) {}

  @Get('storage')
  async storage(): Promise<{ data: StorageReport }> {
    return { data: await this.privacy.storage() };
  }

  /** Deletes Sessions with everything saved for them. The body names which: `ended` or `all`. */
  @Post('sessions/delete')
  @HttpCode(200)
  async deleteSessions(@Body() body: unknown): Promise<{ data: DeletedSessions }> {
    return { data: await this.privacy.deleteSessions(parseInput(deleteSessionsSchema, body, 'body').scope) };
  }

  @Post('leftovers/clean')
  @HttpCode(200)
  async cleanLeftovers(): Promise<{ data: CleanedLeftovers }> {
    return { data: await this.privacy.cleanLeftovers() };
  }

  @Post('monitor/compact')
  @HttpCode(200)
  async compactMonitor(@Body() body: unknown): Promise<{ data: CompactedMonitor }> {
    return { data: await this.privacy.compactMonitor(parseInput(compactMonitorSchema, body, 'body').older_than_days) };
  }
}
