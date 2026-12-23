import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { type Maintenance } from '@ops-console/shared';
import { MaintenanceService } from './maintenance.service';

/** Settings › General › Maintenance and the Sidebar's resource notice. */
@Controller('maintenance')
export class MaintenanceController {
  constructor(@Inject(MaintenanceService) private readonly maintenance: MaintenanceService) {}

  @Get()
  get(): { data: Maintenance } {
    return { data: this.maintenance.snapshot() };
  }

  /** Starts a reclaim; 409 `invalid_state` while one runs, below the offer, or with too little disk free. */
  @Post('reclaims')
  @HttpCode(202)
  async reclaim(): Promise<{ data: Maintenance }> {
    return { data: await this.maintenance.startReclaim() };
  }
}
