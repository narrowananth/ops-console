import { type RunAgent, type RunInsightsReport, RunOutcome, SubagentStatus } from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { duration } from '../components/ui/elapsed';
import { modelFullName } from '../lib/model-names';
import { sessionPath } from '../workspace/links';
import { costText, tokens } from './run-look';
import { workLabel } from './work';

type TopRun = RunInsightsReport['top_runs'][number];

/** The key a run is opened by, here and in Cost per run. */
export const runKey = (run: { session_id: string; run_started_at: string }) =>
  `${run.session_id}\u0000${run.run_started_at}`;

const FAILED = new Set<RunOutcome | null>([
  RunOutcome.Failed,
  RunOutcome.RateLimited,
  RunOutcome.SignedOut,
  RunOutcome.Interrupted,
]);
export const failedOutcome = (outcome: RunOutcome | null) => FAILED.has(outcome);

/** The main agent first, then each subagent under the one that started it, with how deep it sits. */
function nested(agents: RunAgent[]): { agent: RunAgent; depth: number }[] {
  const subs = agents.filter((one) => one.agent_id !== null);
  const ids = new Set(subs.map((one) => one.agent_id));
  const out: { agent: RunAgent; depth: number }[] = agents
    .filter((one) => one.agent_id === null)
    .map((agent) => ({ agent, depth: 0 }));
  const place = (parent: string | null, depth: number) => {
    for (const agent of subs) {
      const under = agent.parent_id !== null && ids.has(agent.parent_id) ? agent.parent_id : null;
      if (under !== parent) continue;
      out.push({ agent, depth });
      place(agent.agent_id, depth + 1);
    }
  };
  place(null, 1);
  return out;
}

/** How long a subagent lived: its start to its end, "working" while it goes, "not timed" when no start was kept. */
function lifetime(agent: RunAgent): string {
  if (agent.started_at === null) return 'not timed';
  if (agent.finished_at === null) return agent.status === SubagentStatus.Working ? 'working' : 'not timed';
  return duration(Date.parse(agent.finished_at) - Date.parse(agent.started_at));
}

const shortId = (id: string) => (id.length > 7 ? id.slice(0, 7) : id);

/** The run's agents on one time axis: the run's start to its end, each agent's span and its cost. */
function AgentLanes({ run }: { run: TopRun }) {
  const start = Date.parse(run.run_started_at);
  const end = Math.max(Date.parse(run.finished_at), start + 1);
  const at = (iso: string | null, fallback: number) => {
    const ms = iso === null ? fallback : Date.parse(iso);
    return Math.min(Math.max(((Number.isFinite(ms) ? ms : fallback) - start) / (end - start), 0), 1);
  };
  return (
    <div className="bg-surface/60 px-4 pt-2.5 pb-3.5">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-700">
        <span className="min-w-0 flex-1">
          {[run.model && modelFullName(run.model), run.took_ms === null ? null : `${duration(run.took_ms)} end to end`]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {run.session_exists ? (
          <Link to={sessionPath(run.session_id)} className="font-semibold text-accent-700">
            Open the run
          </Link>
        ) : (
          <span>Session deleted</span>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {nested(run.agents).map(({ agent, depth }) => {
          const main = agent.agent_id === null;
          const failed = agent.status === SubagentStatus.Failed;
          const left = main ? 0 : at(agent.started_at, start);
          const right = main ? 1 : at(agent.finished_at, end);
          const name = main ? 'Main agent' : `${agent.type ?? 'Subagent'} · ${shortId(agent.agent_id ?? '')}`;
          return (
            <li
              key={String(agent.agent_id)}
              className="grid grid-cols-[minmax(0,220px)_minmax(0,1fr)_64px] items-center gap-2.5 text-xs @max-[560px]:grid-cols-[minmax(0,120px)_minmax(0,1fr)_56px]"
              title={`${name}${agent.description ? ` — ${agent.description}` : ''}: ${main ? (run.took_ms === null ? 'not timed' : duration(run.took_ms)) : lifetime(agent)}, ${tokens(agent.tokens)} tokens, ${costText(agent.cost_usd, run.model)}`}
            >
              <span
                className="flex min-w-0 items-center gap-1.5"
                style={{ paddingLeft: `${Math.max(depth - 1, 0)}rem` }}
              >
                <span className={`truncate ${main ? 'font-bold' : ''}`}>{name}</span>
                {failed && (
                  <span className="flex-none rounded-full bg-accent-100 px-1.5 text-[10px] font-semibold text-accent-700">
                    Failed
                  </span>
                )}
              </span>
              <span className="relative block h-3 rounded-sm bg-neutral-200" aria-hidden>
                <i
                  className={`absolute top-0 bottom-0 block rounded-sm ${failed ? 'bg-accent' : main ? 'bg-neutral-800' : 'bg-info'}`}
                  style={{ left: `${left * 100}%`, width: `${Math.max((right - left) * 100, 1)}%` }}
                />
              </span>
              <span className="text-right font-mono">{costText(agent.cost_usd, run.model)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const HEADS = ['Work', 'Repo', 'Took', 'Subagents', 'Tokens'];
const columns = '@min-[840px]:grid-cols-[minmax(0,1fr)_130px_110px_80px_80px_70px_80px]';
const th = 'text-right text-[10px] font-bold tracking-wide text-neutral-700 uppercase';

/** The costliest runs of the slice; a row opens to its agents on one time axis. One row is open at a time. */
export function TopSpenders({
  runs,
  open,
  onOpen,
}: {
  runs: TopRun[];
  open: string | null;
  onOpen: (key: string | null) => void;
}) {
  if (runs.length === 0) return <p className="m-0 py-3 text-xs text-neutral-700">No runs in this slice.</p>;
  return (
    <div>
      <div
        className={`grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line px-3 py-2 @max-[840px]:hidden ${columns}`}
      >
        <span className={`${th} text-left`}>Run</span>
        {HEADS.map((head) => (
          <span key={head} className={th}>
            {head}
          </span>
        ))}
        <span className={th}>Cost</span>
      </div>
      <ul className="m-0 list-none p-0">
        {runs.map((run) => {
          const key = runKey(run);
          const opened = open === key;
          const failed = failedOutcome(run.outcome);
          const cells = [
            workLabel(run.work),
            run.repo_name ?? 'No Repo',
            run.took_ms === null ? '—' : duration(run.took_ms),
            String(run.agents.filter((one) => one.agent_id !== null).length),
            tokens(run.tokens),
          ];
          return (
            <li key={key} id={`run-${key}`} className="border-t border-line first:border-t-0" data-testid="top-run">
              <button
                type="button"
                aria-expanded={opened}
                aria-label={`${opened ? 'Hide' : 'Show'} the agents of ${run.title}, ${costText(run.cost_usd, run.model)}`}
                onClick={() => onOpen(opened ? null : key)}
                className={`grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-start gap-3 border-0 px-3 py-2 text-left hover:bg-neutral-100 ${columns} ${opened ? 'bg-info/10' : 'bg-transparent'}`}
              >
                <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-2 text-[12.5px] font-semibold">
                    <span
                      aria-hidden
                      className={`w-3 flex-none text-neutral-600 transition-transform ${opened ? 'rotate-90' : ''}`}
                    >
                      ›
                    </span>
                    <span className="truncate">{run.title}</span>
                    {failed && (
                      <span className="flex-none rounded-full bg-accent-100 px-1.5 text-[10px] font-semibold text-accent-700">
                        failed
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 ml-5 block text-[11.5px] text-neutral-700 @min-[840px]:hidden">
                    {`${cells[0]} · ${cells[1]} · ${cells[2]} · ${cells[3]} subagents · ${cells[4]}`}
                  </span>
                </span>
                {cells.map((cell, index) => (
                  <span key={HEADS[index]} className="text-right font-mono text-xs @max-[840px]:hidden">
                    {cell}
                  </span>
                ))}
                <span className="text-right font-mono text-xs font-semibold">{costText(run.cost_usd, run.model)}</span>
              </button>
              {opened && <AgentLanes run={run} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
