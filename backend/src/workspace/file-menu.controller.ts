import { Controller, Get, Inject, Query } from '@nestjs/common';
import { type FileMenu, fileMenuQuerySchema, Scope } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { FileMenuService } from './file-menu.service';

/** The `@` menu above a Session's composer. */
@RequiresScope(Scope.Read)
@Controller('file-menu')
export class FileMenuController {
  constructor(@Inject(FileMenuService) private readonly menu: FileMenuService) {}

  @Get()
  async list(@Query() query: unknown): Promise<{ data: FileMenu }> {
    return { data: await this.menu.menu(parseInput(fileMenuQuerySchema, query, 'query')) };
  }
}
