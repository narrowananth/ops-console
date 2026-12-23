import { Controller, Get, Inject, Query } from '@nestjs/common';
import { type FileMenu, fileMenuQuerySchema, type ProjectSearch, projectSearchQuerySchema } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { FileMenuService } from './file-menu.service';

/** The `@` menu above a Session's composer, and the command palette's Go to file. */
@Controller('file-menu')
export class FileMenuController {
  constructor(@Inject(FileMenuService) private readonly menu: FileMenuService) {}

  @Get()
  async list(@Query() query: unknown): Promise<{ data: FileMenu }> {
    return { data: await this.menu.menu(parseInput(fileMenuQuerySchema, query, 'query')) };
  }
}

/** The command palette's Search the Repo's files. */
@Controller('project-search')
export class ProjectSearchController {
  constructor(@Inject(FileMenuService) private readonly menu: FileMenuService) {}

  @Get()
  async search(@Query() query: unknown): Promise<{ data: ProjectSearch }> {
    return { data: await this.menu.search(parseInput(projectSearchQuerySchema, query, 'query')) };
  }
}
