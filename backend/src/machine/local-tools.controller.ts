import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { type LocalTool, localToolInstallSchema, Scope } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { LocalToolsService } from './local-tools';

/** The command line tools the Mac already has, shown on Integrations under On this machine. */
@RequiresScope(Scope.Settings)
@Controller('machine/local-tools')
export class LocalToolsController {
  constructor(@Inject(LocalToolsService) private readonly tools: LocalToolsService) {}

  @Get()
  async list(): Promise<{ data: LocalTool[] }> {
    return { data: await this.tools.list() };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(): Promise<{ data: LocalTool[] }> {
    return { data: await this.tools.refresh() };
  }

  @Post('install')
  @HttpCode(202)
  async install(@Body() body: unknown): Promise<{ data: LocalTool[] }> {
    return { data: await this.tools.install(parseInput(localToolInstallSchema, body, 'body').ids) };
  }
}
