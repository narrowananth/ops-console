import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  ErrorCode,
  LayoutCommandKind,
  MISSING_PROJECT_FILE,
  mergeActions,
  type ParsedProjectFile,
  PROJECT_ENV,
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
  resolveWorktreeSubmodules,
  type SettingTier,
  WORKTREE_SUBMODULES_SETTING,
  type WorktreeSubmodules,
  worktreeSubmodulesSettingSchema,
} from '@ops-console/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { ApiError, validationFailed } from '../common/errors';
import { defaultShell } from '../common/platform';
import { layoutCommandApprovals, repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ManagedPolicy } from '../policy/managed-policy';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { GIT, Git, GitFailed } from './git';

const exec = promisify(execFile);

type RepoRow = typeof repos.$inferSelect;

/** t3code gives a layout command ten minutes. */
const LAYOUT_TIMEOUT_MS = 10 * 60_000;
/** A repository is looked for one folder down, and one more inside a folder that is no repository (t3code's rule). */
const DISCOVERY_DEPTH = 2;

const hash = (command: string) => createHash('sha256').update(command).digest('hex');

/** The Project file as read: from a folder, or from a commit when a worktree is made. */
export type ReadProjectFile = { status: ProjectFileStatus.Missing } | ({ status: 'parsed' } & ParsedProjectFile);

const actionsSchema = z.array(repoActionInputSchema);

/** A Repo row's own Actions; a value that no longer parses is none. */
export function repoActionsOf(row: { actions: string | null }): RepoActionInput[] {
  if (row.actions === null) return [];
  try {
    const parsed = actionsSchema.safeParse(JSON.parse(row.actions));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** How a Session worktree is made for a Repo, from the Project file at the commit it starts from. */
export type WorktreePlan = {
  file: ProjectFile | null;
  /** The file at that commit could not be read: the console makes a plain worktree. */
  invalid: string | null;
  sparsePatterns: string[] | null;
  submodules: { value: WorktreeSubmodules; from: SettingTier };
  layout: { create: string; remove: string | null } | null;
};

/** What a Worktree layout command is run with. */
export type LayoutRun = {
  repo: RepoRow;
  kind: LayoutCommandKind;
  command: string;
  sessionId: string;
  /** The Session's folder: the worktree goes at its top for a single Repo. */
  root: string;
  projectPath: string;
  branch: string;
  base: string | null;
  /** The Action Log row names the Session; false once it is deleted, when the row has none. */
  sessionLives?: boolean;
};

/**
 * A Repo's Project file, `ops-console.json` (docs/specs/repo-project-file.md): read on each need and never watched, its
 * Actions with the Repo's own, the Submodules choice by tier, the Repo's icon, and the Worktree layout commands with
 * the operator's approval of their exact text.
 */
@Injectable()
export class ProjectFileService {
  /** One layout command per Repo at a time, as t3code runs them. */
  private readonly layoutQueue = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Optional() @Inject(ActionLogService) private readonly actionLog?: ActionLogService,
  ) {
    registry.register({ key: WORKTREE_SUBMODULES_SETTING, schema: worktreeSubmodulesSettingSchema, default: null });
  }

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
    const layout = file.worktreeLayout
      ? [
          { kind: LayoutCommandKind.Create, command: file.worktreeLayout.create },
          ...(file.worktreeLayout.remove
            ? [{ kind: LayoutCommandKind.Remove, command: file.worktreeLayout.remove }]
            : []),
        ].map((entry) => ({ ...entry, approved: this.isApproved(row.id, entry.kind, entry.command) }))
      : [];
    return {
      status: ProjectFileStatus.Ok,
      error: null,
      unknown_keys: read.unknownKeys,
      script_count: file.scripts?.length ?? 0,
      scripts: file.scripts ?? [],
      icon_path: file.iconPath ?? null,
      worktree_submodules: file.worktreeSubmodules ?? null,
      sparse_patterns_path: file.worktreeSparsePatternsPath ?? null,
      ignore_repositories: file.ignoreRepositories ?? [],
      layout,
      layout_denied: layout.length > 0 ? this.policy.denial('worktreeLayoutCommands') : null,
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
    this.store.write((tx) =>
      tx
        .update(repos)
        .set({ actions: actions.length === 0 ? null : JSON.stringify(actions) })
        .where(eq(repos.id, repoId))
        .run(),
    );
  }

  machineSubmodules(): WorktreeSubmodules | null {
    return this.settings.get(WORKTREE_SUBMODULES_SETTING, worktreeSubmodulesSettingSchema);
  }

  /**
   * How a worktree of `row` at `ref` is made, from the file at that commit: a sparse checkout, the submodules, or the
   * file's own layout. A file that does not parse makes a plain worktree; a pattern file the commit lacks fails it.
   */
  async planWorktree(row: RepoRow, ref: string): Promise<WorktreePlan> {
    const read = await this.readAt(row.path, ref);
    const file = read.status === 'parsed' && read.ok ? read.file : null;
    const invalid = read.status === 'parsed' && !read.ok ? read.error : null;
    const submodules = resolveWorktreeSubmodules(
      this.repoSettings.override<WorktreeSubmodules>(row.id, 'worktree_submodules') ?? null,
      this.machineSubmodules(),
      file?.worktreeSubmodules ?? null,
    );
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
    const layout = file?.worktreeLayout
      ? { create: file.worktreeLayout.create, remove: file.worktreeLayout.remove ?? null }
      : null;
    return { file, invalid, sparsePatterns, submodules, layout };
  }

  /** Refuses with 403 `policy_denied` when the Managed policy keeps layout commands from running. */
  refuseLayout(): void {
    this.policy.refuse('worktreeLayoutCommands');
  }

  isApproved(repoId: string, kind: LayoutCommandKind, command: string): boolean {
    const row = this.store.db
      .select({ commandHash: layoutCommandApprovals.commandHash })
      .from(layoutCommandApprovals)
      .where(and(eq(layoutCommandApprovals.repoId, repoId), eq(layoutCommandApprovals.kind, kind)))
      .get();
    return row?.commandHash === hash(command);
  }

  /**
   * Records the operator's approval of the exact text they read. It must be the text the Repo's file holds now: a file
   * that changed since the page read it is refused, so the operator reads it again.
   */
  async approve(row: RepoRow, kind: LayoutCommandKind, command: string): Promise<void> {
    this.policy.refuse('worktreeLayoutCommands');
    const view = await this.view(row);
    const current = view.layout.find((entry) => entry.kind === kind);
    if (!current) throw new ApiError(404, ErrorCode.NotFound, `${PROJECT_FILE_NAME} has no worktreeLayout.${kind}`);
    if (current.command !== command) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `worktreeLayout.${kind} changed in ${PROJECT_FILE_NAME}; read it again`,
      );
    }
    this.store.write((tx) =>
      tx
        .insert(layoutCommandApprovals)
        .values({ repoId: row.id, kind, commandHash: hash(command) })
        .onConflictDoUpdate({
          target: [layoutCommandApprovals.repoId, layoutCommandApprovals.kind],
          set: { commandHash: hash(command), approvedAt: new Date().toISOString() },
        })
        .run(),
    );
  }

  revoke(repoId: string, kind: LayoutCommandKind): void {
    this.store.write((tx) =>
      tx
        .delete(layoutCommandApprovals)
        .where(and(eq(layoutCommandApprovals.repoId, repoId), eq(layoutCommandApprovals.kind, kind)))
        .run(),
    );
  }

  /**
   * Runs a Worktree layout command in the Repo's folder, one per Repo at a time, with ten minutes. Throws with the end
   * of what it printed when it fails.
   */
  runLayout(run: LayoutRun): Promise<void> {
    // The Managed policy can stop layout commands whatever was approved; a Session needing one is refused.
    const denied = this.policy.denial('worktreeLayoutCommands');
    if (denied !== null) return Promise.reject(new ApiError(403, ErrorCode.PolicyDenied, denied));
    const previous = this.layoutQueue.get(run.repo.id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.execLayout(run));
    this.layoutQueue.set(run.repo.id, next);
    void next
      .finally(() => {
        if (this.layoutQueue.get(run.repo.id) === next) this.layoutQueue.delete(run.repo.id);
      })
      .catch(() => undefined);
    return next;
  }

  private async execLayout(run: LayoutRun): Promise<void> {
    await mkdir(run.root, { recursive: true });
    const env = {
      ...process.env,
      [PROJECT_ENV.repoRoot]: run.repo.path,
      [PROJECT_ENV.layoutRoot]: run.root,
      [PROJECT_ENV.layoutProjectPath]: run.projectPath,
      [PROJECT_ENV.layoutBranch]: run.branch,
      [PROJECT_ENV.layoutBase]: run.base ?? '',
      [PROJECT_ENV.layoutRepositories]: run.repo.path,
      [PROJECT_ENV.sessionId]: run.sessionId,
      NO_COLOR: '1',
    };
    const logRow = this.actionLog?.start({
      sessionId: run.sessionLives === false ? null : run.sessionId,
      kind: ActionKind.Shell,
      target: run.repo.path,
      command: run.command,
      actor: ActionActor.Operator,
    });
    const shell = defaultShell();
    const args = process.platform === 'win32' ? ['-NoLogo', '-Command', run.command] : ['-c', run.command];
    try {
      await exec(shell, args, { cwd: run.repo.path, env, timeout: LAYOUT_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 });
      if (logRow) this.actionLog?.finish(logRow, ActionOutcome.Ok);
    } catch (error) {
      const { stderr, stdout, killed } = error as { stderr?: unknown; stdout?: unknown; killed?: unknown };
      const printed = `${typeof stderr === 'string' ? stderr : ''}${typeof stdout === 'string' ? stdout : ''}`.trim();
      const last = printed.split('\n').slice(-3).join(' ').slice(0, 500);
      const message =
        killed === true
          ? `worktreeLayout.${run.kind} took over ten minutes and was stopped`
          : `worktreeLayout.${run.kind} failed${last ? `: ${last}` : ''}`;
      if (logRow) this.actionLog?.finish(logRow, ActionOutcome.Failed, message);
      throw new ApiError(502, ErrorCode.UpstreamFailed, message);
    }
  }

  /**
   * Checks that the layout's `create` left a git worktree of the Repo at `dir`, on `branch` (or, for a Session on the
   * default branch, detached): a clone or another branch is refused, as t3code refuses it.
   */
  async verifyLayoutWorktree(row: RepoRow, dir: string, branch: string, detachedAllowed: boolean): Promise<void> {
    const [common, repoCommon] = await Promise.all([this.git.commonDir(dir), this.git.commonDir(row.path)]);
    if (common === null || common !== repoCommon || path.resolve(dir) === path.resolve(row.path)) {
      throw new GitFailed(`worktreeLayout.create did not make a git worktree of ${row.name} at ${dir}`);
    }
    const onBranch = await this.git.branchName(dir);
    if (onBranch !== branch && !(detachedAllowed && onBranch === null)) {
      throw new GitFailed(`worktreeLayout.create checked out ${onBranch ?? 'a detached HEAD'}, not ${branch}`);
    }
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
