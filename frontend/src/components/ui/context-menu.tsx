import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { consolePx, consoleRect, consoleWindow } from '../../app/ui-store';
import { item, menu } from './item';

/** One row of a right-click menu: an action, a heading over the rows after it, or a line between groups. */
export type ContextMenuEntry =
  | {
      label: string;
      onSelect: () => void;
      /** Small text at the right edge: a shortcut, or where the action goes. */
      hint?: string;
      icon?: ReactNode;
      disabled?: boolean;
      title?: string;
      /** A choice among several: the picked one is ticked. */
      selected?: boolean;
    }
  | { heading: string }
  | { separator: true };

type Open = { x: number; y: number; label: string; entries: ContextMenuEntry[]; back: HTMLElement | null };

const useContextMenuStore = create<{ open: Open | null; set: (open: Open | null) => void }>((set) => ({
  open: null,
  set: (open) => set({ open }),
}));

/** Opens a menu of `entries` at the point, in console pixels; the rows that are only lines or headings never open one alone. */
export function openContextMenu(at: { x: number; y: number }, label: string, entries: ContextMenuEntry[]): void {
  if (!entries.some((entry) => 'onSelect' in entry)) return;
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  useContextMenuStore.getState().set({ ...at, label, entries, back });
}

/**
 * The handlers that open a right-click menu on an element: a right click at the pointer, and Shift+F10 or the Context
 * Menu key at the element's corner. `entries` is read when the menu opens, so it may hold what changed since.
 * The browser's own menu stays for text the operator selected inside an editable field.
 */
export function contextMenuHandlers(label: string, entries: () => ContextMenuEntry[]) {
  return {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      const list = entries();
      if (!list.some((entry) => 'onSelect' in entry)) return;
      event.preventDefault();
      event.stopPropagation();
      openContextMenu({ x: consolePx(event.clientX), y: consolePx(event.clientY) }, label, list);
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
      const list = entries();
      if (!list.some((entry) => 'onSelect' in entry)) return;
      event.preventDefault();
      event.stopPropagation();
      const box = consoleRect(event.currentTarget.getBoundingClientRect());
      openContextMenu({ x: box.left + 8, y: box.bottom }, label, list);
    },
  };
}

/**
 * The one right-click menu of the page, drawn over everything at the point it opened. Escape, a click outside, a
 * scroll or a resize closes it; the arrow keys, Home and End move between its rows, and the focus goes back where it
 * was.
 */
export function ContextMenuLayer() {
  const open = useContextMenuStore((state) => state.open);
  const set = useContextMenuStore((state) => state.set);
  const sheet = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  const close = (refocus = true) => {
    const back = open?.back;
    set(null);
    if (refocus && back?.isConnected) back.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open || !sheet.current) {
      setPlace(null);
      return;
    }
    const view = consoleWindow();
    const { width, height } = consoleRect(sheet.current.getBoundingClientRect());
    setPlace({
      left: Math.max(8, Math.min(open.x, view.width - width - 8)),
      top: Math.max(8, open.y + height + 8 > view.height ? open.y - height : open.y),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    sheet.current?.querySelector<HTMLElement>('[role^=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
    const shut = () => set(null);
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const back = open.back;
      set(null);
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node && sheet.current?.contains(event.target))) shut();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', shut);
    window.addEventListener('blur', shut);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', shut);
      window.removeEventListener('blur', shut);
    };
  }, [open, set]);

  if (!open) return null;
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    const rows = [...(sheet.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? [])];
    if (!keys.includes(event.key) || rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? rows.length - 1
          : (at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows[to]?.focus();
  };
  return createPortal(
    <>
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        className="fixed inset-0 z-60 cursor-default"
        onClick={() => close()}
        onContextMenu={(event) => {
          event.preventDefault();
          close();
        }}
      />
      <div
        ref={sheet}
        role="menu"
        data-slot="popover"
        aria-label={open.label}
        onKeyDown={onMenuKey}
        style={place ?? { left: open.x, top: open.y, visibility: 'hidden' }}
        className={`fixed z-61 max-h-[calc(100vh-16px)] w-64 max-w-[calc(100vw-16px)] overflow-auto ${menu}`}
      >
        {open.entries.map((entry, at) =>
          'separator' in entry ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
            <hr key={at} className="my-1 border-0 border-t border-line" />
          ) : 'heading' in entry ? (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
              key={at}
              className="px-2.5 pt-1.5 pb-1 text-xs font-semibold tracking-[0.06em] text-neutral-600 uppercase"
            >
              {entry.heading}
            </div>
          ) : (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: a choice among several is a menuitemradio, which takes aria-checked
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
              key={at}
              type="button"
              role={entry.selected === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={entry.selected}
              disabled={entry.disabled}
              title={entry.title}
              onClick={() => {
                close(false);
                entry.onSelect();
              }}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-[13px] outline-none focus-visible:bg-neutral-200 ${item(false)}`}
            >
              {entry.icon && <span className="flex w-4 flex-none justify-center text-neutral-700">{entry.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              {entry.hint && <span className="flex-none font-mono text-xs text-neutral-600">{entry.hint}</span>}
              {entry.selected !== undefined && (
                <span aria-hidden className={`w-3 flex-none text-xs ${entry.selected ? 'text-accent' : 'invisible'}`}>
                  ✓
                </span>
              )}
            </button>
          ),
        )}
      </div>
    </>,
    document.body,
  );
}
