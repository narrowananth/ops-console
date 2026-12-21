import { useEffect } from 'react';
import { create } from 'zustand';

/** How many visited Sessions the recent switcher remembers. */
const RECENT_LIMIT = 20;

type Navigation = {
  /** Set by `session.new` from any page; the Sessions inbox opens its New Session form and clears it. */
  newRequested: boolean;
  /** Set by the sidebar's Search; the Sessions inbox focuses its search field and clears it. */
  searchRequested: boolean;
  /** Sessions the operator opened, newest first, for `session.recent.next` and `.previous`. */
  recent: string[];
  requestNew: () => void;
  takeNewRequest: () => void;
  requestSearch: () => void;
  takeSearchRequest: () => void;
  visit: (sessionId: string) => void;
};

export const useSessionNavigation = create<Navigation>((set) => ({
  newRequested: false,
  searchRequested: false,
  recent: [],
  requestNew: () => set({ newRequested: true }),
  takeNewRequest: () => set({ newRequested: false }),
  requestSearch: () => set({ searchRequested: true }),
  takeSearchRequest: () => set({ searchRequested: false }),
  visit: (sessionId) =>
    set((now) =>
      now.recent[0] === sessionId
        ? now
        : { recent: [sessionId, ...now.recent.filter((one) => one !== sessionId)].slice(0, RECENT_LIMIT) },
    ),
}));

/** Puts the open Session first in the visit history. */
export function useVisitSession(sessionId: string | null): void {
  const visit = useSessionNavigation((state) => state.visit);
  useEffect(() => {
    if (sessionId) visit(sessionId);
  }, [sessionId, visit]);
}
