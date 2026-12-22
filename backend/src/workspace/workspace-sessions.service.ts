import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AccessMode,
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CommitSession,
  type CommittedSession,
  type CreateRepoSession,
  createRepoSessionSchema,
  ErrorCode,
  type FolderTarget,
  LayoutCommandKind,
  type PrAction,
  PrActionState,
  resolveWorktreeCleanup,
  type Session,
  SessionKind,
  SessionState,
  WorktreeSubmodules,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { ActionLogService } from '../action-log/action-log.service';
import { ReachableConnections } from '../agent/reachable-connections';
import { SessionKinds } from '../agent/session-kinds';
import { type SessionRow, SessionsService, toSession } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError, parseInput, validationFailed } from '../common/errors';
import { asBackground } from '../common/spawn-pool';
import { deletedSessionWorktrees, repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GIT, Git, GitFailed } from '../repos/git';
import { ProjectFileService } from '../repos/project-file.service';
import { cleanupOf, ReposService } from '../repos/repos.service';
import { TextGenerationService } from '../text-generation/text-generation.service';
import { FOLDER_OPENER, type FolderOpener } from './folder-opener';

type RepoRow = typeof repos.$inferSelect;

/** A Session worktree the console made for a Repo. */
export type WorktreeMade = { session: SessionRow; repo: RepoRow; dir: string };

/**
 * Sessions that run in a Repo. Each has a git worktree of its own under the data folder, so Sessions on different
 * branches work at once and nothing is checked out in the operator's own folder. The worktree starts from the newest
 * commit of the Repo's default branch, fetched from origin.
 */
@Injectable()
export class WorkspaceSessionsService {
  /** Worktrees being made, so two requests for one Session make it once. */
  private readonly making = new Map<string, Promise<string>>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(FOLDER_OPENER) private readonly opener: FolderOpener,
    @Inject(TextGenerationService) private readonly textGeneration: TextGenerationService,
    @Inject(ReachableConnections) connections: ReachableConnections,
    @Inject(SessionKinds) kinds: SessionKinds,
    @Optional() @Inject(ReposService) private readonly reposService?: ReposService,
    @Optional() @Inject(ProjectFileService) private readonly projectFile?: ProjectFileService,
  ) {
    kinds.register(SessionKind.Repo, {
      workingDir: (session) => this.worktreeDir(session.id),
      acceptsMessages: true,
      connectionsNote: () => connections.note(),
      create: (body) => this.create(parseInput(createRepoSessionSchema, body, 'body')),
      prepare: async (session) => {
        await this.ensure(session);
        // A Setup script with `async: false` holds the run until it exits; its failure does not.
        await this.runGates.get(session.id)?.catch(() => undefined);
        this.announceAction(session.id, PrActionState.Working);
      },
      refresh: (session) => this.refreshDefault(session).catch(() => undefined),
      // A run that worked elsewhere, such as a Verification in its scratch copy, says nothing about the Session's branch.
      afterRun: async (session, run) => {
        if (run.workingDir === this.worktreeDir(session.id)) await this.followBranch(session.id);
        this.announceAction(session.id);
      },
      removed: async (session, options) => {
        this.announceAction(session.id, PrActionState.NotSubmitted, session);
        await this.release(session, options.worktree);
      },
    });
    kinds.register(SessionKind.PrReview, {
      workingDir: (session) => this.folder(session.repoId),
      acceptsMessages: false,
    });
  }

  /** A PR action Session's run began or ended, or the Session was deleted: its state in the pull request view changes. */
  private announceAction(sessionId: string, started?: PrActionState, removed?: SessionRow): void {
    const row = removed ?? this.sessions.get(sessionId);
    if (row.prAction === null || row.repoId === null || row.prNumber === null) return;
    const state = started ?? (row.prActionSubmittedAt !== null ? PrActionState.Submitted : PrActionState.NotSubmitted);
    this.store.write((_tx, emit) =>
      emit('pull_request.action_changed', {
        repo_id: row.repoId as string,
        number: row.prNumber as number,
        action: row.prAction as PrAction,
        session_id: row.id,
        state,
      }),
    );
  }

  private readonly madeListeners: ((made: WorktreeMade) => void)[] = [];
  /** Sessions whose runs wait for something the worktree's making started, such as a Setup script. */
  private readonly runGates = new Map<string, Promise<unknown>>();

  /** Hears each Session worktree the console makes for a Repo, after it is ready (not a PR Session's). */
  onWorktreeMade(listener: (made: WorktreeMade) => void): void {
    this.madeListeners.push(listener);
  }

  /** The Session's next runs start once `until` settles. */
  holdRuns(sessionId: string, until: Promise<unknown>): void {
    const gate = until.finally(() => {
      if (this.runGates.get(sessionId) === gate) this.runGates.delete(sessionId);
    });
    this.runGates.set(sessionId, gate);
  }

  /** Where a `repo` Session works. */
  worktreeDir(sessionId: string): string {
    return path.join(this.dataDir, 'session-worktrees', sessionId);
  }

  async create(input: CreateRepoSession): Promise<Session> {
    const folder = this.folder(input.repo_id);
    const branches = await this.git.branches(folder);
    if (!branches.some((branch) => branch.name === input.branch)) {
      if (input.new_branch) {
        // The newest code first: a new branch starts where the default branch is on origin, not where the folder left it.
        const { defaultBranch } = this.repo(input.repo_id);
        await this.logged(
          null,
          folder,
          `git fetch origin ${defaultBranch} && git branch ${input.branch} origin/${defaultBranch}`,
          async () => {
            const base = await this.git.codeBase(folder, [defaultBranch], true);
            await this.git.createBranch(folder, input.branch, base.ref);
          },
        );
      } else if (input.from_origin) {
        await this.logged(
          null,
          folder,
          `git fetch origin ${input.branch} && git branch --track ${input.branch} origin/${input.branch}`,
          () => this.git.trackBranch(folder, input.branch, true),
        );
      } else {
        throw validationFailed(`invalid body: branch ${input.branch} is not in this Repo`);
      }
    }
    const row = this.sessions.create({
      kind: SessionKind.Repo,
      repoId: input.repo_id,
      branch: input.branch,
      model: input.model,
      effort: input.effort,
      access_mode: input.access_mode,
    });
    // The worktree starts from the default branch as last fetched, so the Session opens at once; the newest commits
    // follow in the background and, at the latest, before the first run's first tool (`refreshDefault`).
    try {
      await this.ensure(row, false);
    } catch (error) {
      this.sessions.remove(row.id);
      throw error;
    }
    const follow = asBackground(() => this.followOrigin(row))
      .catch(() => undefined)
      .finally(() => this.following.delete(row.id));
    this.following.set(row.id, follow);
    return this.sessions.view(row);
  }

  /**
   * The Session's worktree, made when it is missing: the Repo's default branch is fetched from origin first, and a
   * Session on that branch starts at its newest commit on a detached HEAD, since the Repo's own folder may hold the
   * branch. A Session on another branch checks that branch out, moved forward to origin when it is behind.
   */
  async ensure(session: SessionRow, fetch = true): Promise<string> {
    const dir = this.worktreeDir(session.id);
    if (await isWorktree(dir)) return dir;
    const running = this.making.get(session.id);
    if (running) return running;
    const work = this.make(session, dir, fetch).finally(() => this.making.delete(session.id));
    this.making.set(session.id, work);
    return work;
  }

  /**
   * Moves a PR Session's worktree to the pull request's head commit, uncommitted changes travelling along. False when
   * the Session has no worktree yet. Throws `upstream_failed` with git's message when it cannot move.
   */
  async moveToCommit(session: SessionRow, sha: string): Promise<boolean> {
    const dir = this.worktreeDir(session.id);
    if (!(await isWorktree(dir))) return false;
    const repo = this.repo(session.repoId);
    await this.logged(session.id, repo.path, `git checkout --detach ${sha}`, async () => {
      // A run wrote in this folder: the daemon's `git` runs here only while it is still the worktree the console made.
      await this.git.requireWorktree(dir, repo.path);
      await this.git.checkoutDetached(dir, sha);
    });
    return true;
  }

  /**
   * Who has `branch` checked out: the Repo's own folder, which is the operator's and stays on it, another Session's
   * worktree, which a Session may share, or no one.
   */
  private async holder(repoPath: string, branch: string): Promise<'folder' | 'worktree' | null> {
    const holder = await this.git.worktreeOf(repoPath, branch);
    if (holder === null) return null;
    return holder === (await realpath(repoPath).catch(() => repoPath)) ? 'folder' : 'worktree';
  }

  /** The Session's worktree when it has one; null before its first run or when it was taken away. */
  async existingWorktree(sessionId: string): Promise<string | null> {
    const dir = this.worktreeDir(sessionId);
    return (await isWorktree(dir)) ? dir : null;
  }

  private async make(session: SessionRow, dir: string, fetch: boolean): Promise<string> {
    const repo = this.repo(session.repoId);
    // A PR action Session works at the pull request's head commit, on no branch of its own.
    if (session.prActionHeadSha !== null) {
      const head = session.prActionHeadSha;
      await this.logged(session.id, repo.path, `git worktree add --detach ${dir} ${head}`, () =>
        this.git.addWorktree(repo.path, dir, head),
      );
      return dir;
    }
    const branch = await this.branchToCheckOut(session, repo);
    const onDefault = branch === repo.defaultBranch;
    const row = this.repoRow(session.repoId);
    if (this.projectFile && row) {
      const base = fetch
        ? await this.git.codeBase(repo.path, [repo.defaultBranch]).catch(() => null)
        : await this.git.codeBaseKept(repo.path, [repo.defaultBranch]).catch(() => null);
      const ref = onDefault ? (base?.ref ?? repo.defaultBranch) : branch;
      const plan = await this.projectFile.planWorktree(row, ref);
      if (plan.layout !== null) {
        await this.makeWithLayout(session, row, dir, branch, onDefault ? ref : (base?.ref ?? null), plan.layout.create);
        this.announceMade(session, row, dir);
        return dir;
      }
      await this.logged(
        session.id,
        repo.path,
        `git worktree add ${onDefault ? '--detach ' : ''}${dir}${onDefault ? ` ${ref}` : ` ${branch}`}`,
        async () => {
          const holder = onDefault ? null : await this.holder(repo.path, branch);
          const sparse = { sparsePatterns: plan.sparsePatterns };
          if (onDefault) {
            await this.git.addSessionWorktree(repo.path, dir, null, ref, false, sparse);
          } else if (holder === 'folder') {
            await this.git.addSessionWorktree(repo.path, dir, null, branch, false, sparse);
            if (fetch) await this.git.pull(dir, branch);
          } else {
            await this.git.addSessionWorktree(repo.path, dir, branch, ref, holder === 'worktree', sparse);
            if (fetch) await this.git.pull(dir, branch);
          }
        },
      );
      await this.fillSubmodules(session.id, dir, plan.submodules.value);
      this.announceMade(session, row, dir);
      return dir;
    }
    await this.logged(
      session.id,
      repo.path,
      `${fetch ? `git fetch origin ${repo.defaultBranch} && ` : ''}git worktree add ${onDefault ? '--detach ' : ''}${dir}${onDefault ? '' : ` ${branch}`}`,
      async () => {
        const base = fetch
          ? await this.git.codeBase(repo.path, [repo.defaultBranch])
          : await this.git.codeBaseKept(repo.path, [repo.defaultBranch]);
        const holder = onDefault ? null : await this.holder(repo.path, branch);
        if (onDefault) {
          await this.git.addSessionWorktree(repo.path, dir, null, base.ref);
        } else if (holder === 'folder') {
          // The operator's folder keeps the branch: the Session starts at its commit on a detached HEAD, moved forward
          // to origin when it is behind.
          await this.git.addSessionWorktree(repo.path, dir, null, branch);
          if (fetch) await this.git.pull(dir, branch);
        } else {
          await this.git.addSessionWorktree(repo.path, dir, branch, base.ref, holder === 'worktree');
          if (fetch) await this.git.pull(dir, branch);
        }
      },
    );
    return dir;
  }

  private announceMade(session: SessionRow, repo: RepoRow, dir: string): void {
    for (const listener of this.madeListeners) listener({ session, repo, dir });
  }

  /**
   * Checks out the worktree's submodules as the Submodules choice says. A failure leaves the worktree as it is, with the
   * Action Log row saying so: `git submodule update --init` in the Session's folder finishes it.
   */
  private async fillSubmodules(sessionId: string, dir: string, mode: WorktreeSubmodules): Promise<void> {
    if (mode === WorktreeSubmodules.None || !(await this.git.declaresSubmodules(dir))) return;
    const recursive = mode === WorktreeSubmodules.Recursive;
    await this.logged(sessionId, dir, `git submodule update --init${recursive ? ' --recursive' : ''}`, () =>
      this.git.updateSubmodules(dir, recursive),
    ).catch(() => undefined);
  }

  /**
   * Makes the worktree with the Project file's `worktreeLayout.create`, once the operator approved its exact text. A
   * Session an agent started runs it only in Full access. What it made must be a worktree of the Repo on the
   * Session's branch; anything else is rolled back.
   */
  private async makeWithLayout(
    session: SessionRow,
    row: RepoRow,
    dir: string,
    branch: string,
    base: string | null,
    command: string,
  ): Promise<void> {
    const files = this.projectFile as ProjectFileService;
    if (!files.isApproved(row.id, LayoutCommandKind.Create, command)) {
      throw new ApiError(
        409,
        ErrorCode.LayoutApprovalRequired,
        `${row.name}'s ops-console.json lays out worktrees with a command the operator has not approved on this machine. Approve it on the Repos page.`,
      );
    }
    if (session.spawnedBySessionId !== null && session.accessMode !== AccessMode.Full) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `A Session an agent started runs ${row.name}'s worktree layout only in Full access`,
      );
    }
    try {
      await files.runLayout({
        repo: row,
        kind: LayoutCommandKind.Create,
        command,
        sessionId: session.id,
        root: dir,
        projectPath: dir,
        branch,
        base,
      });
      await files.verifyLayoutWorktree(row, dir, branch, branch === row.defaultBranch);
    } catch (error) {
      await this.git.removeWorktree(dir).catch(() => undefined);
      if (error instanceof GitFailed) throw new ApiError(502, ErrorCode.UpstreamFailed, error.message);
      throw error;
    }
  }

  /**
   * Runs the Project file's approved `worktreeLayout.remove` before the console takes a Session worktree away. Its
   * failure is in the Action Log and does not stop the removal.
   */
  async layoutRemove(repoId: string | null, sessionId: string, dir: string, branch: string | null): Promise<void> {
    const row = this.repoRow(repoId);
    if (!this.projectFile || !row) return;
    const read = await this.projectFile.readFolder(row.path);
    const remove = read.status === 'parsed' && read.ok ? read.file.worktreeLayout?.remove : undefined;
    if (!remove || !this.projectFile.isApproved(row.id, LayoutCommandKind.Remove, remove)) return;
    await this.projectFile
      .runLayout({
        repo: row,
        kind: LayoutCommandKind.Remove,
        command: remove,
        sessionId,
        root: dir,
        projectPath: dir,
        branch: branch ?? row.defaultBranch,
        base: null,
        sessionLives:
          this.store.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get() !==
          undefined,
      })
      .catch(() => undefined);
  }

  private repoRow(repoId: string | null): RepoRow | undefined {
    if (repoId === null) return undefined;
    return this.store.db.select().from(repos).where(eq(repos.id, repoId)).get();
  }

  /**
   * The branch a missing worktree is made on: the Session's own when the Repo has it, else when origin has it (made a
   * local branch tracking it). A branch origin says it does not have, and the Repo lacks, leaves the Session on the
   * default branch; an origin that cannot be asked fails the make, so the Session keeps its branch.
   */
  private async branchToCheckOut(session: SessionRow, repo: { path: string; defaultBranch: string }): Promise<string> {
    const branch = session.branch ?? repo.defaultBranch;
    if (branch === repo.defaultBranch) return branch;
    if (await this.git.hasCommit(repo.path, `refs/heads/${branch}`)) return branch;
    const onOrigin = await this.git.originHasBranch(repo.path, branch);
    if (onOrigin === null) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `Could not reach origin to check out ${branch}; try again`);
    }
    if (onOrigin) {
      await this.logged(session.id, repo.path, `git fetch origin ${branch} && git branch --track ${branch}`, () =>
        this.git.trackBranch(repo.path, branch, true),
      );
      return branch;
    }
    this.sessions.write(session.id, { branch: repo.defaultBranch });
    return repo.defaultBranch;
  }

  /** Moves a new Session's worktree forward to its branch on origin once the Session is open. Never throws. */
  private async followOrigin(session: SessionRow): Promise<void> {
    const repo = this.repo(session.repoId);
    await this.git
      .pull(this.worktreeDir(session.id), session.branch ?? repo.defaultBranch, true)
      .catch(() => undefined);
  }

  /**
   * The console fetches the Repo's default branch before each run, so the agent never fetches, and
   * `origin/<default branch>` is the newest commit when the agent reads it. A Session left clean on the default
   * branch's detached HEAD also moves forward to it. A failed fetch leaves the last fetched commit.
   */
  private async refreshDefault(session: SessionRow): Promise<void> {
    const repo = this.repo(session.repoId);
    const dir = this.worktreeDir(session.id);
    // A status git cannot read counts as changes: the worktree stays where it is and only the fetch runs.
    const follows =
      session.branch === repo.defaultBranch &&
      (await this.git.branchName(dir)) === null &&
      !(await this.git.isDirty(dir).catch(() => true));
    if (follows) await this.git.pull(dir, repo.defaultBranch);
    else await this.git.remoteHead(repo.path, repo.defaultBranch).catch(() => undefined);
  }

  /** A new Session's pull of the newest commits, still going; its `git` works in the worktree. */
  private readonly following = new Map<string, Promise<void>>();

  private readonly deferredListeners: (() => void)[] = [];

  /** Hears a deleted Session's worktree left for Worktree cleanup to remove once it is safe. */
  onDeferredRemoval(listener: () => void): void {
    this.deferredListeners.push(listener);
  }

  /**
   * What happens to a deleted Session's worktree. With "Delete worktrees with deleted Sessions" on for its Repo, it is
   * left for Worktree cleanup, which removes it once nothing keeps it. Otherwise the operator's answer decides: `keep`
   * leaves the folder, `remove` (or no answer) takes it now. Its branch and commits stay in the Repo either way.
   */
  private async release(session: SessionRow, choice: 'remove' | 'keep' | undefined): Promise<void> {
    const dir = this.worktreeDir(session.id);
    if (!(await isWorktree(dir))) return;
    const repo =
      session.repoId === null
        ? undefined
        : this.store.db.select().from(repos).where(eq(repos.id, session.repoId)).get();
    const rules = this.reposService
      ? resolveWorktreeCleanup(this.reposService.worktreeCleanupRules(), repo ? cleanupOf(repo) : null)
      : null;
    // A caller that names the choice gets it; with none, the rule hands the worktree to the sweep.
    if (rules?.on_delete && repo && choice === undefined) {
      this.store.write((tx) =>
        tx
          .insert(deletedSessionWorktrees)
          .values({
            path: dir,
            sessionId: session.id,
            repoId: repo.id,
            branch: session.branch,
            title: session.title,
            deletedAt: new Date().toISOString(),
            lastActivityAt: session.lastActiveAt,
          })
          .onConflictDoNothing()
          .run(),
      );
      for (const listener of this.deferredListeners) listener();
      return;
    }
    if (choice === 'keep') return;
    // Windows keeps a folder a running process works in, so the pull ends before the folder goes.
    await this.following.get(session.id);
    await this.layoutRemove(session.repoId, session.id, dir, session.branch);
    await this.git.removeWorktree(dir);
  }

  /** Stashes the worktree's uncommitted changes, then checks out `branch` there, or makes it from the current one with `create`. */
  async checkout(
    sessionId: string,
    branch: string,
    create: boolean,
    from?: string,
  ): Promise<{ session: Session; stashed: boolean }> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Only a repo Session has a branch');
    }
    if (session.state !== SessionState.Idle && session.state !== SessionState.Failed) {
      throw new ApiError(409, ErrorCode.InvalidState, 'The Session is still running');
    }
    const repo = this.repo(session.repoId);
    const folder = await this.ensure(session);
    let stashed = false;
    const dirty = await this.git.isDirty(folder).catch((error) => {
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        error instanceof GitFailed && error.message ? error.message : 'git status failed',
      );
    });
    if (dirty) {
      await this.logged(sessionId, folder, `git stash push --include-untracked`, () =>
        this.git.stash(folder, `ops-console: before switching to ${branch}`),
      );
      stashed = true;
    }
    const holder = create ? null : await this.holder(repo.path, branch);
    await this.logged(
      sessionId,
      folder,
      holder === 'folder'
        ? `git checkout --detach ${branch}`
        : `git checkout ${create ? '-b ' : ''}${branch}${create && from ? ` ${from}` : ''}`,
      async () => {
        if (holder !== 'folder') return this.git.checkout(folder, branch, create, from, holder === 'worktree');
        await this.git.checkoutDetached(folder, branch);
        await this.git.pull(folder, branch);
      },
    );
    return {
      session: toSession(this.sessions.write(sessionId, { branch }), this.sessions.pullRequestsFor(sessionId)),
      stashed,
    };
  }

  /** The Session's worktree, or `invalid_state` when a repo Session has none yet. */
  private async worktreeOrThrow(sessionId: string): Promise<{ dir: string; branch: string }> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Only a repo Session has a branch');
    }
    const dir = await this.existingWorktree(sessionId);
    if (dir === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no worktree yet');
    const branch = (await this.git.branchName(dir)) ?? session.branch;
    if (branch === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session is on no branch');
    return { dir, branch };
  }

  /**
   * Commits every change in the Session's worktree as the operator: with `message`, or one written from the files. With
   * `new_branch` the commit lands on a new branch made from the current one, and the Session follows it. The Repo's
   * git hooks are skipped, as in every scratch copy; the host's CI still checks the push.
   */
  async commit(sessionId: string, input: CommitSession): Promise<CommittedSession> {
    const session = this.sessions.get(sessionId);
    if (session.state !== SessionState.Idle && session.state !== SessionState.Failed) {
      throw new ApiError(409, ErrorCode.InvalidState, 'The Session is still running');
    }
    const { dir, branch } = await this.worktreeOrThrow(sessionId);
    const paths = await this.git.uncommittedPaths(dir);
    const files = paths.length;
    if (files === 0) throw new ApiError(409, ErrorCode.InvalidState, 'Nothing to commit');
    const typed = input.message?.trim() ?? '';
    // With a text generator chosen it writes a blank message and the new branch's name; else the file names do.
    const written = typed ? null : await this.generatedCommit(session, dir, branch, input.new_branch);
    const message = typed || written?.message || commitMessage(paths);
    let target = branch;
    if (input.new_branch) {
      const fragment =
        written?.branch ??
        (typed ? await this.textGeneration.branchName(typed, session.repoId) : null) ??
        slugOf(message);
      target = await this.newBranchName(dir, fragment);
      await this.logged(sessionId, dir, `git checkout -b ${target}`, () => this.git.checkout(dir, target, true));
    }
    const sha = await this.logged(sessionId, dir, `git commit -m ${JSON.stringify(message)}`, () =>
      this.git.commitAll(dir, message),
    );
    if (sha === null) throw new ApiError(409, ErrorCode.InvalidState, 'Nothing to commit');
    if (target !== session.branch) this.sessions.write(sessionId, { branch: target });
    return { sha, branch: target, message, files };
  }

  /** The chosen text generator's message for the worktree's changes, staged first; null with Default or on failure. */
  private async generatedCommit(session: SessionRow, dir: string, branch: string, includeBranch: boolean) {
    if (!this.textGeneration.active(session.repoId)) return null;
    const staged = await this.git.stagedChanges(dir).catch(() => null);
    if (staged === null) return null;
    return this.textGeneration.commitMessage(
      { dir, repoId: session.repoId },
      { branch, stagedSummary: staged.summary, stagedPatch: staged.patch, includeBranch },
    );
  }

  /** `ops/<slug>`, with a number added when the branch exists. */
  private async newBranchName(dir: string, slug: string): Promise<string> {
    const taken = new Set((await this.git.branches(dir)).map((branch) => branch.name));
    for (let n = 1; ; n++) {
      const name = n === 1 ? `ops/${slug}` : `ops/${slug}-${n}`;
      if (!taken.has(name)) return name;
    }
  }

  /** Opens the Session's worktree in the operator's editor or file manager. */
  async openFolder(sessionId: string, target: FolderTarget): Promise<void> {
    const dir = this.worktreeDir(sessionId);
    const session = this.sessions.get(sessionId);
    const where = (await isWorktree(dir))
      ? dir
      : session.kind === SessionKind.Repo && session.repoId
        ? this.folder(session.repoId)
        : null;
    if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    await this.opener(where, target).catch(() => {
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Could not open the folder on this machine');
    });
  }

  /**
   * The folder and branch the push reads: the Session's worktree and the branch checked out in it. A worktree Worktree
   * cleanup removed is made again first.
   */
  async pushTarget(sessionId: string): Promise<{ dir: string; branch: string }> {
    const session = this.sessions.get(sessionId);
    if (session.kind === SessionKind.Repo && session.repoId !== null) await this.ensure(session);
    return this.worktreeOrThrow(sessionId);
  }

  /**
   * Moves the Session to the branch its worktree is on, as when the agent made a branch for its fix. A detached HEAD,
   * which a Session on the default branch starts with, leaves the Session's branch as it is.
   */
  async followBranch(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null) return;
    const dir = this.worktreeDir(sessionId);
    if (!(await isWorktree(dir))) return;
    const branch = await this.git.branchName(dir);
    if (branch !== null && branch !== session.branch) this.follow(session.id, branch);
  }

  /** Only an idle or failed Session moves: a running one may be mid-checkout. */
  private follow(sessionId: string, branch: string): void {
    const now = this.sessions.get(sessionId);
    if (now.state !== SessionState.Idle && now.state !== SessionState.Failed) return;
    this.sessions.write(sessionId, { branch });
  }

  /** The Action Log row exists before git runs; a refusal from git becomes `upstream_failed`. */
  private async logged<T>(
    sessionId: string | null,
    folder: string,
    command: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const row = this.actionLog.start({
      sessionId,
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
      const message = error instanceof GitFailed && error.message ? error.message : 'git failed';
      this.actionLog.finish(row, ActionOutcome.Failed, message);
      throw new ApiError(502, ErrorCode.UpstreamFailed, message);
    }
  }

  private folder(repoId: string | null): string {
    return this.repo(repoId).path;
  }

  private repo(repoId: string | null): { path: string; defaultBranch: string } {
    const row =
      repoId === null
        ? undefined
        : this.store.db
            .select({ path: repos.path, defaultBranch: repos.defaultBranch })
            .from(repos)
            .where(and(eq(repos.id, repoId), isNull(repos.removedAt)))
            .get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
    return row;
  }
}

/** Whether `dir` is a git worktree: its `.git` is a file. */
async function isWorktree(dir: string): Promise<boolean> {
  return stat(path.join(dir, '.git')).then(
    (info) => info.isFile(),
    () => false,
  );
}

/** The words of a commit message as a branch fragment: `Add C` is `add-c`. */
function slugOf(message: string): string {
  return (
    message
      .toLowerCase()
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
