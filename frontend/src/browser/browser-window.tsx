import type { PatchTabBody } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { Empty } from '../components/ui/empty';
import { PREVIEW_ATTR, useKeybindingDispatch } from '../keybindings/commands';
import { ApiError } from '../lib/api';
import { useRecordTab } from '../lib/browser-queries';
import { useBrowserState, useOpenExternal, usePatchTab, useStoreTab } from '../lib/queries';
import { deliverPick, usePickEnds } from './element-picks';
import { InspectorLayout } from './inspector-dock';
import { openInspector } from './inspector-window';
import { PageFindBar } from './page-find-bar';
import { PageStage } from './page-stage';
import { openThroughTunnel, tunnelPort } from './preview-tunnel';
import { useScreenshotMarkup } from './screenshot-annotator';
import { useTabShortcuts } from './tab-shortcuts';
import { Toolbar } from './toolbar';

/**
 * One tab of a Session's Chrome in a window of its own, at `/browser-window/:sessionId/:tabId`: the panel's toolbar and
 * page, without the tab strip. The window is one more viewer of the tab, so the tab takes its size once the operator
 * types or clicks here.
 */
export function BrowserWindow({ sessionId, tabId }: { sessionId: string; tabId: string }) {
  const state = useBrowserState(sessionId, true);
  const tab = state.data?.tabs.find((candidate) => candidate.id === tabId);
  const patch = usePatchTab(sessionId);
  const external = useOpenExternal();
  const storeTab = useStoreTab(sessionId);
  const [refused, setRefused] = useState<string | null>(null);
  const [docked, setDocked] = useState(false);
  const [picking, setPicking] = useState(false);
  const [finding, setFinding] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  // The window has no message box: a pick goes to the Session's page in the console.
  const [sent, setSent] = useState(false);
  usePickEnds(sessionId, () => setPicking(false));
  const root = useRef<HTMLElement>(null);
  const record = useRecordTab();
  // Where the last recording went, until the next one starts.
  const [recorded, setRecorded] = useState<string | null>(null);
  const screenshot = useScreenshotMarkup(sessionId, setRefused, () => setSent(true));
  // The window is a page of its own: it runs the console's shortcuts itself.
  useKeybindingDispatch();
  const change = (body: PatchTabBody) => {
    setRefused(null);
    patch.mutate({ tabId, body }, { onError: (error) => setRefused(error.message) });
  };
  useTabShortcuts({
    root,
    tab,
    change,
    onFind: () => {
      setFinding(true);
      setFindRequest((now) => now + 1);
    },
  });

  useEffect(() => {
    document.title = tab?.title || 'Ops Console browser';
  }, [tab?.title]);

  if (state.isPending) return <Empty>Reading the browser…</Empty>;
  if (state.isError) {
    const gone = state.error instanceof ApiError && state.error.status === 404;
    return <Empty>{gone ? 'This Session was deleted.' : `Could not read the browser: ${state.error.message}`}</Empty>;
  }
  if (tab === undefined) return <Empty>This tab was closed.</Empty>;

  return (
    <section
      ref={root}
      aria-label="Browser window"
      {...{ [PREVIEW_ATTR]: '' }}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg"
    >
      <Toolbar
        tab={tab}
        chromeMissing={false}
        error={refused}
        onAction={(action) => change({ action })}
        onAddress={(url) => change({ url })}
        onViewport={(viewport) => change({ viewport })}
        onZoom={(zoom) => change({ zoom })}
        picking={picking}
        onPick={() => {
          setRefused(null);
          setSent(false);
          setPicking((now) => !now);
        }}
        inspecting={docked}
        onInspect={() => {
          setRefused(null);
          setDocked((now) => !now);
        }}
        onExternal={() => {
          setRefused(null);
          if (tunnelPort(tab.url) !== null) void openThroughTunnel(tab.url).then((why) => why && setRefused(why));
          else external.mutate(tabId);
        }}
        onRecord={() => {
          if (!tab) return;
          setRefused(null);
          setRecorded(null);
          record.mutate(
            { tabId: tab.id, on: tab.recording === null },
            {
              onSuccess: (file) => file && setRecorded(file.name),
              onError: (error) => setRefused(error.message),
            },
          );
        }}
        onScreenshot={() => {
          setRefused(null);
          setSent(false);
          screenshot.start(tabId);
        }}
      />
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
      {sent && (
        <p role="status" className="m-0 px-3.5 py-1.5 text-xs text-neutral-700">
          Added to the message box in the console.
        </p>
      )}
      {external.isError && (
        <p role="alert" className="m-0 px-3.5 py-1.5 text-xs text-accent-700">
          {external.error.message}
        </p>
      )}
      <InspectorLayout
        inspecting={docked ? tabId : null}
        onClose={() => setDocked(false)}
        onWindow={() => {
          if (openInspector(tabId)) setDocked(false);
          else setRefused('The browser blocked the window. Allow pop-ups for this page.');
        }}
      >
        <PageStage
          tab={tab}
          findBar={
            finding ? <PageFindBar tab={tab} focusRequest={findRequest} onClose={() => setFinding(false)} /> : undefined
          }
          picking={picking}
          onPicked={(capture) => {
            deliverPick(sessionId, capture);
            setSent(true);
          }}
          onPickEnd={() => setPicking(false)}
          onTab={storeTab}
          onClosed={() => void state.refetch()}
          onViewport={(viewport) => change({ viewport })}
          onDialog={(dialog) => change({ dialog })}
        />
      </InspectorLayout>
    </section>
  );
}
