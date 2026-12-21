import { type DynamicModule, Module } from '@nestjs/common';
import { MaintenanceController } from './maintenance.controller';
import { MAINTENANCE_OPTIONS, type MaintenanceOptions, MaintenanceService } from './maintenance.service';

/** Resource levels, Keep awake and Reclaim. Needs the agent module for its runs. */
@Module({})
export class MaintenanceModule {
  static forRoot(options: MaintenanceOptions = {}): DynamicModule {
    return {
      module: MaintenanceModule,
      controllers: [MaintenanceController],
      providers: [{ provide: MAINTENANCE_OPTIONS, useValue: options }, MaintenanceService],
      exports: [MaintenanceService],
    };
  }
}
