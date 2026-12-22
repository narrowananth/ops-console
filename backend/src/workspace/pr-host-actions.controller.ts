import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  approveRunsSchema,
  autoMergeSchema,
  createPullRequestViewSchema,
  editCommentSchema,
  editPullRequestSchema,
  linkPullRequestSchema,
  type OpenedRevert,
  type PrArtifact,
  type PrCheck,
  type PrComment,
  type PrCommitDiff,
  type PrOptions,
  type PullRequestDetail,
  type PullRequestPreview,
  type PullRequestView,
  pullRequestPreviewQuerySchema,
  reactSchema,
  Scope,
  type Session,
  setLabelsSchema,
  setReviewersSchema,
  setStarSchema,
  setViewedSchema,
  startPrFixSchema,
  updateBranchSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { PrFixSessionsService } from './pr-fix-sessions.service';
import { PrHostActionsService } from './pr-host-actions.service';
import { PrLinksService } from './pr-links.service';
import { PrSavedViewsService } from './pr-saved-views.service';

const repoParams = z.object({ repo: z.string().min(1) });
const pullParams = repoParams.extend({ number: z.coerce.number().int().min(1) });
const commentParams = pullParams.extend({ comment_id: z.string().min(1) });
const SHA = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{7,64}$/i, 'a commit id');
const commitParams = pullParams.extend({ sha: SHA });
const commitDiffQuery = z.object({
  from: SHA.optional(),
  ignore_whitespace: z.enum(['true', 'false']).optional(),
});
const viewParams = z.object({ id: z.string().min(1) });

/** The operator's pull request actions beyond reading, commenting, reviewing and merging, and the saved list views. */
@RequiresScope(Scope.Sessions)
@Controller()
export class PrHostActionsController {
  constructor(
    @Inject(PrHostActionsService) private readonly actions: PrHostActionsService,
    @Inject(PrSavedViewsService) private readonly views: PrSavedViewsService,
    @Inject(PrFixSessionsService) private readonly fixes: PrFixSessionsService,
    @Inject(PrLinksService) private readonly links: PrLinksService,
  ) {}

  /** Title, description, draft or ready, closed or open. */
  @Patch('repos/:repo/pull-requests/:number')
  async edit(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.actions.edit(repo, number, parseInput(editPullRequestSchema, body, 'body')) };
  }

  @Put('repos/:repo/pull-requests/:number/reviewers')
  async reviewers(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const { reviewers } = parseInput(setReviewersSchema, body, 'body');
    return { data: await this.actions.setReviewers(repo, number, reviewers) };
  }

  @Put('repos/:repo/pull-requests/:number/labels')
  async labels(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const { labels } = parseInput(setLabelsSchema, body, 'body');
    return { data: await this.actions.setLabels(repo, number, labels) };
  }

  @Get('repos/:repo/pull-request-options')
  async options(@Param() params: unknown): Promise<{ data: PrOptions }> {
    const { repo } = parseInput(repoParams, params, 'params');
    return { data: await this.actions.options(repo) };
  }

  @Delete('repos/:repo/pull-requests/:number/branch')
  async deleteBranch(@Param() params: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.actions.deleteBranch(repo, number) };
  }

  @Post('repos/:repo/pull-requests/:number/update-branch')
  @HttpCode(200)
  async updateBranch(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const { expected_head_sha } = parseInput(updateBranchSchema, body, 'body');
    return { data: await this.actions.updateBranch(repo, number, expected_head_sha) };
  }

  @Put('repos/:repo/pull-requests/:number/auto-merge')
  async autoMerge(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const { method, expected_head_sha } = parseInput(autoMergeSchema, body, 'body');
    return { data: await this.actions.setAutoMerge(repo, number, method, expected_head_sha) };
  }

  @Delete('repos/:repo/pull-requests/:number/auto-merge')
  async autoMergeOff(@Param() params: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.actions.setAutoMerge(repo, number, null, null) };
  }

  /** Opens a pull request that reverts this merged one. */
  @Post('repos/:repo/pull-requests/:number/revert')
  @HttpCode(201)
  async revert(@Param() params: unknown): Promise<{ data: OpenedRevert }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.actions.revert(repo, number) };
  }

  @Put('repos/:repo/pull-requests/:number/comments/:comment_id/body')
  async editComment(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PrComment }> {
    const { repo, number, comment_id } = parseInput(commentParams, params, 'params');
    const input = parseInput(editCommentSchema, body, 'body');
    return { data: await this.actions.editComment(repo, number, comment_id, input.body) };
  }

  @Post('repos/:repo/pull-requests/:number/comments/:comment_id/reactions')
  @HttpCode(200)
  async react(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PrComment }> {
    const { repo, number, comment_id } = parseInput(commentParams, params, 'params');
    const { reaction, on } = parseInput(reactSchema, body, 'body');
    return { data: await this.actions.react(repo, number, comment_id, reaction, on) };
  }

  @Put('repos/:repo/pull-requests/:number/viewed')
  async viewed(@Param() params: unknown, @Body() body: unknown): Promise<{ data: string[] }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const input = parseInput(setViewedSchema, body, 'body');
    return { data: await this.actions.setViewed(repo, number, input.path, input.viewed) };
  }

  @Get('repos/:repo/pull-requests/:number/checks')
  async checks(@Param() params: unknown): Promise<{ data: PrCheck[]; meta: { next_cursor: null } }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.actions.checks(repo, number), meta: { next_cursor: null } };
  }

  /** Fix failing checks, Resolve conflicts or Fix this finding: a Repo Session on the branch, told what to fix. */
  @Post('repos/:repo/pull-requests/:number/fix-sessions')
  @HttpCode(201)
  async fix(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Session }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.fixes.start(repo, number, parseInput(startPrFixSchema, body, 'body')) };
  }

  @Get('repos/:repo/pull-requests/:number/artifacts')
  async artifacts(@Param() params: unknown): Promise<{ data: PrArtifact[]; meta: { next_cursor: null } }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.actions.artifacts(repo, number), meta: { next_cursor: null } };
  }

  @Post('repos/:repo/pull-requests/:number/approve-runs')
  @HttpCode(204)
  async approveRuns(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const { run_ids } = parseInput(approveRunsSchema, body, 'body');
    await this.actions.approveRuns(repo, number, run_ids);
  }

  /** One commit's changes, or with `from`, the head's since that commit. */
  @Get('repos/:repo/pull-requests/:number/commits/:sha/diff')
  async commitDiff(@Param() params: unknown, @Query() query: unknown): Promise<{ data: PrCommitDiff }> {
    const { repo, number, sha } = parseInput(commitParams, params, 'params');
    const { from, ignore_whitespace } = parseInput(commitDiffQuery, query ?? {}, 'query');
    return {
      data: await this.actions.commitDiff(repo, number, sha, {
        from: from ?? null,
        ignoreWhitespace: ignore_whitespace === 'true',
      }),
    };
  }

  @Get('repos/:repo/star')
  async starred(@Param() params: unknown): Promise<{ data: { starred: boolean } }> {
    const { repo } = parseInput(repoParams, params, 'params');
    return { data: { starred: await this.actions.starred(repo) } };
  }

  @Put('repos/:repo/star')
  async star(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { starred: boolean } }> {
    const { repo } = parseInput(repoParams, params, 'params');
    const { starred } = parseInput(setStarSchema, body, 'body');
    return { data: { starred: await this.actions.star(repo, starred) } };
  }

  @Get('pull-request-views')
  listViews(): { data: PullRequestView[]; meta: { next_cursor: null } } {
    return { data: this.views.list(), meta: { next_cursor: null } };
  }

  @Post('pull-request-views')
  @HttpCode(201)
  createView(@Body() body: unknown): { data: PullRequestView } {
    const { name, filters } = parseInput(createPullRequestViewSchema, body, 'body');
    return { data: this.views.create(name, filters) };
  }

  @Delete('pull-request-views/:id')
  @HttpCode(204)
  removeView(@Param() params: unknown): void {
    this.views.remove(parseInput(viewParams, params, 'params').id);
  }

  /** A pull request a chat link names, for its hover card. */
  @Get('pull-request-preview')
  async preview(@Query() query: unknown): Promise<{ data: PullRequestPreview }> {
    const { url } = parseInput(pullRequestPreviewQuerySchema, query ?? {}, 'query');
    return { data: await this.links.preview(url) };
  }

  /** Adds a pull request of the Session's Repo, by its address, to the Session's pull requests. */
  @Post('sessions/:id/linked-pull-requests')
  @HttpCode(201)
  async link(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Session }> {
    const { id } = parseInput(viewParams, params, 'params');
    const { url } = parseInput(linkPullRequestSchema, body, 'body');
    return { data: await this.links.link(id, url) };
  }
}
