import { RunHealth } from '@ops-console/shared';
import { type KeyboardEvent, useRef } from 'react';
import { AgentRunsActions, RunsView } from '../agent-runs/agent-runs-view';
import { FILTER_KEYS } from '../agent-runs/insights-filters';
import { FailuresView } from '../agent-runs/run-failures';
import { InsightsView } from '../agent-runs/run-insights';
import { useAgentRuns } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ACTIVITY_TABS, type ActivityTab, activityTabOf } from './activity-tabs';

/** The address parts a tab can carry; moving to another tab drops all of them. */
const PARTS = ['run', 'view', 'class', 'account', 'type', 'source', 'range', ...FILTER_KEYS] as const;

const KEY_MOVES: Record<string, (at: number, last: number) => number> = {
  ArrowRight: (at, last) => (at === last ? 0 : at + 1),
  ArrowLeft: (at, last) => (at === 0 ? last : at - 1),
  Home: () => 0,
  End: (_at, last) => last,
};

/**
 * The Activity page: every agent run going and just ended (Runs), every failed run and subagent (Failed runs), and what
 * the agents did over a range (Insights). The tabs sit in a strip at the top, the runs' own buttons beside them.
 */
export function ActivityPage() {
  const [address, setAddress] = useAddress('tab', ...PARTS);
  const tab = activityTabOf(address.tab, address.view);
  const waiting = (useAgentRuns().data ?? []).filter((run) => run.health === RunHealth.NeedsYou).length;
  const buttons = useRef<Partial<Record<ActivityTab, HTMLButtonElement | null>>>({});
  const pick = (id: ActivityTab) =>
    setAddress({ tab: id === 'runs' ? null : id, ...Object.fromEntries(PARTS.map((key) => [key, null])) });
  // Left and right arrows move between the tabs, Home and End go to the first and last, and focus follows.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const move = KEY_MOVES[event.key];
    if (!move) return;
    const next =
      ACTIVITY_TABS[
        move(
          ACTIVITY_TABS.findIndex((one) => one.id === tab),
          ACTIVITY_TABS.length - 1,
        )
      ];
    if (!next) return;
    event.preventDefault();
    pick(next.id);
    buttons.current[next.id]?.focus();
  };
  const current = ACTIVITY_TABS.find((one) => one.id === tab);
  return (
    <div className="mx-auto w-full max-w-[1400px] self-start px-8 py-6 max-[900px]:px-4 max-[900px]:py-4">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <nav aria-label="Activity" onKeyDown={onKeyDown} className="flex gap-0.5 rounded-lg bg-neutral-200 p-1">
          {ACTIVITY_TABS.map((one) => {
            const on = one.id === tab;
            return (
              <button
                key={one.id}
                ref={(node) => {
                  buttons.current[one.id] = node;
                }}
                type="button"
                aria-current={on ? 'page' : undefined}
                title={one.sub}
                onClick={() => pick(one.id)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px] transition-colors ${
                  on ? 'bg-card font-semibold text-text shadow-sm' : 'text-neutral-700 hover:text-text'
                }`}
              >
                {one.label}
                {one.id === 'runs' && waiting > 0 && (
                  <span
                    title={`${waiting} agent runs wait on you`}
                    className="rounded-full bg-accent px-1.5 font-mono text-[10.5px] leading-4 font-semibold text-on-fill"
                  >
                    {waiting}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <span className="flex-1" />
        <div className="flex flex-wrap items-center justify-end gap-2 [&>button]:py-1 [&>button]:text-[13px]">
          <AgentRunsActions />
        </div>
      </div>
      <section aria-label={current?.label} className="min-w-0 motion-safe:animate-rise-in" key={tab}>
        {tab === 'runs' && <RunsView />}
        {tab === 'insights' && <InsightsView />}
        {tab === 'failures' && (
          <>
            <p className="m-0 mb-3 text-xs text-neutral-700">
              Every failed run and failed subagent, each linked to its Session.
            </p>
            <FailuresView />
          </>
        )}
      </section>
    </div>
  );
}
