import { Inject, Injectable } from '@nestjs/common';
import { ConnectionEnv } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { ConnectionLookup } from '../agent/connection-lookup';
import { connections } from '../db/schema';
import { STORE, type Store } from '../db/store';

/** Ties the agent runtime to the Connections: finds the Connection behind an MCP server. */
@Injectable()
export class ConnectionGuard {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ConnectionLookup) lookup: ConnectionLookup,
  ) {
    lookup.use((server) => this.find(server));
  }

  find(server: string) {
    const row = this.store.db.select().from(connections).where(eq(connections.name, server)).get();
    return row
      ? { id: row.id, name: row.name, type: row.type, access: row.access, isProd: row.env === ConnectionEnv.Prod }
      : null;
  }
}
