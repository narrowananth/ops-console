import { Inject, Injectable } from '@nestjs/common';
import {
  applyRepoOverrides,
  ErrorCode,
  isSnoozed,
  orderBetween,
  SESSION_LIFECYCLE_DEFAULTS,
  type SessionLifecycleSetting,
  SessionSection,
  SessionState,
  SettledBy,
  sessionLifecycleSettingSchema,
  sessionSection,
  sortSection,
} from '@ops-console/shared';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { ApiError, validationFailed } from '../common/errors';
import { sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import { refuseArchived, type SessionRow, SessionsService, toSession } from './sessions.service';

export const SESSION_LIFECYCLE_KEY = 'session_lifecycle';

const invalid = (message: string) => new ApiError(409, ErrorCode.InvalidState, message);

/**
 * Pin, settle, snooze and archive a Session (docs/specs/session-lifecycle.md). Each change writes the Session's row and
 * sends `session.updated`; the inbox works out the section from the columns.
 */
@Injectable()
export class SessionLifecycle {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
  ) {
    registry.register({
      key: SESSION_LIFECYCLE_KEY,
      schema: sessionLifecycleSettingSchema,
      default: SESSION_LIFECYCLE_DEFAULTS,
    });
  }

  /** The daemon's rules, or with a Repo's own auto-settle rules over them for its Sessions. */
  rules(repoId: string | null = null): SessionLifecycleSetting {
    const rules = this.settings.get(SESSION_LIFECYCLE_KEY, sessionLifecycleSettingSchema);
    return applyRepoOverrides(SESSION_LIFECYCLE_KEY, rules, this.repoSettings.overrides(repoId));
  }

  /** To the top of Pinned, or to `order` for Undo. A settled Session reopens and a snoozed one wakes. */
  pin(id: string, order?: number | null): SessionRow {
    const row = this.changeable(id);
    const top = this.sectionRows(SessionSection.Pinned).filter((one) => one.id !== id)[0];
    const place = order ?? orderBetween(null, top?.pinOrder ?? null, 1);
    return this.sessions.write(id, {
      pinnedAt: row.pinnedAt ?? new Date().toISOString(),
      pinOrder: place,
      snoozedAt: null,
      snoozedUntil: null,
      ...(row.settledAt === null ? {} : this.reopened()),
    });
  }

  unpin(id: string): SessionRow {
    this.changeable(id);
    return this.sessions.write(id, { pinnedAt: null, pinOrder: null });
  }

  /** Moves the Session within Pinned or Active: after `afterId` (null is the top), or to `order`. */
  order(id: string, to: { afterId: string | null } | { order: number }): SessionRow {
    const row = this.changeable(id);
    const section = sessionSection(toSession(row, []), Date.now(), false);
    if (section !== SessionSection.Pinned && section !== SessionSection.Active) {
      throw invalid('the Session is not pinned or active and cannot be reordered');
    }
    const pinned = section === SessionSection.Pinned;
    let place: number;
    if ('order' in to) {
      place = to.order;
    } else {
      const others = this.sectionRows(section).filter((one) => one.id !== id);
      const at = to.afterId === null ? -1 : others.findIndex((one) => one.id === to.afterId);
      if (to.afterId !== null && at === -1)
        throw new ApiError(404, ErrorCode.NotFound, 'no such Session in its section');
      const key = (one: SessionRow | undefined) =>
        one === undefined ? null : pinned ? (one.pinOrder ?? 0) : (one.activeOrder ?? Date.parse(one.lastActiveAt));
      place = orderBetween(key(others[at]), key(others[at + 1]), pinned ? 1 : -1);
    }
    return this.sessions.write(id, pinned ? { pinOrder: place } : { activeOrder: place });
  }

  /** Marks the Session done. Refused while its run goes, waits on the operator, or a message is queued. */
  settle(id: string): SessionRow {
    const row = this.changeable(id);
    if (row.settledAt !== null) return row;
    if (this.runs.get(id) || row.state === SessionState.Working) {
      throw invalid(
        row.state === SessionState.WaitingApproval || row.state === SessionState.WaitingInput
          ? 'the Session is waiting on an Approval or a question. Answer it before settling.'
          : 'the Session is still running. Stop it before settling.',
      );
    }
    if (this.sessions.queuedFor(id).length > 0) {
      throw invalid('the Session has a queued message. Send it or take it back before settling.');
    }
    return this.announceSettled(this.sessions.write(id, this.settled(new Date().toISOString(), SettledBy.Operator)));
  }

  private readonly settledListeners: ((row: SessionRow) => void)[] = [];

  /** Hears each Session that settles, by the operator or by auto-settle. */
  onSettled(listener: (row: SessionRow) => void): void {
    this.settledListeners.push(listener);
  }

  private announceSettled(row: SessionRow): SessionRow {
    for (const listener of this.settledListeners) listener(row);
    return row;
  }

  /** Reopens a settled Session at the top of Active; auto-settle leaves it until its next message. */
  unsettle(id: string): SessionRow {
    const row = this.changeable(id);
    if (row.settledAt === null) return row;
    return this.sessions.write(id, this.reopened());
  }

  /** Hides the Session until `until`. A settled Session reopens; a pin stays. */
  snooze(id: string, until: string): SessionRow {
    const row = this.changeable(id);
    const now = Date.now();
    if (Date.parse(until) <= now) throw validationFailed(`the wake time ${until} is not in the future`);
    if (row.state === SessionState.WaitingApproval) {
      throw invalid('the Session is waiting on an Approval and cannot be snoozed');
    }
    if (this.sessions.queuedFor(id).length > 0) throw invalid('the Session has a queued message and cannot be snoozed');
    return this.sessions.write(id, {
      snoozedAt: new Date(now).toISOString(),
      snoozedUntil: new Date(until).toISOString(),
      ...(row.settledAt === null ? {} : this.reopened()),
    });
  }

  wake(id: string): SessionRow {
    this.changeable(id);
    return this.sessions.write(id, { snoozedAt: null, snoozedUntil: null });
  }

  /**
   * Out of the inbox and the search. A run going stops, and a queued message goes. Its side chats are archived with it
   * (docs/specs/side-chats.md).
   */
  archive(id: string): SessionRow {
    const row = this.sessions.get(id);
    if (row.archivedAt !== null) throw invalid('the Session is already archived');
    const at = new Date().toISOString();
    for (const chat of this.sessions.sideChatsOf(id)) {
      if (chat.archivedAt !== null) continue;
      if (this.runs.get(chat.id)) this.runtime.stop(chat.id);
      this.sessions.clearQueue(chat.id);
      this.sessions.write(chat.id, { archivedAt: at });
    }
    if (this.runs.get(id)) this.runtime.stop(id);
    this.sessions.clearQueue(id);
    return this.sessions.write(id, { archivedAt: at });
  }

  /** Back in the inbox, with the side chats archived with it. */
  unarchive(id: string): SessionRow {
    const row = this.sessions.get(id);
    if (row.archivedAt === null) throw invalid('the Session is not archived');
    for (const chat of this.sessions.sideChatsOf(id)) {
      if (chat.archivedAt === row.archivedAt) this.sessions.write(chat.id, { archivedAt: null });
    }
    return this.sessions.write(id, { archivedAt: null });
  }

  /**
   * Settles a Session auto-settle picked, if `stillDue` holds for the row as it stands now: a message or a reopen that
   * landed while the job read the Git host wins.
   */
  autoSettle(id: string, stillDue: (row: SessionRow) => { at: string; by: SettledBy } | null): SessionRow | null {
    const row = this.store.db.select().from(sessions).where(eq(sessions.id, id)).get();
    if (!row || this.runs.get(id)) return null;
    const due = stillDue(row);
    if (due === null) return null;
    return this.announceSettled(this.sessions.write(id, this.settled(due.at, due.by)));
  }

  /** The values a settle writes: out of Pinned, off its Active place, awake. */
  private settled(at: string, by: SettledBy): Partial<SessionRow> {
    return {
      settledAt: at,
      settledBy: by,
      reopenedAt: null,
      pinnedAt: null,
      pinOrder: null,
      activeOrder: null,
      snoozedAt: null,
      snoozedUntil: null,
    };
  }

  private reopened(): Partial<SessionRow> {
    return { settledAt: null, settledBy: null, reopenedAt: new Date().toISOString() };
  }

  private changeable(id: string): SessionRow {
    const row = this.sessions.get(id);
    refuseArchived(row, 'changes');
    return row;
  }

  /** The unarchived Sessions of Pinned or Active, in that section's order. */
  private sectionRows(section: SessionSection.Pinned | SessionSection.Active): SessionRow[] {
    const now = Date.now();
    const rows = this.store.db
      .select()
      .from(sessions)
      .where(
        and(
          isNull(sessions.archivedAt),
          isNull(sessions.settledAt),
          section === SessionSection.Pinned ? isNotNull(sessions.pinnedAt) : isNull(sessions.pinnedAt),
        ),
      )
      .all()
      .filter((row) => !isSnoozed({ snoozed_until: row.snoozedUntil }, now));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return sortSection(
      section,
      rows.map((row) => toSession(row, [])),
    ).flatMap((session) => byId.get(session.id) ?? []);
  }
}
