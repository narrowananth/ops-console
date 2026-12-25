import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readlink, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  type DiffCommits,
  type DiffRefs,
  DiffSource,
  ErrorCode,
  type FolderTarget,
  type SaveSessionFileBody,
  SESSION_FILE_LIMIT,
  type SessionDiff,
  type SessionDiffQuery,
  type SessionFile,
  type SessionFileQuery,
  SessionKind,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { fileType } from '../agent/attachments';
import { SessionKinds } from '../agent/session-kinds';
import { extraRepoIds, type SessionRow, SessionsService } from '../agent/sessions.service';
import { TurnCheckpoints } from '../agent/turn-checkpoints';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { IMAGE_LIMIT, imageTypeOf } from '../common/image-type';
import type { ServedFile } from '../common/serve-file';
import { refuseServerInternal } from '../common/server-internal';
import { repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { diffOf, GIT, Git, GitFailed } from '../repos/git';
import { FOLDER_OPENER, type FolderOpener, type OpenAt } from './folder-opener';

/** The folder a diff reads, the default branch Changes falls back to, and the branch it names on a detached HEAD. */
type Target = { dir: string; fallback: string; branch: string | null };

/**
 * The Diff panel's reads (T3 Code's review sources): Changes, Uncommitted, Commits and Turn changes of the Session's
 * folder or of an Opened Repo, and a changed file opened in the editor.
 */
@Injectable()
export class SessionDiffs {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(TurnCheckpoints) private readonly checkpoints: TurnCheckpoints,
    @Inject(FOLDER_OPENER) private readonly opener: FolderOpener,
    @Inject(DATA_DIR) private readonly dataDir: string,
  ) {}

  /** The changes `query` names. A Repo Session before its worktree exists has none. */
  async diff(sessionId: string, query: SessionDiffQuery): Promise<SessionDiff> {
    const session = this.sessions.get(sessionId);
    const ignoreWhitespace = query.ignore_whitespace === 'true';
    if (query.source === DiffSource.Turn) {
      if (query.turn === undefined) throw new ApiError(400, ErrorCode.ValidationFailed, 'turn: name the turn');
      return this.checkpoints.turnDiff(sessionId, query.turn, ignoreWhitespace, {
        ...(query.from_turn === undefined ? {} : { from: query.from_turn }),
        ...(query.repo_id === undefined ? {} : { repoId: query.repo_id }),
      });
    }
    const target = await this.target(session, query.repo_id);
    if (target === null) {
      return diffOf([], { branch: session.branch, base: null, source: query.source });
    }
    return this.read(async () => {
      switch (query.source) {
        case DiffSource.Uncommitted:
          return this.git.uncommitted(target.dir, { ignoreWhitespace });
        case DiffSource.Commit:
          if (query.commit === undefined)
            throw new ApiError(400, ErrorCode.ValidationFailed, 'commit: name the commit');
          return this.git.commitDiff(target.dir, query.commit, { ignoreWhitespace });
        default:
          return this.git.changes(target.dir, target.fallback, target.branch, {
            base: query.base ?? null,
            ignoreWhitespace,
          });
      }
    });
  }

  /** The branch's own commits since it forked from `base`, newest first, for the Commits source. */
  async commits(sessionId: string, repoId: string | undefined, base: string | undefined): Promise<DiffCommits> {
    const target = await this.target(this.sessions.get(sessionId), repoId);
    if (target === null) return { base: null, commits: [], truncated: false };
    return this.read(() => this.git.branchCommits(target.dir, target.fallback, base ?? null));
  }

  /** What Changes can compare with: the branches, local and on origin, and the one it picks itself. */
  async refs(sessionId: string, repoId: string | undefined): Promise<DiffRefs> {
    const target = await this.target(this.sessions.get(sessionId), repoId);
    if (target === null) return { automatic: null, head: null, choices: [] };
    return this.read(() => this.git.baseRefs(target.dir, target.fallback));
  }

  /**
   * Opens the Session's folder, or an Opened Repo's, in the editor or the file manager; with `file`, a path inside it,
   * that file. A path that leaves the folder is refused: the daemon opens only folders it chose itself (ADR 0003).
   */
  async open(sessionId: string, target: FolderTarget, file?: string, repoId?: string, at: OpenAt = {}): Promise<void> {
    const session = this.sessions.get(sessionId);
    const where = await this.target(session, repoId, false);
    if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    const inside = file === undefined ? undefined : insideFolder(where.dir, file);
    await this.opener(where.dir, target, inside, at).catch(() => {
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Could not open the folder on this machine');
    });
  }

  /**
   * One file of the Session's folder, or an Opened Repo's: the working tree's version, a commit's, or a turn's
   * checkpoint's. Text is null for a file that is not there or is binary; past `SESSION_FILE_LIMIT` bytes it is cut.
   */
  async file(sessionId: string, query: SessionFileQuery): Promise<SessionFile> {
    const session = this.sessions.get(sessionId);
    let dir: string;
    let bytes: Buffer | null;
    if (query.source === DiffSource.Turn || query.source === DiffSource.Commit) {
      let ref: string;
      if (query.source === DiffSource.Turn) {
        if (query.turn === undefined) throw new ApiError(400, ErrorCode.ValidationFailed, 'turn: name the turn');
        const checkpoint = this.checkpoints.commitOf(sessionId, query.turn, query.repo_id);
        dir = checkpoint.dir;
        ref = checkpoint.sha;
      } else {
        if (query.commit === undefined) throw new ApiError(400, ErrorCode.ValidationFailed, 'commit: name the commit');
        const where = await this.target(session, query.repo_id);
        if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
        dir = where.dir;
        ref = query.commit;
      }
      const relative = path.relative(dir, insideFolder(dir, query.path)).split(path.sep).join('/');
      const text = await this.read(() => this.git.showFile(dir, ref, relative));
      bytes = text === null ? null : Buffer.from(text, 'utf8');
    } else {
      const where = await this.target(session, query.repo_id, false);
      if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
      dir = where.dir;
      bytes = await this.workingFile(dir, insideFolder(dir, query.path));
    }
    const relative = path.relative(dir, insideFolder(dir, query.path)).split(path.sep).join('/');
    const working = query.source !== DiffSource.Turn && query.source !== DiffSource.Commit;
    const version = working && bytes !== null ? versionOf(bytes) : null;
    if (bytes === null) return { path: relative, text: null, binary: false, truncated: false, version };
    if (bytes.subarray(0, 8192).includes(0)) {
      return { path: relative, text: null, binary: true, truncated: false, version };
    }
    const truncated = bytes.length > SESSION_FILE_LIMIT;
    const text = (truncated ? bytes.subarray(0, SESSION_FILE_LIMIT) : bytes).toString('utf8');
    return { path: relative, text, binary: false, truncated, version };
  }

  /**
   * Writes the operator's edit of a file of the Session's folder, or an Opened Repo's, and reads it back. A file that
   * changed on disk since the version the edit started from is refused unless `force`; a link that leads out of the
   * folder is refused as a read is, also when its target is not there yet.
   */
  async save(sessionId: string, body: SaveSessionFileBody): Promise<SessionFile> {
    const session = this.sessions.get(sessionId);
    const where = await this.target(session, body.repo_id, false);
    if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    const file = insideFolder(where.dir, body.path);
    const now = await this.workingFile(where.dir, file);
    const target = await this.writePath(where.dir, file);
    const version = now === null ? null : versionOf(now);
    if (!body.force && version !== body.base_version) {
      throw new ApiError(
        409,
        ErrorCode.FileChanged,
        version === null ? 'The file was deleted since you opened it' : 'The file changed on disk since you opened it',
      );
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body.text);
    return this.file(sessionId, { path: body.path, repo_id: body.repo_id, source: DiffSource.Uncommitted });
  }

  /**
   * A file of the Session's folder, or an Opened Repo's, as bytes for the Viewer: a notebook, a font, an Office file or a
   * book the File tab previews. A link that leads out of the folder is refused as a read is.
   */
  async raw(sessionId: string, query: { path: string; repo_id?: string }): Promise<ServedFile> {
    const session = this.sessions.get(sessionId);
    const where = await this.target(session, query.repo_id, false);
    if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    const [root, real] = await Promise.all([
      realpath(where.dir),
      realpath(insideFolder(where.dir, query.path)).catch(() => null),
    ]);
    if (real === null) throw new ApiError(404, ErrorCode.NotFound, `No such file: ${query.path}`);
    const relative = path.relative(root, real);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'path: a file inside the folder');
    }
    await refuseServerInternal(real, this.dataDir);
    const handle = await open(real, 'r');
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      throw new ApiError(404, ErrorCode.NotFound, `No such file: ${query.path}`);
    }
    return {
      type: fileType(real),
      size: info.size,
      modifiedMs: info.mtimeMs,
      read: (range) => handle.createReadStream(range),
      close: () => void handle.close(),
    };
  }

  /** Where a write to `file` lands with its links followed. One that leads out of the folder, or to a Server-internal file, is refused. */
  private async writePath(dir: string, file: string): Promise<string> {
    const [root, real] = await Promise.all([realpath(dir), landing(file)]);
    const relative = real === null ? null : path.relative(root, real);
    if (real === null || relative === null || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'path: a file inside the folder');
    }
    await refuseServerInternal(real, this.dataDir);
    return real;
  }

  /**
   * An image in the Session's folder that a reply shows inline (`![](shots/home.png)`). Its type comes from its first
   * bytes; anything that is not PNG, JPEG, GIF or WebP, or is over `IMAGE_LIMIT`, is refused. A link out of the folder
   * is refused as for `file`.
   */
  async media(sessionId: string, file: string, repoId: string | undefined): Promise<ServedFile> {
    const where = await this.target(this.sessions.get(sessionId), repoId, false);
    if (where === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    const wanted = insideFolder(where.dir, file);
    const [root, real] = await Promise.all([realpath(where.dir), realpath(wanted).catch(() => null)]);
    if (real === null) throw new ApiError(404, ErrorCode.NotFound, 'No such image in the folder');
    const relative = path.relative(root, real);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'path: a file inside the folder');
    }
    await refuseServerInternal(real, this.dataDir);
    const info = await stat(real);
    if (!info.isFile()) throw new ApiError(404, ErrorCode.NotFound, 'No such image in the folder');
    if (info.size > IMAGE_LIMIT) throw new ApiError(400, ErrorCode.ValidationFailed, 'path: the image is too large');
    const head = Buffer.alloc(12);
    const handle = await open(real, 'r');
    try {
      await handle.read(head, 0, head.length, 0);
    } finally {
      await handle.close();
    }
    const type = imageTypeOf(head);
    if (type === null) throw new ApiError(400, ErrorCode.ValidationFailed, 'path: not a PNG, JPEG, GIF or WebP image');
    return { type, size: info.size, modifiedMs: info.mtimeMs, read: (range) => createReadStream(real, range) };
  }

  /** The file's bytes in the working tree; null when it is not there. A link that leads out of the folder is refused. */
  private async workingFile(dir: string, file: string): Promise<Buffer | null> {
    const [root, real] = await Promise.all([realpath(dir), realpath(file).catch(() => null)]);
    if (real === null) return null;
    const relative = path.relative(root, real);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'path: a file inside the folder');
    }
    await refuseServerInternal(real, this.dataDir);
    const kind = await stat(real);
    if (!kind.isFile()) return null;
    return readFile(real);
  }

  /**
   * The folder a read targets: an Opened Repo's when `repoId` names one of the Session's, else the Session's own. Null
   * when a git read has nothing to read: the Session's folder is no git repository yet. `needsGit` false only needs the
   * folder to exist.
   */
  private async target(session: SessionRow, repoId: string | undefined, needsGit = true): Promise<Target | null> {
    if (repoId !== undefined && repoId !== session.repoId) {
      if (!extraRepoIds(session).includes(repoId)) {
        throw new ApiError(404, ErrorCode.NotFound, 'no such Repo opened to this Session');
      }
      const repo = this.repo(repoId);
      return {
        dir: this.kinds.openedRepoFolder(session, repoId, repo.path),
        fallback: repo.defaultBranch,
        branch: null,
      };
    }
    const kind = this.kinds.get(session.kind);
    if (!kind || (session.kind !== SessionKind.Repo && session.kind !== SessionKind.Anonymous)) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${session.kind} Session has no diff`);
    }
    const dir = kind.workingDir(session);
    // Only a repository whose top is the folder itself: a folder that sits inside another repository is not its own.
    const [top, real] = await Promise.all([
      this.git.topFolder(dir).then((found) => (found === null ? null : realpath(found).catch(() => null))),
      realpath(dir).catch(() => null),
    ]);
    if (real === null && session.kind === SessionKind.Repo) return null;
    if (top === null || top !== real) {
      if (!needsGit && real !== null) return { dir, fallback: 'main', branch: null };
      if (session.kind === SessionKind.Repo) return null;
      throw new ApiError(409, ErrorCode.InvalidState, 'This Session’s folder is not a git repository');
    }
    const fallback = session.repoId !== null ? this.repo(session.repoId).defaultBranch : 'main';
    return { dir, fallback, branch: session.branch };
  }

  /** A git refusal, as a ref that is not there, is the caller's 400; anything else 502. */
  private async read<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof GitFailed)) throw error;
      const missing = /^no (ref|commit) /.test(error.message);
      throw new ApiError(
        missing ? 400 : 502,
        missing ? ErrorCode.ValidationFailed : ErrorCode.UpstreamFailed,
        error.message || 'git failed',
      );
    }
  }

  private repo(repoId: string): { path: string; defaultBranch: string } {
    const row = this.store.db
      .select({ path: repos.path, defaultBranch: repos.defaultBranch })
      .from(repos)
      .where(and(eq(repos.id, repoId), isNull(repos.removedAt)))
      .get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
    return row;
  }
}

/** `file` resolved inside `dir`; a path that leaves it is the caller's 400. */
function insideFolder(dir: string, file: string): string {
  const inside = path.resolve(dir, file);
  const relative = path.relative(dir, inside);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ApiError(400, ErrorCode.ValidationFailed, 'path: a file inside the folder');
  }
  return inside;
}

/** Links followed before a path counts as a loop, as Linux does. */
const MAX_LINKS = 40;

/** `file` with every link followed, also one whose target is not there yet; null for a loop of links or a drive that is not there. */
export async function landing(file: string, links = 0): Promise<string | null> {
  const real = await realpath(file).catch(() => null);
  if (real !== null) return real;
  const folder = path.dirname(file);
  // On Windows a link can lead to a drive or a share that is not there, whose root has no folder above it.
  if (links > MAX_LINKS || folder === file) return null;
  const parent = await landing(folder, links);
  if (parent === null) return null;
  const at = path.join(parent, path.basename(file));
  const link = await readlink(at).catch(() => null);
  return link === null ? at : landing(path.resolve(parent, link), links + 1);
}

/** A file's version as a save names it: the hash of its bytes. */
const versionOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 32);
