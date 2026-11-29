import { Body, Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import { kubeContextProdSchema, type LocalTool, localToolInstallSchema } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { LocalToolsService } from './local-tools';

/** The command line tools the Mac already has, shown on Integrations under On this Mac. */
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

  @Put('kubectl/prod')
  @HttpCode(204)
  markKubeContext(@Body() body: unknown): void {
    const { context, prod } = parseInput(kubeContextProdSchema, body, 'body');
    this.tools.markKubeContext(context, prod);
  }
}
