import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { consolePx, consoleWindow } from '../../app/ui-store';
import { item, menu } from './item';

/** A row of a context menu, with the shortcut that does the same at its right; `null` draws a divider. */
export type ContextMenuItem = { label: string; hint?: string | null; disabled?: boolean; run: () => void } | null;

/**
 * The console's own right-click menu, at the point the operator clicked (window pixels), drawn in the page body.
 * The first row that can be picked takes the focus; the arrow keys, Home and End move it; Escape, a click outside, a
 * scroll or a resize close it, and focus goes back where it was.
 */
export function ContextMenu({
  at,
  label,
  items,
  onClose,
}: {
  at: { x: number; y: number };
  label: string;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(document.activeElement);
  const [place, setPlace] = useState({ left: consolePx(at.x), top: consolePx(at.y) });

  // A menu that would run past the window's edge opens to the left of or above the point instead.
  useLayoutEffect(() => {
    const box = sheet.current?.getBoundingClientRect();
    if (!box) return;
    const view = consoleWindow();
    const left = consolePx(at.x);
    const top = consolePx(at.y);
    const width = consolePx(box.width);
    const height = consolePx(box.height);
    setPlace({
      left: left + width > view.width - 8 ? Math.max(8, left - width) : left,
      top: top + height > view.height - 8 ? Math.max(8, top - height) : top,
    });
    sheet.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
  }, [at.x, at.y]);

  useEffect(() => {
    const close = () => {
      onClose();
      if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [onClose]);

  const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    const rows = [...(sheet.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])];
    if (!keys.includes(event.key) || rows.length === 0) return;
    event.preventDefault();
    const now = rows.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? rows.length - 1
          : (now + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows[to]?.focus();
  };

  return createPortal(
    <>
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        className="fixed inset-0 z-50 cursor-default"
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <div
        role="menu"
        aria-label={label}
        ref={sheet}
        onKeyDown={onMenuKey}
        style={place}
        className={`fixed z-51 w-56 ${menu}`}
      >
        {items.map((entry, index) =>
          entry === null ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: dividers have no identity of their own
            <hr key={`divider-${index}`} className="my-1 border-0 border-t border-line" />
          ) : (
            <button
              key={entry.label}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              onClick={() => {
                onClose();
                entry.run();
              }}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-[13px] outline-none focus-visible:bg-neutral-200 ${item(false)}`}
            >
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              {entry.hint && <span className="flex-none text-xs text-neutral-600">{entry.hint}</span>}
            </button>
          ),
        )}
      </div>
    </>,
    document.body,
  );
}
