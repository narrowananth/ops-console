import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CreateRepoSession,
  createRepoSessionSchema,
  ErrorCode,
  type FolderTarget,
  PrActionState,
  type Session,
  SessionKind,
  SessionState,
  STORAGE_CLEANUP_SETTING,
  storageCleanupSettingSchema,
  WorkspaceMode,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { ActionLogService } from '../action-log/action-log.service';
import { ReachableConnections } from '../agent/reachable-connections';
import { SessionKinds } from '../agent/session-kinds';
import type { Round } from '../agent/session-rounds';
import { extraRepoIds, type SessionRow, SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError, parseInput, validationFailed } from '../common/errors';
import { asBackground } from '../common/spawn-pool';
import { repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GIT, Git, GitFailed } from '../repos/git';
import { ProjectFileService } from '../repos/project-file.service';
import { SettingsService } from '../settings/settings.service';
import { FOLDER_OPENER, type FolderOpener, type OpenAt } from './folder-opener';
import { landing } from './session-diffs.service';
import { WorktreeSetups } from './worktree-setups';

export type RepoRow = typeof repos.$inferSelect;

/** A Session worktree the console made for a Repo. */
export type WorktreeMade = { session: SessionRow; repo: RepoRow; dir: string };

/**
 * Where a Git action or a status read works: the Session's own checkout or an Opened Repo's, the branch checked out
 * there (null on a detached HEAD), and the Repo.
 */
export type Checkout = { dir: string; branch: string | null; repo: RepoRow; opened: boolean };

const RUNNING: SessionState[] = [SessionState.Working, SessionState.WaitingApproval, SessionState.WaitingInput];

/**
 * Sessions that run in a Repo. Each has a git worktree of its own under the data folder, so Sessions on different
 * branches work at once and nothing is checked out in the operator's own folder. The worktree starts from the newest
 * commit of the Repo's default branch, fetched from origin. A Session in Repo folder mode works in the Repo's own folder
 * instead (docs/specs/git-and-diffs.md).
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
    @Inject(ReachableConnections) connections: ReachableConnections,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Optional() @Inject(ProjectFileService) private readonly projectFile?: ProjectFileService,
    @Optional() @Inject(WorktreeSetups) private readonly setups?: WorktreeSetups,
  ) {
    kinds.register(SessionKind.Repo, {
      workingDir: (session) => this.dirOf(session),
      openedRepoFolder: (session, repoId, repoPath) => this.openedRepoFolder(session, repoId, repoPath),
      acceptsMessages: true,
      connectionsNote: () => connections.note(),
      create: (body, prNumber) => this.create(parseInput(createRepoSessionSchema, body, 'body'), prNumber),
      prepare: async (session) => {
        await this.ensure(session);
        await this.syncOpenedRepos(session);
        // A Setup script with `async: false` holds the run until it exits; its failure does not.
        await this.runGates.get(session.id)?.catch(() => undefined);
        this.announceAction(session.id, PrActionState.Working);
      },
      refresh: (session) => this.refreshDefault(session).catch(() => undefined),
      // A run that worked elsewhere, such as a Verification in its scratch copy, says nothing about the Session's branch.
      afterRun: async (session, run) => {
        if (run.workingDir === this.dirOf(session)) await this.followBranch(session.id);
        this.announceAction(session.id);
        this.gitChanged(session.id);
      },
      removed: async (session, options, round) => {
        this.announceAction(session.id, PrActionState.NotSubmitted, { row: session, round });
        await this.release(session, options.worktree);
        await this.removeOpenedRepos(session.id);
      },
    });
    kinds.register(SessionKind.PrReview, {
      workingDir: (session) => this.folder(session.repoId),
      acceptsMessages: false,
    });
  }

  /** A PR action Session's run began or ended, or the Session was deleted: its state in the pull request view changes. */
  private announceAction(
    sessionId: string,
    started?: PrActionState,
    removed?: { row: SessionRow; round: Round | null },
  ): void {
    const { row, round } = removed ?? { row: this.sessions.get(sessionId), round: this.sessions.round(sessionId) };
    if (round === null || row.repoId === null || row.prNumber === null) return;
    const state = started ?? (round.submittedAt !== null ? PrActionState.Submitted : PrActionState.NotSubmitted);
    this.store.write((_tx, emit) =>
      emit('pull_request.action_changed', {
        repo_id: row.repoId as string,
        number: row.prNumber as number,
        action: round.action,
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

  /** Where a `repo` Session's worktree goes. */
  worktreeDir(sessionId: string): string {
    return path.join(this.dataDir, 'session-worktrees', sessionId);
  }

  /** Where a `repo` Session works: its worktree, or the Repo folder in Repo folder mode. */
  dirOf(session: SessionRow): string {
    if (session.workspaceMode === WorkspaceMode.Folder && session.repoId !== null) {
      return this.folder(session.repoId);
    }
    return this.worktreeDir(session.id);
  }

  /** Where a Session's Opened Repo worktree for `repoId` goes. */
  openedRepoDir(sessionId: string, repoId: string): string {
    return path.join(this.dataDir, 'opened-repo-worktrees', sessionId, repoId);
  }

  /** The Opened Repo worktree when the Session has one, else the Repo's own folder. */
  private openedRepoFolder(session: SessionRow, repoId: string, repoPath: string): string {
    const dir = this.openedRepoDir(session.id, repoId);
    return existsSync(path.join(dir, '.git')) ? dir : repoPath;
  }

  /** Tells the Session's page to read its checkout's status again. */
  gitChanged(sessionId: string): void {
    this.store.emit('session.git_changed', { session_id: sessionId });
  }

  /** A background fetch brought the Repo new commits: its Sessions read their counts against origin again. */
  repoFetched(repoId: string): void {
    const rows = this.store.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.repoId, repoId), isNull(sessions.archivedAt)))
      .all();
    for (const row of rows) this.gitChanged(row.id);
  }

  /** `prNumber` marks a Session a pull request's Fix button makes, and a fork of one: it works on that pull request's code. */
  async create(input: CreateRepoSession, prNumber?: number): Promise<Session> {
    const folder = this.folder(input.repo_id);
    const repoRow = this.repoRow(input.repo_id);
    const mode = input.workspace_mode ?? WorkspaceMode.Worktree;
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
    if (mode === WorkspaceMode.Folder) await this.checkOutInFolder(folder, input.branch);
    const repoAccess = this.settings.locked('session_defaults.access_mode')
      ? null
      : repoRow?.preferences.defaultAccessMode;
    const row = this.sessions.create({
      kind: SessionKind.Repo,
      repoId: input.repo_id,
      branch: input.branch,
      prNumber,
      model: input.model,
      effort: input.effort,
      access_mode: input.access_mode ?? repoAccess ?? undefined,
      workspaceMode: mode,
    });
    if (mode === WorkspaceMode.Folder) return this.sessions.view(row);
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
   * branch. A Session on another branch checks that branch out, moved forward to origin when it is behind. A PR Session
   * works at `head`, its Round's commit, on no branch of its own.
   */
  async ensure(
    session: SessionRow,
    fetch = true,
    head = this.sessions.round(session.id)?.headSha ?? null,
  ): Promise<string> {
    const dir = this.dirOf(session);
    if (dir !== this.worktreeDir(session.id)) return dir;
    if (await isWorktree(dir)) return dir;
    const running = this.making.get(session.id);
    if (running) return running;
    const card = head === null ? this.setups : undefined;
    card?.making(session.id);
    const work = this.make(session, dir, fetch, head)
      .then(
        (made) => {
          card?.done(session.id);
          return made;
        },
        (error: unknown) => {
          card?.done(session.id, error instanceof Error ? error.message : 'The worktree could not be made');
          throw error;
        },
      )
      .finally(() => this.making.delete(session.id));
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

  /**
   * The Session's checkout when it has one: its worktree, null before its first run or when it was taken away, or the
   * Repo folder in Repo folder mode.
   */
  async existingWorktree(sessionId: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    const dir = this.dirOf(session);
    if (dir !== this.worktreeDir(sessionId)) return dir;
    return (await isWorktree(dir)) ? dir : null;
  }

  /** Checks out `branch` in the Repo's own folder for a Session in Repo folder mode; refuses a folder with changes. */
  private async checkOutInFolder(folder: string, branch: string): Promise<void> {
    const status = await this.git.status(folder).catch((error) => {
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        error instanceof GitFailed ? error.message : 'git status failed',
      );
    });
    if (status.branch === branch) return;
    if (status.dirty) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `The Repo folder has uncommitted changes on ${status.branch ?? 'a detached HEAD'}: commit or stash them before working on ${branch} there, or start in a worktree`,
      );
    }
    // A branch another Session's worktree holds is shared, as worktrees share it among themselves.
    await this.logged(null, folder, `git checkout --ignore-other-worktrees ${branch}`, () =>
      this.git.checkout(folder, branch, false, undefined, true),
    );
  }

  /** Another Session's run works in `dir` now: a Git action or a branch switch there waits for it. */
  busyElsewhere(sessionId: string, dir: string): SessionRow | null {
    const others = this.store.db
      .select()
      .from(sessions)
      .all()
      .filter((row) => row.id !== sessionId && RUNNING.includes(row.state) && row.kind === SessionKind.Repo);
    for (const row of others) {
      if (row.repoId !== null && this.dirOf(row) === dir) return row;
      for (const id of extraRepoIds(row)) {
        const repo = this.repoRow(id);
        if (repo && this.openedRepoFolder(row, id, repo.path) === dir) return row;
      }
    }
    return null;
  }

  /**
   * The checkout a Git action or a status read works in: the Session's own, or with `repoId` an Opened Repo's. `make`
   * makes a missing worktree first; without it a Session with none yet reads as null.
   */
  async checkoutOf(sessionId: string, repoId?: string, make = true): Promise<Checkout | null> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Only a Session in a Repo has a checkout');
    }
    if (repoId !== undefined && repoId !== session.repoId) {
      if (!extraRepoIds(session).includes(repoId)) {
        throw new ApiError(404, ErrorCode.NotFound, 'no such Repo opened to this Session');
      }
      const repo = this.repoRow(repoId);
      if (!repo || repo.removedAt !== null) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
      if (make) await this.syncOpenedRepos(session);
      const dir = this.openedRepoFolder(session, repoId, repo.path);
      return { dir, branch: await this.git.branchName(dir), repo, opened: true };
    }
    const repo = this.repoRow(session.repoId);
    if (!repo || repo.removedAt !== null) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
    const dir = make ? await this.ensure(session) : await this.existingWorktree(sessionId);
    if (dir === null) return null;
    return { dir, branch: await this.git.branchName(dir), repo, opened: false };
  }

  /**
   * Makes a worktree for each Opened Repo that has none, at the newest commit of its default branch as last fetched,
   * and takes away the clean worktrees of Repos no longer open. A Session in Repo folder mode works in the Opened
   * Repos' own folders. A worktree that cannot be made leaves the Repo's folder in its place, with the Action Log row
   * saying why.
   */
  async syncOpenedRepos(session: SessionRow): Promise<void> {
    if (session.kind !== SessionKind.Repo || session.workspaceMode === WorkspaceMode.Folder) return;
    const open = new Set(extraRepoIds(session));
    const root = path.join(this.dataDir, 'opened-repo-worktrees', session.id);
    for (const name of await readdir(root).catch(() => [])) {
      if (open.has(name)) continue;
      const dir = path.join(root, name);
      if (await this.git.isDirty(dir).catch(() => true)) continue;
      await this.git.removeWorktree(dir).catch(() => undefined);
    }
    for (const repoId of open) {
      const repo = this.repoRow(repoId);
      const dir = this.openedRepoDir(session.id, repoId);
      if (!repo || repo.removedAt !== null || (await isWorktree(dir))) continue;
      await this.logged(
        session.id,
        repo.path,
        `git worktree add --detach ${dir} origin/${repo.defaultBranch}`,
        async () => {
          const base = await this.git.codeBaseKept(repo.path, [repo.defaultBranch]);
          await this.git.addSessionWorktree(repo.path, dir, null, base.ref);
        },
      ).catch(() => undefined);
    }
  }

  /** Takes away every Opened Repo worktree of a deleted Session; their branches and commits stay in the Repos. */
  private async removeOpenedRepos(sessionId: string): Promise<void> {
    const root = path.join(this.dataDir, 'opened-repo-worktrees', sessionId);
    for (const name of await readdir(root).catch(() => [])) {
      await this.git.removeWorktree(path.join(root, name)).catch(() => undefined);
    }
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * Moves the Session between its worktree and the Repo folder. The Session must be idle and the checkout it leaves
   * clean. Moving to the Repo folder checks out the Session's branch there, which must be clean too; the old worktree
   * stays until the Session is deleted. Moving to a worktree makes one on the Session's branch.
   */
  async moveWorkspace(sessionId: string, mode: WorkspaceMode): Promise<Session> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null || this.sessions.round(sessionId)) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'Only a Session in a Repo moves between its worktree and the Repo folder',
      );
    }
    if (session.state !== SessionState.Idle && session.state !== SessionState.Failed) {
      throw new ApiError(409, ErrorCode.InvalidState, 'The Session is still running');
    }
    if (session.workspaceMode === mode) return this.sessions.view(session);
    const repo = this.repo(session.repoId);
    const from = await this.existingWorktree(sessionId);
    if (from !== null && (await this.git.isDirty(from).catch(() => true))) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The Session has uncommitted changes: commit or stash them before it moves',
      );
    }
    const branch = (from === null ? null : await this.git.branchName(from)) ?? session.branch ?? repo.defaultBranch;
    if (mode === WorkspaceMode.Folder) {
      const other = this.busyElsewhere(sessionId, repo.path);
      if (other) throw new ApiError(409, ErrorCode.InvalidState, `“${other.title}” is working in the Repo folder now`);
      // The worktree may hold the branch; a detached HEAD frees it for the folder.
      if (from !== null && (await this.git.branchName(from)) === branch) {
        await this.logged(sessionId, from, `git checkout --detach`, () => this.git.checkoutDetached(from, 'HEAD'));
      }
      await this.checkOutInFolder(repo.path, branch);
      const moved = this.sessions.write(sessionId, { workspaceMode: WorkspaceMode.Folder, branch });
      this.gitChanged(sessionId);
      return this.sessions.view(moved);
    }
    // The folder gives the branch up to the worktree and goes back to the default branch.
    if (branch !== repo.defaultBranch && (await this.git.branchName(repo.path)) === branch) {
      await this.logged(sessionId, repo.path, `git checkout ${repo.defaultBranch}`, () =>
        this.git.checkout(repo.path, repo.defaultBranch, false),
      );
    }
    const moved = this.sessions.write(sessionId, { workspaceMode: WorkspaceMode.Worktree, branch });
    await this.ensure(moved);
    this.gitChanged(sessionId);
    return this.sessions.view(this.sessions.get(sessionId));
  }

  private async make(session: SessionRow, dir: string, fetch: boolean, head: string | null): Promise<string> {
    const repo = this.repo(session.repoId);
    if (head !== null) {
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
      await this.fillSubmodules(session.id, dir);
      // On a pull request's code the branch's author chose the files, so none is copied.
      const copies = this.kinds.owner(session).prNumber === null ? (plan.file?.worktreeCopy ?? []) : [];
      await this.copyIgnored(session.id, repo.path, dir, copies);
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
   * Copies the Project file's `worktreeCopy` files, such as `.env`, from the Repo folder into a new worktree, each a file
   * inside both folders with its links followed. One that is missing, that the worktree already has, or that a link leads
   * out of either folder is skipped; the Action Log row lists the files asked for.
   */
  private async copyIgnored(sessionId: string, from: string, to: string, files: string[]): Promise<void> {
    const inside = files.filter((file) => {
      const relative = path.normalize(file);
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
    });
    if (inside.length === 0) return;
    await this.logged(sessionId, to, `copy ${inside.join(', ')} from the Repo folder`, async () => {
      const [fromRoot, toRoot] = await Promise.all([realpath(from), realpath(to)]);
      for (const file of inside) {
        const [source, target] = await Promise.all([landing(path.join(from, file)), landing(path.join(to, file))]);
        if (!source?.startsWith(fromRoot + path.sep) || !target?.startsWith(toRoot + path.sep)) continue;
        if (
          !(await stat(source).then(
            (info) => info.isFile(),
            () => false,
          ))
        )
          continue;
        if (
          await stat(target).then(
            () => true,
            () => false,
          )
        )
          continue;
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(source, target);
      }
    }).catch(() => undefined);
  }

  /**
   * Checks out the worktree's submodules, recursively. A failure leaves the worktree as it is, with the Action Log row
   * saying so: `git submodule update --init --recursive` in the Session's folder finishes it.
   */
  private async fillSubmodules(sessionId: string, dir: string): Promise<void> {
    if (!(await this.git.declaresSubmodules(dir))) return;
    await this.logged(sessionId, dir, 'git submodule update --init --recursive', () =>
      this.git.updateSubmodules(dir),
    ).catch(() => undefined);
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
   * branch's detached HEAD also moves forward to it. A failed fetch leaves the last fetched commit. The Repo folder of a
   * Session in Repo folder mode is never moved.
   */
  private async refreshDefault(session: SessionRow): Promise<void> {
    const repo = this.repo(session.repoId);
    const dir = this.dirOf(session);
    // A status git cannot read counts as changes: the worktree stays where it is and only the fetch runs.
    const follows =
      dir === this.worktreeDir(session.id) &&
      session.branch === repo.defaultBranch &&
      (await this.git.branchName(dir)) === null &&
      !(await this.git.isDirty(dir).catch(() => true));
    if (follows) await this.git.pull(dir, repo.defaultBranch);
    else await this.git.remoteHead(repo.path, repo.defaultBranch).catch(() => undefined);
  }

  /** A new Session's pull of the newest commits, still going; its `git` works in the worktree. */
  private readonly following = new Map<string, Promise<void>>();

  /**
   * What happens to a deleted Session's worktree: the operator's answer decides, `keep` leaves the folder, `remove` (or
   * no answer) takes it now. With no answer and the On Session delete rule on, a worktree with uncommitted changes
   * stays. Its branch and commits stay in the Repo either way. A Session in Repo folder mode leaves the folder as it
   * is, and any worktree it had before it moved goes the same way.
   */
  private async release(session: SessionRow, choice: 'remove' | 'keep' | undefined): Promise<void> {
    const dir = this.worktreeDir(session.id);
    if (!(await isWorktree(dir))) return;
    if (choice === 'keep') return;
    if (
      choice === undefined &&
      this.settings.get(STORAGE_CLEANUP_SETTING, storageCleanupSettingSchema).worktree_on_delete &&
      (await this.git.isDirty(dir).catch(() => true))
    ) {
      return;
    }
    // Windows keeps a folder a running process works in, so the pull ends before the folder goes.
    await this.following.get(session.id);
    await this.git.removeWorktree(dir);
  }

  /**
   * Stashes the checkout's uncommitted changes, then checks out `branch` there, or makes it from the current one with
   * `create`. In Repo folder mode the checkout is the Repo folder, and another Session working there now refuses it.
   */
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
    const inFolder = folder !== this.worktreeDir(sessionId);
    if (inFolder) {
      const other = this.busyElsewhere(sessionId, folder);
      if (other) throw new ApiError(409, ErrorCode.InvalidState, `“${other.title}” is working in the Repo folder now`);
    }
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
    // The Repo folder is the checkout itself in Repo folder mode.
    const detach = holder === 'folder' && !inFolder;
    await this.logged(
      sessionId,
      folder,
      detach
        ? `git checkout --detach ${branch}`
        : `git checkout ${create ? '-b ' : ''}${branch}${create && from ? ` ${from}` : ''}`,
      async () => {
        if (!detach) return this.git.checkout(folder, branch, create, from, holder === 'worktree');
        await this.git.checkoutDetached(folder, branch);
        await this.git.pull(folder, branch);
      },
    );
    this.gitChanged(sessionId);
    return {
      session: this.sessions.view(this.sessions.write(sessionId, { branch })),
      stashed,
    };
  }

  /** The Session follows `branch` its checkout moved to, such as after a commit on a new branch. */
  followCommitBranch(sessionId: string, branch: string): void {
    if (this.sessions.get(sessionId).branch !== branch) this.sessions.write(sessionId, { branch });
  }

  /** Opens the Session's checkout in the operator's editor or file manager, at `at`'s editor and line. */
  async openFolder(sessionId: string, target: FolderTarget, at: OpenAt = {}): Promise<void> {
    const session = this.sessions.get(sessionId);
    const dir = session.kind === SessionKind.Repo && session.repoId ? this.dirOf(session) : this.worktreeDir(sessionId);
    const where =
      dir !== this.worktreeDir(sessionId) || (await isWorktree(dir))
        ? dir
        : session.kind === SessionKind.Repo && session.repoId
          ? this.folder(session.repoId)
          : null;
    if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    await this.opener(where, target, undefined, at).catch(() => {
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Could not open the folder on this machine');
    });
  }

  /**
   * Moves the Session to the branch its checkout is on, as when the agent made a branch for its fix. A detached HEAD,
   * which a Session on the default branch starts with, leaves the Session's branch as it is.
   */
  async followBranch(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null) return;
    const dir = await this.existingWorktree(sessionId);
    if (dir === null) return;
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
