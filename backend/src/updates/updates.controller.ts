import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { checkUpdatesSchema, installUpdateSchema, Scope, type UpdateState } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { UpdatesService } from './updates.service';

@RequiresScope(Scope.Settings)
@Controller('updates')
export class UpdatesController {
  constructor(@Inject(UpdatesService) private readonly updates: UpdatesService) {}

  @Get()
  get(): { data: UpdateState } {
    return { data: this.updates.state() };
  }

  @Post('checks')
  @HttpCode(200)
  async check(@Body() body: unknown): Promise<{ data: UpdateState }> {
    const { channel } = parseInput(checkUpdatesSchema, body ?? {}, 'body');
    return { data: await this.updates.check(channel) };
  }

  @Post()
  @HttpCode(202)
  async install(@Body() body: unknown): Promise<{ data: UpdateState }> {
    return { data: await this.updates.install(parseInput(installUpdateSchema, body, 'body')) };
  }
}
