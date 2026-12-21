import type { DesktopCliState, DesktopFrontendState, DesktopUpdateState } from '@ops-console/shared';
import { useCallback, useEffect, useState } from 'react';
import { desktopBridge } from './desktop';

/** The Desktop app's own update state as it moves; null in a browser, or in an app too old to say. */
export function useDesktopUpdates(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    const updates = desktopBridge()?.updates;
    if (!updates) return;
    let live = true;
    void updates
      .state()
      .then((now) => {
        if (live) setState(now);
      })
      .catch(() => undefined);
    const stop = updates.onState((now) => setState(now));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return state;
}

/** A bridge part read once and again after each action; null in a browser. */
function useBridgeState<T>(read: (() => Promise<T>) | undefined) {
  const [state, setState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    if (!read) return;
    void read()
      .then(setState)
      .catch((reason: Error) => setError(reason.message));
  }, [read]);
  useEffect(refresh, [refresh]);
  const run = useCallback(async (action: (() => Promise<T>) | undefined) => {
    if (!action) return;
    try {
      setError(null);
      setState(await action());
    } catch (reason) {
      setError((reason as Error).message);
    }
  }, []);
  return { state, error, run, refresh };
}

const bridge = desktopBridge();

/** Settings › About › ops-console command. */
export function useDesktopCli() {
  return useBridgeState<DesktopCliState>(bridge?.cli?.state);
}

/** The Custom frontend the window shows. */
export function useDesktopFrontend() {
  return useBridgeState<DesktopFrontendState>(bridge?.frontend?.state);
}
