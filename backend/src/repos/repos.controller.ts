import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  type Branch,
  cloneRepoSchema,
  type IssueTracker,
  importRepoSchema,
  pickFolderSchema,
  type Repo,
  removeRepoQuerySchema,
  renameRepoSchema,
  Scope,
} from '@ops-console/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { FOLDER_PICKER, type FolderPicker } from './folder-picker';
import { OPEN_PR_BRANCHES, type OpenPrBranches } from './open-pr-branches';
import { ReposService } from './repos.service';

const idParams = z.object({ id: z.string().min(1) });

@RequiresScope(Scope.Settings)
@Controller('repos')
export class ReposController {
  constructor(
    @Inject(ReposService) private readonly repos: ReposService,
    @Inject(FOLDER_PICKER) private readonly picker: FolderPicker,
    @Optional() @Inject(OPEN_PR_BRANCHES) private readonly openPrs?: OpenPrBranches,
  ) {}

  @Get()
  list() {
    return this.repos.list();
  }

  /**
   * Opens the folder dialog on this machine; with no body it picks one or more git repositories. A body can ask for one
   * folder and say what the dialog asks. Nothing is imported: the paths go back to the UI.
   */
  @Post('pick-folder')
  @HttpCode(200)
  async pickFolder(@Body() body: unknown): Promise<{ data: { paths: string[] } }> {
    const options = parseInput(pickFolderSchema, body ?? {}, 'body');
    return { data: { paths: await this.picker.pick(options) } };
  }

  /** Clones a repository into the clone folder and imports it. A browser that stops waiting ends the clone. */
  @Post('clone')
  async clone(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<{ data: Repo }> {
    const input = parseInput(cloneRepoSchema, body, 'body');
    const stop = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) stop.abort();
    });
    return { data: await this.repos.clone(input, stop.signal) };
  }

  @Post()
  async import(@Body() body: unknown): Promise<{ data: Repo }> {
    return { data: await this.repos.import(parseInput(importRepoSchema, body, 'body').path) };
  }

  @Patch(':id')
  async rename(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Repo }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.repos.update(id, parseInput(renameRepoSchema, body, 'body')) };
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param() params: unknown, @Query() query: unknown): void {
    const { id } = parseInput(idParams, params, 'params');
    this.repos.remove(id, parseInput(removeRepoQuerySchema, query, 'query').sessions);
  }

  /** Where Open issues goes for the Repo; null hides it. */
  @Get(':id/issue-tracker')
  async issueTracker(@Param() params: unknown): Promise<{ data: IssueTracker | null }> {
    return { data: await this.repos.issueTracker(parseInput(idParams, params, 'params').id) };
  }

  @Get(':id/branches')
  async branches(@Param() params: unknown): Promise<{ data: Branch[] }> {
    const { id } = parseInput(idParams, params, 'params');
    const [branches, withPr] = await Promise.all([
      this.repos.branches(id),
      this.openPrs?.forRepo(id) ?? new Set<string>(),
    ]);
    return { data: branches.map((branch) => ({ ...branch, has_open_pr: withPr.has(branch.name) })) };
  }
}
