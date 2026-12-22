import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  ErrorCode,
  MEDIA_TICKET_TTL_MS,
  PAIRING_CODE_TTL_MS,
  PairingCodeChange,
  Scope,
  SOCKET_TICKET_TTL_MS,
  type UnusedPairingCode,
} from '@ops-console/shared';
import { asc, eq, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { pairingCodes } from '../db/schema';
import type { Store } from '../db/store';

/** Crockford's base32: no I, L, O or U, so a typed code has no look-alikes. 10 letters carry 50 bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TYPED_LENGTH = 10;

/** Wrong codes allowed on the Remote port in a minute; per port, since Tailscale Serve sends every request from loopback. */
const WRONG_CODES_PER_MINUTE = 10;
const MINUTE_MS = 60_000;

const scopesColumn = z.array(z.enum(Scope));

const key = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** A typed code as the operator may type it: any case, with or without dashes, O for 0 and I or L for 1. */
export function normalizeTyped(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/** Groups a typed code as K7QF-M2XP-9H. */
function grouped(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}

type Row = typeof pairingCodes.$inferSelect;

/**
 * Pairing codes, as rows holding only the hashes of the link secret and the typed code (ADR 0003). A code survives a
 * restart; a used, cancelled or expired one is deleted.
 */
export class PairingCodes {
  private wrong: number[] = [];

  constructor(
    private readonly store: Store,
    private readonly changed: (id: string, change: PairingCodeChange) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  /** A link secret and a typed code, both valid 10 minutes and together once. */
  make(
    scopes: readonly Scope[],
    label: string | null,
    address: string,
  ): { secret: string; typed: string; code: UnusedPairingCode } {
    this.sweep();
    const secret = randomBytes(32).toString('base64url');
    const typed = Array.from({ length: TYPED_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const row = this.store.write((tx) =>
      tx
        .insert(pairingCodes)
        .values({
          id: `pc_${randomBytes(9).toString('base64url')}`,
          secretHash: key(secret),
          typedHash: key(typed),
          scopes: JSON.stringify([...new Set([Scope.Read, ...scopes])]),
          label,
          address,
          createdAt: new Date(this.now()).toISOString(),
          expiresAt: new Date(this.now() + PAIRING_CODE_TTL_MS).toISOString(),
        })
        .returning()
        .get(),
    );
    this.changed(row.id, PairingCodeChange.Made);
    return { secret, typed: grouped(typed), code: view(row) };
  }

  /** The codes still waiting, soonest to expire first. */
  list(): UnusedPairingCode[] {
    this.sweep();
    return this.store.db.select().from(pairingCodes).orderBy(asc(pairingCodes.expiresAt)).all().map(view);
  }

  /** Cancels a waiting code; 404 when it was used, cancelled or ran out. */
  cancel(id: string): void {
    this.sweep();
    const gone = this.store.write((tx) => tx.delete(pairingCodes).where(eq(pairingCodes.id, id)).returning().get());
    if (!gone) throw new ApiError(404, ErrorCode.NotFound, 'No such code. It may have been used or run out.');
    this.changed(id, PairingCodeChange.Cancelled);
  }

  /**
   * Uses a code up and returns what it grants. A wrong, used or expired code reads the same; after ten wrong ones in a
   * minute every attempt is refused for the rest of it, and codes still waiting stay valid.
   */
  redeem(code: string): { scopes: Scope[]; label: string | null } {
    const now = this.now();
    this.wrong = this.wrong.filter((at) => now - at < MINUTE_MS);
    if (this.wrong.length >= WRONG_CODES_PER_MINUTE) {
      throw new ApiError(429, ErrorCode.RateLimited, 'Too many wrong codes. Wait a minute and try again.');
    }
    this.sweep();
    const trimmed = code.trim();
    const typed = key(normalizeTyped(trimmed));
    const row = this.store.write((tx) =>
      tx
        .delete(pairingCodes)
        .where(or(eq(pairingCodes.secretHash, key(trimmed)), eq(pairingCodes.typedHash, typed)))
        .returning()
        .get(),
    );
    if (!row) {
      this.wrong.push(now);
      throw new ApiError(401, ErrorCode.PairingCodeInvalid, 'That code is wrong, used or expired. Make a new one.');
    }
    this.changed(row.id, PairingCodeChange.Used);
    return { scopes: scopesColumn.parse(JSON.parse(row.scopes)), label: row.label };
  }

  private sweep(): void {
    const now = new Date(this.now()).toISOString();
    this.store.write((tx) => tx.delete(pairingCodes).where(lte(pairingCodes.expiresAt, now)).run());
  }
}

function view(row: Row): UnusedPairingCode {
  return {
    id: row.id,
    label: row.label,
    scopes: scopesColumn.parse(JSON.parse(row.scopes)),
    address: row.address,
    created_at: row.createdAt,
    expires_at: row.expiresAt,
  };
}

/** Who a ticket was issued to: a Paired device, or a browser on this machine holding a Sign-in. */
export type TicketHolder = { kind: 'device'; id: string } | { kind: 'sign_in'; id: string };

/** Socket tickets: 30 seconds, one socket, in memory. */
export class SocketTickets {
  private readonly tickets = new Map<string, { holder: TicketHolder; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(holder: TicketHolder): { ticket: string; expiresAt: number } {
    const now = this.now();
    for (const [k, held] of this.tickets) if (held.expiresAt <= now) this.tickets.delete(k);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = now + SOCKET_TICKET_TTL_MS;
    this.tickets.set(key(ticket), { holder, expiresAt });
    return { ticket, expiresAt };
  }

  /** Who a ticket was issued to, once; null for a wrong, used or old ticket. */
  redeem(ticket: string): TicketHolder | null {
    const k = key(ticket);
    const held = this.tickets.get(k);
    if (!held) return null;
    this.tickets.delete(k);
    return held.expiresAt > this.now() ? held.holder : null;
  }
}

/** A Media ticket's holder: the session token's own client too, as a tab may hold it. */
export type MediaHolder = TicketHolder | { kind: 'session' };

/**
 * Media tickets: for an element that loads a URL itself and sends no header, as `<video>`. Each answers GETs of one
 * path for 5 minutes, any number of times, since a video seeks with many range requests. In memory.
 */
export class MediaTickets {
  private readonly tickets = new Map<string, { holder: MediaHolder; path: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(holder: MediaHolder, path: string): { ticket: string; expiresAt: number } {
    const now = this.now();
    for (const [k, held] of this.tickets) if (held.expiresAt <= now) this.tickets.delete(k);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = now + MEDIA_TICKET_TTL_MS;
    this.tickets.set(key(ticket), { holder, path, expiresAt });
    return { ticket, expiresAt };
  }

  /** Who a ticket was issued to, when it is for `path` and still valid; null otherwise. */
  holder(ticket: string, path: string): MediaHolder | null {
    const held = this.tickets.get(key(ticket));
    if (!held || held.path !== path || held.expiresAt <= this.now()) return null;
    return held.holder;
  }
}
