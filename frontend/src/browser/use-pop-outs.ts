import { useCallback, useEffect, useRef, useState } from 'react';
import { desktopBridge } from '../lib/desktop';

const WINDOW_FEATURES = 'popup=yes,width=1280,height=860';
const CLOSED_CHECK_MS = 500;

/** The address of a tab's own window. It names the Session and the tab; the token stays in local storage. */
export const browserWindowPath = (sessionId: string, tabId: string) => `/browser-window/${sessionId}/${tabId}`;

/**
 * The things this page shows that sit in a window of their own, by key: a browser tab, or a Session. A window has no
 * event for its closing, so it is checked twice a second while one is open. Naming the window `<prefix><key>` makes a
 * second open reuse the first.
 */
export function usePopOuts(prefix: string) {
  const windows = useRef(new Map<string, Window>());
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (out.size === 0) return;
    const timer = setInterval(() => {
      const still = [...out].filter((id) => windows.current.get(id)?.closed === false);
      if (still.length === out.size) return;
      for (const id of out) if (!still.includes(id)) windows.current.delete(id);
      setOut(new Set(still));
    }, CLOSED_CHECK_MS);
    return () => clearInterval(timer);
  }, [out]);

  /** Opens `address` in the key's window; false when the browser refused to. */
  const open = useCallback(
    (key: string, address: string): boolean => {
      const opened = window.open(address, `${prefix}${key}`, WINDOW_FEATURES);
      if (!opened) return false;
      windows.current.set(key, opened);
      setOut((now) => new Set(now).add(key));
      return true;
    },
    [prefix],
  );

  // A window's focus() from its opener may not raise it; the Desktop app brings its own window to the front.
  const show = useCallback(
    (key: string) => {
      const reveal = desktopBridge()?.revealWindow;
      if (reveal) reveal(`${prefix}${key}`);
      else windows.current.get(key)?.focus();
    },
    [prefix],
  );

  const bringBack = useCallback((key: string) => {
    windows.current.get(key)?.close();
    windows.current.delete(key);
    setOut((now) => {
      const next = new Set(now);
      next.delete(key);
      return next;
    });
  }, []);

  return { out, open, show, bringBack };
}
