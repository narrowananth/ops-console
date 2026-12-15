import { type RunInsightsReport, RunOutcome } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { ago } from '../agents/usage-bar';
import { DayBars } from '../components/ui/day-bars';
import { duration } from '../components/ui/elapsed';
import { sessionPath } from '../workspace/links';
import { ClassBadge } from './failure-look';
import { toolAgentOf } from './insights-filters';
import { money } from './run-look';
import { failedOutcome, runKey } from './top-spenders';
import { workLabel, workText } from './work';

type Report = RunInsightsReport;

export const card = 'rounded-xl border border-line bg-card shadow-sm';
const th = 'px-3 py-2 text-right text-[10px] font-bold tracking-wide text-neutral-700 uppercase first:text-left';
const td = 'px-3 py-2 text-right font-mono text-xs first:text-left first:font-sans first:text-[12.5px]';
const linkButton = 'cursor-pointer border-0 bg-transparent p-0 text-[11px] font-semibold text-accent-700 underline';

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
export const percent = (part: number, whole: number) => (whole <= 0 ? '0%' : `${Math.round((part / whole) * 100)}%`);

/** `Thu 6`, `Nov 6` on a long range, or `Thu` when short, from a local `YYYY-MM-DD`. */
export function dayLabel(date: string, form: 'day' | 'long' | 'short' = 'day'): string {
  const [year, month, day] = date.split('-').map(Number);
  const at = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  if (form === 'long') return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const weekday = at.toLocaleDateString('en-US', { weekday: 'short' });
  return form === 'short' ? weekday : `${weekday} ${at.getDate()}`;
}

/** A panel: a title, a note, an action on the right, and its content or, for an empty slice, why it is empty. */
export function Panel({
  title,
  note,
  action,
  empty = null,
  onClear,
  className = '',
  bare = false,
  children,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
  /** Shown instead of the content when set. */
  empty?: string | null;
  /** Offered beside `empty` while filters narrow the slice. */
  onClear?: () => void;
  className?: string;
  /** The content brings its own card, as the day chart does. */
  bare?: boolean;
  children: ReactNode;
}) {
  const body =
    empty === null ? (
      children
    ) : (
      <p className="m-0 py-3 text-xs text-neutral-700">
        {empty}{' '}
        {onClear && (
          <button type="button" onClick={onClear} className={linkButton}>
            Clear filters
          </button>
        )}
      </p>
    );
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col ${className}`}>
      <div className="mb-2 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 px-1">
        <h2 className="m-0 text-[15px]">{title}</h2>
        {note && <span className="min-w-0 flex-1 text-xs text-neutral-700 @max-[560px]:basis-full">{note}</span>}
        {!note && <span className="flex-1" />}
        {action}
      </div>
      {bare && empty === null ? body : <div className={`${card} flex min-w-0 flex-1 flex-col p-4`}>{body}</div>}
    </section>
  );
}

/** Chart or Table: the same numbers, drawn or listed. */
export function TableSwitch({ table, onChange }: { table: boolean; onChange: (table: boolean) => void }) {
  return (
    <fieldset aria-label="Show as" className="m-0 flex gap-0.5 rounded-md border-0 bg-neutral-200 p-0.5">
      {(['Chart', 'Table'] as const).map((one) => {
        const on = (one === 'Table') === table;
        return (
          <button
            key={one}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(one === 'Table')}
            className={`cursor-pointer rounded border-0 px-2 py-0.5 text-[11px] ${on ? 'bg-card font-bold shadow-sm' : 'bg-transparent text-neutral-700'}`}
          >
            {one}
          </button>
        );
      })}
    </fieldset>
  );
}

type Row = { key: string; cells: ReactNode[] };

/** A plain table: names left, numbers right. */
export function Table({ heads, rows, className = '' }: { heads: string[]; rows: Row[]; className?: string }) {
  return (
    <div className={`overflow-x-auto ${className}`}>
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

const OUTCOMES = [
  { key: 'done', label: 'Done', paint: 'bg-ok' },
  { key: 'stopped', label: 'Stopped', paint: 'bg-neutral-400' },
  { key: 'other', label: 'Outcome not kept', paint: 'bg-neutral-300' },
  { key: 'failed', label: 'Failed', paint: 'bg-accent' },
] as const;

const totalOf = (day: Report['days'][number]) => day.done + day.failed + day.stopped + day.other;

/** One column per local day, its runs stacked by how they ended. A day is a filter; hovering one marks it everywhere. */
export function RunsPerDay({
  report,
  picked,
  hover,
  onHover,
  onPick,
}: {
  report: Report;
  picked: string | null;
  hover: number | null;
  onHover: (index: number | null) => void;
  onPick: (date: string) => void;
}) {
  const [table, setTable] = useState(false);
  const runs = report.days.reduce((sum, day) => sum + totalOf(day), 0);
  const peak = report.days.reduce<Report['days'][number] | undefined>(
    (best, day) => (best === undefined || totalOf(day) > totalOf(best) ? day : best),
    undefined,
  );
  const count = (n: number) => String(Math.round(n));
  return (
    <Panel
      title="Runs per day"
      note="stacked by how the run ended · click a day to filter"
      action={<TableSwitch table={table} onChange={setTable} />}
      className="h-full"
      bare={!table}
    >
      {table ? (
        <Table
          heads={['Day', 'Done', 'Failed', 'Stopped', 'Runs', 'Cost']}
          rows={report.days.map((day) => ({
            key: day.date,
            cells: [dayLabel(day.date), day.done, day.failed, day.stopped, totalOf(day), money(day.cost_usd)],
          }))}
        />
      ) : (
        <DayBars
          label="Runs per day"
          today={report.to}
          format={count}
          picked={picked}
          hover={hover}
          onHover={onHover}
          onPick={onPick}
          summary={[
            { value: count(runs), label: 'runs ended' },
            { value: (runs / Math.max(report.days.length, 1)).toFixed(1), label: 'a day on average' },
            ...(peak && totalOf(peak) > 0
              ? [{ value: count(totalOf(peak)), label: `peak, ${dayLabel(peak.date)}` }]
              : []),
            {
              value: count(report.days.reduce((sum, day) => sum + day.failed, 0)),
              label: 'failed',
            },
          ]}
          series={OUTCOMES.map((one) => ({ key: one.key, label: one.label, paint: { className: one.paint } }))}
          days={report.days.map((day) => ({
            date: day.date,
            label: dayLabel(day.date),
            short: dayLabel(day.date, 'long'),
            total: totalOf(day),
            extra: [`Cost ${money(day.cost_usd)}`],
            parts: OUTCOMES.map((one) => ({
              key: one.key,
              label: one.label,
              value: day[one.key],
              paint: { className: one.paint },
            })),
          }))}
        />
      )}
    </Panel>
  );
}

export type PickRow = {
  key: string;
  label: string;
  value: number;
  shown: string;
  detail?: ReactNode;
  tip?: string;
  /** A bar of its own colour, for the main agent. */
  paint?: string;
  /** Not a filter. */
  still?: boolean;
};

/** Named rows with a bar sized against the largest; a row is a filter, and the picked one stays bright. */
export function PickList({
  rows,
  picked,
  onPick,
  paint,
  label,
}: {
  rows: PickRow[];
  picked: string | null;
  onPick: (key: string) => void;
  paint: string;
  label: string;
}) {
  const max = Math.max(...rows.map((one) => one.value), 0) || 1;
  return (
    <ul aria-label={label} className="-mx-2 m-0 flex list-none flex-col gap-0.5 p-0">
      {rows.map((row) => {
        const chosen = picked === row.key;
        const body = (
          <>
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={row.label}>
                {row.label}
              </span>
              <span className="flex-none font-mono text-xs font-semibold">{row.shown}</span>
            </span>
            <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-neutral-200">
              <i
                className={`block h-full rounded-full motion-safe:transition-[width] motion-safe:duration-500 ${row.paint ?? paint}`}
                style={{ width: `${Math.max((row.value / max) * 100, row.value > 0 ? 1 : 0)}%` }}
              />
            </span>
            {row.detail && <span className="mt-0.5 block text-[11px] text-neutral-700">{row.detail}</span>}
          </>
        );
        const look = `block w-full rounded-md border-0 px-2 py-1.5 text-left ${
          chosen ? 'bg-info/12' : 'bg-transparent'
        } ${picked !== null && !chosen ? 'opacity-45' : ''}`;
        return (
          <li key={row.key} title={row.tip}>
            {row.still ? (
              <div className={look}>{body}</div>
            ) : (
              <button
                type="button"
                aria-pressed={chosen}
                onClick={() => onPick(row.key)}
                className={`${look} cursor-pointer hover:bg-neutral-200`}
              >
                {body}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const typeName = (type: string | null) => (type === null ? 'Main agent' : type === '?' ? 'Type not kept' : type);

/** The cost split into the main agent and the subagents, then each by cost. Subagent types are filters. */
export function WhoDidTheWork({
  agents,
  picked,
  onPick,
  empty,
  onClear,
}: {
  agents: Report['agents'];
  picked: string | null;
  onPick: (type: string) => void;
  empty: string | null;
  onClear?: () => void;
}) {
  const total = agents.reduce((sum, one) => sum + one.cost_usd, 0);
  const main = agents.find((one) => one.type === null)?.cost_usd ?? 0;
  const rows = [...agents].sort((a, b) => b.cost_usd - a.cost_usd);
  return (
    <Panel
      title="Who did the work"
      note="cost, main agent against subagents"
      empty={empty}
      onClear={onClear}
      className="h-full"
    >
      <div
        className="mb-3 flex h-6.5 gap-0.5 overflow-hidden rounded-lg font-mono text-[11px] font-semibold text-white"
        role="img"
        aria-label={`Main agent ${percent(main, total)}, subagents ${percent(total - main, total)} of ${money(total)}`}
      >
        <span
          className="flex items-center overflow-hidden bg-neutral-800 px-2 whitespace-nowrap motion-safe:transition-[flex-grow] motion-safe:duration-500"
          style={{ flexGrow: main || 0.0001 }}
        >
          Main {percent(main, total)}
        </span>
        <span
          className="flex items-center overflow-hidden bg-info px-2 whitespace-nowrap motion-safe:transition-[flex-grow] motion-safe:duration-500"
          style={{ flexGrow: total - main || 0.0001 }}
        >
          Subagents {percent(total - main, total)}
        </span>
      </div>
      <PickList
        label="Agents by cost"
        paint="bg-info"
        picked={picked}
        onPick={onPick}
        rows={rows.map((one) => ({
          key: one.type ?? '',
          label: typeName(one.type),
          value: one.cost_usd,
          shown: money(one.cost_usd),
          paint: one.type === null ? 'bg-neutral-800' : undefined,
          still: one.type === null || one.type === '?',
          detail: `${percent(one.cost_usd, total)} · ${plural(one.agents, one.type === null ? 'run' : 'agent')} · ${money(one.agents === 0 ? 0 : one.cost_usd / one.agents)} each`,
        }))}
      />
    </Panel>
  );
}

/** Failure rate at or over this reads "fails often". */
const OFTEN = 0.25;

/** Each subagent type, worst failure rate first. A row is a filter; the failed count opens its failures. */
export function Scorecard({
  agents,
  picked,
  onPick,
  onFailures,
  sparkline,
  empty,
  onClear,
}: {
  agents: Report['agents'];
  picked: string | null;
  onPick: (type: string) => void;
  onFailures: (type: string) => void;
  /** The failure rate per day, drawn. */
  sparkline: (values: (number | null)[]) => ReactNode;
  empty: string | null;
  onClear?: () => void;
}) {
  const rate = (one: { agents: number; failed: number }) => (one.agents === 0 ? 0 : one.failed / one.agents);
  const rows = agents.filter((one) => one.type !== null).sort((a, b) => rate(b) - rate(a) || b.cost_usd - a.cost_usd);
  const cell = 'px-3 py-2 text-right font-mono text-xs @max-[840px]:p-0 @max-[840px]:text-left';
  const label =
    '@max-[840px]:before:mb-px @max-[840px]:before:block @max-[840px]:before:font-sans @max-[840px]:before:text-[9.5px] @max-[840px]:before:font-bold @max-[840px]:before:tracking-wide @max-[840px]:before:text-neutral-700 @max-[840px]:before:uppercase @max-[840px]:before:content-[attr(data-label)]';
  return (
    <Panel
      title="Subagent scorecard"
      note="each subagent type, worst failure rate first · a row filters, a failure count opens Failures"
      empty={empty ?? (rows.length === 0 ? 'No subagents ran in this slice.' : null)}
      onClear={onClear}
    >
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead className="@max-[840px]:hidden">
            <tr className="border-b border-line">
              {['Subagent type', 'Agents', 'Failure rate', 'Failed', 'Trend', 'Avg time', 'Cost per agent', 'Cost'].map(
                (head) => (
                  <th key={head} className={th}>
                    {head}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((one) => {
              const type = one.type ?? '';
              const chosen = picked === type;
              const share = rate(one);
              const before = one.previous_agents === 0 ? null : one.previous_failed / one.previous_agents;
              const pick = () => one.type !== '?' && onPick(type);
              return (
                <tr
                  key={type}
                  data-testid="scorecard-row"
                  tabIndex={one.type === '?' ? undefined : 0}
                  aria-selected={chosen}
                  title={`${typeName(one.type)}: ${percent(one.failed, one.agents)} failed${before === null ? '' : `, ${Math.round(before * 100)}% in the range before`}`}
                  onClick={pick}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      pick();
                    }
                  }}
                  className={`border-t border-line first:border-t-0 @max-[840px]:grid @max-[840px]:grid-cols-3 @max-[840px]:gap-x-2.5 @max-[840px]:gap-y-1.5 @max-[840px]:px-1 @max-[840px]:py-3 ${
                    one.type === '?' ? '' : 'cursor-pointer hover:bg-neutral-100'
                  } ${chosen ? 'bg-info/10' : ''} ${picked !== null && !chosen ? 'opacity-45' : ''}`}
                >
                  <td className="px-3 py-2 text-left text-[13px] font-semibold @max-[840px]:col-span-full @max-[840px]:p-0">
                    {typeName(one.type)}
                    {share >= OFTEN && (
                      <span className="ml-1.5 rounded-full bg-accent-100 px-1.5 py-px text-[10px] font-semibold text-accent-700">
                        fails often
                      </span>
                    )}
                  </td>
                  <td data-label="Agents" className={`${cell} ${label}`}>
                    {one.agents}
                  </td>
                  <td data-label="Failure rate" className={`${cell} ${label} @max-[840px]:col-span-2`}>
                    <span className="inline-flex items-center gap-2">
                      <span className="block h-1.5 w-20 overflow-hidden rounded-full bg-neutral-200" aria-hidden>
                        <i
                          className="block h-full rounded-full bg-accent motion-safe:transition-[width] motion-safe:duration-500"
                          style={{ width: `${share * 100}%` }}
                        />
                      </span>
                      <span className="min-w-9">{percent(one.failed, one.agents)}</span>
                    </span>
                  </td>
                  <td data-label="Failed" className={`${cell} ${label}`}>
                    {one.failed > 0 && one.type !== '?' ? (
                      <button
                        type="button"
                        title={`List the ${type} subagents that failed`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onFailures(type);
                        }}
                        className="cursor-pointer border-0 bg-transparent p-0 font-mono text-xs font-semibold text-accent-700 underline"
                      >
                        {one.failed} failed
                      </button>
                    ) : (
                      one.failed
                    )}
                  </td>
                  <td
                    data-label="Trend"
                    className={`${cell} ${label} w-24 @max-[840px]:col-span-2 @max-[840px]:w-auto`}
                  >
                    <span className="inline-block w-22">
                      {sparkline(one.days.map((day) => (day.agents === 0 ? null : day.failed / day.agents)))}
                    </span>
                  </td>
                  <td data-label="Avg time" className={`${cell} ${label}`}>
                    {one.avg_ms === null ? '—' : duration(one.avg_ms)}
                  </td>
                  <td data-label="Per agent" className={`${cell} ${label}`}>
                    {money(one.agents === 0 ? 0 : one.cost_usd / one.agents)}
                  </td>
                  <td data-label="Cost" className={`${cell} ${label}`}>
                    {money(one.cost_usd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/** The accent step a failed share is shaded with, light to dark; text turns white on the dark steps. */
function shade(share: number): string {
  if (share === 0) return 'bg-neutral-200 text-neutral-700';
  if (share < 0.05) return 'bg-accent-100 text-text';
  if (share < 0.15) return 'bg-accent-200 text-text';
  if (share < 0.3) return 'bg-accent-300 text-text';
  if (share < 0.6) return 'bg-accent-500 text-white';
  return 'bg-accent-700 text-white';
}

export type CellPick = { tool: string; agent: string } | null;

/** The tools the grid shows before Show all. */
const GRID_TOOLS = 12;

/** `mcp__server__tool` as the tool, then its server, so a cut name still tells two tools apart. */
function toolName(tool: string): { name: string; server: string | null } {
  const parts = /^mcp__(.+?)__(.+)$/.exec(tool);
  return parts ? { name: parts[2] ?? tool, server: parts[1] ?? null } : { name: tool, server: null };
}

/** Tools against the agents that called them, each cell the share of calls that failed. A cell is a filter. */
export function ToolGrid({
  cells,
  picked,
  onPick,
  empty,
  onClear,
}: {
  cells: Report['tool_agents'];
  picked: CellPick;
  onPick: (tool: string, agent: string) => void;
  empty: string | null;
  onClear?: () => void;
}) {
  const [table, setTable] = useState(false);
  const [all, setAll] = useState(false);
  const calls = new Map<string, { calls: number; failed: number }>();
  for (const one of cells) {
    const had = calls.get(one.tool) ?? { calls: 0, failed: 0 };
    calls.set(one.tool, { calls: had.calls + one.calls, failed: had.failed + one.failed });
  }
  // Tools that failed first, most failed calls first, then the busiest.
  const tools = [...calls].sort((a, b) => b[1].failed - a[1].failed || b[1].calls - a[1].calls).map(([tool]) => tool);
  const shown = all
    ? tools
    : [
        ...tools.slice(0, GRID_TOOLS),
        ...(picked !== null && tools.indexOf(picked.tool) >= GRID_TOOLS ? [picked.tool] : []),
      ];
  const agentTypes = [
    ...new Set(cells.map((one) => one.agent_type).filter((one): one is string => one !== null)),
  ].sort();
  const agents: (string | null)[] = [null, ...agentTypes];
  const at = new Map(cells.map((one) => [`${one.tool}\u0000${toolAgentOf(one.agent_type)}`, one]));
  const tip = (one: Report['tool_agents'][number]) =>
    `${one.tool} in ${typeName(one.agent_type)}: ${one.failed} of ${one.calls} calls failed, ran ${duration(one.total_ms)}${
      one.avg_wait_ms === null
        ? ''
        : `, ${plural(one.waited_calls, 'call')} waited ${duration(one.avg_wait_ms)} on average`
    }`;
  return (
    <Panel
      title="Where tool calls fail"
      note="failed share of calls, by tool and the agent that called it · a cell filters"
      action={<TableSwitch table={table} onChange={setTable} />}
      empty={empty ?? (cells.length === 0 ? 'No tool calls in this slice.' : null)}
      onClear={onClear}
      className="h-full"
    >
      {table ? (
        <Table
          heads={['Tool', 'Agent', 'Calls', 'Failed', 'Run time', 'Average wait']}
          rows={tools.flatMap((tool) =>
            agents
              .map((agent) => at.get(`${tool}\u0000${toolAgentOf(agent)}`))
              .filter((one) => one !== undefined)
              .map((one) => ({
                key: `${one.tool}:${one.agent_type}`,
                cells: [
                  one.tool,
                  typeName(one.agent_type),
                  one.calls.toLocaleString('en-US'),
                  `${one.failed} · ${percent(one.failed, one.calls)}`,
                  duration(one.total_ms),
                  one.avg_wait_ms === null ? '—' : `${duration(one.avg_wait_ms)} · ${plural(one.waited_calls, 'call')}`,
                ],
              })),
          )}
        />
      ) : (
        <>
          <fieldset aria-label="Failed share of tool calls" className="m-0 min-w-0 overflow-x-auto border-0 p-0">
            <div
              className="grid min-w-[560px] gap-0.5 text-[11px]"
              style={{ gridTemplateColumns: `minmax(180px, 2.2fr) repeat(${agents.length}, minmax(44px, 1fr))` }}
            >
              <span className="sticky left-0 z-[1] bg-card" />
              {agents.map((agent) => (
                <span
                  key={String(agent)}
                  className="truncate p-0.5 text-center font-semibold text-neutral-700"
                  title={typeName(agent)}
                >
                  {agent === null ? 'Main' : agent}
                </span>
              ))}
              {shown.map((tool) => (
                <div key={tool} className="contents">
                  <span
                    className="sticky left-0 z-[1] flex min-w-0 items-center gap-1.5 bg-card pr-2 font-mono text-[11.5px]"
                    title={tool}
                  >
                    <span className="truncate">{toolName(tool).name}</span>
                    {toolName(tool).server && (
                      <span className="min-w-0 truncate font-sans text-[10.5px] text-neutral-700">
                        {toolName(tool).server}
                      </span>
                    )}
                  </span>
                  {agents.map((agent) => {
                    const one = at.get(`${tool}\u0000${toolAgentOf(agent)}`);
                    if (!one) {
                      return (
                        <span
                          key={String(agent)}
                          title={`${tool} in ${typeName(agent)}: no calls`}
                          className="flex h-7.5 items-center justify-center text-neutral-400"
                        >
                          ·
                        </span>
                      );
                    }
                    const share = one.calls === 0 ? 0 : one.failed / one.calls;
                    const chosen = picked !== null && picked.tool === tool && picked.agent === toolAgentOf(agent);
                    return (
                      <button
                        key={String(agent)}
                        type="button"
                        aria-pressed={chosen}
                        aria-label={tip(one)}
                        title={tip(one)}
                        onClick={() => onPick(tool, toolAgentOf(agent))}
                        className={`h-7.5 cursor-pointer rounded border-0 p-0 font-mono text-[10.5px] font-semibold motion-safe:transition-transform hover:relative hover:z-[2] hover:scale-110 hover:ring-2 hover:ring-text ${shade(share)} ${
                          chosen ? 'outline outline-2 outline-info' : ''
                        } ${picked !== null && !chosen ? 'opacity-45' : ''}`}
                      >
                        {share === 0 ? '' : Math.round(share * 100)}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </fieldset>
          {tools.length > GRID_TOOLS && (
            <button
              type="button"
              onClick={() => setAll(!all)}
              className="mt-2 cursor-pointer border-0 bg-transparent p-0 text-[11px] font-semibold text-accent-700 underline"
            >
              {all ? 'Show the first 12' : `Show all ${tools.length} tools`}
            </button>
          )}
          <div className="mt-1.5 hidden text-[11px] text-neutral-700 @max-[560px]:block">
            Scroll sideways for every agent →
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-700">
            <span>0%</span>
            <i className="block h-2 w-30 rounded bg-linear-to-r from-accent-100 via-accent-300 to-accent-700" />
            <span>100% failed</span>
            <span className="ml-2">· blank: no calls</span>
          </div>
        </>
      )}
    </Panel>
  );
}

/** What the runs were for, by cost. A row is a filter. */
export function ByWork({
  rows,
  picked,
  onPick,
  empty,
  onClear,
}: {
  rows: Report['by_work'];
  picked: string | null;
  onPick: (work: string) => void;
  empty: string | null;
  onClear?: () => void;
}) {
  const total = rows.reduce((sum, one) => sum + one.cost_usd, 0);
  return (
    <Panel
      title="By work"
      note="what the runs were for"
      empty={empty ?? (rows.length === 0 ? 'No runs in this slice.' : null)}
      onClear={onClear}
      className="h-full"
    >
      <PickList
        label="Work by cost"
        paint="bg-neutral-800"
        picked={picked}
        onPick={onPick}
        rows={[...rows]
          .sort((a, b) => b.cost_usd - a.cost_usd)
          .map((one) => ({
            key: one.work,
            label: workLabel(one.work),
            value: one.cost_usd,
            shown: money(one.cost_usd),
            tip: workText(one.work),
            detail: [
              percent(one.cost_usd, total),
              plural(one.runs, 'run'),
              `${money(one.runs === 0 ? 0 : one.cost_usd / one.runs)} per run`,
              `${(one.runs === 0 ? 0 : one.subagents / one.runs).toFixed(1)} subagents per run`,
              one.failed > 0 ? `${one.failed} failed` : null,
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
      />
    </Panel>
  );
}

const TICKS = [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];

/** Each run a dot on a log cost axis: a ring when it failed, grey when stopped. A dot opens its run in Top spenders. */
export function CostPerRun({
  costs,
  open,
  onOpen,
  empty,
  onClear,
}: {
  costs: Report['run_costs'];
  open: string | null;
  onOpen: (key: string) => void;
  empty: string | null;
  onClear?: () => void;
}) {
  const [table, setTable] = useState(false);
  const runs = costs.runs.filter((one) => one.cost_usd > 0);
  const sorted = [...runs].sort((a, b) => a.cost_usd - b.cost_usd);
  const p90 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)]?.cost_usd ?? 0;
  const low = Math.log10((sorted[0]?.cost_usd ?? 0.01) * 0.9);
  const high = Math.log10((sorted.at(-1)?.cost_usd ?? 1) * 1.1);
  const x = (usd: number) => (high === low ? 50 : ((Math.log10(usd) - low) / (high - low)) * 100);
  const ticks = TICKS.filter((one) => Math.log10(one) > low && Math.log10(one) < high);
  const lanes = new Map<number, number>();
  const dots = sorted.map((run) => {
    const left = x(run.cost_usd);
    const bin = Math.round(left / 1.6);
    const n = lanes.get(bin) ?? 0;
    lanes.set(bin, n + 1);
    const top = Math.max(6, Math.min(94, 50 + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 11));
    return { run, left, top };
  });
  const tip = (run: Report['run_costs']['runs'][number]) =>
    `${run.title}: ${money(run.cost_usd)}, ${run.took_ms === null ? 'not timed' : duration(run.took_ms)}, ${run.outcome ?? 'outcome not kept'}, ${plural(run.subagents, 'subagent')}, ${workLabel(run.work)}, ${run.repo_name ?? 'No Repo'}`;
  return (
    <Panel
      title="Cost per run"
      note="each dot a run · ring: failed · click one to open it in Top spenders"
      action={<TableSwitch table={table} onChange={setTable} />}
      empty={empty ?? (runs.length === 0 ? 'No runs with a cost in this slice.' : null)}
      onClear={onClear}
      className="h-full"
    >
      {table ? (
        <Table
          className="max-h-80 overflow-y-auto"
          heads={['Run', 'Outcome', 'Took', 'Subagents', 'Cost']}
          rows={costs.runs.map((run) => ({
            key: runKey(run),
            cells: [
              run.title,
              run.outcome ?? '—',
              run.took_ms === null ? '—' : duration(run.took_ms),
              run.subagents,
              money(run.cost_usd),
            ],
          }))}
        />
      ) : (
        <fieldset
          className="relative mx-1.5 mt-1 mb-6 min-h-38 min-w-0 flex-1 @max-[760px]:h-44 @max-[760px]:flex-none border-0 border-b border-solid border-divider p-0"
          aria-label="Cost per run"
        >
          {ticks.map((tick) => (
            <span key={tick} aria-hidden>
              <span className="absolute top-0 bottom-0 w-px bg-line" style={{ left: `${x(tick)}%` }} />
              <span
                className="absolute -bottom-5 -translate-x-1/2 font-mono text-[10.5px] text-neutral-700"
                style={{ left: `${x(tick)}%` }}
              >
                ${tick}
              </span>
            </span>
          ))}
          {sorted.length > 1 && (
            <span
              aria-hidden
              className="absolute -top-1 bottom-0 border-l-[1.5px] border-dashed border-neutral-500"
              style={{ left: `${x(p90)}%` }}
            >
              <span
                className={`absolute -top-1 font-mono text-[10.5px] font-semibold whitespace-nowrap text-neutral-700 ${x(p90) > 65 ? 'right-1.5' : 'left-1.5'}`}
              >
                costliest 10% over {money(p90)}
              </span>
            </span>
          )}
          {dots.map(({ run, left, top }) => {
            const key = runKey(run);
            const failed = failedOutcome(run.outcome);
            const stopped = run.outcome === RunOutcome.Stopped || run.outcome === RunOutcome.Paused;
            return (
              <button
                key={key}
                type="button"
                aria-label={tip(run)}
                title={tip(run)}
                onClick={() => onOpen(key)}
                className={`absolute -mt-1.25 -ml-1.25 size-2.5 cursor-pointer rounded-full border-0 p-0 shadow-[0_0_0_2px_var(--color-card)] before:absolute before:-inset-1.75 before:content-[''] motion-safe:transition-[left,top,transform] motion-safe:duration-500 hover:z-[2] hover:scale-170 ${
                  failed
                    ? 'bg-card shadow-[inset_0_0_0_2.5px_var(--color-accent),0_0_0_2px_var(--color-card)]'
                    : stopped
                      ? 'bg-neutral-400'
                      : 'bg-info'
                } ${open === key ? 'z-[2] scale-170' : ''}`}
                style={{ left: `${left}%`, top: `${top}%` }}
              />
            );
          })}
        </fieldset>
      )}
      {costs.left_out > 0 && (
        <p className="m-0 mt-1 text-[11px] text-neutral-700">{plural(costs.left_out, 'older run')} not drawn.</p>
      )}
    </Panel>
  );
}

/** The newest failed runs of the slice, each with its class and the agent it came from. */
export function LatestFailures({ rows, onAll }: { rows: Report['latest_failures']; onAll: () => void }) {
  return (
    <Panel
      title="Latest failures"
      className="h-full"
      action={
        rows.length > 0 && (
          <button type="button" onClick={onAll} className={linkButton}>
            See all
          </button>
        )
      }
    >
      {rows.length === 0 && <p className="m-0 py-3 text-xs text-neutral-700">Nothing failed in this slice.</p>}
      <ul className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => (
          <li
            key={`${row.session_id}:${row.at}`}
            className="min-w-0 border-t border-line py-2 first:border-t-0 first:pt-0"
          >
            <div className="flex min-w-0 items-center gap-2">
              <ClassBadge failureClass={row.failure_class} />
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">
                {row.session_exists ? (
                  <Link to={sessionPath(row.session_id)} className="text-text hover:underline">
                    {row.session_title}
                  </Link>
                ) : (
                  <span className="text-neutral-700">{row.session_title} (deleted)</span>
                )}
              </span>
              <span className="flex-none text-[11px] text-neutral-700">{ago(row.at)}</span>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-neutral-700" title={row.message ?? undefined}>
              {[
                row.repo_name ?? 'No Repo',
                row.agent_type === null ? 'main agent' : `in ${row.agent_type} ${(row.agent_id ?? '').slice(0, 7)}`,
                row.failed_tool,
                row.message?.split('\n')[0],
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
