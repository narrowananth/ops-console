import { Inject, Injectable } from '@nestjs/common';
import { AccessLevel, ConnectionType } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { connections } from '../db/schema';
import { STORE, type Store } from '../db/store';

/** How a run hands rows to the console, so it can draw the Result table. */
export const RESULT_BLOCK = `After each Connection answers, write one fenced block with the language ops-result holding one JSON object:
  {"connection": "<MCP server name>", "query": "<the query you ran>", "columns": ["..."], "rows": [["..."]], "total": <rows matched or null>, "ms": <milliseconds or null>}
  At most 50 rows. A Connection with no matching rows still gets a block with "rows": [].`;

/** How a run puts several Results side by side, so the console can draw a Comparison. */
export const COMPARE_BLOCK = `When Results from two or more Connections describe the same thing, write one fenced block with the language ops-compare:
  {"key": "<field you matched on>", "value": "<its value>", "connections": ["<name>", "<name>"], "rows": [{"field": "<field>", "values": ["<value per connection, null when missing>"]}]}
  Match fields that mean the same thing even when their names differ. Put the fields that disagree first.`;

/** How an answer from Connections ends. */
export const CLOSING_LINE = `End with one line: "<rows> rows across <answered> of <queried> Connections", then one sentence on what differs, or that nothing was shared.`;

/** What `step` parts and the agent's prompt show for a Connection: `mongo-orders (read-only)`. */
const labelOf = (row: { name: string; access: AccessLevel }): string =>
  `${row.name} (${row.access === AccessLevel.Write ? 'read-write' : 'read-only'})`;

/** Every run reaches every Connection whose Access Level is not none, each through the MCP server of its name. */
@Injectable()
export class ReachableConnections {
  constructor(@Inject(STORE) private readonly store: Store) {}

  /** The servers of the Connections with Access Level none, which no run starts. */
  outOfReach(): string[] {
    return this.store.db
      .select({ name: connections.name })
      .from(connections)
      .where(eq(connections.access, AccessLevel.None))
      .all()
      .map((row) => row.name);
  }

  /** What a step shows for an MCP server that is a Connection: its name and Access Level; null for any other server. */
  label(server: string): string | null {
    const row = this.store.db.select().from(connections).where(eq(connections.name, server)).get();
    return row ? labelOf(row) : null;
  }

  /** What the agent is told it can reach and how to hand back rows; null when no Connection has access. */
  note(): string | null {
    const rows = this.store.db
      .select()
      .from(connections)
      .all()
      .filter((row) => row.access !== AccessLevel.None)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (rows.length === 0) return null;
    const list = rows.map(labelOf).join(', ');
    const databases = rows
      .filter((row) => row.type === ConnectionType.Firebase)
      .map((row) => {
        const url = (JSON.parse(row.config) as { database_url?: string }).database_url;
        return url ? `${row.name}: ${url}` : `${row.name}: none set, so ask the operator for it`;
      });
    // `realtimedatabase_get_data` throws without `databaseUrl`, and answers a wrong one with `{"error": "404 Not Found"}`.
    const firebase =
      databases.length === 0
        ? ''
        : `\n\nFor a Firebase Connection's realtimedatabase_get_data, always pass databaseUrl, the Realtime Database address (${databases.join('; ')}).`;
    return `You have these Connections, each an MCP server: ${list}. A #name in the operator's message names one of them. Only read unless the operator asks for a change.${firebase}

${RESULT_BLOCK}
${COMPARE_BLOCK}
${CLOSING_LINE}

You may also save fetched data as a file, such as a .csv or .json, in the output folder listed under Session folders.`;
  }
}
