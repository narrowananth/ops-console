import { Inject, Injectable } from '@nestjs/common';
import { FailureClass, type RunFacts, type RunReason, type Subagent, SubagentStatus } from '@ops-console/shared';
import { and, count, eq, gte, inArray, lte } from 'drizzle-orm';
import { approvals, messageSkills, runAgents, runOutcomes } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { costOf, sumTokens } from './pricing';
import { classOf } from './run-failure';
import type { UsageRow } from './run-steps';
import { type SessionRow, subagentsOf } from './sessions.service';

const runKey = (sessionId: string, startedAt: string) => `${sessionId}\u0000${startedAt}`;

/** Why runs that ended badly did, and what the console kept about one run besides its steps. Reads only. */
@Injectable()
export class RunReasons {
  constructor(@Inject(STORE) private readonly store: Store) {}

  /** The reason of each given run that has a failure in its Run outcome, by Session id. */
  reasons(rows: SessionRow[]): Map<string, RunReason> {
    const ended = rows.filter((row) => row.runStartedAt !== null && row.runOutcome !== null);
    if (ended.length === 0) return new Map();
    const outcomes = this.store.db
      .select()
      .from(runOutcomes)
      .where(
        inArray(
          runOutcomes.sessionId,
          ended.map((row) => row.id),
        ),
      )
      .all();
    const byRun = new Map(outcomes.map((row) => [runKey(row.sessionId, row.runStartedAt), row]));
    const reasons = new Map<string, RunReason>();
    for (const row of ended) {
      const found = byRun.get(runKey(row.id, row.runStartedAt ?? ''));
      if (!found?.failureClass) continue;
      reasons.set(row.id, {
        failure_class: found.failureClass,
        message: found.message,
        code: found.code,
        retryable: found.retryable,
        resets_at: found.resetsAt,
        failed_tool: found.failedTool,
        agent_type: typeOfAgent(found.failedAgentId, subagentsOf(row)),
      });
    }
    return reasons;
  }

  /** The run's account, purpose, model mix, skill, Approvals and why each failed subagent failed. */
  facts(row: SessionRow, usage: UsageRow | null, running: boolean): RunFacts {
    const started = row.runStartedAt;
    const db = this.store.db;
    if (started === null) {
      return { account_id: null, purpose: null, models: [], skill: null, approvals: 0, subagent_errors: [] };
    }
    const outcome = db
      .select({ accountId: runOutcomes.accountId, purpose: runOutcomes.purpose })
      .from(runOutcomes)
      .where(and(eq(runOutcomes.sessionId, row.id), eq(runOutcomes.runStartedAt, started)))
      .get();
    const skill = db
      .select({ kind: messageSkills.kind, name: messageSkills.name })
      .from(messageSkills)
      .where(and(eq(messageSkills.sessionId, row.id), eq(messageSkills.createdAt, started)))
      .get();
    const asked = db
      .select({ n: count() })
      .from(approvals)
      .where(
        and(
          eq(approvals.sessionId, row.id),
          gte(approvals.requestedAt, started),
          ...(running || row.runFinishedAt === null ? [] : [lte(approvals.requestedAt, row.runFinishedAt)]),
        ),
      )
      .get();
    const failed = db
      .select({ taskId: runAgents.taskId, error: runAgents.error })
      .from(runAgents)
      .where(
        and(
          eq(runAgents.sessionId, row.id),
          eq(runAgents.runStartedAt, started),
          eq(runAgents.status, SubagentStatus.Failed),
        ),
      )
      .all();
    const purpose = usage?.purpose ?? outcome?.purpose ?? null;
    return {
      // A run still going has no usage row or outcome yet: it runs on the Session's account.
      account_id: usage ? usage.accountId : outcome ? outcome.accountId : running ? row.accountId : null,
      purpose: purpose === '' ? null : purpose,
      models: modelMix(usage),
      skill: skill ?? null,
      approvals: asked?.n ?? 0,
      subagent_errors: failed.map((agent) => {
        const sorted = agent.error === null ? null : classOf({ message: agent.error, code: null });
        return {
          agent_id: agent.taskId,
          failure_class: sorted?.failureClass ?? FailureClass.Unknown,
          message: agent.error,
          retryable: sorted?.retryable ?? null,
        };
      }),
    };
  }
}

/** Tokens and priced cost per model of one run, dearest first. */
function modelMix(usage: UsageRow | null): RunFacts['models'] {
  const byModel = new Map<string, { tokens: number; cost_usd: number }>();
  for (const line of usage?.lines ?? []) {
    const had = byModel.get(line.model) ?? { tokens: 0, cost_usd: 0 };
    byModel.set(line.model, {
      tokens: had.tokens + sumTokens(line),
      cost_usd: had.cost_usd + costOf(line, line.model),
    });
  }
  return [...byModel].map(([model, one]) => ({ model, ...one })).sort((a, b) => b.cost_usd - a.cost_usd);
}

function typeOfAgent(agentId: string | null, subagents: Subagent[]): string | null {
  if (agentId === null) return null;
  return subagents.find((one) => one.id === agentId)?.type ?? null;
}
