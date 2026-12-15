import { Inject, Injectable } from '@nestjs/common';
import {
  type FailureClass,
  MAIN_AGENT_FILTER,
  RUN_COSTS_LIMIT,
  type RunAgent,
  type RunInsightsQuery,
  type RunInsightsReport,
  RunOutcome,
  SubagentStatus,
} from '@ops-console/shared';
import { and, gte, inArray, lte, sql } from 'drizzle-orm';
import { validationFailed } from '../common/errors';
import { repos, runDaily, runOutcomes, runSteps, sessions, usageDaily } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { rangeDays, workOf } from './account-usage';
import { costOf, sumTokens } from './pricing';
import { type AgentRow, CUT_OFF, RunStepsLog, type UsageRow } from './run-steps';
import { agentsOf, costAndTokens } from './run-usage';
import { localDay, MAIN_AGENT, midnightOf, type RunDay, type UsageDay } from './usage-history';

/** Outcomes that count as a failure, as the Agent runs page counts them. */
const FAILED = new Set<string>([
  RunOutcome.Failed,
  RunOutcome.RateLimited,
  RunOutcome.SignedOut,
  RunOutcome.Interrupted,
]);
const STOPPED = new Set<string>([RunOutcome.Stopped, RunOutcome.Paused]);
/** The type of a subagent whose type was not kept. */
const UNTYPED = '?';
const DELETED_SESSION = 'Deleted Session';
const TOP_RUNS = 10;
const LATEST_FAILURES = 5;
const DAY_MS = 86_400_000;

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

/** The middle value, and the one 90% of the values are at or under. */
function spread(unsorted: number[]): { median: number | null; p90: number | null } {
  const values = [...unsorted].sort((a, b) => a - b);
  if (values.length === 0) return { median: null, p90: null };
  const at = (index: number) => values[index] ?? 0;
  const mid = Math.floor(values.length / 2);
  return {
    median: values.length % 2 === 1 ? at(mid) : (at(mid - 1) + at(mid)) / 2,
    p90: at(Math.min(values.length - 1, Math.ceil(values.length * 0.9) - 1)),
  };
}

const rateOf = (done: number, failed: number) => (done + failed === 0 ? null : done / (done + failed));

/** Calls one agent of a run made to one tool. `agentType` is null for the main agent. */
export type ToolCalls = {
  tool: string;
  agentType: string | null;
  calls: number;
  failed: number;
  ms: number;
  waitedCalls: number;
  waitedMs: number;
};

/** One run of the run detail, with everything Insights filters and adds up by. */
export type InsightRun = {
  sessionId: string;
  runStartedAt: string;
  /** When its usage was last saved, or it ended. */
  finishedAt: string;
  /** The local day of `finishedAt`. */
  day: string;
  title: string;
  sessionExists: boolean;
  work: string;
  accountId: string | null;
  repoId: string | null;
  repoName: string | null;
  /** Null for a run kept without a Run outcome. */
  outcome: RunOutcome | null;
  failureClass: FailureClass | null;
  message: string | null;
  failedTool: string | null;
  failedAgentId: string | null;
  /** Null for a run a restart cut off, or one with no Run outcome. */
  tookMs: number | null;
  tokens: number;
  costUsd: number;
  /** `''` for a run the SDK did not split by model. */
  models: { model: string; tokens: number; cost_usd: number }[];
  agents: RunAgent[];
  calls: ToolCalls[];
};

/** What the service reads for `insightRunsOf`. */
export type RunDetail = {
  usage: UsageRow[];
  outcomes: (typeof runOutcomes.$inferSelect)[];
  agents: AgentRow[];
  /** Tool calls per run, agent and tool. */
  steps: (Omit<ToolCalls, 'agentType'> & { sessionId: string; runStartedAt: string; agentId: string | null })[];
  sessions: Map<string, { title: string; kind: string; repoId: string | null }>;
  repoNames: Map<string, string>;
};

const keyOf = (run: { sessionId: string; runStartedAt: string }) => `${run.sessionId}\u0000${run.runStartedAt}`;

/** Each run of the detail as one record: its usage and its Run outcome joined, with its agents and tool calls. Pure. */
export function insightRunsOf(detail: RunDetail): InsightRun[] {
  const usage = new Map(detail.usage.map((row) => [keyOf(row), row]));
  const outcomes = new Map(detail.outcomes.map((row) => [keyOf(row), row]));
  const started = new Map<string, AgentRow[]>();
  for (const task of detail.agents) started.set(keyOf(task), [...(started.get(keyOf(task)) ?? []), task]);
  const steps = new Map<string, RunDetail['steps']>();
  for (const step of detail.steps) steps.set(keyOf(step), [...(steps.get(keyOf(step)) ?? []), step]);

  return [...new Set([...usage.keys(), ...outcomes.keys()])].map((key) => {
    const outcome = outcomes.get(key);
    const row: UsageRow = usage.get(key) ?? {
      sessionId: outcome?.sessionId ?? '',
      accountId: outcome?.accountId ?? null,
      purpose: outcome?.purpose ?? null,
      runStartedAt: outcome?.runStartedAt ?? '',
      finishedAt: outcome?.endedAt ?? '',
      costUsd: 0,
      tokens: 0,
      lines: null,
    };
    const session = detail.sessions.get(row.sessionId);
    const kind = session?.kind ?? outcome?.sessionKind ?? 'unknown';
    const agents = agentsOf(row, started.get(key));
    const typeOf = new Map(agents.map((agent) => [agent.agent_id, agent.type ?? UNTYPED]));
    const { cost_usd, tokens } = costAndTokens(row);
    const models = new Map<string, { model: string; tokens: number; cost_usd: number }>();
    for (const line of row.lines ?? []) {
      const had = models.get(line.model) ?? { model: line.model, tokens: 0, cost_usd: 0 };
      had.tokens += sumTokens(line);
      had.cost_usd += costOf(line, line.model);
      models.set(line.model, had);
    }
    if (row.lines === null && (tokens > 0 || cost_usd > 0)) models.set('', { model: '', tokens, cost_usd });
    const took =
      outcome && outcome.outcome !== RunOutcome.Interrupted
        ? Date.parse(outcome.endedAt) - Date.parse(outcome.runStartedAt)
        : Number.NaN;
    const repoId = session?.repoId ?? null;
    return {
      sessionId: row.sessionId,
      runStartedAt: row.runStartedAt,
      finishedAt: row.finishedAt,
      day: localDay(new Date(row.finishedAt)),
      title: session?.title ?? outcome?.sessionTitle ?? DELETED_SESSION,
      sessionExists: session !== undefined,
      work: workOf(row.purpose, kind),
      accountId: row.accountId,
      repoId,
      repoName: repoId === null ? null : (detail.repoNames.get(repoId) ?? null),
      outcome: outcome?.outcome ?? null,
      failureClass: outcome?.failureClass ?? null,
      message: outcome?.message ?? null,
      failedTool: outcome?.failedTool ?? null,
      failedAgentId: outcome?.failedAgentId ?? null,
      tookMs: Number.isFinite(took) && took >= 0 ? took : null,
      tokens,
      costUsd: cost_usd,
      models: [...models.values()],
      agents,
      calls: (steps.get(key) ?? []).map(({ sessionId, runStartedAt, agentId, ...calls }) => ({
        ...calls,
        agentType: agentId === null ? null : (typeOf.get(agentId) ?? UNTYPED),
      })),
    };
  });
}

type Filter = 'day' | 'account' | 'work' | 'repo' | 'model' | 'agent_type' | 'tool';

/** Whether a run is in the slice, every filter but the `skip`ped ones applied. */
function matches(run: InsightRun, query: RunInsightsQuery, skip: Filter[] = []): boolean {
  const on = (filter: Filter, value: string | undefined): value is string =>
    value !== undefined && !skip.includes(filter);
  if (on('day', query.day) && run.day !== query.day) return false;
  if (on('account', query.account) && run.accountId !== (query.account === 'none' ? null : query.account)) return false;
  if (on('work', query.work) && run.work !== query.work) return false;
  if (on('repo', query.repo) && repoKeyOf(run) !== query.repo) return false;
  if (on('model', query.model) && !run.models.some((one) => one.model === query.model)) return false;
  if (
    on('agent_type', query.agent_type) &&
    !run.agents.some((one) => isSubagent(one) && typeOf(one) === query.agent_type)
  )
    return false;
  if (on('tool', query.tool)) {
    const by = query.tool_agent === MAIN_AGENT_FILTER ? null : query.tool_agent;
    const made = run.calls.some(
      (one) => one.tool === query.tool && (query.tool_agent === undefined || one.agentType === by),
    );
    if (!made) return false;
  }
  return true;
}

const isSubagent = (agent: RunAgent) => agent.agent_id !== null;
const typeOf = (agent: RunAgent) => agent.type ?? UNTYPED;
const repoKeyOf = (run: InsightRun) => (!run.sessionExists ? 'deleted' : (run.repoId ?? 'none'));

/** How the runs ended and what they used. */
function totalsOf(runs: InsightRun[]) {
  const totals = { runs: runs.length, done: 0, failed: 0, stopped: 0, tokens: 0, cost_usd: 0, subagents: 0 };
  for (const run of runs) {
    if (run.outcome === RunOutcome.Done) totals.done += 1;
    else if (run.outcome !== null && FAILED.has(run.outcome)) totals.failed += 1;
    else if (run.outcome !== null && STOPPED.has(run.outcome)) totals.stopped += 1;
    totals.tokens += run.tokens;
    totals.cost_usd += run.costUsd;
    totals.subagents += run.agents.filter(isSubagent).length;
  }
  return totals;
}

const timesOf = (runs: InsightRun[]) => runs.map((run) => run.tookMs).filter((ms): ms is number => ms !== null);

/** The Usage history's counts, tokens and cost of a range, of one account when `account` is set. */
function historyOf(
  history: { usage: UsageDay[]; runs: RunDay[] },
  range: { from: string; to: string },
  account: string | undefined,
) {
  const kept = account === undefined ? undefined : account === 'none' ? '' : account;
  const keep = (row: { day: string; accountId: string }) =>
    row.day >= range.from && row.day <= range.to && (kept === undefined || row.accountId === kept);
  return { usage: history.usage.filter(keep), runs: history.runs.filter(keep) };
}

/**
 * Insights: what the runs that ended in a range add up to, narrowed by the query's filters, and what their agents did.
 * Pure: the service reads the rows. With no filter but the account, counts, tokens and cost come from the Usage history,
 * kept forever; with any other, from the run detail, kept 90 days. Each split ignores its own filter.
 */
export function runInsightsOf(input: {
  query: RunInsightsQuery;
  now: Date;
  /** The Usage history of the range and the one before it. */
  history: { usage: UsageDay[]; runs: RunDay[] };
  /** The run detail of the range and the one before it. */
  runs: InsightRun[];
}): RunInsightsReport {
  const { query, now } = input;
  const { from, to } = rangeDays(query.range, now);
  const dates = eachDay(from, to);
  const before = { from: daysBefore(from, dates.length), to: daysBefore(from, 1) };
  const fromDetail = [query.day, query.work, query.repo, query.model, query.agent_type, query.tool].some(
    (value) => value !== undefined,
  );
  const inRange = input.runs.filter((run) => run.day >= from && run.day <= to);
  const inBefore = input.runs.filter((run) => run.day >= before.from && run.day <= before.to);
  const slice = (skip: Filter[] = []) => inRange.filter((run) => matches(run, query, skip));
  const runs = slice();
  const history = historyOf(input.history, { from, to }, query.account);

  // Counts, tokens and cost.
  const days = new Map(
    dates.map((date) => [
      date,
      { date, done: 0, failed: 0, stopped: 0, other: 0, tokens: 0, cost_usd: 0, median_ms: null as number | null },
    ]),
  );
  const totals = { runs: 0, done: 0, failed: 0, stopped: 0, tokens: 0, cost_usd: 0, subagents: 0 };
  let byModel = new Map<string, { tokens: number; cost_usd: number }>();
  const addModel = (model: string, tokens: number, cost: number) => {
    const had = byModel.get(model) ?? { tokens: 0, cost_usd: 0 };
    byModel.set(model, { tokens: had.tokens + tokens, cost_usd: had.cost_usd + cost });
  };
  if (fromDetail) {
    Object.assign(totals, totalsOf(runs));
    for (const run of slice(['day'])) {
      const day = days.get(run.day);
      if (!day) continue;
      const one = totalsOf([run]);
      day.done += one.done;
      day.failed += one.failed;
      day.stopped += one.stopped;
      day.other += one.runs - one.done - one.failed - one.stopped;
      day.tokens += one.tokens;
      day.cost_usd += one.cost_usd;
    }
    for (const run of slice(['model'])) for (const one of run.models) addModel(one.model, one.tokens, one.cost_usd);
  } else {
    for (const row of history.runs) {
      const day = days.get(row.day);
      totals.runs += row.runs;
      totals.subagents += row.subagents;
      const part =
        row.outcome === RunOutcome.Done
          ? 'done'
          : FAILED.has(row.outcome)
            ? 'failed'
            : STOPPED.has(row.outcome)
              ? 'stopped'
              : 'other';
      if (part !== 'other') totals[part] += row.runs;
      if (day) day[part] += row.runs;
    }
    for (const row of history.usage) {
      totals.tokens += row.tokens;
      totals.cost_usd += row.costUsd;
      const day = days.get(row.day);
      if (day) {
        day.tokens += row.tokens;
        day.cost_usd += row.costUsd;
      }
      // Agent counts sit on rows of no model, and have no tokens.
      if (row.tokens > 0 || row.costUsd > 0) addModel(row.model, row.tokens, row.costUsd);
    }
  }
  byModel = new Map([...byModel].filter(([, one]) => one.tokens > 0 || one.cost_usd > 0));

  // Run time, always from the run detail.
  const timed = timesOf(runs);
  const { median, p90 } = spread(timed);
  const perDay = new Map<string, number[]>();
  for (const run of slice(['day'])) {
    if (run.tookMs !== null) perDay.set(run.day, [...(perDay.get(run.day) ?? []), run.tookMs]);
  }
  for (const [date, values] of perDay) {
    const day = days.get(date);
    if (day) day.median_ms = spread(values).median;
  }

  // The range before: every filter but the day.
  const earlier = inBefore.filter((run) => matches(run, query, ['day']));
  const previous = fromDetail
    ? (() => {
        const one = totalsOf(earlier);
        return { ...one, success_rate: rateOf(one.done, one.failed) };
      })()
    : (() => {
        const past = historyOf(input.history, before, query.account);
        const one = { runs: 0, done: 0, failed: 0, tokens: 0, cost_usd: 0 };
        for (const row of past.runs) {
          one.runs += row.runs;
          if (row.outcome === RunOutcome.Done) one.done += row.runs;
          else if (FAILED.has(row.outcome)) one.failed += row.runs;
        }
        for (const row of past.usage) {
          one.tokens += row.tokens;
          one.cost_usd += row.costUsd;
        }
        return { ...one, success_rate: rateOf(one.done, one.failed) };
      })();

  return {
    range: query.range,
    from,
    to,
    totals: {
      ...totals,
      success_rate: rateOf(totals.done, totals.failed),
      timed_runs: timed.length,
      median_ms: median,
      p90_ms: p90,
    },
    from_detail: fromDetail,
    days: [...days.values()],
    previous: {
      ...before,
      runs: previous.runs,
      done: previous.done,
      failed: previous.failed,
      success_rate: previous.success_rate,
      tokens: previous.tokens,
      cost_usd: previous.cost_usd,
      median_ms: spread(timesOf(earlier)).median,
    },
    by_model: [...byModel].map(([model, one]) => ({ model, ...one })),
    by_repo: byRepoOf(slice(['repo'])),
    by_work: byWorkOf(slice(['work'])),
    agents: agentsOfSlice(
      slice(['agent_type']),
      inBefore.filter((run) => matches(run, query, ['day', 'agent_type'])),
      dates,
    ),
    tool_agents: toolAgentsOf(slice(['tool'])),
    run_costs: runCostsOf(runs),
    latest_failures: latestFailuresOf(runs),
    top_runs: [...runs]
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, TOP_RUNS)
      .map((run) => ({
        session_id: run.sessionId,
        run_started_at: run.runStartedAt,
        title: run.title,
        session_exists: run.sessionExists,
        work: run.work,
        repo_name: run.repoName,
        model:
          [...run.models].filter((one) => one.model !== '').sort((a, b) => b.cost_usd - a.cost_usd)[0]?.model ?? null,
        outcome: run.outcome,
        finished_at: run.finishedAt,
        took_ms: run.tookMs,
        tokens: run.tokens,
        cost_usd: run.costUsd,
        agents: run.agents,
      })),
  };
}

/** Runs, failures, tokens and cost per Repo: each run goes to the Repo of its Session today. */
function byRepoOf(runs: InsightRun[]): RunInsightsReport['by_repo'] {
  const groups = new Map<string, RunInsightsReport['by_repo'][number]>();
  for (const run of runs) {
    const key = repoKeyOf(run);
    const group = groups.get(key) ?? {
      repo_id: run.sessionExists ? run.repoId : null,
      repo_name: run.sessionExists ? run.repoName : null,
      session_exists: run.sessionExists,
      runs: 0,
      failed: 0,
      tokens: 0,
      cost_usd: 0,
    };
    const one = totalsOf([run]);
    group.runs += 1;
    group.failed += one.failed;
    group.tokens += one.tokens;
    group.cost_usd += one.cost_usd;
    groups.set(key, group);
  }
  return [...groups.values()];
}

function byWorkOf(runs: InsightRun[]): RunInsightsReport['by_work'] {
  const groups = new Map<string, RunInsightsReport['by_work'][number]>();
  for (const run of runs) {
    const one = totalsOf([run]);
    const group = groups.get(run.work) ?? { work: run.work, runs: 0, failed: 0, tokens: 0, cost_usd: 0, subagents: 0 };
    group.runs += 1;
    group.failed += one.failed;
    group.tokens += one.tokens;
    group.cost_usd += one.cost_usd;
    group.subagents += one.subagents;
    groups.set(run.work, group);
  }
  return [...groups.values()].sort((a, b) => b.cost_usd - a.cost_usd);
}

/** The main agent and each subagent type: how many ran, failed and took, what they cost, day by day. */
function agentsOfSlice(runs: InsightRun[], earlier: InsightRun[], dates: string[]): RunInsightsReport['agents'] {
  type Row = RunInsightsReport['agents'][number] & {
    timed: number[];
    perDay: Map<string, { agents: number; failed: number }>;
  };
  const rows = new Map<string | null, Row>();
  const rowOf = (type: string | null) => {
    const had = rows.get(type);
    if (had) return had;
    const row: Row = {
      type,
      agents: 0,
      failed: 0,
      avg_ms: null,
      tokens: 0,
      cost_usd: 0,
      days: [],
      previous_agents: 0,
      previous_failed: 0,
      timed: [],
      perDay: new Map(),
    };
    rows.set(type, row);
    return row;
  };
  const keyOfAgent = (agent: RunAgent) => (isSubagent(agent) ? typeOf(agent) : null);
  for (const run of runs) {
    for (const agent of run.agents) {
      const row = rowOf(keyOfAgent(agent));
      const failed = agent.status === SubagentStatus.Failed ? 1 : 0;
      row.agents += 1;
      row.failed += failed;
      row.tokens += agent.tokens;
      row.cost_usd += agent.cost_usd;
      if (agent.started_at && agent.finished_at) {
        row.timed.push(Date.parse(agent.finished_at) - Date.parse(agent.started_at));
      }
      const day = row.perDay.get(run.day) ?? { agents: 0, failed: 0 };
      row.perDay.set(run.day, { agents: day.agents + 1, failed: day.failed + failed });
    }
  }
  for (const run of earlier) {
    for (const agent of run.agents) {
      const row = rows.get(keyOfAgent(agent));
      if (!row) continue;
      row.previous_agents += 1;
      row.previous_failed += agent.status === SubagentStatus.Failed ? 1 : 0;
    }
  }
  return [...rows.values()]
    .map(({ timed, perDay, ...row }) => ({
      ...row,
      avg_ms: timed.length === 0 ? null : Math.round(timed.reduce((sum, ms) => sum + ms, 0) / timed.length),
      days: dates.map((date) => ({ date, ...(perDay.get(date) ?? { agents: 0, failed: 0 }) })),
    }))
    .sort((a, b) => b.cost_usd - a.cost_usd);
}

function toolAgentsOf(runs: InsightRun[]): RunInsightsReport['tool_agents'] {
  const cells = new Map<string, ToolCalls>();
  for (const run of runs) {
    for (const call of run.calls) {
      const key = `${call.tool}\u0000${call.agentType ?? MAIN_AGENT}`;
      const had = cells.get(key) ?? { ...call, calls: 0, failed: 0, ms: 0, waitedCalls: 0, waitedMs: 0 };
      had.calls += call.calls;
      had.failed += call.failed;
      had.ms += call.ms;
      had.waitedCalls += call.waitedCalls;
      had.waitedMs += call.waitedMs;
      cells.set(key, had);
    }
  }
  return [...cells.values()]
    .map((cell) => ({
      tool: cell.tool,
      agent_type: cell.agentType,
      calls: cell.calls,
      failed: cell.failed,
      total_ms: Math.round(cell.ms),
      waited_calls: cell.waitedCalls,
      avg_wait_ms: cell.waitedCalls === 0 ? null : Math.round(cell.waitedMs / cell.waitedCalls),
    }))
    .sort((a, b) => b.calls - a.calls);
}

function runCostsOf(runs: InsightRun[]): RunInsightsReport['run_costs'] {
  const newest = [...runs].sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  return {
    runs: newest.slice(0, RUN_COSTS_LIMIT).map((run) => ({
      session_id: run.sessionId,
      run_started_at: run.runStartedAt,
      title: run.title,
      outcome: run.outcome,
      cost_usd: run.costUsd,
      took_ms: run.tookMs,
      subagents: run.agents.filter(isSubagent).length,
      work: run.work,
      repo_name: run.repoName,
    })),
    left_out: Math.max(0, newest.length - RUN_COSTS_LIMIT),
  };
}

function latestFailuresOf(runs: InsightRun[]): RunInsightsReport['latest_failures'] {
  return runs
    .flatMap((run) =>
      run.outcome !== null && FAILED.has(run.outcome) && run.failureClass !== null
        ? [{ run, failureClass: run.failureClass }]
        : [],
    )
    .sort((a, b) => b.run.finishedAt.localeCompare(a.run.finishedAt))
    .slice(0, LATEST_FAILURES)
    .map(({ run, failureClass }) => {
      const agent = run.agents.find((one) => isSubagent(one) && one.agent_id === run.failedAgentId);
      return {
        session_id: run.sessionId,
        session_title: run.title,
        session_exists: run.sessionExists,
        at: run.finishedAt,
        failure_class: failureClass,
        message: run.message,
        failed_tool: run.failedTool,
        agent_type: run.failedAgentId === null ? null : agent ? typeOf(agent) : UNTYPED,
        agent_id: run.failedAgentId,
        repo_name: run.repoName,
      };
    });
}

/** Reads the Usage history and run detail of a range and the one before it for `runInsightsOf`. Reads only. */
@Injectable()
export class RunAnalytics {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(RunStepsLog) private readonly log: RunStepsLog,
  ) {}

  read(query: RunInsightsQuery, now = new Date()): RunInsightsReport {
    const { from, to } = rangeDays(query.range, now);
    if (query.day !== undefined && (query.day < from || query.day > to)) {
      throw validationFailed(`invalid query: day ${query.day} is outside ${from}..${to}`);
    }
    const first = daysBefore(from, eachDay(from, to).length);
    // A day wider at the start, so the machine's days decide, not the UTC ones; a run may start a day before it ends.
    const since = new Date(midnightOf(first).getTime() - DAY_MS).toISOString();
    const startedSince = new Date(midnightOf(first).getTime() - 2 * DAY_MS).toISOString();
    const db = this.store.db;
    this.log.flush();
    const history = {
      usage: db
        .select()
        .from(usageDaily)
        .where(and(gte(usageDaily.day, first), lte(usageDaily.day, to)))
        .all(),
      runs: db
        .select()
        .from(runDaily)
        .where(and(gte(runDaily.day, first), lte(runDaily.day, to)))
        .all(),
    };
    const usage = this.log.usageRowsSince(since);
    const outcomes = db.select().from(runOutcomes).where(gte(runOutcomes.endedAt, since)).all();
    const ids = [...new Set([...usage, ...outcomes].map((row) => row.sessionId))];
    const live =
      ids.length === 0
        ? []
        : db
            .select({ id: sessions.id, title: sessions.title, kind: sessions.kind, repoId: sessions.repoId })
            .from(sessions)
            .where(inArray(sessions.id, ids))
            .all();
    const repoIds = [...new Set(live.map((row) => row.repoId).filter((id): id is string => id !== null))];
    const names =
      repoIds.length === 0
        ? []
        : db.select({ id: repos.id, name: repos.name }).from(repos).where(inArray(repos.id, repoIds)).all();
    const steps = db
      .select({
        sessionId: runSteps.sessionId,
        runStartedAt: runSteps.runStartedAt,
        agentId: runSteps.agentId,
        tool: runSteps.tool,
        calls: sql<number>`count(*)`,
        failed: sql<number>`sum(case when ${runSteps.ok} = 0 and coalesce(${runSteps.error}, '') not in (${sql.join(
          CUT_OFF.map((reason) => sql`${reason}`),
          sql`, `,
        )}) then 1 else 0 end)`,
        ms: sql<number>`sum(case when ${runSteps.finishedAt} is not null then max(0, (julianday(${runSteps.finishedAt}) - julianday(${runSteps.startedAt})) * 86400000 - ${runSteps.waitedMs}) else 0 end)`,
        waitedCalls: sql<number>`sum(case when ${runSteps.waitedMs} > 0 then 1 else 0 end)`,
        waitedMs: sql<number>`sum(${runSteps.waitedMs})`,
      })
      .from(runSteps)
      .where(gte(runSteps.startedAt, startedSince))
      .groupBy(runSteps.sessionId, runSteps.runStartedAt, runSteps.agentId, runSteps.tool)
      .all()
      .map((row) => ({
        ...row,
        calls: Number(row.calls),
        failed: Number(row.failed),
        ms: Number(row.ms),
        waitedCalls: Number(row.waitedCalls),
        waitedMs: Number(row.waitedMs),
      }));
    const runs = insightRunsOf({
      usage,
      outcomes,
      agents: this.log.agentsSince(startedSince),
      steps,
      sessions: new Map(live.map(({ id, ...facts }) => [id, facts])),
      repoNames: new Map(names.map((row) => [row.id, row.name])),
    });
    return runInsightsOf({ query, now, history, runs });
  }
}
