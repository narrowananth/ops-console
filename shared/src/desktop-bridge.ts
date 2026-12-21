import type { ReleaseChannel } from './release-channels';

/**
 * What the Desktop app tells a console page about its own updates (`window.opsConsoleDesktop.updates`). A browser tab
 * has none, and Update everything lists the Desktop app as skipped there.
 */
export type DesktopUpdateStatus =
  /** This copy cannot update itself: `blocker` says why (a dev run, an unsigned Mac build, the Managed policy…). */
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'up_to_date'
  /** A newer build of the track is out; the background download starts by itself. */
  | 'available'
  | 'downloading'
  /** Downloaded and ready: installs on Restart. */
  | 'downloaded'
  | 'error';

export type DesktopUpdateState = {
  /** The Desktop app's own version. */
  version: string;
  channel: ReleaseChannel;
  status: DesktopUpdateStatus;
  /** The newer version found, downloading or downloaded. */
  available_version: string | null;
  /** Download progress, 0 to 100 in steps of 10, while downloading. */
  progress: number | null;
  /** Why this copy cannot update itself; null when it can. */
  blocker: string | null;
  /** The last check's, download's or install's error. */
  error: string | null;
  /** Which step `error` comes from. */
  error_context: 'check' | 'download' | 'install' | null;
  /** The Managed policy's line, when it restricts updates. */
  managed: string | null;
  /** False when the Managed policy keeps this machine on Stable. */
  allow_nightly: boolean;
  /** An install that did not take: the app is still on the version it left, five minutes after it restarted. */
  not_applied_version: string | null;
  /** The release notes of `available_version`, Markdown, when the feed carries them. */
  release_notes: string | null;
};

/** The `ops-console` command on PATH, as Settings › About › ops-console command shows it. */
export type DesktopCliState = {
  /** Where the installed console's command lives; null with no console installed. */
  command: string | null;
  /** The link the Desktop app made in a folder of the user's own (`~/.local/bin`); null when it made none. */
  link: string | null;
  /** Whether a terminal opened now finds this `ops-console` first. */
  on_path: boolean;
  /** Another `ops-console` a terminal finds first; the app leaves it in place. */
  shadowed_by: string | null;
  /** The shell profile Add to PATH writes to, and whether its line is in already; null where it cannot. */
  path_setup: { file: string; added: boolean } | null;
  /** Why the last action could not finish; null when it did. */
  problem: string | null;
};

/** Where a Custom frontend comes from: a development server this device trusted, or a build folder. */
export type DesktopFrontendSource = { kind: 'server'; url: string } | { kind: 'folder'; path: string };

/** The frontend the Desktop app's main window shows: the daemon's own, or a Custom frontend. */
export type DesktopFrontendState = {
  /** In use now. */
  active: { kind: 'bundled' } | DesktopFrontendSource;
  /** Saved on this device, which may differ from `active` while the saved source is missing. */
  saved: DesktopFrontendSource | null;
};
