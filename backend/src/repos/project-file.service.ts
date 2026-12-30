import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  MISSING_PROJECT_FILE,
  mergeActions,
  type ParsedProjectFile,
  PROJECT_FILE_NAME,
  type ProjectAction,
  type ProjectFile,
  ProjectFileStatus,
  parseProjectFile,
  REPO_ICON_CANDIDATES,
  REPO_ICON_TYPES,
  type RepoActionInput,
  type RepoProjectFile,
  repoActionInputSchema,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { type RepoPreferences, repos } from '../db/schema';
import { STORE, type Store, type Tx } from '../db/store';
import { GIT, Git } from './git';

type RepoRow = typeof repos.$inferSelect;

/** A repository is looked for one folder down, and one more inside a folder that is no repository (t3code's rule). */
const DISCOVERY_DEPTH = 2;

/** The Project file as read: from a folder, or from a commit when a worktree is made. */
export type ReadProjectFile = { status: ProjectFileStatus.Missing } | ({ status: 'parsed' } & ParsedProjectFile);

const actionsSchema = z.array(repoActionInputSchema);

/** A Repo row's own Actions; a value that no longer parses is none. */
export function repoActionsOf(row: Pick<RepoRow, 'preferences'>): RepoActionInput[] {
  return actionsSchema.safeParse(row.preferences.actions).data ?? [];
}

/** Writes `change` over what the operator set on the Repo, in the caller's transaction. A value of null takes a key out. */
export function writePreferences(tx: Tx, repoId: string, change: RepoPreferences): void {
  const row = tx.select({ preferences: repos.preferences }).from(repos).where(eq(repos.id, repoId)).get();
  if (!row) return;
  const set = Object.entries({ ...row.preferences, ...change }).filter(
    ([, value]) => value !== null && value !== false,
  );
  tx.update(repos)
    .set({ preferences: Object.fromEntries(set) })
    .where(eq(repos.id, repoId))
    .run();
}

/** How a Session worktree is made for a Repo, from the Project file at the commit it starts from. */
export type WorktreePlan = {
  file: ProjectFile | null;
  /** The file at that commit could not be read: the console makes a plain worktree. */
  invalid: string | null;
  sparsePatterns: string[] | null;
};

/**
 * A Repo's Project file, `ops-console.json` (docs/specs/repos-and-worktrees.md): read on each need and never watched, its
 * Actions with the Repo's own, and the Repo's icon.
 */
@Injectable()
export class ProjectFileService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
  ) {}

  /** The file in `folder`: missing, or parsed with its first error. */
  async readFolder(folder: string): Promise<ReadProjectFile> {
    let text: string;
    try {
      text = await readFile(path.join(folder, PROJECT_FILE_NAME), 'utf8');
    } catch {
      return { status: ProjectFileStatus.Missing };
    }
    return { status: 'parsed', ...parseProjectFile(text) };
  }

  /** The file at `ref` of the repository in `repoPath`. */
  async readAt(repoPath: string, ref: string): Promise<ReadProjectFile> {
    const text = await this.git.showFile(repoPath, ref, PROJECT_FILE_NAME);
    return text === null ? { status: ProjectFileStatus.Missing } : { status: 'parsed', ...parseProjectFile(text) };
  }

  /** What the Repos page shows, read from the Repo's own folder. */
  async view(row: RepoRow): Promise<RepoProjectFile> {
    const read = await this.readFolder(row.path);
    if (read.status === ProjectFileStatus.Missing) return MISSING_PROJECT_FILE;
    if (!read.ok) return { ...MISSING_PROJECT_FILE, status: ProjectFileStatus.Invalid, error: read.error };
    const { file } = read;
    return {
      status: ProjectFileStatus.Ok,
      error: null,
      unknown_keys: read.unknownKeys,
      script_count: file.scripts?.length ?? 0,
      scripts: file.scripts ?? [],
      icon_path: file.iconPath ?? null,
      sparse_patterns_path: file.worktreeSparsePatternsPath ?? null,
      ignore_repositories: file.ignoreRepositories ?? [],
      worktree_copy: file.worktreeCopy ?? [],
    };
  }

  /** The Repo's Actions with `folder`'s file: its own first. An invalid file adds none and says why. */
  async actions(row: RepoRow, folder: string): Promise<{ actions: ProjectAction[]; error: string | null }> {
    const read = await this.readFolder(folder);
    const scripts = read.status === 'parsed' && read.ok ? (read.file.scripts ?? []) : [];
    const error = read.status === 'parsed' && !read.ok ? read.error : null;
    return { actions: mergeActions(repoActionsOf(row), scripts), error };
  }

  /** Replaces the Repo's own Actions. */
  setActions(repoId: string, actions: RepoActionInput[]): void {
    this.store.write((tx) => writePreferences(tx, repoId, { actions: actions.length === 0 ? null : actions }));
  }

  /**
   * How a worktree of `row` at `ref` is made, from the file at that commit: a sparse checkout or not. A file that does not
   * parse makes a plain worktree; a pattern file the commit lacks fails it.
   */
  async planWorktree(row: RepoRow, ref: string): Promise<WorktreePlan> {
    const read = await this.readAt(row.path, ref);
    const file = read.status === 'parsed' && read.ok ? read.file : null;
    const invalid = read.status === 'parsed' && !read.ok ? read.error : null;
    let sparsePatterns: string[] | null = null;
    if (file?.worktreeSparsePatternsPath !== undefined) {
      const patternsPath = file.worktreeSparsePatternsPath.replace(/^(?:\.\/)+/, '');
      const text = patternsPath.split('/').includes('..') ? null : await this.git.showFile(row.path, ref, patternsPath);
      if (text === null) {
        throw new ApiError(
          409,
          ErrorCode.ProjectFileInvalid,
          `${PROJECT_FILE_NAME} names the sparse-checkout pattern file "${file.worktreeSparsePatternsPath}", which is not a file in ${ref}`,
        );
      }
      sparsePatterns = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'));
    }
    return { file, invalid, sparsePatterns };
  }

  /** The Repo's icon file: the file's `iconPath`, then the usual places. Null when none is there. */
  async icon(row: RepoRow): Promise<{ file: string; type: string } | null> {
    const read = await this.readFolder(row.path);
    const declared = read.status === 'parsed' && read.ok ? read.file.iconPath : undefined;
    const top = await realpath(row.path).catch(() => row.path);
    for (const candidate of [...(declared ? [declared] : []), ...REPO_ICON_CANDIDATES]) {
      const type = REPO_ICON_TYPES[path.extname(candidate).toLowerCase()];
      if (!type) continue;
      const file = await realpath(path.resolve(top, candidate)).catch(() => null);
      // An icon is a file inside the Repo: a link out of it is not followed.
      if (file === null || !file.startsWith(top + path.sep)) continue;
      if ((await stat(file).catch(() => null))?.isFile()) return { file, type };
    }
    return null;
  }

  /**
   * The git repositories inside a folder that is no repository, one level down and one more inside folders that are
   * none, as t3code discovers a project's repositories; the folder's own file's `ignoreRepositories` are left out.
   */
  async discover(folder: string): Promise<{ found: string[]; ignored: string[] }> {
    const read = await this.readFolder(folder);
    const ignore = new Set(
      (read.status === 'parsed' && read.ok ? (read.file.ignoreRepositories ?? []) : []).map((entry) =>
        path.normalize(entry).replace(/[\\/]+$/, ''),
      ),
    );
    const found: string[] = [];
    const ignored: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const child = path.join(dir, entry.name);
        const relative = path.relative(folder, child);
        const isRepo = await stat(path.join(child, '.git')).then(
          (info) => info.isDirectory(),
          () => false,
        );
        if (isRepo) {
          if (ignore.has(relative)) ignored.push(relative);
          else found.push(child);
        } else if (depth < DISCOVERY_DEPTH) {
          await walk(child, depth + 1);
        }
      }
    };
    await walk(folder, 1);
    return { found, ignored };
  }
}

/** Refuses Actions whose names give the same id twice, so `script.<id>.run` names one. */
export function checkActionNames(actions: RepoActionInput[]): void {
  const seen = new Set<string>();
  for (const action of actions) {
    const key = action.name.trim().toLowerCase();
    if (seen.has(key)) throw validationFailed(`two Actions are named ${action.name}`);
    seen.add(key);
  }
}
