import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch } from '@nestjs/common';
import { type TriggerList, type TriggerView, triggerPatchSchema } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { TriggersService, triggerParam } from './triggers.service';

@Controller('triggers')
export class TriggersController {
  constructor(@Inject(TriggersService) private readonly triggers: TriggersService) {}

  @Get()
  list(): TriggerList {
    return this.triggers.list();
  }

  @Patch(':trigger')
  update(@Param('trigger') trigger: unknown, @Body() body: unknown): { data: TriggerView } {
    return { data: this.triggers.patch(triggerParam(trigger), parseInput(triggerPatchSchema, body, 'body')) };
  }

  /** Dismisses the notice of the upgrade from Playbooks. */
  @Delete('notice')
  @HttpCode(204)
  dismissNotice(): void {
    this.triggers.dismissNotice();
  }
}
