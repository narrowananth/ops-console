import { useEffect } from 'react';
import { desktopBridge } from '../lib/desktop';

/** The names the Sessions page gives a Session's own window, as `usePopOuts('ops-console-session-')` does. */
const WINDOW_PREFIX = 'ops-console-session-';
const CHANNEL = 'ops-console:session-windows';

type WindowNote = { kind: 'state'; id: string; focused: boolean } | { kind: 'closed'; id: string } | { kind: 'hello' };

/** Each Session open in a window of its own, and whether that window has the focus, as the windows report it. */
const shown = new Map<string, boolean>();
let channel: BroadcastChannel | null = null;

function listen(): BroadcastChannel | null {
  if (channel !== null || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (message: MessageEvent<WindowNote>) => {
    const note = message.data;
    if (note.kind === 'state') shown.set(note.id, note.focused);
    if (note.kind === 'closed') shown.delete(note.id);
  };
  // Windows opened before this page loaded say where they are.
  channel.postMessage({ kind: 'hello' } satisfies WindowNote);
  return channel;
}

/** The main page starts hearing from Session windows. */
export function watchSessionWindows(): void {
  listen();
}

/** The Session sits in a window of its own; the main page shows only a placeholder for it. */
export const isSessionPoppedOut = (id: string) => shown.has(id);

/** The Session's own window has the focus: the operator is looking at it there. */
export const isSessionWindowFocused = (id: string) => shown.get(id) === true;

/** Brings the Session's own window to the front; false when it has none. */
export function revealSessionWindow(id: string): boolean {
  if (!shown.has(id)) return false;
  const name = `${WINDOW_PREFIX}${id}`;
  const reveal = desktopBridge()?.revealWindow;
  if (reveal) reveal(name);
  // An empty address finds the named window without loading it again.
  else window.open('', name)?.focus();
  return true;
}

/** A Session's own window tells the other pages of this console it is open, and when it has the focus. */
export function useReportSessionWindow(id: string): void {
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const own = new BroadcastChannel(CHANNEL);
    const report = () =>
      own.postMessage({
        kind: 'state',
        id,
        focused: document.visibilityState === 'visible' && document.hasFocus(),
      } satisfies WindowNote);
    own.onmessage = (message: MessageEvent<WindowNote>) => {
      if (message.data.kind === 'hello') report();
    };
    const closed = () => own.postMessage({ kind: 'closed', id } satisfies WindowNote);
    report();
    window.addEventListener('focus', report);
    window.addEventListener('blur', report);
    document.addEventListener('visibilitychange', report);
    window.addEventListener('pagehide', closed);
    return () => {
      window.removeEventListener('focus', report);
      window.removeEventListener('blur', report);
      document.removeEventListener('visibilitychange', report);
      window.removeEventListener('pagehide', closed);
      closed();
      own.close();
    };
  }, [id]);
}
