import type { RunInsightsReport } from '@ops-console/shared';
import { accountNameOf, MAIN_AGENT_FILTER, UsageRange } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { accountText } from '../components/ui/agent-badge';
import { Button } from '../components/ui/button';
import { duration } from '../components/ui/elapsed';
import { modelFullName } from '../lib/model-names';
import { useAgentAccounts, useRunInsights } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { sessionPath } from '../workspace/links';
import { Delta, Sparkline } from './insight-marks';
import { type Dimension, FILTER_KEYS, type Filters, filterParams, hasFilters, noFilters } from './insights-filters';
import {
  ByWork,
  type CellPick,
  CostPerRun,
  card,
  dayLabel,
  LatestFailures,
  Panel,
  PickList,
  percent,
  plural,
  RunsPerDay,
  Scorecard,
  ToolGrid,
  WhoDidTheWork,
} from './insights-panels';
import { phraseOf, RangePicker, rangeOf } from './range-picker';
import { costText, money, tokens } from './run-look';
import { runKey, TopSpenders } from './top-spenders';
import { workLabel } from './work';

type Report = RunInsightsReport;

const INK = {
  ok: 'var(--color-ok)',
  accent: 'var(--color-accent)',
  info: 'var(--color-info)',
  neutral: 'var(--color-neutral-700)',
};

/** A number that counts from its last value to the new one, in place when the operator asked for less motion. */
function CountUp({ value, format }: { value: number | null; format: (value: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (value === null || start === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const began = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - began) / 450);
      setShown(start + (value - start) * (1 - (1 - k) ** 3));
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{shown === null ? '—' : format(shown)}</>;
}

/** One headline figure: its value, how it moved from the range before, its days as a line, and a line under it. */
function Kpi({
  label,
  value,
  format,
  tone = '',
  delta,
  spark,
  sub,
}: {
  label: string;
  value: number | null;
  format: (value: number) => string;
  tone?: string;
  delta: ReactNode;
  spark?: ReactNode;
  sub: ReactNode;
}) {
  return (
    <section aria-label={label} className={`${card} flex min-w-0 flex-col px-4 py-3 @max-[560px]:px-3`}>
      <div className="flex items-center gap-2 text-xs text-neutral-700">
        <span className="flex-1">{label}</span>
        {delta}
      </div>
      <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${tone}`}>
        <CountUp value={value} format={format} />
      </div>
      <div className="mt-1.5 h-7">{spark}</div>
      <div className="mt-1 truncate text-xs text-neutral-700">{sub}</div>
    </section>
  );
}

const totalOf = (day: Report['days'][number]) => day.done + day.failed + day.stopped + day.other;
const rate = (value: number) => `${Math.round(value * 100)}%`;

/** What a filter's chip reads. */
function chipLabel(key: Dimension, filters: Filters, report: Report | undefined, accountName: (id: string) => string) {
  switch (key) {
    case 'day':
      return `Day: ${dayLabel(filters.day ?? '')}`;
    case 'account':
      return `Account: ${accountName(filters.account ?? '')}`;
    case 'work':
      return `Work: ${workLabel(filters.work ?? '')}`;
    case 'repo': {
      const id = filters.repo;
      const named = report?.by_repo.find((one) => one.repo_id === id)?.repo_name;
      return `Repo: ${id === 'none' ? 'No Repo' : id === 'deleted' ? 'Deleted Sessions' : (named ?? 'Removed Repo')}`;
    }
    case 'model':
      return `Model: ${filters.model === null ? '' : modelFullName(filters.model)}`;
    case 'agent':
      return `Subagent: ${filters.agent}`;
    case 'cell':
      return filters.tool_agent === null
        ? `Tool: ${filters.tool}`
        : `Tool: ${filters.tool} in ${filters.tool_agent === MAIN_AGENT_FILTER ? 'Main agent' : filters.tool_agent}`;
  }
}

/** The address keys a dimension owns. */
const KEYS_OF: Record<Dimension, (typeof FILTER_KEYS)[number][]> = {
  day: ['day'],
  account: ['account'],
  work: ['work'],
  repo: ['repo'],
  model: ['model'],
  agent: ['agent'],
  cell: ['tool', 'tool_agent'],
};

const CHIP_ORDER: Dimension[] = ['day', 'account', 'work', 'repo', 'model', 'agent', 'cell'];

/**
 * Insights: what the agents did in the runs that ended in a range. Every mark is a filter kept in the address; every
 * panel reads the same slice, and a panel ignores its own filter so the picked mark shows against the rest.
 */
export function InsightsView() {
  const [address, setAddress] = useAddress('range', 'view', 'type', 'source', 'class', ...FILTER_KEYS);
  const range = rangeOf(address.range);
  const filters = Object.fromEntries(FILTER_KEYS.map((key) => [key, address[key]])) as Filters;
  const query = useRunInsights(range, filterParams(filters));
  const report = query.data;
  const accounts = useAgentAccounts().data;
  const accountName = (id: string) => {
    const known = accounts?.data.find((one) => one.id === id);
    return known
      ? accountText(known)
      : accountNameOf(id === 'none' ? null : id, accounts?.data ?? [], accounts?.meta.removed ?? []).name;
  };
  const filtered = hasFilters(filters);
  const clear = () => setAddress(noFilters());
  const toggle = (dimension: Dimension, next: Partial<Filters>) => {
    const keys = KEYS_OF[dimension];
    const same = keys.every((key) => (next[key] ?? null) === filters[key]);
    setAddress(Object.fromEntries(keys.map((key) => [key, same ? null : (next[key] ?? null)])));
  };

  useEffect(() => {
    if (!filtered) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      setAddress(noFilters());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtered, setAddress]);

  const chips = CHIP_ORDER.filter((dimension) => KEYS_OF[dimension].some((key) => filters[key] !== null));
  const note = range === UsageRange.Today ? 'today' : phraseOf(range);
  return (
    <section aria-label="Insights" className="@container">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="m-0 mr-2 text-[15px]">Insights</h2>
        <div className="max-w-full overflow-x-auto">
          <RangePicker
            value={range}
            // A day belongs to one range.
            onChange={(next) => setAddress({ range: next === UsageRange.Week ? null : next, day: null })}
          />
        </div>
        {chips.map((dimension) => {
          const text = chipLabel(dimension, filters, report, accountName);
          return (
            <span
              key={dimension}
              className="inline-flex items-center gap-1.5 rounded-full bg-text py-0.75 pr-1.5 pl-3 text-xs font-semibold text-card"
            >
              {text}
              <button
                type="button"
                aria-label={`${text}, remove this filter`}
                onClick={() => setAddress(Object.fromEntries(KEYS_OF[dimension].map((key) => [key, null])))}
                className="flex size-4.5 cursor-pointer items-center justify-center rounded-full border-0 bg-card/20 p-0 text-xs text-card"
              >
                ×
              </button>
            </span>
          );
        })}
        {chips.length > 1 && (
          <button
            type="button"
            onClick={clear}
            className="cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold text-accent-700 underline"
          >
            Clear all
          </button>
        )}
        <span className="flex-1" />
        {report && (
          <span className="text-xs text-neutral-700 @max-[560px]:basis-full">
            {plural(report.totals.runs, 'run')} {note}
            {filtered && ' in this slice'}
          </span>
        )}
      </div>
      {query.isPending && <p className="m-0 px-1 text-[13px] text-neutral-700">Reading the insights…</p>}
      {query.isError && (
        <div
          role="alert"
          className="mb-3 flex items-center gap-3 rounded-lg border border-accent-300 bg-accent-100 px-4 py-2.5 text-xs text-accent-700"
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
        <div
          className={`motion-safe:transition-opacity motion-safe:duration-200 ${query.isPlaceholderData ? 'opacity-55' : ''}`}
          aria-busy={query.isPlaceholderData}
        >
          <Dashboard
            report={report}
            note={note}
            filters={filters}
            filtered={filtered}
            toggle={toggle}
            clear={clear}
            accountName={accountName}
            toFailures={() => setAddress({ ...noFilters(), view: 'failures', type: null, source: null, class: null })}
            onSubagentFailures={(type) =>
              setAddress({ ...noFilters(), view: 'failures', type, source: 'subagent', class: null })
            }
          />
        </div>
      )}
    </section>
  );
}

function Dashboard({
  report,
  note,
  filters,
  filtered,
  toggle,
  clear,
  accountName,
  toFailures,
  onSubagentFailures,
}: {
  report: Report;
  note: string;
  filters: Filters;
  filtered: boolean;
  toggle: (dimension: Dimension, next: Partial<Filters>) => void;
  clear: () => void;
  accountName: (id: string) => string;
  toFailures: () => void;
  onSubagentFailures: (type: string) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { totals, previous, days } = report;
  const labels = days.map((day) => dayLabel(day.date, days.length > 14 ? 'long' : 'day'));
  const day = hover === null ? undefined : days[hover];
  const empty = totals.runs === 0 ? (filtered ? 'No runs match these filters.' : `No agent runs ended ${note}.`) : null;
  const onClear = filtered ? clear : undefined;

  if (totals.runs === 0 && !filtered) {
    return (
      <p className={`${card} px-4 py-6 text-center text-[13px] text-neutral-700`}>
        No agent runs ended {note}.{previous.runs > 0 && ` ${plural(previous.runs, 'run')} ended in the range before.`}{' '}
        Runs show here once they end.
      </p>
    );
  }

  const spark = (values: (number | null)[], format: (value: number) => string, color: string) => (
    <Sparkline values={values} labels={labels} format={format} color={color} hover={hover} onHover={setHover} />
  );
  /** A figure's line: that day's value while a day is hovered, otherwise what it says about the range. */
  const sub = (value: (one: Report['days'][number]) => string, otherwise: ReactNode) =>
    day ? <span className="text-text">{`${dayLabel(day.date)}: ${value(day)}`}</span> : otherwise;
  const dayRate = (one: Report['days'][number]) =>
    one.done + one.failed === 0 ? null : one.done / (one.done + one.failed);
  const perRun = (one: Report['days'][number]) => (totalOf(one) === 0 ? null : one.cost_usd / totalOf(one));
  const previousPerRun = previous.runs === 0 ? null : previous.cost_usd / previous.runs;
  const cellPick: CellPick =
    filters.tool === null ? null : { tool: filters.tool, agent: filters.tool_agent ?? MAIN_AGENT_FILTER };

  const openRun = (key: string) => {
    setOpen(key);
    requestAnimationFrame(() =>
      (document.getElementById(`run-${key}`) ?? document.getElementById('top-spenders'))?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      }),
    );
  };
  const repoKey = (one: Report['by_repo'][number]) =>
    !one.session_exists ? 'deleted' : one.repo_id === null ? 'none' : one.repo_id;
  // A dot past the ten costliest has no agents in the report: Top spenders names it and links to its Session.
  const outside =
    open === null || report.top_runs.some((one) => runKey(one) === open)
      ? undefined
      : report.run_costs.runs.find((one) => runKey(one) === open);

  return (
    <>
      <div className="grid grid-cols-2 gap-2.5 @min-[560px]:grid-cols-3 @min-[1000px]:grid-cols-6">
        <Kpi
          label="Runs"
          value={totals.runs}
          format={(n) => Math.round(n).toLocaleString('en-US')}
          delta={<Delta now={totals.runs} before={previous.runs} better="neither" />}
          spark={spark(days.map(totalOf), (n) => plural(n, 'run'), INK.info)}
          sub={sub((one) => plural(totalOf(one), 'run'), `${totals.done} done · ${totals.stopped} stopped`)}
        />
        <Kpi
          label="Success rate"
          value={totals.success_rate}
          format={rate}
          tone={totals.success_rate === null || totals.success_rate >= 0.8 ? 'text-ok' : 'text-accent-700'}
          delta={<Delta now={totals.success_rate} before={previous.success_rate} better="up" points />}
          spark={spark(days.map(dayRate), rate, INK.ok)}
          sub={sub((one) => {
            const value = dayRate(one);
            return value === null ? '—' : rate(value);
          }, 'done of done and failed')}
        />
        <Kpi
          label="Failures"
          value={totals.failed}
          format={(n) => String(Math.round(n))}
          tone={totals.failed > 0 ? 'text-accent-700' : ''}
          delta={<Delta now={totals.failed} before={previous.failed} better="down" />}
          spark={spark(
            days.map((one) => one.failed),
            (n) => `${n} failed`,
            INK.accent,
          )}
          sub={sub(
            (one) => `${one.failed} failed`,
            totals.failed > 0 ? (
              <button
                type="button"
                onClick={toFailures}
                className="cursor-pointer border-0 bg-transparent p-0 text-[11px] text-accent-700 underline"
              >
                See them
              </button>
            ) : (
              'none'
            ),
          )}
        />
        <Kpi
          label="Cost"
          value={totals.cost_usd}
          format={money}
          delta={<Delta now={totals.cost_usd} before={previous.cost_usd} better="neither" />}
          spark={spark(
            days.map((one) => one.cost_usd),
            money,
            INK.neutral,
          )}
          sub={sub((one) => money(one.cost_usd), `${tokens(totals.tokens)} tokens`)}
        />
        <Kpi
          label="Cost per run"
          value={totals.runs === 0 ? null : totals.cost_usd / totals.runs}
          format={money}
          delta={
            <Delta
              now={totals.runs === 0 ? null : totals.cost_usd / totals.runs}
              before={previousPerRun}
              better="down"
            />
          }
          spark={spark(days.map(perRun), money, INK.neutral)}
          sub={sub(
            (one) => {
              const value = perRun(one);
              return value === null ? '—' : money(value);
            },
            `${(totals.runs === 0 ? 0 : totals.subagents / totals.runs).toFixed(1)} subagents per run`,
          )}
        />
        <Kpi
          label="Median run"
          value={totals.median_ms}
          format={duration}
          delta={<Delta now={totals.median_ms} before={previous.median_ms} better="down" />}
          spark={spark(
            days.map((one) => one.median_ms),
            duration,
            INK.neutral,
          )}
          sub={sub(
            (one) => (one.median_ms === null ? '—' : duration(one.median_ms)),
            <span title={`From ${plural(totals.timed_runs, 'run')} with a kept run time`}>
              {totals.p90_ms === null
                ? `from ${plural(totals.timed_runs, 'run')}`
                : `slowest 10% over ${duration(totals.p90_ms)}`}
            </span>,
          )}
        />
      </div>

      <div className="mt-6 grid gap-x-2.5 gap-y-6 @min-[760px]:grid-cols-3">
        <div className="min-w-0 @min-[760px]:col-span-2">
          <RunsPerDay
            report={report}
            picked={filters.day}
            hover={hover}
            onHover={setHover}
            onPick={(date) => toggle('day', { day: date })}
          />
        </div>
        <WhoDidTheWork
          agents={report.agents}
          picked={filters.agent}
          onPick={(type) => toggle('agent', { agent: type })}
          empty={report.agents.length === 0 ? (empty ?? 'No agents in this slice.') : null}
          onClear={onClear}
        />
      </div>

      <div className="mt-6">
        <Scorecard
          agents={report.agents}
          picked={filters.agent}
          onPick={(type) => toggle('agent', { agent: type })}
          onFailures={onSubagentFailures}
          sparkline={(values) => (
            <Sparkline
              values={values}
              labels={labels}
              format={rate}
              color={INK.accent}
              hover={hover}
              onHover={setHover}
              className="h-5.5"
            />
          )}
          empty={null}
          onClear={onClear}
        />
      </div>

      <div className="mt-6 grid gap-x-2.5 gap-y-6 @min-[760px]:grid-cols-3">
        <div className="min-w-0 @min-[760px]:col-span-2">
          <ToolGrid
            cells={report.tool_agents}
            picked={cellPick}
            onPick={(tool, agent) => toggle('cell', { tool, tool_agent: agent })}
            empty={null}
            onClear={onClear}
          />
        </div>
        <ByWork
          rows={report.by_work}
          picked={filters.work}
          onPick={(work) => toggle('work', { work })}
          empty={null}
          onClear={onClear}
        />
      </div>

      <div className="mt-6 grid gap-x-2.5 gap-y-6 @min-[760px]:grid-cols-3">
        <div className="min-w-0 @min-[760px]:col-span-2">
          <CostPerRun costs={report.run_costs} open={open} onOpen={openRun} empty={null} onClear={onClear} />
        </div>
        <LatestFailures rows={report.latest_failures} onAll={toFailures} />
      </div>

      <div className="mt-6 grid gap-x-2.5 gap-y-6 @min-[520px]:grid-cols-2">
        <Panel
          title="Repos"
          note="by cost"
          empty={report.by_repo.length === 0 ? 'No runs in this slice.' : null}
          onClear={onClear}
        >
          <PickList
            label="Repos by cost"
            paint="bg-info"
            picked={filters.repo}
            onPick={(repo) => toggle('repo', { repo })}
            rows={[...report.by_repo]
              .sort((a, b) => b.cost_usd - a.cost_usd)
              .map((one) => ({
                key: repoKey(one),
                label: !one.session_exists
                  ? 'Deleted Sessions'
                  : one.repo_id === null
                    ? 'No Repo'
                    : (one.repo_name ?? 'Removed Repo'),
                value: one.cost_usd,
                shown: money(one.cost_usd),
                detail: `${plural(one.runs, 'run')}${one.failed > 0 ? ` · ${one.failed} failed` : ''}`,
              }))}
          />
        </Panel>
        <Panel
          title="Models"
          note="by cost"
          empty={report.by_model.length === 0 ? 'No tokens used in this slice.' : null}
          onClear={onClear}
        >
          <PickList
            label="Models by cost"
            paint="bg-info"
            picked={filters.model}
            onPick={(model) => toggle('model', { model })}
            rows={[...report.by_model]
              .sort((a, b) => b.cost_usd - a.cost_usd)
              .map((one) => ({
                key: one.model,
                label: one.model === '' ? 'Not split by model (earlier runs)' : modelFullName(one.model),
                value: one.cost_usd,
                shown: costText(one.cost_usd, one.model),
                still: one.model === '',
                detail: `${percent(one.cost_usd, totals.cost_usd)} · ${tokens(one.tokens)} tokens`,
              }))}
          />
        </Panel>
      </div>

      <div className="mt-6" id="top-spenders">
        <Panel
          title="Top spenders"
          note="runs, most cost first · a row opens its agents on a timeline"
          empty={empty}
          onClear={onClear}
        >
          {outside && (
            <p className="m-0 mb-2 rounded-md bg-info/10 px-3 py-2 text-xs">
              <strong>{outside.title}</strong> ({money(outside.cost_usd)}) is not among the ten costliest.{' '}
              <Link to={sessionPath(outside.session_id)} className="font-semibold text-accent-700">
                Open the run
              </Link>
            </p>
          )}
          <TopSpenders runs={report.top_runs} open={open} onOpen={setOpen} />
        </Panel>
      </div>
      {filters.account !== null && (
        <p className="m-0 mt-3 px-1 text-[11px] text-neutral-700">Only runs on {accountName(filters.account)}.</p>
      )}
    </>
  );
}
