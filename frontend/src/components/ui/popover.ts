import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { consoleRect, consoleWindow } from '../../app/ui-store';

/**
 * A panel that floats under or over its button, as the Dropdown's list: placed against the window, so a scrolling pane
 * around the button does not clip it. Escape, a resize, or a scroll that moves the button closes it.
 */
export function usePopover({
  opens = 'down',
  align = 'right',
  matchWidth = false,
}: {
  /** The preferred side; a panel taller than the room there opens on the other side when that has more. */
  opens?: 'up' | 'down';
  /** Which edge of the button the panel lines up with. */
  align?: 'left' | 'right';
  /** At least as wide as the button. */
  matchWidth?: boolean;
} = {}) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  // The panel renders hidden first, so its height is known before it picks a side.
  const [measured, setMeasured] = useState(false);
  const open = place !== null;

  useEffect(() => {
    if (!open) return;
    const close = () => setPlace(null);
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The panel closes; a dialog around it stays.
      event.preventDefault();
      event.stopPropagation();
      close();
      trigger.current?.focus();
    };
    // A scroll anywhere but inside the panel would leave it floating away from its button. One that leaves the button
    // where it was does not, such as the late event of a scroll that brought the button into view before the click.
    const opened = trigger.current?.getBoundingClientRect();
    const scroll = (event: Event) => {
      if (event.target instanceof Node && panel.current?.contains(event.target)) return;
      const now = trigger.current?.getBoundingClientRect();
      if (!opened || !now || Math.abs(now.top - opened.top) > 0.5 || Math.abs(now.left - opened.left) > 0.5) close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || measured) return;
    const read = trigger.current?.getBoundingClientRect();
    const height = panel.current?.scrollHeight;
    if (!read || height === undefined) return;
    const box = consoleRect(read);
    const view = consoleWindow();
    const margin = 8;
    const below = view.height - box.bottom - 4 - margin;
    const above = box.top - 6 - margin;
    const preferred = opens === 'up' ? above : below;
    const other = opens === 'up' ? below : above;
    const side = height <= preferred || preferred >= other ? opens : opens === 'up' ? 'down' : 'up';
    const room = side === 'up' ? above : below;
    setPlace((now) => {
      if (now === null) return now;
      const { top: _top, bottom: _bottom, ...rest } = now;
      // A panel that would run past the window's edge lines up with the button's other edge.
      const width = panel.current?.offsetWidth ?? 0;
      const sideways =
        rest.left !== undefined && box.left + width > view.width - margin
          ? { left: undefined, right: Math.max(margin, view.width - box.right) }
          : rest.right !== undefined && box.right - width < margin
            ? { right: undefined, left: Math.max(margin, box.left) }
            : {};
      return {
        ...rest,
        ...sideways,
        ...(side === 'up' ? { bottom: view.height - box.top + 6 } : { top: box.bottom + 4 }),
        maxHeight: Math.min(320, room),
      };
    });
    setMeasured(true);
  }, [open, measured, opens]);

  const show = () => {
    const read = trigger.current?.getBoundingClientRect();
    if (!read) return;
    const box = consoleRect(read);
    const view = consoleWindow();
    setMeasured(false);
    setPlace({
      ...(opens === 'up' ? { bottom: view.height - box.top + 6 } : { top: box.bottom + 4 }),
      ...(align === 'left' ? { left: box.left } : { right: view.width - box.right }),
      minWidth: matchWidth ? box.width : undefined,
    });
  };

  return {
    trigger,
    panel,
    open,
    /** Shown and placed: the moment to move focus into the panel. */
    ready: open && measured,
    show,
    close: () => setPlace(null),
    /** The panel's `style`: placed, and hidden until measured. */
    style: place ? { ...place, visibility: measured ? undefined : ('hidden' as const) } : undefined,
  };
}
