import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  createProcessBodySchema,
  type LocalServer,
  openTerminalFileBodySchema,
  openTerminalUrlBodySchema,
  type ProjectAction,
  Scope,
  type Scripts,
  type SessionProcess,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { ProcessesService } from './processes.service';
import { ProjectScriptsService } from './project-scripts.service';

const idParams = z.object({ id: z.string().min(1) });
const serverParams = z.object({ id: z.string().min(1), port: z.coerce.number().int().min(1).max(65535) });
const actionParams = z.object({ id: z.string().min(1), actionId: z.string().min(1).max(60) });
const scriptsQuery = z.object({ folder: z.string().min(1).max(4096).optional() });

@RequiresScope(Scope.Terminal)
@Controller()
export class ProcessesController {
  constructor(
    @Inject(ProcessesService) private readonly processes: ProcessesService,
    @Inject(ProjectScriptsService) private readonly actions: ProjectScriptsService,
  ) {}

  /** The Session Repo's Actions, read from its worktree's `ops-console.json` now, with the file's error. */
  @Get('sessions/:id/actions')
  async listActions(@Param() params: unknown): Promise<{ data: ProjectAction[]; meta: { error: string | null } }> {
    const { actions, error } = await this.actions.list(parseInput(idParams, params, 'params').id);
    return { data: actions, meta: { error } };
  }

  /** Runs an Action as a Session process: the Session panel's Run, the dock's menu, its `script.<id>.run` command. */
  @Post('sessions/:id/actions/:actionId/runs')
  async runAction(@Param() params: unknown): Promise<{ data: SessionProcess }> {
    const { id, actionId } = parseInput(actionParams, params, 'params');
    return { data: await this.actions.run(id, actionId) };
  }

  @Get('sessions/:id/processes')
  list(@Param() params: unknown): { data: SessionProcess[] } {
    return { data: this.processes.list(parseInput(idParams, params, 'params').id) };
  }

  @Post('sessions/:id/processes')
  async start(@Param() params: unknown, @Body() body: unknown): Promise<{ data: SessionProcess }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.processes.start(id, parseInput(createProcessBodySchema, body, 'body')) };
  }

  @Post('processes/:id/stop')
  @HttpCode(200)
  async stop(@Param() params: unknown): Promise<{ data: SessionProcess }> {
    return { data: await this.processes.stop(parseInput(idParams, params, 'params').id) };
  }

  @Post('processes/:id/restart')
  @HttpCode(200)
  async restart(@Param() params: unknown): Promise<{ data: SessionProcess }> {
    return { data: await this.processes.restart(parseInput(idParams, params, 'params').id) };
  }

  /** A file a terminal printed, opened in the operator's editor at its line: the terminal's Cmd-click on a path. */
  @Post('processes/:id/open-file')
  @HttpCode(204)
  async openFile(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { id } = parseInput(idParams, params, 'params');
    await this.processes.openFile(id, parseInput(openTerminalFileBodySchema, body, 'body').candidates);
  }

  /** An address a program in the terminal opened through `$BROWSER`, for the Session's Browser panel. */
  @Post('processes/:id/open-url')
  @HttpCode(204)
  openUrl(@Param() params: unknown, @Body() body: unknown): void {
    const { id } = parseInput(idParams, params, 'params');
    this.processes.openUrl(id, parseInput(openTerminalUrlBodySchema, body, 'body').url);
  }

  @Delete('processes/:id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    await this.processes.remove(parseInput(idParams, params, 'params').id);
  }

  @Get('sessions/:id/scripts')
  async scripts(@Param() params: unknown, @Query() query: unknown): Promise<{ data: Scripts }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.processes.scripts(id, parseInput(scriptsQuery, query, 'query').folder) };
  }

  @Post('sessions/:id/local-servers/:port/stop')
  @HttpCode(204)
  async stopServer(@Param() params: unknown): Promise<void> {
    const { id, port } = parseInput(serverParams, params, 'params');
    await this.processes.stopServer(id, port);
  }

  @Get('sessions/:id/local-servers')
  async localServers(@Param() params: unknown): Promise<{ data: { servers: LocalServer[] } }> {
    return { data: { servers: await this.processes.localServers(parseInput(idParams, params, 'params').id) } };
  }
}
