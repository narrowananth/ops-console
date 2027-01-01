import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import {
  type Connection,
  connectServerDatabaseSchema,
  containerActionSchema,
  createServerSchema,
  createServerTerminalSchema,
  type Server,
  type ServerAdmin,
  type ServerDatabase,
  type ServerSample,
  type ServerTerminal,
  type ServerUpdateRun,
  type ServerUpdates,
  type ServerWorkloads,
  serverHistoryQuerySchema,
  startServerUpdateSchema,
  trustServerSchema,
  updateServerSchema,
  workloadActionSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { ServerDatabasesService } from './server-databases.service';
import { ServerTerminalsService } from './server-terminals.service';
import { ServerUpdatesService } from './server-updates.service';
import { ServersService } from './servers.service';

const idParams = z.object({ id: z.string().min(1) });
const containerParams = idParams.extend({ name: z.string().min(1) });
const idOf = (params: unknown) => parseInput(idParams, params, 'params').id;

@Controller('servers')
export class ServersController {
  constructor(
    @Inject(ServersService) private readonly servers: ServersService,
    @Inject(ServerDatabasesService) private readonly databases: ServerDatabasesService,
    @Inject(ServerTerminalsService) private readonly terminals: ServerTerminalsService,
    @Inject(ServerUpdatesService) private readonly updates: ServerUpdatesService,
  ) {}

  @Get()
  async list(): Promise<{ data: Server[] }> {
    return { data: await this.servers.list() };
  }

  @Post()
  async create(@Body() body: unknown): Promise<{ data: Server }> {
    return { data: await this.servers.create(parseInput(createServerSchema, body, 'body')) };
  }

  @Patch(':id')
  async update(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Server }> {
    return { data: await this.servers.update(idOf(params), parseInput(updateServerSchema, body, 'body')) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    await this.servers.remove(idOf(params));
  }

  @Post(':id/trust')
  @HttpCode(200)
  async trust(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Server }> {
    const { fingerprint } = parseInput(trustServerSchema, body, 'body');
    return { data: await this.servers.trust(idOf(params), fingerprint) };
  }

  @Post(':id/checks')
  @HttpCode(200)
  async check(@Param() params: unknown): Promise<{ data: Server }> {
    return { data: await this.servers.check(idOf(params)) };
  }

  @Get(':id/admin')
  async admin(@Param() params: unknown): Promise<{ data: ServerAdmin }> {
    return { data: await this.servers.admin(idOf(params)) };
  }

  @Post(':id/restart')
  @HttpCode(200)
  async restart(@Param() params: unknown): Promise<{ data: Server }> {
    return { data: await this.servers.restart(idOf(params)) };
  }

  @Get(':id/updates')
  async listUpdates(@Param() params: unknown): Promise<{ data: ServerUpdates }> {
    return { data: await this.updates.list(idOf(params)) };
  }

  @Get(':id/updates/run')
  async updateRun(@Param() params: unknown): Promise<{ data: ServerUpdateRun | null }> {
    return { data: await this.updates.run(idOf(params)) };
  }

  @Post(':id/updates')
  @HttpCode(200)
  async startUpdate(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ServerUpdateRun | null }> {
    const { action } = parseInput(startServerUpdateSchema, body, 'body');
    return { data: await this.updates.start(idOf(params), action) };
  }

  @Post(':id/containers/:name/actions')
  @HttpCode(200)
  async container(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Server }> {
    const { id, name } = parseInput(containerParams, params, 'params');
    const { action } = parseInput(containerActionSchema, body, 'body');
    return { data: await this.servers.containerAction(id, name, action) };
  }

  @Get(':id/history')
  history(@Param() params: unknown, @Query() query: unknown): { data: ServerSample[] } {
    const { range } = parseInput(serverHistoryQuerySchema, query, 'query');
    return { data: this.servers.history(idOf(params), range) };
  }

  @Get(':id/workloads')
  async workloads(@Param() params: unknown): Promise<{ data: ServerWorkloads }> {
    return { data: await this.servers.workloads(idOf(params)) };
  }

  @Post(':id/workloads/actions')
  @HttpCode(204)
  async workload(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    await this.servers.workloadAction(idOf(params), parseInput(workloadActionSchema, body, 'body'));
  }

  @Get(':id/databases')
  async listDatabases(@Param() params: unknown): Promise<{ data: ServerDatabase[] }> {
    return { data: await this.databases.list(idOf(params)) };
  }

  @Post(':id/connections')
  async connect(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Connection }> {
    const given = parseInput(connectServerDatabaseSchema, body, 'body');
    return { data: await this.databases.connect(idOf(params), given) };
  }

  @Get(':id/terminals')
  listTerminals(@Param() params: unknown): { data: ServerTerminal[] } {
    return { data: this.terminals.list(idOf(params)) };
  }

  @Post(':id/terminals')
  async openTerminal(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ServerTerminal }> {
    return { data: await this.terminals.open(idOf(params), parseInput(createServerTerminalSchema, body, 'body')) };
  }
}

@Controller('server-terminals')
export class ServerTerminalsController {
  constructor(@Inject(ServerTerminalsService) private readonly terminals: ServerTerminalsService) {}

  @Delete(':id')
  @HttpCode(204)
  close(@Param() params: unknown): void {
    this.terminals.close(idOf(params));
  }
}
