import { z } from 'zod';

/** Where the console keeps what it saves on this Mac, as the Privacy tab counts it. */
export const STORAGE_KINDS = [
  'database',
  'session_worktrees',
  'transcripts',
  'attachments',
  'anonymous',
  'outputs',
  'browser',
  'packages',
] as const;

export type StorageKind = (typeof STORAGE_KINDS)[number];

export const storageItemSchema = z.object({
  id: z.enum(STORAGE_KINDS),
  label: z.string(),
  bytes: z.number().int().nonnegative(),
  /** Of those bytes, what belongs to no Session any more; null where a folder is not kept per Session. */
  leftover_bytes: z.number().int().nonnegative().nullable(),
});

export type StorageItem = z.infer<typeof storageItemSchema>;

export const storageReportSchema = z.object({
  items: z.array(storageItemSchema),
  total_bytes: z.number().int().nonnegative(),
  /** Sessions the console holds, and how many have a run going now. */
  sessions: z.object({ total: z.number().int(), running: z.number().int() }),
  /** Monitor Alerts that are resolved and still hold their sample log lines. */
  alerts: z.object({ resolved_with_samples: z.number().int(), resolved_sample_bytes: z.number().int() }),
});

export type StorageReport = z.infer<typeof storageReportSchema>;

/** `ended` deletes the Sessions with no run going; `all` stops the runs that are going first and deletes every Session. */
export const deleteSessionsSchema = z.object({ scope: z.enum(['ended', 'all']) });

export type DeleteSessions = z.infer<typeof deleteSessionsSchema>;

export const deletedSessionsSchema = z.object({
  deleted: z.number().int(),
  /** Sessions whose run would not stop in time, left as they were. */
  skipped: z.number().int(),
  freed_bytes: z.number().int(),
});

export type DeletedSessions = z.infer<typeof deletedSessionsSchema>;

export const cleanedLeftoversSchema = z.object({ folders: z.number().int(), freed_bytes: z.number().int() });

export type CleanedLeftovers = z.infer<typeof cleanedLeftoversSchema>;

/** Clears the sample log lines of resolved Alerts last seen more than `older_than_days` days ago; 0 is every resolved Alert. */
export const compactMonitorSchema = z.object({ older_than_days: z.number().int().min(0).max(365) });

export type CompactMonitor = z.infer<typeof compactMonitorSchema>;

export const compactedMonitorSchema = z.object({ alerts: z.number().int(), freed_bytes: z.number().int() });

export type CompactedMonitor = z.infer<typeof compactedMonitorSchema>;

/** The `privacy` setting: what the console cleans up by itself, once a day. Null is off, which it is until the operator turns it on. */
export const PRIVACY_SETTING = 'privacy';

const afterDays = z.number().int().min(1).max(365).nullable();

export const privacySettingSchema = z.object({
  delete_ended_sessions_after_days: afterDays,
  clear_resolved_alert_samples_after_days: afterDays,
});

export type PrivacySetting = z.infer<typeof privacySettingSchema>;

export const PRIVACY_SETTING_DEFAULT: PrivacySetting = {
  delete_ended_sessions_after_days: null,
  clear_resolved_alert_samples_after_days: null,
};
