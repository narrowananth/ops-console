import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { z } from 'zod';
import { useNarrow } from '../app/ui-store';
import { PanelRail, PanelToggle, RAIL_BUTTON } from '../components/ui/side-panel';
import { readStored, useStored } from '../lib/remember';

/**
 * A page with its list on the left and the picked item on the right. The list folds to a strip, and each page
 * remembers its own fold, falling back to the old shared one. A narrow window starts with the list folded, and an
 * opened list lies over the page until a pick moves the address.
 */
export function ListPage({
  page,
  title,
  tip,
  icon,
  badge = 0,
  list,
  rail,
  children,
}: {
  page: 'sessions' | 'pull-requests' | 'issues' | 'settings';
  title: string;
  tip: string;
  icon: ReactNode;
  /** Shown on the folded strip's button: how many items wait on the operator. */
  badge?: number;
  list: ReactNode;
  /**
   * What the folded strip offers instead of one button that opens the list: a page whose list is a few fixed entries
   * (Settings' tabs) puts each of them there, in groups, so a pick needs no unfolding.
   */
  rail?: RailEntry[][];
  children: ReactNode;
}) {
  const [before] = useState(() => readStored('workspace.pane-collapsed', z.boolean(), false));
  const [stored, setStored] = useStored(`${page}.pane-collapsed`, z.boolean(), before);
  const narrow = useNarrow();
  const [shown, setShown] = useState(false);
  const { pathname, search } = useLocation();
  // An arrow, Home or End moves through the list, which stays open; a click or Enter picks and folds it.
  const moving = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a pick moves the address, which folds the list again
  useEffect(() => {
    if (moving.current) moving.current = false;
    else setShown(false);
  }, [pathname, search, narrow]);
  const collapsed = narrow ? !shown : stored;
  const setCollapsed = (fold: boolean) => (narrow ? setShown(!fold) : setStored(fold));
  const label = badge > 0 ? `${title}, ${badge} waiting on you` : title;
  return (
    <>
      {(collapsed || narrow) && (
        <PanelRail label={`${title} list`}>
          <PanelToggle open={false} onToggle={() => setCollapsed(false)} />
          <span aria-hidden className="my-1 h-px w-6 bg-line" />
          {rail ? (
            rail.map((group, at) => (
              <div key={group.map((entry) => entry.key).join()} className="contents">
                {at > 0 && <span aria-hidden className="my-1 h-px w-6 bg-line" />}
                {group.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    aria-label={entry.count ? `${entry.label}, ${entry.count}` : entry.label}
                    aria-current={entry.on ? 'page' : undefined}
                    title={entry.count ? `${entry.label} · ${entry.count}` : entry.label}
                    onClick={entry.onPick}
                    className={`relative ${RAIL_BUTTON} ${entry.on ? 'bg-card text-text shadow-sm' : ''}`}
                  >
                    <span className={entry.on ? 'text-accent-700' : ''}>{entry.icon}</span>
                    {entry.count && (
                      <span
                        aria-hidden
                        className={`absolute -top-0.5 -right-0.5 min-w-3.5 rounded-full px-1 text-center font-mono text-[9px] leading-3.5 font-semibold ${
                          entry.urgent ? 'bg-accent text-on-fill' : 'bg-neutral-300 text-neutral-900'
                        }`}
                      >
                        {entry.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ))
          ) : (
            <button
              type="button"
              aria-label={label}
              title={badge > 0 ? `${title}: ${badge} waiting on you` : title}
              onClick={() => setCollapsed(false)}
              className={`relative bg-card text-text shadow-sm ${RAIL_BUTTON}`}
            >
              {icon}
              {badge > 0 && (
                <span
                  aria-hidden
                  className="absolute -top-0.5 -right-0.5 min-w-3.5 rounded-full bg-accent px-1 text-center font-mono text-[9px] leading-3.5 font-semibold text-on-fill"
                >
                  {badge}
                </span>
              )}
            </button>
          )}
        </PanelRail>
      )}
      {!collapsed && (
        <aside
          data-focus-area="list"
          onKeyDownCapture={(event) => {
            moving.current = /^(Arrow|Home$|End$)/.test(event.key);
          }}
          onPointerDownCapture={() => {
            moving.current = false;
          }}
          className={`flex w-80 flex-none flex-col border-r border-line ${
            narrow
              ? 'fixed inset-y-0 left-(--sidebar-icons) z-40 max-w-[calc(100vw-var(--sidebar-icons))] bg-surface shadow-xl'
              : ''
          }`}
        >
          <div className="window-drag flex h-10 min-h-(--window-row,0px) flex-none items-center gap-1.5 px-3">
            <h2 title={tip} className="m-0 flex-1 text-[15px]">
              {title}
            </h2>
            <PanelToggle open onToggle={() => setCollapsed(true)} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{list}</div>
        </aside>
      )}
      <section
        data-focus-area="content"
        data-slot={page === 'settings' ? 'settings-page' : undefined}
        className="min-w-0 flex-1 overflow-y-auto"
      >
        {children}
      </section>
    </>
  );
}

/** One entry of a folded strip: a page's own pick, with its icon and any count. */
export type RailEntry = {
  key: string;
  label: string;
  icon: ReactNode;
  on: boolean;
  count?: string;
  /** A count of what waits on the operator: red, not grey. */
  urgent?: boolean;
  onPick: () => void;
};

export function SessionsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" strokeLinejoin="round" />
    </svg>
  );
}

export function PullRequestIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="12.5" r="1.5" />
      <path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6" />
    </svg>
  );
}
