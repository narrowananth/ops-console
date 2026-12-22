import { Inject, Injectable } from '@nestjs/common';
import {
  type AccountUsageQuery,
  type AccountUsageReport,
  accountNameOf,
  CLIPROXY_ACCOUNT_ID,
  type ClaudeAccount,
  type RemovedClaudeAccount,
  UsageRange,
} from '@ops-console/shared';
import { and, gte, lte, min } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { runDaily, usageDaily } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { addTokens, noTokens } from './pricing';
import { localDay, midnightOf, type RunDay, type UsageDay } from './usage-history';

/** The most days a report lists, ten years: All time starts at the first day of the Usage history. */
const MOST_DAYS = 3660;

/** The first and last local day of a range, today included. All time starts at `first`, the history's first day. */
export function rangeDays(range: UsageRange, now: Date, first: string | null = null): { from: string; to: string } {
  const to = localDay(now);
  if (range === UsageRange.Today) return { from: to, to };
  if (range === UsageRange.All) return { from: first !== null && first < to ? first : to, to };
  const back = range === UsageRange.Week ? 6 : range === UsageRange.Month ? 29 : 89;
  const start = midnightOf(to);
  start.setDate(start.getDate() - back);
  return { from: localDay(start), to };
}

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  const cursor = midnightOf(from);
  const last = midnightOf(to).getTime();
  while (cursor.getTime() <= last && days.length < MOST_DAYS) {
    days.push(localDay(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

type Bucket = { tokens: number; cost_usd: number; runs: number; subagents: number };
const empty = (): Bucket => ({ tokens: 0, cost_usd: 0, runs: 0, subagents: 0 });

/** The work a run was for: its purpose, or its Session's kind for a run kept before purposes were recorded. */
export const workOf = (purpose: string | null, kind: string) =>
  purpose === null || purpose === '' ? `kind:${kind}` : purpose;

/**
 * The accounts and local days the runs add up to, from the Usage history, kept forever. Pure: the service reads the
 * rows and accounts. What the agents did is Insights' to say.
 */
export function accountUsageOf(input: {
  /** The Usage history. */
  history: { usage: UsageDay[]; runs: RunDay[] };
  /** The first day the Usage history holds; null when it holds none. */
  first?: string | null;
  accounts: Pick<ClaudeAccount, 'id' | 'label' | 'email' | 'enabled' | 'position'>[];
  /** The accounts the operator removed, which name the usage they spent. */
  removed?: RemovedClaudeAccount[];
  query: AccountUsageQuery;
  now: Date;
}): AccountUsageReport {
  const { accounts, query, now } = input;
  const known = new Set([CLIPROXY_ACCOUNT_ID, ...accounts.map((account) => account.id)]);
  const only = query.account === undefined ? undefined : query.account === 'none' ? null : query.account;
  const { from, to } = rangeDays(query.range, now, input.first ?? null);
  // The history keeps "no account" as ''.
  const inRange = (day: string, account: string) =>
    day >= from && day <= to && (only === undefined || account === (only ?? ''));
  const accountOf = (id: string): string | null => (id === '' ? null : id);

  const totals = { tokens: noTokens(), total_tokens: 0, cost_usd: 0, runs: 0, subagents: 0 };
  const days = new Map(
    eachDay(from, to).map((date) => [
      date,
      {
        date,
        cost_usd: 0,
        tokens: 0,
        runs: 0,
        byAccount: new Map<string | null, { cost: number; tokens: number }>(),
        byWork: new Map<string, number>(),
      },
    ]),
  );
  const byAccount = new Map<string | null, Bucket>();
  const bucketOf = (id: string | null) => {
    const had = byAccount.get(id);
    if (had) return had;
    const bucket = empty();
    byAccount.set(id, bucket);
    return bucket;
  };
  for (const row of input.history.usage) {
    if (!inRange(row.day, row.accountId)) continue;
    const account = accountOf(row.accountId);
    const work = workOf(row.purpose, row.sessionKind);
    totals.tokens = addTokens(totals.tokens, {
      input: row.input,
      output: row.output,
      cache_read: row.cacheRead,
      cache_write: row.cacheWrite,
    });
    totals.total_tokens += row.tokens;
    totals.cost_usd += row.costUsd;
    const day = days.get(row.day);
    if (day) {
      day.cost_usd += row.costUsd;
      day.tokens += row.tokens;
      const spent = day.byAccount.get(account) ?? { cost: 0, tokens: 0 };
      day.byAccount.set(account, { cost: spent.cost + row.costUsd, tokens: spent.tokens + row.tokens });
      day.byWork.set(work, (day.byWork.get(work) ?? 0) + row.costUsd);
    }
    const bucket = bucketOf(account);
    bucket.tokens += row.tokens;
    bucket.cost_usd += row.costUsd;
  }
  for (const row of input.history.runs) {
    if (!inRange(row.day, row.accountId)) continue;
    totals.runs += row.runs;
    totals.subagents += row.subagents;
    const day = days.get(row.day);
    if (day) day.runs += row.runs;
    const bucket = bucketOf(accountOf(row.accountId));
    bucket.runs += row.runs;
    bucket.subagents += row.subagents;
  }

  // Removed accounts by when they were removed, then email; ones with no kept row last.
  const kept = new Map((input.removed ?? []).map((one) => [one.id, one]));
  const byRemoval = (a: string | null, b: string | null) => {
    const one = kept.get(a ?? '');
    const other = kept.get(b ?? '');
    if (!one || !other) return (one ? 0 : 1) - (other ? 0 : 1);
    return (
      one.removed_at.localeCompare(other.removed_at) ||
      (one.email ?? one.label).localeCompare(other.email ?? other.label)
    );
  };
  // Every account shows, spending or not; accounts removed since, and runs with no account, only when they have runs.
  const listed: (string | null)[] =
    only !== undefined
      ? [only]
      : [
          ...[...accounts].sort((a, b) => a.position - b.position).map((account) => account.id),
          ...(byAccount.has(CLIPROXY_ACCOUNT_ID) ? [CLIPROXY_ACCOUNT_ID] : []),
          ...[...byAccount.keys()].filter((id) => id !== null && !known.has(id)).sort(byRemoval),
          ...(byAccount.has(null) ? [null] : []),
        ];
  const accountRows = [...new Set(listed)].map((id) => {
    const { name, removed } = accountNameOf(id, accounts, input.removed ?? []);
    return {
      account_id: id,
      label: name,
      removed,
      enabled:
        id === null || id === CLIPROXY_ACCOUNT_ID || !known.has(id)
          ? true
          : (accounts.find((one) => one.id === id)?.enabled ?? true),
      ...(byAccount.get(id) ?? empty()),
    };
  });

  return {
    range: query.range,
    account_id: only ?? null,
    from,
    to,
    totals,
    days: [...days.values()].map((day) => ({
      date: day.date,
      cost_usd: day.cost_usd,
      tokens: day.tokens,
      runs: day.runs,
      by_account: [...day.byAccount].map(([account_id, spent]) => ({
        account_id,
        cost_usd: spent.cost,
        tokens: spent.tokens,
      })),
      by_work: [...day.byWork].map(([work, cost]) => ({ work, cost_usd: cost })),
    })),
    accounts: accountRows,
  };
}

/** Reads what the console recorded for each Claude account: tokens, estimated cost, runs and subagents. */
@Injectable()
export class AccountUsage {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AccountsService) private readonly accounts: AccountsService,
  ) {}

  read(query: AccountUsageQuery, now = new Date()): AccountUsageReport {
    const first = this.firstDay();
    const { from, to } = rangeDays(query.range, now, first);
    const history = {
      usage: this.store.db
        .select()
        .from(usageDaily)
        .where(and(gte(usageDaily.day, from), lte(usageDaily.day, to)))
        .all(),
      runs: this.store.db
        .select()
        .from(runDaily)
        .where(and(gte(runDaily.day, from), lte(runDaily.day, to)))
        .all(),
    };
    return accountUsageOf({
      history,
      first,
      accounts: this.accounts.list().data,
      removed: this.accounts.removed(),
      query,
      now,
    });
  }

  /** The first day of the Usage history; null while it is empty. */
  private firstDay(): string | null {
    const usage =
      this.store.db
        .select({ day: min(usageDaily.day) })
        .from(usageDaily)
        .get()?.day ?? null;
    const runs =
      this.store.db
        .select({ day: min(runDaily.day) })
        .from(runDaily)
        .get()?.day ?? null;
    return [usage, runs].filter((day): day is string => day !== null).sort()[0] ?? null;
  }
}
