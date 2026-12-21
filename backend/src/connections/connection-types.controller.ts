import { Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { type ConnectionTypeState, Scope } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { ConnectionTypesService } from './connection-types.service';

const idParams = z.object({ id: z.string().min(1) });

/** The Connection type catalog's install states; the rest of each entry the browser reads from the shared catalog. */
@RequiresScope(Scope.Connections)
@Controller('connection-types')
export class ConnectionTypesController {
  constructor(@Inject(ConnectionTypesService) private readonly types: ConnectionTypesService) {}

  @Get()
  async list(): Promise<{ data: ConnectionTypeState[] }> {
    return { data: await this.types.list() };
  }

  @Post(':id/install')
  @HttpCode(202)
  async install(@Param() params: unknown): Promise<{ data: ConnectionTypeState }> {
    return { data: await this.types.install(parseInput(idParams, params, 'params').id) };
  }
}
