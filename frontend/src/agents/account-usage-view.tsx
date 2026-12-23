import {
  type AccountUsageReport,
  AGENT_NAME,
  Agent,
  accountNameOf,
  CLIPROXY_ACCOUNT_ID,
  type ClaudeAccount,
  RUNNABLE_AGENTS,
  UsageRange,
  usageWindows,
} from '@ops-console/shared';
import { type CSSProperties, Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { activityTabPath } from '../activity/activity-tabs';
import { RemovedChip } from '../agent-runs/failure-look';
import { accountCostText, money, tokens } from '../agent-runs/run-look';
import { workLabel } from '../agent-runs/work';
import { AccountBadge, accountName } from '../components/ui/account-badge';
import { AgentBadge } from '../components/ui/agent-badge';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button } from '../components/ui/button';
import { DayBars } from '../components/ui/day-bars';
import { useAccountUsage, useAgentAccounts, useCliProxy } from '../lib/queries';
import { ascending } from '../lib/sort';
import { HourChart, ModelDialog, ModelTable, PricesDialog, TypeBreakdown } from '../usage/usage-breakdown';
import { AllDisabledBanner, allDisabled } from './account-switch';
import { AGENTS } from './options';
import { UsageBar } from './usage-bar';

const RANGES = [
  { id: UsageRange.Today, label: 'Today', phrase: 'today' },
  { id: UsageRange.Week, label: '7 days', phrase: 'in the last 7 days' },
  { id: UsageRange.Month, label: '30 days', phrase: 'in the last 30 days' },
  { id: UsageRange.Quarter, label: '90 days', phrase: 'in the last 90 days' },
  { id: UsageRange.All, label: 'All time', phrase: 'yet' },
] as const;

/** What a mark is painted with: a Tailwind class, or a style for the hatched grey of runs with no account. */
type Paint = { className?: string; style?: CSSProperties };
const PALETTE = ['bg-neutral-800', 'bg-accent', 'bg-warn', 'bg-info', 'bg-ok', 'bg-skill'];
const HATCHED: Paint = {
  style: {
    backgroundImage:
      'repeating-linear-gradient(45deg, var(--color-neutral-500) 0 3px, var(--color-neutral-300) 3px 6px)',
  },
};
const REMOVED: Paint = { className: 'bg-neutral-500' };
const CLIPROXY_PAINT: Paint = { className: 'bg-info' };

/** Colour by place in the sorted account list, so a chip, a bar and a table row of one account always match. */
/** The accounts in Usage's colour order, and the Accent colour each one set, which wins. */
type AccountOrder = { ids: string[]; accents: ReadonlyMap<string, string> };

const accountPaint = (id: string | null, order: AccountOrder): Paint => {
  if (id === null) return HATCHED;
  if (id === CLIPROXY_ACCOUNT_ID) return CLIPROXY_PAINT;
  const accent = order.accents.get(id);
  if (accent !== undefined) return { style: { backgroundColor: accent } };
  const at = order.ids.indexOf(id);
  return at < 0 ? REMOVED : { className: PALETTE[at % PALETTE.length] };
};

function Swatch({ paint, className = 'size-2' }: { paint: Paint; className?: string }) {
  return (
    <i
      aria-hidden
      className={`inline-block flex-none rounded-full ring-1 ring-card/40 ${className} ${paint.className ?? ''}`}
      style={paint.style}
    />
  );
}

/** Insights for this range and account: it stops at 90 days, so All time opens 90 days. */
function insightsPath(range: UsageRange, account: string | null): string {
  const runs = range === UsageRange.All ? UsageRange.Quarter : range;
  return activityTabPath('insights', {
    ...(runs === UsageRange.Week ? {} : { range: runs }),
    ...(account === null ? {} : { account }),
  });
}

const rangeOf = (value: string | null): UsageRange => RANGES.find((one) => one.id === value)?.id ?? UsageRange.Week;

/** The Usage page's views: cost per day, tokens per day, and each account's limits. Cost when the address has none. */
export const USAGE_VIEWS = [
  { id: 'cost', label: 'Cost' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'limits', label: 'Limits' },
] as const;
export type UsageView = (typeof USAGE_VIEWS)[number]['id'];
const viewOf = (value: string | null): UsageView => USAGE_VIEWS.find((one) => one.id === value)?.id ?? 'cost';
/** The ranges the period keys pick, in key order: Today, 7, 30 and 90 days. */
export const USAGE_KEY_RANGES = [UsageRange.Today, UsageRange.Week, UsageRange.Month, UsageRange.Quarter] as const;

/** `Thu 6`, from a local `YYYY-MM-DD`. */
/** The first day of the Usage history, `Tue 1 Dec`, with the year when it is not this one. */
function sinceLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const at = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  return at.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Ranges longer than this name the month under a bar, not the weekday. */
const LONG_RANGE_DAYS = 120;

/** The range's days, `31 Oct – 6 Nov`, or the one day. */
export function windowLabel(from: string, to: string): string {
  const at = (date: string) => {
    const [year, month, day] = date.split('-').map(Number);
    return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  };
  const text = (date: string) => {
    const day = at(date);
    return day.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(day.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    });
  };
  return from === to ? text(to) : `${text(from)} – ${text(to)}`;
}

function dayLabel(date: string, long = false): string {
  const [year, month, day] = date.split('-').map(Number);
  const at = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  if (long) return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' });
  return `${at.toLocaleDateString('en-US', { weekday: 'short' })} ${at.getDate()}`;
}

const card = 'rounded-xl border border-line bg-card shadow-sm';
const heading = 'm-0 text-[15px]';

function Block({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mt-6">
      <div className="mb-2 flex items-baseline gap-2 px-1">
        <h2 className={heading}>{title}</h2>
        {sub && <span className="text-xs text-neutral-700">{sub}</span>}
      </div>
      {children}
    </section>
  );
}

function Figure({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <section aria-label={label} className={`${card} px-4 py-3`}>
      <div className="text-xs text-neutral-700">{label}</div>
      <div className="mt-0.5 font-mono text-xl font-bold">{value}</div>
      <div className="mt-0.5 text-xs text-neutral-700">{sub}</div>
    </section>
  );
}

/** `split`: the raw token kinds belong to this report's accounts; an agent's slice of the whole has no such split. */
function Figures({ report, split = true }: { report: AccountUsageReport; split?: boolean }) {
  const { totals } = report;
  const cache = totals.tokens.cache_read + totals.tokens.cache_write;
  const perDay = totals.runs / Math.max(report.days.length, 1);
  return (
    <div className="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-4">
      <Figure
        label="Tokens"
        value={tokens(totals.total_tokens)}
        sub={
          split
            ? `in ${tokens(totals.tokens.input)} · out ${tokens(totals.tokens.output)} · cache ${tokens(cache)}`
            : 'across these accounts'
        }
      />
      <Figure label="Estimated cost" value={money(totals.cost_usd)} sub="at API prices, not billed" />
      <Figure
        label="Agent runs"
        value={String(totals.runs)}
        sub={`${perDay >= 10 ? Math.round(perDay) : perDay.toFixed(1)} a day on average`}
      />
      <Figure
        label="Subagents"
        value={String(totals.subagents)}
        sub={totals.runs === 0 ? '—' : `${(totals.subagents / totals.runs).toFixed(1)} per run`}
      />
    </div>
  );
}

type Series = { key: string; label: string; paint: Paint; removed?: boolean };

/** One column per local day, its cost split by account (all accounts) or by kind of work (one account). */
function DayChart({
  report,
  oneAccount,
  order,
  accountLabel,
  partial = false,
  measure = 'cost',
  account = null,
}: {
  report: AccountUsageReport;
  oneAccount: boolean;
  /** Cost stacks by account or work; tokens stack by account, and one account's day is one column. */
  measure?: 'cost' | 'tokens';
  /** The one account shown, for the Tokens view's paint. */
  account?: string | null;
  /** An agent's slice: a day's run count covers every account, so it is left out. */
  partial?: boolean;
  order: AccountOrder;
  accountLabel: (id: string | null) => string;
}) {
  // Work by cost across the range, which fixes each kind's colour.
  const workCost = new Map<string, number>();
  for (const day of report.days) {
    for (const one of day.by_work) workCost.set(one.work, (workCost.get(one.work) ?? 0) + one.cost_usd);
  }
  const works = [...workCost].sort((a, b) => b[1] - a[1]).map(([work]) => work);
  const workPaint = (work: string): Paint => ({
    className: PALETTE[Math.max(works.indexOf(work), 0) % PALETTE.length],
  });
  if (measure === 'tokens')
    return (
      <TokenChart
        report={report}
        oneAccount={oneAccount}
        order={order}
        account={account}
        accountLabel={accountLabel}
        partial={partial}
      />
    );
  const series: Series[] = oneAccount
    ? works.map((work) => ({ key: work, label: workLabel(work), paint: workPaint(work) }))
    : report.accounts
        .filter((one) => one.runs > 0)
        .map((one) => ({
          key: String(one.account_id),
          label: one.label,
          paint: accountPaint(one.account_id, order),
          removed: one.removed,
        }));
  const peak = report.days.reduce<(typeof report.days)[number] | undefined>(
    (best, day) => (best === undefined || day.cost_usd > best.cost_usd ? day : best),
    undefined,
  );
  const total = report.totals.cost_usd;
  const long = report.days.length > LONG_RANGE_DAYS;
  return (
    <DayBars
      label="Cost per day"
      today={report.to}
      format={money}
      summary={[
        { value: money(total), label: 'in this range' },
        { value: money(total / Math.max(report.days.length, 1)), label: 'a day on average' },
        ...(peak && peak.cost_usd > 0 ? [{ value: money(peak.cost_usd), label: `peak, ${dayLabel(peak.date)}` }] : []),
      ]}
      series={series.map((one) => ({
        key: one.key,
        paint: one.paint,
        label: (
          <>
            {one.label}
            {one.removed && <RemovedChip />}
          </>
        ),
      }))}
      days={report.days.map((day) => ({
        date: day.date,
        label: dayLabel(day.date),
        short: dayLabel(day.date, long),
        total: day.cost_usd,
        extra: partial ? [] : [`${day.runs} runs`],
        parts: oneAccount
          ? day.by_work.map((one) => ({
              key: one.work,
              label: workLabel(one.work),
              value: one.cost_usd,
              paint: workPaint(one.work),
            }))
          : day.by_account.map((one) => ({
              key: String(one.account_id),
              label: accountLabel(one.account_id),
              value: one.cost_usd,
              paint: accountPaint(one.account_id, order),
            })),
      }))}
    />
  );
}

/** The Tokens view's chart: every token of each day, stacked by account, or one column per day for one account. */
function TokenChart({
  report,
  oneAccount,
  order,
  account,
  accountLabel,
  partial,
}: {
  report: AccountUsageReport;
  oneAccount: boolean;
  order: AccountOrder;
  account: string | null;
  accountLabel: (id: string | null) => string;
  partial: boolean;
}) {
  const single: Paint = accountPaint(account, order);
  const series: Series[] = oneAccount
    ? [{ key: 'tokens', label: accountLabel(account), paint: single }]
    : report.accounts
        .filter((one) => one.tokens > 0)
        .map((one) => ({
          key: String(one.account_id),
          label: one.label,
          paint: accountPaint(one.account_id, order),
          removed: one.removed,
        }));
  const peak = report.days.reduce<(typeof report.days)[number] | undefined>(
    (best, day) => (best === undefined || day.tokens > best.tokens ? day : best),
    undefined,
  );
  const total = report.totals.total_tokens;
  const long = report.days.length > LONG_RANGE_DAYS;
  return (
    <DayBars
      label="Tokens per day"
      today={report.to}
      format={tokens}
      summary={[
        { value: tokens(total), label: 'in this range' },
        { value: tokens(Math.round(total / Math.max(report.days.length, 1))), label: 'a day on average' },
        ...(peak && peak.tokens > 0 ? [{ value: tokens(peak.tokens), label: `peak, ${dayLabel(peak.date)}` }] : []),
      ]}
      series={series.map((one) => ({
        key: one.key,
        paint: one.paint,
        label: (
          <>
            {one.label}
            {one.removed && <RemovedChip />}
          </>
        ),
      }))}
      days={report.days.map((day) => ({
        date: day.date,
        label: dayLabel(day.date),
        short: dayLabel(day.date, long),
        total: day.tokens,
        extra: partial ? [] : [`${day.runs} runs`],
        parts: oneAccount
          ? [{ key: 'tokens', label: accountLabel(account), value: day.tokens, paint: single }]
          : day.by_account.map((one) => ({
              key: String(one.account_id),
              label: accountLabel(one.account_id),
              value: one.tokens,
              paint: accountPaint(one.account_id, order),
            })),
      }))}
    />
  );
}

/** Whether an account has a limit to show: a window read, or a read that failed. */
const reportsLimits = (account: ClaudeAccount) =>
  account.five_hour_pct !== null || account.weekly_pct !== null || account.usage_error !== null;

/** The Limits view: each Agent account's 5-hour and weekly window with its reset, or why it could not be read. */
function LimitsView({ accounts, onOpenAccounts }: { accounts: ClaudeAccount[]; onOpenAccounts: () => void }) {
  const shown = ascending(accounts.filter(reportsLimits), (one) => one.label);
  if (shown.length === 0)
    return (
      <div className={`${card} mt-4 px-4 py-8 text-center`}>
        <div className="font-semibold">No Agent account reports limits</div>
        <div className="mt-1 text-xs text-neutral-700">
          An account's 5-hour and weekly windows show once the console reads them.{' '}
          <button
            type="button"
            onClick={onOpenAccounts}
            className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
          >
            Accounts
          </button>
        </div>
      </div>
    );
  return (
    <Block title="Limits" sub="each account's 5-hour and weekly window">
      <ul aria-label="Account limits" className="m-0 flex list-none flex-col gap-2.5 p-0">
        {shown.map((account) => (
          <li
            key={account.id}
            aria-label={accountName(account)}
            className={`${card} grid grid-cols-1 items-center gap-4 px-4 py-3 md:grid-cols-2`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <AccountBadge account={account} />
              <strong className="font-mono text-[13px]">{accountName(account)}</strong>
              <AgentBadge agent={account.agent} />
              {account.plan && <span className="text-xs text-neutral-700">{account.plan}</span>}
              {!account.enabled && <Pill tone="off">DISABLED</Pill>}
            </div>
            <div className="flex flex-col gap-1.25">
              {account.usage_error ? (
                <p role="alert" className="m-0 text-xs text-accent-700">
                  Could not read its limits: {account.usage_error.message}
                </p>
              ) : (
                <>
                  <UsageBar
                    label="5-hour"
                    tip="How much of this account's 5-hour usage window is used."
                    pct={account.five_hour_pct}
                    resetsAt={account.five_hour_resets_at}
                    accentAt={90}
                  />
                  <UsageBar
                    label="Weekly"
                    tip="How much of this account's weekly usage is used."
                    pct={account.weekly_pct}
                    resetsAt={account.weekly_resets_at}
                    accentAt={80}
                  />
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Block>
  );
}

function Pill({ children, tone }: { children: string; tone: 'ok' | 'off' }) {
  return (
    <span
      className={`rounded-full px-2 py-px text-[10px] font-semibold ${tone === 'ok' ? 'bg-ok/12 text-ok' : 'bg-neutral-200 text-neutral-700'}`}
    >
      {children}
    </span>
  );
}

const th = 'px-3 py-2 text-right text-[10px] font-bold tracking-wide text-neutral-700 uppercase first:text-left';
const td = 'px-3 py-2 text-right font-mono text-xs first:text-left first:font-sans first:text-[12.5px]';

/** Who spent the credit: a share bar, then one row per account with the totals under it. */
function AccountTable({
  report,
  order,
  activeId,
  agentOfAccount,
}: {
  report: AccountUsageReport;
  order: AccountOrder;
  activeId: string | null;
  /** The agent an account runs; an account of an agent other than Claude Code reads "—", as its runs are not priced. */
  agentOfAccount: (id: string | null) => Agent | null;
}) {
  const total = report.totals.cost_usd;
  const rows = [
    ...ascending(
      report.accounts.filter((one) => one.account_id !== null && !one.removed),
      (one) => one.label,
    ),
    ...report.accounts.filter((one) => one.removed),
    ...report.accounts.filter((one) => one.account_id === null),
  ];
  const share = (cost: number) => (total === 0 ? 0 : (cost / total) * 100);
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="flex h-3.5 gap-px bg-neutral-200" role="img" aria-label="Share of cost by account">
        {rows
          .filter((one) => one.cost_usd > 0)
          .map((one) => (
            <i
              key={String(one.account_id)}
              title={`${one.label}: ${share(one.cost_usd).toFixed(0)}%`}
              className={`block ${accountPaint(one.account_id, order).className ?? ''}`}
              style={{ ...accountPaint(one.account_id, order).style, width: `${share(one.cost_usd)}%` }}
            />
          ))}
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-line">
            <th className={th}>Account</th>
            <th className={th}>Share</th>
            <th className={th}>Tokens</th>
            <th className={th}>Cost</th>
            <th className={th}>Runs</th>
            <th className={th}>Subagents</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((one) => (
            <tr key={String(one.account_id)} className="border-t border-line first:border-t-0">
              <td className={td}>
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Swatch paint={accountPaint(one.account_id, order)} />
                  {one.label}
                  {agentOfAccount(one.account_id) !== null && (
                    <AgentBadge agent={agentOfAccount(one.account_id) ?? Agent.Claude} />
                  )}
                  {one.removed && <RemovedChip />}
                  {one.account_id !== null && one.account_id === activeId && one.enabled && (
                    <Pill tone="ok">ACTIVE</Pill>
                  )}
                  {one.account_id !== null && !one.removed && !one.enabled && <Pill tone="off">DISABLED</Pill>}
                  {one.account_id === null && (
                    <span className="text-[11px] text-neutral-700">runs before accounts were tracked</span>
                  )}
                  {one.account_id === CLIPROXY_ACCOUNT_ID && (
                    <span className="text-[11px] text-neutral-700">CLIProxy picks the account</span>
                  )}
                </span>
              </td>
              <td className={td}>{share(one.cost_usd).toFixed(0)}%</td>
              <td className={td}>{tokens(one.tokens)}</td>
              <td className={td}>{accountCostText(one.cost_usd, agentOfAccount(one.account_id))}</td>
              <td className={td}>{one.runs}</td>
              <td className={td}>{one.subagents}</td>
            </tr>
          ))}
          <tr className="border-t border-divider font-bold">
            <td className={td}>All accounts</td>
            <td className={td}>{total === 0 ? '0%' : '100%'}</td>
            <td className={td}>{tokens(report.totals.total_tokens)}</td>
            <td className={td}>
              {rows.length > 0 && rows.every((one) => (agentOfAccount(one.account_id) ?? Agent.Claude) !== Agent.Claude)
                ? '—'
                : money(total)}
            </td>
            <td className={td}>{report.totals.runs}</td>
            <td className={td}>{report.totals.subagents}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Skeleton() {
  return (
    <div role="status" className={`${card} mt-4 flex flex-col gap-2.5 px-4 py-4`}>
      <span className="block h-3 w-3/5 animate-pulse rounded bg-neutral-200" />
      <span className="block h-3 w-11/12 animate-pulse rounded bg-neutral-200" />
      <span className="block h-3 w-3/4 animate-pulse rounded bg-neutral-200" />
      <span className="text-xs text-neutral-700">Reading usage…</span>
    </div>
  );
}

function AccountHeader({ account }: { account: ClaudeAccount }) {
  const windows = usageWindows(account.agent);
  return (
    <div className={`${card} mt-4 grid grid-cols-1 items-center gap-4 px-4 py-3 md:grid-cols-2`}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <AccountBadge account={account} />
          <strong className="font-mono text-[13px]">{accountName(account)}</strong>
          <AgentBadge agent={account.agent} />
          {account.plan && <span className="text-xs text-neutral-700">{account.plan}</span>}
          <Pill tone={account.enabled ? 'ok' : 'off'}>{account.enabled ? 'ENABLED' : 'DISABLED'}</Pill>
        </div>
        {!account.enabled && (
          <div className="mt-1 text-xs text-neutral-700">Agents skip it. Enable it on the Accounts tab.</div>
        )}
      </div>
      {account.signed_in && (windows.short !== null || windows.long !== null) && (
        <div className="flex flex-col gap-1.25">
          {windows.short !== null && (
            <UsageBar
              label={windows.short}
              tip="How much of this account's 5-hour usage window is used."
              pct={account.five_hour_pct}
              resetsAt={account.five_hour_resets_at}
              accentAt={90}
            />
          )}
          {windows.long !== null && (
            <UsageBar
              label={windows.long}
              tip={`How much of this account's ${windows.long.toLowerCase()} usage is used.`}
              pct={account.weekly_pct}
              resetsAt={account.weekly_resets_at}
              accentAt={80}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The all-accounts report narrowed to some accounts: their rows, each day's cost on them, and the totals they add up to.
 * A day's work split and run count cover every account, so they are left out.
 */
function narrow(report: AccountUsageReport, ids: Set<string>): AccountUsageReport {
  const mine = (id: string | null) => id !== null && ids.has(id);
  const accounts = report.accounts.filter((one) => mine(one.account_id));
  const add = (pick: (one: (typeof accounts)[number]) => number) => accounts.reduce((sum, one) => sum + pick(one), 0);
  return {
    ...report,
    accounts,
    days: report.days.map((day) => {
      const by_account = day.by_account.filter((one) => mine(one.account_id));
      return {
        ...day,
        by_account,
        by_work: [],
        cost_usd: by_account.reduce((sum, one) => sum + one.cost_usd, 0),
        tokens: by_account.reduce((sum, one) => sum + one.tokens, 0),
      };
    }),
    totals: {
      ...report.totals,
      total_tokens: add((one) => one.tokens),
      cost_usd: add((one) => one.cost_usd),
      runs: add((one) => one.runs),
      subagents: add((one) => one.subagents),
    },
  };
}

/** The Usage tab: what the agents spent on each agent account, for a range, all accounts or one. */
export function AccountUsageView({
  account,
  agent,
  range,
  view: viewParam = null,
  onChange,
  onOpenAccounts,
}: {
  account: string | null;
  /** Cost, Tokens or Limits; Cost when null. */
  view?: string | null;
  /** An agent whose accounts the page is narrowed to. */
  agent: string | null;
  range: string | null;
  onChange: (next: {
    account?: string | null;
    agent?: string | null;
    range?: string | null;
    view?: string | null;
  }) => void;
  onOpenAccounts: () => void;
}) {
  const accounts = useAgentAccounts(true);
  const hub = useCliProxy(true);
  // Runs, and so spending, are on the agents the console runs Sessions on.
  const list = (accounts.data?.data ?? []).filter((one) => RUNNABLE_AGENTS.includes(one.agent));
  const all = accounts.data?.data ?? [];
  // The agents with accounts, in `Agent` order: the filter chips.
  const agents = AGENTS.filter((one) => all.some((it) => it.agent === one));
  const pickedAgent = agents.find((one) => one === agent) ?? null;
  const picked =
    pickedAgent === null &&
    (account === 'none' || account === CLIPROXY_ACCOUNT_ID || list.some((one) => one.id === account))
      ? account
      : null;
  const current = rangeOf(range);
  const usage = useAccountUsage(current, picked);
  // Which buckets exist comes from the all-accounts read, which is the same request when it is the one shown.
  const everyone = useAccountUsage(current, null);
  const hasNone = everyone.data?.accounts.some((entry) => entry.account_id === null) ?? false;
  const hasProxy = everyone.data?.accounts.some((entry) => entry.account_id === CLIPROXY_ACCOUNT_ID) ?? false;
  const proxied = hub.data?.data.enabled ?? false;
  const sorted = ascending(list, (one) => one.label);
  const order: AccountOrder = {
    ids: sorted.map((one) => one.id),
    accents: new Map(sorted.flatMap((one) => (one.settings.accent_color ? [[one.id, one.settings.accent_color]] : []))),
  };
  // An agent's slice of the all-accounts report: its accounts only.
  const report =
    usage.data && pickedAgent !== null
      ? narrow(usage.data, new Set(all.filter((one) => one.agent === pickedAgent).map((one) => one.id)))
      : usage.data;
  const labelOf = (id: string | null) => accountNameOf(id, list, accounts.data?.meta.removed ?? []).name;
  const phrase = RANGES.find((one) => one.id === current)?.phrase ?? '';
  const allTime = current === UsageRange.All;
  const one = list.find((candidate) => candidate.id === picked);
  const view = viewOf(viewParam);
  // Limits are every signed-in Agent account's, narrowed like the rest by the agent or account picked.
  const limited = all.filter(
    (it) => it.signed_in && (pickedAgent !== null ? it.agent === pickedAgent : picked === null || it.id === picked),
  );
  const [openModel, setOpenModel] = useState<string | null>(null);
  const [prices, setPrices] = useState<{ start?: string } | null>(null);

  return (
    <div>
      {allDisabled(list) && <AllDisabledBanner onOpenAccounts={onOpenAccounts} />}
      <div className="flex flex-wrap items-center gap-3">
        <fieldset aria-label="Agent" className="m-0 min-w-0 border-0 p-0 flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={picked === null && pickedAgent === null}
            onClick={() => onChange({ account: null, agent: null })}
            className={chip(picked === null && pickedAgent === null)}
          >
            All agents
          </button>
          {agents.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={pickedAgent === one}
              onClick={() => onChange({ account: null, agent: one })}
              className={chip(pickedAgent === one)}
            >
              <span aria-hidden className="inline-flex">
                <BrandIcon brand={AGENT_BRAND[one]} size="xxs" />
              </span>
              {AGENT_NAME[one]}
            </button>
          ))}
          {(hasProxy || picked === CLIPROXY_ACCOUNT_ID) && (
            <button
              type="button"
              aria-pressed={picked === CLIPROXY_ACCOUNT_ID}
              onClick={() => onChange({ account: CLIPROXY_ACCOUNT_ID, agent: null })}
              className={chip(picked === CLIPROXY_ACCOUNT_ID)}
            >
              <Swatch paint={CLIPROXY_PAINT} />
              CLIProxy
            </button>
          )}
          {(hasNone || picked === 'none') && (
            <button
              type="button"
              aria-pressed={picked === 'none'}
              onClick={() => onChange({ account: 'none', agent: null })}
              className={chip(picked === 'none')}
            >
              <Swatch paint={HATCHED} />
              Not attributed
            </button>
          )}
        </fieldset>
        <span className="flex-1" />
        <fieldset aria-label="View" className="m-0 border-0 flex gap-0.5 rounded-lg bg-neutral-200 p-0.75">
          {USAGE_VIEWS.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={view === option.id}
              onClick={() => onChange({ view: option.id === 'cost' ? null : option.id })}
              className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs ${
                view === option.id ? 'bg-card font-bold text-text shadow-sm' : 'bg-transparent text-neutral-700'
              }`}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
        {report && (
          <span title="The days this covers" className="text-xs text-neutral-700">
            {windowLabel(report.from, report.to)}
          </span>
        )}
        <Button
          className="px-3 py-1 text-xs"
          disabled={usage.isFetching}
          onClick={() => {
            void usage.refetch();
            if (picked !== null) void everyone.refetch();
          }}
        >
          {usage.isFetching ? 'Reading…' : 'Refresh'}
        </Button>
        <Button className="px-3 py-1 text-xs" onClick={() => setPrices({})}>
          Prices
        </Button>
        <fieldset aria-label="Range" className="m-0 border-0 flex gap-0.5 rounded-lg bg-neutral-200 p-0.75">
          {RANGES.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={current === option.id}
              onClick={() => onChange({ range: option.id === UsageRange.Week ? null : option.id })}
              className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs ${
                current === option.id ? 'bg-card font-bold text-text shadow-sm' : 'bg-transparent text-neutral-700'
              }`}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>

      {allTime && report && (
        <p className="mt-2 mb-0 px-1 text-xs text-neutral-700">
          Usage history is kept on this machine for as long as Ops Console runs here, since {sinceLabel(report.from)}.
          Deleting Sessions never removes it.
        </p>
      )}
      {one && <AccountHeader account={one} />}
      {picked === CLIPROXY_ACCOUNT_ID && (
        <div className={`${card} mt-4 px-4 py-3 text-[13px]`}>
          <strong>CLIProxy</strong>
          <span className="text-xs text-neutral-700"> · runs signed in through CLIProxy, which picks the account</span>
        </div>
      )}
      {picked === 'none' && (
        <div className={`${card} mt-4 px-4 py-3 text-[13px]`}>
          <strong>Not attributed</strong>
          <span className="text-xs text-neutral-700">
            {' '}
            · runs that no account can be named for, such as runs kept before accounts were tracked
          </span>
        </div>
      )}

      {view === 'limits' && <LimitsView accounts={limited} onOpenAccounts={onOpenAccounts} />}
      {view !== 'limits' && usage.isPending && <Skeleton />}
      {view !== 'limits' && usage.isError && (
        <div
          role="alert"
          className="mt-4 flex items-center gap-3 rounded-lg border border-accent-300 bg-accent-100 px-4 py-2.5 text-xs text-accent-700"
        >
          <span className="flex-1">
            <strong>Could not read usage:</strong> {usage.error.message}
          </span>
          <Button className="px-3 py-1.25 text-xs" onClick={() => void usage.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {view !== 'limits' && report && report.totals.runs === 0 && one && (
        <div className={`${card} mt-4 px-4 py-8 text-center`}>
          <div className="font-semibold">No runs counted for {one.label} in this range yet.</div>
          <div className="mt-1 text-xs text-neutral-700">
            Runs are counted for an account from the time this version started; earlier runs are under{' '}
            <button
              type="button"
              onClick={() => onChange({ account: 'none' })}
              className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
            >
              Not attributed
            </button>
            .
          </div>
        </div>
      )}
      {view !== 'limits' && report && report.totals.runs === 0 && !one && (
        <div className={`${card} mt-4 px-4 py-8 text-center`}>
          <div className="font-semibold">No agent runs {phrase}</div>
          <div className="mt-1 text-xs text-neutral-700">
            Runs show here once they end.{' '}
            {RANGES.filter((option) => option.id !== current).map((option, at) => (
              <Fragment key={option.id}>
                {at > 0 && ' · '}
                <button
                  type="button"
                  onClick={() => onChange({ range: option.id === UsageRange.Week ? null : option.id })}
                  className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
                >
                  {option.label}
                </button>
              </Fragment>
            ))}
          </div>
        </div>
      )}
      {view !== 'limits' && report && report.totals.runs > 0 && (
        <>
          <Figures report={report} split={pickedAgent === null} />
          {report.hours && view === 'cost' ? (
            <Block title="Cost per hour" sub="stacked by account">
              <HourChart report={report} paintOf={(id) => accountPaint(id, order)} labelOf={labelOf} />
            </Block>
          ) : (
            <Block
              title={view === 'tokens' ? 'Tokens per day' : 'Cost per day'}
              sub={picked !== null ? (view === 'tokens' ? 'this account' : 'stacked by work') : 'stacked by account'}
            >
              <DayChart
                report={report}
                oneAccount={picked !== null}
                order={order}
                accountLabel={labelOf}
                partial={pickedAgent !== null}
                measure={view}
                account={picked}
              />
            </Block>
          )}
          {pickedAgent === null && view !== 'tokens' && (
            <>
              <Block title="By kind of token" sub="what each kind cost">
                <TypeBreakdown report={report} />
              </Block>
              {report.models.length > 0 && (
                <Block title="By model" sub="dearest first; open one for its detail">
                  <ModelTable report={report} onOpen={setOpenModel} />
                </Block>
              )}
            </>
          )}
          {picked === null && (
            <Block title="By account" sub="who spent the credit">
              <AccountTable
                report={report}
                order={order}
                activeId={accounts.data?.meta.active_account_id ?? null}
                agentOfAccount={(id) => list.find((one) => one.id === id)?.agent ?? null}
              />
            </Block>
          )}
          <p className="mt-3 mb-0 px-1 text-xs text-neutral-700">
            What the agents did, by work, subagent and run:{' '}
            <Link to={insightsPath(current, picked)} className="font-semibold text-accent-700">
              See what the agents did in Insights
            </Link>
          </p>
        </>
      )}
      {openModel !== null && report && (
        <ModelDialog
          report={report}
          model={openModel}
          onClose={() => setOpenModel(null)}
          onEditPrice={() => {
            setOpenModel(null);
            setPrices({ start: openModel });
          }}
        />
      )}
      {prices && <PricesDialog start={prices.start} onClose={() => setPrices(null)} />}
      {proxied && (
        <div
          role="status"
          className="mt-6 rounded-lg border border-line bg-surface px-4 py-2.5 text-xs text-neutral-800"
        >
          CLIProxy picks the account for new runs; the totals above are the runs this console recorded.
        </div>
      )}
    </div>
  );
}

const chip = (on: boolean) =>
  `inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
    on ? 'border-text bg-text text-card' : 'border-divider bg-card text-text hover:bg-neutral-200'
  }`;
