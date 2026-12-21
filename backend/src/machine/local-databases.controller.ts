import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { type FoundDatabase, ignoreFoundSchema, Scope } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { LocalDatabasesService } from './local-databases';

/** Databases on this machine that are not Connections yet, shown on Connections under On this machine. */
@RequiresScope(Scope.Connections)
@Controller('machine/local-databases')
export class LocalDatabasesController {
  constructor(@Inject(LocalDatabasesService) private readonly databases: LocalDatabasesService) {}

  @Get()
  list(): Promise<{ data: FoundDatabase[]; meta: { scanned_at: string } }> {
    return this.databases.list();
  }

  @Post('scan')
  @HttpCode(200)
  scan(): Promise<{ data: FoundDatabase[]; meta: { scanned_at: string } }> {
    return this.databases.scan();
  }

  @Post('ignore')
  @HttpCode(204)
  ignore(@Body() body: unknown): void {
    this.databases.ignore(parseInput(ignoreFoundSchema, body, 'body').key);
  }

  @Delete('ignore/:key')
  @HttpCode(204)
  unignore(@Param('key') key: string): void {
    this.databases.unignore(key);
  }
}
