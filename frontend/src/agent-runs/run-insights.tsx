import type { RunInsightsReport } from '@ops-console/shared';
import { accountNameOf, CLIPROXY_ACCOUNT_ID, UNKNOWN_ACCOUNT, UsageRange } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ago } from '../agents/usage-bar';
import { Button } from '../components/ui/button';
import { duration } from '../components/ui/elapsed';
import { useAgentAccounts, useRunFailures, useRunInsights } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ascending } from '../lib/sort';
import { sessionPath } from '../workspace/links';
import { ClassBadge, RemovedChip } from './failure-look';
import { BarList, Delta, Sparkline } from './insight-marks';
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
    <div className={`${card} h-full px-5 pt-4 pb-4`}>
      <div className="mb-3 flex items-baseline gap-2">
        <h3 className="m-0 text-[13px] font-bold">Runs per day</h3>
        <span className="text-[11px] text-neutral-700">stacked by how the run ended</span>
      </div>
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

const panel = `${card} p-4`;

function Panel({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className={`${panel} min-w-0`}>
      <div className="mb-3 flex items-baseline gap-2">
        <h3 className="m-0 text-[13px] font-bold">{title}</h3>
        {note && <span className="min-w-0 flex-1 truncate text-[11px] text-neutral-700">{note}</span>}
        {!note && <span className="flex-1" />}
        {action}
      </div>
      {children}
    </section>
  );
}

/** One headline figure: its value, how it moved from the range before, and its days as a line. */
function Kpi({
  label,
  value,
  tone = '',
  delta,
  spark,
  sub,
}: {
  label: string;
  value: string;
  tone?: string;
  delta: ReactNode;
  spark?: ReactNode;
  sub: ReactNode;
}) {
  return (
    <section aria-label={label} className={`${card} flex min-w-0 flex-col gap-1 px-4 pt-3 pb-3`}>
      <div className="flex items-center gap-2 text-xs text-neutral-700">
        <span className="flex-1">{label}</span>
        {delta}
      </div>
      <div className={`font-mono text-[22px] leading-tight font-bold ${tone}`}>{value}</div>
      <div className="h-8">{spark}</div>
      <div className="truncate text-[11px] text-neutral-700">{sub}</div>
    </section>
  );
}

const linkButton = 'cursor-pointer border-0 bg-transparent p-0 text-[11px] text-accent-700 underline';

/** The latest failures of the range, each with its class and where it happened. */
function LatestFailures({ range, onAll }: { range: RunRange; onAll: () => void }) {
  const query = useRunFailures({ range, account: null, classes: null, agentType: null, source: null });
  const rows = (query.data?.pages[0]?.data ?? []).slice(0, 5);
  return (
    <Panel
      title="Latest failures"
      action={
        rows.length > 0 && (
          <button type="button" onClick={onAll} className={linkButton}>
            See all
          </button>
        )
      }
    >
      {query.isPending && <p className="m-0 text-xs text-neutral-700">Reading the failures…</p>}
      {query.isError && <p className="m-0 text-xs text-accent-700">Could not read the failures.</p>}
      {query.isSuccess && rows.length === 0 && (
        <p className="m-0 py-3 text-xs text-neutral-700">Nothing failed {phraseOf(range)}.</p>
      )}
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        {rows.map((row) => (
          <li key={row.id} className="min-w-0">
            <div className="flex items-center gap-2">
              <ClassBadge failureClass={row.failure_class} />
              <span className="ml-auto flex-none text-[11px] text-neutral-700">{ago(row.at)}</span>
            </div>
            <div className="mt-1 truncate text-[12.5px]">
              {row.session_exists ? (
                <Link to={sessionPath(row.session_id)} className="text-text hover:underline">
                  {row.session_title}
                </Link>
              ) : (
                <span className="text-neutral-700">{row.session_title} (deleted)</span>
              )}
            </div>
            {(row.message || row.failed_tool) && (
              <div className="truncate font-mono text-[11px] text-neutral-700" title={row.message ?? undefined}>
                {row.failed_tool && `${row.failed_tool}: `}
                {row.message?.split('\n')[0]}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const INK = {
  ok: 'var(--color-ok)',
  accent: 'var(--color-accent)',
  info: 'var(--color-info)',
  neutral: 'var(--color-neutral-700)',
};

/**
 * Insights: what the runs that ended in a range add up to and how each figure moved from the range before, how they
 * ended day by day, where the cost went, which Repos and tools did the work, the latest failures, and every split as a
 * table.
 */
export function InsightsView() {
  const [address, setAddress] = useAddress('range', 'by', 'view', 'type', 'source', 'class', 'account');
  const range = rangeOf(address.range);
  const by: By = BY.find((one) => one.id === address.by)?.id ?? 'account';
  const query = useRunInsights(range);
  const report = query.data;
  const note = range === UsageRange.Today ? 'today' : phraseOf(range);
  const before = range === UsageRange.Today ? 'yesterday' : 'the range before';
  const toFailures = () => setAddress({ view: 'failures', type: null, source: null, class: null, account: null });
  return (
    <section aria-label="Insights">
      <div className="mb-3.5 flex flex-wrap items-center gap-3">
        <h2 className="m-0 text-[15px]">Insights</h2>
        <p className="m-0 min-w-0 flex-1 text-xs text-neutral-700">
          Runs that ended {note}, each figure against {before}. Run time, Repo and tool come from the last 90 days of
          run detail.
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
      {report && (
        <Dashboard
          report={report}
          range={range}
          note={note}
          by={by}
          setBy={(next) => setAddress({ by: next === 'account' ? null : next })}
          toFailures={toFailures}
          onSubagentFailures={(type) =>
            setAddress({ view: 'failures', type, source: 'subagent', class: null, account: null })
          }
        />
      )}
    </section>
  );
}

function Dashboard({
  report,
  range,
  note,
  by,
  setBy,
  toFailures,
  onSubagentFailures,
}: {
  report: RunInsightsReport;
  range: RunRange;
  note: string;
  by: By;
  setBy: (by: By) => void;
  toFailures: () => void;
  onSubagentFailures: (type: string) => void;
}) {
  const { totals, previous, days } = report;
  const labels = days.map((day) => dayLabel(day.date, days.length > 14));
  const rate = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);
  const sum = (day: RunInsightsReport['days'][number]) => day.done + day.failed + day.stopped + day.other;
  if (totals.runs === 0) {
    return (
      <p className="rounded-xl border border-line bg-card px-4 py-6 text-center text-[13px] text-neutral-700 shadow-sm">
        No agent runs ended {note}.{previous.runs > 0 && ` ${plural(previous.runs, 'run')} ended in the range before.`}{' '}
        Runs show here once they end.
      </p>
    );
  }
  const models = named(
    report.by_model,
    (one) => (one.model === '' ? null : one.model),
    () => 0,
  ).sort((a, b) => b.cost_usd - a.cost_usd);
  const repos = [...report.by_repo].sort((a, b) => b.runs - a.runs).slice(0, 6);
  const tools = [...report.by_tool].sort((a, b) => b.calls - a.calls).slice(0, 6);
  return (
    <>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        <Kpi
          label="Runs"
          value={totals.runs.toLocaleString('en-US')}
          delta={<Delta now={totals.runs} before={previous.runs} better="neither" />}
          spark={<Sparkline values={days.map(sum)} labels={labels} format={(n) => plural(n, 'run')} color={INK.info} />}
          sub={`${totals.done} done · ${totals.stopped} stopped`}
        />
        <Kpi
          label="Success rate"
          value={rate(totals.success_rate)}
          tone={totals.success_rate === null || totals.success_rate >= 0.8 ? 'text-ok' : 'text-accent-700'}
          delta={<Delta now={totals.success_rate} before={previous.success_rate} better="up" points />}
          spark={
            <Sparkline
              values={days.map((day) => (day.done + day.failed === 0 ? null : day.done / (day.done + day.failed)))}
              labels={labels}
              format={(value) => rate(value)}
              color={INK.ok}
            />
          }
          sub="done of done and failed"
        />
        <Kpi
          label="Failures"
          value={String(totals.failed)}
          tone={totals.failed > 0 ? 'text-accent-700' : ''}
          delta={<Delta now={totals.failed} before={previous.failed} better="down" />}
          spark={
            <Sparkline
              values={days.map((day) => day.failed)}
              labels={labels}
              format={(n) => `${n} failed`}
              color={INK.accent}
            />
          }
          sub={
            totals.failed > 0 ? (
              <button type="button" onClick={toFailures} className={linkButton}>
                See them
              </button>
            ) : (
              'none'
            )
          }
        />
        <Kpi
          label="Cost"
          value={money(totals.cost_usd)}
          delta={<Delta now={totals.cost_usd} before={previous.cost_usd} better="neither" />}
          spark={
            <Sparkline values={days.map((day) => day.cost_usd)} labels={labels} format={money} color={INK.neutral} />
          }
          sub={`about ${money(totals.cost_usd / Math.max(days.length, 1))} a day`}
        />
        <Kpi
          label="Tokens"
          value={tokens(totals.tokens)}
          delta={<Delta now={totals.tokens} before={previous.tokens} better="neither" />}
          spark={
            <Sparkline values={days.map((day) => day.tokens)} labels={labels} format={tokens} color={INK.neutral} />
          }
          sub="input, output and cache"
        />
        <Kpi
          label="Median run"
          value={totals.median_ms === null ? '—' : duration(totals.median_ms)}
          delta={<Delta now={totals.median_ms} before={previous.median_ms} better="down" />}
          sub={
            <span title={`From ${plural(totals.timed_runs, 'run')} with a kept run time`}>
              {totals.p90_ms === null
                ? `from ${plural(totals.timed_runs, 'run')}`
                : `slowest 10% over ${duration(totals.p90_ms)}`}
            </span>
          }
        />
      </div>

      <div className="mt-2.5 grid gap-2.5 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <RunsPerDay report={report} />
        </div>
        <Panel title="Cost by model" note={`${money(totals.cost_usd)} ${note}`}>
          <BarList
            color={INK.info}
            empty="No tokens used in this range."
            bars={models.map((one) => ({
              key: one.model,
              label: one.model === '' ? 'Not split by model' : one.model,
              value: one.cost_usd,
              shown: money(one.cost_usd),
              note: `${percent(one.cost_usd, totals.cost_usd)} · ${tokens(one.tokens)}`,
            }))}
          />
        </Panel>
      </div>

      <div className="mt-2.5 grid gap-2.5 lg:grid-cols-3">
        <Panel title="Busiest Repos" note="by runs">
          <BarList
            color={INK.info}
            empty="No runs in the last 90 days of this range."
            bars={repos.map((one) => ({
              key: `${one.repo_id}:${one.session_exists}`,
              label: !one.session_exists
                ? 'Deleted Sessions'
                : one.repo_id === null
                  ? 'No Repo'
                  : (one.repo_name ?? 'Removed Repo'),
              value: one.runs,
              shown: String(one.runs),
              note: one.failed > 0 ? <span className="text-accent-700">{one.failed} failed</span> : money(one.cost_usd),
            }))}
          />
        </Panel>
        <Panel title="Tools" note="by calls">
          <BarList
            color={INK.neutral}
            empty="No tool calls in this range."
            bars={tools.map((one) => ({
              key: one.tool,
              label: <span className="font-mono text-xs">{one.tool}</span>,
              value: one.calls,
              shown: one.calls.toLocaleString('en-US'),
              note:
                one.failed > 0 ? (
                  <span className="text-accent-700">{percent(one.failed, one.calls)} failed</span>
                ) : (
                  duration(one.total_ms)
                ),
              tip:
                one.avg_wait_ms === null
                  ? undefined
                  : `${plural(one.waited_calls, 'call')} waited on you, ${duration(one.avg_wait_ms)} on average`,
            }))}
          />
        </Panel>
        <LatestFailures range={range} onAll={toFailures} />
      </div>

      <div className="mt-6 mb-2 flex flex-wrap items-center gap-3 px-1">
        <h2 className="m-0 flex-1 text-[15px]">Every split</h2>
        <div role="tablist" aria-label="Break the runs down" className="flex gap-0.5 rounded-lg bg-neutral-200 p-0.75">
          {BY.map((one) => (
            <button
              key={one.id}
              type="button"
              role="tab"
              aria-selected={by === one.id}
              onClick={() => setBy(one.id)}
              className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs ${
                by === one.id ? 'bg-card font-bold text-text shadow-sm' : 'bg-transparent text-neutral-700'
              }`}
            >
              {one.label}
            </button>
          ))}
        </div>
      </div>
      <Breakdown by={by} report={report} range={range} onFailures={onSubagentFailures} />
    </>
  );
}
