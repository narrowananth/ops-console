import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DATA_DIR } from '../common/data-dir';
import { guestShares } from '../db/schema';
import { STORE, type Store } from '../db/store';

export type GuestShareRow = typeof guestShares.$inferSelect;

/**
 * Guest tokens: a Guest link's id signed with a key made once per data folder and readable by the operator only. The
 * token is never stored, so a copy of the database names no working link. Part of Remote access, since the auth
 * middleware checks one on every guest request.
 */
@Injectable()
export class GuestTokens {
  private key: Buffer | null = null;

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(STORE) private readonly store: Store,
  ) {}

  token(shareId: string): string {
    return `${shareId}.${this.sign(shareId)}`;
  }

  /** The share a Guest token names while it is live; null for a wrong, expired or revoked one. */
  verify(token: string): GuestShareRow | null {
    const [id, signature, extra] = token.split('.');
    if (!id || !signature || extra !== undefined) return null;
    const expected = Buffer.from(this.sign(id));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const row = this.store.db.select().from(guestShares).where(eq(guestShares.id, id)).get();
    if (!row || row.revokedAt !== null || Date.parse(row.expiresAt) <= Date.now()) return null;
    return row;
  }

  private sign(id: string): string {
    return createHmac('sha256', this.signingKey()).update(id).digest('base64url');
  }

  private signingKey(): Buffer {
    if (this.key) return this.key;
    const file = path.join(this.dataDir, 'guest-link.key');
    if (existsSync(file)) {
      this.key = readFileSync(file);
    } else {
      this.key = randomBytes(32);
      mkdirSync(this.dataDir, { recursive: true });
      writeFileSync(file, this.key, { mode: 0o600 });
    }
    return this.key;
  }
}
