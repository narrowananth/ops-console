import type { FailureClass, RunOutcome } from '@ops-console/shared';
import { and, eq, getTableColumns, gte, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import { type FailureDetail, runAgents, runSteps, runs } from '../db/schema';
import type { Db, Tx } from '../db/store';

/** Why a step or subagent was closed: the daemon restarted while it went. */
export const RESTARTED = 'the console restarted';

/** Why a step was closed by the run's end, not by a failure of its own. */
export const CUT_OFF = ['stopped', 'no result', RESTARTED];

/** A step or subagent names its run by the Session and the start, as its readers do, not by the run's row id. */
type OfRun = { sessionId: string; runStartedAt: string };
export type StepRow = Omit<typeof runSteps.$inferSelect, 'runId'> & OfRun;
export type AgentRow = Omit<typeof runAgents.$inferSelect, 'runId'> & OfRun;

const ofRun = { sessionId: runs.sessionId, runStartedAt: runs.startedAt };
const { runId: _step, ...stepColumns } = getTableColumns(runSteps);
const { runId: _agent, ...agentColumns } = getTableColumns(runAgents);

/** Steps with the run each belongs to; the caller narrows and orders them. */
export const selectSteps = (db: Db | Tx) =>
  db
    .select({ ...stepColumns, ...ofRun })
    .from(runSteps)
    .innerJoin(runs, eq(runs.id, runSteps.runId));

/** Subagents with the run each belongs to; the caller narrows them. */
export const selectAgents = (db: Db | Tx) =>
  db
    .select({ ...agentColumns, ...ofRun })
    .from(runAgents)
    .innerJoin(runs, eq(runs.id, runAgents.runId));

/** The calls one agent of a run made to one tool, added up. */
export type ToolTally = {
  agentId: string | null;
  tool: string;
  calls: number;
  /** Calls that failed by themselves, not by the run's end. */
  failed: number;
  /** Time the ended calls took, less what they waited on the operator. */
  ms: number;
  waitedCalls: number;
  waitedMs: number;
};

/** The steps of `where` added up per run, agent and tool. */
export const toolTallies = (db: Db | Tx, where: SQL | undefined): (ToolTally & { runId: string })[] =>
  db
    .select({
      runId: runSteps.runId,
      agentId: runSteps.agentId,
      tool: runSteps.tool,
      calls: sql<number>`count(*)`,
      failed: sql<number>`sum(case when ${runSteps.ok} = 0 and coalesce(${runSteps.error}, '') not in ${CUT_OFF} then 1 else 0 end)`,
      ms: sql<number>`sum(case when ${runSteps.finishedAt} is not null then max(0, (julianday(${runSteps.finishedAt}) - julianday(${runSteps.startedAt})) * 86400000 - ${runSteps.waitedMs}) else 0 end)`,
      waitedCalls: sql<number>`sum(case when ${runSteps.waitedMs} > 0 then 1 else 0 end)`,
      waitedMs: sql<number>`sum(${runSteps.waitedMs})`,
    })
    .from(runSteps)
    .where(where)
    .groupBy(runSteps.runId, runSteps.agentId, runSteps.tool)
    .all();

/** A run's steps added up, as `runs.tool_calls` keeps them. */
export const toolCallsOf = (tx: Tx, runId: string): string =>
  JSON.stringify(toolTallies(tx, eq(runSteps.runId, runId)).map(({ runId: _run, ...tally }) => tally));

/**
 * The tool calls of the runs that ended since `since`, as each keeps them, and the calls started since then of the runs
 * with no Run outcome, added up now.
 */
export function toolCallsSince(db: Db | Tx, since: string): (ToolTally & OfRun)[] {
  const ended = db
    .select({ ...ofRun, toolCalls: runs.toolCalls })
    .from(runs)
    .where(gte(runs.endedAt, since))
    .all();
  const unended = isNull(runs.endedAt);
  const going = new Map(
    db
      .select({ id: runs.id, ...ofRun })
      .from(runs)
      .where(unended)
      .all()
      .map(({ id, ...run }) => [id, run]),
  );
  return [
    ...ended.flatMap(({ toolCalls, ...run }) =>
      (JSON.parse(toolCalls ?? '[]') as ToolTally[]).map((tally) => ({ ...tally, ...run })),
    ),
    ...toolTallies(
      db,
      and(
        inArray(runSteps.runId, db.select({ id: runs.id }).from(runs).where(unended)),
        gte(runSteps.startedAt, since),
      ),
    ).flatMap(({ runId, ...tally }) => {
      const run = going.get(runId);
      return run ? [{ ...tally, ...run }] : [];
    }),
  ];
}

/** What a run that has saved usage used. */
export type SavedUsage = OfRun & {
  accountId: string | null;
  purpose: string | null;
  finishedAt: string;
  costUsd: number;
  tokens: number;
  breakdown: string | null;
};

/** The runs of `where` that have saved usage: one still on its first turn has not. */
export function savedUsage(db: Db | Tx, where: SQL | undefined): SavedUsage[] {
  return db
    .select({
      ...ofRun,
      accountId: runs.accountId,
      purpose: runs.purpose,
      finishedAt: sql<string>`${runs.finishedAt}`,
      costUsd: runs.costUsd,
      tokens: runs.tokens,
      breakdown: runs.breakdown,
    })
    .from(runs)
    .where(and(isNotNull(runs.finishedAt), where))
    .all();
}

const NO_FAILURE: FailureDetail = {
  message: null,
  code: null,
  retryable: null,
  resetsAt: null,
  failedTool: null,
  failedAgentId: null,
};

/** How an ended run ended: its Run outcome. */
export type OutcomeRow = OfRun & {
  id: string;
  sessionTitle: string;
  sessionKind: string;
  endedAt: string;
  accountId: string | null;
  purpose: string | null;
  outcome: RunOutcome;
  failureClass: FailureClass | null;
} & FailureDetail;

/** The Run outcomes of `where`: the runs that have ended. */
export function runOutcomes(db: Db | Tx, where: SQL | undefined): OutcomeRow[] {
  return db
    .select({
      ...ofRun,
      id: runs.id,
      sessionTitle: sql<string>`${runs.sessionTitle}`,
      sessionKind: sql<string>`${runs.sessionKind}`,
      endedAt: sql<string>`${runs.endedAt}`,
      accountId: runs.accountId,
      purpose: runs.purpose,
      outcome: sql<RunOutcome>`${runs.outcome}`,
      failureClass: runs.failureClass,
      failure: runs.failure,
    })
    .from(runs)
    .where(and(isNotNull(runs.endedAt), where))
    .all()
    .map(({ failure, ...run }) => ({ ...run, ...(failure ?? NO_FAILURE) }));
}

/** The row id of a Session's run, its row made when this is the first thing the run saves. */
export function runIdOf(tx: Tx, run: OfRun): string {
  const had = tx
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.sessionId, run.sessionId), eq(runs.startedAt, run.runStartedAt)))
    .get();
  if (had) return had.id;
  const id = crypto.randomUUID();
  tx.insert(runs).values({ id, sessionId: run.sessionId, startedAt: run.runStartedAt }).run();
  return id;
}
