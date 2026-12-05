import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { STEP, usePinch, type ZoomAction, zoomKey } from './pan-zoom';
import { ZoomBar } from './zoom-bar';

const TEXT_MIN = 0.5;
const TEXT_MAX = 3;
const clampText = (scale: number) => Math.min(TEXT_MAX, Math.max(TEXT_MIN, scale));

/**
 * Zoom for text that reflows: the CSS `zoom` of the content, so it re-lays out at the new size and stays sharp, from 50% to
 * 300%. The scroll box keeps the spot under the pinch where it was. A plain wheel scrolls the box itself. Put `ref` on
 * the scroll box (always rendered) and `bind` beside it; the box turns off the browser's scroll anchoring, which would
 * move the scroll a second time.
 */
export function useTextZoom() {
  const ref = useRef<HTMLElement>(null);
  const [scale, setScale] = useState(1);
  const shown = useRef(1);
  const began = useRef(1);
  // The content point under the cursor, held until the new size is on screen and the box can be scrolled to it.
  const anchor = useRef<{ at: { x: number; y: number }; content: { x: number; y: number } } | null>(null);

  const zoomTo = (next: number, at?: { x: number; y: number }) => {
    const box = ref.current;
    const to = clampText(next);
    if (!box || to === shown.current) return;
    const where = at ?? { x: box.clientWidth / 2, y: box.clientHeight / 2 };
    anchor.current ??= {
      at: where,
      content: { x: (box.scrollLeft + where.x) / shown.current, y: (box.scrollTop + where.y) / shown.current },
    };
    shown.current = to;
    setScale(to);
  };
  useLayoutEffect(() => {
    const held = anchor.current;
    const box = ref.current;
    anchor.current = null;
    if (!held || !box) return;
    box.scrollLeft = held.content.x * scale - held.at.x;
    box.scrollTop = held.content.y * scale - held.at.y;
  }, [scale]);

  usePinch(ref, {
    zoom: (factor, at) => zoomTo(shown.current * factor, at),
    gesture: (phase, factor, at) => {
      if (phase === 'start') began.current = shown.current;
      if (phase === 'change') zoomTo(began.current * factor, at);
    },
  });
  const act = (action: ZoomAction) =>
    zoomTo(action === 'in' ? shown.current * STEP : action === 'out' ? shown.current / STEP : 1);
  const bind = {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const action = zoomKey(event);
      if (!action) return;
      event.preventDefault();
      act(action);
    },
  };
  return { ref, bind, scale, act };
}

/**
 * Text in a scroll box under a ZoomBar, zoomed by a trackpad pinch, the bar and the keys + − 0. `buttons` go at the end of
 * the bar and `footer` stays below the box, at its own size.
 */
export function ZoomText({
  children,
  buttons,
  footer,
  label = 'Content',
}: {
  children: ReactNode;
  buttons?: ReactNode;
  footer?: ReactNode;
  label?: string;
}) {
  const { ref, bind, scale, act } = useTextZoom();
  return (
    <div className="flex h-full max-h-[calc(100vh-120px)] min-h-0 w-full flex-col self-start">
      <ZoomBar scale={scale} onAction={act} actual={false}>
        {buttons}
      </ZoomBar>
      <section
        ref={ref}
        {...bind}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll box takes focus so the keys + − 0 zoom it
        tabIndex={0}
        aria-label={`${label}, zoom with pinch, scroll or + and −`}
        className="min-h-0 flex-1 [overflow-anchor:none] overflow-auto outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-info"
      >
        <div style={{ zoom: scale }}>{children}</div>
      </section>
      {footer}
    </div>
  );
}
