import { z } from 'zod';

/**
 * Storage cleanup (docs/specs/worktree-cleanup.md): the sweep that removes Session worktrees and folders of Sessions
 * without a Repo by the Worktree cleanup rules, and old rotated logs by their own retention.
 */

/** What counts as local changes that keep a worktree. */
export enum KeepWhen {
  /** Tracked edits and untracked files; ignored files (`.env`, build output) go with the worktree. */
  UncommittedChanges = 'uncommitted_changes',
  /** Tracked edits only; untracked and ignored files go with the worktree. */
  TrackedChanges = 'tracked_changes',
  /** Everything `uncommitted_changes` keeps, and any ignored file or folder except `node_modules`. */
  AnyLocalFiles = 'any_local_files',
}

/** A day count from 1, or null for off. */
const afterDays = z.number().int().min(1).max(3650).nullable();
/** A day count from 0 (the next sweep), or null for off. */
const settledDays = z.number().int().min(0).max(3650).nullable();

/** The six rules, global or a Repo's own. Every rule off is no cleanup. */
export const worktreeCleanupRulesSchema = z.object({
  inactive_after_days: afterDays,
  settled_after_days: settledDays,
  on_merge: z.boolean(),
  on_delete: z.boolean(),
  unchanged: z.boolean(),
  keep_when: z.enum(KeepWhen),
});
export type WorktreeCleanupRules = z.infer<typeof worktreeCleanupRulesSchema>;

/** `PATCH /settings` key `worktree_cleanup`: the rules every Repo inherits. */
export const WORKTREE_CLEANUP_SETTING = 'worktree_cleanup';

export const WORKTREE_CLEANUP_DEFAULT: WorktreeCleanupRules = {
  inactive_after_days: null,
  settled_after_days: null,
  on_merge: false,
  on_delete: false,
  unchanged: false,
  keep_when: KeepWhen.UncommittedChanges,
};

/** A Repo's own choice: null inherits the global rules, `off` keeps its worktrees, `custom` uses its own rules. */
export const repoWorktreeCleanupSchema = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('off') }),
    z.object({ mode: z.literal('custom'), rules: worktreeCleanupRulesSchema }),
  ])
  .nullable();
export type RepoWorktreeCleanup = z.infer<typeof repoWorktreeCleanupSchema>;

/**
 * What `PATCH /repos/:id` takes for `worktree_cleanup`: `custom` may leave rules out, and the daemon fills them from the
 * Repo's current custom rules, then the global ones, so Custom starts as a copy of what the Repo used.
 */
export const repoWorktreeCleanupPatchSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('inherit') }),
  z.object({ mode: z.literal('off') }),
  z.object({ mode: z.literal('custom'), rules: worktreeCleanupRulesSchema.partial().default({}) }),
]);
export type RepoWorktreeCleanupPatch = z.infer<typeof repoWorktreeCleanupPatchSchema>;

/** The rules a Repo sweeps by. Off turns every rule off but keeps the global `keep_when`. */
export function resolveWorktreeCleanup(
  global: WorktreeCleanupRules,
  repo: RepoWorktreeCleanup | undefined,
): WorktreeCleanupRules {
  if (repo === null || repo === undefined) return global;
  if (repo.mode === 'off') return { ...WORKTREE_CLEANUP_DEFAULT, keep_when: global.keep_when };
  return repo.rules;
}

/** The choice a `PATCH` leaves on a Repo. */
export function applyRepoWorktreeCleanup(
  global: WorktreeCleanupRules,
  current: RepoWorktreeCleanup,
  patch: RepoWorktreeCleanupPatch,
): RepoWorktreeCleanup {
  if (patch.mode === 'inherit') return null;
  if (patch.mode === 'off') return { mode: 'off' };
  const base = current?.mode === 'custom' ? current.rules : global;
  return { mode: 'custom', rules: worktreeCleanupRulesSchema.parse({ ...base, ...patch.rules }) };
}

/** Whether any rule would remove something; with none on, a sweep reads no worktree. */
export function cleanupOn(rules: WorktreeCleanupRules): boolean {
  return (
    rules.inactive_after_days !== null ||
    rules.settled_after_days !== null ||
    rules.on_merge ||
    rules.on_delete ||
    rules.unchanged
  );
}

/** `PATCH /settings` key `storage_cleanup`: retention of what is not a worktree. */
export const STORAGE_CLEANUP_SETTING = 'storage_cleanup';

export const storageCleanupSettingSchema = z.object({
  /** Rotated log and trace files older than this many days go; null keeps them until rotation drops them. */
  logs_after_days: afterDays,
  /**
   * A Session's browser panel data (cookies, cache, local storage) unused this many days goes; its tabs open signed
   * out. Null keeps it until the Session goes.
   */
  browser_after_days: afterDays.default(null),
});
export type StorageCleanupSetting = z.infer<typeof storageCleanupSettingSchema>;

export const STORAGE_CLEANUP_DEFAULT: StorageCleanupSetting = { logs_after_days: null, browser_after_days: null };

export enum CleanupTrigger {
  Automatic = 'automatic',
  Manual = 'manual',
}

export enum CleanupEntryKind {
  /** A Session worktree. */
  Worktree = 'worktree',
  /** The folder of a Session without a Repo. */
  Folder = 'folder',
  /** Rotated log or trace files. */
  Logs = 'logs',
  /** A Session's browser panel data. */
  Browser = 'browser',
}

export enum CleanupOutcome {
  Removed = 'removed',
  Kept = 'kept',
  Failed = 'failed',
}

export const cleanupEntrySchema = z.object({
  kind: z.enum(CleanupEntryKind),
  outcome: z.enum(CleanupOutcome),
  /** Why, in words: the rule that removed it, what kept it, or git's first line of error with secrets masked. */
  reason: z.string(),
  path: z.string(),
  repo_id: z.string().nullable(),
  repo_name: z.string().nullable(),
  /** Null for an orphan: a folder no Session uses, listed and never removed. */
  session_id: z.string().nullable(),
  session_title: z.string().nullable(),
  branch: z.string().nullable(),
  bytes: z.number().int().nonnegative().nullable(),
  files: z.number().int().nonnegative().nullable(),
});
export type CleanupEntry = z.infer<typeof cleanupEntrySchema>;

export const cleanupReportSchema = z.object({
  trigger: z.enum(CleanupTrigger),
  started_at: z.string(),
  finished_at: z.string(),
  counts: z.object({ removed: z.number().int(), kept: z.number().int(), failed: z.number().int() }),
  freed_bytes: z.number().int().nonnegative(),
  /** Entries past `CLEANUP_REPORT_LIMIT`, counted and not listed. */
  omitted: z.number().int().nonnegative(),
  /** Failed first, then removed, then orphans, then the other kept. */
  entries: z.array(cleanupEntrySchema),
});
export type CleanupReport = z.infer<typeof cleanupReportSchema>;

export const CLEANUP_REPORT_LIMIT = 200;

/** `GET /storage-cleanup`: the last report of each trigger, null for one that never ran, and whether a sweep runs now. */
export const storageCleanupStateSchema = z.object({
  automatic: cleanupReportSchema.nullable(),
  manual: cleanupReportSchema.nullable(),
  running: z.boolean(),
});
export type StorageCleanupState = z.infer<typeof storageCleanupStateSchema>;

/** The report's order: failed, removed, orphans, other kept; within each, as found. Cut to `limit`. */
export function orderEntries(
  entries: CleanupEntry[],
  limit = CLEANUP_REPORT_LIMIT,
): { entries: CleanupEntry[]; omitted: number } {
  const rank = (entry: CleanupEntry) =>
    entry.outcome === CleanupOutcome.Failed
      ? 0
      : entry.outcome === CleanupOutcome.Removed
        ? 1
        : entry.session_id === null
          ? 2
          : 3;
  const sorted = entries
    .map((entry, at) => ({ entry, at }))
    .sort((a, b) => rank(a.entry) - rank(b.entry) || a.at - b.at);
  return { entries: sorted.slice(0, limit).map(({ entry }) => entry), omitted: Math.max(0, sorted.length - limit) };
}

/** `DELETE /sessions/:id?worktree=`: take the worktree with the Session, or leave it on disk. */
export const deleteSessionQuerySchema = z.object({ worktree: z.enum(['remove', 'keep']).optional() });
export type DeleteSessionQuery = z.infer<typeof deleteSessionQuerySchema>;
