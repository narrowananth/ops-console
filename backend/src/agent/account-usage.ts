import { Inject, Injectable } from '@nestjs/common';
import {
  type AccountUsageQuery,
  type AccountUsageReport,
  accountNameOf,
  CLIPROXY_ACCOUNT_ID,
  type ClaudeAccount,
  type RemovedClaudeAccount,
  SubagentStatus,
  UsageRange,
} from '@ops-console/shared';
import { and, gte, inArray, lte, min } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { runDaily, runOutcomes, sessions, usageDaily } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { addTokens, noTokens } from './pricing';
import { type AgentRow, RunStepsLog, type UsageRow } from './run-steps';
import { agentsOf, costAndTokens } from './run-usage';
import { localDay, midnightOf, type RunDay, type UsageDay } from './usage-history';

/** The runs listed under Top spenders. */
const TOP_RUNS = 25;
/** Top spenders' title for a run whose Session was deleted. */
const DELETED_SESSION = 'Deleted Session';
const DAY_MS = 86_400_000;
/** The most days a report lists, ten years: All time starts at the first day of the Usage history. */
const MOST_DAYS = 3660;

/** What the page knows about a Session once its run ended: the title and kind the usage is grouped by. */
export type SessionFacts = { title: string; kind: string };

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
const workOf = (purpose: string | null, kind: string) =>
  purpose === null || purpose === '' ? `kind:${kind}` : purpose;

/**
 * The accounts, local days, work and agents the runs add up to. Pure: the service reads the rows and accounts. The four
 * figures, the days and the accounts come from the Usage history, kept forever; By work, By subagent type and Top
 * spenders from the run detail, kept 90 days, so All time has none of them.
 */
export function accountUsageOf(input: {
  /** The Usage history. */
  history: { usage: UsageDay[]; runs: RunDay[] };
  /** The first day the Usage history holds; null when it holds none. */
  first?: string | null;
  /** The run detail: each run's usage. */
  rows: UsageRow[];
  /** The subagents the runs started, from `run_agents`. */
  agents?: AgentRow[];
  sessions: Map<string, SessionFacts>;
  accounts: Pick<ClaudeAccount, 'id' | 'label' | 'email' | 'enabled' | 'position'>[];
  /** The accounts the operator removed, which name the usage they spent. */
  removed?: RemovedClaudeAccount[];
  query: AccountUsageQuery;
  now: Date;
}): AccountUsageReport {
  const { sessions: facts, accounts, query, now } = input;
  const known = new Set([CLIPROXY_ACCOUNT_ID, ...accounts.map((account) => account.id)]);
  const startedBy = new Map<string, AgentRow[]>();
  for (const task of input.agents ?? []) {
    const key = `${task.sessionId}\u0000${task.runStartedAt}`;
    startedBy.set(key, [...(startedBy.get(key) ?? []), task]);
  }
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
        byAccount: new Map<string | null, number>(),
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
      day.byAccount.set(account, (day.byAccount.get(account) ?? 0) + row.costUsd);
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

  // The run detail is kept 90 days: All time reads none of it.
  const rows =
    query.range === UsageRange.All
      ? []
      : input.rows.filter((row) => {
          const day = localDay(new Date(row.finishedAt));
          return day >= from && day <= to && (only === undefined || row.accountId === only);
        });
  const byWork = new Map<string, Bucket>();
  const byType = new Map<
    string,
    {
      type: string | null;
      main: boolean;
      tokens: number;
      cost_usd: number;
      agents: number;
      failed: number;
      timed: number[];
    }
  >();
  const runs: AccountUsageReport['runs'] = [];

  for (const row of rows) {
    const { cost_usd, tokens } = costAndTokens(row);
    const agents = agentsOf(row, startedBy.get(`${row.sessionId}\u0000${row.runStartedAt}`));
    const subagents = agents.filter((agent) => agent.agent_id !== null).length;
    const kind = facts.get(row.sessionId)?.kind ?? 'unknown';
    const work = workOf(row.purpose, kind);
    const workBucket = byWork.get(work) ?? empty();
    workBucket.tokens += tokens;
    workBucket.cost_usd += cost_usd;
    workBucket.runs += 1;
    workBucket.subagents += subagents;
    byWork.set(work, workBucket);

    for (const agent of agents) {
      const main = agent.agent_id === null;
      const key = main ? '\u0000main' : (agent.type ?? '\u0000untyped');
      const bucket = byType.get(key) ?? {
        type: main ? null : agent.type,
        main,
        tokens: 0,
        cost_usd: 0,
        agents: 0,
        failed: 0,
        timed: [] as number[],
      };
      if (agent.status === SubagentStatus.Failed) bucket.failed += 1;
      if (agent.started_at && agent.finished_at) {
        bucket.timed.push(Date.parse(agent.finished_at) - Date.parse(agent.started_at));
      }
      bucket.tokens += agent.tokens;
      bucket.cost_usd += agent.cost_usd;
      bucket.agents += 1;
      byType.set(key, bucket);
    }
    runs.push({
      session_id: row.sessionId,
      title: facts.get(row.sessionId)?.title ?? DELETED_SESSION,
      kind,
      work,
      account_id: row.accountId,
      finished_at: row.finishedAt,
      tokens,
      cost_usd,
      subagents,
      agents,
    });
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
      by_account: [...day.byAccount].map(([account_id, cost]) => ({ account_id, cost_usd: cost })),
      by_work: [...day.byWork].map(([work, cost]) => ({ work, cost_usd: cost })),
    })),
    accounts: accountRows,
    work: [...byWork].map(([work, bucket]) => ({ work, ...bucket })).sort((a, b) => b.cost_usd - a.cost_usd),
    subagent_types: [...byType.values()]
      .map(({ timed, ...type }) => ({
        ...type,
        avg_ms: timed.length === 0 ? null : Math.round(timed.reduce((sum, ms) => sum + ms, 0) / timed.length),
      }))
      .sort((a, b) => b.cost_usd - a.cost_usd),
    runs: runs.sort((a, b) => b.cost_usd - a.cost_usd).slice(0, TOP_RUNS),
  };
}

/** Reads what the console recorded for each Claude account: tokens, estimated cost, runs and subagents. */
@Injectable()
export class AccountUsage {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(RunStepsLog) private readonly log: RunStepsLog,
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
    // Rows a day wider than the range at both ends, so the machine's days decide, not the UTC ones. All time shows
    // only the Usage history, so it reads no run detail.
    const since = new Date(now.getTime() - 92 * DAY_MS).toISOString();
    const detail = query.range !== UsageRange.All;
    const rows = detail ? this.log.usageRowsSince(since) : [];
    const agents = detail ? this.log.agentsSince(since) : [];
    const ids = [...new Set(rows.map((row) => row.sessionId))];
    const live = ids.length === 0 ? [] : this.store.db.select().from(sessions).where(inArray(sessions.id, ids)).all();
    const facts = new Map<string, SessionFacts>(live.map((row) => [row.id, { title: row.title, kind: row.kind }]));
    const gone = ids.filter((id) => !facts.has(id));
    // A deleted Session's kind stays in its runs' outcomes.
    if (gone.length > 0) {
      for (const row of this.store.db
        .select({ id: runOutcomes.sessionId, kind: runOutcomes.sessionKind })
        .from(runOutcomes)
        .where(inArray(runOutcomes.sessionId, gone))
        .all()) {
        facts.set(row.id, { title: DELETED_SESSION, kind: row.kind });
      }
    }
    return accountUsageOf({
      history,
      first,
      rows,
      agents,
      sessions: facts,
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
