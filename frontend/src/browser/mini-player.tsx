import type { Tab } from '@ops-console/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalIcon, PictureInPictureIcon } from '../components/ui/icons';
import { useBrowserSetting } from '../lib/browser-queries';
import { useBrowserState, useStoreTab } from '../lib/queries';
import { createPainter, frameCache } from './frame-painter';
import { usePageStream } from './use-page-stream';

/** How long the mini player stays after the agent lets go of its tab. */
const LINGER_MS = 4000;

/** A tab in a picture-in-picture window, which floats over every other window. */
export type PictureInPicture = { tabId: string; window: Window };

type DocumentPictureInPicture = { requestWindow: (options: { width: number; height: number }) => Promise<Window> };

/**
 * Opens a picture-in-picture window (Chrome and Edge's Document Picture-in-Picture), with the console's styles, for a
 * tab's page to be drawn in. It must run in the click that asks for it.
 */
export async function openPictureInPicture(): Promise<Window> {
  const api = (window as { documentPictureInPicture?: DocumentPictureInPicture }).documentPictureInPicture;
  if (!api) throw new Error('This browser has no picture in picture for pages. Chrome and Edge have it.');
  const pip = await api.requestWindow({ width: 480, height: 320 });
  for (const sheet of [...document.styleSheets]) {
    try {
      const style = pip.document.createElement('style');
      style.textContent = [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
      pip.document.head.append(style);
    } catch {
      // A sheet from another origin cannot be read: link it instead.
      if (sheet.href) {
        const link = pip.document.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        pip.document.head.append(link);
      }
    }
  }
  for (const attribute of [...document.documentElement.attributes])
    pip.document.documentElement.setAttribute(attribute.name, attribute.value);
  pip.document.body.className = 'm-0 flex h-screen flex-col overflow-hidden bg-bg text-text';
  return pip;
}

/**
 * A tab's page as a picture only: frames from its stream on a canvas that fits its box. It sends nothing, so the page
 * keeps the size the panel or a tab's window gave it.
 */
function PageFrames({ tab, onTab }: { tab: Tab; onTab: (tab: Tab) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paint = useMemo(
    () =>
      createPainter(
        () => canvas.current,
        () => {},
      ),
    [],
  );
  usePageStream(
    tab.id,
    (message) => {
      if (message.type === 'tab') onTab(message.tab);
    },
    (frame) => {
      frameCache.remember(tab.id, frame);
      paint(frame);
    },
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the last frame once, before the stream's first
  useEffect(() => {
    const last = frameCache.recall(tab.id);
    if (last) paint(last);
  }, []);
  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label={`${tab.title || 'Page'} (picture)`}
      className="min-h-0 w-full flex-1 bg-neutral-300 object-contain"
    />
  );
}

/**
 * The Session's page in the corner of the conversation while the Browser panel is closed: it shows the tab the agent
 * drives, when Settings › Browser has "Show the mini player" on, and stays a moment after the agent lets go. Open shows
 * the tab in the panel; the picture-in-picture button floats it over every window; × hides it until the agent starts on
 * a tab again. A picture-in-picture window, from here or from the panel, is drawn here too and lasts until it is closed.
 */
export function MiniPlayer({
  sessionId,
  panelOpen,
  pip,
  onPip,
  onOpen,
}: {
  sessionId: string;
  /** The Browser panel is open: the corner player hides, a picture-in-picture window stays. */
  panelOpen: boolean;
  pip: PictureInPicture | null;
  onPip: (pip: PictureInPicture | null) => void;
  onOpen: () => void;
}) {
  const state = useBrowserState(sessionId, true);
  const setting = useBrowserSetting();
  const storeTab = useStoreTab(sessionId);
  const tabs = state.data?.tabs ?? [];
  const agentTab = tabs.find((tab) => tab.agent_active);
  const auto = setting.data?.auto_mini_player ?? true;
  // The tab the corner shows: the agent's, then for a moment after it lets go.
  const [held, setHeld] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    if (agentTab) {
      setHeld(agentTab.id);
      return;
    }
    const timer = setTimeout(() => setHeld(null), LINGER_MS);
    return () => clearTimeout(timer);
  }, [agentTab]);
  // A new start by the agent shows the player again after a ×.
  useEffect(() => {
    if (agentTab && dismissed !== null && dismissed !== agentTab.id) setDismissed(null);
  }, [agentTab, dismissed]);

  // A picture-in-picture window closed by the operator ends here too.
  useEffect(() => {
    if (!pip) return;
    const closed = () => onPip(null);
    pip.window.addEventListener('pagehide', closed);
    return () => pip.window.removeEventListener('pagehide', closed);
  }, [pip, onPip]);
  useEffect(() => () => pip?.window.close(), [pip]);

  const pipTab = pip ? tabs.find((tab) => tab.id === pip.tabId) : undefined;
  // The tab closed: so does its window.
  useEffect(() => {
    if (pip && state.data && !pipTab) onPip(null);
  }, [pip, pipTab, state.data, onPip]);

  const shownTab = tabs.find((tab) => tab.id === held);
  const corner = auto && !panelOpen && shownTab !== undefined && dismissed !== shownTab.id && pipTab === undefined;

  const float = (tab: Tab) => {
    setRefused(null);
    void openPictureInPicture().then(
      (window) => onPip({ tabId: tab.id, window }),
      (error: Error) => setRefused(error.message),
    );
  };

  return (
    <>
      {pip &&
        pipTab &&
        createPortal(
          <>
            <PlayerBar tab={pipTab} />
            <PageFrames key={pipTab.id} tab={pipTab} onTab={storeTab} />
          </>,
          pip.window.document.body,
        )}
      {corner && (
        <section
          aria-label="Mini player"
          className="absolute right-3 bottom-3 z-30 flex w-80 flex-col overflow-hidden rounded-xl border border-line bg-card shadow-xl"
        >
          <div className="flex items-center gap-1 border-b border-line px-2 py-1">
            <span className="min-w-0 flex-1 truncate text-xs font-semibold" title={shownTab.url}>
              {shownTab.title || shownTab.url}
            </span>
            <button
              type="button"
              aria-label="Open in the Browser panel"
              title="Open in the Browser panel"
              onClick={onOpen}
              className="flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 hover:bg-neutral-200 hover:text-text"
            >
              <ExternalIcon />
            </button>
            <button
              type="button"
              aria-label="Picture in picture"
              title="Float this tab over every window"
              onClick={() => float(shownTab)}
              className="flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 hover:bg-neutral-200 hover:text-text"
            >
              <PictureInPictureIcon />
            </button>
            <button
              type="button"
              aria-label="Hide the mini player"
              title="Hide until the agent starts on a tab again"
              onClick={() => setDismissed(shownTab.id)}
              className="flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text"
            >
              ×
            </button>
          </div>
          <div className="flex aspect-video flex-col">
            <PageFrames key={shownTab.id} tab={shownTab} onTab={storeTab} />
          </div>
          {shownTab.agent_active && <PlayerBar tab={shownTab} />}
          {refused && (
            <p role="alert" className="m-0 px-2 py-1 text-xs text-accent-700">
              {refused}
            </p>
          )}
        </section>
      )}
    </>
  );
}

function PlayerBar({ tab }: { tab: Tab }) {
  return (
    <div role="status" className="flex flex-none items-center gap-2 bg-neutral-900 px-2.5 py-1 text-[11px] text-bg">
      <span aria-hidden className={`size-2 rounded-full ${tab.agent_active ? 'bg-accent' : 'bg-neutral-500'}`} />
      <span className="min-w-0 truncate">{tab.agent_active ? 'Agent is using this tab' : tab.title || tab.url}</span>
    </div>
  );
}
