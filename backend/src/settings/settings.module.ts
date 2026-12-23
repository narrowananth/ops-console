import { Global, Module } from '@nestjs/common';
import { RepoSettingsController } from './repo-settings.controller';
import { RepoSettingsService } from './repo-settings.service';
import { RestartContinuation } from './restart-continuation';
import { SettingsController } from './settings.controller';
import { SettingsRegistry } from './settings.registry';
import { SettingsService } from './settings.service';

@Global()
@Module({
  controllers: [SettingsController, RepoSettingsController],
  providers: [SettingsRegistry, SettingsService, RepoSettingsService, RestartContinuation],
  exports: [SettingsRegistry, SettingsService, RepoSettingsService, RestartContinuation],
})
export class SettingsModule {}
