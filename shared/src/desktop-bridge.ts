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

/** Cmd+Shift+Option+S on macOS, Ctrl+Shift+Alt+S elsewhere: Electron's accelerator for the SnapShot shortcut. */
export const SNAPSHOT_ACCELERATOR = 'CommandOrControl+Shift+Alt+S';
/** The file a SnapShot's window text goes into, beside its image. */
export const SNAPSHOT_TEXT_NAME = 'snapshot-text.txt';
/** A SnapShot's window text is cut at this many characters. */
export const SNAPSHOT_TEXT_LIMIT = 200_000;

/** Settings › General › SnapShot as the Desktop app keeps it. */
export type SnapShotSettings = {
  enabled: boolean;
  /** The shortcut as the OS writes it, such as `Cmd+Shift+Option+S`. */
  shortcut: string;
  /** False when the switch is on but another app owns the shortcut. */
  registered: boolean;
};

/** What a SnapShot gives the page: the capture, a permission it lacks (macOS), or why it could not run. */
export type SnapShotEvent =
  /** `image` is a PNG in base64; `text` the window's accessibility text, or null where none was read. */
  | { kind: 'captured'; image: string; text: string | null }
  /** macOS lacks Screen Recording or Accessibility; the page draws its dialog. */
  | { kind: 'permission'; screen: boolean; accessibility: boolean }
  | { kind: 'failed'; message: string };

/** The System Settings pane a SnapShot permission lives in, on macOS. */
export type SnapShotPermission = 'screen' | 'accessibility';

/** The facts of a right click the Desktop app hands the page, which draws the text-field menu from them. */
export type TextMenuFacts = {
  /** Where the click was, in the window's CSS pixels. */
  x: number;
  y: number;
  /** The click was in a text field. */
  editable: boolean;
  /** The misspelled word under the click, or empty. */
  misspelled: string;
  /** Up to five suggestions for `misspelled`. */
  suggestions: string[];
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
  /** The link under a click outside a field, or empty. */
  link: string;
  /** Text selected outside a field. */
  selection: string;
};

/** What the page asks the window to do from the text-field menu. */
export type TextMenuAction =
  | { action: 'replace'; word: string }
  | { action: 'learn'; word: string }
  | { action: 'cut' | 'copy' | 'paste' | 'selectAll' }
  | { action: 'copyLink'; url: string };
