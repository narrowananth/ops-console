import { readFile } from 'node:fs/promises';
import path from 'node:path';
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
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  type Branch,
  browseFoldersQuerySchema,
  cloneRepoSchema,
  ErrorCode,
  type FolderBrowse,
  type FolderImport,
  type IssueTracker,
  importFolderSchema,
  importRepoSchema,
  LayoutCommandKind,
  layoutApprovalBodySchema,
  type NewRepoResult,
  newRepoSchema,
  PROJECT_FILE_NAME,
  pickFolderSchema,
  publishRepoSchema,
  type Repo,
  removeRepoQuerySchema,
  renameRepoSchema,
  repoActionsBodySchema,
  Scope,
} from '@ops-console/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { FOLDER_PICKER, type FolderPicker } from './folder-picker';
import { OPEN_PR_BRANCHES, type OpenPrBranches } from './open-pr-branches';
import { checkActionNames, ProjectFileService } from './project-file.service';
import { ReposService } from './repos.service';

const idParams = z.object({ id: z.string().min(1) });
const cloneParams = z.object({ clone_id: z.string().min(1) });
const layoutParams = z.object({ id: z.string().min(1), kind: z.enum(LayoutCommandKind) });

@RequiresScope(Scope.Settings)
@Controller('repos')
export class ReposController {
  constructor(
    @Inject(ReposService) private readonly repos: ReposService,
    @Inject(FOLDER_PICKER) private readonly picker: FolderPicker,
    @Inject(ProjectFileService) private readonly projectFile: ProjectFileService,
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

  /** Stops a clone the Repos page started with this id. */
  @Delete('clones/:clone_id')
  @HttpCode(204)
  cancelClone(@Param() params: unknown): void {
    const { clone_id } = parseInput(cloneParams, params, 'params');
    if (!this.repos.cancelClone(clone_id)) throw new ApiError(404, ErrorCode.NotFound, 'no clone of that id runs');
  }

  /** Publishes a Repo with no `origin` as a private GitHub repository and pushes it. */
  @Post(':id/publish')
  @HttpCode(200)
  async publish(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Repo }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.repos.publish(id, parseInput(publishRepoSchema, body, 'body').name) };
  }

  @Post()
  async import(@Body() body: unknown): Promise<{ data: Repo }> {
    return { data: await this.repos.import(parseInput(importRepoSchema, body, 'body').path) };
  }

  /** The folders inside a folder of this machine, for the command palette's Local folder. */
  @Get('browse')
  async browse(@Query() query: unknown): Promise<{ data: FolderBrowse }> {
    return { data: await this.repos.browse(parseInput(browseFoldersQuerySchema, query, 'query').path) };
  }

  /** A new repository in the clone folder, imported, and published to GitHub when asked. */
  @Post('new')
  async create(@Body() body: unknown): Promise<{ data: NewRepoResult }> {
    return { data: await this.repos.create(parseInput(newRepoSchema, body, 'body')) };
  }

  @Get(':id')
  async get(@Param() params: unknown): Promise<{ data: Repo }> {
    return { data: await this.repos.get(parseInput(idParams, params, 'params').id) };
  }

  /** Imports the repositories inside a folder that is no repository, leaving out what its Project file ignores. */
  @Post('folder-imports')
  async importFolder(@Body() body: unknown): Promise<{ data: FolderImport }> {
    return { data: await this.repos.importFolder(parseInput(importFolderSchema, body, 'body').path) };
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

  /** The Repo's own Actions, replaced as a whole; the Project file's follow them. */
  @Put(':id/actions')
  async setActions(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Repo }> {
    const { id } = parseInput(idParams, params, 'params');
    const { actions } = parseInput(repoActionsBodySchema, body, 'body');
    checkActionNames(actions);
    await this.repos.get(id);
    this.projectFile.setActions(id, actions);
    return { data: await this.repos.get(id) };
  }

  /** The Repo's `ops-console.json` as text, for the Viewer. */
  @Get(':id/project-file')
  async projectFileText(@Param() params: unknown): Promise<{ data: { name: string; text: string } }> {
    const { id } = parseInput(idParams, params, 'params');
    const repo = await this.repos.get(id);
    const text = await readFile(path.join(repo.path, PROJECT_FILE_NAME), 'utf8').catch(() => null);
    if (text === null) throw new ApiError(404, ErrorCode.NotFound, `${repo.name} has no ${PROJECT_FILE_NAME}`);
    return { data: { name: PROJECT_FILE_NAME, text } };
  }

  /** The operator approves the exact text of a Worktree layout command they read. */
  @Post(':id/layout-approvals')
  @HttpCode(204)
  async approveLayout(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { id } = parseInput(idParams, params, 'params');
    const { kind, command } = parseInput(layoutApprovalBodySchema, body, 'body');
    await this.projectFile.approve(this.repos.rowOf(id), kind, command);
  }

  @Delete(':id/layout-approvals/:kind')
  @HttpCode(204)
  revokeLayout(@Param() params: unknown): void {
    const { id, kind } = parseInput(layoutParams, params, 'params');
    this.repos.rowOf(id);
    this.projectFile.revoke(id, kind);
  }

  /** The Repo's icon: the Project file's `iconPath`, then the usual places; 404 when it has none. */
  @Get(':id/icon')
  async icon(@Param() params: unknown, @Res() res: Response): Promise<void> {
    const { id } = parseInput(idParams, params, 'params');
    const icon = await this.projectFile.icon(this.repos.rowOf(id));
    if (icon === null) throw new ApiError(404, ErrorCode.NotFound, 'the Repo has no icon');
    res.setHeader('content-type', icon.type);
    res.setHeader('cache-control', 'no-cache');
    // An SVG drawn as an image runs no script, and this keeps one opened on its own from running any either.
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.send(await readFile(icon.file));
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
