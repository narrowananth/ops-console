import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { type BackgroundActivity, backgroundLeaseSchema, Scope } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { BackgroundActivityService } from './background-activity.service';

const leaseParams = z.object({ client_id: z.string().min(1).max(100) });

/** Settings › General › Maintenance › Background activity, and the leases of the tabs that show Repos. */
@RequiresScope(Scope.Read)
@Controller('background-activity')
export class BackgroundActivityController {
  constructor(@Inject(BackgroundActivityService) private readonly background: BackgroundActivityService) {}

  @Get()
  get(): { data: BackgroundActivity } {
    return { data: this.background.snapshot() };
  }

  /** Reads the machine's lock and power now, as Diagnostics' Retry asks, instead of at the next interval. */
  @Post('power-readings')
  @HttpCode(200)
  async readPower(): Promise<{ data: BackgroundActivity }> {
    await this.background.readPower();
    return { data: this.background.snapshot() };
  }

  /** A tab's lease on the Repos it shows: renewed while it is visible, released with no Repos. */
  @Put('leases/:client_id')
  @HttpCode(204)
  lease(@Param() params: unknown, @Body() body: unknown): void {
    const { client_id } = parseInput(leaseParams, params, 'params');
    this.background.lease(client_id, parseInput(backgroundLeaseSchema, body, 'body'));
  }
}
