import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { autoSettleCandidate, autoSettleDue, type SettlingPullRequest } from '../agent/auto-settle';
import { SessionLifecycle } from '../agent/session-lifecycle';
import { queuedMessages, sessionPullRequests, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { everyMinutes, Scheduler } from '../scheduler/scheduler';
import { PullRequestsService } from './pull-requests.service';

/**
 * Auto-settle: every 5 minutes, settles Sessions inactive past the rule's days, or whose pull request merged or closed
 * after their last message (docs/specs/session-lifecycle.md, Behavior 20 to 26).
 */
@Injectable()
export class SessionAutoSettle {
  private running: Promise<number> | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionLifecycle) private readonly lifecycle: SessionLifecycle,
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(Scheduler) scheduler: Scheduler,
  ) {
    scheduler.register({
      name: 'session-auto-settle',
      nextSlot: everyMinutes(5),
      run: () => this.run().then(() => undefined),
      lastRunAt: () => null,
    });
  }

  /** One pass; returns how many Sessions it settled. A pass already going is joined. */
  run(): Promise<number> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pass(): Promise<number> {
    const rules = this.lifecycle.rules();
    const all = this.store.db
      .select()
      .from(sessions)
      .where(
        and(
          isNull(sessions.archivedAt),
          isNull(sessions.settledAt),
          isNull(sessions.pinnedAt),
          isNull(sessions.reopenedAt),
          eq(sessions.autoSettle, true),
        ),
      )
      .all();
    const queued = this.queuedCounts(all.map((row) => row.id));
    const rows = all.filter((row) => autoSettleCandidate(row, queued.get(row.id) ?? 0));
    const opened = this.openedPullRequests(rows.map((row) => row.id));
    let settled = 0;
    for (const row of rows) {
      const numbers = [...new Set([...(opened.get(row.id) ?? []), ...(row.prNumber === null ? [] : [row.prNumber])])];
      const states: SettlingPullRequest[] =
        row.repoId === null
          ? numbers.map(() => null)
          : await Promise.all(numbers.map((number) => this.pulls.finishState(row.repoId as string, number)));
      const done = this.lifecycle.autoSettle(row.id, (now) =>
        autoSettleDue({
          row: now,
          pulls: states,
          rules,
          now: Date.now(),
          queued: this.queuedCounts([now.id]).get(now.id) ?? 0,
        }),
      );
      if (done) settled++;
    }
    return settled;
  }

  /** How many Queued messages each Session holds. */
  private queuedCounts(ids: string[]): Map<string, number> {
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;
    for (const { sessionId } of this.store.db
      .select({ sessionId: queuedMessages.sessionId })
      .from(queuedMessages)
      .where(inArray(queuedMessages.sessionId, ids))
      .all()) {
      counts.set(sessionId, (counts.get(sessionId) ?? 0) + 1);
    }
    return counts;
  }

  /** The pull requests the console opened for each Session. */
  private openedPullRequests(ids: string[]): Map<string, number[]> {
    const byId = new Map<string, number[]>();
    if (ids.length === 0) return byId;
    for (const { sessionId, number } of this.store.db
      .select({ sessionId: sessionPullRequests.sessionId, number: sessionPullRequests.number })
      .from(sessionPullRequests)
      .where(inArray(sessionPullRequests.sessionId, ids))
      .all()) {
      byId.set(sessionId, [...(byId.get(sessionId) ?? []), number]);
    }
    return byId;
  }
}
