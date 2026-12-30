import {
  FailureClass,
  type RunInsightsQuery,
  RunOutcome,
  runInsightsQuerySchema,
  SubagentStatus,
  UsageRange,
} from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { accountUsageOf } from '../src/agent/account-usage';
import type { UsageLine } from '../src/agent/pricing';
import { insightRunsOf, type RunDetail, runInsightsOf } from '../src/agent/run-analytics';
import type { AgentRow } from '../src/agent/run-rows';
import type { UsageRow } from '../src/agent/run-steps';
import { rollupOf } from '../src/agent/usage-history';

const now = new Date(2026, 10, 6, 15, 0, 0);
/** An instant on a day of November 2026, or of October with `month` 9. */
const at = (day: number, hour = 10, month = 10) => new Date(2026, month, day, hour, 0, 0).toISOString();

const line = (agent: string | null, input: number, model = 'claude-sonnet-5-5'): UsageLine => ({
  agent_id: agent,
  model,
  input,
  output: 100,
  cache_read: 0,
  cache_write: 0,
});

const usage = (
  id: string,
  account: string | null,
  day: number,
  lines: UsageLine[] | null,
  purpose: string | null,
  month = 10,
): UsageRow => ({
  sessionId: id,
  accountId: account,
  purpose,
  runStartedAt: at(day, 9, month),
  finishedAt: at(day, 10, month),
  costUsd: 99,
  tokens: 777,
  lines,
});

const outcome = (
  id: string,
  day: number,
  result: RunOutcome,
  extra: Partial<RunDetail['outcomes'][number]> = {},
  month = 10,
): RunDetail['outcomes'][number] => ({
  id: `o-${id}`,
  sessionId: id,
  sessionTitle: `Title of ${id}`,
  sessionKind: 'repo',
  runStartedAt: at(day, 9, month),
  endedAt: at(day, 10, month),
  accountId: null,
  purpose: 'chat',
  outcome: result,
  failureClass: null,
  message: null,
  code: null,
  retryable: null,
  resetsAt: null,
  failedTool: null,
  failedAgentId: null,
  ...extra,
});

const task = (
  id: string,
  session: string,
  day: number,
  type: string,
  status: SubagentStatus,
  seconds: number,
  parent: string | null = null,
  month = 10,
): AgentRow => ({
  id: `r-${id}`,
  sessionId: session,
  runStartedAt: at(day, 9, month),
  taskId: id,
  parentId: parent,
  type,
  description: `Task ${id}`,
  status,
  startedAt: at(day, 9, month),
  finishedAt: new Date(Date.parse(at(day, 9, month)) + seconds * 1000).toISOString(),
  error: null,
  toolUseId: null,
});

const step = (
  session: string,
  day: number,
  agentId: string | null,
  tool: string,
  calls: number,
  failed: number,
): RunDetail['steps'][number] => ({
  sessionId: session,
  runStartedAt: at(day, 9),
  agentId,
  tool,
  calls,
  failed,
  ms: calls * 1000,
  waitedCalls: 0,
  waitedMs: 0,
});

// s1: a fix in apis with an Explore subagent and a fork it started that failed. s2: a chat in web that failed on Bash.
// s3: a run from before purposes, kept without raw counts, whose Session was deleted since. s4: a fix the week before.
const detail: RunDetail = {
  usage: [
    usage('s1', 'a1', 6, [line(null, 5000), line('t1', 2000, 'claude-haiku-5-5')], 'fix'),
    usage('s2', 'a2', 5, [line(null, 1000, 'claude-opus-5-5')], 'chat'),
    usage('s3', null, 6, null, null),
    usage('s4', 'a1', 28, [line(null, 300)], 'fix', 9),
  ],
  outcomes: [
    outcome('s1', 6, RunOutcome.Done),
    outcome('s2', 5, RunOutcome.Failed, {
      failureClass: FailureClass.ToolError,
      message: 'exit 1',
      failedTool: 'Bash',
    }),
    outcome('s3', 6, RunOutcome.Stopped, { sessionTitle: 'Old run', sessionKind: 'pr_review' }),
    outcome('s4', 28, RunOutcome.Done, {}, 9),
  ],
  agents: [
    task('t1', 's1', 6, 'Explore', SubagentStatus.Done, 30),
    task('t2', 's1', 6, 'fork', SubagentStatus.Failed, 60, 't1'),
    task('t9', 's4', 28, 'fork', SubagentStatus.Failed, 10, null, 9),
  ],
  steps: [step('s1', 6, null, 'Read', 3, 0), step('s1', 6, 't2', 'Bash', 2, 1), step('s2', 5, null, 'Bash', 1, 1)],
  sessions: new Map([
    ['s1', { title: 'Fix cart', kind: 'repo', repoId: 'r1' }],
    ['s2', { title: 'Ask about web', kind: 'chat', repoId: 'r2' }],
    ['s4', { title: 'Fix cart again', kind: 'repo', repoId: 'r1' }],
  ]),
  repoNames: new Map([
    ['r1', 'apis'],
    ['r2', 'web'],
  ]),
};
const runs = insightRunsOf(detail);

/** The Usage history the runs add, written as each ends. */
const history = (() => {
  const rollups = detail.usage.map((row) =>
    rollupOf({
      usage: row,
      agents: detail.agents.filter((one) => one.sessionId === row.sessionId),
      kind: detail.sessions.get(row.sessionId)?.kind ?? 'pr_review',
      outcome: detail.outcomes.find((one) => one.sessionId === row.sessionId)?.outcome ?? 'done',
    }),
  );
  return { usage: rollups.flatMap((one) => one.usage), runs: rollups.map((one) => one.run) };
})();

const insights = (filters: Partial<RunInsightsQuery> = {}) =>
  runInsightsOf({ query: { range: UsageRange.Week, ...filters }, now, history, runs });
const ids = (report: ReturnType<typeof insights>) => report.run_costs.runs.map((one) => one.session_id).sort();

describe('the run detail Insights reads', () => {
  it('joins each run’s usage, outcome, Session, agents and tool calls', () => {
    const fix = runs.find((one) => one.sessionId === 's1');
    expect(fix).toMatchObject({
      work: 'fix',
      repoName: 'apis',
      sessionExists: true,
      outcome: 'done',
      day: '2026-11-06',
    });
    expect(fix?.models.map((one) => one.model).sort()).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(fix?.agents.map((one) => [one.agent_id, one.parent_id, one.type, one.status])).toEqual([
      [null, null, null, null],
      ['t1', null, 'Explore', 'done'],
      ['t2', 't1', 'fork', 'failed'],
    ]);
    expect(fix?.agents.find((one) => one.agent_id === 't2')?.tokens).toBe(0);
    expect(fix?.calls.map((one) => [one.tool, one.agentType, one.calls, one.failed])).toEqual([
      ['Read', null, 3, 0],
      ['Bash', 'fork', 2, 1],
    ]);
    // Kept without raw counts, its Session gone: one main agent at the reported cost, titled and typed by its outcome.
    expect(runs.find((one) => one.sessionId === 's3')).toMatchObject({
      title: 'Old run',
      sessionExists: false,
      work: 'kind:pr_review',
      models: [{ model: '', tokens: 777, cost_usd: 99 }],
      agents: [expect.objectContaining({ agent_id: null, tokens: 777, cost_usd: 99 })],
    });
  });
});

describe('Insights, filtered', () => {
  it('narrows every figure and list to the runs each filter keeps', () => {
    const cases: [Partial<RunInsightsQuery>, string[]][] = [
      [{}, ['s1', 's2', 's3']],
      [{ day: '2026-11-05' }, ['s2']],
      [{ account: 'none' }, ['s3']],
      [{ work: 'fix' }, ['s1']],
      [{ repo: 'r2' }, ['s2']],
      [{ repo: 'deleted' }, ['s3']],
      [{ model: 'claude-opus-5-5' }, ['s2']],
      [{ agent_type: 'fork' }, ['s1']],
      [{ tool: 'Bash' }, ['s1', 's2']],
      [{ tool: 'Bash', tool_agent: 'main' }, ['s2']],
      [{ tool: 'Bash', tool_agent: 'fork' }, ['s1']],
      [{ work: 'fix', model: 'claude-opus-5-5' }, []],
    ];
    for (const [filters, kept] of cases) {
      const report = insights(filters);
      expect(ids(report), JSON.stringify(filters)).toEqual(kept);
      expect(report.totals.runs, JSON.stringify(filters)).toBe(kept.length);
    }
    expect(insights({ work: 'fix' }).totals).toMatchObject({ done: 1, failed: 0, subagents: 2 });
    expect(insights({ repo: 'r2' }).totals).toMatchObject({ done: 0, failed: 1, success_rate: 0 });
  });

  it('leaves each split’s own filter out of it, so the rest still shows beside the pick', () => {
    expect(
      insights({ agent_type: 'fork' })
        .agents.map((one) => one.type)
        .sort(),
    ).toEqual(['Explore', 'fork', null].sort());
    expect(
      insights({ work: 'fix' })
        .by_work.map((one) => one.work)
        .sort(),
    ).toEqual(['chat', 'fix', 'kind:pr_review']);
    expect(insights({ repo: 'r1' }).by_repo).toHaveLength(3);
    expect(
      insights({ model: 'claude-opus-5-5' })
        .by_model.map((one) => one.model)
        .sort(),
    ).toEqual(['', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(insights({ tool: 'Bash', tool_agent: 'fork' }).tool_agents.map((one) => [one.tool, one.agent_type])).toEqual(
      [
        ['Read', null],
        ['Bash', 'fork'],
        ['Bash', null],
      ],
    );
    const day = insights({ day: '2026-11-05' });
    expect(day.days.filter((one) => one.done + one.failed + one.stopped > 0).map((one) => one.date)).toEqual([
      '2026-11-05',
      '2026-11-06',
    ]);
    // A split still narrows by every other filter: only apis ran a fork.
    expect(insights({ repo: 'r2', agent_type: 'fork' }).by_repo.map((one) => one.repo_name)).toEqual(['apis']);
  });

  it('reads counts, tokens and cost from the Usage history when no filter but the account is set', () => {
    for (const account of [undefined, 'a1', 'none']) {
      const report = insights(account === undefined ? {} : { account });
      const usageOf = accountUsageOf({
        history,
        accounts: [],
        query: { range: UsageRange.Week, ...(account === undefined ? {} : { account }) },
        now,
      });
      expect(report.from_detail).toBe(false);
      expect(report.totals.runs).toBe(usageOf.totals.runs);
      expect(report.totals.cost_usd).toBeCloseTo(usageOf.totals.cost_usd, 8);
      expect(report.totals.tokens).toBe(usageOf.totals.total_tokens);
    }
    expect(insights({ work: 'fix' }).from_detail).toBe(true);
    // The week before held one fix on a1.
    expect(insights({ account: 'a1' }).previous).toMatchObject({ runs: 1, done: 1 });
    expect(insights({ work: 'fix' }).previous).toMatchObject({ runs: 1, done: 1 });
    expect(insights({ work: 'chat' }).previous).toMatchObject({ runs: 0 });
  });
});

describe('what the agents did', () => {
  it('scores each subagent type day by day against the range before', () => {
    const report = insights();
    const fork = report.agents.find((one) => one.type === 'fork');
    expect(fork).toMatchObject({ agents: 1, failed: 1, avg_ms: 60_000, previous_agents: 1, previous_failed: 1 });
    expect(fork?.days).toHaveLength(7);
    expect(fork?.days.at(-1)).toEqual({ date: '2026-11-06', agents: 1, failed: 1 });
    expect(report.agents.find((one) => one.type === null)).toMatchObject({ agents: 3, failed: 0 });
    const sum = report.agents.reduce((total, one) => total + one.cost_usd, 0);
    expect(sum).toBeCloseTo(
      report.run_costs.runs.reduce((total, one) => total + one.cost_usd, 0),
      8,
    );
  });

  it('lists the costliest runs with their agents, the newest failures, and every run’s cost', () => {
    const report = insights();
    expect(report.top_runs.map((one) => one.session_id)).toEqual(['s3', 's1', 's2']);
    expect(report.top_runs.find((one) => one.session_id === 's1')).toMatchObject({
      title: 'Fix cart',
      repo_name: 'apis',
      model: 'claude-sonnet-5-5',
      outcome: 'done',
    });
    expect(report.top_runs.find((one) => one.session_id === 's3')?.model).toBeNull();
    expect(report.latest_failures).toEqual([
      expect.objectContaining({
        session_id: 's2',
        session_title: 'Ask about web',
        failure_class: FailureClass.ToolError,
        failed_tool: 'Bash',
        agent_type: null,
        repo_name: 'web',
      }),
    ]);
    expect(report.run_costs.runs.map((one) => one.session_id)).toEqual(['s1', 's3', 's2']);
    expect(report.run_costs.left_out).toBe(0);
    expect(report.tool_agents.find((one) => one.tool === 'Bash' && one.agent_type === 'fork')).toMatchObject({
      calls: 2,
      failed: 1,
      total_ms: 2000,
    });
  });
});

describe('the Insights query', () => {
  it('takes a tool’s agent only with the tool, and work only of a kind it knows', () => {
    const parse = (query: Record<string, string>) => runInsightsQuerySchema.safeParse(query).success;
    expect(parse({ tool: 'Bash', tool_agent: 'main' })).toBe(true);
    expect(parse({ tool_agent: 'main' })).toBe(false);
    expect(parse({ work: 'fix' })).toBe(true);
    expect(parse({ work: 'kind:pr_review' })).toBe(true);
    expect(parse({ work: 'nonsense' })).toBe(false);
    expect(parse({ day: '6 Nov' })).toBe(false);
  });
});
