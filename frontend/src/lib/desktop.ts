import type {
  DesktopCliState,
  DesktopFrontendState,
  DesktopUpdateState,
  ReleaseChannel,
  SnapShotEvent,
  SnapShotPermission,
  SnapShotSettings,
  TextMenuAction,
  TextMenuFacts,
} from '@ops-console/shared';

/**
 * What the desktop app adds to a console page: `window.opsConsoleDesktop`. A browser tab has none. Parts after `signIn`
 * came with later Desktop app versions: a page checks each before it uses it, since an older app lacks them.
 */
export type DesktopBridge = {
  /** Calls `listener` with each console page the app asks this window to show; returns the way to stop. */
  onOpen: (listener: (path: string) => void) => () => void;
  /** The page lost its session token: the app loads it again with the daemon's current one. */
  signIn: () => void;
  /**
   * Calls `listener` with each web page (`http:`, `https:`, `file:`) the OS handed the app as the default browser;
   * returns the way to stop. Main window only.
   */
  onWebLink?: (listener: (url: string) => void) => () => void;
  /** The Desktop app's own updates. */
  updates?: {
    state: () => Promise<DesktopUpdateState>;
    onState: (listener: (state: DesktopUpdateState) => void) => () => void;
    check: () => Promise<DesktopUpdateState>;
    /** Downloads the available update; resolves once downloaded or failed. */
    download: () => Promise<DesktopUpdateState>;
    /** Quits and installs the downloaded update; the app opens again on it. */
    install: () => void;
    /** Moves the Desktop app to `channel` and checks it at once; a build of the other track may be older. */
    setChannel: (channel: ReleaseChannel) => Promise<DesktopUpdateState>;
  };
  /** Settings › About › ops-console command: its link, Remove, and Add to PATH. */
  cli?: {
    state: () => Promise<DesktopCliState>;
    install: () => Promise<DesktopCliState>;
    remove: () => Promise<DesktopCliState>;
    addToPath: () => Promise<DesktopCliState>;
  };
  /** The Custom frontend this window shows, the way back to the daemon's own, and the picker. */
  frontend?: {
    state: () => Promise<DesktopFrontendState>;
    restoreBundled: () => void;
    choose: () => void;
  };
  /** Brings the app window this page opened under `name` (a Session window) to the front. */
  revealWindow?: (name: string) => void;
  /** Stops and starts the daemon through the installed command, as Restart the Daemon in the app's menu. */
  restartDaemon?: () => Promise<void>;
  /**
   * The count of Sessions with an unread notification: the dock badge on macOS and Linux, the taskbar overlay (`image`, a
   * PNG data URL) on Windows. The app clears it when one of its windows takes focus.
   */
  setNotificationBadge?: (badge: { count: number; image: string | null }) => Promise<void>;
  /** Calls `listener` when the app cleared the badge; returns the way to stop. */
  onNotificationBadgeClear?: (listener: () => void) => () => void;
  /**
   * The OS whose window buttons sit on this page's top rows, in the main window of a Desktop app with no title bar;
   * absent otherwise.
   */
  windowBar?: 'darwin' | 'win32' | 'linux';
  /** The page's theme, so the window buttons on it match. */
  setWindowBarTheme?: (theme: 'light' | 'dark') => void;
  /**
   * Calls `listener` with whether the main window is in full screen, where macOS hides the traffic lights: once at the
   * start and again each time that changes; returns the way to stop.
   */
  onFullScreen?: (listener: (on: boolean) => void) => () => void;
  /** The OS's interface languages and regional locale; `navigator.languages` in the app is pinned to its own. */
  systemLocales?: () => unknown;
  /** Settings › General › SnapShot, a take from the page, System Settings at a permission, and each SnapShot's result. */
  snapshot?: {
    state: () => Promise<SnapShotSettings>;
    setEnabled: (enabled: boolean) => Promise<SnapShotSettings>;
    /** Takes one now; `withText` false is Take without text. */
    take: (withText: boolean) => Promise<SnapShotSettings>;
    openSettings: (pane: SnapShotPermission) => Promise<SnapShotSettings>;
    onEvent: (listener: (event: SnapShotEvent) => void) => () => void;
  };
  /** Calls `listener` with the facts of each right click the page left to the app; returns the way to stop. */
  onTextMenu?: (listener: (facts: TextMenuFacts) => void) => () => void;
  /** Runs what the operator picked in the text-field menu, on this page. */
  textMenuAction?: (action: TextMenuAction) => void;
  /** Starts the OS drag of the file at this absolute path, from a dragstart. */
  dragOut?: (file: string) => void;
  /** The console's interface language: the app's menus, dialogs and spelling follow it. */
  setLanguage?: (locale: string) => void;
};

/** The desktop app's bridge, or `null` in a browser. */
export function desktopBridge(): DesktopBridge | null {
  const bridge: unknown = (window as { opsConsoleDesktop?: unknown }).opsConsoleDesktop;
  if (typeof bridge !== 'object' || bridge === null) return null;
  const { onOpen, signIn } = bridge as Record<string, unknown>;
  if (typeof onOpen !== 'function' || typeof signIn !== 'function') return null;
  return bridge as DesktopBridge;
}

/** What a Session's own window sends the window that opened it, to show a page there. */
const OPEN_MESSAGE = 'ops-console.open';

/** A console page's path: one this console serves, never another origin. */
export function isPagePath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\');
}

export function openMessage(path: string) {
  return { type: OPEN_MESSAGE, path };
}

/** The page a message from another window of this console asks for, or `null`. */
export function pageFromMessage(event: MessageEvent): string | null {
  if (event.origin !== window.location.origin) return null;
  const data: unknown = event.data;
  if (typeof data !== 'object' || data === null) return null;
  const { type, path } = data as Record<string, unknown>;
  return type === OPEN_MESSAGE && isPagePath(path) ? path : null;
}
