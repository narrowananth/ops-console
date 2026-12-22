import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  ErrorCode,
  MCP_ACCESS_TOKEN_MS,
  MCP_REFRESH_IDLE_MS,
  type McpClient,
  McpClientKind,
} from '@ops-console/shared';
import { and, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { mcpClients } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ManagedPolicy } from '../policy/managed-policy';
import { hashToken } from '../remote/paired-devices';

type Row = typeof mcpClients.$inferSelect;

/** A registration the operator never allowed is dropped after this long. */
const UNAPPROVED_KEEP_MS = 24 * 60 * 60_000;
/** A request marks its client used, written at most this often. */
const USED_WRITE_GAP_MS = 60_000;

const redirectUrisColumn = z.array(z.string());

/** An access token and the refresh token that makes the next pair, as the token endpoint answers them. */
export type TokenPair = { access: string; refresh: string; expiresInS: number };

const newToken = (): string => `ocm_${randomBytes(32).toString('base64url')}`;

/**
 * Outside MCP clients and Client tokens (docs/specs/mcp-policy.md): SQLite rows holding only token hashes. A Managed
 * policy that turns outside MCP clients off ends every sign-in when the daemon starts.
 */
@Injectable()
export class McpClientRegistry {
  private readonly log = new Logger('mcp-clients');

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
    @Inject(ManagedPolicy) policy: ManagedPolicy,
  ) {
    if (!policy.allows('mcpClients')) {
      const ended = this.store.write((tx) => tx.delete(mcpClients).returning({ id: mcpClients.id }).all());
      if (ended.length > 0) this.log.log(`the Managed policy ended ${ended.length} MCP client sign-ins`);
    }
  }

  /** Dynamic client registration: a public client waiting for the operator's Allow. */
  register(name: string, redirectUris: string[]): Row {
    const cutoff = new Date(Date.now() - UNAPPROVED_KEEP_MS).toISOString();
    return this.store.write((tx) => {
      tx.delete(mcpClients)
        .where(and(isNull(mcpClients.approvedAt), lt(mcpClients.createdAt, cutoff)))
        .run();
      return tx
        .insert(mcpClients)
        .values({
          id: `mcpc_${randomBytes(12).toString('base64url')}`,
          name,
          kind: McpClientKind.OAuth,
          redirectUris: JSON.stringify(redirectUris),
        })
        .returning()
        .get();
    });
  }

  /** A registered OAuth client, allowed or not. */
  client(id: string): (Row & { redirects: string[] }) | null {
    const row = this.store.db.select().from(mcpClients).where(eq(mcpClients.id, id)).get();
    if (!row || row.kind !== McpClientKind.OAuth) return null;
    return { ...row, redirects: redirectUrisColumn.parse(JSON.parse(row.redirectUris)) };
  }

  /** The operator allowed the client: it may now swap codes for tokens. */
  approve(id: string): void {
    const row = this.store.write((tx) =>
      tx
        .update(mcpClients)
        .set({ approvedAt: new Date().toISOString() })
        .where(eq(mcpClients.id, id))
        .returning()
        .get(),
    );
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such MCP client');
    this.logAction(`allow MCP client ${row.name} (${row.id})`);
    this.changed();
  }

  /** A new token pair for an allowed client; the pair before it stops working. */
  issue(id: string): TokenPair {
    const access = newToken();
    const refresh = newToken();
    const now = Date.now();
    this.store.write((tx) =>
      tx
        .update(mcpClients)
        .set({
          accessHash: hashToken(access),
          accessExpiresAt: new Date(now + MCP_ACCESS_TOKEN_MS).toISOString(),
          refreshHash: hashToken(refresh),
          lastUsedAt: new Date(now).toISOString(),
        })
        .where(and(eq(mcpClients.id, id), isNotNull(mcpClients.approvedAt)))
        .run(),
    );
    return { access, refresh, expiresInS: MCP_ACCESS_TOKEN_MS / 1000 };
  }

  /** Swaps a refresh token for a new pair; null for a wrong one, another client's, or one unused 30 days. */
  refresh(clientId: string, refresh: string): TokenPair | null {
    const row = this.store.db
      .select()
      .from(mcpClients)
      .where(eq(mcpClients.refreshHash, hashToken(refresh)))
      .get();
    if (!row || row.id !== clientId || row.approvedAt === null) return null;
    if (Date.now() - Date.parse(row.lastUsedAt ?? row.createdAt) > MCP_REFRESH_IDLE_MS) return null;
    return this.issue(row.id);
  }

  /** The client an access token or Client token names, its last use noted; null for a wrong or expired one. */
  authenticate(token: string): Row | null {
    const row = this.store.db
      .select()
      .from(mcpClients)
      .where(eq(mcpClients.accessHash, hashToken(token)))
      .get();
    if (!row || row.approvedAt === null) return null;
    const now = Date.now();
    if (row.accessExpiresAt !== null && Date.parse(row.accessExpiresAt) <= now) return null;
    if (row.lastUsedAt === null || now - Date.parse(row.lastUsedAt) >= USED_WRITE_GAP_MS) {
      this.store.write((tx) =>
        tx
          .update(mcpClients)
          .set({ lastUsedAt: new Date(now).toISOString() })
          .where(eq(mcpClients.id, row.id))
          .run(),
      );
    }
    return row;
  }

  /** RFC 7009: the access or refresh token given ends its client's sign-in. An unknown token changes nothing. */
  revokeToken(token: string): void {
    const hash = hashToken(token);
    const row =
      this.store.db.select().from(mcpClients).where(eq(mcpClients.accessHash, hash)).get() ??
      this.store.db.select().from(mcpClients).where(eq(mcpClients.refreshHash, hash)).get();
    if (row) this.remove(row, 'the client');
  }

  /** A Client token: shown once, never expires. */
  createToken(name: string): { client: McpClient; token: string } {
    const token = newToken();
    const row = this.store.write((tx) =>
      tx
        .insert(mcpClients)
        .values({
          id: `mcpc_${randomBytes(12).toString('base64url')}`,
          name,
          kind: McpClientKind.Token,
          accessHash: hashToken(token),
          approvedAt: new Date().toISOString(),
        })
        .returning()
        .get(),
    );
    this.logAction(`make MCP Client token ${row.name} (${row.id})`);
    this.changed();
    return { client: view(row), token };
  }

  /** Signed-in clients and Client tokens, A→Z by name. */
  list(): McpClient[] {
    return this.store.db
      .select()
      .from(mcpClients)
      .where(isNotNull(mcpClients.accessHash))
      .all()
      .map(view)
      .sort((a, b) => a.name.localeCompare(b.name) || a.created_at.localeCompare(b.created_at));
  }

  /** Revoke in Settings: the client's tokens stop working at once. */
  revoke(id: string): void {
    const row = this.store.db.select().from(mcpClients).where(eq(mcpClients.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such MCP client');
    this.remove(row, 'the operator');
  }

  private remove(row: Row, by: string): void {
    this.store.write((tx) => tx.delete(mcpClients).where(eq(mcpClients.id, row.id)).run());
    this.logAction(`revoke MCP client ${row.name} (${row.id}), by ${by}`);
    this.changed();
  }

  private logAction(command: string): void {
    const id = this.actions.start({
      sessionId: null,
      kind: ActionKind.Access,
      target: 'mcp clients',
      command,
      actor: ActionActor.Operator,
    });
    this.actions.finish(id, ActionOutcome.Ok);
  }

  private changed(): void {
    this.hub.publish({ event: 'mcp_clients.changed', at: new Date().toISOString(), data: {} }, 'loopback');
  }
}

function view(row: Row): McpClient {
  const redirect = redirectUrisColumn.parse(JSON.parse(row.redirectUris))[0];
  let host: string | null = null;
  if (redirect !== undefined) {
    try {
      host = new URL(redirect).host;
    } catch {
      host = null;
    }
  }
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    redirect_host: host,
    created_at: row.createdAt,
    last_used_at: row.lastUsedAt,
  };
}
