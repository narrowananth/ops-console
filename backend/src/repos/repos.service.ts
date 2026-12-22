import { readdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Inject, Injectable, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import {
  applyRepoWorktreeCleanup,
  ErrorCode,
  type FolderBrowse,
  type FolderImport,
  type IssueTracker,
  isCloneFolderName,
  issueTrackerFromRemote,
  issueTrackerKindOf,
  type NewRepoResult,
  otherProtocolUrl,
  PUBLIC_SERVER,
  parseCloneAddress,
  REPOS_SETTING,
  REPOS_SETTING_DEFAULT,
  RemovedRepoSessions,
  type Repo,
  type RepoPatch,
  type RepoSettingId,
  type RepoWorktreeCleanup,
  reposSettingSchema,
  SessionState,
  WORKTREE_CLEANUP_DEFAULT,
  WORKTREE_CLEANUP_SETTING,
  type WorktreeCleanupRules,
  type WorktreeSubmodules,
  worktreeCleanupRulesSchema,
} from '@ops-console/shared';
import { and, count, eq, isNull } from 'drizzle-orm';
import { SessionsService } from '../agent/sessions.service';
import { ApiError, validationFailed } from '../common/errors';
import { mapLimit } from '../common/map-limit';
import { asBackground } from '../common/spawn-pool';
import { gitHostAccounts, repos, services, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { GIT, Git, GitFailed, parseRemote } from './git';
import { hostServers } from './host-servers';
import { ProjectFileService, repoActionsOf } from './project-file.service';

type Row = typeof repos.$inferSelect;

/** A Session in one of these has a run going; a daemon restart fails it (`02-settings-agents` Behavior 18). */
const RUNNING = [SessionState.Working, SessionState.WaitingInput, SessionState.WaitingApproval];

/** A Repo's origin is asked for new branches no more often than this. */
const BRANCH_FETCH_TTL_MS = 60_000;

/** A Repo's branch and changes, as git last said, are served this long. */
const FACTS_TTL_MS = 10_000;

/** The Repos' remotes are compared with the stored host and slug no more often than this, in the background. */
const REMOTE_SYNC_TTL_MS = 60_000;

/** Repos whose git facts are read at once. */
const FACTS_PARALLEL = 8;

type Facts = { branch: string | null; dirty: boolean; missing: boolean };

@Injectable()
export class ReposService implements OnApplicationBootstrap {
  /** Each Repo's last read of origin's branches, and the one going now. */
  private readonly branchReads = new Map<string, { at: number; running: Promise<void> | null }>();
  private readonly facts = new Map<string, { at: number; path: string; value: Facts }>();
  /** Clones running, by the client's id, so Cancel on the Repos page stops one. */
  private readonly clones = new Map<string, AbortController>();
  private syncedAt = 0;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(ProjectFileService) private readonly projectFile: ProjectFileService,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
    /** Deletes a removed Repo's Sessions the way one is deleted; absent where no agent runs. */
    @Optional() @Inject(SessionsService) private readonly sessions?: SessionsService,
  ) {
    registry.register({ key: REPOS_SETTING, schema: reposSettingSchema, default: REPOS_SETTING_DEFAULT });
    registry.register({
      key: WORKTREE_CLEANUP_SETTING,
      schema: worktreeCleanupRulesSchema,
      default: WORKTREE_CLEANUP_DEFAULT,
      onChange: () => this.cleanupChanged(),
    });
    repoSettings.onChange((ids) => {
      if (ids.includes('worktree_cleanup')) this.cleanupChanged();
    });
  }

  /** A Repo's own Worktree cleanup; null while it inherits the global rules. */
  cleanupOf(repoId: string): RepoWorktreeCleanup {
    return this.repoSettings.override<NonNullable<RepoWorktreeCleanup>>(repoId, 'worktree_cleanup') ?? null;
  }

  private readonly cleanupListeners: (() => void)[] = [];

  /** Hears a change to the global Worktree cleanup rules or to a Repo's own. */
  onWorktreeCleanupChange(listener: () => void): void {
    this.cleanupListeners.push(listener);
  }

  private cleanupChanged(): void {
    for (const listener of this.cleanupListeners) listener();
  }

  /** The global Worktree cleanup rules (Settings › Worktrees). */
  worktreeCleanupRules(): WorktreeCleanupRules {
    return this.settings.get(WORKTREE_CLEANUP_SETTING, worktreeCleanupRulesSchema);
  }

  /** The pull request list reads the stored host and slug, so they are right before anyone opens the Repos page. */
  async onApplicationBootstrap(): Promise<void> {
    this.syncedAt = Date.now();
    await this.syncRemotes();
  }

  /** The remotes are followed in the background, so a list waits for no git process beyond its own reads. */
  async list(): Promise<{ data: Repo[]; meta: { next_cursor: null } }> {
    this.syncInBackground();
    const rows = this.store.db.select().from(repos).where(isNull(repos.removedAt)).all();
    // Pinned Repos first, then A to Z.
    rows.sort(
      (a, b) =>
        Number(b.pinnedAt !== null) - Number(a.pinnedAt !== null) ||
        a.name.localeCompare(b.name) ||
        a.path.localeCompare(b.path),
    );
    return { data: await mapLimit(rows, FACTS_PARALLEL, (row) => this.view(row)), meta: { next_cursor: null } };
  }

  private syncInBackground(): void {
    if (Date.now() - this.syncedAt < REMOTE_SYNC_TTL_MS) return;
    this.syncedAt = Date.now();
    void asBackground(() => this.syncRemotes()).catch(() => undefined);
  }

  /** Id and folder of every Repo, for readers that only need where to look. */
  folders(): { id: string; path: string }[] {
    return this.store.db.select({ id: repos.id, path: repos.path }).from(repos).where(isNull(repos.removedAt)).all();
  }

  async get(id: string): Promise<Repo> {
    return this.view(this.row(id), true);
  }

  /**
   * Publishes a Repo with no `origin` as a private GitHub repository named `name`, through the operator's `gh`: it is
   * set as `origin` and the current branch pushed. The Repo then follows that `origin`.
   */
  async publish(id: string, name: string): Promise<Repo> {
    const row = this.row(id);
    if ((await this.git.originUrl(row.path)) !== null) {
      throw new ApiError(409, ErrorCode.InvalidState, `${row.name} already has an origin`);
    }
    try {
      await this.git.publishToGithub(row.path, name);
    } catch (error) {
      const why = error instanceof GitFailed && error.message ? `: ${error.message}` : '';
      throw new ApiError(502, ErrorCode.UpstreamFailed, `Not published to GitHub${why}`);
    }
    const { host, slug, server } = parseRemote(await this.git.originUrl(row.path), hostServers(this.store.db));
    const defaultBranch = (await this.git.branchName(row.path)) ?? row.defaultBranch;
    this.store.write((tx) => {
      tx.update(repos)
        .set({ host, hostServer: server, remoteSlug: slug, originSlug: slug, defaultBranch })
        .where(eq(repos.id, id))
        .run();
    });
    return this.get(id);
  }

  /**
   * After a background fetch: each Repo with Auto-pull on whose folder sits on its default branch with no changes
   * moves forward to origin's, when that is a fast-forward. Anything else leaves the folder as it is. Never throws.
   */
  async autoPull(folder: string): Promise<void> {
    const row = this.store.db
      .select()
      .from(repos)
      .where(and(eq(repos.path, folder), isNull(repos.removedAt)))
      .get();
    if (!row?.autoPull) return;
    const status = await this.git.status(row.path).catch(() => null);
    if (status === null || status.dirty || status.branch !== row.defaultBranch) return;
    await this.git.fastForwardTo(row.path, `refs/remotes/origin/${row.defaultBranch}`).catch(() => undefined);
    this.facts.delete(row.id);
  }

  /**
   * Follows each Repo's `origin` when it changes: a remote moved to another workspace or SSH host takes the stored host
   * and `owner/name` with it. An `origin` that has not changed leaves them alone, so what the Git host said about the
   * Repo stays. A folder that is gone, or an `origin` that names no known host, changes nothing.
   */
  async syncRemotes(): Promise<void> {
    const rows = this.store.db.select().from(repos).where(isNull(repos.removedAt)).all();
    const servers = hostServers(this.store.db);
    await Promise.all(
      rows.map(async (row) => {
        if ((await this.git.topFolder(row.path)) === null) return;
        const { host, slug, server } = parseRemote(await this.git.originUrl(row.path), servers);
        // A self-hosted server the operator just added an account for turns a local Repo into one on that host.
        if (slug === null || (slug === row.originSlug && host === row.host && server === row.hostServer)) return;
        this.store.write((tx) => {
          tx.update(repos)
            .set({ host, hostServer: server, remoteSlug: slug, originSlug: slug })
            .where(eq(repos.id, row.id))
            .run();
        });
      }),
    );
  }

  /** Stores the top folder of the repository holding `rawPath`. Git is read, never changed. */
  async import(rawPath: string): Promise<Repo> {
    const folder = await this.git.topFolder(expandHome(rawPath));
    if (folder === null) throw new ApiError(400, ErrorCode.NotARepo, 'Not a git repository');
    const existing = this.store.db.select().from(repos).where(eq(repos.path, folder)).get();
    if (existing && existing.removedAt === null) {
      throw new ApiError(409, ErrorCode.Duplicate, `${existing.name} is already imported`);
    }
    const { host, slug, server } = parseRemote(await this.git.originUrl(folder), hostServers(this.store.db));
    const defaultBranch = (await this.git.defaultBranch(folder)) ?? 'main';
    // A Repo removed with its Sessions kept comes back under its old id, so they come back with it.
    const id = existing?.id ?? crypto.randomUUID();
    this.store.write((tx) => {
      if (existing) {
        tx.update(repos)
          .set({ host, hostServer: server, remoteSlug: slug, originSlug: slug, defaultBranch, removedAt: null })
          .where(eq(repos.id, id))
          .run();
      } else {
        tx.insert(repos)
          .values({
            id,
            name: path.basename(folder),
            path: folder,
            host,
            hostServer: server,
            remoteSlug: slug,
            originSlug: slug,
            defaultBranch,
          })
          .run();
      }
    });
    return this.get(id);
  }

  /**
   * Imports every git repository inside a folder that is no repository itself, one level down and one more inside
   * folders that are none; the folder's `ops-console.json` may leave some out with `ignoreRepositories`. Repositories
   * already imported are skipped.
   */
  async importFolder(rawPath: string): Promise<FolderImport> {
    const folder = path.resolve(expandHome(rawPath));
    if ((await this.git.topFolder(folder)) !== null) {
      return { imported: [await this.import(folder)], ignored: [], skipped: [] };
    }
    const { found, ignored } = await this.projectFile.discover(folder);
    if (found.length === 0 && ignored.length === 0) {
      throw new ApiError(400, ErrorCode.NotARepo, 'No git repository in that folder');
    }
    const imported: Repo[] = [];
    const skipped: string[] = [];
    for (const dir of found) {
      try {
        imported.push(await this.import(dir));
      } catch (error) {
        if (error instanceof ApiError && error.code === ErrorCode.Duplicate) skipped.push(dir);
        else throw error;
      }
    }
    return { imported, ignored, skipped };
  }

  /**
   * Clones the repository at `input.url` into a new folder of the operator's clone folder, then imports it. The address
   * is checked first (https and ssh only, no password in it). The clone runs with the operator's own git login; an
   * aborted `signal` stops it.
   */
  async clone(input: { url: string; name?: string; clone_id?: string }, signal?: AbortSignal): Promise<Repo> {
    const address = parseCloneAddress(input.url);
    if (!address.ok) throw validationFailed(address.reason);
    const { clone_folder: folder } = this.settings.get(REPOS_SETTING, reposSettingSchema);
    if (folder === null) throw validationFailed('Choose a clone folder first');
    const name = input.name ?? address.name;
    if (!isCloneFolderName(name)) {
      throw validationFailed('A folder name takes letters, digits, dots, dashes and underscores');
    }
    const dir = path.join(path.resolve(folder), name);
    if (await isTaken(dir)) throw new ApiError(409, ErrorCode.Duplicate, `${dir} already exists`);
    const id = input.clone_id;
    const stop = new AbortController();
    if (id !== undefined) this.clones.set(id, stop);
    signal?.addEventListener('abort', () => stop.abort(), { once: true });
    const progress =
      id === undefined
        ? undefined
        : (phase: string, percent: number) =>
            this.store.emit('repo.clone_progressed', { clone_id: id, phase, percent });
    try {
      try {
        await this.git.clone(address.url, dir, stop.signal, progress);
      } catch (error) {
        // An address over the other protocol may work where this one cannot sign in: ssh without a key, https without a token.
        const other = otherProtocolUrl(address);
        if (stop.signal.aborted || other === null) throw error;
        await rm(dir, { recursive: true, force: true });
        await this.git.clone(other, dir, stop.signal, progress).catch(() => {
          throw error;
        });
      }
    } catch (error) {
      const why = error instanceof GitFailed && error.message ? `: ${error.message}` : '';
      throw new ApiError(502, ErrorCode.UpstreamFailed, `Could not clone${why}`);
    } finally {
      if (id !== undefined) this.clones.delete(id);
    }
    return this.import(dir);
  }

  /** Stops the clone the client named `cloneId`; false when none of that id runs. */
  cancelClone(cloneId: string): boolean {
    const running = this.clones.get(cloneId);
    running?.abort();
    return running !== undefined;
  }

  /**
   * A new repository named `input.name` in the clone folder: a README and a first commit, then imported. With
   * `publish`, also a private GitHub repository it pushes to; the Repo stays imported when that fails.
   */
  async create(input: { name: string; publish: boolean }): Promise<NewRepoResult> {
    const { clone_folder: folder } = this.settings.get(REPOS_SETTING, reposSettingSchema);
    if (folder === null) throw validationFailed('Choose a clone folder first');
    if (!isCloneFolderName(input.name)) {
      throw validationFailed('A folder name takes letters, digits, dots, dashes and underscores');
    }
    const dir = path.join(path.resolve(folder), input.name);
    if (await isTaken(dir)) throw new ApiError(409, ErrorCode.Duplicate, `${dir} already exists`);
    try {
      await this.git.createRepository(dir, { 'README.md': `# ${input.name}\n` });
    } catch (error) {
      const why = error instanceof GitFailed && error.message ? `: ${error.message}` : '';
      throw new ApiError(502, ErrorCode.UpstreamFailed, `Could not make the repository${why}`);
    }
    let publishError: string | null = null;
    if (input.publish) {
      try {
        await this.git.publishToGithub(dir, input.name);
      } catch (error) {
        publishError = `Not published to GitHub${error instanceof GitFailed && error.message ? `: ${error.message}` : ''}`;
      }
    }
    return { repo: await this.import(dir), publish_error: publishError };
  }

  /**
   * The folders inside `rawPath` (absolute, or under `~`), by name, each marked when it is a repository's top; hidden
   * ones left out. 400 for a relative path, 404 for no folder.
   */
  async browse(rawPath: string): Promise<FolderBrowse> {
    const expanded = expandHome(rawPath);
    if (!path.isAbsolute(expanded)) throw validationFailed('Type a folder from / or ~');
    const dir = path.resolve(expanded);
    const names = await readdir(dir, { withFileTypes: true }).catch(() => {
      throw new ApiError(404, ErrorCode.NotFound, `${dir} is not a folder this machine can read`);
    });
    const folders = names.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
    const entries = await Promise.all(
      folders.map(async (entry) => {
        const full = path.join(dir, entry.name);
        const repo = await stat(path.join(full, '.git')).then(
          () => true,
          () => false,
        );
        return { name: entry.name, path: full, repo };
      }),
    );
    const parent = path.dirname(dir);
    return {
      path: dir,
      parent: parent === dir ? null : parent,
      entries: entries.sort((left, right) => left.name.localeCompare(right.name)),
    };
  }

  /** A Git host account the Repo may use: one on its host and server. */
  private accountFor(row: Row, accountId: string | null): string | null {
    if (accountId === null) return null;
    const account = this.store.db.select().from(gitHostAccounts).where(eq(gitHostAccounts.id, accountId)).get();
    const server = row.hostServer ?? PUBLIC_SERVER[row.host];
    if (!account || account.host !== row.host || account.server !== server) {
      throw new ApiError(400, ErrorCode.ValidationFailed, `That account is not on ${server ?? "this Repo's host"}`);
    }
    return account.id;
  }

  /**
   * Changes what the operator sets on a Repo: its display name, Worktree cleanup, Submodules, Issue tracker, its look
   * (colour, icon), pin, hide, Repo group, Auto-pull and New Session defaults. Worktree cleanup and Submodules are the
   * Repo's overrides of the machine's settings, so they live with the other overrides.
   */
  async update(id: string, patch: RepoPatch): Promise<Repo> {
    const row = this.row(id);
    const cleanup =
      patch.worktree_cleanup === undefined
        ? undefined
        : applyRepoWorktreeCleanup(this.worktreeCleanupRules(), this.cleanupOf(id), patch.worktree_cleanup);
    const now = new Date().toISOString();
    const columns = {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.issue_tracker_url === undefined ? {} : { issueTrackerUrl: patch.issue_tracker_url || null }),
      ...(patch.color === undefined ? {} : { color: patch.color }),
      ...(patch.icon === undefined ? {} : { icon: patch.icon }),
      ...(patch.pinned === undefined ? {} : { pinnedAt: patch.pinned ? (row.pinnedAt ?? now) : null }),
      ...(patch.hidden === undefined ? {} : { hiddenAt: patch.hidden ? (row.hiddenAt ?? now) : null }),
      ...(patch.group_name === undefined ? {} : { groupName: patch.group_name || null }),
      ...(patch.auto_pull === undefined ? {} : { autoPull: patch.auto_pull }),
      ...(patch.default_workspace_mode === undefined ? {} : { defaultWorkspaceMode: patch.default_workspace_mode }),
      ...(patch.default_access_mode === undefined ? {} : { defaultAccessMode: patch.default_access_mode }),
      ...(patch.host_account_id === undefined ? {} : { hostAccountId: this.accountFor(row, patch.host_account_id) }),
    };
    if (Object.keys(columns).length > 0) {
      this.store.write((tx) => {
        tx.update(repos).set(columns).where(eq(repos.id, id)).run();
      });
    }
    const overrides: Partial<Record<RepoSettingId, unknown>> = {};
    if (cleanup !== undefined) overrides.worktree_cleanup = cleanup ?? undefined;
    if (patch.worktree_submodules !== undefined) {
      overrides.worktree_submodules = patch.worktree_submodules === 'inherit' ? undefined : patch.worktree_submodules;
    }
    const ids = Object.keys(overrides) as RepoSettingId[];
    if (ids.length > 0) this.repoSettings.update(id, ids, (tx) => this.repoSettings.write(tx, id, overrides));
    return this.get(id);
  }

  /**
   * Takes the Repo off the list and leaves the folder alone. With Sessions, the operator says what happens to them:
   * kept, they hide with the Repo and a running one finishes unseen; deleted, they go with it, once none is running.
   * Either way its Services lose the link.
   */
  remove(id: string, kept?: RemovedRepoSessions): void {
    const row = this.row(id);
    const inRepo = this.store.db
      .select({ id: sessions.id, state: sessions.state })
      .from(sessions)
      .where(eq(sessions.repoId, id))
      .all();
    if (inRepo.length > 0 && kept === undefined) {
      throw new ApiError(
        409,
        ErrorCode.RepoHasSessions,
        `${row.name} has ${inRepo.length} Sessions: say whether to keep or delete them`,
      );
    }
    if (kept === RemovedRepoSessions.Delete && inRepo.some((session) => RUNNING.includes(session.state))) {
      throw new ApiError(
        409,
        ErrorCode.SessionBusy,
        `A Session in ${row.name} is still running: keep the Sessions, or wait for it to end`,
      );
    }
    const keep = inRepo.length > 0 && kept === RemovedRepoSessions.Keep;
    // Each Session goes through its own removal, so its worktree and conversation go too; its run history stays.
    if (!keep) for (const session of inRepo) this.sessions?.remove(session.id);
    this.store.write((tx) => {
      tx.update(services).set({ repoId: null }).where(eq(services.repoId, id)).run();
      if (keep) {
        tx.update(repos).set({ removedAt: new Date().toISOString() }).where(eq(repos.id, id)).run();
        return;
      }
      tx.delete(repos).where(eq(repos.id, id)).run();
    });
  }

  /**
   * The Repo's local branches, then the ones only origin has as last fetched. Asking origin takes seconds, so it runs
   * after the answer; `repo.branches_changed` says when a branch came or went.
   */
  async branches(id: string): Promise<{ name: string; current: boolean; remote: boolean }[]> {
    const row = this.row(id);
    if ((await this.git.topFolder(row.path)) === null) {
      throw new ApiError(404, ErrorCode.NotFound, `${row.name} is not on this machine any more`);
    }
    this.readOrigin(id, row.path);
    const local = (await this.git.branches(row.path)).map((branch) => ({ ...branch, remote: false }));
    const remote = (await this.git.remoteOnlyBranches(row.path)).map((name) => ({
      name,
      current: false,
      remote: true,
    }));
    return [...local, ...remote];
  }

  private readOrigin(id: string, dir: string): void {
    const kept = this.branchReads.get(id);
    if (kept?.running || (kept && Date.now() - kept.at < BRANCH_FETCH_TTL_MS)) return;
    const running = asBackground(async () => {
      const before = (await this.git.remoteOnlyBranches(dir)).join('\n');
      await this.git.refreshRemote(dir);
      if ((await this.git.remoteOnlyBranches(dir)).join('\n') !== before) {
        this.store.emit('repo.branches_changed', { repo_id: id });
      }
    })
      .catch(() => undefined)
      .finally(() => this.branchReads.set(id, { at: Date.now(), running: null }));
    this.branchReads.set(id, { at: kept?.at ?? 0, running });
  }

  /** Branch and changes from one `git status`, kept 10 seconds; `fresh` reads again. */
  private async factsOf(row: Row, fresh: boolean): Promise<Facts> {
    const kept = this.facts.get(row.id);
    if (!fresh && kept?.path === row.path && Date.now() - kept.at < FACTS_TTL_MS) return kept.value;
    let value: Facts;
    try {
      value = { ...(await this.git.status(row.path)), missing: false };
    } catch {
      // Git could not read it: a folder that is no repository any more is missing, any other failure shows as no facts.
      value = { branch: null, dirty: false, missing: (await this.git.topFolder(row.path)) === null };
    }
    this.facts.set(row.id, { at: Date.now(), path: row.path, value });
    return value;
  }

  private async view(row: Row, fresh = false): Promise<Repo> {
    const { branch, dirty, missing } = await this.factsOf(row, fresh);
    return {
      id: row.id,
      name: row.name,
      path: row.path,
      host: row.host,
      host_server: row.hostServer,
      host_account_id: row.hostAccountId,
      remote_slug: row.remoteSlug,
      origin_slug:
        row.originSlug !== null && row.originSlug.toLowerCase() !== row.remoteSlug?.toLowerCase()
          ? row.originSlug
          : null,
      default_branch: row.defaultBranch,
      created_at: row.createdAt,
      branch,
      dirty,
      missing,
      session_count:
        this.store.db.select({ n: count() }).from(sessions).where(eq(sessions.repoId, row.id)).get()?.n ?? 0,
      worktree_cleanup: this.cleanupOf(row.id),
      issue_tracker_url: row.issueTrackerUrl,
      project_file: await this.projectFile.view(row),
      actions: repoActionsOf(row),
      worktree_submodules: this.repoSettings.override<WorktreeSubmodules>(row.id, 'worktree_submodules') ?? null,
      color: row.color,
      icon: row.icon,
      pinned_at: row.pinnedAt,
      hidden_at: row.hiddenAt,
      group_name: row.groupName,
      auto_pull: row.autoPull,
      default_workspace_mode: row.defaultWorkspaceMode,
      default_access_mode: row.defaultAccessMode,
    };
  }

  /**
   * Where the Repo's issues are: its Issue tracker address when the operator set one, else the issue list of the host
   * its `origin` remote names. Null when neither says.
   */
  async issueTracker(id: string): Promise<IssueTracker | null> {
    const row = this.row(id);
    if (row.issueTrackerUrl !== null)
      return { url: row.issueTrackerUrl, kind: issueTrackerKindOf(row.issueTrackerUrl), from: 'setting' };
    const remote = await this.git.originUrl(row.path);
    return remote === null ? null : issueTrackerFromRemote(remote);
  }

  /** The Repo's stored row; 404 when it is not imported. */
  rowOf(id: string): Row {
    return this.row(id);
  }

  private row(id: string): Row {
    const row = this.store.db
      .select()
      .from(repos)
      .where(and(eq(repos.id, id), isNull(repos.removedAt)))
      .get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
    return row;
  }
}

/** A leading `~` is the home folder; a relative path stays relative to the daemon. */
function expandHome(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return homedir();
  return trimmed.startsWith('~/') ? path.join(homedir(), trimmed.slice(2)) : trimmed;
}

/** Whether `dir` holds something: a file, or a folder with anything in it. A missing or empty folder is free. */
async function isTaken(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
