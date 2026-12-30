import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { RunOutcome, type RunPurpose, type Subagent, SubagentStatus } from '@ops-console/shared';
import { and, desc, eq, gte, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import { runAgents, runSteps, runs, sessions } from '../db/schema';
import { type Db, STORE, type Store, type Tx } from '../db/store';
import { mergeLines, sumTokens, type UsageLine } from './pricing';
import { failureOf, keptError, type RunError } from './run-failure';
import { phaseOf, type StepFacts } from './run-insight';
import {
  type AgentRow,
  CUT_OFF,
  RESTARTED,
  runIdOf,
  type SavedUsage,
  type StepRow,
  savedUsage,
  selectAgents,
  selectSteps,
  toolCallsOf,
} from './run-rows';
import type { Run } from './runs';
import { addToHistory, rollupOf } from './usage-history';

/** Steps rows kept to say how long a command usually takes. */
const HISTORY_ROWS = 3000;

/** The command history changes slowly; the tray list reads it on every tool call. */
const HISTORY_TTL_MS = 2 * 60_000;

/** Step writes wait this long to share one transaction. */
const FLUSH_EVERY_MS = 250;

/** The Run outcome's title for a Session already gone when its run ended. */
const DELETED_SESSION = 'Deleted Session';

/** The row ids of a Session's runs, for a write that covers them all. */
const runIdsOf = (tx: Tx, sessionId: string) =>
  tx.select({ id: runs.id }).from(runs).where(eq(runs.sessionId, sessionId));

export function factsOf(row: Omit<StepRow, 'sessionId' | 'runStartedAt'>): StepFacts {
  return {
    id: row.id,
    agentId: row.agentId,
    tool: row.tool,
    summary: row.summary,
    phase: row.phase,
    startedAt: Date.parse(row.startedAt),
    finishedAt: row.finishedAt === null ? null : Date.parse(row.finishedAt),
    waitedMs: row.waitedMs,
    ok: row.ok,
    error: row.error,
  };
}

/** Writes each tool call of a run as it starts and ends, so the Agent runs page can say where the time went. */
@Injectable()
export class RunStepsLog implements OnModuleDestroy {
  constructor(@Inject(STORE) private readonly store: Store) {}

  /** Step writes not yet saved, in the order they happened. Reads and the end of a run save them first. */
  private pending: ((tx: Tx) => void)[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private cached: { at: number; rows: StepFacts[] } | null = null;

  onModuleDestroy(): void {
    this.flush();
  }

  private queue(write: (tx: Tx) => void): void {
    this.pending.push(write);
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_EVERY_MS);
    this.flushTimer.unref();
  }

  /** Saves the queued step writes in one transaction. */
  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const writes = this.pending;
    if (writes.length === 0) return;
    this.pending = [];
    this.store.write((tx) => {
      for (const write of writes) write(tx);
    });
  }

  /**
   * A subagent starts (the run's `task_started`): kept past the run, with how it ends and the tool call that started
   * it, which its usage in a later run names.
   */
  agentStarted(run: Run, agent: Subagent, toolUseId: string | null): void {
    this.store.write((tx) =>
      tx
        .insert(runAgents)
        .values({
          id: crypto.randomUUID(),
          runId: runIdOf(tx, keyOf(run)),
          taskId: agent.id,
          parentId: agent.parent_id,
          type: agent.type,
          description: agent.description.slice(0, 200),
          status: SubagentStatus.Working,
          startedAt: agent.started_at,
          toolUseId,
        })
        .onConflictDoNothing()
        .run(),
    );
  }

  /** The subagent a tool call of the Session started, in any run; null when none did. */
  taskOfCall(sessionId: string, toolUseId: string): string | null {
    return (
      this.store.db
        .select({ taskId: runAgents.taskId })
        .from(runAgents)
        .innerJoin(runs, eq(runs.id, runAgents.runId))
        .where(and(eq(runs.sessionId, sessionId), eq(runAgents.toolUseId, toolUseId)))
        .get()?.taskId ?? null
    );
  }

  /** A subagent ends (`task_notification`); `error` is what the SDK said of one that failed. */
  agentEnded(run: Run, agent: Subagent, error: string | null = null): void {
    this.store.write((tx) =>
      tx
        .update(runAgents)
        .set({
          status: agent.status,
          finishedAt: agent.finished_at ?? new Date().toISOString(),
          error: error === null || error === '' ? null : keptError(error),
        })
        .where(and(eq(runAgents.runId, runIdOf(tx, keyOf(run))), eq(runAgents.taskId, agent.id)))
        .run(),
    );
  }

  /** A run ended with subagents still going: they stop with it. */
  closeOpenAgents(sessionId: string): void {
    this.store.write((tx) =>
      tx
        .update(runAgents)
        .set({ status: SubagentStatus.Stopped, finishedAt: new Date().toISOString() })
        .where(and(inArray(runAgents.runId, runIdsOf(tx, sessionId)), isNull(runAgents.finishedAt)))
        .run(),
    );
  }

  /** The daemon restarted: every subagent still going was cut off with its run. */
  closeAllOpenAgents(): void {
    this.store.write((tx) =>
      tx
        .update(runAgents)
        .set({ status: SubagentStatus.Interrupted, finishedAt: new Date().toISOString() })
        .where(isNull(runAgents.finishedAt))
        .run(),
    );
  }

  /** A tool call of the run has started and not ended. */
  hasOpen(run: Run): boolean {
    this.flush();
    return (
      this.store.db
        .select({ id: runSteps.id })
        .from(runSteps)
        .innerJoin(runs, eq(runs.id, runSteps.runId))
        .where(and(eq(runs.sessionId, run.sessionId), eq(runs.startedAt, run.createdAt), isNull(runSteps.finishedAt)))
        .get() !== undefined
    );
  }

  /** The last tool call each of `agentIds` made in the Session, over all its runs. */
  lastSteps(sessionId: string, agentIds: string[]): Map<string, StepFacts> {
    this.flush();
    const rows = selectSteps(this.store.db)
      .where(and(eq(runs.sessionId, sessionId), inArray(runSteps.agentId, agentIds)))
      .orderBy(runSteps.startedAt)
      .all();
    return new Map(rows.map((row) => [row.agentId ?? '', factsOf(row)]));
  }

  /** The subagents of every run that began since `since`, for account usage. */
  agentsSince(since: string): AgentRow[] {
    return selectAgents(this.store.db).where(gte(runAgents.startedAt, since)).all();
  }

  start(run: Run, step: { id: string; agentId: string | null; tool: string; summary: string }): void {
    const key = keyOf(run);
    const values = {
      id: step.id,
      agentId: step.agentId,
      tool: step.tool,
      summary: step.summary.slice(0, 300),
      phase: phaseOf(step.tool),
      startedAt: new Date().toISOString(),
    };
    this.queue((tx) => {
      tx.insert(runSteps)
        .values({ ...values, runId: runIdOf(tx, key) })
        .onConflictDoNothing()
        .run();
      recount(tx, step.id);
    });
  }

  finish(id: string, outcome: { ok: boolean; error?: string }): void {
    const set = {
      finishedAt: new Date().toISOString(),
      ok: outcome.ok,
      error: outcome.error === undefined ? null : keptError(outcome.error),
    };
    this.queue((tx) => {
      tx.update(runSteps)
        .set(set)
        .where(and(eq(runSteps.id, id), isNull(runSteps.finishedAt)))
        .run();
      recount(tx, id);
    });
  }

  /** Time a call spent waiting on the operator. */
  waited(id: string, ms: number): void {
    if (ms <= 0) return;
    this.queue((tx) => {
      tx.update(runSteps)
        .set({ waitedMs: sql`${runSteps.waitedMs} + ${Math.round(ms)}` })
        .where(eq(runSteps.id, id))
        .run();
      recount(tx, id);
    });
  }

  /** A run ends with calls still open: the abort or the crash cut them off. */
  closeOpen(sessionId: string, why: string): void {
    this.flush();
    this.closeOpenAgents(sessionId);
    this.store.write((tx) =>
      tx
        .update(runSteps)
        .set({ finishedAt: new Date().toISOString(), ok: false, error: why })
        .where(and(inArray(runSteps.runId, runIdsOf(tx, sessionId)), isNull(runSteps.finishedAt)))
        .run(),
    );
  }

  /** The daemon restarted: no call is open any more. */
  closeAllOpen(why: string): void {
    this.closeAllOpenAgents();
    this.store.write((tx) =>
      tx
        .update(runSteps)
        .set({ finishedAt: new Date().toISOString(), ok: false, error: why })
        .where(isNull(runSteps.finishedAt))
        .run(),
    );
  }

  /**
   * What a run used, added to any earlier part of the same run (a retry on another account). `lines` are the raw token
   * counts since the last save, so adding them never counts a message twice. `reportedCostUsd` is the SDK's own figure,
   * `reportedTokens` its token total, used only when no raw lines were seen.
   */
  addUsage(
    run: Run,
    reportedCostUsd: number,
    lines: UsageLine[],
    reportedTokens = 0,
    accountId: string | null = null,
    purpose: RunPurpose | null = null,
  ): void {
    // Without raw lines, the tokens are what the result message said.
    const added = lines.length > 0 ? lines.reduce((sum, line) => sum + sumTokens(line), 0) : reportedTokens;
    if (reportedCostUsd === 0 && added === 0) return;
    this.store.write((tx) => {
      const id = runIdOf(tx, keyOf(run));
      const had = tx.select().from(runs).where(eq(runs.id, id)).get();
      const all = mergeLines([...(had?.breakdown ? (JSON.parse(had.breakdown) as UsageLine[]) : []), ...lines]);
      tx.update(runs)
        .set({
          finishedAt: new Date().toISOString(),
          accountId,
          purpose: had?.purpose ?? purpose,
          costUsd: (had?.costUsd ?? 0) + reportedCostUsd,
          tokens: (had?.tokens ?? 0) + added,
          breakdown: !had?.breakdown && lines.length === 0 ? null : JSON.stringify(all),
        })
        .where(eq(runs.id, id))
        .run();
    });
  }

  /**
   * Runs ended: each run's Run outcome, and its usage, agents and the run itself added to the Usage history, in one
   * transaction. A run that used nothing still gets a usage time, so it counts. A run ends once: a second end of the same
   * run changes nothing.
   */
  endRuns(ends: RunEnd[]): void {
    this.flush();
    this.store.write((tx) => {
      for (const end of ends) endRun(tx, end);
    });
  }

  /**
   * Runs the daemon's restart cut off. Each ends at the last thing it saved, not at the restart: its open steps and
   * subagents close at that time, then it ends as interrupted.
   */
  endInterrupted(cutOff: { sessionId: string; runStartedAt: string; accountId: string | null }[]): void {
    this.flush();
    this.store.write((tx) => {
      for (const run of cutOff) {
        const id = runIdOf(tx, run);
        const endedAt = lastSaved(tx, id, run.runStartedAt);
        tx.update(runSteps)
          .set({ finishedAt: endedAt, ok: false, error: RESTARTED })
          .where(and(eq(runSteps.runId, id), isNull(runSteps.finishedAt)))
          .run();
        tx.update(runAgents)
          .set({ status: SubagentStatus.Interrupted, finishedAt: endedAt })
          .where(and(eq(runAgents.runId, id), isNull(runAgents.finishedAt)))
          .run();
        endRun(tx, { ...run, endedAt, outcome: RunOutcome.Interrupted, purpose: null, error: null });
      }
    });
  }

  /** The steps of the given runs, oldest first. */
  stepsOf(of: RunKey[]): StepRow[] {
    const keys = keysOf(of);
    if (keys === null) return [];
    this.flush();
    return selectSteps(this.store.db)
      .where(and(inArray(runs.sessionId, keys.sessions), inArray(runs.startedAt, keys.starts)))
      .orderBy(runSteps.startedAt)
      .all()
      .filter((row) => keys.has(row.sessionId, row.runStartedAt));
  }

  /** Finished command steps of every run, newest first, for how long a command usually takes. Kept for a few minutes. */
  history(): StepFacts[] {
    const now = Date.now();
    if (this.cached && now - this.cached.at < HISTORY_TTL_MS) return this.cached.rows;
    const rows = this.store.db
      .select()
      .from(runSteps)
      .where(and(eq(runSteps.tool, 'Bash'), isNotNull(runSteps.finishedAt)))
      .orderBy(desc(runSteps.startedAt))
      .limit(HISTORY_ROWS)
      .all()
      .map(factsOf);
    this.cached = { at: now, rows };
    return rows;
  }

  /** The saved usage of the given runs. */
  usageOf(of: RunKey[]): UsageRow[] {
    const keys = keysOf(of);
    if (keys === null) return [];
    const rows = savedUsage(
      this.store.db,
      and(inArray(runs.sessionId, keys.sessions), inArray(runs.startedAt, keys.starts)),
    ).filter((row) => keys.has(row.sessionId, row.runStartedAt));
    return usageRowsOf(this.store.db, rows);
  }

  /** The usage of every run that ended since `since`, for the day's total. */
  usageRowsSince(since: string): UsageRow[] {
    return usageRowsOf(this.store.db, savedUsage(this.store.db, gte(runs.finishedAt, since)));
  }
}

/** How a run ended, as the console saw it. */
export type RunEnd = {
  sessionId: string;
  runStartedAt: string;
  endedAt: string;
  outcome: RunOutcome;
  /** The account the run ended on, for a run that saved no usage. */
  accountId: string | null;
  /** What the run was for; null when only its usage row knows. */
  purpose: RunPurpose | null;
  /** The exact error it ended on; null when there was none or the console did not see it. */
  error: RunError | null;
};

/** The latest time a run saved anything: a step, a subagent or its usage; its start when it saved nothing. */
function lastSaved(tx: Tx, runId: string, startedAt: string): string {
  const row = tx.get<{ at: string | null }>(
    sql`select max(at) at from (
      select max(coalesce(finished_at, started_at)) at from run_steps where run_id = ${runId}
      union all select max(coalesce(finished_at, started_at)) from run_agents where run_id = ${runId}
      union all select finished_at from runs where id = ${runId})`,
  );
  return row.at !== null && row.at > startedAt ? row.at : startedAt;
}

/** Counts an ended run's calls again after a late change to one, such as an Approval decided once the run was over. */
function recount(tx: Tx, stepId: string): void {
  const run = tx
    .select({ id: runs.id })
    .from(runSteps)
    .innerJoin(runs, eq(runs.id, runSteps.runId))
    .where(and(eq(runSteps.id, stepId), isNotNull(runs.endedAt)))
    .get();
  if (run)
    tx.update(runs)
      .set({ toolCalls: toolCallsOf(tx, run.id) })
      .where(eq(runs.id, run.id))
      .run();
}

function endRun(tx: Tx, end: RunEnd): void {
  const id = runIdOf(tx, end);
  const run = tx.select().from(runs).where(eq(runs.id, id)).get();
  if (!run || run.endedAt !== null) return;
  const session = tx
    .select({ title: sessions.title, kind: sessions.kind, resetsAt: sessions.runLimitResetsAt })
    .from(sessions)
    .where(eq(sessions.id, end.sessionId))
    .get();
  const step = tx
    .select({ tool: runSteps.tool, error: runSteps.error, agentId: runSteps.agentId })
    .from(runSteps)
    .where(
      and(
        eq(runSteps.runId, id),
        eq(runSteps.ok, false),
        or(isNull(runSteps.error), notInArray(runSteps.error, CUT_OFF)),
      ),
    )
    .orderBy(desc(runSteps.startedAt))
    .limit(1)
    .get();
  const failure = failureOf({ outcome: end.outcome, error: end.error, step: step ?? null });
  const kind = session?.kind ?? 'unknown';
  // A run that saved no usage counts with none, for the account and purpose it ended with.
  const used: SavedUsage = {
    ...end,
    accountId: run.finishedAt === null ? end.accountId : run.accountId,
    purpose: run.finishedAt === null ? end.purpose : run.purpose,
    finishedAt: run.finishedAt ?? end.endedAt,
    costUsd: run.costUsd,
    tokens: run.tokens,
    breakdown: run.breakdown,
  };
  tx.update(runs)
    .set({
      sessionTitle: session?.title ?? DELETED_SESSION,
      sessionKind: kind,
      finishedAt: used.finishedAt,
      endedAt: end.endedAt,
      accountId: used.accountId,
      purpose: end.purpose ?? used.purpose,
      outcome: end.outcome,
      failureClass: failure?.failureClass ?? null,
      failure: failure && {
        message: failure.message,
        code: failure.code,
        retryable: failure.retryable,
        resetsAt: end.outcome === RunOutcome.RateLimited ? (session?.resetsAt ?? null) : null,
        failedTool: failure.failedTool,
        failedAgentId: failure.failedAgentId,
      },
      toolCalls: toolCallsOf(tx, id),
    })
    .where(eq(runs.id, id))
    .run();
  const agents = selectAgents(tx).where(eq(runAgents.runId, id)).all();
  const row = usageRowOf(used);
  addToHistory(tx, rollupOf({ usage: linked(row, linksOf(tx, [row])), agents, kind, outcome: end.outcome }));
}

/** A run: the Session and the start that ties its steps and usage to it. */
export type RunKey = { sessionId: string; runStartedAt: string | null };

/** A live run by the pair its saved row is found by. */
const keyOf = (run: Run) => ({ sessionId: run.sessionId, runStartedAt: run.createdAt });

/** The sessions and starts a query narrows by, and the exact pairs to keep from its rows. */
function keysOf(
  of: RunKey[],
): { sessions: string[]; starts: string[]; has(session: string, start: string): boolean } | null {
  const pairs = new Set<string>();
  const sessions = new Set<string>();
  const starts = new Set<string>();
  for (const { sessionId, runStartedAt } of of) {
    if (runStartedAt === null) continue;
    pairs.add(`${sessionId}\u0000${runStartedAt}`);
    sessions.add(sessionId);
    starts.add(runStartedAt);
  }
  if (pairs.size === 0) return null;
  return {
    sessions: [...sessions],
    starts: [...starts],
    has: (session, start) => pairs.has(`${session}\u0000${start}`),
  };
}

/** One run's saved usage: the SDK's cost, every token, and the raw counts when they were kept. */
export type UsageRow = {
  sessionId: string;
  /** The account the run ended on, `cliproxy` through CLIProxy; null for runs kept before accounts were recorded. */
  accountId: string | null;
  /** What the run was for; null for a run kept before purposes were recorded. */
  purpose: string | null;
  runStartedAt: string;
  finishedAt: string;
  /** What the SDK reported. */
  costUsd: number;
  tokens: number;
  lines: UsageLine[] | null;
};

function usageRowOf(row: SavedUsage): UsageRow {
  return {
    sessionId: row.sessionId,
    accountId: row.accountId,
    purpose: row.purpose,
    runStartedAt: row.runStartedAt,
    finishedAt: row.finishedAt,
    costUsd: row.costUsd,
    tokens: row.tokens,
    lines: row.breakdown === null ? null : (JSON.parse(row.breakdown) as UsageLine[]),
  };
}

/** Saved usage rows as the readers see them: each line under the subagent its tool call started. */
function usageRowsOf(db: Db | Tx, rows: SavedUsage[]): UsageRow[] {
  const usage = rows.map(usageRowOf);
  const links = linksOf(db, usage);
  return usage.map((row) => linked(row, links));
}

type Link = { taskId: string; type: string | null; description: string };

/** Lines kept without a subagent type, keyed by Session and agent id (a call id or a task id), to the subagent. */
function linksOf(db: Db | Tx, rows: UsageRow[]): Map<string, Link> {
  const untyped = rows.flatMap((row) =>
    (row.lines ?? []).flatMap((line) =>
      line.agent_id !== null && line.agent_type === undefined ? [{ sessionId: row.sessionId, id: line.agent_id }] : [],
    ),
  );
  if (untyped.length === 0) return new Map();
  // By Session only: the ids could pass SQLite's limit on bound values.
  const found = db
    .select({
      sessionId: runs.sessionId,
      taskId: runAgents.taskId,
      toolUseId: runAgents.toolUseId,
      type: runAgents.type,
      description: runAgents.description,
    })
    .from(runAgents)
    .innerJoin(runs, eq(runs.id, runAgents.runId))
    .where(inArray(runs.sessionId, [...new Set(untyped.map((one) => one.sessionId))]))
    .all();
  const links = new Map<string, Link>();
  for (const one of found) {
    const link = { taskId: one.taskId, type: one.type, description: one.description };
    links.set(`${one.sessionId}\u0000${one.taskId}`, link);
    if (one.toolUseId !== null) links.set(`${one.sessionId}\u0000${one.toolUseId}`, link);
  }
  return links;
}

function linked(row: UsageRow, links: Map<string, Link>): UsageRow {
  if (row.lines === null || links.size === 0) return row;
  const lines = row.lines.map((line) => {
    const link = line.agent_id === null ? undefined : links.get(`${row.sessionId}\u0000${line.agent_id}`);
    if (!link || line.agent_type !== undefined) return line;
    return {
      ...line,
      agent_id: link.taskId,
      agent_type: link.type,
      agent_description: line.agent_description ?? link.description.slice(0, 120),
    };
  });
  return { ...row, lines: mergeLines(lines) };
}
