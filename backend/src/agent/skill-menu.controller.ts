import { Controller, Get, Inject, Query } from '@nestjs/common';
import { Scope, type SkillMenu, skillMenuQuerySchema } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { SkillMenuService } from './skill-menu.service';

/** The `$` menu above a Session's composer. */
@RequiresScope(Scope.Read)
@Controller('skill-menu')
export class SkillMenuController {
  constructor(@Inject(SkillMenuService) private readonly menu: SkillMenuService) {}

  @Get()
  async list(@Query() query: unknown): Promise<{ data: SkillMenu }> {
    return { data: await this.menu.menu(parseInput(skillMenuQuerySchema, query, 'query')) };
  }
}
