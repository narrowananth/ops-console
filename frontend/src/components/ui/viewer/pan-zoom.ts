import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { consolePx } from '../../../app/ui-store';
import { wheelPixels } from '../../../browser/input';

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
/** The content's top left corner in the box, in pixels, and its scale. */
export type View = { scale: number; x: number; y: number };
/** The box the content shows in, and the content's own size. */
export type Stage = { box: Size; content: Size };
export type ZoomAction = 'in' | 'out' | 'fit' | 'actual';

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
/** One press of a + or − button or key. */
export const STEP = 1.25;
const MARGIN = 16;
/** A mouse wheel notch reports 100 where a trackpad pinch reports a few, so a notch is capped to one firm step. */
const PINCH_CAP = 50;

export const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The zoom factor of one ctrl+wheel event, which is how Chrome, Edge and Firefox report a trackpad pinch. */
export const pinchFactor = (deltaY: number) => Math.exp(-Math.max(-PINCH_CAP, Math.min(PINCH_CAP, deltaY)) / 100);

/** The zoom a key asks for: + − 0 and 1, with no modifier held. */
export function zoomKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): ZoomAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === '+' || event.key === '=') return 'in';
  if (event.key === '-') return 'out';
  if (event.key === '0') return 'fit';
  return event.key === '1' ? 'actual' : null;
}

/** The scale of a scaled frame after `action`: Fit and 100% are one there. */
export const framedScale = (scale: number, action: ZoomAction) =>
  action === 'in' ? clampScale(scale * STEP) : action === 'out' ? clampScale(scale / STEP) : 1;

/** Keeps the content in the box: centred on an axis where it is smaller, edge to edge where it is larger. */
function settle(view: View, { box, content }: Stage): View {
  const axis = (offset: number, room: number, length: number) => {
    const shown = length * view.scale;
    return shown <= room ? (room - shown) / 2 : Math.min(0, Math.max(room - shown, offset));
  };
  return { scale: view.scale, x: axis(view.x, box.width, content.width), y: axis(view.y, box.height, content.height) };
}

/** All of the content in the box with a margin, and never larger than its own size. */
function fitView(stage: Stage): View {
  const { box, content } = stage;
  const scale = Math.min(1, (box.width - 2 * MARGIN) / content.width, (box.height - 2 * MARGIN) / content.height);
  return settle({ scale: clampScale(scale), x: 0, y: 0 }, stage);
}

/** `view` zoomed by `factor`, with the content point under `at` (box coordinates) staying under it. */
function zoomAt(view: View, factor: number, at: Point, stage: Stage): View {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return settle({ scale, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio }, stage);
}

const panBy = (view: View, dx: number, dy: number, stage: Stage): View =>
  settle({ ...view, x: view.x + dx, y: view.y + dy }, stage);

/** Safari's pinch events. `scale` is the change since `gesturestart`. */
type GestureEvent = Event & { scale: number; clientX: number; clientY: number };
const GESTURES = ['gesturestart', 'gesturechange', 'gestureend'];

type Pinch = {
  /** A Ctrl wheel, a trackpad pinch in Chrome, Edge and Firefox: this event's zoom factor, around `at` in the box. */
  zoom: (factor: number, at: Point) => void;
  /** Safari's pinch: the factor since the gesture began. */
  gesture: (phase: 'start' | 'change' | 'end', factor: number, at: Point) => void;
  /** A wheel without Ctrl. Given, it owns the wheel and the page does not scroll; left out, the box scrolls itself. */
  scroll?: (event: WheelEvent) => void;
};

/**
 * Listens on `ref` for a trackpad pinch and calls `zoom` or `gesture`, and stops the browser's own page zoom there. The
 * listeners are native: React's onWheel is passive, so it cannot stop the page behind the Viewer from zooming. `ref` must
 * sit on an element that is always rendered.
 */
export function usePinch(ref: RefObject<HTMLElement | null>, handlers: Pinch) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const target = ref.current;
    if (!target) return;
    const at = (event: { clientX: number; clientY: number }): Point => {
      const rect = target.getBoundingClientRect();
      // Window pixels to the console's own, which the display size may zoom.
      return { x: consolePx(event.clientX - rect.left), y: consolePx(event.clientY - rect.top) };
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();
        latest.current.zoom(pinchFactor(wheelPixels(event, target.clientHeight).y), at(event));
      } else if (latest.current.scroll) {
        event.preventDefault();
        latest.current.scroll(event);
      }
    };
    const onGesture = (event: Event) => {
      event.preventDefault();
      const { type, scale } = event as GestureEvent;
      const phase = type === 'gesturestart' ? 'start' : type === 'gesturechange' ? 'change' : 'end';
      latest.current.gesture(phase, scale, at(event as GestureEvent));
    };
    target.addEventListener('wheel', onWheel, { passive: false });
    for (const name of GESTURES) target.addEventListener(name, onGesture);
    return () => {
      target.removeEventListener('wheel', onWheel);
      for (const name of GESTURES) target.removeEventListener(name, onGesture);
    };
  }, [ref]);
}

/**
 * Pan and zoom for content of a known size in a box: a trackpad pinch zooms around the cursor, a plain wheel and a drag
 * pan (a drag only with `drag`, which a video's controls would not survive), a double click toggles Fit and 100%, and
 * + − 0 1 work with the box focused. Put `ref` on a box that is always rendered and `bind` beside it, and draw the
 * content at `view`. Fit follows the box until the operator zooms or pans. `view` is null until the box is measured.
 */
export function usePanZoom(content: Size | null, { drag: draggable = true }: { drag?: boolean } = {}) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);
  // Null is Fit.
  const [chosen, setChosen] = useState<View | null>(null);
  const drag = useRef<Point | null>(null);
  const pinch = useRef<View | null>(null);

  const stage = box && content ? { box, content } : null;
  const view = stage ? (chosen ? settle(chosen, stage) : fitView(stage)) : null;
  // The listeners below outlive a render, so they read what the last one drew.
  const drawn = useRef<{ stage: Stage; view: View } | null>(null);
  drawn.current = stage && view ? { stage, view } : null;

  /** Changes the view on screen; a change that moves nothing keeps Fit. */
  const move = (change: (view: View, stage: Stage) => View) => {
    const at = drawn.current;
    if (!at) return;
    const next = change(at.view, at.stage);
    if (next.scale === at.view.scale && next.x === at.view.x && next.y === at.view.y) return;
    drawn.current = { stage: at.stage, view: next };
    setChosen(next);
  };
  const pointOf = (event: { clientX: number; clientY: number }): Point => {
    const rect = ref.current?.getBoundingClientRect();
    return { x: consolePx(event.clientX - (rect?.left ?? 0)), y: consolePx(event.clientY - (rect?.top ?? 0)) };
  };
  /** Zooms around `at`, the box's middle when not given. */
  const act = (action: ZoomAction, at?: Point) => {
    if (action === 'fit') {
      setChosen(null);
      return;
    }
    move((shown, around) => {
      const to = at ?? { x: around.box.width / 2, y: around.box.height / 2 };
      return zoomAt(shown, action === 'actual' ? 1 / shown.scale : action === 'in' ? STEP : 1 / STEP, to, around);
    });
  };

  usePinch(ref, {
    zoom: (factor, at) => move((shown, around) => zoomAt(shown, factor, at, around)),
    gesture: (phase, factor, at) => {
      if (phase === 'start') pinch.current = drawn.current?.view ?? null;
      const start = pinch.current;
      if (phase === 'change' && start) move((_, around) => zoomAt(start, factor, at, around));
      if (phase === 'end') pinch.current = null;
    },
    scroll: (event) =>
      move((shown, around) => {
        const travel = wheelPixels(event, around.box.height);
        return panBy(shown, -travel.x, -travel.y, around);
      }),
  });
  useEffect(() => {
    const target = ref.current;
    if (!target) return;
    const watch = new ResizeObserver(([entry]) => {
      if (entry) setBox({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    watch.observe(target);
    return () => watch.disconnect();
  }, []);

  const pannable =
    draggable &&
    stage !== null &&
    view !== null &&
    (view.scale * stage.content.width > stage.box.width || view.scale * stage.content.height > stage.box.height);
  const bind = {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !pannable) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, y: event.clientY };
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const from = drag.current;
      if (!from) return;
      drag.current = { x: event.clientX, y: event.clientY };
      move((shown, around) =>
        panBy(shown, consolePx(event.clientX - from.x), consolePx(event.clientY - from.y), around),
      );
    },
    onPointerUp: () => {
      drag.current = null;
    },
    onPointerCancel: () => {
      drag.current = null;
    },
    onDoubleClick: (event: { clientX: number; clientY: number }) =>
      chosen === null ? act('actual', pointOf(event)) : act('fit'),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      const action = zoomKey(event);
      if (!action) return;
      event.preventDefault();
      act(action);
    },
  };

  return { ref, bind, view, pannable, act };
}
