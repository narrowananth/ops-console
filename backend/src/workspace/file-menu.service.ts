import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type FileMenu,
  type FileMenuItem,
  type ProjectSearch,
  type ProjectSearchQuery,
  SessionKind,
} from '@ops-console/shared';
import { eq, isNull } from 'drizzle-orm';
import { SessionKinds } from '../agent/session-kinds';
import { SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { isServerInternal } from '../common/server-internal';
import { repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GIT, Git } from '../repos/git';
import { maskedStart } from '../secrets/secret-values';
import { WorkspaceSessionsService } from './workspace-sessions.service';

/** Rows the menu returns: enough to scroll, few enough to render at once. */
const LIMIT = 30;
/** Lines a content search returns, and lines it reads from one file. */
const SEARCH_LIMIT = 200;
const SEARCH_PER_FILE = 20;
/** A matched line is cut to this many characters. */
const LINE_CHARS = 300;
/** How long a folder's file list is reused, so typing a word does not list the folder once a letter. */
const KEEP_MS = 5000;
/** Files a folder outside git lists at most, and the folders that walk skips. */
const WALK_LIMIT = 5000;
const WALK_SKIPS = new Set(['.git', 'node_modules']);

/** Whether `text` reads as a regular expression, so a typo answers with why rather than with no lines. */
function isRegex(text: string): boolean {
  try {
    new RegExp(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The `@` menu of a Session. A Repo Session lists its own worktree's files; an Anonymous Session has no folder of
 * its own worth searching, so it lists the files of every imported Repo.
 */
@Injectable()
export class FileMenuService {
  private readonly listed = new Map<string, { at: number; files: Promise<string[]> }>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(DATA_DIR) private readonly dataDir: string,
  ) {}

  /** `own` lists only the Session's own folder, as the Files tab does; else the `@` menu's files. */
  async menu(query: { session_id: string; q?: string; own?: boolean }): Promise<FileMenu> {
    const session = this.sessions.get(query.session_id);
    const q = (query.q ?? '').trim().toLowerCase();
    let items: FileMenuItem[] = [];
    if (query.own && session.kind === SessionKind.Anonymous) {
      const folder = this.kinds.get(session.kind)?.workingDir(session);
      if (folder) items = (await this.files(folder)).map((file) => this.item(file, null, null));
    } else if (session.kind === SessionKind.Repo && session.repoId !== null) {
      const folder = (await this.workspace.existingWorktree(session.id)) ?? this.repoPath(session.repoId);
      if (folder) items = (await this.files(folder)).map((file) => this.item(file, null, null));
    } else if (session.kind === SessionKind.Anonymous) {
      const all = this.store.db.select().from(repos).where(isNull(repos.removedAt)).all();
      const lists = await Promise.all(
        all.map(async (repo) => (await this.files(repo.path)).map((file) => this.item(file, repo.name, repo.path))),
      );
      items = lists.flat();
    }
    return { items: rank(items, q).slice(0, LIMIT) };
  }

  /**
   * Search the Repo's files: the lines of a Repo Session's folder that hold `q`, any case, in the order git lists the
   * files. A Session with no Repo has no folder to search.
   */
  async search(query: ProjectSearchQuery): Promise<ProjectSearch> {
    if (query.regex && !isRegex(query.q)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, `${query.q} is not a valid regular expression`);
    }
    const session = this.sessions.get(query.session_id);
    if (session.kind !== SessionKind.Repo || session.repoId === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Only a Session in a Repo has files to search');
    }
    const folder = (await this.workspace.existingWorktree(session.id)) ?? this.repoPath(session.repoId);
    if (folder === null) throw new ApiError(409, ErrorCode.InvalidState, 'The Session has no folder yet');
    const found = await this.git.grep(folder, query.q, SEARCH_PER_FILE, {
      caseSensitive: query.case_sensitive,
      wholeWord: query.whole_word,
      regex: query.regex,
    });
    const internal = await this.internalIn(folder);
    const shown = found.filter((match) => !internal(match.path));
    return {
      matches: shown.slice(0, SEARCH_LIMIT).map((match) => ({ ...match, text: maskedStart(match.text, LINE_CHARS) })),
      truncated: shown.length > SEARCH_LIMIT,
    };
  }

  private repoPath(repoId: string): string | null {
    return this.store.db.select({ path: repos.path }).from(repos).where(eq(repos.id, repoId)).get()?.path ?? null;
  }

  private item(file: string, repo: string | null, root: string | null): FileMenuItem {
    const dir = path.posix.dirname(file);
    return {
      path: root === null ? file : path.join(root, file),
      name: path.posix.basename(file),
      dir: dir === '.' ? '' : dir,
      repo,
    };
  }

  private files(folder: string): Promise<string[]> {
    const now = Date.now();
    const kept = this.listed.get(folder);
    if (kept && now - kept.at < KEEP_MS) return kept.files;
    // A data folder inside a Repo keeps its Server-internal files out of the menu.
    const files = this.git
      .files(folder)
      .then((listed) => (listed.length > 0 ? listed : walk(folder)))
      .then(async (all) => {
        const internal = await this.internalIn(folder);
        return all.filter((file) => !internal(file));
      });
    this.listed.set(folder, { at: now, files });
    return files;
  }

  /** Whether a file of `folder` is a Server-internal file, by the folder's own path and by where its links lead. */
  private async internalIn(folder: string): Promise<(file: string) => boolean> {
    const real = await realpath(folder).catch(() => folder);
    return (file) => [folder, real].some((at) => isServerInternal(path.resolve(at, file), this.dataDir));
  }
}

/** The files under `folder`, relative to it, for a folder git does not know; empty when it is not there. */
async function walk(folder: string): Promise<string[]> {
  const found: string[] = [];
  const queue = [''];
  while (queue.length > 0 && found.length < WALK_LIMIT) {
    const dir = queue.shift() as string;
    const entries = await readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const relative = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!WALK_SKIPS.has(entry.name)) queue.push(relative);
      } else if (entry.isFile()) found.push(relative);
    }
  }
  return found.slice(0, WALK_LIMIT);
}

/**
 * A file whose name starts with the text comes first, then names that hold it, then paths that do; each shorter path
 * first, then A to Z. No text lists the shallowest files.
 */
function rank(items: FileMenuItem[], q: string): FileMenuItem[] {
  const score = (item: FileMenuItem): number | null => {
    if (q === '') return 0;
    const name = item.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    return `${item.dir}/${item.name}`.toLowerCase().includes(q) ? 2 : null;
  };
  return items
    .flatMap((item) => {
      const found = score(item);
      return found === null ? [] : [{ item, found }];
    })
    .sort(
      (a, b) =>
        a.found - b.found ||
        a.item.path.length - b.item.path.length ||
        a.item.path.localeCompare(b.item.path, undefined, { sensitivity: 'base' }),
    )
    .map((entry) => entry.item);
}
