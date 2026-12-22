import { ErrorCode, PairedDeviceState, UpdateStatus } from '@ops-console/shared';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { matchPath, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { AskFirstLayer } from '../components/ui/ask-first';
import { Button } from '../components/ui/button';
import { ContextMenuLayer } from '../components/ui/context-menu';
import { Empty } from '../components/ui/empty';
import { TipLayer } from '../components/ui/tip';
import { GuestPage } from '../environments/guest-page';
import { ApiError } from '../lib/api';
import { flushBrowserSpans, recordPageView } from '../lib/browser-spans';
import { desktopBridge, openMessage } from '../lib/desktop';
import { useHealth, useUpdates } from '../lib/queries';
import { useRemoteAccess } from '../lib/remote-queries';
import { forgetToken, machineName, remoteOrigin, sessionToken, signInError } from '../lib/session';
import { MCP_AUTHORIZE_PATH, McpAuthorizePage } from '../mcp-clients/mcp-authorize-page';
import { pageIcon } from '../notifications/badge';
import { WaitingForApproval } from '../remote/device-approval';
import { PairPage } from '../remote/pair-page';
import { useDiffColors } from '../workspace/diff-settings';
import { CrashBoundary } from './crash-screen';
import { DesktopNative } from './desktop-native';
import { Shell } from './shell';
import { type Theme, useUi, watchSystemTheme } from './ui-store';
import { WindowBar } from './window-bar';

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
  const pairing = useMatch('/pair');
  const sessionWindow = useMatch(SESSION_WINDOW);
  const sendingAway = useSendAwayFromSessionWindow();
  const remote = useRemoteAccess();
  const authorize = useMatch(MCP_AUTHORIZE_PATH);
  useReloadOnNewVersion(health.data?.data.version);
  usePageTimings();
  // An MCP client's sign-in is answered on the console's machine only; a Paired device is told so.
  if (authorize?.params.id && remoteOrigin()) return <McpAuthorizePage id={authorize.params.id} />;
  // A page from the Remote port without a Device token pairs; it never signs in with the session token (ADR 0003).
  if (remoteOrigin() && (pairing || sessionToken() === null)) return <PairPage />;
  if (sessionToken() === null) {
    return <SignIn again={authorize !== null} />;
  }
  if (health.isPending) return <Empty>Connecting to the daemon…</Empty>;
  if (health.error instanceof ApiError && health.error.code === ErrorCode.Unauthorized) {
    // A reinstall made a new token, or this device's access was revoked or expired; the kept one will not work again.
    forgetToken();
    return remoteOrigin() ? <PairPage /> : <SignIn />;
  }
  if (health.isError && remoteOrigin()) {
    // Never 127.0.0.1: on this device that names the device itself.
    return (
      <Panel>
        <div className="flex items-center gap-4">
          <span>Can't reach {machineName()}.</span>
          <Button className="px-3 py-1.25 text-xs" onClick={() => void health.refetch()}>
            Retry
          </Button>
        </div>
      </Panel>
    );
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
  // A device that paired while approval is required waits here, and calls nothing else until it is let in.
  if (remote.isPending && remoteOrigin()) return <Empty>Connecting to {machineName()}…</Empty>;
  if (remoteOrigin() && remote.data?.device?.state === PairedDeviceState.Pending) {
    return <WaitingForApproval access={remote.data} error={remote.error} />;
  }
  if (browserWindow?.params.sessionId && browserWindow.params.tabId) {
    return (
      <Suspense fallback={<Empty>Loading the page…</Empty>}>
        <BrowserWindow sessionId={browserWindow.params.sessionId} tabId={browserWindow.params.tabId} />
      </Suspense>
    );
  }
  if (authorize?.params.id) return <McpAuthorizePage id={authorize.params.id} />;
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

/** `again`: an MCP client's sign-in opened this browser, which must sign in to the console before it can answer. */
function SignIn({ again = false }: { again?: boolean }) {
  // The desktop app signs its window in again with the daemon's current token, as after a daemon restart.
  useEffect(() => desktopBridge()?.signIn(), []);
  const failure = signInError();
  return (
    <Panel>
      {failure !== null && <p className="m-0 mb-2 text-accent-700">{failure}</p>}
      {again ? (
        <>
          Run <code>ops-console open --browser</code> to sign in this browser, then sign in again from the MCP client.
        </>
      ) : (
        <>
          Run <code>ops-console open</code> to sign in.
        </>
      )}
    </Panel>
  );
}

/** The tab's icon in each theme, drawn like the sidebar logo in that theme. */
const FAVICON: Record<Theme, string> = { light: '/favicon.svg', dark: '/favicon-dark.svg' };

export function App() {
  const theme = useUi((state) => state.theme);
  // A Guest link's page: no sign-in, no pairing, and nothing of the console but the one Session it shares.
  const guest = useMatch('/guest');
  useDiffColors();
  useEffect(watchSystemTheme, []);
  useEffect(() => {
    pageIcon()?.setAttribute('href', FAVICON[theme]);
  }, [theme]);
  return (
    <div className="theme-anim flex h-full min-h-160 flex-col bg-bg font-body text-text">
      <WindowBar />
      <CrashBoundary>{guest ? <GuestPage /> : <Gate />}</CrashBoundary>
      <TipLayer />
      <ContextMenuLayer />
      <DesktopNative />
      <AskFirstLayer />
    </div>
  );
}
