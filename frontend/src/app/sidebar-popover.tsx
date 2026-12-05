import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * The state of a popover that opens beside the sidebar from a button in its footer: the agent runs tray and the Claude
 * accounts. Moving to another page, a click outside and Escape close it, and Escape hands focus back to the button. An
 * open confirm dialog inside takes the Escape first. `room` is the height between the button's bottom edge and the top
 * of the window, since the popover grows up from the button.
 */
export function useSidebarPopover() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  const location = useLocation();

  // biome-ignore lint/correctness/useExhaustiveDependencies: moving to another page closes the popover
  useEffect(() => setOpen(false), [location.pathname, location.search]);
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => setRoom(Math.max(240, (box.current?.getBoundingClientRect().bottom ?? window.innerHeight) - 12));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || box.current?.querySelector('dialog[open]')) return;
      setOpen(false);
      if (box.current?.contains(document.activeElement)) trigger.current?.focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', away);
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
      aria-label={label}
      style={room === null ? undefined : { maxHeight: room }}
      className={`absolute bottom-0 left-full z-50 ml-5.5 flex max-h-[85vh] flex-col overflow-hidden rounded-2xl border border-line bg-popover shadow-lg ${width}`}
    >
      {children}
    </div>
  );
}
