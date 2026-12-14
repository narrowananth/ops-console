import type { RunInsightsReport } from '@ops-console/shared';
import { accountNameOf, CLIPROXY_ACCOUNT_ID, UNKNOWN_ACCOUNT, UsageRange } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Button } from '../components/ui/button';
import { duration } from '../components/ui/elapsed';
import { useAgentAccounts, useRunInsights } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ascending } from '../lib/sort';
import { RemovedChip } from './failure-look';
import { phraseOf, RangePicker, type RunRange, rangeOf } from './range-picker';
import { money, tokens } from './run-look';

const card = 'rounded-xl border border-line bg-card shadow-sm';
const th = 'px-3 py-2 text-right text-[10px] font-bold tracking-wide text-neutral-700 uppercase first:text-left';
const td = 'px-3 py-2 text-right font-mono text-xs first:text-left first:font-sans first:text-[12.5px]';

const BY = [
  { id: 'account', label: 'By account' },
  { id: 'model', label: 'By model' },
  { id: 'repo', label: 'By Repo' },
  { id: 'tool', label: 'By tool' },
  { id: 'type', label: 'By subagent type' },
] as const;
type By = (typeof BY)[number]['id'];

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const percent = (part: number, whole: number) => (whole <= 0 ? '0%' : `${Math.round((part / whole) * 100)}%`);

function Figure({ label, value, sub, tone = '' }: { label: string; value: string; sub: ReactNode; tone?: string }) {
  return (
    <section aria-label={label} className={`${card} px-4 py-3`}>
      <div className="text-xs text-neutral-700">{label}</div>
      <div className={`mt-0.5 font-mono text-xl font-bold ${tone}`}>{value}</div>
      <div className="mt-0.5 text-xs text-neutral-700">{sub}</div>
    </section>
  );
}

/** `Thu 6`, or `Nov 6` on a long range, from a local `YYYY-MM-DD`. */
function dayLabel(date: string, long: boolean): string {
  const [year, month, day] = date.split('-').map(Number);
  const at = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  if (long) return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${at.toLocaleDateString('en-US', { weekday: 'short' })} ${at.getDate()}`;
}

const OUTCOMES = [
  { key: 'done', label: 'Done', paint: 'bg-ok' },
  { key: 'stopped', label: 'Stopped', paint: 'bg-neutral-400' },
  { key: 'other', label: 'Outcome not kept', paint: 'bg-neutral-300' },
  { key: 'failed', label: 'Failed', paint: 'bg-accent' },
] as const;

/** One column per local day, its runs stacked by how they ended. */
function RunsPerDay({ report }: { report: RunInsightsReport }) {
  const totalOf = (day: RunInsightsReport['days'][number]) => day.done + day.failed + day.stopped + day.other;
  const max = Math.max(...report.days.map(totalOf), 1);
  const crowded = report.days.length > 14;
  const every = Math.ceil(report.days.length / 10);
  const sums = OUTCOMES.map((one) => ({
    ...one,
    n: report.days.reduce((sum, day) => sum + day[one.key], 0),
  }));
  return (
    <div className={`${card} px-5 pt-4 pb-4`}>
      <div role="img" aria-label="Runs per day" className={`flex h-44 items-end ${crowded ? 'gap-px' : 'gap-1.5'}`}>
        {report.days.map((day, index) => {
          const total = totalOf(day);
          const today = day.date === report.to;
          return (
            <div
              key={day.date}
              title={`${dayLabel(day.date, false)}: ${plural(total, 'run')}${OUTCOMES.filter((one) => day[one.key] > 0)
                .map((one) => `\n${one.label} ${day[one.key]}`)
                .join('')}`}
              className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end"
            >
              <div className="flex w-full flex-1 flex-col items-center justify-end pb-6">
                {!crowded && total > 0 && (
                  <span className="mb-1 font-mono text-[10px] font-semibold text-neutral-800">{total}</span>
                )}
                <div
                  className={`flex w-full max-w-14 flex-col-reverse overflow-hidden rounded-t-md ${today ? 'ring-2 ring-accent/30' : ''}`}
                  style={{
                    height: total === 0 ? '2px' : `${Math.max((total / max) * (crowded ? 100 : 86), 2)}%`,
                    ...(total === 0 ? { backgroundColor: 'var(--color-neutral-300)' } : {}),
                  }}
                >
                  {OUTCOMES.map((one) => (
                    <i
                      key={one.key}
                      className={`block ${one.paint}`}
                      style={{ height: total === 0 ? 0 : `${(day[one.key] / total) * 100}%` }}
                    />
                  ))}
                </div>
              </div>
              <span
                className={`absolute bottom-0 h-5 text-[10px] whitespace-nowrap ${today ? 'font-bold text-text' : 'text-neutral-700'}`}
              >
                {crowded
                  ? today
                    ? 'today'
                    : index % every === 0
                      ? dayLabel(day.date, true)
                      : ''
                  : `${dayLabel(day.date, false)}${today ? ' · today' : ''}`}
              </span>
            </div>
          );
        })}
      </div>
      <ul className="m-0 mt-3 flex list-none flex-wrap gap-2 border-t border-line p-0 pt-3 text-xs">
        {sums
          .filter((one) => one.n > 0)
          .map((one) => (
            <li key={one.key} className="flex items-center gap-1.5 rounded-full bg-bg px-2.5 py-1 text-neutral-800">
              <i className={`block size-2 rounded-sm ${one.paint}`} />
              {one.label}
              <span className="font-mono text-neutral-700">{one.n}</span>
            </li>
          ))}
      </ul>
    </div>
  );
}

type Row = { key: string; cells: ReactNode[] };

function Table({ heads, rows, empty }: { heads: string[]; rows: Row[]; empty: string }) {
  if (rows.length === 0) return <p className={`${card} m-0 px-4 py-3 text-xs text-neutral-700`}>{empty}</p>;
  return (
    <div className={`${card} overflow-x-auto`}>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-line">
            {heads.map((head) => (
              <th key={head} className={th}>
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-line first:border-t-0">
              {row.cells.map((cell, index) => (
                <td key={heads[index]} className={td}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Named rows A→Z, then the rows that are no name (CLIProxy, not attributed, deleted) in the order given. */
function named<T>(rows: T[], key: (row: T) => string | null, tail: (row: T) => number): T[] {
  return [
    ...ascending(
      rows.filter((row) => key(row) !== null),
      (row) => key(row) ?? '',
    ),
    ...rows.filter((row) => key(row) === null).sort((a, b) => tail(a) - tail(b)),
  ];
}

function Breakdown({
  by,
  report,
  range,
  onFailures,
}: {
  by: By;
  report: RunInsightsReport;
  range: RunRange;
  onFailures: (type: string) => void;
}) {
  const list = useAgentAccounts().data;
  const cost = report.totals.cost_usd;
  const spent = (usd: number) => `${money(usd)} · ${percent(usd, cost)}`;
  if (by === 'account') {
    const rows = named(
      report.by_account.map((one) => {
        const { name, removed } = accountNameOf(one.account_id, list?.data ?? [], list?.meta.removed ?? []);
        return { ...one, label: name, removed };
      }),
      // Unknown account is no name either: it sorts with CLIProxy, before Not attributed.
      (one) =>
        one.account_id === null ||
        one.account_id === CLIPROXY_ACCOUNT_ID ||
        (one.removed && one.label === UNKNOWN_ACCOUNT)
          ? null
          : one.label,
      (one) => (one.account_id === null ? 1 : 0),
    );
    return (
      <Table
        heads={['Account', 'Runs', 'Failed', 'Tokens', 'Cost']}
        empty="No runs ended in this range."
        rows={rows.map((one) => ({
          key: String(one.account_id),
          cells: [
            one.removed ? (
              <span key="account" className="inline-flex items-center gap-2">
                {one.label}
                <RemovedChip />
              </span>
            ) : (
              one.label
            ),
            one.runs,
            one.failed,
            tokens(one.tokens),
            spent(one.cost_usd),
          ],
        }))}
      />
    );
  }
  if (by === 'model') {
    const rows = named(
      report.by_model,
      (one) => (one.model === '' ? null : one.model),
      () => 0,
    );
    return (
      <Table
        heads={['Model', 'Tokens', 'Cost']}
        empty="No tokens used in this range."
        rows={rows.map((one) => ({
          key: one.model,
          cells: [
            one.model === '' ? 'Not split by model (earlier runs)' : one.model,
            tokens(one.tokens),
            spent(one.cost_usd),
          ],
        }))}
      />
    );
  }
  if (by === 'repo') {
    const labelOf = (one: RunInsightsReport['by_repo'][number]) =>
      !one.session_exists ? 'Deleted Sessions' : one.repo_id === null ? 'No Repo' : (one.repo_name ?? 'Removed Repo');
    const rows = named(
      report.by_repo,
      (one) => (one.session_exists && one.repo_id !== null ? labelOf(one) : null),
      (one) => (one.session_exists ? 0 : 1),
    );
    return (
      <Table
        heads={['Repo', 'Runs', 'Failed', 'Tokens', 'Cost']}
        empty="No runs in the last 90 days of this range."
        rows={rows.map((one) => ({
          key: `${one.repo_id}:${one.session_exists}`,
          cells: [labelOf(one), one.runs, one.failed, tokens(one.tokens), money(one.cost_usd)],
        }))}
      />
    );
  }
  if (by === 'tool') {
    return (
      <Table
        heads={['Tool', 'Calls', 'Failed', 'Run time', 'Average wait']}
        empty="No tool calls in this range."
        rows={ascending(report.by_tool, (one) => one.tool).map((one) => ({
          key: one.tool,
          cells: [
            one.tool,
            one.calls.toLocaleString('en-US'),
            one.failed,
            duration(one.total_ms),
            one.avg_wait_ms === null ? '—' : `${duration(one.avg_wait_ms)} · ${plural(one.waited_calls, 'call')}`,
          ],
        }))}
      />
    );
  }
  const rows = named(
    report.by_subagent_type,
    (one) => (one.type === '?' ? null : one.type),
    () => 0,
  );
  return (
    <Table
      heads={['Subagent type', 'Agents', 'Failed', 'Failure rate', 'Average time', 'Cost']}
      empty="No subagents ran in this range."
      rows={rows.map((one) => {
        const failed =
          one.failed > 0 && one.type !== '?' ? (
            <button
              key="failed"
              type="button"
              title={`List the ${one.type} subagents that failed ${phraseOf(range)}`}
              onClick={() => onFailures(one.type)}
              className="cursor-pointer border-0 bg-transparent p-0 font-mono text-xs font-semibold text-accent-700 underline"
            >
              {one.failed} failed
            </button>
          ) : (
            one.failed
          );
        return {
          key: one.type,
          cells: [
            one.type === '?' ? 'Type not kept (earlier runs)' : one.type,
            one.agents,
            failed,
            percent(one.failed, one.agents),
            one.avg_ms === null ? '—' : duration(one.avg_ms),
            money(one.cost_usd),
          ],
        };
      })}
    />
  );
}

/**
 * Insights: what the runs that ended in a range add up to, how they ended, how long they took and what they cost, and
 * the same split by account, model, Repo, tool and subagent type.
 */
export function InsightsView() {
  const [address, setAddress] = useAddress('range', 'by', 'view', 'type', 'source', 'class', 'account');
  const range = rangeOf(address.range);
  const by: By = BY.find((one) => one.id === address.by)?.id ?? 'account';
  const query = useRunInsights(range);
  const report = query.data;
  const note = range === UsageRange.Today ? 'today' : phraseOf(range);
  return (
    <section aria-label="Insights">
      <div className="mb-3.5 flex flex-wrap items-center gap-3">
        <p className="m-0 min-w-0 flex-1 text-xs text-neutral-700">
          Counts, tokens and cost come from the usage history. Run time, Repo and tool come from the last 90 days of run
          detail.
        </p>
        <RangePicker value={range} onChange={(next) => setAddress({ range: next === UsageRange.Week ? null : next })} />
      </div>
      {query.isPending && <p className="m-0 px-1 text-[13px] text-neutral-700">Reading the insights…</p>}
      {query.isError && (
        <div
          role="alert"
          className="flex items-center gap-3 rounded-lg border border-accent-300 bg-accent-100 px-4 py-2.5 text-xs text-accent-700"
        >
          <span className="flex-1">
            <strong>Could not read the insights:</strong> {query.error.message}
          </span>
          <Button className="px-3 py-1.25 text-xs" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {report && report.totals.runs === 0 && (
        <p className="rounded-xl border border-line bg-card px-4 py-6 text-center text-[13px] text-neutral-700 shadow-sm">
          No agent runs ended {note}. Runs show here once they end.
        </p>
      )}
      {report && report.totals.runs > 0 && (
        <>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <Figure label="Runs" value={String(report.totals.runs)} sub={`ended ${note}`} />
            <Figure
              label="Success rate"
              value={report.totals.success_rate === null ? '—' : `${Math.round(report.totals.success_rate * 100)}%`}
              sub="done of done and failed"
              tone={
                report.totals.success_rate === null || report.totals.success_rate >= 0.8 ? 'text-ok' : 'text-accent-700'
              }
            />
            <Figure
              label="Failures"
              value={String(report.totals.failed)}
              tone={report.totals.failed > 0 ? 'text-accent-700' : ''}
              sub={
                report.totals.failed > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setAddress({ view: 'failures', type: null, source: null, class: null, account: null })
                    }
                    className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
                  >
                    See them
                  </button>
                ) : (
                  'none'
                )
              }
            />
            <Figure
              label="Cost"
              value={money(report.totals.cost_usd)}
              sub="an estimate: a subscription is not billed by the token"
            />
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2.5 md:grid-cols-3">
            <Figure
              label="Median run"
              value={report.totals.median_ms === null ? '—' : duration(report.totals.median_ms)}
              sub={`from ${plural(report.totals.timed_runs, 'run')}`}
            />
            <Figure
              label="Slowest 10%"
              value={report.totals.p90_ms === null ? '—' : duration(report.totals.p90_ms)}
              sub="a run took this long or less 9 times in 10"
            />
            <Figure label="Tokens" value={tokens(report.totals.tokens)} sub="input, output and cache" />
          </div>
          <div className="mt-6 mb-2 flex items-baseline gap-2 px-1">
            <h2 className="m-0 text-[15px]">Runs per day</h2>
            <span className="text-xs text-neutral-700">stacked by how the run ended</span>
          </div>
          <RunsPerDay report={report} />
          <div className="mt-6 mb-2 flex flex-wrap items-center gap-3 px-1">
            <h2 className="m-0 flex-1 text-[15px]">Breakdown</h2>
            <div
              role="tablist"
              aria-label="Break the runs down"
              className="flex gap-0.5 rounded-lg bg-neutral-200 p-0.75"
            >
              {BY.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  role="tab"
                  aria-selected={by === one.id}
                  onClick={() => setAddress({ by: one.id === 'account' ? null : one.id })}
                  className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs ${
                    by === one.id ? 'bg-card font-bold text-text shadow-sm' : 'bg-transparent text-neutral-700'
                  }`}
                >
                  {one.label}
                </button>
              ))}
            </div>
          </div>
          <Breakdown
            by={by}
            report={report}
            range={range}
            onFailures={(type) =>
              setAddress({ view: 'failures', type, source: 'subagent', class: null, account: null })
            }
          />
        </>
      )}
    </section>
  );
}
