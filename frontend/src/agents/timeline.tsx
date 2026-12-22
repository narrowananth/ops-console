import type { Message, OutputFile } from '@ops-console/shared';
import { defaultRangeExtractor, type Range, useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CodeActions } from '../components/ui/fenced-block';
import { type Placement, TimelinePagesContext } from './timeline-context';
import { MessageView } from './transcript';

/**
 * What the find bar and the conversation map ask of the timeline, now that only the messages near the screen are in
 * the page: scroll a message into view (it draws on the way), find its row once drawn, read where it starts, and which
 * messages are on screen.
 */
export type TimelineHandle = {
  /** Scrolls the message's top to the top of the view, a little below its edge. */
  scrollTo: (id: string) => void;
  /** The message's row, when drawn. */
  element: (id: string) => HTMLElement | null;
  /** Where the message starts in the list, in pixels, measured or estimated. */
  startOf: (id: string) => number | null;
  /** How far the list is scrolled, in pixels. */
  offset: () => number;
  /** The ids on screen now. */
  visible: () => ReadonlySet<string>;
  /** Calls `listener` whenever the drawn range or the scroll moves. */
  subscribe: (listener: () => void) => () => void;
};

/** A row's height before it is measured. */
const ESTIMATE = 140;
/** Rows drawn above and below the screen, so a short scroll shows no blank. */
const OVERSCAN = 6;
/** The space above the first row and below the last. */
const EDGE = 8;

/** A row's height with its vertical margins: an absolutely placed row's margins do not collapse into its neighbour's. */
function measureWithMargins(element: Element): number {
  const style = getComputedStyle(element);
  return (
    element.getBoundingClientRect().height + Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom)
  );
}

function visibleIds(virtualizer: Virtualizer<HTMLElement, Element>, messages: Message[]): ReadonlySet<string> {
  const top = virtualizer.scrollOffset ?? 0;
  const bottom = top + (virtualizer.scrollRect?.height ?? 0);
  return new Set(
    virtualizer
      .getVirtualItems()
      .filter((item) => item.end > top && item.start < bottom)
      .flatMap((item) => messages[item.index]?.id ?? []),
  );
}

/**
 * A Session's conversation as t3code's timeline draws it: a virtual list, so only the messages near the screen are in
 * the page and a long conversation scrolls as fast as a short one. `renderMessage` may draw a message its own way (an
 * open edit); `readOnly` leaves out every action that changes the Session, as t3code's `ReadOnlyThreadTimeline`.
 */
export function Timeline({
  messages,
  scroller,
  sessionId,
  files,
  readOnly = false,
  editableId = null,
  onEdit,
  onDelete,
  onFork,
  onRewind,
  runShell = null,
  renderMessage,
  onHandle,
  footer,
  awaitingUser = false,
  newSince = null,
}: {
  messages: Message[];
  scroller: HTMLElement | null;
  sessionId: string;
  files?: ReadonlyMap<string, OutputFile[]>;
  readOnly?: boolean;
  /** The operator's message that has Edit and Delete, when one has. */
  editableId?: string | null;
  onEdit?: (message: Message) => void;
  onDelete?: (messageId: string) => void;
  onFork?: (messageId: string) => Promise<unknown>;
  onRewind?: (message: Message) => void;
  /** Runs a shell block's command in the Session's terminals; null where there are none. */
  runShell?: ((command: string) => void) | null;
  renderMessage?: (message: Message, placement: Placement) => ReactNode | null;
  onHandle?: (handle: TimelineHandle) => void;
  /** Drawn after the last message, outside the virtual list. */
  footer?: ReactNode;
  /** The Session waits on the operator: an app open full screen goes back inline so the question shows. */
  awaitingUser?: boolean;
  /** The message "New since your last visit" goes above (the visit watermark); null for none. */
  newSince?: string | null;
}) {
  // A message whose page or app is open full screen stays drawn wherever the list scrolls, or its frame would reload.
  const [pinned, setPinned] = useState<ReadonlySet<string>>(NO_PINS);
  const pin = useCallback((id: string, on: boolean) => {
    setPinned((now) => {
      if (now.has(id) === on) return now;
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const pages = useMemo(() => ({ awaitingUser, pin }), [awaitingUser, pin]);
  const pinnedIndexes = useMemo(
    () => (pinned.size === 0 ? [] : messages.flatMap((message, index) => (pinned.has(message.id) ? [index] : []))),
    [messages, pinned],
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const drawn = defaultRangeExtractor(range);
      if (pinnedIndexes.length === 0) return drawn;
      return [...new Set([...drawn, ...pinnedIndexes])].sort((a, b) => a - b);
    },
    [pinnedIndexes],
  );
  const virtualizer = useVirtualizer<HTMLElement, Element>({
    count: messages.length,
    getScrollElement: () => scroller,
    estimateSize: () => ESTIMATE,
    overscan: OVERSCAN,
    paddingStart: EDGE,
    paddingEnd: EDGE,
    getItemKey: (index) => messages[index]?.id ?? index,
    measureElement: measureWithMargins,
    rangeExtractor,
  });

  // The handle reads the latest list and virtualizer through refs: it is made once, so the find bar and the map that
  // hold it do not draw again on each scroll.
  const latest = useRef({ virtualizer, messages });
  latest.current = { virtualizer, messages };
  const listeners = useRef(new Set<() => void>());
  const handle = useMemo<TimelineHandle>(() => {
    const indexOf = (id: string) => latest.current.messages.findIndex((message) => message.id === id);
    return {
      scrollTo: (id) => {
        const index = indexOf(id);
        if (index === -1) return;
        latest.current.virtualizer.scrollToIndex(index, { align: 'start' });
      },
      element: (id) =>
        latest.current.virtualizer.scrollElement?.querySelector<HTMLElement>(
          `[data-timeline] > [data-message-id="${CSS.escape(id)}"]`,
        ) ?? null,
      startOf: (id) => {
        const index = indexOf(id);
        return index === -1 ? null : (latest.current.virtualizer.measurementsCache[index]?.start ?? null);
      },
      offset: () => latest.current.virtualizer.scrollOffset ?? 0,
      visible: () => visibleIds(latest.current.virtualizer, latest.current.messages),
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => listeners.current.delete(listener);
      },
    };
  }, []);
  useEffect(() => onHandle?.(handle), [handle, onHandle]);
  // Every draw follows a scroll or a change of the range: the subscribers read again.
  useEffect(() => {
    for (const listener of listeners.current) listener();
  });

  const none = () => undefined;
  const items = virtualizer.getVirtualItems();
  return (
    <TimelinePagesContext.Provider value={pages}>
      <CodeActions.Provider value={{ runShell: readOnly ? null : runShell }}>
        <ul
          data-timeline=""
          aria-label="Messages"
          className="relative m-0 list-none p-0"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {items.map((item) => {
            const message = messages[item.index];
            if (!message) return null;
            const placement: Placement = { index: item.index, start: item.start, measure: virtualizer.measureElement };
            const own = renderMessage?.(message, placement);
            if (own) return own;
            return (
              <MessageView
                key={message.id}
                message={message}
                sessionId={sessionId}
                files={files?.get(message.id) ?? NO_FILES}
                editable={!readOnly && message.id === editableId}
                readOnly={readOnly}
                newSince={message.id === newSince}
                placement={placement}
                onEdit={onEdit ?? none}
                onDelete={onDelete ?? none}
                onFork={readOnly ? undefined : onFork}
                onRewind={readOnly ? undefined : onRewind}
              />
            );
          })}
        </ul>
        {footer && <ul className="m-0 list-none p-0">{footer}</ul>}
      </CodeActions.Provider>
    </TimelinePagesContext.Provider>
  );
}

const NO_FILES: OutputFile[] = [];
const NO_PINS: ReadonlySet<string> = new Set();

/**
 * A conversation to read only (t3code `ReadOnlyThreadTimeline`): the same timeline with no Edit, Delete, Fork,
 * Rewind, plan approval or Run in terminal, for a device paired without the Sessions scope.
 */
export function ReadOnlyTimeline(props: {
  messages: Message[];
  scroller: HTMLElement | null;
  sessionId: string;
  files?: ReadonlyMap<string, OutputFile[]>;
  onHandle?: (handle: TimelineHandle) => void;
  footer?: ReactNode;
}) {
  return <Timeline {...props} readOnly />;
}
