import { Body, Controller, Get, Inject, Patch } from '@nestjs/common';
import { Scope, type Settings, settingsPatchSchema } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { SettingsService } from './settings.service';

@RequiresScope(Scope.Settings)
@Controller('settings')
export class SettingsController {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  @Get()
  get(): { data: Settings } {
    return { data: this.settings.read() };
  }

  @Patch()
  patch(@Body() body: unknown): { data: Settings } {
    return { data: this.settings.update(parseInput(settingsPatchSchema, body, 'body')) };
  }
}
