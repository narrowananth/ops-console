import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CheckpointDiff,
  DiffSource,
  ErrorCode,
  type RewoundMessage,
  type SessionCheckpoint,
  type SessionCheckpoints,
  type SessionDiff,
} from '@ops-console/shared';
import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { ActionLogService } from '../action-log/action-log.service';
import { ApiError } from '../common/errors';
import { openedRepoCheckpoints, repos, sessionCheckpoints, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import {
  type ChangedFile,
  CheckpointGit,
  checkpointPrefix,
  checkpointRef,
  repoCheckpointPrefix,
  repoCheckpointRef,
} from '../repos/checkpoint-git';
import { diffOf, GitFailed, parseDiff } from '../repos/git';
import { SessionKinds } from './session-kinds';
import { emitSessionUpdated, extraRepoIds, type SessionRow, SessionsService } from './sessions.service';

type CheckpointRow = typeof sessionCheckpoints.$inferSelect;
type RepoCheckpointRow = typeof openedRepoCheckpoints.$inferSelect;
/** One of the Session's Opened Repos and the folder the Session works in for it. */
type OpenedRepo = { id: string; name: string; path: string; dir: string };

/** T3 Code's words for a file restore in a folder another thread works in, in the console's terms. */
export const SHARED_FOLDER_MESSAGE =
  'File restore needs a folder only this Session works in. Another Session works in this folder: rewind the conversation without restoring files instead.';

/**
 * Turn checkpoints: the Session's folder after every turn, saved as a commit in a hidden ref of its repository, and
 * put back from one when the operator rewinds with Revert files too (T3 Code's `CheckpointStore`). Each Opened Repo
 * gets one too, at the same ordinal, in a hidden ref of its own repository.
 */
@Injectable()
export class TurnCheckpoints {
  /** Each Session's save in progress: its next turn and any rewind wait for it. */
  private readonly saving = new Map<string, Promise<void>>();
  private readonly git = new CheckpointGit();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
  ) {
    sessions.onRemoved((id, row) => this.removed(id, row));
  }

  /** Resolves once the Session's last turn's checkpoint is saved. Never rejects. */
  settled(sessionId: string): Promise<void> {
    return this.saving.get(sessionId) ?? Promise.resolve();
  }

  /**
   * Saves checkpoint 0, the folder before the first turn, when a turn of the Session starts and it has none. A Repo
   * Session's worktree is made first, so checkpoint 0 holds it.
   */
  async beforeTurn(session: SessionRow, workingDir: string): Promise<void> {
    if (!this.checkpointed(session, workingDir)) return;
    if (this.rows(session.id).length === 0) {
      await this.kinds
        .get(session.kind)
        ?.prepare?.(session)
        .catch(() => undefined);
      await this.save(session.id, workingDir, 0, null);
    }
    // An Opened Repo opened since the last turn gets the checkpoint that turn ended on, so the next turn has a before.
    const at = this.rows(session.id).at(-1)?.ordinal ?? 0;
    for (const repo of this.openedRepos(session)) {
      if (!this.repoRows(session.id, repo.id).some((row) => row.ordinal === at))
        await this.saveRepo(session.id, repo, at);
    }
  }

  /**
   * Saves the turn that just ended as the Session's next checkpoint, in the background. `prompts` reads the Session's
   * prompts, oldest first, from the agent's store: the turn began with the first one after the previous turn's.
   */
  afterTurn(session: SessionRow, workingDir: string, prompts: () => Promise<string[]>): void {
    if (!this.checkpointed(session, workingDir)) return;
    const work = this.settled(session.id)
      .then(async () => {
        const rows = this.rows(session.id);
        const ordinal = (rows.at(-1)?.ordinal ?? 0) + 1;
        const all = await prompts().catch((): string[] => []);
        const known = rows.findLast((row) => row.messageId !== null)?.messageId ?? null;
        const after = known === null ? -1 : all.indexOf(known);
        // A turn that ended before the agent kept its prompt has none.
        const prompt = known !== null && after < 0 ? null : (all[after + 1] ?? null);
        await this.save(session.id, workingDir, ordinal, prompt);
        for (const repo of this.openedRepos(session)) await this.saveRepo(session.id, repo, ordinal);
      })
      .catch(() => {})
      .finally(() => {
        if (this.saving.get(session.id) === work) this.saving.delete(session.id);
      });
    this.saving.set(session.id, work);
  }

  async list(sessionId: string): Promise<SessionCheckpoints> {
    const session = this.sessions.get(sessionId);
    const isolated = this.kinds.get(session.kind) ? await this.isolated(session) : true;
    const opened = this.store.db
      .select()
      .from(openedRepoCheckpoints)
      .where(eq(openedRepoCheckpoints.sessionId, sessionId))
      .orderBy(asc(openedRepoCheckpoints.ordinal))
      .all();
    return {
      data: this.rows(sessionId).map((row) =>
        toCheckpoint(
          row,
          opened.filter((one) => one.ordinal === row.ordinal),
        ),
      ),
      meta: { files_restore_refused: isolated ? null : SHARED_FOLDER_MESSAGE },
    };
  }

  /**
   * The commit of checkpoint `ordinal`, the Session's own or with `repoId` an Opened Repo's, with the folder it was
   * taken in; 404 when it has none.
   */
  commitOf(sessionId: string, ordinal: number, repoId?: string): { dir: string; sha: string } {
    const { rows, dir } = this.scope(sessionId, repoId);
    const row = rows.find((one) => one.ordinal === ordinal);
    if (!row?.commitSha) throw new ApiError(404, ErrorCode.NotFound, 'no such checkpoint');
    return { dir, sha: row.commitSha };
  }

  async diff(sessionId: string, ordinal: number): Promise<CheckpointDiff> {
    const session = this.sessions.get(sessionId);
    const rows = this.rows(sessionId);
    const to = rows.find((row) => row.ordinal === ordinal);
    const from = rows.find((row) => row.ordinal === ordinal - 1);
    if (!to?.commitSha || !from?.commitSha) throw new ApiError(404, ErrorCode.NotFound, 'no such checkpoint');
    const dir = this.folderOf(session);
    return { ordinal, ...(await this.git.patch(dir, from.commitSha, to.commitSha)) };
  }

  /**
   * Turns `from` to `to` for the Diff panel's Turn changes, in the Session's own folder or with `repoId` an Opened
   * Repo's: the files their checkpoint rows list (the turns' own, without what a pull brought in), with their lines
   * from checkpoint `from - 1` to `to`. `from` left out is `to`: one turn.
   */
  async turnDiff(
    sessionId: string,
    ordinal: number,
    ignoreWhitespace: boolean,
    options: { from?: number; repoId?: string } = {},
  ): Promise<SessionDiff> {
    const first = options.from ?? ordinal;
    if (first > ordinal) throw new ApiError(400, ErrorCode.ValidationFailed, 'from_turn: a turn at or before turn');
    const { rows, dir } = this.scope(sessionId, options.repoId);
    const to = rows.find((row) => row.ordinal === ordinal);
    const from = rows.find((row) => row.ordinal === first - 1);
    if (!to?.commitSha || !from?.commitSha) throw new ApiError(404, ErrorCode.NotFound, 'no such checkpoint');
    const listed = new Set(
      rows
        .filter((row) => row.ordinal >= first && row.ordinal <= ordinal)
        .flatMap((row) => (JSON.parse(row.files) as ChangedFile[]).map((file) => file.path)),
    );
    const { patch, truncated } = await this.git.patch(dir, from.commitSha, to.commitSha, ignoreWhitespace);
    const files = parseDiff(patch).filter((file) => listed.has(file.name));
    return diffOf(files, {
      branch: null,
      base: null,
      source: DiffSource.Turn,
      turn: ordinal,
      from_turn: first === ordinal ? null : first,
      truncated,
    });
  }

  /** The checkpoint the files go back to for a rewind to just before `messageId`: the one before its turn's. */
  before(sessionId: string, messageId: string): CheckpointRow | null {
    const rows = this.rows(sessionId);
    const turn = rows.find((row) => row.messageId === messageId);
    if (turn === undefined) return null;
    const target = rows.find((row) => row.ordinal === turn.ordinal - 1);
    return target?.status === 'ready' ? target : null;
  }

  /**
   * Whether no other Session works in the Session's folder, inside it or around it (T3 Code's
   * `isCheckpointRestoreIsolated`): a file restore there would undo that Session's work too.
   */
  async isolated(session: SessionRow): Promise<boolean> {
    return this.isolatedFolder(session.id, this.folderOf(session));
  }

  /** Whether no Session but `sessionId` works in `folder`, inside it or around it. */
  private async isolatedFolder(sessionId: string, folder: string): Promise<boolean> {
    const own = await resolved(folder);
    const repoPaths = new Map(
      this.store.db
        .select({ id: repos.id, path: repos.path })
        .from(repos)
        .all()
        .map((row) => [row.id, row.path]),
    );
    const others = this.store.db.select().from(sessions).all();
    for (const other of others) {
      if (other.id === sessionId) continue;
      const kind = this.kinds.get(other.kind);
      const folders = [
        ...(kind ? [kind.workingDir(other)] : []),
        ...extraRepoIds(other).flatMap((id) => {
          const repoPath = repoPaths.get(id);
          return repoPath === undefined ? [] : [this.kinds.openedRepoFolder(other, id, repoPath)];
        }),
      ];
      for (const folder of folders) {
        const theirs = await resolved(folder);
        if (contains(own, theirs) || contains(theirs, own)) return false;
      }
    }
    return true;
  }

  /**
   * Puts the Session's folder back as `target` holds it, and each Opened Repo whose checkpoint at the same ordinal is
   * ready and whose folder no other Session works in; each logged as the operator's git command. An Opened Repo's
   * files count as `<repo>/<path>`. `unrestored` names the Opened Repos left as they are.
   */
  async restore(
    session: SessionRow,
    target: CheckpointRow,
  ): Promise<{ reverted: NonNullable<RewoundMessage['reverted']>; unrestored: string[] }> {
    const commit = target.commitSha;
    if (commit === null) throw new ApiError(409, ErrorCode.InvalidState, 'the checkpoint holds no files');
    const own = await this.putBack(
      session.id,
      this.folderOf(session),
      commit,
      checkpointRef(session.id, target.ordinal),
    );
    const reverted = {
      files: own.map((file) => file.path),
      insertions: sum(own, 'additions'),
      deletions: sum(own, 'deletions'),
    };
    const unrestored: string[] = [];
    for (const repo of this.openedRepos(session)) {
      const row = this.repoRows(session.id, repo.id).find((one) => one.ordinal === target.ordinal);
      if (!row?.commitSha || !(await this.isolatedFolder(session.id, repo.dir))) {
        unrestored.push(repo.name);
        continue;
      }
      const changed = await this.putBack(
        session.id,
        repo.dir,
        row.commitSha,
        repoCheckpointRef(session.id, repo.id, target.ordinal),
      );
      reverted.files.push(...changed.map((file) => `${repo.name}/${file.path}`));
      reverted.insertions += sum(changed, 'additions');
      reverted.deletions += sum(changed, 'deletions');
    }
    return { reverted, unrestored };
  }

  /** Puts `dir` back as `commit` holds it, logged as the operator's git command; the files it changed. */
  private async putBack(sessionId: string, dir: string, commit: string, ref: string): Promise<ChangedFile[]> {
    const row = this.actionLog.start({
      sessionId,
      kind: ActionKind.Git,
      target: dir,
      command: `git restore --source=${ref} --worktree --staged -- . && git clean -fd -- .`,
      actor: ActionActor.Operator,
    });
    try {
      const changed = await this.git.changes(dir, await this.git.snapshotTree(dir), commit);
      await this.git.restore(dir, commit);
      this.actionLog.finish(row, ActionOutcome.Ok);
      return changed;
    } catch (error) {
      const message = error instanceof GitFailed && error.message ? error.message : 'git failed';
      this.actionLog.finish(row, ActionOutcome.Failed, message);
      throw new ApiError(502, ErrorCode.UpstreamFailed, message);
    }
  }

  /**
   * Forgets the checkpoints of the turns a rewind took away: every one from the first turn that began with one of
   * `prompts`, the prompt rewound to and those after it. Their refs go too; a ref git keeps is only left unused.
   */
  async discard(session: SessionRow, prompts: string[]): Promise<void> {
    const rows = this.rows(session.id);
    const first = rows.find((row) => row.messageId !== null && prompts.includes(row.messageId));
    if (first === undefined) return;
    const gone = rows.filter((row) => row.ordinal >= first.ordinal);
    this.store.write((tx) =>
      tx
        .delete(sessionCheckpoints)
        .where(and(eq(sessionCheckpoints.sessionId, session.id), gte(sessionCheckpoints.ordinal, first.ordinal)))
        .run(),
    );
    const dir = this.folderOf(session);
    for (const row of gone) {
      if (row.commitSha !== null) {
        await this.git.deleteRef(dir, checkpointRef(session.id, row.ordinal)).catch(() => undefined);
      }
    }
    const repoGone = this.store.db
      .select()
      .from(openedRepoCheckpoints)
      .where(and(eq(openedRepoCheckpoints.sessionId, session.id), gte(openedRepoCheckpoints.ordinal, first.ordinal)))
      .all();
    if (repoGone.length === 0) return;
    this.store.write((tx) =>
      tx
        .delete(openedRepoCheckpoints)
        .where(and(eq(openedRepoCheckpoints.sessionId, session.id), gte(openedRepoCheckpoints.ordinal, first.ordinal)))
        .run(),
    );
    const paths = this.repoPaths(repoGone.map((row) => row.repoId));
    for (const row of repoGone) {
      const repoPath = paths.get(row.repoId);
      if (row.commitSha === null || repoPath === undefined) continue;
      await this.git.deleteRef(repoPath, repoCheckpointRef(session.id, row.repoId, row.ordinal)).catch(() => undefined);
    }
  }

  /**
   * Fork from this response: the fork gets the source's checkpoints up to the last turn whose prompt it keeps, refs
   * and rows. Only a Repo Session's: a fork of an Anonymous Session works in a new, empty folder.
   */
  async copy(source: SessionRow, forkId: string, keptPrompts: string[]): Promise<void> {
    if (source.repoId === null) return;
    const repo = this.store.db.select({ path: repos.path }).from(repos).where(eq(repos.id, source.repoId)).get();
    if (!repo) return;
    const rows = this.rows(source.id);
    const last = rows.findLast((row) => row.messageId !== null && keptPrompts.includes(row.messageId));
    if (last === undefined) return;
    const copied = rows.filter((row) => row.ordinal <= last.ordinal);
    for (const row of copied) {
      if (row.commitSha === null) continue;
      await this.git.copyRef(repo.path, checkpointRef(source.id, row.ordinal), checkpointRef(forkId, row.ordinal));
    }
    this.store.write((tx) => {
      for (const row of copied) {
        tx.insert(sessionCheckpoints)
          .values({ ...row, id: crypto.randomUUID(), sessionId: forkId })
          .run();
      }
    });
  }

  /** Only a Session that takes messages, in a turn in its own folder, keeps checkpoints. */
  private checkpointed(session: SessionRow, workingDir: string): boolean {
    const kind = this.kinds.get(session.kind);
    return kind?.acceptsMessages === true && kind.workingDir(session) === workingDir;
  }

  private folderOf(session: SessionRow): string {
    const kind = this.kinds.get(session.kind);
    if (!kind) throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} session has no folder`);
    return kind.workingDir(session);
  }

  private rows(sessionId: string): CheckpointRow[] {
    return this.store.db
      .select()
      .from(sessionCheckpoints)
      .where(eq(sessionCheckpoints.sessionId, sessionId))
      .orderBy(asc(sessionCheckpoints.ordinal))
      .all();
  }

  /** Saves checkpoint `ordinal`; `missing` when the folder is no repository's top or git refuses. */
  private async save(sessionId: string, dir: string, ordinal: number, messageId: string | null): Promise<void> {
    let commit: string | null = null;
    let files: ChangedFile[] = [];
    if (await this.git.isRoot(dir)) {
      commit = await this.git.capture(dir, checkpointRef(sessionId, ordinal)).catch(() => null);
      const previous = this.rows(sessionId).find((row) => row.ordinal === ordinal - 1)?.commitSha;
      if (commit !== null && previous) files = await this.turnFiles(dir, previous, commit).catch(() => []);
    }
    const values = {
      messageId,
      status: commit === null ? ('missing' as const) : ('ready' as const),
      commitSha: commit,
      files: JSON.stringify(files),
      createdAt: new Date().toISOString(),
    };
    // A Session deleted while its turn was saved has no row to hold the checkpoint.
    if (!this.store.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get()) return;
    this.store.write((tx, emit) => {
      tx.insert(sessionCheckpoints)
        .values({ id: crypto.randomUUID(), sessionId, ordinal, ...values })
        .onConflictDoUpdate({ target: [sessionCheckpoints.sessionId, sessionCheckpoints.ordinal], set: values })
        .run();
      // The turn ended before its checkpoint landed: the Diff panel reads its turns again now.
      const row = tx.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      if (row) emitSessionUpdated(emit, row);
    });
  }

  /**
   * What the turn from checkpoint `from` to `to` changed, without the files a pull, merge or rebase in it brought in
   * (T3 Code's `isGitImport`). When git cannot tell which paths the turn wrote, every changed file counts.
   */
  private async turnFiles(dir: string, from: string, to: string): Promise<ChangedFile[]> {
    const changed = await this.git.changes(dir, from, to);
    const authored = await this.git.authoredPaths(dir, from, to).catch(() => null);
    return authored === null ? changed : changed.filter((file) => authored.has(file.path));
  }

  /**
   * The deleted Session's refs go with it, in its own Repo and the Opened Repos it had; its rows went with its own row.
   * A Repo closed to it before keeps its refs, unused.
   */
  private async removed(id: string, row: SessionRow): Promise<void> {
    for (const [repoId, repoPath] of this.repoPaths(extraRepoIds(row))) {
      await this.git.deleteRefs(repoPath, repoCheckpointPrefix(id, repoId)).catch(() => undefined);
    }
    if (row.repoId === null) return;
    const repo = this.store.db.select({ path: repos.path }).from(repos).where(eq(repos.id, row.repoId)).get();
    if (repo) await this.git.deleteRefs(repo.path, checkpointPrefix(id));
  }

  /** The Session's Opened Repos, each with the folder it works in for it. */
  private openedRepos(session: SessionRow): OpenedRepo[] {
    const ids = extraRepoIds(session).filter((id) => id !== session.repoId);
    if (ids.length === 0) return [];
    return this.store.db
      .select({ id: repos.id, name: repos.name, path: repos.path })
      .from(repos)
      .where(and(inArray(repos.id, ids), isNull(repos.removedAt)))
      .all()
      .map((repo) => ({ ...repo, dir: this.kinds.openedRepoFolder(session, repo.id, repo.path) }));
  }

  private repoPaths(ids: string[]): Map<string, string> {
    if (ids.length === 0) return new Map();
    return new Map(
      this.store.db
        .select({ id: repos.id, path: repos.path })
        .from(repos)
        .where(inArray(repos.id, [...new Set(ids)]))
        .all()
        .map((repo) => [repo.id, repo.path]),
    );
  }

  private repoRows(sessionId: string, repoId: string): RepoCheckpointRow[] {
    return this.store.db
      .select()
      .from(openedRepoCheckpoints)
      .where(and(eq(openedRepoCheckpoints.sessionId, sessionId), eq(openedRepoCheckpoints.repoId, repoId)))
      .orderBy(asc(openedRepoCheckpoints.ordinal))
      .all();
  }

  /**
   * The checkpoints a read goes through and their folder: the Session's own, or with `repoId` one of its Opened
   * Repos'. A Repo not opened to the Session is a 404.
   */
  private scope(
    sessionId: string,
    repoId: string | undefined,
  ): { rows: (CheckpointRow | RepoCheckpointRow)[]; dir: string } {
    const session = this.sessions.get(sessionId);
    if (repoId === undefined || repoId === session.repoId) {
      return { rows: this.rows(sessionId), dir: this.folderOf(session) };
    }
    const repo = this.openedRepos(session).find((one) => one.id === repoId);
    if (repo === undefined) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo opened to this Session');
    return { rows: this.repoRows(sessionId, repoId), dir: repo.dir };
  }

  /** Saves the Opened Repo's checkpoint `ordinal`; `missing` when its folder is no repository's top or git refuses. */
  private async saveRepo(sessionId: string, repo: OpenedRepo, ordinal: number): Promise<void> {
    let commit: string | null = null;
    let files: ChangedFile[] = [];
    if (await this.git.isRoot(repo.dir)) {
      commit = await this.git.capture(repo.dir, repoCheckpointRef(sessionId, repo.id, ordinal)).catch(() => null);
      const previous = this.repoRows(sessionId, repo.id).find((row) => row.ordinal === ordinal - 1)?.commitSha;
      if (commit !== null && previous) files = await this.turnFiles(repo.dir, previous, commit).catch(() => []);
    }
    const values = {
      status: commit === null ? ('missing' as const) : ('ready' as const),
      commitSha: commit,
      files: JSON.stringify(files),
      createdAt: new Date().toISOString(),
    };
    if (!this.store.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get()) return;
    this.store.write((tx) =>
      tx
        .insert(openedRepoCheckpoints)
        .values({ id: crypto.randomUUID(), sessionId, repoId: repo.id, ordinal, ...values })
        .onConflictDoUpdate({
          target: [openedRepoCheckpoints.sessionId, openedRepoCheckpoints.repoId, openedRepoCheckpoints.ordinal],
          set: values,
        })
        .run(),
    );
  }
}

function toCheckpoint(row: CheckpointRow, opened: RepoCheckpointRow[]): SessionCheckpoint {
  const files = JSON.parse(row.files) as ChangedFile[];
  return {
    ordinal: row.ordinal,
    message_id: row.messageId,
    status: row.status,
    files,
    additions: sum(files, 'additions'),
    deletions: sum(files, 'deletions'),
    created_at: row.createdAt,
    repos: opened.map((one) => {
      const changed = JSON.parse(one.files) as ChangedFile[];
      return {
        repo_id: one.repoId,
        status: one.status,
        files: changed,
        additions: sum(changed, 'additions'),
        deletions: sum(changed, 'deletions'),
      };
    }),
  };
}

const sum = (files: ChangedFile[], key: 'additions' | 'deletions') =>
  files.reduce((total, file) => total + file[key], 0);

/** The real path of a folder, or of its nearest existing parent with the rest appended: a folder may not exist yet. */
async function resolved(folder: string): Promise<string> {
  const rest: string[] = [];
  let at = path.resolve(folder);
  for (;;) {
    const real = await realpath(at).catch(() => null);
    if (real !== null) return path.join(real, ...rest.reverse());
    const parent = path.dirname(at);
    if (parent === at) return path.join(at, ...rest.reverse());
    rest.push(path.basename(at));
    at = parent;
  }
}

const contains = (parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
};
