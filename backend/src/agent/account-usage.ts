import { Inject, Injectable } from '@nestjs/common';
import {
  type AccountUsageQuery,
  type AccountUsageReport,
  accountNameOf,
  CLIPROXY_ACCOUNT_ID,
  type ClaudeAccount,
  type RemovedClaudeAccount,
  type TokenCounts,
  USAGE_MODEL_ALIASES,
  USAGE_PRICES,
  UsagePriceSource,
  UsageRange,
  usageModelAliasesSchema,
  usagePricesSchema,
} from '@ops-console/shared';
import { and, gte, lte, min } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { runDaily, runUsage, usageDaily } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { addTokens, noTokens, type UsageLine } from './pricing';
import { localDay, midnightOf, type RunDay, type UsageDay } from './usage-history';
import { EMPTY_BOOK, type PriceBook, resolvePrice, rowCost, typeCosts } from './usage-prices';

const costAt = (tokens: TokenCounts, resolved: { price: Parameters<typeof typeCosts>[1] }) => {
  const typed = typeCosts(tokens, resolved.price);
  return typed.input + typed.output + typed.cache_read + typed.cache_write;
};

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

/** A run kept 90 days, as Today's hours read it. */
export type HourRun = {
  finishedAt: string;
  accountId: string | null;
  costUsd: number;
  tokens: number;
  lines: UsageLine[] | null;
};

/** Each local hour of `day` up to now: the runs that ended in it, their tokens and cost per account. */
export function hoursOf(input: {
  runs: HourRun[];
  day: string;
  now: Date;
  only: string | null | undefined;
  book: PriceBook;
}) {
  const start = midnightOf(input.day);
  const last = input.day === localDay(input.now) ? input.now.getHours() : 23;
  const hours = Array.from({ length: last + 1 }, (_, hour) => {
    const at = new Date(start);
    at.setHours(hour);
    return { at: at.toISOString(), cost_usd: 0, tokens: 0, runs: 0, byAccount: new Map<string | null, number>() };
  });
  for (const run of input.runs) {
    const ended = new Date(run.finishedAt);
    if (localDay(ended) !== input.day) continue;
    const account = run.accountId === '' ? null : run.accountId;
    if (input.only !== undefined && account !== input.only) continue;
    const hour = hours[ended.getHours()];
    if (!hour) continue;
    const cost =
      run.lines === null
        ? run.costUsd
        : run.lines.reduce((sum, line) => sum + costAt(line, resolvePrice(line.model, input.book)), 0);
    hour.cost_usd += cost;
    hour.tokens += run.tokens;
    hour.runs += 1;
    hour.byAccount.set(account, (hour.byAccount.get(account) ?? 0) + cost);
  }
  return hours.map(({ byAccount, ...hour }) => ({
    ...hour,
    by_account: [...byAccount].map(([account_id, cost_usd]) => ({ account_id, cost_usd })),
  }));
}

type ModelTotal = {
  model: string;
  tokens: TokenCounts;
  total_tokens: number;
  cost_usd: number;
  cost_by_type: TokenCounts;
  cache_savings_usd: number;
  price: UsagePriceSource;
  priced_as: string | null;
};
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
  /** Usage › Prices; none prices every row as it was written. */
  book?: PriceBook;
  /** Today's runs, kept 90 days, for its hours; left out, a Today report has none. */
  hourRuns?: HourRun[];
}): AccountUsageReport {
  const { accounts, query, now } = input;
  const book = input.book ?? EMPTY_BOOK;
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
        byModel: new Map<string, { cost_usd: number; tokens: number }>(),
      },
    ]),
  );
  const models = new Map<string, ModelTotal>();
  const costByType = { input: 0, output: 0, cache_read: 0, cache_write: 0, other: 0 };
  let savings = 0;
  let unpriced = 0;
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
    const counts = { input: row.input, output: row.output, cache_read: row.cacheRead, cache_write: row.cacheWrite };
    // A row with no model holds a run's tokens kept only as a total, or its agent counts: its cost stays as written.
    const priced = row.model === '' ? null : rowCost({ model: row.model, tokens: counts, costUsd: row.costUsd }, book);
    const cost = priced?.cost ?? row.costUsd;
    totals.total_tokens += row.tokens;
    totals.cost_usd += cost;
    if (priced) {
      costByType.input += priced.byType.input;
      costByType.output += priced.byType.output;
      costByType.cache_read += priced.byType.cache_read;
      costByType.cache_write += priced.byType.cache_write;
      savings += priced.savings;
      if (priced.resolved.source === UsagePriceSource.Unpriced) unpriced += row.tokens;
    } else costByType.other += cost;
    if (row.tokens > 0 || cost > 0) {
      const had = models.get(row.model) ?? {
        model: row.model,
        tokens: noTokens(),
        total_tokens: 0,
        cost_usd: 0,
        cost_by_type: noTokens(),
        cache_savings_usd: 0,
        price: priced?.resolved.source ?? UsagePriceSource.List,
        priced_as: priced?.resolved.pricedAs ?? null,
      };
      had.tokens = addTokens(had.tokens, counts);
      had.total_tokens += row.tokens;
      had.cost_usd += cost;
      if (priced) had.cost_by_type = addTokens(had.cost_by_type, priced.byType);
      had.cache_savings_usd += priced?.savings ?? 0;
      models.set(row.model, had);
    }
    const day = days.get(row.day);
    if (day) {
      day.cost_usd += cost;
      day.tokens += row.tokens;
      const spent = day.byAccount.get(account) ?? { cost: 0, tokens: 0 };
      day.byAccount.set(account, { cost: spent.cost + cost, tokens: spent.tokens + row.tokens });
      day.byWork.set(work, (day.byWork.get(work) ?? 0) + cost);
      if (row.tokens > 0 || cost > 0) {
        const had = day.byModel.get(row.model) ?? { cost_usd: 0, tokens: 0 };
        day.byModel.set(row.model, { cost_usd: had.cost_usd + cost, tokens: had.tokens + row.tokens });
      }
    }
    const bucket = bucketOf(account);
    bucket.tokens += row.tokens;
    bucket.cost_usd += cost;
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
      by_model: [...day.byModel].map(([model, one]) => ({ model, ...one })),
    })),
    hours:
      query.range === UsageRange.Today && input.hourRuns
        ? hoursOf({ runs: input.hourRuns, day: to, now, only, book })
        : null,
    models: [...models.values()].sort((a, b) => b.cost_usd - a.cost_usd || b.total_tokens - a.total_tokens),
    cost_by_type: costByType,
    cache_savings_usd: savings,
    unpriced_tokens: unpriced,
    accounts: accountRows,
  };
}

/** Reads what the console recorded for each Claude account: tokens, estimated cost, runs and subagents. */
@Injectable()
export class AccountUsage {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: USAGE_PRICES, schema: usagePricesSchema, default: [] });
    registry.register({ key: USAGE_MODEL_ALIASES, schema: usageModelAliasesSchema, default: [] });
  }

  /** Usage › Prices: the operator's prices and Model aliases. */
  book(): PriceBook {
    return {
      prices: this.settings.get(USAGE_PRICES, usagePricesSchema),
      aliases: this.settings.get(USAGE_MODEL_ALIASES, usageModelAliasesSchema),
    };
  }

  read(query: AccountUsageQuery, now = new Date()): AccountUsageReport {
    const first = this.firstDay();
    const { from, to } = rangeDays(query.range, now, first);
    const hourRuns =
      query.range === UsageRange.Today
        ? this.store.db
            .select()
            .from(runUsage)
            .where(gte(runUsage.finishedAt, midnightOf(to).toISOString()))
            .all()
            .map((run) => ({
              finishedAt: run.finishedAt,
              accountId: run.accountId,
              costUsd: run.costUsd,
              tokens: run.tokens,
              lines: run.breakdown === null ? null : (JSON.parse(run.breakdown) as UsageLine[]),
            }))
        : undefined;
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
      book: this.book(),
      hourRuns,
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
