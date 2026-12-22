import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  APPROVAL_WAIT_MS,
  browserLabel,
  DEVICE_IDLE_EXPIRY_MS,
  ErrorCode,
  type PairedDevice,
  PairedDeviceChange,
  PairedDeviceKind,
  type PairedDeviceRoute,
  PairedDeviceState,
  Scope,
} from '@ops-console/shared';
import { and, desc, eq, isNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { pairedDevices } from '../db/schema';
import { STORE, type Store } from '../db/store';
import type { DeviceIdentity } from './principal';

type Row = typeof pairedDevices.$inferSelect;

/** A request extends a device's life, written at most this often. */
const SEEN_WRITE_GAP_MS = 60_000;

/** Crockford's base32, as the typed Pairing code: no look-alikes to misread between two screens. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const scopesColumn = z.array(z.enum(Scope));

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The code the device and the console's machine both show, from the token's hash: `K7QF-M2XP`. */
function verificationCode(tokenHash: string): string {
  let code = '';
  for (let at = 0; at < 8; at++) {
    code += CODE_ALPHABET[Number.parseInt(tokenHash.slice(at * 2, at * 2 + 2), 16) % CODE_ALPHABET.length];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function stateOf(row: Row, now: number): PairedDeviceState {
  if (row.revokedAt !== null) return PairedDeviceState.Revoked;
  if (row.approvedAt === null) return PairedDeviceState.Pending;
  if (now - Date.parse(row.lastSeenAt) > DEVICE_IDLE_EXPIRY_MS) return PairedDeviceState.Expired;
  return PairedDeviceState.Active;
}

/** Paired devices and their Device tokens (ADR 0003). The daemon keeps only each token's SHA-256. */
@Injectable()
export class PairedDevices {
  /** Called with a device's id when it stops being active, so its open sockets close. */
  private readonly endListeners: ((id: string) => void)[] = [];

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
  ) {}

  onEnd(listener: (id: string) => void): void {
    this.endListeners.push(listener);
  }

  /** Writes a new device and returns its Device token, which appears here and nowhere else. */
  create(input: {
    name: string;
    scopes: readonly Scope[];
    route: PairedDeviceRoute;
    userAgent: string | null;
    address: string | null;
    /** The device waits for approval on the console's machine before it may do anything. */
    pending: boolean;
    /** The Device key the token is bound to; null for a plain bearer token. */
    jkt: string | null;
    kind?: PairedDeviceKind;
  }): { token: string; device: PairedDevice } {
    const token = randomBytes(32).toString('base64url');
    const scopes = [...new Set([Scope.Read, ...input.scopes])];
    const row = this.store.write((tx) =>
      tx
        .insert(pairedDevices)
        .values({
          id: `dev_${randomBytes(9).toString('base64url')}`,
          name: input.name,
          tokenHash: hashToken(token),
          scopes: JSON.stringify(scopes),
          route: input.route,
          userAgent: input.userAgent,
          lastAddress: input.address,
          approvedAt: input.pending ? null : new Date().toISOString(),
          dpopJkt: input.jkt,
          kind: input.kind ?? PairedDeviceKind.Browser,
        })
        .returning()
        .get(),
    );
    const waits = input.pending ? ', waiting for approval' : '';
    this.logAction(`pair ${row.name} (${row.id}) with ${scopes.join(', ')} over ${row.route}${waits}`);
    this.changed(row, input.pending ? PairedDeviceChange.Requested : PairedDeviceChange.Paired);
    return { token, device: this.view(row, row.id) };
  }

  /** Lets a pending device in. A wait that ran out left no row: 404. */
  approve(id: string): PairedDevice {
    this.dropEndedWaits();
    const row = this.row(id);
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such device. Its wait may have ended; pair it again.');
    const now = new Date().toISOString();
    const approved = this.store.write((tx) =>
      tx
        .update(pairedDevices)
        .set({ approvedAt: now, lastSeenAt: now })
        .where(and(eq(pairedDevices.id, id), isNull(pairedDevices.approvedAt), isNull(pairedDevices.revokedAt)))
        .returning()
        .get(),
    );
    if (!approved) throw new ApiError(409, ErrorCode.InvalidState, `${row.name} is not waiting for approval.`);
    this.logAction(`approve ${row.name} (${row.id})`);
    this.changed(approved, PairedDeviceChange.Approved);
    return this.view(approved, null);
  }

  /**
   * The device a Device token names, its last use extended, and whether it still waits for approval; null for a wrong,
   * revoked or expired token, a wait that ran out, or a bound token without its Device key's proof.
   */
  authenticate(
    token: string,
    address: string | null,
    proven: (jkt: string) => boolean,
  ): { device: DeviceIdentity; pending: boolean } | null {
    this.dropEndedWaits();
    const row = this.store.db
      .select()
      .from(pairedDevices)
      .where(eq(pairedDevices.tokenHash, hashToken(token)))
      .get();
    const now = Date.now();
    const state = row ? stateOf(row, now) : null;
    if (!row || (state !== PairedDeviceState.Active && state !== PairedDeviceState.Pending)) return null;
    if (row.dpopJkt !== null && !proven(row.dpopJkt)) return null;
    if (now - Date.parse(row.lastSeenAt) >= SEEN_WRITE_GAP_MS || row.lastAddress !== address) {
      this.store.write((tx) =>
        tx
          .update(pairedDevices)
          .set({ lastSeenAt: new Date(now).toISOString(), lastAddress: address })
          .where(eq(pairedDevices.id, row.id))
          .run(),
      );
    }
    return { device: this.identity(row), pending: state === PairedDeviceState.Pending };
  }

  /** The device `id` while it is active, for a socket that checks it again. */
  active(id: string): DeviceIdentity | null {
    const row = this.row(id);
    return row && stateOf(row, Date.now()) === PairedDeviceState.Active ? this.identity(row) : null;
  }

  list(currentId: string | null): PairedDevice[] {
    this.dropEndedWaits();
    return this.store.db
      .select()
      .from(pairedDevices)
      .orderBy(desc(pairedDevices.createdAt))
      .all()
      .map((row) => this.view(row, currentId));
  }

  count(state: PairedDeviceState.Active | PairedDeviceState.Pending): number {
    return this.list(null).filter((device) => device.state === state).length;
  }

  get(id: string, currentId: string | null): PairedDevice {
    const row = this.row(id);
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such paired device');
    return this.view(row, currentId);
  }

  rename(id: string, name: string): PairedDevice {
    const row = this.store.write((tx) =>
      tx.update(pairedDevices).set({ name }).where(eq(pairedDevices.id, id)).returning().get(),
    );
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such paired device');
    this.changed(row, PairedDeviceChange.Renamed);
    return this.view(row, null);
  }

  /** Revokes an active device; denies a pending one; removes an expired or revoked one. */
  end(id: string): void {
    this.dropEndedWaits();
    const row = this.row(id);
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such paired device');
    const state = stateOf(row, Date.now());
    if (state === PairedDeviceState.Active) {
      const revoked = this.store.write((tx) =>
        tx
          .update(pairedDevices)
          .set({ revokedAt: new Date().toISOString() })
          .where(eq(pairedDevices.id, id))
          .returning()
          .get(),
      );
      if (!revoked) return;
      this.logAction(`revoke ${row.name} (${row.id})`);
      this.changed(revoked, PairedDeviceChange.Revoked);
    } else {
      this.store.write((tx) => tx.delete(pairedDevices).where(eq(pairedDevices.id, id)).run());
      const denied = state === PairedDeviceState.Pending;
      if (denied) this.logAction(`deny ${row.name} (${row.id})`);
      this.removed(row, denied ? PairedDeviceChange.Denied : PairedDeviceChange.Removed);
    }
    for (const listener of this.endListeners) listener(id);
  }

  /** Revokes every active device, for Sign out all other devices; the count revoked. */
  revokeAll(): number {
    const ended = this.list(null).filter((device) => device.state === PairedDeviceState.Active);
    for (const device of ended) this.end(device.id);
    return ended.length;
  }

  /** A device whose wait for approval ran out leaves no row: its pairing is void, as an unused code is. */
  private dropEndedWaits(): void {
    const cutoff = new Date(Date.now() - APPROVAL_WAIT_MS).toISOString();
    const dropped = this.store.write((tx) =>
      tx
        .delete(pairedDevices)
        .where(and(isNull(pairedDevices.approvedAt), lte(pairedDevices.createdAt, cutoff)))
        .returning()
        .all(),
    );
    for (const row of dropped) this.removed(row, PairedDeviceChange.Removed);
  }

  private row(id: string): Row | undefined {
    return this.store.db.select().from(pairedDevices).where(eq(pairedDevices.id, id)).get();
  }

  private identity(row: Row): DeviceIdentity {
    return {
      id: row.id,
      name: row.name,
      scopes: scopesColumn.parse(JSON.parse(row.scopes)),
      route: row.route,
      kind: row.kind,
    };
  }

  private view(row: Row, currentId: string | null): PairedDevice {
    return {
      id: row.id,
      name: row.name,
      scopes: scopesColumn.parse(JSON.parse(row.scopes)),
      route: row.route,
      kind: row.kind,
      state: stateOf(row, Date.now()),
      created_at: row.createdAt,
      last_seen_at: row.lastSeenAt,
      last_address: row.lastAddress,
      verification_code: verificationCode(row.tokenHash),
      approval_expires_at:
        row.approvedAt === null ? new Date(Date.parse(row.createdAt) + APPROVAL_WAIT_MS).toISOString() : null,
      approved_at: row.approvedAt,
      current: row.id === currentId,
      client: browserLabel(row.userAgent),
      bound: row.dpopJkt !== null,
    };
  }

  private changed(row: Row, change: PairedDeviceChange): void {
    this.hub.publish(
      {
        event: 'paired_device.changed',
        at: new Date().toISOString(),
        data: { id: row.id, state: stateOf(row, Date.now()), change, name: row.name },
      },
      'loopback',
    );
  }

  private removed(row: Row, change: PairedDeviceChange): void {
    this.hub.publish(
      {
        event: 'paired_device.changed',
        at: new Date().toISOString(),
        data: { id: row.id, state: 'removed', change, name: row.name },
      },
      'loopback',
    );
  }

  /** Each pairing, approval, denial and revoke is an Action Log row, so a change the agent made shows like the operator's own. */
  private logAction(command: string): void {
    const id = this.actions.start({
      sessionId: null,
      kind: ActionKind.Access,
      target: 'remote access',
      command,
      actor: ActionActor.Operator,
    });
    this.actions.finish(id, ActionOutcome.Ok);
  }
}
