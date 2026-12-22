import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CreateScriptToken,
  ErrorCode,
  SCRIPT_TOKEN_PREFIX,
  Scope,
  type ScriptToken,
  type ScriptTokenMade,
} from '@ops-console/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { ApiError } from '../common/errors';
import { scriptTokens } from '../db/schema';
import { STORE, type Store } from '../db/store';
import type { ScriptIdentity } from './principal';

type Row = typeof scriptTokens.$inferSelect;

const DAY_MS = 24 * 60 * 60_000;
const SEEN_WRITE_GAP_MS = 60_000;
const scopesColumn = z.array(z.enum(Scope));
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Script tokens: scoped bearer tokens a script sends, made by a Loopback client with a lifetime of 1 to 365 days.
 * Accepted on both ports, holding only their Scopes (ADR 0003). The daemon keeps each token's SHA-256.
 */
@Injectable()
export class ScriptTokens {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
  ) {}

  create(input: CreateScriptToken): ScriptTokenMade {
    const token = `${SCRIPT_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const scopes = [...new Set([Scope.Read, ...input.scopes])];
    const row = this.store.write((tx) =>
      tx
        .insert(scriptTokens)
        .values({
          id: `st_${randomBytes(9).toString('base64url')}`,
          name: input.name,
          tokenHash: hash(token),
          scopes: JSON.stringify(scopes),
          expiresAt: new Date(Date.now() + input.ttl_days * DAY_MS).toISOString(),
        })
        .returning()
        .get(),
    );
    this.log(`issue script token ${row.name} (${row.id}) with ${scopes.join(', ')} for ${input.ttl_days} days`);
    return { token, script_token: view(row) };
  }

  /** The token's identity while it is active, its last use noted; null otherwise. */
  authenticate(token: string): ScriptIdentity | null {
    const row = this.store.db
      .select()
      .from(scriptTokens)
      .where(eq(scriptTokens.tokenHash, hash(token)))
      .get();
    if (!row || stateOf(row) !== 'active') return null;
    const now = Date.now();
    if (row.lastUsedAt === null || now - Date.parse(row.lastUsedAt) >= SEEN_WRITE_GAP_MS) {
      this.store.write((tx) =>
        tx
          .update(scriptTokens)
          .set({ lastUsedAt: new Date(now).toISOString() })
          .where(eq(scriptTokens.id, row.id))
          .run(),
      );
    }
    return { id: row.id, name: row.name, scopes: scopesColumn.parse(JSON.parse(row.scopes)) };
  }

  list(): ScriptToken[] {
    return this.store.db.select().from(scriptTokens).orderBy(desc(scriptTokens.createdAt)).all().map(view);
  }

  /** Revokes an active token; removes an expired or revoked one. */
  end(id: string): void {
    const row = this.store.db.select().from(scriptTokens).where(eq(scriptTokens.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such script token');
    if (stateOf(row) === 'active') {
      this.store.write((tx) =>
        tx
          .update(scriptTokens)
          .set({ revokedAt: new Date().toISOString() })
          .where(and(eq(scriptTokens.id, id), isNull(scriptTokens.revokedAt)))
          .run(),
      );
      this.log(`revoke script token ${row.name} (${row.id})`);
    } else {
      this.store.write((tx) => tx.delete(scriptTokens).where(eq(scriptTokens.id, id)).run());
    }
  }

  private log(command: string): void {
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

function stateOf(row: Row): ScriptToken['state'] {
  if (row.revokedAt !== null) return 'revoked';
  return Date.parse(row.expiresAt) <= Date.now() ? 'expired' : 'active';
}

function view(row: Row): ScriptToken {
  return {
    id: row.id,
    name: row.name,
    scopes: scopesColumn.parse(JSON.parse(row.scopes)),
    created_at: row.createdAt,
    expires_at: row.expiresAt,
    last_used_at: row.lastUsedAt,
    state: stateOf(row),
  };
}
