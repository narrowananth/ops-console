import { Inject, Injectable } from '@nestjs/common';
import { type Draft, sessionOfDraft } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { WsHub } from '../common/ws-hub';
import { drafts, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';

@Injectable()
export class DraftsService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
  ) {}

  /** Every draft a window may take, with those sent or cleared as null, so one that was away drops its copy. */
  list(): Draft[] {
    return this.store.db
      .select()
      .from(drafts)
      .all()
      .map((row) => ({
        key: row.key,
        value: row.value === null ? null : (JSON.parse(row.value) as unknown),
        changed_at: row.changedAt,
      }));
  }

  /** Keeps the draft and tells the other windows; false when a newer change is kept or its Session is gone. */
  save({ key, value, changed_at }: Draft): boolean {
    const sessionId = sessionOfDraft(key);
    const { db } = this.store;
    if (sessionId !== null && !db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get())
      return false;
    const kept = db.select({ changedAt: drafts.changedAt }).from(drafts).where(eq(drafts.key, key)).get();
    if (kept && kept.changedAt >= changed_at) return false;
    const next = { value: value == null ? null : JSON.stringify(value), changedAt: changed_at };
    db.insert(drafts)
      .values({ key, sessionId, ...next })
      .onConflictDoUpdate({ target: drafts.key, set: next })
      .run();
    this.hub.publish({ event: 'draft.changed', at: new Date().toISOString(), data: { key, value, changed_at } });
    return true;
  }
}
