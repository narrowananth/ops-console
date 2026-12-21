import { ErrorCode, UpdateStatus } from '@ops-console/shared';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { useMatch } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { TipLayer } from '../components/ui/tip';
import { ApiError } from '../lib/api';
import { useHealth, useUpdates } from '../lib/queries';
import { forgetToken, machineName, remoteOrigin, sessionToken } from '../lib/session';
import { PairPage } from '../remote/pair-page';
import { Shell } from './shell';
import { type Theme, useUi } from './ui-store';

const BrowserWindow = lazy(async () => ({ default: (await import('../browser/browser-window')).BrowserWindow }));
/** A Session's browser tab in a window of its own: it opens from the Browser panel and has no sidebar. */
const BROWSER_WINDOW = '/browser-window/:sessionId/:tabId';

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
  useReloadOnNewVersion(health.data?.data.version);
  // A page from the Remote port without a Device token pairs; it never signs in with the session token (ADR 0003).
  if (remoteOrigin() && (pairing || sessionToken() === null)) return <PairPage />;
  if (sessionToken() === null) {
    return <SignIn />;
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
  if (browserWindow?.params.sessionId && browserWindow.params.tabId) {
    return (
      <Suspense fallback={<Empty>Loading the page…</Empty>}>
        <BrowserWindow sessionId={browserWindow.params.sessionId} tabId={browserWindow.params.tabId} />
      </Suspense>
    );
  }
  return <Shell />;
}

/** The daemon serves this page: once it answers on a new version, the page loads that version's UI. */
function useReloadOnNewVersion(version: string | undefined) {
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (version === undefined) return;
    if (first.current === null) first.current = version;
    else if (version !== first.current) window.location.reload();
  }, [version]);
}

function SignIn() {
  return (
    <Panel>
      Run <code>ops-console open</code> to sign in.
    </Panel>
  );
}

/** The tab's icon in each theme, drawn like the sidebar logo in that theme. */
const FAVICON: Record<Theme, string> = { light: '/favicon.svg', dark: '/favicon-dark.svg' };

export function App() {
  const theme = useUi((state) => state.theme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('link[rel="icon"]')?.setAttribute('href', FAVICON[theme]);
  }, [theme]);
  return (
    <div className="theme-anim flex h-full min-h-160 flex-col bg-bg font-body text-text">
      <Gate />
      <TipLayer />
    </div>
  );
}
