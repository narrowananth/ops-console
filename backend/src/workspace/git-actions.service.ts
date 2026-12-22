import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  BRANCH_NAMING_DEFAULT,
  BRANCH_NAMING_SETTING,
  branchNamingSchema,
  branchPrefixFor,
  ErrorCode,
  GitAction,
  type GitActionInput,
  type GitActionPhase,
  type GitActionProgress,
  GitActionProgressKind,
  type GitActionResult,
  gitActionSteps,
  GitActionPhase as Phase,
  type OpenPullRequest,
  type PushHooks,
  SessionState,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { ActionLogService } from '../action-log/action-log.service';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { pushHookApprovals } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GIT, Git, GitFailed, HookFailed } from '../repos/git';
import type { OutputLine } from '../repos/stream-process';
import { maskSecrets } from '../secrets/secret-values';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { TextGenerationService } from '../text-generation/text-generation.service';
import { HookCommits, type GitRun as Run } from './hook-commits';
import { type Published, PullRequestOpeningService } from './pull-request-opening.service';
import { type Checkout, WorkspaceSessionsService } from './workspace-sessions.service';

/**
 * Git actions (docs/specs/git-actions.md): commit, push, Pull request opening and pull for a Session's checkout, alone or
 * chained, run in the daemon as the operator. Commits and approved pushes run the Repo's own hooks, and each step's
 * progress and the hooks' output go to the Session's page as `git_action.progressed`.
 */
@Injectable()
export class GitActionsService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(PullRequestOpeningService) private readonly opening: PullRequestOpeningService,
    @Inject(TextGenerationService) private readonly textGeneration: TextGenerationService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HookCommits) private readonly hookCommits: HookCommits,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: BRANCH_NAMING_SETTING, schema: branchNamingSchema, default: BRANCH_NAMING_DEFAULT });
  }

  async run(sessionId: string, input: GitActionInput): Promise<GitActionResult> {
    const session = this.sessions.get(sessionId);
    if (session.state !== SessionState.Idle && session.state !== SessionState.Failed) {
      throw new ApiError(409, ErrorCode.InvalidState, 'The Session is still running');
    }
    const checkout = await this.workspace.checkoutOf(sessionId, input.repo_id);
    if (checkout === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no worktree yet');
    const other = this.workspace.busyElsewhere(sessionId, checkout.dir);
    if (other) {
      throw new ApiError(409, ErrorCode.InvalidState, `“${other.title}” is working in this checkout now: wait for it`);
    }
    if (input.expected_branch !== undefined) {
      const now = checkout.branch ?? this.branchOf(sessionId, checkout);
      if (now !== input.expected_branch) {
        throw new ApiError(
          409,
          ErrorCode.BranchChanged,
          `The checkout is on ${now} now, not ${input.expected_branch}: nothing ran`,
        );
      }
    }
    const run: Run = {
      sessionId,
      actionId: input.action_id ?? crypto.randomUUID(),
      repoId: checkout.opened ? checkout.repo.id : null,
      action: input.action,
    };
    this.progress(run, GitActionProgressKind.Started, {});
    try {
      const result = await this.steps(run, checkout, input);
      this.progress(run, GitActionProgressKind.Finished, { result });
      return result;
    } catch (error) {
      const failed = asApiError(error);
      this.progress(run, GitActionProgressKind.Failed, { label: failed.message });
      throw failed;
    } finally {
      this.workspace.gitChanged(sessionId);
    }
  }

  /**
   * Create PR's form: pushes the Session's branch with the Repo's approved `pre-push` hook, as Push does, and opens the
   * pull request with the operator's text. Its steps stream as a Create PR Git action's.
   */
  async openPullRequest(sessionId: string, input: OpenPullRequest, actionId?: string): Promise<Published> {
    const checkout = await this.workspace.checkoutOf(sessionId);
    const run: Run = { sessionId, actionId: actionId ?? crypto.randomUUID(), repoId: null, action: GitAction.CreatePr };
    this.progress(run, GitActionProgressKind.Started, {});
    try {
      const hooks = checkout ? await this.approvedPushHooks(run, checkout) : undefined;
      this.phase(run, Phase.Push, hooks ? 'Pushing, running the pre-push hook' : 'Pushing');
      const opened = await this.opening.openFromUi(sessionId, input, hooks);
      const branch = checkout?.branch ?? this.sessions.get(sessionId).branch ?? '';
      const result: GitActionResult = {
        action: GitAction.CreatePr,
        branch,
        commit: null,
        pushed: true,
        pull_request: opened,
        pulled: null,
      };
      this.progress(run, GitActionProgressKind.Finished, { result });
      return opened;
    } catch (error) {
      const failed = asApiError(error);
      this.progress(run, GitActionProgressKind.Failed, { label: failed.message });
      throw failed;
    } finally {
      this.workspace.gitChanged(sessionId);
    }
  }

  /** The `pre-push` hook a push from the checkout would run, and whether the operator approved it; null for none. */
  async pushHooks(sessionId: string, repoId?: string): Promise<PushHooks | null> {
    const checkout = await this.workspace.checkoutOf(sessionId, repoId);
    if (checkout === null) return null;
    const hooks = await this.git.pushHooks(checkout.dir);
    if (hooks === null) return null;
    return {
      repo_id: checkout.repo.id,
      digest: hooks.digest,
      approved: this.approvedDigest(checkout.repo.id) === hooks.digest,
      files: hooks.files.map((file) => ({ path: file.path, text: maskSecrets(file.text) })),
    };
  }

  /** Keeps the operator's approval of a Repo's `pre-push` hook as its text was when they read it. */
  approvePushHooks(repoId: string, digest: string): void {
    this.store.write((tx) =>
      tx
        .insert(pushHookApprovals)
        .values({ repoId, digest, approvedAt: new Date().toISOString() })
        .onConflictDoUpdate({ target: pushHookApprovals.repoId, set: { digest, approvedAt: new Date().toISOString() } })
        .run(),
    );
  }

  private approvedDigest(repoId: string): string | null {
    return (
      this.store.db
        .select({ digest: pushHookApprovals.digest })
        .from(pushHookApprovals)
        .where(eq(pushHookApprovals.repoId, repoId))
        .get()?.digest ?? null
    );
  }

  private async steps(run: Run, checkout: Checkout, input: GitActionInput): Promise<GitActionResult> {
    const steps = gitActionSteps(input.action);
    const { repo } = checkout;
    const result: GitActionResult = {
      action: input.action,
      branch: checkout.branch ?? this.branchOf(run.sessionId, checkout),
      commit: null,
      pushed: false,
      pull_request: null,
      pulled: null,
    };
    if (input.action === GitAction.Pull) {
      const branch = checkout.branch ?? repo.defaultBranch;
      this.phase(run, Phase.Pull, `Pulling ${branch} from origin`);
      result.pulled = await this.logged(run, checkout.dir, `git pull --ff-only origin ${branch}`, () =>
        this.git.pullFastForward(checkout.dir, branch),
      );
      return result;
    }
    const remote = { host: repo.host, slug: repo.remoteSlug };
    if ((steps.push || steps.pullRequest) && !this.opening.supported(remote)) {
      throw new ApiError(409, ErrorCode.InvalidState, 'origin is not on a Git host the console can push to from here');
    }
    const onDefault = checkout.branch === null || checkout.branch === repo.defaultBranch;
    if (onDefault && !(steps.commit && input.new_branch)) {
      if (checkout.branch === null && steps.commit) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `The checkout is on ${repo.defaultBranch}'s newest commit with no branch: commit on a new branch`,
        );
      }
      if (steps.push || steps.pullRequest) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `${repo.defaultBranch} is the default branch: move the work to a new branch first`,
        );
      }
    }
    if (steps.commit) {
      const committed = await this.commit(run, checkout, input);
      result.commit = committed.commit;
      result.branch = committed.branch;
    }
    const branch = result.branch;
    let hooks: { env: NodeJS.ProcessEnv; onLine: (line: OutputLine) => void } | undefined;
    if (steps.push || steps.pullRequest) hooks = await this.approvedPushHooks(run, checkout);
    const publish = {
      sessionId: run.sessionId,
      dir: checkout.dir,
      repoId: repo.id,
      remote,
      branch,
      base: input.pull_request?.base_branch ?? repo.defaultBranch,
      title: '',
      body: '',
      hooks,
    };
    if (steps.push || steps.pullRequest) {
      this.phase(run, Phase.Push, hooks ? `Pushing ${branch}, running the pre-push hook` : `Pushing ${branch}`);
      await this.opening.pushFrom(publish);
      result.pushed = true;
    }
    if (steps.pullRequest) {
      this.phase(run, Phase.PullRequest, 'Opening the pull request');
      let text = input.pull_request;
      if (text === undefined) {
        const draft = await this.opening.draftFor(repo, branch, publish.base);
        text = { title: draft.title || branch, description: draft.description ?? '', base_branch: publish.base };
      }
      const opened = await this.opening.publish({
        ...publish,
        title: text.title,
        body: text.description,
        pushed: true,
      });
      result.pull_request = { number: opened.number, url: opened.url, created: opened.created };
    }
    return result;
  }

  /** The commit step: the message, the new branch when asked, the packages the hooks need, then `git commit`. */
  private async commit(run: Run, checkout: Checkout, input: GitActionInput) {
    const { dir, repo } = checkout;
    const changed = await this.git.uncommittedPaths(dir);
    const wanted = input.file_paths ? input.file_paths.filter((file) => changed.includes(file)) : changed;
    if (wanted.length === 0) throw new ApiError(409, ErrorCode.InvalidState, 'Nothing to commit');
    const paths = input.file_paths ? wanted : null;
    const typed = input.message?.trim() ?? '';
    let branch = checkout.branch ?? repo.defaultBranch;
    // With a text generator chosen it writes a blank message and the new branch's name; else the file names do.
    this.phase(run, Phase.Commit, typed ? 'Committing' : 'Writing the commit message');
    const written = typed ? null : await this.generatedCommit(repo.id, dir, branch, paths, input.new_branch);
    const message = typed || written?.message || commitMessage(wanted);
    if (input.new_branch) {
      const fragment =
        written?.branch ?? (typed ? await this.textGeneration.branchName(typed, repo.id) : null) ?? slugOf(message);
      const target = await this.newBranchName(dir, message, fragment);
      this.phase(run, Phase.Branch, `Making branch ${target}`);
      await this.logged(run, dir, `git checkout -b ${target}`, () => this.git.checkout(dir, target, true));
      branch = target;
    }
    const sha = await this.hookCommits.commit(run, dir, message, paths, (command, work) =>
      this.logged(run, dir, command, work),
    );
    if (sha === null) throw new ApiError(409, ErrorCode.InvalidState, 'Nothing to commit');
    if (!checkout.opened && input.new_branch) this.workspace.followCommitBranch(run.sessionId, branch);
    return { branch, commit: { sha, message, files: wanted.length } };
  }

  /**
   * The env for an approved `pre-push` hook, or none when the checkout has no hook. A hook the operator has not approved
   * as it is now stops the action before anything is pushed.
   */
  private async approvedPushHooks(run: Run, checkout: Checkout) {
    const hooks = await this.git.pushHooks(checkout.dir);
    if (hooks === null) return undefined;
    if (this.approvedDigest(checkout.repo.id) !== hooks.digest) {
      throw new ApiError(
        409,
        ErrorCode.PushHooksUnapproved,
        `${checkout.repo.name}'s pre-push hook runs on this push and has not been approved as it is now: review it first`,
      );
    }
    return {
      env: await this.hookCommits.env(checkout.dir),
      onLine: (line: OutputLine) => this.hookCommits.output(run, line),
    };
  }

  /** The chosen text generator's message for the changes, staged first; null with Default or on failure. */
  private async generatedCommit(
    repoId: string,
    dir: string,
    branch: string,
    paths: string[] | null,
    includeBranch: boolean,
  ) {
    if (!this.textGeneration.active(repoId)) return null;
    const staged = await this.git.stagedChanges(dir, paths).catch(() => null);
    if (staged === null) return null;
    return this.textGeneration.commitMessage(
      { dir, repoId },
      { branch, stagedSummary: staged.summary, stagedPatch: staged.patch, includeBranch },
    );
  }

  /** `<prefix><slug>` by Branch naming, with a number added when the branch exists. */
  private async newBranchName(dir: string, message: string, slug: string): Promise<string> {
    const prefix = branchPrefixFor(this.settings.get(BRANCH_NAMING_SETTING, branchNamingSchema), message);
    const taken = new Set((await this.git.branches(dir)).map((branch) => branch.name));
    for (let n = 1; ; n++) {
      const name = n === 1 ? `${prefix}${slug}` : `${prefix}${slug}-${n}`;
      if (!taken.has(name)) return name;
    }
  }

  /** The branch a checkout on a detached HEAD stands for: the Session's own, or an Opened Repo's default branch. */
  private branchOf(sessionId: string, checkout: Checkout): string {
    if (checkout.opened) return checkout.repo.defaultBranch;
    return this.sessions.get(sessionId).branch ?? checkout.repo.defaultBranch;
  }

  private phase(run: Run, phase: GitActionPhase, label: string): void {
    this.hookCommits.phase(run, phase, label);
  }

  private progress(run: Run, kind: GitActionProgressKind, fields: Partial<GitActionProgress>): void {
    this.hookCommits.progress(run, kind, fields);
  }

  /** The Action Log row exists before the step runs; a failure finishes it with the reason. */
  private async logged<T>(run: Run, folder: string, command: string, action: () => Promise<T>): Promise<T> {
    const row = this.actionLog.start({
      sessionId: run.sessionId,
      kind: ActionKind.Git,
      target: folder,
      command,
      actor: ActionActor.Operator,
    });
    try {
      const result = await action();
      this.actionLog.finish(row, ActionOutcome.Ok);
      return result;
    } catch (error) {
      const failed = asApiError(error);
      this.actionLog.finish(row, ActionOutcome.Failed, failed.message);
      throw failed;
    }
  }
}

/** A hook's refusal is the operator's to fix (409); any other git failure is git's (502). */
function asApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof HookFailed) return new ApiError(409, ErrorCode.HookFailed, error.message);
  if (error instanceof GitFailed) return new ApiError(502, ErrorCode.UpstreamFailed, error.message || 'git failed');
  return new ApiError(500, ErrorCode.Internal, 'The Git action failed');
}

/** The words of a commit message as a branch fragment: `Add C` is `add-c`. */
function slugOf(message: string): string {
  return (
    message
      .split('\n')[0]
      ?.toLowerCase()
      .replace(/^[a-z]+(\([^)]*\))?!?:\s*/, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'changes'
  );
}

/** A commit message from the files a commit holds: `Update a.ts, b.ts and 2 more`. */
export function commitMessage(names: string[]): string {
  const base = names.map((name) => name.split('/').at(-1) ?? name);
  if (base.length === 0) return 'Update files';
  const shown = base.slice(0, 3).join(', ');
  return base.length > 3 ? `Update ${shown} and ${base.length - 3} more` : `Update ${shown}`;
}
