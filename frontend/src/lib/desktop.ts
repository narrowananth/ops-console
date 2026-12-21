/** What the desktop app adds to a console page: `window.opsConsoleDesktop`. A browser tab has none. */
export type DesktopBridge = {
  /** Calls `listener` with each console page the app asks this window to show; returns the way to stop. */
  onOpen: (listener: (path: string) => void) => () => void;
  /** The page lost its session token: the app loads it again with the daemon's current one. */
  signIn: () => void;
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
