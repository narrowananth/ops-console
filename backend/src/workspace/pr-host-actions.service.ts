import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type EditPullRequest,
  ErrorCode,
  type OpenedRevert,
  type PrArtifact,
  PrCapability,
  type PrCheck,
  type PrComment,
  type PrCommitDiff,
  type PrMergeMethod,
  type PrOptions,
  type PrReaction,
  PrState,
  type PullRequestDetail,
} from '@ops-console/shared';
import { and, eq } from 'drizzle-orm';
import { ActionLogService } from '../action-log/action-log.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { prViewedFiles } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GIT, Git, GitFailed, RevertConflict } from '../repos/git';
import { maskSecrets } from '../secrets/secret-values';
import type { GitHostAdapter } from './git-host';
import { headMoved, unsupportedByHost } from './host-access';
import { PullRequestsService, sameCommit } from './pull-requests.service';

type RepoRow = ReturnType<PullRequestsService['repoRow']>;

/** What each capability lets the operator do, for the refusal on a host without it. */
const DOES: Record<PrCapability, string> = {
  [PrCapability.Edit]: 'let the console edit a pull request',
  [PrCapability.Close]: 'let the console close or reopen a pull request',
  [PrCapability.Draft]: 'have draft pull requests',
  [PrCapability.Reviewers]: 'let the console ask for reviewers',
  [PrCapability.Labels]: 'have labels',
  [PrCapability.DeleteBranch]: 'let the console delete a branch',
  [PrCapability.UpdateBranch]: 'update a branch from its base',
  [PrCapability.AutoMerge]: 'have auto-merge',
  [PrCapability.EditComment]: 'let the console edit a comment',
  [PrCapability.Reactions]: 'have reactions',
  [PrCapability.ViewedOnHost]: 'keep Viewed files',
  [PrCapability.Checks]: 'list checks',
  [PrCapability.Artifacts]: 'keep CI artifacts',
  [PrCapability.ApproveWorkflows]: 'ask to approve CI runs',
  [PrCapability.BatchReview]: 'batch line comments into a review',
};

/**
 * The operator's pull request actions beyond reading, commenting, reviewing and merging: edit, close and reopen,
 * ready and draft, reviewers, labels, branch update and delete, auto-merge, revert, comment edits, reactions, Viewed
 * files, checks and the per-commit diff. Each goes through the Repo's Git host account (or the host CLI) and is logged
 * in the Action log; a write that names the head the operator read is refused once the pull request moved past it.
 */
@Injectable()
export class PrHostActionsService {
  constructor(
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(DATA_DIR) private readonly dataDir: string,
  ) {}

  /** Title, description, draft and open/closed, each checked against what the host offers. */
  async edit(repoId: string, number: number, edit: EditPullRequest): Promise<PullRequestDetail> {
    const { repo, adapter, slug } = this.target(repoId);
    if (edit.title !== undefined || edit.body !== undefined) this.need(adapter, PrCapability.Edit);
    if (edit.state !== undefined) this.need(adapter, PrCapability.Close);
    if (edit.draft !== undefined) this.need(adapter, PrCapability.Draft);
    const { pr } = await this.pulls.recent(repo, number);
    if (edit.state === 'open' && pr.state === PrState.Merged) {
      throw new ApiError(409, ErrorCode.InvalidState, 'A merged pull request cannot be reopened');
    }
    if (edit.draft !== undefined && pr.state !== PrState.Open) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Only an open pull request can change between draft and ready');
    }
    const what = [
      edit.title !== undefined ? 'title' : null,
      edit.body !== undefined ? 'description' : null,
      edit.draft === true ? 'to draft' : edit.draft === false ? 'ready for review' : null,
      edit.state === 'closed' ? 'close' : edit.state === 'open' ? 'reopen' : null,
    ].filter((one) => one !== null);
    const masked = {
      ...edit,
      ...(edit.title !== undefined ? { title: maskSecrets(edit.title) } : {}),
      ...(edit.body !== undefined ? { body: maskSecrets(edit.body) } : {}),
    };
    await this.logged(slug, number, `edit ${slug}#${number}: ${what.join(', ')}`, () =>
      (adapter.edit as NonNullable<GitHostAdapter['edit']>)(slug, number, masked),
    );
    return this.after(repo, number);
  }

  async setReviewers(repoId: string, number: number, reviewers: string[]): Promise<PullRequestDetail> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.Reviewers);
    const { pr } = await this.pulls.recent(repo, number);
    if (reviewers.some((one) => one === pr.author)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'The author cannot review their own pull request');
    }
    await this.logged(slug, number, `reviewers ${slug}#${number}: ${reviewers.join(', ') || 'none'}`, () =>
      (adapter.setReviewers as NonNullable<GitHostAdapter['setReviewers']>)(slug, number, unique(reviewers)),
    );
    return this.after(repo, number);
  }

  async setLabels(repoId: string, number: number, labels: string[]): Promise<PullRequestDetail> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.Labels);
    await this.logged(slug, number, `labels ${slug}#${number}: ${labels.join(', ') || 'none'}`, () =>
      (adapter.setLabels as NonNullable<GitHostAdapter['setLabels']>)(slug, number, unique(labels)),
    );
    return this.after(repo, number);
  }

  /** What the Repo's pickers offer: its labels, people who can review and the merge methods it allows. */
  async options(repoId: string): Promise<PrOptions> {
    const { adapter, slug } = this.target(repoId);
    const [labels, people, methods] = await Promise.all([
      adapter.labels?.(slug).catch(() => []) ?? Promise.resolve([]),
      adapter.people?.(slug).catch(() => []) ?? Promise.resolve([]),
      adapter.mergeMethods(slug).catch(() => [] as PrMergeMethod[]),
    ]);
    return { labels, people, merge_methods: methods };
  }

  /** Deletes the head branch of a merged or closed pull request on the host. */
  async deleteBranch(repoId: string, number: number): Promise<PullRequestDetail> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.DeleteBranch);
    const { pr } = await this.pulls.recent(repo, number);
    if (pr.state === PrState.Open) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Merge or close the pull request before deleting its branch');
    }
    if (pr.branch === repo.defaultBranch) {
      throw new ApiError(409, ErrorCode.InvalidState, `${pr.branch} is the Repo's default branch`);
    }
    await this.logged(slug, number, `delete branch ${pr.branch} of ${slug}#${number}`, () =>
      (adapter.deleteBranch as NonNullable<GitHostAdapter['deleteBranch']>)(slug, pr.branch),
    );
    return this.after(repo, number);
  }

  /** Merges the base's new commits into the head branch on the host, unless the head moved since the operator read it. */
  async updateBranch(repoId: string, number: number, expectedHead: string): Promise<PullRequestDetail> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.UpdateBranch);
    const { pr } = await this.pulls.recent(repo, number);
    if (pr.state !== PrState.Open) throw new ApiError(409, ErrorCode.InvalidState, 'The pull request is not open');
    if (!sameCommit(pr.head_sha, expectedHead)) throw headMoved();
    await this.logged(slug, number, `update branch ${pr.branch} of ${slug}#${number} from ${pr.base_branch}`, () =>
      (adapter.updateBranch as NonNullable<GitHostAdapter['updateBranch']>)(slug, number, pr.head_sha),
    );
    return this.after(repo, number);
  }

  /** Auto-merge on with a method, at the head the operator read, or off with null. */
  async setAutoMerge(
    repoId: string,
    number: number,
    method: PrMergeMethod | null,
    expectedHead: string | null,
  ): Promise<PullRequestDetail> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.AutoMerge);
    const { pr } = await this.pulls.recent(repo, number);
    if (pr.state !== PrState.Open) throw new ApiError(409, ErrorCode.InvalidState, 'The pull request is not open');
    if (method !== null) {
      if (expectedHead === null || !sameCommit(pr.head_sha, expectedHead)) throw headMoved();
      if (!(await adapter.mergeMethods(slug)).includes(method)) {
        throw new ApiError(400, ErrorCode.ValidationFailed, `${repo.name} does not allow a ${method} merge`);
      }
    }
    await this.logged(slug, number, `auto-merge ${slug}#${number}: ${method ?? 'off'}`, () =>
      (adapter.setAutoMerge as NonNullable<GitHostAdapter['setAutoMerge']>)(slug, number, method),
    );
    return this.after(repo, number);
  }

  /**
   * Opens a pull request that reverts a merged one: a branch `revert-<number>-<short sha>` from the base, made in a
   * worktree of its own so the operator's checkout is left alone, pushed without hooks and opened against the base.
   */
  async revert(repoId: string, number: number): Promise<OpenedRevert> {
    const { repo, adapter, slug } = this.target(repoId);
    const { pr } = await this.pulls.recent(repo, number);
    if (pr.state !== PrState.Merged)
      throw new ApiError(409, ErrorCode.InvalidState, 'Only a merged pull request can be reverted');
    const sha = pr.merge_commit_sha ?? null;
    if (sha === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'The host does not say which commit the merge made on the base');
    }
    const branch = `revert-${number}-${sha.slice(0, 7)}`;
    const dir = path.join(this.dataDir, 'reverts', `${repo.id}-${number}-${Date.now()}`);
    const row = this.actionLog.start({
      sessionId: null,
      kind: ActionKind.Pr,
      target: `${slug}#${number}`,
      command: `revert ${slug}#${number} (${sha.slice(0, 7)}) on ${branch}`,
      actor: ActionActor.Operator,
    });
    try {
      const base = await this.git.remoteHead(repo.path, pr.base_branch);
      if (!(await this.git.hasCommit(repo.path, sha))) await this.git.fetchBranch(repo.path, pr.base_branch);
      await mkdir(path.dirname(dir), { recursive: true });
      await this.git.addWorktree(repo.path, dir, base);
      try {
        await this.git.revert(dir, sha, `Revert "${pr.title}"\n\nThis reverts #${number} (${sha}).`);
        await this.git.pushHead(dir, branch);
      } finally {
        await this.git.removeWorktree(dir).catch(() => rm(dir, { recursive: true, force: true }));
      }
      const opened = await adapter.open(slug, {
        title: `Revert "${pr.title}"`,
        body: `Reverts #${number}.`,
        head: branch,
        base: pr.base_branch,
      });
      this.actionLog.finish(row, ActionOutcome.Ok);
      this.pulls.refresh(repo.id);
      return { number: opened.number, url: opened.url, branch };
    } catch (error) {
      this.actionLog.finish(row, ActionOutcome.Failed, error instanceof Error ? error.message : 'revert failed');
      if (error instanceof RevertConflict) throw new ApiError(409, ErrorCode.InvalidState, error.message);
      if (error instanceof GitFailed) throw new ApiError(502, ErrorCode.UpstreamFailed, error.message || 'git failed');
      throw error;
    }
  }

  /** Edits a comment the operator or the agent wrote; anyone else's is refused before the host is asked. */
  async editComment(repoId: string, number: number, commentId: string, body: string): Promise<PrComment> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.EditComment);
    const found = await this.comment(repo, number, commentId);
    if (!found.is_mine) throw new ApiError(409, ErrorCode.InvalidState, 'You can edit only your own comments');
    const masked = maskSecrets(body);
    await this.logged(slug, number, `edit comment ${commentId} on ${slug}#${number}`, () =>
      (adapter.editComment as NonNullable<GitHostAdapter['editComment']>)(slug, number, commentId, masked),
    );
    const detail = await this.pulls.reload(repo, number);
    const after = this.pulls.markComments(repo.id, number, detail.comments).find((one) => one.id === commentId);
    return after ?? { ...found, body: masked };
  }

  /** The operator's own reaction on a comment, on or off. */
  async react(
    repoId: string,
    number: number,
    commentId: string,
    reaction: PrReaction,
    on: boolean,
  ): Promise<PrComment> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.Reactions);
    await this.comment(repo, number, commentId);
    await (adapter.react as NonNullable<GitHostAdapter['react']>)(slug, number, commentId, reaction, on);
    const detail = await this.pulls.reload(repo, number);
    const after = this.pulls.markComments(repo.id, number, detail.comments).find((one) => one.id === commentId);
    if (!after) throw new ApiError(404, ErrorCode.NotFound, 'no such comment');
    return after;
  }

  /** Ticks a file Viewed or not: on the host where it keeps them, else in the console. Answers the whole set. */
  async setViewed(repoId: string, number: number, file: string, viewed: boolean): Promise<string[]> {
    const { repo, adapter, slug } = this.target(repoId);
    if (adapter.capabilities.includes(PrCapability.ViewedOnHost) && adapter.setViewed) {
      await adapter.setViewed(slug, number, file, viewed);
    } else {
      this.store.write((tx) => {
        if (viewed) {
          tx.insert(prViewedFiles)
            .values({ repoId: repo.id, prNumber: number, path: file })
            .onConflictDoNothing()
            .run();
        } else {
          tx.delete(prViewedFiles)
            .where(
              and(eq(prViewedFiles.repoId, repo.id), eq(prViewedFiles.prNumber, number), eq(prViewedFiles.path, file)),
            )
            .run();
        }
      });
    }
    return this.pulls.viewedFiles(repo, number);
  }

  /** Each check of the pull request's head commit, with its link and whether the base requires it. */
  async checks(repoId: string, number: number): Promise<PrCheck[]> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.Checks);
    const { pr } = await this.pulls.detail(repo, number);
    return (adapter.checks as NonNullable<GitHostAdapter['checks']>)(slug, number, pr.head_sha);
  }

  async artifacts(repoId: string, number: number): Promise<PrArtifact[]> {
    const { repo, adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.Artifacts);
    const { pr } = await this.pulls.detail(repo, number);
    return (adapter.artifacts as NonNullable<GitHostAdapter['artifacts']>)(slug, number, pr.head_sha);
  }

  /** Lets CI runs from a fork run. */
  async approveRuns(repoId: string, number: number, runIds: string[]): Promise<void> {
    const { adapter, slug } = this.target(repoId);
    this.need(adapter, PrCapability.ApproveWorkflows);
    await this.logged(slug, number, `approve CI runs ${runIds.join(', ')} of ${slug}#${number}`, () =>
      (adapter.approveRuns as NonNullable<GitHostAdapter['approveRuns']>)(slug, runIds),
    );
  }

  /**
   * What one commit of the pull request changed, or with `from`, what the head changed since that commit: read from
   * the Repo's folder after fetching the pull request's head.
   */
  async commitDiff(
    repoId: string,
    number: number,
    sha: string,
    options: { from?: string | null; ignoreWhitespace?: boolean } = {},
  ): Promise<PrCommitDiff> {
    const { repo, adapter } = this.target(repoId);
    const { pr, commits } = await this.pulls.detail(repo, number);
    const known = (one: string) =>
      sameCommit(pr.head_sha, one) || commits.some((commit) => sameCommit(commit.sha, one));
    if (!known(sha) || (options.from && !known(options.from))) {
      throw new ApiError(404, ErrorCode.NotFound, 'That commit is not on the pull request');
    }
    try {
      if (!(await this.git.hasCommit(repo.path, sha))) {
        await this.git.fetchRef(repo.path, adapter.headRef(pr.number, pr.branch), true);
      }
      const files = await this.git.rangeDiff(repo.path, options.from ?? null, sha, {
        ignoreWhitespace: options.ignoreWhitespace ?? false,
      });
      return {
        sha,
        files: files.map((file) => ({
          name: file.name,
          additions: file.additions,
          deletions: file.deletions,
          lines: file.lines,
        })),
      };
    } catch (error) {
      if (error instanceof GitFailed) throw new ApiError(502, ErrorCode.UpstreamFailed, error.message || 'git failed');
      throw error;
    }
  }

  /** Whether the operator starred the Repo on its host. */
  async starred(repoId: string): Promise<boolean> {
    const { adapter, slug } = this.target(repoId);
    return adapter.starred ? adapter.starred(slug) : false;
  }

  async star(repoId: string, on: boolean): Promise<boolean> {
    const { adapter, slug } = this.target(repoId);
    if (!adapter.star) throw unsupportedByHost('have stars');
    await adapter.star(slug, on);
    return on;
  }

  private target(repoId: string): { repo: RepoRow; adapter: GitHostAdapter; slug: string } {
    const repo = this.pulls.hosted(repoId);
    return { repo, adapter: this.pulls.adapter(repo), slug: repo.remoteSlug as string };
  }

  private need(adapter: GitHostAdapter, capability: PrCapability): void {
    if (!adapter.capabilities.includes(capability)) throw unsupportedByHost(DOES[capability]);
  }

  private async comment(repo: RepoRow, number: number, commentId: string): Promise<PrComment> {
    let comments = (await this.pulls.detail(repo, number)).comments;
    if (!comments.some((one) => one.id === commentId)) comments = (await this.pulls.reload(repo, number)).comments;
    const found = this.pulls.markComments(repo.id, number, comments).find((one) => one.id === commentId);
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such comment');
    return found;
  }

  /** Runs a host write with an Action log row around it; a refusal that is not a rate limit or moved head reads 502. */
  private async logged(slug: string, number: number, command: string, write: () => Promise<void>): Promise<void> {
    const row = this.actionLog.start({
      sessionId: null,
      kind: ActionKind.Pr,
      target: `${slug}#${number}`,
      command,
      actor: ActionActor.Operator,
    });
    try {
      await write();
    } catch (error) {
      this.actionLog.finish(row, ActionOutcome.Failed, error instanceof Error ? error.message : 'the host refused');
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'The host refused the change');
    }
    this.actionLog.finish(row, ActionOutcome.Ok);
  }

  private async after(repo: RepoRow, number: number): Promise<PullRequestDetail> {
    await this.pulls.reload(repo, number);
    return this.pulls.get(repo.id, number);
  }
}

const unique = (names: string[]) => [...new Set(names)];
