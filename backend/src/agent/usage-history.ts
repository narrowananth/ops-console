import { SubagentStatus } from '@ops-console/shared';
import { sql } from 'drizzle-orm';
import { runDaily, usageDaily } from '../db/schema';
import type { Tx } from '../db/store';
import { costOf, PRICE_VERSION, sumTokens } from './pricing';
import type { AgentRow } from './run-rows';
import type { UsageRow } from './run-steps';
import { agentsOf } from './run-usage';

/** The `agent_type` of the main agent in the Usage history. */
export const MAIN_AGENT = '';
/** The `agent_type` of a subagent whose type was not kept. */
const UNTYPED_AGENT = '?';

/** The machine's local day of an instant, `YYYY-MM-DD`. */
export function localDay(at: Date): string {
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${at.getFullYear()}-${month}-${day}`;
}

/** Midnight of a local day, `YYYY-MM-DD`, on the machine's clock. */
export function midnightOf(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1);
}

export type UsageDay = typeof usageDaily.$inferSelect;
export type RunDay = typeof runDaily.$inferSelect;

/**
 * What one ended run adds to the Usage history: its tokens and cost per model and agent type, priced now, its agents per
 * type, and the run itself. The day is the local day its usage was last saved, as the run's usage row says.
 */
export function rollupOf(input: { usage: UsageRow; agents: AgentRow[]; kind: string; outcome: string }): {
  usage: UsageDay[];
  run: RunDay;
} {
  const { usage, kind } = input;
  const dims = {
    day: localDay(new Date(usage.finishedAt)),
    accountId: usage.accountId ?? '',
    purpose: usage.purpose ?? '',
    sessionKind: kind,
    priceVersion: PRICE_VERSION,
  };
  const rows = new Map<string, UsageDay>();
  const rowOf = (model: string, agentType: string): UsageDay => {
    const key = `${model}\u0000${agentType}`;
    const had = rows.get(key);
    if (had) return had;
    const row: UsageDay = {
      ...dims,
      model,
      agentType,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      tokens: 0,
      costUsd: 0,
      agentsRun: 0,
      agentsFailed: 0,
      agentMs: 0,
      agentsTimed: 0,
    };
    rows.set(key, row);
    return row;
  };
  if (usage.lines === null) {
    const row = rowOf('', MAIN_AGENT);
    row.tokens += usage.tokens;
    row.costUsd += usage.costUsd;
  }
  for (const line of usage.lines ?? []) {
    const row = rowOf(line.model, line.agent_id === null ? MAIN_AGENT : (line.agent_type ?? UNTYPED_AGENT));
    row.input += line.input;
    row.output += line.output;
    row.cacheRead += line.cache_read;
    row.cacheWrite += line.cache_write;
    row.tokens += sumTokens(line);
    row.costUsd += costOf(line, line.model);
  }
  const agents = agentsOf(usage, input.agents);
  // A subagent the run's end cut off is marked failed with no error of its own: it did not fail.
  const said = new Set(input.agents.flatMap((task) => (task.error === null ? [] : [task.taskId])));
  for (const agent of agents) {
    const row = rowOf('', agent.agent_id === null ? MAIN_AGENT : (agent.type ?? UNTYPED_AGENT));
    row.agentsRun += 1;
    if (agent.status === SubagentStatus.Failed && agent.agent_id !== null && said.has(agent.agent_id)) {
      row.agentsFailed += 1;
    }
    if (agent.started_at && agent.finished_at) {
      row.agentMs += Math.max(0, Date.parse(agent.finished_at) - Date.parse(agent.started_at));
      row.agentsTimed += 1;
    }
  }
  return {
    usage: [...rows.values()],
    run: {
      day: dims.day,
      accountId: dims.accountId,
      purpose: dims.purpose,
      sessionKind: kind,
      outcome: input.outcome,
      runs: 1,
      subagents: agents.filter((agent) => agent.agent_id !== null).length,
    },
  };
}

/** Adds a run's rollup to the Usage history, in the caller's transaction. */
export function addToHistory(tx: Tx, rollup: { usage: UsageDay[]; run: RunDay }): void {
  for (const row of rollup.usage) {
    tx.insert(usageDaily)
      .values(row)
      .onConflictDoUpdate({
        target: [
          usageDaily.day,
          usageDaily.accountId,
          usageDaily.model,
          usageDaily.purpose,
          usageDaily.sessionKind,
          usageDaily.agentType,
          usageDaily.priceVersion,
        ],
        set: {
          input: sql`${usageDaily.input} + ${row.input}`,
          output: sql`${usageDaily.output} + ${row.output}`,
          cacheRead: sql`${usageDaily.cacheRead} + ${row.cacheRead}`,
          cacheWrite: sql`${usageDaily.cacheWrite} + ${row.cacheWrite}`,
          tokens: sql`${usageDaily.tokens} + ${row.tokens}`,
          costUsd: sql`${usageDaily.costUsd} + ${row.costUsd}`,
          agentsRun: sql`${usageDaily.agentsRun} + ${row.agentsRun}`,
          agentsFailed: sql`${usageDaily.agentsFailed} + ${row.agentsFailed}`,
          agentMs: sql`${usageDaily.agentMs} + ${row.agentMs}`,
          agentsTimed: sql`${usageDaily.agentsTimed} + ${row.agentsTimed}`,
        },
      })
      .run();
  }
  const run = rollup.run;
  tx.insert(runDaily)
    .values(run)
    .onConflictDoUpdate({
      target: [runDaily.day, runDaily.accountId, runDaily.purpose, runDaily.sessionKind, runDaily.outcome],
      set: {
        runs: sql`${runDaily.runs} + ${run.runs}`,
        subagents: sql`${runDaily.subagents} + ${run.subagents}`,
      },
    })
    .run();
}
