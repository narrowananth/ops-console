import { Global, Module } from '@nestjs/common';
import { RestartContinuation } from './restart-continuation';
import { SettingsController } from './settings.controller';
import { SettingsRegistry } from './settings.registry';
import { SettingsService } from './settings.service';

@Global()
@Module({
  controllers: [SettingsController],
  providers: [SettingsRegistry, SettingsService, RestartContinuation],
  exports: [SettingsRegistry, SettingsService, RestartContinuation],
})
export class SettingsModule {}
