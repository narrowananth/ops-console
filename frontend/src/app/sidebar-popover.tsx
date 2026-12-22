import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { PillLink } from '../agent-runs/run-controls';
import { consoleRect, consoleWindow } from './ui-store';

/**
 * The state of a popover that opens beside the sidebar from a button in its footer: the agent runs tray and the agent
 * accounts. It closes on any navigation, whatever its address (a link back to the page already open too), on a click
 * outside and on Escape, which hands focus back to the button; an open confirm dialog inside takes the Escape first.
 * `room` is the height between the button's bottom edge and the top of the window, capped at 70% of it, since the
 * popover grows up from the button.
 */
export function useSidebarPopover() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  const location = useLocation();

  // biome-ignore lint/correctness/useExhaustiveDependencies: any navigation closes the popover; `key` changes on each
  useEffect(() => setOpen(false), [location.key, location.pathname, location.search]);
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const view = consoleWindow();
      const read = box.current?.getBoundingClientRect();
      const bottom = read ? consoleRect(read).bottom : view.height;
      setRoom(Math.max(240, Math.min(bottom - 12, view.height * 0.7)));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    // Runs after the link's own handler has started the navigation, so a link to the open page closes it too.
    const followed = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a[href]');
      const plain = event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
      if (link && plain && !link.getAttribute('target') && box.current?.contains(link)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || box.current?.querySelector('dialog[open]')) return;
      setOpen(false);
      if (box.current?.contains(document.activeElement)) trigger.current?.focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('click', followed);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('click', followed);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, box, trigger, room };
}

/**
 * The popover itself. It starts 22px right of its button's box: the footer pads 14px, so it clears the sidebar's edge by
 * 8px and never overlaps it, open or collapsed. `width` is a Tailwind width class.
 */
export function SidebarPopover({
  label,
  room,
  width,
  children,
}: {
  label: string;
  room: number | null;
  width: string;
  children: ReactNode;
}) {
  return (
    <div
      role="dialog"
      data-slot="popover"
      aria-label={label}
      style={room === null ? undefined : { maxHeight: room }}
      className={`absolute bottom-0 left-full z-50 ml-5.5 flex max-h-[70vh] flex-col overflow-hidden rounded-2xl border border-line bg-popover shadow-lg ${width}`}
    >
      {children}
    </div>
  );
}

function OpenIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/**
 * The header row both popovers share: the title with an optional count, then the popover's own buttons (`children`),
 * then an icon link out to its page. `bordered` draws the rule under it when nothing else does.
 */
export function PopoverHeader({
  title,
  count,
  to,
  openLabel,
  openTitle,
  bordered = false,
  children,
}: {
  title: string;
  count?: number;
  to: string;
  openLabel: string;
  openTitle: string;
  bordered?: boolean;
  children?: ReactNode;
}) {
  return (
    <header
      className={`flex flex-none flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 ${bordered ? 'border-b border-divider' : ''}`}
    >
      <b className="text-[14px]">{title}</b>
      {count !== undefined && <span className="font-mono text-[11px] text-neutral-700">{count}</span>}
      <span className="flex-1" />
      {children}
      <PillLink to={to} aria-label={openLabel} title={openTitle} className="size-7.5 justify-center p-0!">
        <OpenIcon />
      </PillLink>
    </header>
  );
}
