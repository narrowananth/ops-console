import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  browserLabel,
  ErrorCode,
  SIGN_IN_CODE_TTL_MS,
  SIGN_IN_IDLE_EXPIRY_MS,
  type SignIn,
  type SignInMade,
} from '@ops-console/shared';
import { and, desc, eq, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { signIns } from '../db/schema';
import { STORE, type Store } from '../db/store';

type Row = typeof signIns.$inferSelect;

/** A request extends a Sign-in's life, written at most this often. */
const SEEN_WRITE_GAP_MS = 60_000;

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

/**
 * Sign-in codes: what `ops-console open` puts in the URL in place of the session token. One use, 60 seconds, in
 * memory, so a code on a command line is worthless by the time anyone could reuse it.
 */
export class SignInCodes {
  private readonly codes = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  make(): { code: string; expiresAt: number } {
    const now = this.now();
    for (const [k, until] of this.codes) if (until <= now) this.codes.delete(k);
    const code = randomBytes(24).toString('base64url');
    const expiresAt = now + SIGN_IN_CODE_TTL_MS;
    this.codes.set(hash(code), expiresAt);
    return { code, expiresAt };
  }

  /** Uses a code up; false for a wrong, used or old one. */
  redeem(code: string): boolean {
    const k = hash(code.trim());
    const until = this.codes.get(k);
    this.codes.delete(k);
    return until !== undefined && until > this.now();
  }
}

/**
 * Sign-ins (ADR 0003): browsers on the console's machine, each with its own token kept as a hash, so a tab stays signed
 * in across a restart and can be signed out alone. A Sign-in is a Loopback client.
 */
@Injectable()
export class SignIns {
  private readonly endListeners: ((id: string) => void)[] = [];

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
  ) {}

  onEnd(listener: (id: string) => void): void {
    this.endListeners.push(listener);
  }

  create(userAgent: string | null, jkt: string | null): SignInMade {
    const token = randomBytes(32).toString('base64url');
    const row = this.store.write((tx) =>
      tx
        .insert(signIns)
        .values({
          id: `si_${randomBytes(9).toString('base64url')}`,
          tokenHash: hash(token),
          userAgent,
          dpopJkt: jkt,
        })
        .returning()
        .get(),
    );
    this.publish(row.id, 'signed_in');
    return { token, sign_in: view(row, row.id) };
  }

  /** The Sign-in a token names, its last use extended; null for a wrong, signed-out or idle one, or a missing proof. */
  authenticate(token: string, proven: (jkt: string) => boolean): string | null {
    const row = this.store.db
      .select()
      .from(signIns)
      .where(eq(signIns.tokenHash, hash(token)))
      .get();
    const now = Date.now();
    if (!row || !live(row, now)) return null;
    if (row.dpopJkt !== null && !proven(row.dpopJkt)) return null;
    if (now - Date.parse(row.lastSeenAt) >= SEEN_WRITE_GAP_MS) {
      this.store.write((tx) =>
        tx
          .update(signIns)
          .set({ lastSeenAt: new Date(now).toISOString() })
          .where(eq(signIns.id, row.id))
          .run(),
      );
    }
    return row.id;
  }

  /** Whether the Sign-in `id` still holds, for a ticket issued to it. */
  active(id: string): boolean {
    const row = this.store.db.select().from(signIns).where(eq(signIns.id, id)).get();
    return row !== undefined && live(row, Date.now());
  }

  /** Live Sign-ins, the newest first; ended ones are deleted as the list is read. */
  list(currentId: string | null): SignIn[] {
    const cutoff = new Date(Date.now() - SIGN_IN_IDLE_EXPIRY_MS).toISOString();
    this.store.write((tx) =>
      tx
        .delete(signIns)
        .where(or(lte(signIns.lastSeenAt, cutoff), isNotNull(signIns.revokedAt)))
        .run(),
    );
    return this.store.db
      .select()
      .from(signIns)
      .orderBy(desc(signIns.lastSeenAt))
      .all()
      .map((row) => view(row, currentId));
  }

  /** Signs one browser out. */
  end(id: string): void {
    const row = this.store.write((tx) =>
      tx
        .update(signIns)
        .set({ revokedAt: new Date().toISOString() })
        .where(and(eq(signIns.id, id), isNull(signIns.revokedAt)))
        .returning()
        .get(),
    );
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such sign-in. It may have ended already.');
    this.ended(id);
  }

  /** Signs out every browser but `keepId`; the count. */
  endAllBut(keepId: string | null): number {
    const at = new Date().toISOString();
    const rows = this.store.write((tx) =>
      tx
        .update(signIns)
        .set({ revokedAt: at })
        .where(and(isNull(signIns.revokedAt), keepId === null ? undefined : ne(signIns.id, keepId)))
        .returning()
        .all(),
    );
    for (const row of rows) this.ended(row.id);
    return rows.length;
  }

  private ended(id: string): void {
    this.publish(id, 'signed_out');
    for (const listener of this.endListeners) listener(id);
  }

  private publish(id: string, change: 'signed_in' | 'signed_out'): void {
    this.hub.publish({ event: 'sign_in.changed', at: new Date().toISOString(), data: { id, change } }, 'loopback');
  }
}

function live(row: Row, now: number): boolean {
  return row.revokedAt === null && now - Date.parse(row.lastSeenAt) <= SIGN_IN_IDLE_EXPIRY_MS;
}

function view(row: Row, currentId: string | null): SignIn {
  return {
    id: row.id,
    label: browserLabel(row.userAgent),
    created_at: row.createdAt,
    last_seen_at: row.lastSeenAt,
    current: row.id === currentId,
    bound: row.dpopJkt !== null,
  };
}
