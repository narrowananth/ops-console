import { Inject, Injectable } from '@nestjs/common';
import { type Draft, sessionOfDraft } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { WsHub } from '../common/ws-hub';
import { drafts, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { maskJsonText } from '../secrets/secret-values';

/** A draft with a stored secret in it stays in the window that wrote it: another would show it masked, then save that. */
const holdsSecret = (json: string | null) => json !== null && maskJsonText(json) !== json;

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
      .filter((row) => !holdsSecret(row.value))
      .map((row) => ({
        key: row.key,
        value: row.value === null ? null : (JSON.parse(row.value) as unknown),
        changed_at: row.changedAt,
      }));
  }

  /** Keeps the draft and tells the other windows; false when a newer change is kept or its Session is gone. */
  save({ key, value: written, changed_at }: Draft): boolean {
    // One with a stored secret is kept as cleared: the secret stays out of the database, and other windows drop the
    // copy they had.
    const value = holdsSecret(JSON.stringify(written ?? null)) ? null : written;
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
