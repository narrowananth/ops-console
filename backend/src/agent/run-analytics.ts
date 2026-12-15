import { Inject, Injectable } from '@nestjs/common';
import { type RunInsightsQuery, type RunInsightsReport, RunOutcome } from '@ops-console/shared';
import { and, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { repos, runDaily, runOutcomes, runSteps, sessions, usageDaily } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { rangeDays } from './account-usage';
import { CUT_OFF, RunStepsLog } from './run-steps';
import { costAndTokens } from './run-usage';
import { localDay, MAIN_AGENT, midnightOf } from './usage-history';

/** Outcomes that count as a failure, as the Agent runs page counts them. */
const FAILED = new Set<string>([
  RunOutcome.Failed,
  RunOutcome.RateLimited,
  RunOutcome.SignedOut,
  RunOutcome.Interrupted,
]);
const STOPPED = new Set<string>([RunOutcome.Stopped, RunOutcome.Paused]);

/** The local day `days` before `day`. */
function daysBefore(day: string, days: number): string {
  const at = midnightOf(day);
  at.setDate(at.getDate() - days);
  return localDay(at);
}

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  const cursor = midnightOf(from);
  const last = midnightOf(to).getTime();
  while (cursor.getTime() <= last) {
    days.push(localDay(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

/** The middle value, and the one 90% of the values are at or under. `values` is sorted. */
function spread(values: number[]): { median: number | null; p90: number | null } {
  if (values.length === 0) return { median: null, p90: null };
  const at = (index: number) => values[index] ?? 0;
  const mid = Math.floor(values.length / 2);
  return {
    median: values.length % 2 === 1 ? at(mid) : (at(mid - 1) + at(mid)) / 2,
    p90: at(Math.min(values.length - 1, Math.ceil(values.length * 0.9) - 1)),
  };
}

type Tally = { runs: number; failed: number; tokens: number; cost_usd: number };
const tally = (): Tally => ({ runs: 0, failed: 0, tokens: 0, cost_usd: 0 });

/**
 * The Agent runs page's Insights: what the runs that ended in a range add up to, and the same split by account, model,
 * Repo, tool and subagent type. The counts, tokens and cost come from the Usage history, kept forever. Run time, Repo
 * and tool come from the run detail, kept 90 days. Reads only.
 */
@Injectable()
export class RunAnalytics {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(RunStepsLog) private readonly log: RunStepsLog,
  ) {}

  read(query: RunInsightsQuery, now = new Date()): RunInsightsReport {
    const { from, to } = rangeDays(query.range, now);
    const since = midnightOf(from).toISOString();
    const db = this.store.db;
    this.log.flush();
    const inDays = (day: typeof usageDaily.day | typeof runDaily.day) => and(gte(day, from), lte(day, to));

    const runRows = db
      .select({
        day: runDaily.day,
        account: runDaily.accountId,
        outcome: runDaily.outcome,
        runs: sql<number>`sum(${runDaily.runs})`,
      })
      .from(runDaily)
      .where(inDays(runDaily.day))
      .groupBy(runDaily.day, runDaily.accountId, runDaily.outcome)
      .all();
    const usageRows = db
      .select({
        account: usageDaily.accountId,
        model: usageDaily.model,
        agentType: usageDaily.agentType,
        tokens: sql<number>`sum(${usageDaily.tokens})`,
        cost: sql<number>`sum(${usageDaily.costUsd})`,
        agents: sql<number>`sum(${usageDaily.agentsRun})`,
        failed: sql<number>`sum(${usageDaily.agentsFailed})`,
        agentMs: sql<number>`sum(${usageDaily.agentMs})`,
        timed: sql<number>`sum(${usageDaily.agentsTimed})`,
      })
      .from(usageDaily)
      .where(inDays(usageDaily.day))
      .groupBy(usageDaily.accountId, usageDaily.model, usageDaily.agentType)
      .all();

    const days = new Map(
      eachDay(from, to).map((date) => [
        date,
        { date, done: 0, failed: 0, stopped: 0, other: 0, tokens: 0, cost_usd: 0 },
      ]),
    );
    for (const row of db
      .select({
        day: usageDaily.day,
        tokens: sql<number>`sum(${usageDaily.tokens})`,
        cost: sql<number>`sum(${usageDaily.costUsd})`,
      })
      .from(usageDaily)
      .where(inDays(usageDaily.day))
      .groupBy(usageDaily.day)
      .all()) {
      const day = days.get(row.day);
      if (!day) continue;
      day.tokens = Number(row.tokens);
      day.cost_usd = Number(row.cost);
    }
    const totals = { runs: 0, done: 0, failed: 0, stopped: 0 };
    const byAccount = new Map<string, Tally>();
    for (const row of runRows) {
      const runs = Number(row.runs);
      const day = days.get(row.day);
      const account = byAccount.get(row.account) ?? tally();
      account.runs += runs;
      totals.runs += runs;
      if (row.outcome === RunOutcome.Done) {
        totals.done += runs;
        if (day) day.done += runs;
      } else if (FAILED.has(row.outcome)) {
        totals.failed += runs;
        account.failed += runs;
        if (day) day.failed += runs;
      } else if (STOPPED.has(row.outcome)) {
        totals.stopped += runs;
        if (day) day.stopped += runs;
      } else if (day) {
        day.other += runs;
      }
      byAccount.set(row.account, account);
    }

    let tokens = 0;
    let cost = 0;
    const byModel = new Map<string, { tokens: number; cost_usd: number }>();
    const byType = new Map<string, { agents: number; failed: number; ms: number; timed: number; cost: number }>();
    for (const row of usageRows) {
      tokens += Number(row.tokens);
      cost += Number(row.cost);
      const account = byAccount.get(row.account) ?? tally();
      account.tokens += Number(row.tokens);
      account.cost_usd += Number(row.cost);
      byAccount.set(row.account, account);
      // Agent counts sit on rows of no model, and have no tokens.
      if (Number(row.tokens) > 0 || Number(row.cost) > 0) {
        const model = byModel.get(row.model) ?? { tokens: 0, cost_usd: 0 };
        model.tokens += Number(row.tokens);
        model.cost_usd += Number(row.cost);
        byModel.set(row.model, model);
      }
      if (row.agentType !== MAIN_AGENT) {
        const type = byType.get(row.agentType) ?? { agents: 0, failed: 0, ms: 0, timed: 0, cost: 0 };
        type.agents += Number(row.agents);
        type.failed += Number(row.failed);
        type.ms += Number(row.agentMs);
        type.timed += Number(row.timed);
        type.cost += Number(row.cost);
        byType.set(row.agentType, type);
      }
    }

    // Run time, from each Run outcome.
    const outcomes = db
      .select({
        sessionId: runOutcomes.sessionId,
        started: runOutcomes.runStartedAt,
        ended: runOutcomes.endedAt,
        failureClass: runOutcomes.failureClass,
        outcome: runOutcomes.outcome,
      })
      .from(runOutcomes)
      .where(gte(runOutcomes.endedAt, since))
      .all();
    // A restart stamps an interrupted run with the restart time, so its length says nothing about the run.
    const took = outcomes
      .filter((row) => row.outcome !== RunOutcome.Interrupted)
      .map((row) => Date.parse(row.ended) - Date.parse(row.started))
      .filter((ms) => Number.isFinite(ms) && ms >= 0)
      .sort((a, b) => a - b);
    const { median, p90 } = spread(took);

    return {
      range: query.range,
      from,
      to,
      totals: {
        ...totals,
        success_rate: totals.done + totals.failed === 0 ? null : totals.done / (totals.done + totals.failed),
        tokens,
        cost_usd: cost,
        timed_runs: took.length,
        median_ms: median,
        p90_ms: p90,
      },
      days: [...days.values()],
      previous: this.previous(from, to, since),
      by_account: [...byAccount].map(([account, one]) => ({
        account_id: account === '' ? null : account,
        runs: one.runs,
        failed: one.failed,
        tokens: one.tokens,
        cost_usd: one.cost_usd,
      })),
      by_model: [...byModel].map(([model, one]) => ({ model, ...one })),
      by_repo: this.byRepo(since, outcomes),
      by_tool: db
        .select({
          tool: runSteps.tool,
          calls: sql<number>`count(*)`,
          failed: sql<number>`sum(case when ${runSteps.ok} = 0 and coalesce(${runSteps.error}, '') not in (${sql.join(
            CUT_OFF.map((reason) => sql`${reason}`),
            sql`, `,
          )}) then 1 else 0 end)`,
          runMs: sql<number>`sum(case when ${runSteps.finishedAt} is not null then max(0, (julianday(${runSteps.finishedAt}) - julianday(${runSteps.startedAt})) * 86400000 - ${runSteps.waitedMs}) else 0 end)`,
          waitedCalls: sql<number>`sum(case when ${runSteps.waitedMs} > 0 then 1 else 0 end)`,
          waitedMs: sql<number>`sum(${runSteps.waitedMs})`,
        })
        .from(runSteps)
        .where(gte(runSteps.startedAt, since))
        .groupBy(runSteps.tool)
        .all()
        .map((row) => ({
          tool: row.tool,
          calls: Number(row.calls),
          failed: Number(row.failed),
          total_ms: Math.round(Number(row.runMs)),
          waited_calls: Number(row.waitedCalls),
          avg_wait_ms:
            Number(row.waitedCalls) === 0 ? null : Math.round(Number(row.waitedMs) / Number(row.waitedCalls)),
        })),
      by_subagent_type: [...byType].map(([type, one]) => ({
        type,
        agents: one.agents,
        failed: one.failed,
        avg_ms: one.timed === 0 ? null : Math.round(one.ms / one.timed),
        cost_usd: one.cost,
      })),
    };
  }

  /**
   * The totals of the range as long as `from`..`to` that ends the day before `from`. Its run time comes from the run
   * detail, so a range that starts more than 90 days back counts only the runs still kept.
   */
  private previous(from: string, to: string, until: string): RunInsightsReport['previous'] {
    const length = eachDay(from, to).length;
    const before = { from: daysBefore(from, length), to: daysBefore(from, 1) };
    const db = this.store.db;
    const totals = { runs: 0, done: 0, failed: 0 };
    for (const row of db
      .select({ outcome: runDaily.outcome, runs: sql<number>`sum(${runDaily.runs})` })
      .from(runDaily)
      .where(and(gte(runDaily.day, before.from), lte(runDaily.day, before.to)))
      .groupBy(runDaily.outcome)
      .all()) {
      const runs = Number(row.runs);
      totals.runs += runs;
      if (row.outcome === RunOutcome.Done) totals.done += runs;
      else if (FAILED.has(row.outcome)) totals.failed += runs;
    }
    const usage = db
      .select({ tokens: sql<number>`sum(${usageDaily.tokens})`, cost: sql<number>`sum(${usageDaily.costUsd})` })
      .from(usageDaily)
      .where(and(gte(usageDaily.day, before.from), lte(usageDaily.day, before.to)))
      .get();
    const took = db
      .select({ started: runOutcomes.runStartedAt, ended: runOutcomes.endedAt, outcome: runOutcomes.outcome })
      .from(runOutcomes)
      .where(and(gte(runOutcomes.endedAt, midnightOf(before.from).toISOString()), lt(runOutcomes.endedAt, until)))
      .all()
      .filter((row) => row.outcome !== RunOutcome.Interrupted)
      .map((row) => Date.parse(row.ended) - Date.parse(row.started))
      .filter((ms) => Number.isFinite(ms) && ms >= 0)
      .sort((a, b) => a - b);
    return {
      ...before,
      ...totals,
      success_rate: totals.done + totals.failed === 0 ? null : totals.done / (totals.done + totals.failed),
      tokens: Number(usage?.tokens ?? 0),
      cost_usd: Number(usage?.cost ?? 0),
      median_ms: spread(took).median,
    };
  }

  /** Runs, failures, tokens and cost per Repo, from the run detail: each run goes to the Repo of its Session today. */
  private byRepo(
    since: string,
    outcomes: { sessionId: string; started: string; failureClass: string | null }[],
  ): RunInsightsReport['by_repo'] {
    const db = this.store.db;
    const runs = new Map<string, { sessionId: string; failed: boolean; tokens: number; cost_usd: number }>();
    const key = (sessionId: string, started: string) => `${sessionId}\u0000${started}`;
    for (const row of outcomes) {
      runs.set(key(row.sessionId, row.started), {
        sessionId: row.sessionId,
        failed: row.failureClass !== null,
        tokens: 0,
        cost_usd: 0,
      });
    }
    for (const row of this.log.usageRowsSince(since)) {
      const one = costAndTokens(row);
      const had = runs.get(key(row.sessionId, row.runStartedAt)) ?? {
        sessionId: row.sessionId,
        failed: false,
        tokens: 0,
        cost_usd: 0,
      };
      runs.set(key(row.sessionId, row.runStartedAt), {
        ...had,
        tokens: had.tokens + one.tokens,
        cost_usd: had.cost_usd + one.cost_usd,
      });
    }
    const ids = [...new Set([...runs.values()].map((one) => one.sessionId))];
    const live = new Map(
      (ids.length === 0
        ? []
        : db.select({ id: sessions.id, repoId: sessions.repoId }).from(sessions).where(inArray(sessions.id, ids)).all()
      ).map((row) => [row.id, row.repoId]),
    );
    const repoIds = [...new Set([...live.values()].filter((id): id is string => id !== null))];
    const names = new Map(
      (repoIds.length === 0
        ? []
        : db.select({ id: repos.id, name: repos.name }).from(repos).where(inArray(repos.id, repoIds)).all()
      ).map((row) => [row.id, row.name]),
    );
    const groups = new Map<string, Tally & { repo_id: string | null; repo_name: string | null; exists: boolean }>();
    for (const one of runs.values()) {
      const exists = live.has(one.sessionId);
      const repoId = live.get(one.sessionId) ?? null;
      const id = !exists ? '\u0000gone' : (repoId ?? '\u0000none');
      const group = groups.get(id) ?? {
        ...tally(),
        repo_id: repoId,
        repo_name: repoId === null ? null : (names.get(repoId) ?? null),
        exists,
      };
      group.runs += 1;
      group.failed += one.failed ? 1 : 0;
      group.tokens += one.tokens;
      group.cost_usd += one.cost_usd;
      groups.set(id, group);
    }
    return [...groups.values()].map(({ exists, ...group }) => ({ ...group, session_exists: exists }));
  }
}
