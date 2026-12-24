import { ErrorCode, UpdateStatus } from '@ops-console/shared';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { matchPath, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { AskFirstLayer } from '../components/ui/ask-first';
import { ContextMenuLayer } from '../components/ui/context-menu';
import { Empty } from '../components/ui/empty';
import { TipLayer } from '../components/ui/tip';
import { ApiError } from '../lib/api';
import { flushBrowserSpans, recordPageView } from '../lib/browser-spans';
import { desktopBridge, openMessage } from '../lib/desktop';
import { useHealth, useUpdates } from '../lib/queries';
import { forgetToken, sessionToken } from '../lib/session';
import { useDiffColors } from '../workspace/diff-settings';
import { CrashBoundary } from './crash-screen';
import { DesktopNative } from './desktop-native';
import { followThemeInFavicon } from './favicon';
import { Shell } from './shell';
import { watchSystemTheme } from './ui-store';
import { useWindowFrame } from './window-frame';

const BrowserWindow = lazy(async () => ({ default: (await import('../browser/browser-window')).BrowserWindow }));
/** A Session's browser tab in a window of its own: it opens from the Browser panel and has no sidebar. */
const BROWSER_WINDOW = '/browser-window/:sessionId/:tabId';
const SessionWindow = lazy(async () => ({ default: (await import('../workspace/session-window')).SessionWindow }));
/** A Session in a window of its own: it opens from the Session's header and has no sidebar. */
const SESSION_WINDOW = '/session-window/:sessionId';

/**
 * A Session's own window shows that Session only. A link in it to any other page (a pull request, an Alert, a forked
 * Session) opens in the window that opened it, which comes to the front, and this window stays on its Session. With
 * that window gone, the link opens here as in any tab.
 */
function openerAlive(): boolean {
  const opener = window.opener as Window | null;
  return opener !== null && !opener.closed;
}

function useSendAwayFromSessionWindow(): boolean {
  const location = useLocation();
  const navigate = useNavigate();
  const home = useRef<string | null>(null);
  const here = matchPath(SESSION_WINDOW, location.pathname) !== null;
  if (home.current === null && here) home.current = location.pathname;
  const away = home.current !== null && !here && openerAlive();
  const page = `${location.pathname}${location.search}`;
  useEffect(() => {
    const opener = window.opener as Window | null;
    if (!away || opener === null || home.current === null) return;
    opener.postMessage(openMessage(page), window.location.origin);
    opener.focus();
    navigate(home.current, { replace: true });
  }, [away, page, navigate]);
  return away;
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <div role="status" className="rounded-lg border border-line bg-card shadow-sm px-6 py-5 text-[15px]">
        {children}
      </div>
    </div>
  );
}

function Gate() {
  const browserWindow = useMatch(BROWSER_WINDOW);
  const updates = useUpdates().data?.data;
  const restarting = updates?.status === UpdateStatus.Updating;
  const health = useHealth(restarting);
  const sessionWindow = useMatch(SESSION_WINDOW);
  const sendingAway = useSendAwayFromSessionWindow();
  useReloadOnNewVersion(health.data?.data.version);
  usePageTimings();
  if (sessionToken() === null) {
    return <SignIn />;
  }
  if (health.isPending) return <Empty>Connecting to the daemon…</Empty>;
  if (health.error instanceof ApiError && health.error.code === ErrorCode.Unauthorized) {
    // A reinstall made a new token; the kept one will not work again.
    forgetToken();
    return <SignIn />;
  }
  if (health.isError && restarting) {
    return <Panel>Ops Console is restarting on v{updates?.latest?.version}. This page reloads by itself.</Panel>;
  }
  if (health.isError) {
    return (
      <Panel>
        The console daemon is not running. Run <code>ops-console start</code>.
      </Panel>
    );
  }
  if (browserWindow?.params.sessionId && browserWindow.params.tabId) {
    return (
      <Suspense fallback={<Empty>Loading the page…</Empty>}>
        <BrowserWindow sessionId={browserWindow.params.sessionId} tabId={browserWindow.params.tabId} />
      </Suspense>
    );
  }
  if (sessionWindow?.params.sessionId) {
    return (
      <Suspense fallback={<Empty>Loading the Session…</Empty>}>
        <SessionWindow sessionId={sessionWindow.params.sessionId} />
      </Suspense>
    );
  }
  if (sendingAway) return null;
  return <Shell />;
}

/** The daemon serves this page: once it answers on a new version, the page loads that version's UI. */
/** Times each page from the address changing to the next painted frame, and sends held timings when the tab hides. */
function usePageTimings() {
  const { pathname } = useLocation();
  useEffect(() => {
    const startMs = Date.now();
    const frame = requestAnimationFrame(() => recordPageView(pathname, startMs));
    return () => cancelAnimationFrame(frame);
  }, [pathname]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === 'hidden') void flushBrowserSpans();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);
}

function useReloadOnNewVersion(version: string | undefined) {
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (version === undefined) return;
    if (first.current === null) first.current = version;
    else if (version !== first.current) window.location.reload();
  }, [version]);
}

function SignIn() {
  // The desktop app signs its window in again with the daemon's current token, as after a daemon restart.
  useEffect(() => desktopBridge()?.signIn(), []);
  return (
    <Panel>
      Run <code>ops-console open</code> to sign in.
    </Panel>
  );
}

export function App() {
  useWindowFrame();
  useDiffColors();
  useEffect(watchSystemTheme, []);
  useEffect(followThemeInFavicon, []);
  return (
    <div className="theme-anim flex h-full min-h-160 flex-col bg-bg font-body text-text">
      <CrashBoundary>
        <Gate />
      </CrashBoundary>
      <TipLayer />
      <ContextMenuLayer />
      <DesktopNative />
      <AskFirstLayer />
    </div>
  );
}
