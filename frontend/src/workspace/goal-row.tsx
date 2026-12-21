import { GoalStatus, type Session, type SessionGoal } from '@ops-console/shared';

const TITLES: Record<GoalStatus, string> = {
  [GoalStatus.Active]: 'Pursuing goal',
  [GoalStatus.Paused]: 'Goal paused',
  [GoalStatus.Blocked]: 'Goal blocked',
  [GoalStatus.UsageLimited]: 'Goal hit a usage limit',
  [GoalStatus.BudgetLimited]: 'Goal reached its token budget',
  [GoalStatus.Complete]: 'Goal complete',
};

const tokens = (count: number) =>
  count < 1_000
    ? `${count}`
    : count < 1_000_000
      ? `${Math.round(count / 1_000)}k`
      : `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;

const minutes = (seconds: number) =>
  seconds < 3600
    ? `${Math.round(seconds / 60)}m`
    : `${Math.floor(seconds / 3600)}h ${Math.round((seconds % 3600) / 60)}m`;

/** The goal's title and its usage line, as t3code presents a provider goal. */
export function presentGoal(goal: SessionGoal, working: boolean): { title: string; usage: string | null } {
  const usage: string[] = [];
  if (goal.tokens_used !== null && goal.tokens_used > 0) {
    usage.push(
      goal.token_budget === null
        ? `${tokens(goal.tokens_used)} tokens`
        : `${tokens(goal.tokens_used)} / ${tokens(goal.token_budget)} tokens`,
    );
  }
  if (goal.time_used_seconds !== null && goal.time_used_seconds >= 60) usage.push(minutes(goal.time_used_seconds));
  if (goal.checks !== null && goal.checks > 0) usage.push(`${goal.checks} ${goal.checks === 1 ? 'check' : 'checks'}`);
  return {
    title: goal.status === GoalStatus.Active && !working ? 'Goal set' : TITLES[goal.status],
    usage: usage.length === 0 ? null : usage.join(' · '),
  };
}

/**
 * The Session's goal above the composer (t3code `goalNowItem`): its state and usage, the objective on hover, and Resume
 * and Clear, which send `/goal resume` and `/goal clear`. Resume waits for the agent to go idle, and only an agent that
 * pauses goals offers it.
 */
export function GoalRow({
  session,
  working,
  onCommand,
}: {
  session: Session;
  working: boolean;
  onCommand: (text: string) => void;
}) {
  const goal = session.goal;
  if (goal === null) return null;
  const { title, usage } = presentGoal(goal, working);
  const canClear = session.supports.goals !== 'none';
  const canResume =
    session.supports.goals === 'controls' &&
    !working &&
    goal.status !== GoalStatus.Active &&
    goal.status !== GoalStatus.Complete;
  return (
    <section
      aria-label="Goal"
      className="flex items-center gap-2 rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-neutral-700"
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
        <circle cx="12" cy="12" r="8" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="12" cy="12" r="0.8" fill="currentColor" />
      </svg>
      <span className="flex-none font-semibold text-text">{title}</span>
      {usage && <span className="flex-none">· {usage}</span>}
      <span title={goal.objective} className="min-w-0 flex-1 truncate">
        {goal.objective}
        {goal.last_check ? ` — still missing: ${goal.last_check}` : ''}
      </span>
      {canClear && (
        <span className="flex flex-none items-center gap-1">
          {canResume && (
            <>
              <button
                type="button"
                onClick={() => onCommand('/goal resume')}
                className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 hover:text-accent-600"
              >
                Resume
              </button>
              <span aria-hidden>·</span>
            </>
          )}
          <button
            type="button"
            onClick={() => onCommand('/goal clear')}
            className="cursor-pointer border-0 bg-transparent p-0 text-xs text-neutral-700 hover:text-text"
          >
            Clear
          </button>
        </span>
      )}
    </section>
  );
}
