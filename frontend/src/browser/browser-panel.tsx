import { ChromeState, type PatchTabBody, Scope, type Tab, TabAction } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { PREVIEW_ATTR, useCommand } from '../keybindings/commands';
import { useRecordTab } from '../lib/browser-queries';
import {
  useBrowserState,
  useClearBrowserData,
  useCloseTab,
  useCreateTab,
  useLocalServers,
  useOpenExternal,
  usePatchTab,
  useProcesses,
  useStopServer,
  useStoreTab,
} from '../lib/queries';
import { useScopes } from '../lib/remote-queries';
import { deliverPick, usePickEnds } from './element-picks';
import { useRecordVisits } from './history';
import { InspectorLayout, useDockedTabs } from './inspector-dock';
import { openInspector } from './inspector-window';
import { LocalServers } from './local-servers';
import { openPictureInPicture, type PictureInPicture } from './mini-player';
import { PageFindBar } from './page-find-bar';
import { PageStage } from './page-stage';
import { openThroughTunnel, tunnelPort } from './preview-tunnel';
import { RecentPages } from './recent-pages';
import { useScreenshotMarkup } from './screenshot-annotator';
import { useTabShortcuts } from './tab-shortcuts';
import { TabStrip } from './tab-strip';
import { blankTabFor, isBlank, tabOnSite } from './tabs';
import { Toolbar } from './toolbar';
import { browserWindowPath, usePopOuts } from './use-pop-outs';

/** The Browser panel's size: its width until the operator drags it, its narrowest, and the room the conversation keeps. */
export const BROWSER_PANEL = { key: 'workspace.session-browser-width', initial: 640, narrowest: 360, keep: 360 };

/**
 * A link the operator clicked in the conversation. `id` is new for every click, so the same link opens again. `fresh`
 * opens it in a tab of its own instead of the tab already on its site, as a reopened tab does.
 */
export type OpenRequest = { id: number; url: string; fresh?: boolean };

/**
 * The Session's Chrome beside its conversation: tabs, the toolbar, and the page. The tabs live in the daemon, so
 * closing the panel keeps them, and the agent's tabs show here as they open.
 */
export function BrowserPanel({
  sessionId,
  request,
  newTab = null,
  onHandled,
  onClose,
  onTabClosed,
  onPictureInPicture,
}: {
  sessionId: string;
  request: OpenRequest | null;
  /** New for every ask for a blank tab, as `rightPanel.new` makes while the panel was closed. */
  newTab?: number | null;
  /** The request or new tab asked for is done; the view drops it, so the panel opening again does not repeat it. */
  onHandled?: (what: 'request' | 'newTab') => void;
  onClose: () => void;
  /** A tab the operator closed, with its address, so `view.reopenClosed` can open it again. */
  onTabClosed?: (url: string) => void;
  /** A tab the operator floated in a picture-in-picture window; the Session's mini player draws it there. */
  onPictureInPicture?: (pip: PictureInPicture) => void;
}) {
  const state = useBrowserState(sessionId, true);
  // Without `terminal` a Paired device watches the page and sends it nothing.
  const drives = useScopes().holds(Scope.Terminal);
  const servers = useLocalServers(sessionId, true, true);
  const stopServer = useStopServer(sessionId);
  const processes = useProcesses(sessionId, true);
  const create = useCreateTab(sessionId);
  const patch = usePatchTab(sessionId);
  const close = useCloseTab(sessionId);
  const external = useOpenExternal();
  const clear = useClearBrowserData(sessionId);
  const storeTab = useStoreTab(sessionId);
  const [picked, setPicked] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  // Find in the page, and a count that moves the focus back to its field on each `mod+f`.
  const [finding, setFinding] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  // The tab in pick mode: leaving it for another tab ends the mode.
  const [pickTab, setPickTab] = useState<string | null>(null);
  const windows = usePopOuts('ops-console-tab-');
  const record = useRecordTab();
  // Where the last recording went, until the next one starts.
  const [recorded, setRecorded] = useState<string | null>(null);
  const screenshot = useScreenshotMarkup(sessionId, setRefused);

  const tabs = state.data?.tabs ?? [];
  const active = tabs.find((tab) => tab.id === picked) ?? tabs[0];
  const missing = state.data?.chrome === ChromeState.Missing;
  useRecordVisits(tabs, state.data?.profile);

  // A tab the agent starts on comes forward, so the operator watches what it does; pick mode keeps the operator's tab.
  const agentTabs = useRef(new Set<string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the tabs' agent marks only
  useEffect(() => {
    const now = new Set(tabs.filter((tab) => tab.agent_active).map((tab) => tab.id));
    const started = [...now].find((id) => !agentTabs.current.has(id));
    agentTabs.current = now;
    if (started && started !== active?.id && pickTab === null) setPicked(started);
  }, [tabs]);

  /**
   * An address goes in the blank tab, else a new one. A page opened for the operator (a link, a Local servers row,
   * a server that started) goes first in the tab already on that site, which reloads. The daemon's refusal shows
   * under the toolbar.
   */
  const open = (address: string, reuse = false) => {
    setRefused(null);
    const fail = (error: Error) => setRefused(error.message);
    const target = (reuse ? tabOnSite(tabs, active, address) : undefined) ?? blankTabFor(tabs, active);
    if (target) {
      setPicked(target.id);
      patch.mutate({ tabId: target.id, body: { url: address } }, { onError: fail });
    } else create.mutate({ url: address }, { onSuccess: (tab) => setPicked(tab.id), onError: fail });
  };

  const handled = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request opens once, from the tabs as they are when it arrives
  useEffect(() => {
    if (!request || handled.current === request.id || !state.data || missing) return;
    handled.current = request.id;
    open(request.url, !request.fresh);
    onHandled?.('request');
  }, [request, state.data, missing]);

  const newTabHandled = useRef<number | null>(null);
  const addTab = () => {
    setRefused(null);
    create.mutate({}, { onSuccess: (tab) => setPicked(tab.id), onError: (error) => setRefused(error.message) });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: an ask opens one tab, once the panel can make it
  useEffect(() => {
    if (newTab === null || newTabHandled.current === newTab || !state.data || missing) return;
    newTabHandled.current = newTab;
    addTab();
    onHandled?.('newTab');
  }, [newTab, state.data, missing]);

  const closeTab = (tab: Tab) => {
    if (!isBlank(tab)) onTabClosed?.(tab.url);
    close.mutate(tab.id);
  };
  const aside = useRef<HTMLElement>(null);
  useCommand('rightPanel.new', missing ? null : addTab);
  // The active tab closes; with none, the key goes on and closes the panel.
  useCommand('rightPanel.close', () => {
    if (!active) return false;
    closeTab(active);
  });

  const act = (body: PatchTabBody) => {
    if (!active) return;
    setRefused(null);
    patch.mutate({ tabId: active.id, body }, { onError: (error) => setRefused(error.message) });
  };
  // The page's own keys while the panel has the focus.
  const openFind = () => {
    setFinding(true);
    setFindRequest((now) => now + 1);
  };
  useTabShortcuts({ root: aside, tab: active, change: act, onFind: openFind });

  /** A tab in a window shows there; the same button brings that window forward. */
  const openWindow = () => {
    if (!active) return;
    setRefused(null);
    if (windows.out.has(active.id)) windows.show(active.id);
    else if (!windows.open(active.id, browserWindowPath(sessionId, active.id)))
      setRefused('The browser blocked the window. Allow pop-ups for this page.');
  };

  const picking = active !== undefined && pickTab === active.id;
  const stopPicking = () => setPickTab(null);
  usePickEnds(sessionId, stopPicking);

  const dock = useDockedTabs();
  const inspecting = active !== undefined && dock.docked.has(active.id) ? active.id : null;
  const inspect = () => {
    if (!active) return;
    setRefused(null);
    dock.toggle(active.id);
  };
  /** DevTools leave the panel for a window of their own; a window the browser refuses leaves them docked. */
  const inspectInWindow = () => {
    if (!active) return;
    if (openInspector(active.id)) dock.close(active.id);
    else setRefused('The browser blocked the window. Allow pop-ups for this page.');
  };

  let body: ReactNode;
  if (state.isPending) body = <Empty>Reading the browser…</Empty>;
  else if (state.isError) body = <Empty>Could not read the browser: {state.error.message}</Empty>;
  else if (missing) body = <ChromeMissing request={request} />;
  else if (active === undefined) {
    body = (
      <div className="min-h-0 flex-1 overflow-auto bg-card">
        <LocalServers
          servers={servers.data}
          processes={processes.data ?? []}
          error={servers.error?.message ?? null}
          onOpen={(address) => open(address, true)}
          onStop={(port) => stopServer.mutate(port)}
        />
      </div>
    );
  } else if (windows.out.has(active.id)) {
    body = <InWindow onShow={() => windows.show(active.id)} onBringBack={() => windows.bringBack(active.id)} />;
  } else {
    body = (
      <PageStage
        // A tab's page is its own: another tab starts a new stream.
        key={active.id}
        tab={active}
        overlay={
          active.error !== null ? (
            <PageError tab={active} onReload={() => act({ action: TabAction.Reload })} />
          ) : isBlank(active) ? (
            <>
              <LocalServers
                servers={servers.data}
                processes={processes.data ?? []}
                error={servers.error?.message ?? null}
                onOpen={(address) => open(address, true)}
                onStop={(port) => stopServer.mutate(port)}
              />
              <RecentPages onOpen={(address) => open(address)} />
            </>
          ) : undefined
        }
        findBar={
          finding && !isBlank(active) ? (
            <PageFindBar
              key={active.id}
              tab={active}
              focusRequest={findRequest}
              onClose={() => {
                setFinding(false);
                aside.current?.querySelector<HTMLElement>('textarea[aria-label$="(keyboard input)"]')?.focus();
              }}
            />
          ) : undefined
        }
        picking={picking}
        onPicked={(capture) => deliverPick(sessionId, capture)}
        onPickEnd={stopPicking}
        onTab={storeTab}
        onClosed={() => void state.refetch()}
        onViewport={(viewport) => act({ viewport })}
      />
    );
  }

  return (
    <aside
      ref={aside}
      aria-label="Browser"
      {...{ [PREVIEW_ATTR]: '' }}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg"
    >
      <div className="flex items-start">
        <div className="min-w-0 flex-1">
          <TabStrip
            tabs={tabs}
            activeId={active?.id}
            onPick={setPicked}
            onClose={(id) => {
              const tab = tabs.find((one) => one.id === id);
              if (tab) closeTab(tab);
            }}
            onNew={addTab}
          />
        </div>
        <div className="flex flex-none items-center self-stretch bg-surface px-1.5">
          <button
            type="button"
            aria-label="Close the browser"
            title="Close the panel. The tabs stay open."
            onClick={onClose}
            className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text"
          >
            ×
          </button>
        </div>
      </div>
      {drives && (
        <Toolbar
          tab={active}
          chromeMissing={missing}
          error={refused}
          onAction={(action) => act({ action })}
          onAddress={open}
          onViewport={(viewport) => act({ viewport })}
          onZoom={(zoom) => act({ zoom })}
          onWindow={openWindow}
          picking={picking}
          onPick={() => {
            setRefused(null);
            setPickTab(picking || active === undefined ? null : active.id);
          }}
          inspecting={inspecting !== null}
          onInspect={inspect}
          onExternal={() => {
            if (!active) return;
            setRefused(null);
            // A Paired device's Desktop app opens a page of the console's machine through the Preview tunnel.
            if (tunnelPort(active.url) !== null)
              void openThroughTunnel(active.url).then((why) => why && setRefused(why));
            else external.mutate(active.id);
          }}
          onRecord={() => {
            if (!active) return;
            setRefused(null);
            setRecorded(null);
            record.mutate(
              { tabId: active.id, on: active.recording === null },
              {
                onSuccess: (file) => file && setRecorded(file.name),
                onError: (error) => setRefused(error.message),
              },
            );
          }}
          onScreenshot={() => {
            if (!active) return;
            setRefused(null);
            screenshot.start(active.id);
          }}
          onPictureInPicture={
            onPictureInPicture &&
            (() => {
              if (!active) return;
              setRefused(null);
              void openPictureInPicture().then(
                (window) => onPictureInPicture({ tabId: active.id, window }),
                (error: Error) => setRefused(error.message),
              );
            })
          }
          onClear={() => setClearing(true)}
        />
      )}
      {external.isError && (
        <p role="alert" className="m-0 px-3.5 py-1.5 text-xs text-accent-700">
          {external.error.message}
        </p>
      )}
      <InspectorLayout
        inspecting={inspecting}
        onClose={() => active && dock.close(active.id)}
        onWindow={inspectInWindow}
      >
        <div ref={(node) => node?.toggleAttribute('inert', !drives)} className="contents">
          {body}
        </div>
      </InspectorLayout>
      {recorded && (
        <p role="status" className="m-0 flex items-center gap-2 px-3.5 py-1.5 text-xs text-neutral-700">
          <span className="min-w-0 flex-1 truncate">Saved {recorded} to the Output files.</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setRecorded(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
          >
            ×
          </button>
        </p>
      )}
      {screenshot.element}
      {clearing && (
        <ConfirmDialog
          title="Clear this Session's cookies?"
          action="Clear"
          pending={clear.isPending}
          error={clear.error?.message}
          onConfirm={() => clear.mutate(undefined, { onSuccess: () => setClearing(false) })}
          onCancel={() => {
            clear.reset();
            setClearing(false);
          }}
        >
          Every site this Session signed in to forgets it, and the pages' stored data and cache go. Other Sessions are
          not touched.
        </ConfirmDialog>
      )}
    </aside>
  );
}

/** What the panel shows for a tab that sits in a window: one viewer draws it, so the page has one size. */
function InWindow({ onShow, onBringBack }: { onShow: () => void; onBringBack: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-card px-8 text-center">
      <h4 className="m-0 text-base font-semibold">This tab is open in its own window.</h4>
      <p className="m-0 max-w-sm text-[13px] text-neutral-700">
        It shows there at the window's size. Closing the window brings it back here.
      </p>
      <div className="flex gap-2">
        <Button variant="primary" onClick={onShow}>
          Show the window
        </Button>
        <Button onClick={onBringBack}>Bring it back</Button>
      </div>
    </div>
  );
}

function PageError({ tab, onReload }: { tab: Tab; onReload: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5 px-8 text-center">
      <h4 className="m-0 text-base font-semibold">{tab.error}</h4>
      <p className="m-0 max-w-sm text-[13px] text-neutral-700">
        Start the server in this Session or fix the page, then reload.
      </p>
      <Button variant="primary" onClick={onReload}>
        Reload
      </Button>
    </div>
  );
}

function ChromeMissing({ request }: { request: OpenRequest | null }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-card px-8 text-center">
      <h4 className="m-0 text-base font-semibold">Google Chrome is needed</h4>
      <p className="m-0 max-w-sm text-[13px] text-neutral-700">
        The console runs pages in the Chrome installed on this machine. Install it, or set OPS_CONSOLE_CHROME_PATH.
        Links still open in your browser.
      </p>
      {request && (
        <a href={request.url} target="_blank" rel="noreferrer" className="text-[13px] text-info">
          Open {request.url} in your browser
        </a>
      )}
    </div>
  );
}
