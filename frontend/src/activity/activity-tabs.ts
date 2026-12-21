/** The tabs of the Activity page, in order. */
export type ActivityTab = 'runs' | 'failures' | 'insights';

export const ACTIVITY_TABS: { id: ActivityTab; label: string; sub: string }[] = [
  { id: 'runs', label: 'Runs', sub: 'going now and just ended' },
  { id: 'failures', label: 'Failed runs', sub: 'every failed run and failed subagent, with why' },
  { id: 'insights', label: 'Insights', sub: 'what the agents did' },
];

/**
 * The tab the address names. A failure count anywhere opens Failed runs with `view=failures`, the tab kept or not; no
 * tab is Runs.
 */
export function activityTabOf(tab: string | null, view: string | null): ActivityTab {
  if (view === 'failures') return 'failures';
  return ACTIVITY_TABS.find((one) => one.id === tab)?.id ?? 'runs';
}

/** Where a tab of the Activity page lives, with any filters; Runs is the page itself. */
export const activityTabPath = (tab: ActivityTab, query: Record<string, string> = {}) => {
  const search = new URLSearchParams(tab === 'runs' ? query : { tab, ...query }).toString();
  return `/activity${search ? `?${search}` : ''}`;
};
