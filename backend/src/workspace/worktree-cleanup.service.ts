import { existsSync } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type CleanedWorktrees,
  ErrorCode,
  PrState,
  STORAGE_CLEANUP_SETTING,
  storageCleanupSettingSchema,
  type WorktreeEntry,
} from '@ops-console/shared';
import { isNull } from 'drizzle-orm';
import { RunRegistry } from '../agent/runs';
import { DATA_DIR } from '../common/data-dir';
import { diskUse } from '../common/disk-use';
import { ApiError } from '../common/errors';
import { procCwd } from '../common/listeners';
import { repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { output } from '../processes/command';
import { parseCwds } from '../processes/local-servers';
import { isAlive, signal, waitUntil } from '../processes/process-tree';
import { GIT, Git, GitFailed } from '../repos/git';
import { SettingsService } from '../settings/settings.service';
import { GIT_HOSTS, type GitHosts } from './git-host';
import { type WorktreeFacts, type WorktreeRules, worktreeVerdict } from './worktree-verdict';

/** Claude Code's folder for a subagent started with `isolation: "worktree"`. */
const SUBAGENT = /^agent-[^/\\]+$/;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STOP_GRACE_MS = 5_000;

/** What Clean up now applies, whatever the setting says. */
const NOW_RULES: WorktreeRules = { unchanged: true, merged: true, afterDays: null };

type RepoRow = typeof repos.$inferSelect;
type Found = {
  repo: RepoRow;
  path: string;
  /** The folder with links resolved, as `lsof` and run folders name it. */
  real: string;
  kind: WorktreeEntry['kind'];
  head: string;
  branch: string | null;
  /** The Session the worktree is, or sits in; null for one in a Repo's own folder. */
  sessionId: string | null;
};
type Judged = { found: Found; entry: WorktreeEntry };

const inside = (child: string, folder: string) => child === folder || child.startsWith(folder + path.sep);

/**
 * Finds Session and Subagent worktrees through each Repo's `git worktree list`, and removes the ones nothing needs by
 * the worktree rules. Removal is `git worktree remove` without force: the branch and its commits stay.
 */
@Injectable()
export class WorktreeCleanup {
  private readonly logger = new Logger('worktree-cleanup');

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(GIT_HOSTS) private readonly hosts: GitHosts,
  ) {}

  /** Storage cleanup's pass: the rules that are on, and no worktree read when none is. */
  async sweep(): Promise<void> {
    const setting = this.settings.get(STORAGE_CLEANUP_SETTING, storageCleanupSettingSchema);
    const rules: WorktreeRules = {
      unchanged: setting.worktree_unchanged,
      merged: setting.worktree_on_merge,
      afterDays: setting.worktree_after_days,
    };
    if (!rules.unchanged && !rules.merged && rules.afterDays === null) return;
    const result = await this.apply(rules);
    if (result.removed > 0) this.logger.log(`removed ${result.removed} worktrees`);
  }

  /** What Clean up now would do with each worktree, removals first. */
  async list(): Promise<WorktreeEntry[]> {
    const entries = (await this.judge(NOW_RULES)).map(({ entry }) => entry);
    for (const entry of entries) if (entry.action === 'remove') entry.bytes = await diskUse(entry.path);
    return entries.sort((a, b) => (a.action === b.action ? 0 : a.action === 'remove' ? -1 : 1));
  }

  /** Clean up now: Unchanged and Merged, read fresh. */
  clean(): Promise<CleanedWorktrees> {
    return this.apply(NOW_RULES);
  }

  /** The `du` bytes of the Subagent worktrees in Repo folders; those inside a Session worktree count with it. */
  async subagentBytes(): Promise<number> {
    let total = 0;
    for (const one of await this.find()) {
      if (one.kind === 'subagent' && one.sessionId === null) total += await diskUse(one.path);
    }
    return total;
  }

  /** Stops the processes working inside a listed worktree: TERM, then KILL for one still there after the grace. */
  async stopProcesses(target: string): Promise<number> {
    const found = (await this.find()).find((one) => one.path === target || one.real === target);
    if (!found) throw new ApiError(400, ErrorCode.ValidationFailed, 'not a Session or Subagent worktree of a Repo');
    const pids = (await this.processes()).get(found.real) ?? [];
    for (const pid of pids) signal(pid, 'SIGTERM');
    if (!(await waitUntil(() => !pids.some(isAlive), STOP_GRACE_MS))) {
      for (const pid of pids.filter(isAlive)) signal(pid, 'SIGKILL');
    }
    return pids.length;
  }

  private async apply(rules: WorktreeRules): Promise<CleanedWorktrees> {
    let removed = 0;
    let freed = 0;
    const kept: WorktreeEntry[] = [];
    // Deepest first, so a worktree inside another goes before the one holding it.
    const judged = (await this.judge(rules)).sort((a, b) => b.found.real.length - a.found.real.length);
    for (const { found, entry } of judged) {
      if (entry.action === 'keep') {
        kept.push(entry);
        continue;
      }
      const bytes = await diskUse(found.path);
      try {
        await this.git.removeCleanWorktree(found.repo.path, found.path);
        removed++;
        freed += bytes;
      } catch (error) {
        if (!(error instanceof GitFailed)) throw error;
        kept.push({ ...entry, action: 'keep', reason: 'git_refused', bytes: null, detail: error.message });
      }
    }
    return { removed, freed_bytes: freed, kept };
  }

  /** Every Session and Subagent worktree the Repos list. A Repo whose folder is gone lists none. */
  private async find(): Promise<Found[]> {
    const sessionRoot = await realpath(path.join(this.dataDir, 'session-worktrees')).catch(() =>
      path.join(this.dataDir, 'session-worktrees'),
    );
    const sessionOf = (dir: string) =>
      path.dirname(dir) === sessionRoot && SESSION_ID.test(path.basename(dir)) ? path.basename(dir) : null;
    const found: Found[] = [];
    for (const repo of this.store.db.select().from(repos).where(isNull(repos.removedAt)).all()) {
      if (!existsSync(repo.path)) continue;
      const listed = await this.git.worktrees(repo.path).catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        throw new ApiError(502, ErrorCode.UpstreamFailed, `git worktree list failed in ${repo.name}: ${reason}`);
      });
      const repoReal = await realpath(repo.path).catch(() => repo.path);
      for (const one of listed) {
        const real = await realpath(one.path).catch(() => one.path);
        const base = { repo, path: one.path, real, head: one.head, branch: one.branch };
        const session = sessionOf(real);
        if (session !== null) {
          found.push({ ...base, kind: 'session', sessionId: session });
          continue;
        }
        const parent = path.dirname(real);
        if (
          !SUBAGENT.test(path.basename(real)) ||
          path.basename(parent) !== 'worktrees' ||
          path.basename(path.dirname(parent)) !== '.claude'
        ) {
          continue;
        }
        const holder = path.dirname(path.dirname(parent));
        const inSession = sessionOf(holder);
        if (holder === repoReal || inSession !== null) found.push({ ...base, kind: 'subagent', sessionId: inSession });
      }
    }
    return found;
  }

  /**
   * The processes working in each folder, a process counting for every folder its working folder is inside. Windows
   * has no `lsof`, so none is found there. Throws when they cannot be read: a failed read is not a folder nobody uses.
   */
  private async processes(): Promise<Map<string, number[]>> {
    const byFolder = new Map<string, number[]>();
    if (process.platform === 'win32') return byFolder;
    let cwds: Map<number, string>;
    try {
      cwds = process.platform === 'linux' ? await linuxCwds() : parseCwds(await output('lsof', ['-d', 'cwd', '-Fpn']));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ApiError(502, ErrorCode.UpstreamFailed, `could not read which processes use the worktrees: ${reason}`);
    }
    for (const [pid, cwd] of cwds) {
      if (pid === process.pid || cwd === '') continue;
      for (let dir = cwd; ; dir = path.dirname(dir)) {
        byFolder.set(dir, [...(byFolder.get(dir) ?? []), pid]);
        if (path.dirname(dir) === dir) break;
      }
    }
    return byFolder;
  }

  private async judge(rules: WorktreeRules): Promise<Judged[]> {
    const found = await this.find();
    if (found.length === 0) return [];
    const now = Date.now();
    const busy = await this.processes();
    const live = new Set(
      this.store.db
        .select({ id: sessions.id })
        .from(sessions)
        .all()
        .map((row) => row.id),
    );
    // A run in a Repo's own folder holds the Subagent worktrees inside it too.
    const runDirs = await Promise.all(
      this.runs.sessionIds().map((id) => {
        const dir = this.runs.get(id)?.workingDir ?? '';
        return realpath(dir).catch(() => dir);
      }),
    );
    const mergedHeads = new Map<string, Set<string> | null>();
    const judged: Judged[] = [];
    for (const one of found) {
      const status = await this.git.status(one.path).catch(() => null);
      const inProduction = await this.git.isAncestor(
        one.repo.path,
        one.head,
        `refs/remotes/origin/${one.repo.defaultBranch}`,
      );
      const facts: WorktreeFacts = {
        sessionExists: one.kind === 'session' && one.sessionId !== null && live.has(one.sessionId),
        runGoing: runDirs.some((dir) => dir !== '' && inside(one.real, dir)),
        // A status git cannot read is not a clean tree.
        dirty: status === null || status.dirty,
        processes: busy.get(one.real)?.length ?? 0,
        uniqueCommits: one.branch === null && !inProduction && !(await this.git.branchHolds(one.repo.path, one.head)),
        inProduction,
        merged: false,
        changedAt: await this.git.changedAt(one.path),
      };
      let verdict = worktreeVerdict(facts, rules, now);
      // The host is asked only for a worktree that Merged alone could still remove.
      if (rules.merged && one.branch !== null && verdict.action === 'keep' && verdict.reason === 'rule_unmet') {
        const heads = await this.mergedHeads(one.repo, mergedHeads);
        facts.merged = heads === null ? null : heads.has(`${one.branch}\n${one.head}`);
        verdict = worktreeVerdict(facts, rules, now);
      }
      judged.push({
        found: one,
        entry: {
          // Git names a Windows worktree with forward slashes; the resolved path matches the machine's own form.
          path: one.real,
          kind: one.kind,
          repo_id: one.repo.id,
          branch: one.branch,
          action: verdict.action,
          reason: verdict.reason,
          processes: facts.processes,
          bytes: null,
          detail: null,
        },
      });
    }
    // Git removes a worktree with every folder inside it, a kept worktree's too when `.claude` is ignored.
    for (const outer of judged) {
      if (outer.entry.action !== 'remove') continue;
      const holds = judged.some(
        (other) => other !== outer && other.entry.action === 'keep' && inside(other.found.real, outer.found.real),
      );
      if (holds) outer.entry = { ...outer.entry, action: 'keep', reason: 'holds_kept_worktree' };
    }
    return judged;
  }

  /** The branch and head commit of each recent merged pull request, read once per Repo; null when the host did not answer. */
  private async mergedHeads(repo: RepoRow, read: Map<string, Set<string> | null>): Promise<Set<string> | null> {
    if (read.has(repo.id)) return read.get(repo.id) ?? null;
    let heads: Set<string> | null = null;
    if (repo.remoteSlug !== null && this.hosts.supports(repo.host)) {
      const merged = await this.hosts
        .for(repo.host)
        .list(repo.remoteSlug, PrState.Merged)
        .catch(() => null);
      heads = merged === null ? null : new Set(merged.map((pr) => `${pr.branch}\n${pr.head_sha}`));
    }
    read.set(repo.id, heads);
    return heads;
  }
}

/** Each Linux process's working folder, from `/proc`; one that is gone or another user's reads as empty. */
async function linuxCwds(): Promise<Map<number, string>> {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name)).map(Number);
  return new Map(await Promise.all(pids.map(async (pid) => [pid, await procCwd(pid)] as const)));
}
