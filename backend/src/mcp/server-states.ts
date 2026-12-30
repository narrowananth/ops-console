import { and, eq, isNull } from 'drizzle-orm';
import { mcpServerStates, type RemovedMcpServer } from '../db/schema';
import type { Db, Tx } from '../db/store';

/** The servers the operator disabled, by name: no run starts them. */
export function disabledServers(db: Db): string[] {
  const rows = db
    .select({ name: mcpServerStates.name })
    .from(mcpServerStates)
    .where(eq(mcpServerStates.disabled, true));
  return rows.all().map((row) => row.name);
}

/** The servers the operator removed, as they were registered. */
export function removedServers(db: Db): (RemovedMcpServer & { name: string })[] {
  const rows = db.select().from(mcpServerStates).all();
  return rows.flatMap(({ name, removed }) => (removed === null ? [] : [{ name, ...removed }]));
}

export function setServerDisabled(tx: Tx, name: string, disabled: boolean): void {
  write(tx, name, { disabled });
}

/** Marks a server removed. One removed before keeps what was stored then. */
export function markServerRemoved(tx: Tx, name: string, server: RemovedMcpServer): void {
  const had = tx.select().from(mcpServerStates).where(eq(mcpServerStates.name, name)).get();
  if (!had?.removed) write(tx, name, { removed: server });
}

export function clearServerRemoved(tx: Tx, name: string): void {
  write(tx, name, { removed: null });
}

export function forgetServer(tx: Tx, name: string): void {
  tx.delete(mcpServerStates).where(eq(mcpServerStates.name, name)).run();
}

/** A row that says nothing any more goes, so the table holds only servers with something kept. */
function write(tx: Tx, name: string, change: Partial<Omit<typeof mcpServerStates.$inferSelect, 'name'>>): void {
  tx.insert(mcpServerStates)
    .values({ name, ...change })
    .onConflictDoUpdate({ target: mcpServerStates.name, set: change })
    .run();
  tx.delete(mcpServerStates)
    .where(and(eq(mcpServerStates.name, name), eq(mcpServerStates.disabled, false), isNull(mcpServerStates.removed)))
    .run();
}
