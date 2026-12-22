import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * The typing guard (t3code's composer typing guard): an Approval that comes in while the operator is typing in the
 * Session's composer is held, its buttons off, until the typing pauses, the message is sent or the focus leaves the
 * composer. A key meant for the message never answers an Approval it did not see.
 */

/** Typing that pauses this long lets a held Approval go. */
export const TYPING_IDLE_MS = 1500;

/** The composer as the guard sees it. */
export type Typing = { focused: boolean; lastTypedAt: number };

export type GuardState = { seen: ReadonlySet<string>; held: ReadonlySet<string> };

export const emptyGuard = (): GuardState => ({ seen: new Set(), held: new Set() });

/** Approvals `ids` are pending at `now`: one not seen before is held while the operator types. */
export function guardApprovals(state: GuardState, ids: readonly string[], typing: Typing, now: number): GuardState {
  const seen = new Set(state.seen);
  const held = new Set([...state.held].filter((id) => ids.includes(id)));
  const busy = typing.focused && now - typing.lastTypedAt < TYPING_IDLE_MS;
  for (const id of ids) {
    if (!seen.has(id) && busy) held.add(id);
    seen.add(id);
  }
  return { seen, held };
}

/** Every held Approval goes: the typing paused, the message went, or the focus left. */
export const releaseApprovals = (state: GuardState): GuardState =>
  state.held.size === 0 ? state : { seen: state.seen, held: new Set() };

/** When the held Approvals go, at the latest: a pause after the last key. */
export const releaseAt = (typing: Typing) => typing.lastTypedAt + TYPING_IDLE_MS;

const IDLE: Typing = { focused: false, lastTypedAt: Number.NEGATIVE_INFINITY };
const bySession = new Map<string, Typing>();
const watchers = new Set<() => void>();

function set(sessionId: string, next: Typing) {
  bySession.set(sessionId, next);
  for (const notify of watchers) notify();
}

/** A key typed in the Session's composer. */
export const noteTyped = (sessionId: string) => set(sessionId, { focused: true, lastTypedAt: Date.now() });
/** The focus came into the Session's composer, or left it. */
export const noteFocus = (sessionId: string, focused: boolean) =>
  set(sessionId, focused ? { ...(bySession.get(sessionId) ?? IDLE), focused } : IDLE);
/** The message went: nothing more is being typed. */
export const noteSent = (sessionId: string) =>
  set(sessionId, { focused: bySession.get(sessionId)?.focused ?? false, lastTypedAt: Number.NEGATIVE_INFINITY });

const subscribe = (notify: () => void) => {
  watchers.add(notify);
  return () => void watchers.delete(notify);
};

/** The Approvals of `ids` held while the operator types in `sessionId`'s composer. */
export function useHeldApprovals(sessionId: string | undefined, ids: readonly string[]): ReadonlySet<string> {
  const typing = useSyncExternalStore(subscribe, () => (sessionId ? (bySession.get(sessionId) ?? IDLE) : IDLE));
  const state = useRef<GuardState>(emptyGuard());
  const [, redraw] = useState(0);
  const key = ids.join('\n');
  // Read in the render, so a new Approval is held from the first frame it shows.
  state.current = guardApprovals(state.current, ids, typing, Date.now());
  // Typing stopped short of a pause, a send, or the focus gone: the held ones go.
  const stillBusy = typing.focused && Number.isFinite(typing.lastTypedAt);
  if (!stillBusy) state.current = releaseApprovals(state.current);
  const held = state.current.held;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key or a new Approval sets the timer again
  useEffect(() => {
    if (held.size === 0) return;
    const timer = setTimeout(
      () => {
        state.current = releaseApprovals(state.current);
        redraw((n) => n + 1);
      },
      Math.max(0, releaseAt(typing) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [typing, key, held.size]);
  return held;
}
