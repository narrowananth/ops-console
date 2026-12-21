import { type DynamicModule, Module } from '@nestjs/common';
import { BackgroundActivityController } from './background-activity.controller';
import { BACKGROUND_OPTIONS, BackgroundActivityService, type BackgroundOptions } from './background-activity.service';
import { MaintenanceController } from './maintenance.controller';
import { MAINTENANCE_OPTIONS, type MaintenanceOptions, MaintenanceService } from './maintenance.service';

/** Resource levels, Keep awake, Reclaim and Background activity. Needs the agent module for its runs and accounts. */
@Module({})
export class MaintenanceModule {
  static forRoot(options: MaintenanceOptions & { background?: BackgroundOptions } = {}): DynamicModule {
    return {
      module: MaintenanceModule,
      controllers: [MaintenanceController, BackgroundActivityController],
      providers: [
        { provide: MAINTENANCE_OPTIONS, useValue: options },
        { provide: BACKGROUND_OPTIONS, useValue: options.background ?? {} },
        MaintenanceService,
        BackgroundActivityService,
      ],
      exports: [MaintenanceService, BackgroundActivityService],
    };
  }
}
