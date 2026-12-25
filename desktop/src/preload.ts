import { contextBridge, ipcRenderer } from 'electron';
import {
  CLI_CHANNEL,
  DRAG_OUT_CHANNEL,
  FRONTEND_CHANNEL,
  FULL_SCREEN_CHANNEL,
  INSTALL_CHANNEL,
  INSTALL_PROGRESS_CHANNEL,
  LANGUAGE_CHANNEL,
  NOTIFICATION_BADGE_CHANNEL,
  OPEN_CHANNEL,
  PRIMARY_PASTE_CHANNEL,
  QUIT_HINT_CHANNEL,
  QUIT_MODE_GET_CHANNEL,
  QUIT_MODE_SET_CHANNEL,
  READY_CHANNEL,
  RESTART_DAEMON_CHANNEL,
  RETRY_CHANNEL,
  REVEAL_CHANNEL,
  SIGN_IN_CHANNEL,
  SNAPSHOT_CHANNEL,
  SNAPSHOT_EVENT_CHANNEL,
  SYSTEM_LOCALES_CHANNEL,
  TEXT_MENU_ACTION_CHANNEL,
  TEXT_MENU_CHANNEL,
  UPDATES_CHANNEL,
  UPDATES_STATE_CHANNEL,
  WEB_LINK_CHANNEL,
  WEB_LINK_READY_CHANNEL,
  WINDOW_BAR_THEME_CHANNEL,
} from './channels';
import { showQuitHint } from './quit-hint';
import { windowBarOf } from './window-frame';

/** Listens on `channel` for string payloads; returns the way to stop. */
function listen<T>(channel: string, accept: (value: unknown) => value is T, listener: (value: T) => void) {
  const handler = (_event: unknown, value: unknown) => {
    if (accept(value)) listener(value);
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * `window.opsConsoleDesktop`, the one thing a console page in the Desktop app has that a browser tab lacks. The page
 * never sees Node or Electron; the main process takes the calls only from the main window's own page.
 */
contextBridge.exposeInMainWorld('opsConsoleDesktop', {
  onOpen(listener: (path: string) => void): () => void {
    const stop = listen(OPEN_CHANNEL, isString, listener);
    ipcRenderer.send(READY_CHANNEL, true);
    return () => {
      stop();
      ipcRenderer.send(READY_CHANNEL, false);
    };
  },
  signIn(): void {
    ipcRenderer.send(SIGN_IN_CHANNEL);
  },
  retry(): void {
    ipcRenderer.send(RETRY_CHANNEL);
  },
  /** Installs the console from the status page; resolves with what the script printed when it failed. */
  install: () => ipcRenderer.invoke(INSTALL_CHANNEL),
  onInstallProgress: (listener: (progress: object) => void) => listen(INSTALL_PROGRESS_CHANNEL, isObject, listener),
  onWebLink(listener: (url: string) => void): () => void {
    const stop = listen(WEB_LINK_CHANNEL, isString, listener);
    ipcRenderer.send(WEB_LINK_READY_CHANNEL, true);
    return () => {
      stop();
      ipcRenderer.send(WEB_LINK_READY_CHANNEL, false);
    };
  },
  updates: {
    state: () => ipcRenderer.invoke(UPDATES_CHANNEL, 'state'),
    onState: (listener: (state: object) => void) => listen(UPDATES_STATE_CHANNEL, isObject, listener),
    check: () => ipcRenderer.invoke(UPDATES_CHANNEL, 'check'),
    download: () => ipcRenderer.invoke(UPDATES_CHANNEL, 'download'),
    install: () => void ipcRenderer.invoke(UPDATES_CHANNEL, 'install'),
    setChannel: (channel: string) => ipcRenderer.invoke(UPDATES_CHANNEL, 'channel', channel),
  },
  cli: {
    state: () => ipcRenderer.invoke(CLI_CHANNEL, 'state'),
    install: () => ipcRenderer.invoke(CLI_CHANNEL, 'install'),
    remove: () => ipcRenderer.invoke(CLI_CHANNEL, 'remove'),
    addToPath: () => ipcRenderer.invoke(CLI_CHANNEL, 'path'),
  },
  frontend: {
    state: () => ipcRenderer.invoke(FRONTEND_CHANNEL, 'state'),
    restoreBundled: () => void ipcRenderer.invoke(FRONTEND_CHANNEL, 'bundled'),
    choose: () => void ipcRenderer.invoke(FRONTEND_CHANNEL, 'choose'),
  },
  revealWindow(name: string): void {
    ipcRenderer.send(REVEAL_CHANNEL, name);
  },
  restartDaemon: () => ipcRenderer.invoke(RESTART_DAEMON_CHANNEL),
  /** Settings › General › Confirmations › Quit shortcut: `hold`, `double-press` or `direct`. */
  getQuitShortcut(): Promise<string> {
    return ipcRenderer.invoke(QUIT_MODE_GET_CHANNEL);
  },
  setQuitShortcut(mode: string): Promise<string> {
    return ipcRenderer.invoke(QUIT_MODE_SET_CHANNEL, mode);
  },
  /** The dock badge or taskbar overlay for Sessions with an unread notification. */
  setNotificationBadge(badge: { count: number; image: string | null }): Promise<void> {
    return ipcRenderer.invoke(NOTIFICATION_BADGE_CHANNEL, badge);
  },
  /** Calls `listener` when the app cleared the badge, as when one of its windows took focus. */
  onNotificationBadgeClear(listener: () => void): () => void {
    const handler = () => listener();
    ipcRenderer.on(NOTIFICATION_BADGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(NOTIFICATION_BADGE_CHANNEL, handler);
  },
  /** The main window draws its own title bar on this OS; absent in a window with the system's bar. */
  windowBar: windowBarOf(process.argv) ?? undefined,
  /** The page's theme, so the window buttons on its bar match it. */
  setWindowBarTheme(theme: 'light' | 'dark'): void {
    ipcRenderer.send(WINDOW_BAR_THEME_CHANNEL, theme);
  },
  /** Calls `listener` with whether the main window is in full screen: once now, and again each time that changes. */
  onFullScreen(listener: (on: boolean) => void): () => void {
    const stop = listen(FULL_SCREEN_CHANNEL, isBoolean, listener);
    ipcRenderer.send(FULL_SCREEN_CHANNEL);
    return stop;
  },
  /** The OS's interface languages, most preferred first, and its regional locale for dates and times. */
  systemLocales(): unknown {
    return ipcRenderer.sendSync(SYSTEM_LOCALES_CHANNEL);
  },
  /** Settings › General › SnapShot, a take from the page (Take without text), and System Settings at a permission. */
  snapshot: {
    state: () => ipcRenderer.invoke(SNAPSHOT_CHANNEL, 'state'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke(SNAPSHOT_CHANNEL, 'enable', enabled),
    take: (withText: boolean) => ipcRenderer.invoke(SNAPSHOT_CHANNEL, 'take', withText),
    openSettings: (pane: string) => ipcRenderer.invoke(SNAPSHOT_CHANNEL, 'settings', pane),
    onEvent: (listener: (event: object) => void) => listen(SNAPSHOT_EVENT_CHANNEL, isObject, listener),
  },
  /** The facts of a right click the page draws the text-field menu from, and the action it picked. */
  onTextMenu: (listener: (facts: object) => void) => listen(TEXT_MENU_CHANNEL, isObject, listener),
  textMenuAction(action: object): void {
    ipcRenderer.send(TEXT_MENU_ACTION_CHANNEL, action);
  },
  /** Starts the OS drag of a file on disk, from a file row's dragstart. */
  dragOut(file: string): void {
    ipcRenderer.send(DRAG_OUT_CHANNEL, file);
  },
  /** The console's interface language: the app's menus, dialogs and spelling follow it. */
  setLanguage(locale: string): void {
    ipcRenderer.send(LANGUAGE_CHANNEL, locale);
  },
});

// The hint is drawn here, so every page of the app has it, the Session pop-outs included.
ipcRenderer.on(QUIT_HINT_CHANNEL, (_event, hint: unknown) => {
  if (typeof hint !== 'object' || hint === null || !('state' in hint)) return;
  if (hint.state === 'up') showQuitHint(document, { state: 'up' });
  else if (hint.state === 'down' && 'mode' in hint && (hint.mode === 'hold' || hint.mode === 'double-press'))
    showQuitHint(document, { state: 'down', mode: hint.mode });
});

// Blink pastes the primary selection on a middle click's mouseup unless it is cancelled; the Linux desktop may turn
// that off, and Electron does not read its setting.
let primaryPaste = true;
try {
  primaryPaste = ipcRenderer.sendSync(PRIMARY_PASTE_CHANNEL) !== false;
} catch {
  primaryPaste = true;
}
if (!primaryPaste) {
  window.addEventListener(
    'mouseup',
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
}
