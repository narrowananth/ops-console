import { Inject, Injectable } from '@nestjs/common';
import { FailureClass, type Page, type RunFailure, type RunFailuresQuery, SubagentStatus } from '@ops-console/shared';
import { and, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { afterCursor, toPage } from '../common/pagination';
import { runAgents, runOutcomes, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { rangeDays } from './account-usage';
import { classOf } from './run-failure';
import { midnightOf } from './usage-history';

const DELETED_SESSION = 'Deleted Session';

const sortKey = (failure: RunFailure) => `${failure.at}\u0000${failure.id}`;

/**
 * The failures list: runs that ended failed, from their Run outcomes, and subagents that failed inside a run, newest
 * first. Both are kept 90 days, past their Session.
 */
@Injectable()
export class RunFailures {
  constructor(@Inject(STORE) private readonly store: Store) {}

  list(query: RunFailuresQuery, now = new Date()): Page<RunFailure> {
    const since = midnightOf(rangeDays(query.range, now).from).toISOString();
    const account = query.account === undefined ? undefined : query.account === 'none' ? null : query.account;
    const db = this.store.db;
    const outcomes = db
      .select()
      .from(runOutcomes)
      .where(and(isNotNull(runOutcomes.failureClass), gte(runOutcomes.endedAt, since)))
      .all();
    const agents = db
      .select()
      .from(runAgents)
      .where(and(eq(runAgents.status, SubagentStatus.Failed), gte(runAgents.finishedAt, since)))
      .all();
    // A subagent takes its run's title, account and purpose from the run's outcome, once the run has ended.
    const runKey = (sessionId: string, startedAt: string) => `${sessionId}\u0000${startedAt}`;
    const ended = new Map(outcomes.map((row) => [runKey(row.sessionId, row.runStartedAt), row]));
    const missing = agents.filter((row) => !ended.has(runKey(row.sessionId, row.runStartedAt)));
    if (missing.length > 0) {
      for (const row of db
        .select()
        .from(runOutcomes)
        .where(inArray(runOutcomes.sessionId, [...new Set(missing.map((one) => one.sessionId))]))
        .all()) {
        ended.set(runKey(row.sessionId, row.runStartedAt), row);
      }
    }
    // The type of the subagent whose step a run failed on.
    const tasks = outcomes.flatMap((row) => (row.failedAgentId === null ? [] : [row.failedAgentId]));
    const typeOf = new Map(
      (tasks.length === 0 ? [] : db.select().from(runAgents).where(inArray(runAgents.taskId, tasks)).all()).map(
        (row) => [`${runKey(row.sessionId, row.runStartedAt)}\u0000${row.taskId}`, row.type],
      ),
    );

    const failures: RunFailure[] = [
      ...outcomes.map(
        (row): RunFailure => ({
          id: row.id,
          source: 'run',
          session_id: row.sessionId,
          session_title: row.sessionTitle,
          session_exists: false,
          run_started_at: row.runStartedAt,
          at: row.endedAt,
          account_id: row.accountId,
          purpose: row.purpose === '' ? null : row.purpose,
          outcome: row.outcome,
          failure_class: row.failureClass ?? FailureClass.Unknown,
          message: row.message,
          code: row.code,
          retryable: row.retryable,
          resets_at: row.resetsAt,
          failed_tool: row.failedTool,
          agent_id: row.failedAgentId,
          agent_type:
            row.failedAgentId === null
              ? null
              : (typeOf.get(`${runKey(row.sessionId, row.runStartedAt)}\u0000${row.failedAgentId}`) ?? null),
        }),
      ),
      ...agents.map((row): RunFailure => {
        const run = ended.get(runKey(row.sessionId, row.runStartedAt));
        const sorted = row.error === null ? null : classOf({ message: row.error, code: null });
        return {
          id: row.id,
          source: 'subagent',
          session_id: row.sessionId,
          session_title: run?.sessionTitle ?? DELETED_SESSION,
          session_exists: false,
          run_started_at: row.runStartedAt,
          at: row.finishedAt ?? row.startedAt,
          account_id: run?.accountId ?? null,
          purpose: run && run.purpose !== '' ? run.purpose : null,
          outcome: null,
          failure_class: sorted?.failureClass ?? FailureClass.Unknown,
          message: row.error,
          code: null,
          retryable: sorted?.retryable ?? null,
          resets_at: null,
          failed_tool: null,
          agent_id: row.taskId,
          agent_type: row.type,
        };
      }),
    ].filter(
      (failure) =>
        (account === undefined || failure.account_id === account) &&
        (query.class === undefined || query.class.includes(failure.failure_class)) &&
        (query.source === undefined || failure.source === query.source) &&
        (query.agent_type === undefined || failure.agent_type === query.agent_type),
    );
    const after = afterCursor(query.cursor);
    const sorted = failures
      .sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0))
      .filter((failure) => after === undefined || sortKey(failure) < after)
      .slice(0, query.limit + 1);
    const page = toPage(sorted, query.limit, sortKey);
    const ids = [...new Set(page.data.map((failure) => failure.session_id))];
    const live = new Map(
      (ids.length === 0
        ? []
        : db.select({ id: sessions.id, title: sessions.title }).from(sessions).where(inArray(sessions.id, ids)).all()
      ).map((row) => [row.id, row.title]),
    );
    return {
      data: page.data.map((failure) => {
        const title = live.get(failure.session_id);
        return title === undefined ? failure : { ...failure, session_exists: true, session_title: title };
      }),
      meta: page.meta,
    };
  }
}
