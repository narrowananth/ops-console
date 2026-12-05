import type { AccountUsageReport, AgentUsage, RunUsage, SubagentStatus, TokenCounts } from '@ops-console/shared';
import { addTokens, costOf, noTokens, sumTokens, type UsageLine } from './pricing';
import type { AgentRow, UsageRow } from './run-steps';

const tokensOf = (line: TokenCounts): TokenCounts => ({
  input: line.input,
  output: line.output,
  cache_read: line.cache_read,
  cache_write: line.cache_write,
});

/**
 * What a run used, from the raw token counts of its lines, each priced on its own model. `total` is main plus every
 * subagent, added once, so the three never disagree. Null when the run was kept without raw counts.
 */
export function runUsageOf(row: UsageRow): RunUsage | null {
  if (row.lines === null) return null;
  return usageOfLines(row.lines, row.costUsd);
}

export function usageOfLines(lines: UsageLine[], reportedCostUsd: number | null): RunUsage {
  const agents = new Map<string | null, AgentUsage>();
  for (const line of lines) {
    const had = agents.get(line.agent_id) ?? { agent_id: line.agent_id, tokens: noTokens(), cost_usd: 0 };
    agents.set(line.agent_id, {
      agent_id: line.agent_id,
      tokens: addTokens(had.tokens, tokensOf(line)),
      cost_usd: had.cost_usd + costOf(line, line.model),
    });
  }
  const sum = (picks: AgentUsage[]) => ({
    tokens: picks.reduce((total, one) => addTokens(total, one.tokens), noTokens()),
    cost_usd: picks.reduce((total, one) => total + one.cost_usd, 0),
  });
  const by_agent = [...agents.values()];
  const main = sum(by_agent.filter((one) => one.agent_id === null));
  const subagents = sum(by_agent.filter((one) => one.agent_id !== null));
  return {
    total: { tokens: addTokens(main.tokens, subagents.tokens), cost_usd: main.cost_usd + subagents.cost_usd },
    main,
    subagents,
    by_agent,
    reported_cost_usd: reportedCostUsd,
    models: [...new Set(lines.map((line) => line.model))],
  };
}

/** The cost and every token of a run, as the lists print them: from the raw counts when kept, else as the SDK said. */
export function costAndTokens(row: UsageRow): { cost_usd: number; tokens: number } {
  const usage = runUsageOf(row);
  return usage
    ? { cost_usd: usage.total.cost_usd, tokens: sumTokens(usage.total.tokens) }
    : { cost_usd: row.costUsd, tokens: row.tokens };
}

/** What runs add up to: the page header's day total, through the same pricing as each run. */
export function totalOf(rows: UsageRow[]): { cost_usd: number; tokens: number; runs: number } {
  let cost = 0;
  let tokens = 0;
  for (const row of rows) {
    const one = costAndTokens(row);
    cost += one.cost_usd;
    tokens += one.tokens;
  }
  return { cost_usd: cost, tokens, runs: rows.length };
}

type AgentFacts = AccountUsageReport['runs'][number]['agents'][number];

/**
 * One run's agents: the main agent, and each subagent the run started, from the subagent rows kept for the run and the
 * raw usage lines. A subagent that used no tokens still counts. A run kept without raw counts is one main agent.
 */
export function agentsOf(row: UsageRow, started: AgentRow[] = []): AgentFacts[] {
  const none = { parent_id: null, status: null, started_at: null, finished_at: null };
  if (row.lines === null && started.length === 0) {
    const one = costAndTokens(row);
    return [{ agent_id: null, ...none, type: null, description: null, tokens: one.tokens, cost_usd: one.cost_usd }];
  }
  const agents = new Map<string | null, AgentFacts>();
  const main: AgentFacts = { agent_id: null, ...none, type: null, description: null, tokens: 0, cost_usd: 0 };
  agents.set(null, main);
  for (const task of started) {
    agents.set(task.taskId, {
      agent_id: task.taskId,
      parent_id: task.parentId,
      type: task.type,
      description: task.description,
      status: task.status as SubagentStatus,
      started_at: task.startedAt,
      finished_at: task.finishedAt,
      tokens: 0,
      cost_usd: 0,
    });
  }
  for (const line of (row.lines ?? []) as UsageLine[]) {
    const had = agents.get(line.agent_id) ?? {
      agent_id: line.agent_id,
      ...none,
      type: line.agent_type ?? null,
      description: line.agent_description ?? null,
      tokens: 0,
      cost_usd: 0,
    };
    had.type ??= line.agent_type ?? null;
    had.description ??= line.agent_description ?? null;
    had.tokens += sumTokens(line);
    had.cost_usd += costOf(line, line.model);
    agents.set(line.agent_id, had);
  }
  if (row.lines === null) {
    const one = costAndTokens(row);
    main.tokens = one.tokens;
    main.cost_usd = one.cost_usd;
  }
  return [...agents.values()];
}
