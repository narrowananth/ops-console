import { lstat, readdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import {
  ApprovalStatus,
  type CleanupEntry,
  CleanupEntryKind,
  CleanupOutcome,
  type CleanupReport,
  CleanupTrigger,
  cleanupOn,
  cleanupReportSchema,
  ErrorCode,
  FixStatus,
  KeepWhen,
  orderEntries,
  ProcessState,
  PrState,
  resolveWorktreeCleanup,
  SessionKind,
  STORAGE_CLEANUP_DEFAULT,
  STORAGE_CLEANUP_SETTING,
  type StorageCleanupState,
  storageCleanupSettingSchema,
  type WorktreeCleanupRules,
} from '@ops-console/shared';
import { and, eq } from 'drizzle-orm';
import { RunRegistry } from '../agent/runs';
import type { SessionRow } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { StartupQueue } from '../common/startup-queue';
import {
  approvals,
  deletedSessionWorktrees,
  fixes,
  queuedMessages,
  repos,
  sessionPullRequests,
  sessions,
  storageCleanupRuns,
} from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ProcessesService } from '../processes/processes.service';
import { GIT, Git, moveAside } from '../repos/git';
import { ReposService } from '../repos/repos.service';
import { everyMinutes, Scheduler } from '../scheduler/scheduler';
import { maskSecrets } from '../secrets/secret-values';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { type FinishState, PullRequestsService } from './pull-requests.service';
import { WorkspaceSessionsService } from './workspace-sessions.service';
import {
  checkedOutBranch,
  folderSize,
  gitOk,
  gitRead,
  headSha,
  holdsFiles,
  holdsGitRepo,
  integrated,
  isWorktreeFolder,
  localChanges,
  operationInProgress,
  reachable,
} from './worktree-inspect';

const DAY_MS = 86_400_000;
/** A Session settled this recently keeps its worktree a moment longer (t3code's grace). */
const SETTLE_GRACE_MS = 60_000;
/** A folder no Session uses is listed only once it is this old: one being made has no Session row for a moment. */
const ORPHAN_AGE_MS = 60 * 60_000;
/** Time spent measuring orphans, at most. */
const ORPHAN_SIZE_BUDGET_MS = 30_000;
const ROTATED = /\.(?:log|ndjson)\.\d+$/;

type RepoRow = typeof repos.$inferSelect;
type DeletedRow = typeof deletedSessionWorktrees.$inferSelect;

/** A worktree the first pass found removable, with what the pass saw, so the second read can tell a change. */
type Candidate = {
  kind: CleanupEntryKind;
  dir: string;
  reason: string;
  repo: RepoRow | null;
  session: SessionRow | null;
  deleted: DeletedRow | null;
  branch: string | null;
  head: string | null;
  rules: WorktreeCleanupRules;
};

const latest = (...times: (string | null)[]): number =>
  Math.max(0, ...times.map((time) => (time === null ? 0 : Date.parse(time))).filter(Number.isFinite));

/** When the Session last did something: made, a message, a run's start or end. A pull request refresh does not count. */
export function activityOf(row: SessionRow): number {
  return latest(row.createdAt, row.lastActiveAt, row.runStartedAt, row.runFinishedAt);
}

/** When the Session settled; archiving settles it too. */
const settledOf = (row: SessionRow): number | null => {
  const at = row.settledAt ?? row.archivedAt;
  return at === null ? null : Date.parse(at);
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Storage cleanup (docs/specs/worktree-cleanup.md): removes Session worktrees and folders of Sessions without a Repo by
 * the Worktree cleanup rules, keeping any with local changes or work going, and old rotated logs. One sweep at a time;
 * automatic requests made while one runs collapse into one more.
 */
@Injectable()
export class StorageCleanupService implements OnApplicationBootstrap {
  private readonly logger = new Logger('storage-cleanup');
  private chain: Promise<unknown> = Promise.resolve();
  private automaticQueued = false;
  private running = false;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(ReposService) private readonly repos: ReposService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(GIT) private readonly git: Git,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(Scheduler) scheduler: Scheduler,
    @Optional() @Inject(ProcessesService) private readonly processes?: ProcessesService,
    @Optional() @Inject(StartupQueue) private readonly startup?: StartupQueue,
  ) {
    registry.register({
      key: STORAGE_CLEANUP_SETTING,
      schema: storageCleanupSettingSchema,
      default: STORAGE_CLEANUP_DEFAULT,
      onChange: () => this.request(),
    });
    repos.onWorktreeCleanupChange(() => this.request());
    workspace.onDeferredRemoval(() => this.request());
    scheduler.register({
      name: 'storage-cleanup',
      nextSlot: everyMinutes(60),
      run: () => this.request(),
      lastRunAt: () => null,
    });
  }

  onApplicationBootstrap(): void {
    if (this.startup) this.startup.add('storage cleanup', () => this.request());
    else this.request();
  }

  /** Asks for an automatic sweep; one already waiting to start covers it. */
  request(): void {
    if (this.automaticQueued) return;
    this.automaticQueued = true;
    this.chain = this.chain.then(() => {
      this.automaticQueued = false;
      return this.sweep(CleanupTrigger.Automatic).catch((error: unknown) => {
        this.logger.warn(`sweep failed: ${error instanceof Error ? error.message : error}`);
      });
    });
  }

  /** Delete now: a sweep after any going now, whatever the hour; answers its report. */
  runNow(): Promise<CleanupReport> {
    if (!this.anythingOn()) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Turn on a cleanup rule to use this.');
    }
    const run = this.chain.then(() => this.sweep(CleanupTrigger.Manual));
    this.chain = run.catch(() => undefined);
    return run.then((report) => {
      if (report === null) throw new ApiError(409, ErrorCode.InvalidState, 'Turn on a cleanup rule to use this.');
      return report;
    });
  }

  /** The last report of each trigger. */
  state(): StorageCleanupState {
    const rows = this.store.db.select().from(storageCleanupRuns).all();
    const of = (trigger: CleanupTrigger) => {
      const row = rows.find((one) => one.trigger === trigger);
      if (!row) return null;
      const parsed = cleanupReportSchema.safeParse(JSON.parse(row.report));
      return parsed.success ? parsed.data : null;
    };
    return { automatic: of(CleanupTrigger.Automatic), manual: of(CleanupTrigger.Manual), running: this.running };
  }

  private globalRules(): WorktreeCleanupRules {
    return this.repos.worktreeCleanupRules();
  }

  private logsAfterDays(): number | null {
    return this.settings.get(STORAGE_CLEANUP_SETTING, storageCleanupSettingSchema).logs_after_days;
  }

  private browserAfterDays(): number | null {
    return this.settings.get(STORAGE_CLEANUP_SETTING, storageCleanupSettingSchema).browser_after_days;
  }

  /** Whether a rule is on anywhere, or logs or browser data retention. */
  private anythingOn(): boolean {
    const global = this.globalRules();
    if (cleanupOn(global) || this.logsAfterDays() !== null || this.browserAfterDays() !== null) return true;
    return this.store.db
      .select()
      .from(repos)
      .all()
      .some((row) => cleanupOn(resolveWorktreeCleanup(global, this.repos.cleanupOf(row.id))));
  }

  private async sweep(trigger: CleanupTrigger): Promise<CleanupReport | null> {
    // With nothing on, an automatic sweep reads nothing.
    if (!this.anythingOn()) return null;
    this.running = true;
    try {
      return await this.sweepNow(trigger);
    } finally {
      this.running = false;
    }
  }

  private async sweepNow(trigger: CleanupTrigger): Promise<CleanupReport> {
    const startedAt = new Date();
    const now = startedAt.getTime();
    const entries: CleanupEntry[] = [];
    let freed = 0;
    const global = this.globalRules();
    const repoRows = new Map(
      this.store.db
        .select()
        .from(repos)
        .all()
        .map((row) => [row.id, row]),
    );
    const bases = new Map<string, Promise<string | null>>();
    const baseOf = (repo: RepoRow) => {
      let base = bases.get(repo.id);
      if (!base) {
        base = this.defaultRef(repo);
        bases.set(repo.id, base);
      }
      return base;
    };

    const candidates: Candidate[] = [];
    const keep = (candidate: Omit<Candidate, 'reason' | 'head'>, reason: string) =>
      entries.push(this.entry(candidate, CleanupOutcome.Kept, reason, null));

    // Repo Sessions with a worktree.
    const allSessions = this.store.db.select().from(sessions).all();
    for (const row of allSessions) {
      if (row.kind !== SessionKind.Repo || row.repoId === null) continue;
      const dir = this.workspace.worktreeDir(row.id);
      if (!(await isWorktreeFolder(dir))) continue;
      const repo = repoRows.get(row.repoId) ?? null;
      const rules = resolveWorktreeCleanup(global, repo ? this.repos.cleanupOf(repo.id) : null);
      const base = {
        kind: CleanupEntryKind.Worktree,
        dir,
        repo,
        session: row,
        deleted: null,
        branch: row.branch,
        rules,
      };
      if (!cleanupOn(rules)) continue;
      const decided = await this.decideWorktree(base, now, repo ? () => baseOf(repo) : null);
      if (decided.kept) keep(base, decided.reason);
      else candidates.push({ ...base, reason: decided.reason, head: decided.head });
    }

    // Worktrees of deleted Sessions.
    for (const deleted of this.store.db.select().from(deletedSessionWorktrees).all()) {
      if (!(await isWorktreeFolder(deleted.path))) {
        this.store.write((tx) =>
          tx.delete(deletedSessionWorktrees).where(eq(deletedSessionWorktrees.path, deleted.path)).run(),
        );
        continue;
      }
      const repo = repoRows.get(deleted.repoId) ?? null;
      const rules = resolveWorktreeCleanup(global, repo ? this.repos.cleanupOf(repo.id) : null);
      const base = {
        kind: CleanupEntryKind.Worktree,
        dir: deleted.path,
        repo,
        session: null,
        deleted,
        branch: deleted.branch,
        rules,
      };
      if (!rules.on_delete) {
        keep(base, 'no rules apply');
        continue;
      }
      const decided = await this.decideWorktree(base, now, repo ? () => baseOf(repo) : null);
      if (decided.kept) keep(base, decided.reason);
      else candidates.push({ ...base, reason: decided.reason, head: decided.head });
    }

    // Folders of Sessions without a Repo: the inactive and settled rules only.
    for (const row of allSessions) {
      if (row.kind !== SessionKind.Anonymous) continue;
      const dir = path.join(this.dataDir, 'anonymous', row.id);
      const info = await lstat(dir).catch(() => null);
      if (info === null) continue;
      const base = {
        kind: CleanupEntryKind.Folder,
        dir,
        repo: null,
        session: row,
        deleted: null,
        branch: null,
        rules: global,
      };
      if (global.inactive_after_days === null && global.settled_after_days === null) continue;
      const reason = await this.decideFolder(row, dir, global, now);
      if (reason.kept) keep(base, reason.reason);
      else candidates.push({ ...base, reason: reason.reason, head: null });
    }

    // Second read, then removal.
    for (const candidate of candidates) {
      // Measured first: a walk of a large folder takes seconds, and nothing slow may sit between the second read and
      // the removal.
      const size = await folderSize(candidate.dir);
      const changed = await this.changedSince(candidate, now);
      if (changed !== null) {
        entries.push(this.entry(candidate, CleanupOutcome.Kept, changed, null));
        continue;
      }
      try {
        await this.remove(candidate);
        freed += size?.bytes ?? 0;
        entries.push(this.entry(candidate, CleanupOutcome.Removed, candidate.reason, size));
      } catch (error) {
        const message = maskSecrets(error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
        entries.push(this.entry(candidate, CleanupOutcome.Failed, message || 'could not remove it', size));
      }
    }

    entries.push(...(await this.orphans(now, new Set(allSessions.map((row) => row.id)))));
    const logs = await this.oldLogs(now);
    for (const entry of logs) freed += entry.bytes ?? 0;
    entries.push(...logs);
    const browser = await this.oldBrowserData(now, allSessions);
    for (const entry of browser) freed += entry.bytes ?? 0;
    entries.push(...browser);

    const ordered = orderEntries(entries);
    const report: CleanupReport = {
      trigger,
      started_at: startedAt.toISOString(),
      finished_at: new Date().toISOString(),
      counts: {
        removed: entries.filter((entry) => entry.outcome === CleanupOutcome.Removed).length,
        kept: entries.filter((entry) => entry.outcome === CleanupOutcome.Kept).length,
        failed: entries.filter((entry) => entry.outcome === CleanupOutcome.Failed).length,
      },
      freed_bytes: freed,
      omitted: ordered.omitted,
      entries: ordered.entries,
    };
    this.store.write((tx, emit) => {
      tx.insert(storageCleanupRuns)
        .values({ trigger, finishedAt: report.finished_at, report: JSON.stringify(report) })
        .onConflictDoUpdate({
          target: storageCleanupRuns.trigger,
          set: { finishedAt: report.finished_at, report: JSON.stringify(report) },
        })
        .run();
      emit('storage_cleanup.finished', {
        trigger,
        removed: report.counts.removed,
        failed: report.counts.failed,
        freed_bytes: freed,
      });
    });
    return report;
  }

  private entry(
    candidate: Omit<Candidate, 'reason' | 'head'>,
    outcome: CleanupOutcome,
    reason: string,
    size: { bytes: number; files: number } | null,
  ): CleanupEntry {
    return {
      kind: candidate.kind,
      outcome,
      reason,
      path: candidate.dir,
      repo_id: candidate.repo?.id ?? candidate.deleted?.repoId ?? null,
      repo_name: candidate.repo?.name ?? null,
      session_id: candidate.session?.id ?? candidate.deleted?.sessionId ?? null,
      session_title: candidate.session?.title ?? candidate.deleted?.title ?? null,
      branch: candidate.branch,
      bytes: size?.bytes ?? null,
      files: size?.files ?? null,
    };
  }

  /** `refs/remotes/origin/<default>`, fetched once per sweep; with no origin, the branch the Repo's folder has out. */
  private async defaultRef(repo: RepoRow): Promise<string | null> {
    try {
      await this.git.remoteHead(repo.path, repo.defaultBranch, true);
      return `refs/remotes/origin/${repo.defaultBranch}`;
    } catch {
      if (await gitOk(repo.path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${repo.defaultBranch}`])) {
        return `refs/remotes/origin/${repo.defaultBranch}`;
      }
      const branch = await checkedOutBranch(repo.path);
      return branch === null ? null : `refs/heads/${branch}`;
    }
  }

  /** Why a Session's work keeps its worktree now; null when nothing does. */
  private busy(row: SessionRow, now: number): string | null {
    if (this.runs.get(row.id)) return 'Session is running or has pending work';
    const queued = this.store.db
      .select({ id: queuedMessages.id })
      .from(queuedMessages)
      .where(eq(queuedMessages.sessionId, row.id))
      .get();
    const approval = this.store.db
      .select({ id: approvals.id })
      .from(approvals)
      .where(and(eq(approvals.sessionId, row.id), eq(approvals.status, ApprovalStatus.Pending)))
      .get();
    const resuming = row.runLimitResetsAt !== null && Date.parse(row.runLimitResetsAt) > now;
    if (queued || approval || resuming) return 'Session is running or has pending work';
    if (this.processes?.offers(row.id) && this.processes.list(row.id).some((p) => p.state === ProcessState.Running)) {
      return 'open terminal';
    }
    if (row.prAction !== null && row.prActionSubmittedAt === null) return 'pull request Round not submitted';
    const fix = this.store.db
      .select({ id: fixes.id })
      .from(fixes)
      .where(and(eq(fixes.sessionId, row.id), eq(fixes.status, FixStatus.Running)))
      .get();
    if (fix) return 'Fix in progress';
    return null;
  }

  /** The inactive or settled rule that makes the Session's work removable; a `keep` when it just settled. */
  private timeRule(
    row: SessionRow,
    rules: WorktreeCleanupRules,
    now: number,
  ): { reason: string } | { keep: string } | null {
    const activity = activityOf(row);
    if (rules.inactive_after_days !== null && activity < now - rules.inactive_after_days * DAY_MS) {
      return { reason: `inactive for ${plural(rules.inactive_after_days, 'day')}` };
    }
    const settled = settledOf(row);
    if (rules.settled_after_days !== null && settled !== null) {
      const since = now - Math.max(settled, activity);
      if (since >= rules.settled_after_days * DAY_MS) {
        if (now - settled < SETTLE_GRACE_MS) return { keep: 'settled moments ago' };
        return {
          reason: rules.settled_after_days === 0 ? 'settled' : `settled ${plural(rules.settled_after_days, 'day')} ago`,
        };
      }
    }
    return null;
  }

  /**
   * The first read of a worktree: what keeps it, or the rule that removes it and the commit it was at. Git is read only
   * when a rule could still remove it.
   */
  private async decideWorktree(
    candidate: Omit<Candidate, 'reason' | 'head'>,
    now: number,
    base: (() => Promise<string | null>) | null,
  ): Promise<{ kept: true; reason: string } | { kept: false; reason: string; head: string | null }> {
    const { dir, rules, repo, session, deleted } = candidate;
    if (repo === null || repo.removedAt !== null) return { kept: true, reason: 'Repo is unavailable' };
    let time: { reason: string } | null = null;
    if (session !== null) {
      const busy = this.busy(session, now);
      if (busy) return { kept: true, reason: busy };
      const rule = this.timeRule(session, rules, now);
      if (rule && 'keep' in rule) return { kept: true, reason: rule.keep };
      time = rule;
      const settled = settledOf(session) !== null;
      if (time === null && !rules.on_merge && !(rules.unchanged && settled))
        return { kept: true, reason: 'no rule matched' };
    } else if (deleted !== null) {
      time = { reason: 'Session was deleted' };
    }

    const where = await this.pathProblem(dir, repo);
    if (where) return { kept: true, reason: where };
    if (await operationInProgress(dir)) return { kept: true, reason: 'repository or branch changed' };
    const head = await headSha(dir);
    if (head === null) return { kept: true, reason: 'could not read the commit' };
    const branch = await checkedOutBranch(dir);
    const expected = session?.branch ?? deleted?.branch ?? null;
    if (branch !== null && expected !== null && branch !== expected) {
      // The worktree moved to another branch: the Session follows it, and the worktree waits for the next sweep.
      if (session !== null) this.workspace.followBranch(session.id).catch(() => undefined);
      return { kept: true, reason: 'repository or branch changed' };
    }
    if (branch !== null && !(await gitOk(dir, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]))) {
      return { kept: true, reason: 'branch ref is missing' };
    }

    const merged = session !== null && rules.on_merge ? await this.mergedPull(session, repo) : null;
    if (branch === null && !(await reachable(dir, head)) && merged?.head_sha !== head) {
      return { kept: true, reason: 'commit is on no branch' };
    }

    let reason = time?.reason ?? null;
    if (reason === null && session !== null) {
      const ref = base ? await base() : null;
      const isIntegrated = ref !== null && (await integrated(dir, ref));
      if (
        merged !== null &&
        (isIntegrated ||
          merged.head_sha === head ||
          (branch !== null &&
            merged.branch === branch &&
            merged.base_branch === repo.defaultBranch &&
            merged.head_sha === head))
      ) {
        reason = 'pull request merged';
      } else if (rules.unchanged && settledOf(session) !== null && isIntegrated) {
        reason = 'no commits beyond the default branch';
      }
    }
    if (reason === null) return { kept: true, reason: 'no rule matched' };

    const changes = await localChanges(dir, rules.keep_when);
    if (changes.kept) return { kept: true, reason: changes.reason };
    return { kept: false, reason, head };
  }

  /** A merged pull request of the Session, as the host reports it now, else as it last did. */
  private async mergedPull(session: SessionRow, repo: RepoRow): Promise<FinishState | null> {
    const stored = this.store.db
      .select()
      .from(sessionPullRequests)
      .where(eq(sessionPullRequests.sessionId, session.id))
      .all();
    const numbers = [
      ...new Set([...stored.map((row) => row.number), ...(session.prNumber === null ? [] : [session.prNumber])]),
    ];
    for (const number of numbers) {
      const live = await this.pulls.finishState(repo.id, number).catch(() => null);
      if (live?.state === PrState.Merged) return live;
      const kept = stored.find((row) => row.number === number);
      if (live === null && kept?.state === PrState.Merged && kept.headSha !== null) {
        return {
          state: PrState.Merged,
          finished_at: null,
          head_sha: kept.headSha,
          branch: kept.branch,
          base_branch: repo.defaultBranch,
        };
      }
    }
    return null;
  }

  /** A worktree the console did not make, or that is not where it should be, is never removed. */
  private async pathProblem(dir: string, repo: RepoRow): Promise<string | null> {
    const info = await lstat(dir).catch(() => null);
    if (info === null) return 'worktree is missing';
    if (info.isSymbolicLink()) return 'worktree is a symbolic link';
    const root = await realpath(path.join(this.dataDir, 'session-worktrees')).catch(() => null);
    const real = await realpath(dir).catch(() => null);
    if (root === null || real === null || !real.startsWith(`${root}${path.sep}`)) {
      return 'outside the managed worktree folder';
    }
    try {
      await this.git.requireWorktree(dir, repo.path);
    } catch {
      return 'not a linked worktree';
    }
    return null;
  }

  private async decideFolder(
    row: SessionRow,
    dir: string,
    rules: WorktreeCleanupRules,
    now: number,
  ): Promise<{ kept: true; reason: string } | { kept: false; reason: string }> {
    const busy = this.busy(row, now);
    if (busy) return { kept: true, reason: busy };
    const rule = this.timeRule(row, { ...rules, on_merge: false, unchanged: false }, now);
    if (rule === null) return { kept: true, reason: 'no rule matched' };
    if ('keep' in rule) return { kept: true, reason: rule.keep };
    const problem = await this.folderProblem(dir, rules.keep_when);
    return problem ? { kept: true, reason: problem } : { kept: false, reason: rule.reason };
  }

  /** What keeps a Session's own folder: a link, a git repository in it, or files the mode protects. */
  private async folderProblem(dir: string, keepWhen: KeepWhen): Promise<string | null> {
    const info = await lstat(dir).catch(() => null);
    if (info === null) return 'folder is missing';
    if (info.isSymbolicLink()) return 'folder is a symbolic link';
    if (await holdsGitRepo(dir)) return 'contains a git repository';
    if (keepWhen !== KeepWhen.TrackedChanges && (await holdsFiles(dir))) return 'folder has files';
    return null;
  }

  /** The second read, just before removal: a reason when anything the first read relied on changed. */
  private async changedSince(candidate: Candidate, now: number): Promise<string | null> {
    const { session, deleted } = candidate;
    if (session !== null) {
      const fresh = this.store.db.select().from(sessions).where(eq(sessions.id, session.id)).get();
      if (!fresh) return 'Session changed since check';
      if (
        activityOf(fresh) !== activityOf(session) ||
        fresh.settledAt !== session.settledAt ||
        fresh.archivedAt !== session.archivedAt ||
        fresh.state !== session.state
      ) {
        return 'Session changed since check';
      }
      const busy = this.busy(fresh, now);
      if (busy) return busy;
    } else if (deleted !== null) {
      const row = this.store.db
        .select()
        .from(deletedSessionWorktrees)
        .where(eq(deletedSessionWorktrees.path, deleted.path))
        .get();
      if (!row) return 'Session changed since check';
    }
    const rules = resolveWorktreeCleanup(
      this.globalRules(),
      candidate.repo ? this.repos.cleanupOf(candidate.repo.id) : null,
    );
    if (candidate.kind === CleanupEntryKind.Folder) {
      const global = this.globalRules();
      if (global.inactive_after_days === null && global.settled_after_days === null)
        return 'settings changed since check';
      return this.folderProblem(candidate.dir, global.keep_when);
    }
    if (JSON.stringify(rules) !== JSON.stringify(candidate.rules)) return 'settings changed since check';
    if ((await headSha(candidate.dir)) !== candidate.head) return 'commit changed since check';
    if (await operationInProgress(candidate.dir)) return 'repository or branch changed';
    const branch = await checkedOutBranch(candidate.dir);
    if (branch !== null && candidate.branch !== null && branch !== candidate.branch)
      return 'repository or branch changed';
    const changes = await localChanges(candidate.dir, rules.keep_when);
    return changes.kept ? changes.reason : null;
  }

  /** Takes the worktree away through its Repo, or the folder; the branch and its commits stay. */
  private async remove(candidate: Candidate): Promise<void> {
    if (candidate.kind === CleanupEntryKind.Folder) {
      if (await holdsGitRepo(candidate.dir)) throw new Error('contains a git repository');
      await rm(candidate.dir, { recursive: true, force: true });
      return;
    }
    const repo = candidate.repo;
    if (repo === null) throw new Error('Repo is unavailable');
    const sessionId = candidate.session?.id ?? candidate.deleted?.sessionId ?? null;
    if (sessionId !== null) await this.workspace.layoutRemove(repo.id, sessionId, candidate.dir, candidate.branch);
    // Renamed aside first: a removal cut short leaves a hidden folder for the next sweep, not a half-deleted worktree.
    const aside = await moveAside(candidate.dir);
    if (aside === null) {
      await gitRead(repo.path, [
        'worktree',
        'remove',
        ...(candidate.rules.keep_when === KeepWhen.TrackedChanges ? ['--force'] : []),
        candidate.dir,
      ]);
    } else {
      await gitRead(repo.path, ['worktree', 'prune']).catch(() => undefined);
      await rm(aside, { recursive: true, force: true });
    }
    await gitRead(repo.path, ['worktree', 'prune']).catch(() => undefined);
    if (candidate.deleted !== null) {
      this.store.write((tx) =>
        tx.delete(deletedSessionWorktrees).where(eq(deletedSessionWorktrees.path, candidate.dir)).run(),
      );
    }
  }

  /** Folders under the managed roots that no Session uses, an hour old or more: listed, never removed. */
  private async orphans(now: number, held: Set<string>): Promise<CleanupEntry[]> {
    const deleted = new Set(
      this.store.db
        .select({ path: deletedSessionWorktrees.path })
        .from(deletedSessionWorktrees)
        .all()
        .map((row) => row.path),
    );
    const found: CleanupEntry[] = [];
    const deadline = Date.now() + ORPHAN_SIZE_BUDGET_MS;
    for (const [folder, kind] of [
      ['session-worktrees', CleanupEntryKind.Worktree],
      ['anonymous', CleanupEntryKind.Folder],
    ] as const) {
      const root = path.join(this.dataDir, folder);
      for (const name of await readdir(root).catch(() => [])) {
        const dir = path.join(root, name);
        if (held.has(name) || deleted.has(dir)) continue;
        const info = await lstat(dir).catch(() => null);
        if (info === null || !info.isDirectory() || now - info.mtimeMs < ORPHAN_AGE_MS) continue;
        const what = kind === CleanupEntryKind.Worktree ? 'worktree' : 'folder';
        const notGit = kind === CleanupEntryKind.Worktree && !(await isWorktreeFolder(dir));
        const size = Date.now() < deadline ? await folderSize(dir) : null;
        found.push({
          kind,
          outcome: CleanupOutcome.Kept,
          reason: `No Session uses this ${what}${notGit ? ", and it isn't a git worktree" : ''}`,
          path: dir,
          repo_id: null,
          repo_name: null,
          session_id: null,
          session_title: null,
          branch: null,
          bytes: size?.bytes ?? null,
          files: size?.files ?? null,
        });
      }
    }
    return found;
  }

  /** Rotated log and trace files older than the retention, by when they were last written. */
  private async oldLogs(now: number): Promise<CleanupEntry[]> {
    const days = this.logsAfterDays();
    if (days === null) return [];
    const cutoff = now - days * DAY_MS;
    const found: CleanupEntry[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const target = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          await walk(target);
          continue;
        }
        if (!entry.isFile() || !ROTATED.test(entry.name)) continue;
        const info = await stat(target).catch(() => null);
        if (info === null || info.mtimeMs >= cutoff) continue;
        // The retention may have changed while the walk ran.
        if (this.logsAfterDays() === null) return;
        const removed = await rm(target, { force: true }).then(
          () => true,
          () => false,
        );
        found.push({
          kind: CleanupEntryKind.Logs,
          outcome: removed ? CleanupOutcome.Removed : CleanupOutcome.Failed,
          reason: removed ? `older than ${plural(days, 'day')}` : 'could not remove it',
          path: target,
          repo_id: null,
          repo_name: null,
          session_id: null,
          session_title: null,
          branch: null,
          bytes: removed ? info.size : null,
          files: removed ? 1 : null,
        });
      }
    };
    for (const folder of ['traces', 'logs']) await walk(path.join(this.dataDir, folder));
    return found;
  }

  /**
   * Browser panel folders (`browser/<session id>`) last written before the retention, newest file first. A folder
   * Chromium holds open (its `SingletonLock`) is in use and stays.
   */
  private async oldBrowserData(now: number, allSessions: SessionRow[]): Promise<CleanupEntry[]> {
    const days = this.browserAfterDays();
    if (days === null) return [];
    const cutoff = now - days * DAY_MS;
    const root = path.join(this.dataDir, 'browser');
    const titles = new Map(allSessions.map((row) => [row.id, row]));
    const found: CleanupEntry[] = [];
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const names = await readdir(dir).catch(() => [] as string[]);
      if (names.includes('SingletonLock')) continue;
      let newest = (await stat(dir).catch(() => null))?.mtimeMs ?? 0;
      for (const name of names) {
        const info = await lstat(path.join(dir, name)).catch(() => null);
        if (info && info.mtimeMs > newest) newest = info.mtimeMs;
      }
      if (newest >= cutoff) continue;
      const size = await folderSize(dir);
      const removed = await rm(dir, { recursive: true, force: true }).then(
        () => true,
        () => false,
      );
      const session = titles.get(entry.name);
      found.push({
        kind: CleanupEntryKind.Browser,
        outcome: removed ? CleanupOutcome.Removed : CleanupOutcome.Failed,
        reason: removed ? `browser data unused for over ${plural(days, 'day')}` : 'could not remove it',
        path: dir,
        repo_id: session?.repoId ?? null,
        repo_name: null,
        session_id: session ? session.id : null,
        session_title: session?.title ?? null,
        branch: null,
        bytes: removed ? (size?.bytes ?? null) : null,
        files: removed ? (size?.files ?? null) : null,
      });
    }
    return found;
  }
}
