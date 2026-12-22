import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  type CommittedSession,
  checkoutSchema,
  commitSessionSchema,
  type DiffCommits,
  type DiffRefs,
  ErrorCode,
  GitAction,
  type GitActionResult,
  gitActionRequestSchema,
  mergePullRequestSchema,
  moveWorkspaceSchema,
  openFolderSchema,
  openPullRequestSchema,
  type PrAgentReview,
  type PrComment,
  type PrFileContent,
  type PullRequest,
  type PullRequestDetail,
  type PullRequestDraft,
  type PushHooks,
  postCommentSchema,
  prFileQuerySchema,
  pullRequestDraftRequestSchema,
  pullRequestQuerySchema,
  pushHookApprovalSchema,
  type ReviewGuide,
  refreshPullRequestsSchema,
  resolveCommentSchema,
  reviewPullRequestSchema,
  Scope,
  type Session,
  type SessionDiff,
  type SessionFile,
  type SessionPullRequest,
  saveSessionFileBodySchema,
  sessionDiffQuerySchema,
  sessionFileQuerySchema,
  startPrActionSchema,
  type WorktreeSetup,
} from '@ops-console/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { serveFile } from '../common/serve-file';
import { RequiresScope } from '../remote/route-scope';
import { AgentReviewsService } from './agent-reviews.service';
import { GitActionsService } from './git-actions.service';
import { PrActionsService } from './pr-actions.service';
import { PullRequestOpeningService } from './pull-request-opening.service';
import { PullRequestsService } from './pull-requests.service';
import { ReviewGuidesService } from './review-guides.service';
import { SessionDiffs } from './session-diffs.service';
import { WorkspaceSessionsService } from './workspace-sessions.service';
import { WorktreeSetups } from './worktree-setups';

const sessionParams = z.object({ id: z.string().min(1) });
const diffTargetQuery = z.object({
  repo_id: z.string().optional(),
  base: z.string().trim().min(1).max(255).optional(),
});
const sessionMediaQuery = z.object({ path: z.string().trim().min(1).max(4096), repo_id: z.string().optional() });
const repoParams = z.object({ repo: z.string().min(1) });
const pullParams = z.object({ repo: z.string().min(1), number: z.coerce.number().int().min(1) });
const commentParams = pullParams.extend({ comment_id: z.string().min(1) });

const rawFileQuery = z.object({ path: z.string().trim().min(1).max(4096), repo_id: z.string().optional() });

/** Moving a `repo` Session's branch, and what its branch changes. */
@RequiresScope(Scope.Sessions)
@Controller('sessions')
export class WorkspaceSessionsController {
  constructor(
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(PullRequestOpeningService) private readonly opening: PullRequestOpeningService,
    @Inject(SessionDiffs) private readonly diffs: SessionDiffs,
    @Inject(GitActionsService) private readonly actions: GitActionsService,
    @Inject(WorktreeSetups) private readonly setups: WorktreeSetups,
  ) {}

  @Post(':id/checkout')
  @HttpCode(200)
  async checkout(
    @Param() params: unknown,
    @Body() body: unknown,
  ): Promise<{ data: { session: Session; stashed: boolean } }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const input = parseInput(checkoutSchema, body, 'body');
    return { data: await this.workspace.checkout(id, input.branch, input.create) };
  }

  /** Commits every change in the Session's checkout, running the Repo's commit hooks: Commit as a Git action. */
  @Post(':id/commit')
  async commit(@Param() params: unknown, @Body() body: unknown): Promise<{ data: CommittedSession }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const input = parseInput(commitSessionSchema, body ?? {}, 'body');
    const done = await this.actions.run(id, {
      action: GitAction.Commit,
      new_branch: input.new_branch,
      ...(input.message ? { message: input.message } : {}),
    });
    if (done.commit === null) throw new ApiError(409, ErrorCode.InvalidState, 'Nothing to commit');
    return { data: { ...done.commit, branch: done.branch } };
  }

  /** Pushes the Session's branch to origin, never forced: Push as a Git action. */
  @Post(':id/push')
  @HttpCode(200)
  async push(@Param() params: unknown): Promise<{ data: { branch: string } }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const done = await this.actions.run(id, { action: GitAction.Push, new_branch: false });
    return { data: { branch: done.branch } };
  }

  /** Runs a Git action in the Session's checkout or an Opened Repo's; its steps stream as `git_action.progressed`. */
  @Post(':id/git-actions')
  @HttpCode(200)
  async gitAction(@Param() params: unknown, @Body() body: unknown): Promise<{ data: GitActionResult }> {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: await this.actions.run(id, parseInput(gitActionRequestSchema, body, 'body')) };
  }

  /** The `pre-push` hook a push from the checkout would run; null for none. */
  @Get(':id/push-hooks')
  async pushHooks(@Param() params: unknown, @Query() query: unknown): Promise<{ data: PushHooks | null }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const { repo_id } = parseInput(diffTargetQuery, query ?? {}, 'query');
    return { data: await this.actions.pushHooks(id, repo_id) };
  }

  /** The Setup card: the making of the Session's worktree and its Setup script; null when there is nothing to show. */
  @Get(':id/worktree-setup')
  async worktreeSetup(@Param() params: unknown): Promise<{ data: WorktreeSetup | null }> {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: await this.setups.read(id) };
  }

  /** Stops the Session's running Setup script. */
  @Post(':id/worktree-setup/cancel')
  @HttpCode(200)
  async cancelWorktreeSetup(@Param() params: unknown): Promise<{ data: WorktreeSetup | null }> {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: await this.setups.cancel(id) };
  }

  /** Moves the Session between its Session worktree and the Repo folder. */
  @Post(':id/workspace')
  @HttpCode(200)
  async moveWorkspace(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Session }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const { mode } = parseInput(moveWorkspaceSchema, body, 'body');
    return { data: await this.workspace.moveWorkspace(id, mode) };
  }

  /**
   * Opens the Session's worktree in the editor or the file manager of the machine the daemon runs on; with `path`, a
   * file in it (the Diff panel's file links), and with `repo_id`, an Opened Repo's folder instead.
   */
  @Post(':id/open-folder')
  @HttpCode(204)
  async openFolder(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { id } = parseInput(sessionParams, params, 'params');
    const input = parseInput(openFolderSchema, body, 'body');
    const at = { editor: input.editor, line: input.line, column: input.column };
    if (input.path === undefined && input.repo_id === undefined) await this.workspace.openFolder(id, input.target, at);
    else await this.diffs.open(id, input.target, input.path, input.repo_id, at);
  }

  /** One file of the Session's folder or an Opened Repo's: the working tree's, a commit's or a turn's version. */
  @Get(':id/file')
  async file(@Param() params: unknown, @Query() query: unknown): Promise<{ data: SessionFile }> {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: await this.diffs.file(id, parseInput(sessionFileQuerySchema, query ?? {}, 'query')) };
  }

  /** A file of the Session's folder as bytes, for the Viewer's previews. */
  @Get(':id/file/raw')
  async rawFile(
    @Param() params: unknown,
    @Query() query: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const { id } = parseInput(sessionParams, params, 'params');
    serveFile(request, response, await this.diffs.raw(id, parseInput(rawFileQuery, query ?? {}, 'query')));
  }

  /** The operator's edit of a file of the Session's folder, saved from its File tab; 409 when it changed on disk since. */
  @Put(':id/file')
  async saveFile(@Param() params: unknown, @Body() body: unknown): Promise<{ data: SessionFile }> {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: await this.diffs.save(id, parseInput(saveSessionFileBodySchema, body, 'body')) };
  }

  /** An image in the Session's folder or an Opened Repo's, for a reply that shows it inline. */
  @Get(':id/media')
  async media(@Param() params: unknown, @Query() query: unknown, @Req() request: Request, @Res() response: Response) {
    const { id } = parseInput(sessionParams, params, 'params');
    const { path, repo_id } = parseInput(sessionMediaQuery, query ?? {}, 'query');
    serveFile(request, response, await this.diffs.media(id, path, repo_id));
  }

  /** The Diff panel's changes: Changes (the default), Uncommitted, one commit, or one turn. */
  @Get(':id/diff')
  async diff(@Param() params: unknown, @Query() query: unknown): Promise<{ data: SessionDiff }> {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: await this.diffs.diff(id, parseInput(sessionDiffQuerySchema, query ?? {}, 'query')) };
  }

  /** The branch's own commits since it forked from its base, newest first, at most 100. */
  @Get(':id/diff/commits')
  async diffCommits(@Param() params: unknown, @Query() query: unknown): Promise<{ data: DiffCommits }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const { repo_id, base } = parseInput(diffTargetQuery, query ?? {}, 'query');
    return { data: await this.diffs.commits(id, repo_id, base) };
  }

  /** The refs Changes can compare with. */
  @Get(':id/diff/refs')
  async diffRefs(@Param() params: unknown, @Query() query: unknown): Promise<{ data: DiffRefs }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const { repo_id } = parseInput(diffTargetQuery, query ?? {}, 'query');
    return { data: await this.diffs.refs(id, repo_id) };
  }

  /**
   * The open pull request of the Session's branch, or whether one can be opened, and the checkout's counts; with
   * `repo_id`, an Opened Repo's.
   */
  @Get(':id/pull-request')
  async pullRequest(@Param() params: unknown, @Query() query: unknown): Promise<{ data: SessionPullRequest }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const { repo_id } = parseInput(diffTargetQuery, query ?? {}, 'query');
    return { data: await this.opening.status(id, repo_id) };
  }

  /** The agent's title and description for the pull request; the operator edits them before it opens. */
  @Post(':id/pull-request-draft')
  @HttpCode(200)
  async draft(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequestDraft }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const input = parseInput(pullRequestDraftRequestSchema, body ?? {}, 'body');
    return { data: await this.opening.draft(id, input.base_branch) };
  }

  /** Pushes the branch and opens the pull request: 201, or 200 when one was already open. */
  @Post(':id/pull-request')
  async open(
    @Param() params: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: { number: number; url: string } }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const input = parseInput(openPullRequestSchema, body, 'body');
    const { created, ...pull } = await this.actions.openPullRequest(id, input);
    res.status(created ? 201 : 200);
    return { data: pull };
  }
}

@RequiresScope(Scope.Sessions)
@Controller()
export class PullRequestsController {
  constructor(
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(AgentReviewsService) private readonly reviews: AgentReviewsService,
    @Inject(PrActionsService) private readonly actions: PrActionsService,
    @Inject(GitActionsService) private readonly gitActions: GitActionsService,
    @Inject(ReviewGuidesService) private readonly guides: ReviewGuidesService,
  ) {}

  @Get('pull-requests')
  list(@Query() query: unknown) {
    return this.pulls.list(parseInput(pullRequestQuerySchema, query, 'query'));
  }

  @Post('pull-requests/refresh')
  @RequiresScope(Scope.Read)
  @HttpCode(202)
  refresh(@Body() body: unknown): { data: { accepted: true } } {
    this.pulls.refresh(parseInput(refreshPullRequestsSchema, body ?? {}, 'body').repo_id);
    return { data: { accepted: true } };
  }

  @Get('repos/:repo/pull-requests/:number')
  async get(@Param() params: unknown): Promise<{ data: PullRequestDetail }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.pulls.get(repo, number) };
  }

  @Get('repos/:repo/pull-requests/:number/file')
  async file(@Param() params: unknown, @Query() query: unknown): Promise<{ data: PrFileContent }> {
    const { repo } = parseInput(pullParams, params, 'params');
    const { path, ref } = parseInput(prFileQuerySchema, query, 'query');
    return { data: await this.pulls.file(repo, path, ref) };
  }

  @Post('repos/:repo/pull-requests/:number/comments')
  async comment(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PrComment }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const posted = await this.pulls.comment(repo, number, parseInput(postCommentSchema, body, 'body'));
    this.reviews.afterReply(repo, number, posted);
    return { data: posted };
  }

  @Patch('repos/:repo/pull-requests/:number/comments/:comment_id')
  async resolve(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PrComment }> {
    const { repo, number, comment_id } = parseInput(commentParams, params, 'params');
    const { resolved } = parseInput(resolveCommentSchema, body, 'body');
    return { data: await this.pulls.resolve(repo, number, comment_id, resolved) };
  }

  @Delete('repos/:repo/pull-requests/:number/comments/:comment_id')
  @HttpCode(204)
  async deleteComment(@Param() params: unknown): Promise<void> {
    const { repo, number, comment_id } = parseInput(commentParams, params, 'params');
    await this.pulls.deleteComment(repo, number, comment_id);
  }

  @Post('repos/:repo/pull-requests/:number/reviews')
  @HttpCode(200)
  async review(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequest }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const input = parseInput(reviewPullRequestSchema, body, 'body');
    return {
      data: await this.pulls.review(repo, number, input.event, input.body, {
        ...(input.comments ? { comments: input.comments } : {}),
        ...(input.expected_head_sha ? { expected_head_sha: input.expected_head_sha } : {}),
      }),
    };
  }

  @Post('repos/:repo/pull-requests/:number/merge')
  @HttpCode(200)
  async merge(@Param() params: unknown, @Body() body: unknown): Promise<{ data: PullRequest }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.pulls.merge(repo, number, parseInput(mergePullRequestSchema, body ?? {}, 'body')) };
  }

  /** Keeps the operator's approval of the Repo's `pre-push` hook as its text was when they read it. */
  @Post('repos/:repo/push-hook-approvals')
  @HttpCode(204)
  approvePushHooks(@Param() params: unknown, @Body() body: unknown): void {
    const { repo } = parseInput(repoParams, params, 'params');
    const { digest } = parseInput(pushHookApprovalSchema, body, 'body');
    this.gitActions.approvePushHooks(repo, digest);
  }

  /** Address comments, Check replies and Review with agent: each opens a PR action Session. */
  @Post('repos/:repo/pull-requests/:number/action-sessions')
  @HttpCode(201)
  async startAction(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Session }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    const input = parseInput(startPrActionSchema, body, 'body');
    return { data: await this.actions.start(repo, number, input) };
  }

  /** The pull request's kept Review guide, or null before one was written. */
  @Get('repos/:repo/pull-requests/:number/review-guide')
  async reviewGuide(@Param() params: unknown): Promise<{ data: ReviewGuide | null }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.guides.get(repo, number) };
  }

  /** Writes the Review guide for the pull request's head with the text generator that writes pull requests. */
  @Post('repos/:repo/pull-requests/:number/review-guide')
  @HttpCode(200)
  async writeReviewGuide(@Param() params: unknown): Promise<{ data: ReviewGuide }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.guides.generate(repo, number) };
  }

  @Get('repos/:repo/pull-requests/:number/agent-reviews')
  async listReviews(@Param() params: unknown): Promise<{ data: PrAgentReview[]; meta: { next_cursor: null } }> {
    const { repo, number } = parseInput(pullParams, params, 'params');
    return { data: await this.reviews.list(repo, number), meta: { next_cursor: null } };
  }
}
