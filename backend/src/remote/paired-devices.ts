import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  DEVICE_IDLE_EXPIRY_MS,
  ErrorCode,
  type PairedDevice,
  type PairedDeviceRoute,
  PairedDeviceState,
  Scope,
} from '@ops-console/shared';
import { desc, eq } from 'drizzle-orm';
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

const scopesColumn = z.array(z.enum(Scope));

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function stateOf(row: Row, now: number): PairedDeviceState {
  if (row.revokedAt !== null) return PairedDeviceState.Revoked;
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
        })
        .returning()
        .get(),
    );
    this.logAction(`pair ${row.name} (${row.id}) with ${scopes.join(', ')} over ${row.route}`);
    this.changed(row, PairedDeviceState.Active);
    return { token, device: this.view(row, row.id) };
  }

  /** The active device a Device token names, its last use extended; null for a wrong, revoked or expired token. */
  authenticate(token: string, address: string | null): DeviceIdentity | null {
    const row = this.store.db
      .select()
      .from(pairedDevices)
      .where(eq(pairedDevices.tokenHash, hashToken(token)))
      .get();
    const now = Date.now();
    if (!row || stateOf(row, now) !== PairedDeviceState.Active) return null;
    if (now - Date.parse(row.lastSeenAt) >= SEEN_WRITE_GAP_MS || row.lastAddress !== address) {
      this.store.write((tx) =>
        tx
          .update(pairedDevices)
          .set({ lastSeenAt: new Date(now).toISOString(), lastAddress: address })
          .where(eq(pairedDevices.id, row.id))
          .run(),
      );
    }
    return this.identity(row);
  }

  /** The device `id` while it is active, for a socket that checks it again. */
  active(id: string): DeviceIdentity | null {
    const row = this.row(id);
    return row && stateOf(row, Date.now()) === PairedDeviceState.Active ? this.identity(row) : null;
  }

  list(currentId: string | null): PairedDevice[] {
    return this.store.db
      .select()
      .from(pairedDevices)
      .orderBy(desc(pairedDevices.createdAt))
      .all()
      .map((row) => this.view(row, currentId));
  }

  countActive(): number {
    const now = Date.now();
    return this.store.db
      .select()
      .from(pairedDevices)
      .all()
      .filter((row) => stateOf(row, now) === PairedDeviceState.Active).length;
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
    this.changed(row, stateOf(row, Date.now()));
    return this.view(row, null);
  }

  /** Revokes an active device; removes an expired or revoked one. */
  end(id: string): void {
    const row = this.row(id);
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such paired device');
    if (stateOf(row, Date.now()) === PairedDeviceState.Active) {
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
      this.changed(revoked, PairedDeviceState.Revoked);
    } else {
      this.store.write((tx) => tx.delete(pairedDevices).where(eq(pairedDevices.id, id)).run());
      this.hub.publish(
        {
          event: 'paired_device.changed',
          at: new Date().toISOString(),
          data: { id, state: 'removed', name: row.name },
        },
        'loopback',
      );
    }
    for (const listener of this.endListeners) listener(id);
  }

  private row(id: string): Row | undefined {
    return this.store.db.select().from(pairedDevices).where(eq(pairedDevices.id, id)).get();
  }

  private identity(row: Row): DeviceIdentity {
    return { id: row.id, name: row.name, scopes: scopesColumn.parse(JSON.parse(row.scopes)), route: row.route };
  }

  private view(row: Row, currentId: string | null): PairedDevice {
    return {
      id: row.id,
      name: row.name,
      scopes: scopesColumn.parse(JSON.parse(row.scopes)),
      route: row.route,
      state: stateOf(row, Date.now()),
      created_at: row.createdAt,
      last_seen_at: row.lastSeenAt,
      last_address: row.lastAddress,
      current: row.id === currentId,
    };
  }

  private changed(row: Row, state: PairedDeviceState): void {
    this.hub.publish(
      { event: 'paired_device.changed', at: new Date().toISOString(), data: { id: row.id, state, name: row.name } },
      'loopback',
    );
  }

  /** Each pairing and revoke is an Action Log row, so a change the agent made shows like the operator's own. */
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
