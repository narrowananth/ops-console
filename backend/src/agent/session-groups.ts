import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  isSnoozed,
  orderBetween,
  SESSION_GROUPS_DEFAULTS,
  type SessionGroup,
  type SessionGroupsSetting,
  SessionState,
  sessionGroupsSettingSchema,
} from '@ops-console/shared';
import { asc, eq } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import { sessionGroups, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { refuseArchived, type SessionRow, SessionsService } from './sessions.service';

export const SESSION_GROUPS_KEY = 'session_groups';

type GroupRow = typeof sessionGroups.$inferSelect;

/** Where Sessions go: an existing group, or the listed group of a name (a new one when none is listed). */
export type GroupTarget = { groupId: string; afterId?: string | null } | { name: string; icon?: string | null };

const notFound = (what: string) => new ApiError(404, ErrorCode.NotFound, what);

/**
 * Session groups (docs/specs/session-groups.md): Sessions with a shared goal kept together in the inbox, across Repos,
 * as t3code's thread groups. A group lives while it has Sessions; the last one out removes it.
 */
@Injectable()
export class SessionGroups {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({
      key: SESSION_GROUPS_KEY,
      schema: sessionGroupsSettingSchema,
      default: SESSION_GROUPS_DEFAULTS,
    });
    // A group whose last Session was deleted goes with it.
    sessions.onRemoved((_id, row) => {
      if (row.groupId !== null) this.dropIfEmpty(row.groupId);
    });
  }

  setting(): SessionGroupsSetting {
    return this.settings.get(SESSION_GROUPS_KEY, sessionGroupsSettingSchema);
  }

  enabled(): boolean {
    return this.setting().enabled;
  }

  /** Every group, in its order, with how many Sessions it holds and how many are open. */
  list(): SessionGroup[] {
    const members = this.store.db
      .select({ groupId: sessions.groupId, settledAt: sessions.settledAt, archivedAt: sessions.archivedAt })
      .from(sessions)
      .all();
    return this.rows().map((row) => {
      const mine = members.filter((one) => one.groupId === row.id && one.archivedAt === null);
      return {
        id: row.id,
        name: row.name,
        icon: row.icon,
        position: row.position,
        created_at: row.createdAt,
        sessions: mine.length,
        open: mine.filter((one) => one.settledAt === null).length,
      };
    });
  }

  get(id: string): SessionGroup {
    const found = this.list().find((group) => group.id === id);
    if (!found) throw notFound('no such Session group');
    return found;
  }

  /** A new group, last among groups, with `sessionIds` in it. */
  create(name: string, icon: string | null, sessionIds: string[]): SessionGroup {
    const id = this.insert(name, icon);
    if (sessionIds.length > 0) this.join(sessionIds, { groupId: id });
    return this.get(id);
  }

  /**
   * Puts Sessions into a group, after `afterId` or last, in the order given. A name joins the listed group of that name
   * (one with an open Session), else a new one: a settled group's name makes a separate group, as in t3code. A
   * Session that joins a group whose open Sessions are all snoozed is snoozed with them until the latest wake, unless
   * it waits on the operator. The groups it left lose it, and one left empty goes.
   */
  join(sessionIds: string[], target: GroupTarget): SessionGroup {
    const rows = sessionIds.map((id) => this.sessions.get(id));
    for (const row of rows) refuseArchived(row, 'changes');
    const groupId =
      'groupId' in target
        ? this.row(target.groupId).id
        : (this.listedByName(target.name)?.id ?? this.insert(target.name, target.icon ?? null));
    const members = this.members(groupId).filter((one) => !sessionIds.includes(one.id));
    const afterId = 'groupId' in target ? target.afterId : undefined;
    const at =
      afterId === undefined
        ? members.length - 1
        : afterId === null
          ? -1
          : members.findIndex((one) => one.id === afterId);
    if (afterId !== undefined && afterId !== null && at === -1) throw notFound('no such Session in the group');
    let before = members[at]?.groupOrder ?? null;
    const after = members[at + 1]?.groupOrder ?? null;
    const wake = this.sharedSnooze(groupId, sessionIds);
    const left = new Set(rows.flatMap((row) => (row.groupId !== null && row.groupId !== groupId ? [row.groupId] : [])));
    for (const row of rows) {
      const order = orderBetween(before, after, 1);
      before = order;
      const asleep =
        wake !== null && row.state !== SessionState.WaitingInput && row.state !== SessionState.WaitingApproval;
      this.sessions.write(row.id, {
        groupId,
        groupOrder: order,
        ...(asleep && row.settledAt === null ? { snoozedAt: new Date().toISOString(), snoozedUntil: wake } : {}),
      });
    }
    for (const id of left) this.dropIfEmpty(id);
    this.changed(groupId);
    return this.get(groupId);
  }

  /** Remove from group. A group left with no Session goes. */
  leave(sessionIds: string[]): void {
    const left = new Set<string>();
    for (const id of sessionIds) {
      const row = this.sessions.get(id);
      if (row.groupId === null) continue;
      left.add(row.groupId);
      this.sessions.write(id, { groupId: null, groupOrder: null });
    }
    for (const id of left) this.dropIfEmpty(id);
  }

  /** Edit group (name and icon), or move it among groups: after `afterId`, null for first. */
  update(id: string, change: { name?: string; icon?: string | null; afterId?: string | null }): SessionGroup {
    this.row(id);
    let position: number | undefined;
    if (change.afterId !== undefined) {
      const others = this.rows().filter((one) => one.id !== id);
      const at = change.afterId === null ? -1 : others.findIndex((one) => one.id === change.afterId);
      if (change.afterId !== null && at === -1) throw notFound('no such Session group');
      position = orderBetween(others[at]?.position ?? null, others[at + 1]?.position ?? null, 1);
    }
    this.store.write((tx) => {
      tx.update(sessionGroups)
        .set({
          ...(change.name !== undefined ? { name: change.name } : {}),
          ...(change.icon !== undefined ? { icon: change.icon } : {}),
          ...(position !== undefined ? { position } : {}),
        })
        .where(eq(sessionGroups.id, id))
        .run();
    });
    this.changed(id);
    return this.get(id);
  }

  /** Ungroup: every Session of the group, archived ones too, lists on its own again, and the group goes. */
  ungroup(id: string): void {
    this.row(id);
    for (const member of this.members(id, true)) this.sessions.write(member.id, { groupId: null, groupOrder: null });
    this.remove(id);
  }

  /**
   * A Session another one started (a spawned Session, a fork) joins its starter's group. A starter in no group makes a
   * new group named after it, and both join; a Session taken out of a group therefore starts a new one with its next.
   */
  adopt(starterId: string, startedIds: string[]): void {
    if (!this.enabled() || startedIds.length === 0) return;
    const starter = this.sessions.get(starterId);
    if (starter.groupId !== null) {
      this.join(startedIds, { groupId: starter.groupId });
      return;
    }
    const id = this.insert(starter.title, null);
    this.join([starterId, ...startedIds], { groupId: id });
  }

  private sharedSnooze(groupId: string, joining: string[]): string | null {
    const now = Date.now();
    const open = this.members(groupId).filter(
      (one) => !joining.includes(one.id) && one.settledAt === null && one.archivedAt === null,
    );
    if (open.length === 0) return null;
    if (!open.every((one) => isSnoozed({ snoozed_until: one.snoozedUntil }, now))) return null;
    return open.map((one) => one.snoozedUntil ?? '').reduce((latest, one) => (one > latest ? one : latest));
  }

  private listedByName(name: string): SessionGroup | undefined {
    const wanted = name.trim().toLowerCase();
    return this.list().find((group) => group.open > 0 && group.name.trim().toLowerCase() === wanted);
  }

  private insert(name: string, icon: string | null): string {
    const id = randomUUID();
    const last = this.rows().at(-1);
    this.store.write((tx) => {
      tx.insert(sessionGroups)
        .values({ id, name, icon, position: orderBetween(last?.position ?? null, null, 1) })
        .run();
    });
    this.changed(id);
    return id;
  }

  private dropIfEmpty(id: string): void {
    if (this.members(id, true).length === 0) this.remove(id);
  }

  private remove(id: string): void {
    this.store.write((tx) => {
      tx.delete(sessionGroups).where(eq(sessionGroups.id, id)).run();
    });
    this.changed(id);
  }

  private changed(id: string): void {
    this.store.emit('session_group.changed', { group_id: id });
  }

  private members(groupId: string, withArchived = false): SessionRow[] {
    return this.store.db
      .select()
      .from(sessions)
      .where(eq(sessions.groupId, groupId))
      .orderBy(asc(sessions.groupOrder))
      .all()
      .filter((row) => withArchived || row.archivedAt === null);
  }

  private rows(): GroupRow[] {
    return this.store.db.select().from(sessionGroups).orderBy(asc(sessionGroups.position)).all();
  }

  private row(id: string): GroupRow {
    const row = this.store.db.select().from(sessionGroups).where(eq(sessionGroups.id, id)).get();
    if (!row) throw notFound('no such Session group');
    return row;
  }
}
