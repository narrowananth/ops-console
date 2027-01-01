import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import {
  type Connection,
  type ConnectionTestResult,
  createConnectionSchema,
  editConnectionSchema,
  HealthStatus,
  testConnectionSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { ConnectionsService, checkFailed } from './connections.service';

const idParams = z.object({ id: z.string().min(1) });

@Controller('connections')
export class ConnectionsController {
  constructor(@Inject(ConnectionsService) private readonly connections: ConnectionsService) {}

  @Get()
  list() {
    return this.connections.list();
  }

  @Post()
  async create(@Body() body: unknown): Promise<{ data: Connection }> {
    return { data: await this.connections.create(parseInput(createConnectionSchema, body, 'body')) };
  }

  @Post('tests')
  @HttpCode(200)
  async test(@Body() body: unknown): Promise<{ data: ConnectionTestResult }> {
    const { type, config, secret, ...through } = parseInput(testConnectionSchema, body, 'body');
    return { data: await this.connections.test(type, config, secret ?? null, through) };
  }

  @Patch(':id')
  async update(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Connection }> {
    const { id } = parseInput(idParams, params, 'params');
    const { check, ...change } = parseInput(editConnectionSchema, body, 'body');
    if (check && this.connections.couldStop(id, change)) {
      const result = await this.connections.testChange(id, change);
      if (result.status !== HealthStatus.Ok) throw checkFailed(result);
    }
    return { data: await this.connections.update(id, change) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    await this.connections.remove(parseInput(idParams, params, 'params').id);
  }

  @Post(':id/checks')
  @HttpCode(200)
  async check(@Param() params: unknown) {
    return { data: await this.connections.reconnect(parseInput(idParams, params, 'params').id) };
  }
}
