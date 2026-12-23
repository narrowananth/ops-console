import { z } from 'zod';

/** Storage cleanup: the hourly sweep that removes old rotated logs and unused browser panel data by their retention. */

/** A day count from 1, or null for off. */
const afterDays = z.number().int().min(1).max(3650).nullable();

/** `PATCH /settings` key `storage_cleanup`: retention of rotated logs and browser panel data. */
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

/** `DELETE /sessions/:id?worktree=`: take the worktree with the Session, or leave it on disk. */
export const deleteSessionQuerySchema = z.object({ worktree: z.enum(['remove', 'keep']).optional() });
export type DeleteSessionQuery = z.infer<typeof deleteSessionQuerySchema>;
