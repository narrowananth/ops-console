import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  ConnectorId,
  closingLine,
  ErrorCode,
  GitHost,
  type IssueTrackerKind,
  type OpenPullRequest,
  PrState,
  type PullRequestDraft,
  SessionKind,
  type SessionPullRequest,
} from '@ops-console/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { ActionLogService } from '../action-log/action-log.service';
import { type OpenPullRequestInput, type PullRequestOpener } from '../agent/pull-request-tool';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { ApiError, validationFailed } from '../common/errors';
import { ConnectorsService } from '../connectors/connectors.service';
import { repos, sessionIssues } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { BranchMoved, GIT, Git, GitFailed, HookFailed, type PushHooks, RebaseConflict } from '../repos/git';
import { maskSecrets } from '../secrets/secret-values';
import { limitSection as limit } from '../text-generation/prompts';
import { TextGenerationService } from '../text-generation/text-generation.service';
import { GIT_HOSTS, type GitHosts } from './git-host';
import { PullRequestsService } from './pull-requests.service';
import { WorkspaceSessionsService } from './workspace-sessions.service';

const CONNECTORS: Partial<Record<GitHost, ConnectorId>> = {
  [GitHost.Github]: ConnectorId.Github,
  [GitHost.Gitlab]: ConnectorId.Gitlab,
  [GitHost.Bitbucket]: ConnectorId.Bitbucket,
};

export type PublishInput = {
  /** The Session whose Action Log gets the rows. */
  sessionId: string;
  /** The folder with the branch: a Repo's, or an anonymous Session's clone. */
  dir: string;
  /** The Repo, when the folder is one; its cached pull request list is dropped after an opening. */
  repoId: string | null;
  /** The Git host and `owner/name` of `origin`, as the Repo holds them; an anonymous Session's, read from its clone. */
  remote: { host: GitHost; slug: string | null };
  branch: string;
  base: string;
  title: string;
  body: string;
  /** The branch is on origin already: a Git action pushed it with the Repo's hooks. */
  pushed?: boolean;
  /** Runs the Repo's approved `pre-push` hook on the push. */
  hooks?: PushHooks;
  /** Opens it as a draft. */
  draft?: boolean;
  labels?: string[];
};

export type Published = { number: number; url: string; created: boolean };

/**
 * Pushing a branch and opening its pull request. The agent only commits and writes the text; the console does the
 * rest in the daemon, as the operator (ADR 0002, ADR 0005). Same steps for every Git host.
 */
@Injectable()
export class PullRequestOpeningService implements PullRequestOpener {
  /** Openings under way, so a second click on one branch waits for the first and gets its pull request. */
  private readonly inflight = new Map<string, Promise<Published>>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(GIT_HOSTS) private readonly hosts: GitHosts,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(ConnectorsService) private readonly connectors: ConnectorsService,
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(AgentRuntime) runtime: AgentRuntime,
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(TextGenerationService) private readonly textGeneration: TextGenerationService,
  ) {
    runtime.setPullRequestOpener(this);
    textGeneration.useRepoReader({
      recentSubjects: (dir) => this.git.recentSubjects(dir),
      // Merged ones show the titles that landed; the newest 20.
      pullRequestTitles: async (repoId) =>
        (await this.pulls.list({ repo_id: repoId, state: PrState.Merged })).data.slice(0, 20).map((pr) => pr.title),
    });
  }

  /** What the Session's header shows: the open pull request, or whether one can be opened. */
  async status(sessionId: string, repoId?: string): Promise<SessionPullRequest> {
    const none: SessionPullRequest = {
      can_open: false,
      pull_request: null,
      base_branch: null,
      uncommitted_files: 0,
      branch: null,
      ahead: 0,
      behind: 0,
      has_upstream: false,
      on_default_branch: false,
      host_supported: false,
    };
    const found = this.target(sessionId);
    if (!found) return none;
    const checkout = await this.workspace.checkoutOf(sessionId, repoId, false).catch(() => null);
    const repo = checkout?.repo ?? found.repo;
    // The Session's own branch while its checkout is detached; an Opened Repo's default branch.
    const branch = checkout?.branch ?? (checkout?.opened ? repo.defaultBranch : found.branch);
    const dir = checkout?.dir ?? null;
    const checkedOut = dir !== null && checkout?.branch === branch;
    const counts = dir !== null && checkout?.branch ? await this.git.aheadBehind(dir, checkout.branch) : null;
    const base = repo.defaultBranch;
    const local = {
      branch,
      uncommitted_files:
        dir !== null && (checkedOut || checkout?.branch === null) ? await this.git.uncommittedFiles(dir) : 0,
      ahead: counts?.ahead ?? 0,
      behind: counts?.behind ?? 0,
      has_upstream: counts !== null,
      on_default_branch: branch === base,
    };
    if (!this.supported({ host: repo.host, slug: repo.remoteSlug })) return { ...none, ...local };
    const open = await this.openFor(repo.id, branch);
    const ahead = branch === base ? 0 : await this.git.commitsAhead(repo.path, base, branch);
    return {
      ...local,
      can_open: open === null && ahead > 0,
      pull_request: open,
      base_branch: base,
      host_supported: true,
    };
  }

  /**
   * A title and description from the commits the branch has beyond its base, read at once: the first commit's subject
   * and, for a single commit, its message body; for several, one line per commit. Nothing changes.
   */
  async draft(sessionId: string, requestedBase?: string): Promise<PullRequestDraft> {
    const found = await this.openable(sessionId, requestedBase);
    const draft = await this.draftFor(found.repo, found.branch, requestedBase ?? found.repo.defaultBranch);
    return withIssueLines(draft, this.linkedIssueLines(sessionId, found.repo.id));
  }

  /** The line each issue linked to the Session gets in its pull request, so the tracker links the two. */
  private linkedIssueLines(sessionId: string, repoId: string): string[] {
    return this.store.db
      .select()
      .from(sessionIssues)
      .where(and(eq(sessionIssues.sessionId, sessionId), eq(sessionIssues.repoId, repoId)))
      .orderBy(asc(sessionIssues.createdAt))
      .all()
      .map((row) => closingLine(row.tracker as IssueTrackerKind, row.key, row.url));
  }

  /** `draft` for any Repo and branch, such as an Opened Repo's. */
  async draftFor(repo: { id: string; path: string }, branch: string, base: string): Promise<PullRequestDraft> {
    const found = { repo, branch };
    if (this.textGeneration.active(found.repo.id)) {
      const context = await this.git.rangeContext(found.repo.path, base, found.branch);
      const written = await this.textGeneration.pullRequest(
        { dir: found.repo.path, repoId: found.repo.id },
        {
          baseBranch: base,
          headBranch: found.branch,
          commitSummary: limit(context.commitSummary, 20_000),
          diffSummary: limit(context.diffSummary, 20_000),
          diffPatch: limit(context.diffPatch, 60_000),
        },
      );
      if (written) return written;
    }
    const commits = await this.git.commitsSince(found.repo.path, base, found.branch);
    const [first] = commits;
    if (!first) return { title: null, description: null };
    return {
      title: first.subject,
      description: commits.length === 1 ? first.body : commits.map((commit) => `- ${commit.subject}`).join('\n'),
    };
  }

  /** The agent may ask in a Session's own worktree, on a Git host the console can open on. */
  offers(sessionId: string, dir: string): boolean {
    const found = this.target(sessionId);
    return (
      found !== null &&
      this.workspace.dirOf(this.sessions.get(sessionId)) === dir &&
      found.repo.host !== GitHost.Local &&
      found.repo.remoteSlug !== null &&
      this.hosts.supports(found.repo.host)
    );
  }

  /** The agent's request. It runs with no Approval: the daemon pushes with the operator's own git access, never forced. */
  async open(sessionId: string, input: OpenPullRequestInput): Promise<Published> {
    const { branch, base } = await this.resolve(sessionId, input);
    return this.openBranch(sessionId, branch, {
      title: input.title,
      description: input.description,
      base_branch: base,
    });
  }

  /** The branch the agent means (the one checked out in the Session's worktree unless it names another) and its base. */
  private async resolve(sessionId: string, input: OpenPullRequestInput) {
    const found = this.target(sessionId);
    if (!found) throw new ApiError(409, ErrorCode.InvalidState, 'Only a Session in a Repo opens a pull request');
    const dir = await this.workspace.ensure(this.sessions.get(sessionId));
    const branch = input.branch ?? (await this.git.branchName(dir)) ?? found.branch;
    const base = input.base_branch ?? found.repo.defaultBranch;
    await this.openable(sessionId, base, branch);
    return { repo: found.repo, branch, base };
  }

  /**
   * Pushes the Session's branch and opens its pull request. An open one for the branch is returned, not duplicated. With
   * `hooks`, the push runs the Repo's approved `pre-push` hook, as a Git action's push does.
   */
  async openFromUi(sessionId: string, input: OpenPullRequest, hooks?: PushHooks): Promise<Published> {
    return this.openBranch(sessionId, undefined, input, hooks);
  }

  private async openBranch(
    sessionId: string,
    onBranch: string | undefined,
    input: OpenPullRequest,
    hooks?: PushHooks,
  ): Promise<Published> {
    const { repo, branch } = await this.openable(sessionId, input.base_branch, onBranch);
    const dir = await this.workspace.ensure(this.sessions.get(sessionId));
    return this.publish({
      sessionId,
      dir,
      repoId: repo.id,
      remote: { host: repo.host, slug: repo.remoteSlug },
      branch,
      base: input.base_branch,
      title: input.title,
      body: input.description,
      hooks,
      ...(input.draft ? { draft: true } : {}),
      ...(input.labels?.length ? { labels: input.labels } : {}),
    });
  }

  /** The title and description go to the Git host with the secret values masked. */
  async publish(input: PublishInput): Promise<Published> {
    const key = `${input.dir}:${input.branch}`;
    const running = this.inflight.get(key);
    if (running) return { ...(await running), created: false };
    const work = this.run({ ...input, title: maskSecrets(input.title), body: maskSecrets(input.body) }).finally(() =>
      this.inflight.delete(key),
    );
    this.inflight.set(key, work);
    return work;
  }

  private async run(input: PublishInput): Promise<Published> {
    const { remote } = input;
    const slug = remote.slug;
    if (remote.host === GitHost.Local || slug === null || !this.hosts.supports(remote.host)) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'origin is not on a Git host the console can open a pull request on',
      );
    }
    const connector = CONNECTORS[remote.host];
    if (connector) this.connectors.require(connector);
    // A Repo goes through its own server and Git host account; an anonymous Session's clone through the CLI's sign-in.
    const adapter = input.repoId ? this.pulls.adapter(this.pulls.repoRow(input.repoId)) : this.hosts.for(remote.host);
    // The base check and the push each take a round trip to origin, so they run side by side. A missing base is
    // reported after the push: the branch is on origin by then, and nothing was forced.
    const [baseError, pushError] = await Promise.all([
      this.checkBase(input.dir, input.base),
      input.pushed ? Promise.resolve(null) : this.push(input, slug),
    ]);
    if (baseError) throw baseError;
    if (pushError) throw pushError;
    // A retry, a second browser or a Fix retry finds the pull request the first call opened.
    const open = input.repoId
      ? await this.openFor(input.repoId, input.branch)
      : (await adapter.list(slug, PrState.Open)).find((pr) => pr.branch === input.branch);
    if (open) {
      this.remember(input.sessionId, input.branch, open);
      return { number: open.number, url: open.url, created: false };
    }
    const made = await this.logged(
      input.sessionId,
      ActionKind.Pr,
      `${slug}#${input.branch}`,
      `open pull request ${input.branch} -> ${input.base}`,
      async () => {
        try {
          return await adapter.open(slug, {
            title: input.title,
            body: input.body,
            head: input.branch,
            base: input.base,
            ...(input.draft ? { draft: true } : {}),
            ...(input.labels?.length ? { labels: input.labels } : {}),
          });
        } catch (error) {
          // The host's own refusal or rate limit says what happened; anything else is a failed host call.
          if (error instanceof ApiError && error.status !== 404) throw error;
          throw new ApiError(
            502,
            ErrorCode.UpstreamFailed,
            error instanceof ApiError ? error.message : 'the Git host did not open the pull request',
          );
        }
      },
    );
    // The header reads the kept list: it gets the new pull request now, so it shows the link at once.
    if (input.repoId) {
      this.pulls.noteOpened(input.repoId, {
        ...made,
        title: input.title,
        body: input.body,
        branch: input.branch,
        base: input.base,
        head: (await this.git.branchHead(input.dir, input.branch)) ?? '',
      });
    }
    this.remember(input.sessionId, input.branch, made);
    return { ...made, created: true };
  }

  /** The error to report when `origin` has no `base` or cannot be read; null when it has it. */
  private async checkBase(dir: string, base: string): Promise<ApiError | null> {
    try {
      await this.git.remoteHead(dir, base, true);
      return null;
    } catch (error) {
      const why = error instanceof GitFailed ? error.message : '';
      // Origin answered and has no such branch; any other failure is origin not answering.
      if (/couldn't find remote ref|^no origin\//.test(why)) {
        return validationFailed(`base branch ${base} is not on origin`);
      }
      return new ApiError(502, ErrorCode.UpstreamFailed, why || 'could not read origin');
    }
  }

  /** Pushes `input.branch` from `input.dir` with an Action Log row, never forced. Throws the error to report. */
  async pushFrom(input: PublishInput): Promise<void> {
    const slug = input.remote.slug;
    if (slug === null || !this.supported(input.remote)) {
      throw new ApiError(409, ErrorCode.InvalidState, 'origin is not on a Git host the console can push to from here');
    }
    const failed = await this.push(input, slug);
    if (failed) throw failed;
  }

  /** Whether the console pushes to and opens pull requests on `remote`. */
  supported(remote: { host: GitHost; slug: string | null }): boolean {
    return remote.host !== GitHost.Local && remote.slug !== null && this.hosts.supports(remote.host);
  }

  /** Pushes the branch with an Action Log row; the error to report, or null when it is on origin. */
  private async push(input: PublishInput, slug: string): Promise<ApiError | null> {
    try {
      await this.logged(
        input.sessionId,
        ActionKind.Git,
        `${slug}#${input.branch}`,
        `git push origin ${input.branch}`,
        async () => {
          try {
            // A branch checked out in `dir` that moved on origin is rebased onto the new tip and pushed again, never forced.
            if ((await this.git.currentBranch(input.dir)) === input.branch) {
              await this.git.pushHeadRebasing(input.dir, input.branch, 3, input.hooks);
            } else {
              await this.git.pushHead(input.dir, input.branch, `refs/heads/${input.branch}`, input.hooks);
            }
          } catch (error) {
            if (error instanceof HookFailed) throw new ApiError(409, ErrorCode.HookFailed, error.message);
            if (error instanceof RebaseConflict) {
              throw new ApiError(
                409,
                ErrorCode.BranchMoved,
                `Conflict: ${input.branch} moved on origin and rebasing onto it conflicts. The rebase was aborted and nothing was pushed. Resolve the conflict by hand, then open the pull request again.`,
              );
            }
            if (error instanceof BranchMoved) {
              throw new ApiError(409, ErrorCode.BranchMoved, 'Branch moved on origin: nothing was pushed');
            }
            throw new ApiError(
              502,
              ErrorCode.UpstreamFailed,
              error instanceof GitFailed && error.message ? error.message : 'git push failed',
            );
          }
        },
      );
      return null;
    } catch (error) {
      return error instanceof ApiError ? error : new ApiError(502, ErrorCode.UpstreamFailed, 'git push failed');
    }
  }

  /** A `repo` Session lists the pull requests it opened, each with its branch; the header shows the one of its own branch. */
  private remember(sessionId: string, branch: string, pull: { number: number; url: string }): void {
    if (this.sessions.get(sessionId).kind !== SessionKind.Repo) return;
    this.sessions.rememberPullRequest(sessionId, { number: pull.number, url: pull.url, branch });
  }

  /** The Action Log row exists before the work; a failure finishes it with the reason. */
  private async logged<T>(
    sessionId: string,
    kind: ActionKind,
    target: string,
    command: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const row = this.actionLog.start({ sessionId, kind, target, command, actor: ActionActor.Operator });
    try {
      const result = await action();
      this.actionLog.finish(row, ActionOutcome.Ok);
      return result;
    } catch (error) {
      this.actionLog.finish(row, ActionOutcome.Failed, error instanceof Error ? error.message : 'failed');
      throw error;
    }
  }

  /** The pull request open for `branch`, read from the kept list; null when none, or when the host cannot be read. */
  private async openFor(repoId: string, branch: string): Promise<{ number: number; url: string } | null> {
    try {
      const list = await this.pulls.list({ repo_id: repoId, state: PrState.Open });
      const found = list.data.find((pr) => pr.branch === branch);
      return found ? { number: found.number, url: found.url } : null;
    } catch {
      return null;
    }
  }

  /** The Repo and branch of a `repo` Session, or null for any other Session. */
  private target(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null || session.branch === null) return null;
    const repo = this.store.db
      .select()
      .from(repos)
      .where(and(eq(repos.id, session.repoId), isNull(repos.removedAt)))
      .get();
    return repo ? { repo, branch: session.branch } : null;
  }

  /** The Session's Repo and branch, or `invalid_state` when no pull request can open from it. */
  private async openable(sessionId: string, base?: string, onBranch?: string) {
    const target = this.target(sessionId);
    if (!target) throw new ApiError(409, ErrorCode.InvalidState, 'Only a Session in a Repo opens a pull request');
    const found = { repo: target.repo, branch: onBranch ?? target.branch };
    const { repo, branch } = found;
    if (repo.host === GitHost.Local || repo.remoteSlug === null || !this.hosts.supports(repo.host)) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'origin is not on a Git host the console can open a pull request on',
      );
    }
    if (branch === repo.defaultBranch) {
      throw new ApiError(409, ErrorCode.InvalidState, `${branch} is the default branch: nothing to open`);
    }
    // Another base may not be in the Repo yet; the push and the host judge that one.
    if (
      (base === undefined || base === repo.defaultBranch) &&
      (await this.git.commitsAhead(repo.path, repo.defaultBranch, branch)) === 0
    ) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `${branch} has no commits ${repo.defaultBranch} lacks: nothing to open`,
      );
    }
    return found;
  }
}

/** The draft with each line in `lines` at the foot of its description, those it already holds left out. */
export function withIssueLines(draft: PullRequestDraft, lines: string[]): PullRequestDraft {
  const description = draft.description ?? '';
  const missing = lines.filter((line) => !description.includes(line));
  if (missing.length === 0) return draft;
  return { ...draft, description: [description.trimEnd(), missing.join('\n')].filter(Boolean).join('\n\n') };
}
