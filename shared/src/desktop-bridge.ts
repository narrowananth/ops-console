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
  /** Downloaded and ready: installs on Restart, or when the app quits. */
  | 'downloaded'
  | 'error';

export type DesktopUpdateState = {
  /** The Desktop app's own version. */
  version: string;
  channel: ReleaseChannel;
  status: DesktopUpdateStatus;
  /** The newer version found, downloading or downloaded. */
  available_version: string | null;
  /** Download progress, 0 to 100, while downloading. */
  progress: number | null;
  /** Why this copy cannot update itself; null when it can. */
  blocker: string | null;
  /** The last check's or download's error. */
  error: string | null;
  /** The Managed policy's line, when it restricts updates. */
  managed: string | null;
  /** False when the Managed policy keeps this machine on Stable. */
  allow_nightly: boolean;
};

/** The `ops-console` command on PATH, as Settings › About › Add to PATH shows it. */
export type DesktopCliState = {
  /** Where the installed console's command lives; null with no console installed. */
  command: string | null;
  /** The link the Desktop app made in a folder on PATH; null when it made none. */
  link: string | null;
  /** Whether a terminal opened now finds `ops-console`. */
  on_path: boolean;
  /** Why Add to PATH cannot run, or what it did not finish. */
  problem: string | null;
};

/** The frontend the Desktop app's main window shows: the daemon's own, or a Custom frontend this device trusted. */
export type DesktopFrontendState = {
  /** In use now. */
  active: { kind: 'bundled' } | { kind: 'server'; url: string } | { kind: 'folder'; path: string };
  /** Saved on this device, which may differ from `active` while the saved source is missing. */
  saved: { kind: 'server'; url: string } | { kind: 'folder'; path: string } | null;
};
