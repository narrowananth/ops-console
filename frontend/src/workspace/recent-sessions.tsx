import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCommand } from '../keybindings/commands';
import { useInboxSessions } from '../lib/queries';
import { sessionPath } from './links';
import { useSessionNavigation } from './session-navigation';

type Open = { index: number; modifier: 'Control' | 'Meta' | 'Alt' };

/**
 * The recent-Session switcher (t3code `thread.recent.next` and `.previous`, unassigned by default). A shortcut with
 * Ctrl, Cmd or Alt held shows the visited Sessions, newest first: pressing it again or Tab moves on, Shift+Tab back,
 * letting go of the modifier opens the one picked, and Escape cancels. A shortcut with no modifier opens the next one
 * at once.
 */
export function RecentSessionSwitcher() {
  const recent = useSessionNavigation((state) => state.recent);
  const sessions = useInboxSessions();
  const navigate = useNavigate();
  const [open, setOpen] = useState<Open | null>(null);
  const known = recent.filter((id) => sessions.data?.some((session) => session.id === id));
  const latest = useRef({ open, known });
  latest.current = { open, known };

  const step = (by: 1 | -1) => (event: KeyboardEvent) => {
    if (known.length < 2) return false;
    if (open) {
      setOpen({ ...open, index: (open.index + by + known.length) % known.length });
      return;
    }
    const modifier = event.ctrlKey ? 'Control' : event.metaKey ? 'Meta' : event.altKey ? 'Alt' : null;
    const index = (by + known.length) % known.length;
    if (modifier === null) {
      const target = known[index];
      if (target) navigate(sessionPath(target));
      return;
    }
    setOpen({ index, modifier });
  };
  useCommand('session.recent.next', step(1));
  useCommand('session.recent.previous', step(-1));

  useEffect(() => {
    if (!open) return;
    const finish = (go: boolean) => {
      const { open: now, known: list } = latest.current;
      setOpen(null);
      const target = now ? list[now.index] : undefined;
      if (go && target) navigate(sessionPath(target));
    };
    const onDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      } else if (event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        const { open: now, known: list } = latest.current;
        if (now) setOpen({ ...now, index: (now.index + (event.shiftKey ? -1 : 1) + list.length) % list.length });
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.key === latest.current.open?.modifier) finish(true);
    };
    // The window losing focus lets go of every key.
    const onBlur = () => finish(false);
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, navigate]);

  if (!open) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-60 flex items-start justify-center pt-[15vh]">
      <ul
        aria-label="Recent Sessions"
        className="pointer-events-auto m-0 w-[min(28rem,90vw)] list-none rounded-xl border border-line bg-popover p-1.5 shadow-lg"
      >
        {known.map((id, index) => {
          const session = sessions.data?.find((one) => one.id === id);
          return (
            <li
              key={id}
              aria-current={index === open.index ? 'true' : undefined}
              className={`truncate rounded-md px-3 py-1.5 text-sm ${index === open.index ? 'bg-accent-100 font-semibold text-accent-900' : 'text-text'}`}
            >
              {session?.title ?? id}
              {index === 0 && <span className="ml-2 text-xs font-normal text-neutral-700">open now</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
