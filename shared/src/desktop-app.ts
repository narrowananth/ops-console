import { z } from 'zod';
import type { DesktopUpdateState } from './desktop-bridge';
import { ReleaseChannel } from './release-channels';

/** What another device may ask the Desktop app on the console's machine to do about its own update. */
export enum DesktopAppAction {
  Check = 'check',
  Download = 'download',
  Install = 'install',
}

/** The Desktop app reports in this often; the daemon treats it as gone after `DESKTOP_APP_GONE_MS` without a report. */
export const DESKTOP_APP_REPORT_MS = 5_000;
export const DESKTOP_APP_GONE_MS = 15_000;

export const desktopUpdateStateSchema = z.object({
  version: z.string().max(100),
  channel: z.enum(ReleaseChannel),
  status: z.enum(['disabled', 'idle', 'checking', 'up_to_date', 'available', 'downloading', 'downloaded', 'error']),
  available_version: z.string().max(100).nullable(),
  progress: z.number().nullable(),
  blocker: z.string().max(2000).nullable(),
  error: z.string().max(2000).nullable(),
  error_context: z.enum(['check', 'download', 'install']).nullable(),
  managed: z.string().max(2000).nullable(),
  allow_nightly: z.boolean(),
  not_applied_version: z.string().max(100).nullable(),
  release_notes: z.string().max(100_000).nullable(),
}) satisfies z.ZodType<DesktopUpdateState>;

/** The Desktop app on the console's machine as other clients see it; null data when none reported lately. */
export const desktopAppSchema = z.object({ state: desktopUpdateStateSchema, seen_at: z.string() });
export type DesktopApp = z.infer<typeof desktopAppSchema>;

/** The Desktop app's report; the answer names what was asked of it since the last one. */
export const desktopAppReportSchema = z.object({ state: desktopUpdateStateSchema });
export const desktopAppRequestsSchema = z.object({ actions: z.array(z.enum(DesktopAppAction)) });
export type DesktopAppRequests = z.infer<typeof desktopAppRequestsSchema>;

export const requestDesktopAppActionSchema = z.object({ action: z.enum(DesktopAppAction) });
