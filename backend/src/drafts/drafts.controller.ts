import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import { type Draft, type DraftSaved, draftSchema } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { DraftsService } from './drafts.service';

@Controller('drafts')
export class DraftsController {
  constructor(@Inject(DraftsService) private readonly drafts: DraftsService) {}

  @Get()
  list(): { data: Draft[] } {
    return { data: this.drafts.list() };
  }

  @Put()
  save(@Body() body: unknown): { data: DraftSaved } {
    return { data: { saved: this.drafts.save(parseInput(draftSchema, body, 'body')) } };
  }
}
