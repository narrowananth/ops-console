import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { consoleRect, consoleWindow } from '../app/ui-store';
import { item, menu } from '../components/ui/item';

/**
 * A button that opens a floating menu under it, right edge to right edge. The menu is drawn in the page body, so a
 * panel that clips or contains its contents (`overflow`, `content-visibility`, a transform) neither cuts it nor moves
 * it; a scroll or a resize closes it, as does Escape and a click outside. Open, the first item takes the focus and the
 * arrow keys, Home and End move it between the items.
 */
export function MenuButton({
  label,
  title,
  disabled = false,
  className = '',
  width = 'w-64',
  opens = 'down',
  icon = false,
  face,
  children,
  menuChildren,
}: {
  label: string;
  title?: string;
  disabled?: boolean;
  className?: string;
  width?: string;
  opens?: 'up' | 'down';
  /** A bare square for an icon, in place of the bordered button. */
  icon?: boolean;
  /** The button's own classes, in place of both looks, for a face such as a card. */
  face?: string;
  /** The button's face. */
  children: ReactNode;
  menuChildren: (close: () => void) => ReactNode;
}) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  /** The place above the button, taken when a menu opening down does not fit under it. */
  const above = useRef<CSSProperties | null>(null);
  /** The button's left edge, where a menu too wide to open leftward starts instead. */
  const left = useRef<number | null>(null);
  const open = place !== null;

  useLayoutEffect(() => {
    if (!place || !sheet.current) return;
    // Wider than the room left of the button's right edge, as under a narrow sidebar button: it opens from the
    // button's left edge instead, so no part of it runs off the window.
    const start = left.current;
    if (place.right !== undefined && start !== null && consoleRect(sheet.current.getBoundingClientRect()).left < 8) {
      const { right: _right, ...rest } = place;
      setPlace({ ...rest, left: start });
      return;
    }
    const room = place.top === undefined ? undefined : Number(place.maxHeight);
    const up = above.current;
    if (room === undefined || !up) return;
    if (sheet.current.scrollHeight > room && Number(up.maxHeight) > room)
      setPlace(place.left === undefined ? up : { ...up, right: undefined, left: place.left });
  }, [place]);

  useEffect(() => {
    if (!open) return;
    const close = () => setPlace(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      trigger.current?.focus();
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest('[data-menu-button]'))) close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  // The keyboard lands in the menu once it is drawn where it fits.
  useEffect(() => {
    if (open)
      sheet.current?.querySelector<HTMLElement>('[role^=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
  }, [open]);

  const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    const items = [...(sheet.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? [])];
    if (!keys.includes(event.key) || items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[to]?.focus();
  };

  const toggle = () => {
    const read = trigger.current?.getBoundingClientRect();
    if (open || !read) return setPlace(null);
    const box = consoleRect(read);
    const view = consoleWindow();
    left.current = Math.max(8, box.left);
    const right = Math.max(8, view.width - box.right);
    const up = { bottom: view.height - box.top + 4, right, maxHeight: box.top - 16 };
    // A menu opening down that runs past the foot of the window opens up instead, once drawn and measured.
    above.current = up;
    setPlace(opens === 'up' ? up : { top: box.bottom + 4, right, maxHeight: view.height - box.bottom - 16 });
  };

  return (
    <div className={`relative flex-none ${className}`}>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={title}
        disabled={disabled}
        onClick={toggle}
        className={
          face ??
          (icon
            ? `flex size-7 cursor-pointer items-center justify-center rounded-md border-0 p-0 text-neutral-700 transition-colors hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 ${open ? 'bg-neutral-200' : 'bg-transparent'}`
            : `flex cursor-pointer items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1 text-xs text-text transition-colors hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-50 ${open ? 'border-accent-400' : 'border-line'}`)
        }
      >
        {children}
      </button>
      {place &&
        createPortal(
          <>
            <button
              type="button"
              aria-hidden
              tabIndex={-1}
              className="fixed inset-0 z-50 cursor-default"
              onClick={() => setPlace(null)}
            />
            <div
              role="menu"
              aria-label={label}
              ref={sheet}
              data-menu-button
              onKeyDown={onMenuKey}
              style={place}
              className={`fixed z-51 max-w-[calc(100vw-16px)] overflow-auto ${menu} ${width}`}
            >
              {menuChildren(() => setPlace(null))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

/** A row in a `MenuButton`'s menu. Give `selected` for a choice among several: the picked one is ticked. */
export function MenuItem({
  selected,
  disabled = false,
  hint,
  title,
  onClick,
  children,
}: {
  selected?: boolean;
  disabled?: boolean;
  /** Small text at the right edge, such as a size. */
  hint?: string;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: a choice among several is a menuitemradio, which takes aria-checked
    <button
      type="button"
      role={selected === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={selected}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-[13px] outline-none focus-visible:bg-neutral-200 ${item(selected === true)}`}
    >
      <span className={`min-w-0 flex-1 truncate ${selected ? 'font-semibold' : ''}`}>{children}</span>
      {hint && <span className="flex-none font-mono text-xs text-neutral-600">{hint}</span>}
      {selected !== undefined && (
        <span aria-hidden className={`w-3 flex-none text-xs ${selected ? 'text-accent' : 'invisible'}`}>
          ✓
        </span>
      )}
    </button>
  );
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return (
    <div className="px-2.5 pt-1.5 pb-1 text-xs font-semibold tracking-[0.06em] text-neutral-600 uppercase">
      {children}
    </div>
  );
}
