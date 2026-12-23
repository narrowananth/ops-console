import { type CSSProperties, createContext } from 'react';

/**
 * The Session's find bar is open: folded work and closed disclosures keep their text in the page, hidden until found,
 * so a match inside them can be painted and opened.
 */
export const FindActive = createContext(false);

/** The folder the Session's agent works in: work rows show paths inside it from there (t3code workspace-relative). */
export const WorkFolder = createContext<string | null>(null);

/** Where a virtual row sits and how the list measures it; each row's own `<li>` takes it. */
export type Placement = {
  index: number;
  start: number;
  measure: (element: Element | null) => void;
};

/** The attributes a placed row puts on its `<li>`: the list measures it there and moves it to its place. */
export const placedProps = (placement: Placement | undefined) =>
  placement
    ? {
        ref: placement.measure,
        'data-index': placement.index,
        style: {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          transform: `translateY(${placement.start}px)`,
        } satisfies CSSProperties,
      }
    : {};

/**
 * What the timeline tells the pages and apps in its messages: whether the Session waits on the operator (an app leaves
 * full screen for it), and how a page or app open full screen keeps its message drawn while the list scrolls on.
 */
export type TimelinePages = {
  awaitingUser: boolean;
  pin: (messageId: string, pinned: boolean) => void;
};

export const TimelinePagesContext = createContext<TimelinePages>({ awaitingUser: false, pin: () => undefined });

/** A message's own pages and apps: its Session, whether it is read only, whether it still streams. */
export type MessagePages = {
  sessionId: string;
  readOnly: boolean;
  streaming: boolean;
  onFullscreenChange: (fullscreen: boolean) => void;
};

export const MessagePagesContext = createContext<MessagePages | null>(null);
