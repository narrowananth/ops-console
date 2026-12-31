import { eq } from 'drizzle-orm';
import { sessionRounds } from '../db/schema';
import type { Db, Tx } from '../db/store';

export type Round = typeof sessionRounds.$inferSelect;

/** The Session's current Round; null for any Session but a PR Session. */
export const roundOf = (db: Db | Tx, sessionId: string): Round | null =>
  db.select().from(sessionRounds).where(eq(sessionRounds.sessionId, sessionId)).get() ?? null;
