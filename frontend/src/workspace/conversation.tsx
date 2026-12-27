import type { Message } from '@ops-console/shared';
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { TimelineHandle } from '../agents/timeline';
import { useCommand } from '../keybindings/commands';
import { useAddress } from '../lib/remember';

/** How close to the end, in pixels, still counts as reading the newest message. */
const AT_END_PX = 48;

/**
 * Keeps a conversation at its newest message: when it opens, and as messages arrive or stream while the operator is
 * at the end. Scrolled up to read, it stays put until they scroll back down. The nodes live in state, so the observer
 * is made in an effect and outlives React's development double mount.
 */
export function useFollowLatest() {
  const following = useRef(true);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);
  // False once the operator has scrolled up to read; the "Scroll to end" button shows then.
  const [atEnd, setAtEnd] = useState(true);
  useEffect(() => {
    if (!scroller || !content) return;
    const toEnd = () => {
      if (following.current) scroller.scrollTop = scroller.scrollHeight;
      else setAtEnd(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_END_PX);
    };
    const observer = new ResizeObserver(toEnd);
    observer.observe(scroller);
    observer.observe(content);
    toEnd();
    return () => observer.disconnect();
  }, [scroller, content]);
  const onScroll = useCallback(() => {
    if (!scroller) return;
    following.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_END_PX;
    setAtEnd(following.current);
  }, [scroller]);
  const scrollToEnd = useCallback(() => {
    if (!scroller) return;
    following.current = true;
    // At once, not smooth: the rows on the way get their real heights as they draw, and that stops a smooth scroll.
    scroller.scrollTop = scroller.scrollHeight;
  }, [scroller]);
  /** The operator jumps elsewhere: a message that changes size on the way must not pull the view back to the end. */
  const release = useCallback(() => {
    following.current = false;
    setAtEnd(false);
  }, []);
  return { scroller, content, setScroller, setContent, onScroll, atEnd, scrollToEnd, release };
}

/** A button over the conversation's bottom edge while the operator is scrolled up; it jumps back to the newest message. */
export function ScrollToEnd({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-divider bg-card px-3.5 py-1.5 text-xs font-medium text-text shadow-md hover:bg-neutral-200"
    >
      <span aria-hidden="true">↓</span> Scroll to end
    </button>
  );
}

const NOTHING: ReadonlySet<string> = new Set();
const NO_SUBSCRIBE = () => () => undefined;

/** The last set of ids the map drew: a set with the same ids is the same, so `useSyncExternalStore` does not loop. */
let lastSeen: ReadonlySet<string> = NOTHING;
function sameSet(next: ReadonlySet<string>): ReadonlySet<string> {
  if (next.size === lastSeen.size && [...next].every((id) => lastSeen.has(id))) return lastSeen;
  lastSeen = next;
  return next;
}

const gists = new WeakMap<Message, string>();

/** The first line of what a message says, for the map's label; read once per message object. */
function gist(message: Message): string {
  const known = gists.get(message);
  if (known !== undefined) return known;
  const said = message.parts.find((part) => 'text' in part && part.text.trim() !== '');
  const text = said && 'text' in said ? (said.text.trim().split('\n')[0] ?? '') : '';
  const line = text.length > 120 ? `${text.slice(0, 119)}…` : text;
  gists.set(message, line);
  return line;
}

/** One message's mark on the rail: memoized, so a streaming message redraws only its own. */
const Mark = memo(function Mark({
  id,
  yours,
  label,
  seen,
  onGo,
}: {
  id: string;
  yours: boolean;
  label: string;
  seen: boolean;
  onGo: (id: string) => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={seen ? 'location' : undefined}
      title={label}
      onClick={() => onGo(id)}
      className="group flex max-h-2.5 min-h-px flex-1 cursor-pointer items-center border-0 bg-transparent p-0"
    >
      {/* Taller than a button on a long conversation's rail: it takes no pointer, so each click lands on its own mark. */}
      <span
        className={`pointer-events-none block h-0.5 rounded-full transition-colors group-hover:bg-accent ${yours ? 'w-3.5' : 'w-2'} ${
          seen ? 'bg-accent-400' : yours ? 'bg-text/55' : 'bg-text/20'
        }`}
      />
    </button>
  );
});

/**
 * A rail beside the conversation with a mark per message, the operator's longer and darker; the marks of the messages
 * in view are tinted. A mark scrolls to its message and names it on hover. Which messages are in view comes from the
 * timeline's virtual list, so a streamed token measures nothing.
 */
export function ConversationMap({
  messages,
  timeline,
  onJump,
}: {
  messages: Message[];
  timeline: TimelineHandle | null;
  /** Called before the view scrolls to a message. */
  onJump: () => void;
}) {
  const inView = useSyncExternalStore(timeline?.subscribe ?? NO_SUBSCRIBE, () =>
    timeline ? sameSet(timeline.visible()) : NOTHING,
  );

  const go = useCallback(
    (id: string) => {
      if (!timeline) return;
      onJump();
      // At once, not smooth: a smooth scroll starts near the end, where the view would still read as following.
      timeline.scrollTo(id);
    },
    [timeline, onJump],
  );

  // The previous or next prompt of the operator's above or below the top of the view (t3code thread.previousTurn and
  // thread.nextTurn, the minimap's arrows), by where each starts in the list, drawn or not.
  const toPrompt = (by: 1 | -1) => {
    if (!timeline) return;
    const top = timeline.offset();
    const prompts = messages
      .filter((message) => message.role === 'user')
      .flatMap((message) => {
        const start = timeline.startOf(message.id);
        return start === null ? [] : [{ id: message.id, at: start }];
      });
    const target = by === 1 ? prompts.find((one) => one.at > top + 1) : prompts.findLast((one) => one.at < top - 1);
    if (target) go(target.id);
  };
  useCommand('session.previousTurn', timeline ? () => toPrompt(-1) : null);
  useCommand('session.nextTurn', timeline ? () => toPrompt(1) : null);

  // A link to one message (`?message=`) puts it in view once, when the Session's messages are there; then the address
  // drops it, so the next visit to this Session opens at its end.
  const [address, setAddress] = useAddress('message');
  const wanted = address.message;
  useEffect(() => {
    if (!wanted || !timeline || !messages.some((message) => message.id === wanted)) return;
    go(wanted);
    setAddress({ message: null }, { replace: true });
  }, [wanted, timeline, messages, go, setAddress]);

  if (messages.length < 2) return null;
  return (
    <nav aria-label="Conversation map" className="absolute top-3 bottom-3 left-1 flex w-3.5 flex-col">
      {messages.map((message) => (
        <Mark
          key={message.id}
          id={message.id}
          yours={message.role === 'user'}
          label={`${message.role === 'user' ? 'You' : 'Agent'}: ${gist(message) || 'no text'}`}
          seen={inView.has(message.id)}
          onGo={go}
        />
      ))}
    </nav>
  );
}
