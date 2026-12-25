import {
  AGENT_PAGE_PATH,
  AGENT_PAGE_READY,
  CONTAIN_SCROLL_FRAGMENT_KEY,
  HTML_RENDER_COLUMN_WIDTH,
  type HtmlRender,
  type HtmlRenderImage,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderHeightFollower,
  htmlRenderResult,
  htmlRenderShortcutsMessage,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderContentHeight,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
} from '@ops-console/shared';
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { CloseIcon, MaximizeIcon } from '../components/ui/icons';
import { htmlRenderDocument, useHtmlRender } from '../lib/agent-pages-queries';
import { isPageShortcut, useHtmlRenderTheme, usePageShortcuts } from './html-render-theme';
import { ImageGallery } from './image-gallery';
import { usePageLinkOpener } from './page-links';

const MAX_REMEMBERED_HEIGHTS = 200;
/** The height each page last reported, so a frame drawn again opens at it before its page loads. */
const rememberedHeights = new Map<string, number>();

function rememberHeight(key: string, height: number) {
  rememberedHeights.delete(key);
  rememberedHeights.set(key, height);
  if (rememberedHeights.size > MAX_REMEMBERED_HEIGHTS) {
    const oldest = rememberedHeights.keys().next().value;
    if (oldest !== undefined) rememberedHeights.delete(oldest);
  }
}

type PageDocument = { html: string; address: string };

/** The page's HTML, and a `blob:` address Save downloads it from, made once and let go with the frame. */
function usePageDocument(
  sessionId: string,
  callId: string,
  wanted: boolean,
): { document: PageDocument | null; failed: boolean } {
  const [state, setState] = useState<{ document: PageDocument | null; failed: boolean }>({
    document: null,
    failed: false,
  });
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    let made: string | null = null;
    htmlRenderDocument(sessionId, callId).then(
      (html) => {
        if (!current) return;
        made = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        setState({ document: { html, address: made }, failed: false });
      },
      () => current && setState({ document: null, failed: true }),
    );
    return () => {
      current = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [sessionId, callId, wanted]);
  return state;
}

/** The box's width, kept as it resizes. */
function useWidth(box: RefObject<HTMLElement | null>, initial: number): number {
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return width;
}

/**
 * A page the agent published with `html_render`, drawn where the call sits in the reply: a sandboxed frame as tall as
 * the page, with a full-screen button. Nothing shows for a call whose page never came.
 */
export function HtmlRenderFrame({
  sessionId,
  callId,
  title,
  streaming,
  onFullscreenChange,
}: {
  sessionId: string;
  callId: string;
  title: string;
  streaming: boolean;
  /** The page is open full screen: the conversation keeps its message drawn until it closes or unmounts. */
  onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const render = useHtmlRender(sessionId, callId, streaming).data;
  const page = usePageDocument(sessionId, callId, render !== undefined);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, HTML_RENDER_COLUMN_WIDTH);
  const key = `${sessionId}:${callId}`;
  // The page's own report wins: fonts here can be taller than the daemon measured, which would scroll the frame.
  const [contentHeight, setContentHeight] = useState(() => rememberedHeights.get(key));
  const [expanded, setExpanded] = useState(false);
  // Tied to the dialog's life, so a frame that unmounts while expanded still lets its message go.
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);
  if (render === undefined) return null;
  const height = htmlRenderFrameHeight(render, width, contentHeight);
  return (
    <div ref={box} className="group/html-render relative" style={{ height }} data-html-render={callId}>
      {page.document !== null ? (
        <>
          <HtmlRenderDocument
            html={page.document.html}
            title={render.title || title}
            className="block size-full"
            containScroll
            onContentHeight={(next) => {
              rememberHeight(key, next);
              setContentHeight(next);
            }}
          />
          <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity duration-150 group-hover/html-render:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <Button
              icon
              aria-label="Open full screen"
              title="Open full screen"
              className="size-7 bg-card/80 p-0 backdrop-blur"
              onClick={() => setExpanded(true)}
            >
              <MaximizeIcon />
            </Button>
            <a
              href={page.document.address}
              download={htmlRenderFileName(render.title || title)}
              className="flex h-7 items-center rounded-md border border-line bg-card/80 px-2 text-xs text-neutral-700 no-underline backdrop-blur hover:text-text"
            >
              Save
            </a>
          </div>
          {expanded && (
            <HtmlRenderDialog html={page.document.html} render={render} onClose={() => setExpanded(false)} />
          )}
        </>
      ) : page.failed ? (
        <p className="m-0 flex size-full items-center justify-center text-xs text-neutral-600">
          Unable to load {render.title || title}
        </p>
      ) : null}
    </div>
  );
}

const ZOOMS = { min: 0.5, max: 2, step: 0.25 };

/**
 * The page full screen: as wide as the widest the daemon measures, zoomable from 50% to 200%. Zoom divides the page's
 * layout width, so the page reflows to fill the card at every level, and only the card scrolls.
 */
export function HtmlRenderDialog({ html, render, onClose }: { html: string; render: HtmlRender; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [contentHeight, setContentHeight] = useState<number>();
  const width = useWidth(measure, HTML_RENDER_COLUMN_WIDTH);
  const height = htmlRenderFrameHeight(render, width / zoom, contentHeight);

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    frame.current?.focus();
    return () => box.close();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-label={`Expanded ${render.title} preview`}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(92vw,1176px)] overflow-visible border-0 bg-transparent p-0 text-text backdrop:bg-scrim/70"
    >
      <div className="relative">
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="absolute -top-10 right-0 flex size-8 cursor-pointer items-center justify-center rounded-full border-0 bg-card/90 p-0 text-text"
        >
          <CloseIcon />
        </button>
        <div className="max-h-[min(86vh,calc(100vh-160px))] overflow-y-auto overscroll-contain rounded-lg bg-bg p-4 shadow-2xl ring-1 ring-line [scrollbar-gutter:stable]">
          <div ref={measure}>
            <div style={{ zoom, height }}>
              <HtmlRenderDocument
                frameRef={frame}
                html={html}
                title={render.title}
                className="block size-full outline-none"
                onContentHeight={setContentHeight}
                onUnhandledEscape={onClose}
              />
            </div>
          </div>
        </div>
        <div className="mt-2 flex min-w-0 items-center justify-center gap-3 text-xs text-white/85">
          <span className="truncate">{render.title}</span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              className="px-2.5 py-1 text-xs"
              aria-label="Zoom out"
              disabled={zoom <= ZOOMS.min}
              onClick={() => setZoom((value) => value - ZOOMS.step)}
            >
              −
            </Button>
            <Button className="px-2.5 py-1 text-xs" aria-label="Reset zoom" onClick={() => setZoom(1)}>
              {Math.round(zoom * 100)}%
            </Button>
            <Button
              className="px-2.5 py-1 text-xs"
              aria-label="Zoom in"
              disabled={zoom >= ZOOMS.max}
              onClick={() => setZoom((value) => value + ZOOMS.step)}
            >
              +
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

/**
 * The page in a sandboxed frame. `allow-scripts` and `allow-forms` but never `allow-same-origin`: the page has an opaque
 * origin, so it cannot reach the console's session, storage or API. The frame loads `AGENT_PAGE_PATH`, whose policy lets
 * the page's scripts run, and gets the HTML each time that page asks. It keeps the address it first loads.
 * The page's bootstrap reports its height, links, images, Escape and the console's shortcuts; links, keys and images
 * need the frame focused and recent input from the reader, so a page cannot open anything as it loads.
 */
export function HtmlRenderDocument({
  html,
  title,
  frameRef,
  className = '',
  onContentHeight,
  onUnhandledEscape,
  containScroll = false,
}: {
  html: string;
  title: string;
  frameRef?: RefObject<HTMLIFrameElement | null>;
  className?: string;
  onContentHeight?: (height: number) => void;
  onUnhandledEscape?: () => void;
  /** Keeps the page's `scrollIntoView` calls inside the frame, for a frame inline in the reply. */
  containScroll?: boolean;
}) {
  const theme = useHtmlRenderTheme();
  const ownFrame = useRef<HTMLIFrameElement>(null);
  const frame = frameRef ?? ownFrame;
  const [address] = useState(
    () =>
      `${AGENT_PAGE_PATH}${htmlRenderThemeFragment(theme)}${containScroll ? `&${CONTAIN_SCROLL_FRAGMENT_KEY}` : ''}`,
  );
  const [loaded, setLoaded] = useState(false);
  const [gallery, setGallery] = useState<{ images: HtmlRenderImage[]; index: number } | null>(null);
  const [follow] = useState(htmlRenderHeightFollower);
  const { shortcuts, blocked } = usePageShortcuts();
  const openLink = usePageLinkOpener();
  const latest = useRef({ onContentHeight, onUnhandledEscape, shortcuts, blocked, gallery, openLink });
  latest.current = { onContentHeight, onUnhandledEscape, shortcuts, blocked, gallery, openLink };

  const postTheme = () => frame.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), '*');
  const postShortcuts = () =>
    frame.current?.contentWindow?.postMessage(htmlRenderShortcutsMessage(shortcuts, blocked), '*');
  // biome-ignore lint/correctness/useExhaustiveDependencies: posts the theme each time it changes
  useEffect(postTheme, [theme]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: posts the shortcuts each time they change
  useEffect(postShortcuts, [shortcuts, blocked]);

  // At commit, before passive effects: a fast page posts its first height as soon as it loads.
  useLayoutEffect(() => {
    const element = frame.current;
    if (element === null) return;
    const view = element.ownerDocument.defaultView ?? window;
    const onMessage = (event: MessageEvent) => {
      if (event.source === null || event.source !== element.contentWindow) return;
      if (event.data === AGENT_PAGE_READY) {
        element.contentWindow?.postMessage(html, '*');
        return;
      }
      const now = latest.current;
      const height = readHtmlRenderContentHeight(event.data);
      if (height !== undefined) {
        now.onContentHeight?.(follow(height, event.timeStamp));
        return;
      }
      if (element.ownerDocument.activeElement !== element) return;
      const key = readHtmlRenderKeyDown(event.data);
      // Escape grants no user activation.
      if (key?.key === 'Escape') {
        if (now.gallery === null) now.onUnhandledEscape?.();
        return;
      }
      if (view.navigator.userActivation?.isActive === false) return;
      const link = readHtmlRenderLinkRequest(event.data);
      if (link !== undefined) {
        now.openLink(link.url);
        element.contentWindow?.postMessage(htmlRenderResult(link.id), '*');
        return;
      }
      if (key !== undefined) {
        if (isPageShortcut(key, now.shortcuts, now.blocked)) {
          element.dispatchEvent(new view.KeyboardEvent('keydown', { ...key, view, bubbles: true, cancelable: true }));
        }
        return;
      }
      const images = readHtmlRenderImageRequest(event.data);
      if (images !== undefined) setGallery(images);
    };
    view.addEventListener('message', onMessage);
    return () => view.removeEventListener('message', onMessage);
  }, [frame, follow, html]);

  return (
    <>
      <iframe
        ref={frame as RefObject<HTMLIFrameElement>}
        src={address}
        title={title}
        sandbox="allow-scripts allow-forms"
        // A page's video or image viewer may take the screen.
        allow="fullscreen"
        loading={onUnhandledEscape === undefined ? 'lazy' : 'eager'}
        onLoad={(event) => {
          setLoaded(true);
          const element = event.currentTarget;
          if (onUnhandledEscape !== undefined && element.ownerDocument.activeElement === element) {
            element.contentWindow?.focus();
          }
          // A theme change while the page loaded, and the shortcuts, reach it now.
          postTheme();
          postShortcuts();
        }}
        // The blank document matches the light scheme so a dark page does not flash white; after load it follows.
        className={`border-0 ${className}`}
        style={loaded ? { colorScheme: theme.appearance } : { colorScheme: 'light' }}
      />
      {gallery !== null && (
        <ImageGallery images={gallery.images} index={gallery.index} onClose={() => setGallery(null)} />
      )}
    </>
  );
}
