import type { Message } from '@ops-console/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineHandle } from '../agents/timeline';
import { consolePx } from '../app/ui-store';

/** The longest query the bar takes, as t3code's. */
const MAX_QUERY = 200;
/** The CSS highlights the bar paints: every match drawn, and the one it is on. */
const ALL = 'session-find';
const CURRENT = 'session-find-current';

/** The words of a message the bar searches: what the operator and the agent said, code, questions and plans. */
function searchable(message: Message): string {
  return message.parts
    .flatMap((part) =>
      part.kind === 'text' ||
      part.kind === 'steer' ||
      part.kind === 'code' ||
      part.kind === 'plan' ||
      part.kind === 'question'
        ? [part.text]
        : [],
    )
    .join('\n');
}

/** How many times `needle` (lower case) is in `text`, without overlaps. */
function count(text: string, needle: string): number {
  let found = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) found += 1;
  return found;
}

/** Each match in the conversation, in order: its message and which match of that message it is. */
export function findMatches(messages: Message[], query: string): { messageId: string; nth: number }[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  return messages.flatMap((message) =>
    Array.from({ length: count(searchable(message).toLowerCase(), needle) }, (_, nth) => ({
      messageId: message.id,
      nth,
    })),
  );
}

/** Step `delta` from `index` round the ends (t3code `stepThreadFindIndex`). */
export const stepIndex = (index: number, total: number, delta: number) =>
  total <= 0 ? 0 : (((Math.min(Math.max(0, index), total - 1) + delta) % total) + total) % total;

/** The ranges of `needle` (lower case) in the text drawn inside `root`, across text nodes. */
function rangesIn(root: Element, needle: string): Range[] {
  const nodes: { node: Text; start: number }[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push({ node: node as Text, start: text.length });
    text += node.textContent ?? '';
  }
  const lower = text.toLowerCase();
  const place = (offset: number, end: boolean) => {
    const at = nodes.findLast((one) => (end ? one.start < offset : one.start <= offset)) ?? nodes[0];
    return at ? { node: at.node, offset: offset - at.start } : null;
  };
  const ranges: Range[] = [];
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + needle.length)) {
    const from = place(at, false);
    const to = place(at + needle.length, true);
    if (!from || !to) continue;
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    ranges.push(range);
  }
  return ranges;
}

const canHighlight = () => typeof CSS !== 'undefined' && 'highlights' in CSS;

/** Opens each closed disclosure around `range` (`hidden="until-found"`), as the browser's own find would. */
function reveal(range: Range): void {
  let node: Node | null = range.startContainer;
  while (node) {
    if (node instanceof HTMLElement && node.getAttribute('hidden') === 'until-found')
      node.dispatchEvent(new Event('beforematch'));
    node = node.parentNode;
  }
}

/**
 * Find in the Session (t3code `chat.find`): searches every message of the conversation, drawn or not, shows `n/m`,
 * Enter and Shift+Enter step through the matches round the ends, Esc closes. The matches drawn on screen are painted,
 * and the current one is scrolled to: the timeline draws its message on the way, and a closed disclosure around it
 * opens.
 */
export function FindBar({
  messages,
  scroller,
  content,
  timeline,
  focusRequest,
  onJump,
  onClose,
}: {
  messages: Message[];
  scroller: HTMLElement | null;
  content: HTMLElement | null;
  timeline: TimelineHandle | null;
  /** New for every `mod+f`: the field takes the focus again, its text selected. */
  focusRequest: number;
  /** Called before the view scrolls to a match, so it stops following the newest message. */
  onJump: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => findMatches(messages, query), [messages, query]);
  const current = matches[Math.min(index, matches.length - 1)];
  const needle = query.trim().toLowerCase();

  // biome-ignore lint/correctness/useExhaustiveDependencies: each request focuses the field once
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [focusRequest]);

  // Paints the matches drawn on screen, again as messages draw or stream.
  useEffect(() => {
    if (!content || !canHighlight()) return;
    const paint = () => {
      const all: Range[] = [];
      let on: Range | null = null;
      if (needle !== '') {
        for (const item of content.querySelectorAll<HTMLElement>('[data-timeline] > [data-message-id]')) {
          const ranges = rangesIn(item, needle);
          all.push(...ranges);
          if (current && item.dataset.messageId === current.messageId)
            on = ranges[Math.min(current.nth, ranges.length - 1)] ?? null;
        }
      }
      CSS.highlights.set(ALL, new Highlight(...all));
      if (on) CSS.highlights.set(CURRENT, new Highlight(on));
      else CSS.highlights.delete(CURRENT);
    };
    let frame = requestAnimationFrame(paint);
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    });
    observer.observe(content, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights.delete(ALL);
      CSS.highlights.delete(CURRENT);
    };
  }, [content, needle, current]);

  // Scrolls to the current match: its message first, which draws it if it was not, then the match itself.
  const messageId = current?.messageId;
  const nth = current?.nth;
  useEffect(() => {
    if (!scroller || !timeline || messageId === undefined || nth === undefined) return;
    onJump();
    timeline.scrollTo(messageId);
    // The message draws once the list reaches it, and settles once measured: a few frames.
    let frame = 0;
    let tries = 0;
    const settle = () => {
      const item = timeline.element(messageId);
      if (!item && tries++ < 30) {
        frame = requestAnimationFrame(settle);
        return;
      }
      if (!item) return;
      const ranges = rangesIn(item, needle);
      const range = ranges[Math.min(nth, ranges.length - 1)];
      if (!range) return;
      reveal(range);
      const box = range.getBoundingClientRect();
      const view = scroller.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom)
        scroller.scrollTop += consolePx(box.top - view.top) - scroller.clientHeight / 3;
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [scroller, timeline, messageId, nth, needle, onJump]);

  const label =
    needle === '' ? '' : matches.length === 0 ? '0/0' : `${Math.min(index, matches.length - 1) + 1}/${matches.length}`;
  const step = (delta: number) => setIndex((now) => stepIndex(now, matches.length, delta));

  return (
    <search
      aria-label="Find in the Session"
      className="absolute top-3 right-6 z-40 flex w-[min(24rem,calc(100%-3rem))] items-center gap-1 rounded-full border border-line bg-popover py-1 pr-1 pl-3 shadow-lg"
    >
      <input
        data-compact
        ref={field}
        type="search"
        aria-label="Find in the Session"
        placeholder="Find in the Session"
        maxLength={MAX_QUERY}
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
        className="min-w-0 flex-1 border-0 bg-transparent py-1 text-[13px] text-text outline-none"
      />
      <span
        aria-live="polite"
        className={`min-w-10 text-center text-xs tabular-nums ${label === '0/0' ? 'text-accent-700' : 'text-neutral-700'}`}
      >
        {label}
      </span>
      <FindButton label="Previous match" disabled={matches.length === 0} onClick={() => step(-1)}>
        ↑
      </FindButton>
      <FindButton label="Next match" disabled={matches.length === 0} onClick={() => step(1)}>
        ↓
      </FindButton>
      <FindButton label="Close find" onClick={onClose}>
        ×
      </FindButton>
    </search>
  );
}

export function FindButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="flex size-7 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-sm text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-40"
    >
      {children}
    </button>
  );
}
