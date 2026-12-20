import { createHash, randomBytes, randomInt } from 'node:crypto';
import { ErrorCode, PAIRING_CODE_TTL_MS, Scope, SOCKET_TICKET_TTL_MS } from '@ops-console/shared';
import { ApiError } from '../common/errors';

/** Crockford's base32: no I, L, O or U, so a typed code has no look-alikes. 10 letters carry 50 bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TYPED_LENGTH = 10;

/** Wrong codes allowed on the Remote port in a minute; per port, since Tailscale Serve sends every request from loopback. */
const WRONG_CODES_PER_MINUTE = 10;
const MINUTE_MS = 60_000;

type Waiting = { scopes: Scope[]; label: string | null; expiresAt: number; keys: [string, string] };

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

/** Pairing codes, in memory only: a restart voids every one not yet used (ADR 0003). */
export class PairingCodes {
  private readonly waiting = new Map<string, Waiting>();
  private wrong: number[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  /** A link secret and a typed code, both valid 10 minutes and together once. */
  make(scopes: readonly Scope[], label: string | null): { secret: string; typed: string; expiresAt: number } {
    this.sweep();
    const secret = randomBytes(32).toString('base64url');
    const typed = Array.from({ length: TYPED_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const entry: Waiting = {
      scopes: [...new Set([Scope.Read, ...scopes])],
      label,
      expiresAt: this.now() + PAIRING_CODE_TTL_MS,
      keys: [key(secret), key(typed)],
    };
    for (const k of entry.keys) this.waiting.set(k, entry);
    return { secret, typed: grouped(typed), expiresAt: entry.expiresAt };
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
    const trimmed = code.trim();
    const entry = this.waiting.get(key(trimmed)) ?? this.waiting.get(key(normalizeTyped(trimmed)));
    if (!entry || entry.expiresAt <= now) {
      this.wrong.push(now);
      throw new ApiError(401, ErrorCode.PairingCodeInvalid, 'That code is wrong, used or expired. Make a new one.');
    }
    for (const k of entry.keys) this.waiting.delete(k);
    return { scopes: entry.scopes, label: entry.label };
  }

  private sweep(): void {
    const now = this.now();
    for (const [k, entry] of this.waiting) if (entry.expiresAt <= now) this.waiting.delete(k);
  }
}

/** Socket tickets: 30 seconds, one socket, in memory. */
export class SocketTickets {
  private readonly tickets = new Map<string, { deviceId: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(deviceId: string): { ticket: string; expiresAt: number } {
    const now = this.now();
    for (const [k, held] of this.tickets) if (held.expiresAt <= now) this.tickets.delete(k);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = now + SOCKET_TICKET_TTL_MS;
    this.tickets.set(key(ticket), { deviceId, expiresAt });
    return { ticket, expiresAt };
  }

  /** The device a ticket was issued to, once; null for a wrong, used or old ticket. */
  redeem(ticket: string): string | null {
    const k = key(ticket);
    const held = this.tickets.get(k);
    if (!held) return null;
    this.tickets.delete(k);
    return held.expiresAt > this.now() ? held.deviceId : null;
  }
}
