import type { WsEvent, WsEventData, WsEventName } from '@ops-console/shared';
import type Database from 'better-sqlite3';
import { type BetterSQLite3Database, drizzle } from 'drizzle-orm/better-sqlite3';
import type { WsHub } from '../common/ws-hub';
import * as schema from './schema';

export type Db = BetterSQLite3Database<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Emit = <E extends WsEventName>(event: E, data: WsEventData<E>) => void;

export const STORE = Symbol('STORE');

export class Store {
  readonly db: Db;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly hub: Pick<WsHub, 'publish'>,
  ) {
    this.db = drizzle({ client: sqlite, schema });
  }

  /** The database file. Its write-ahead log and shared-memory file sit beside it with `-wal` and `-shm` added. */
  get file(): string {
    return this.sqlite.name;
  }

  /**
   * Empties the write-ahead log and rebuilds the file without its free pages, so what was deleted stops taking disk. The
   * driver is synchronous, so the daemon waits for it: about a second for 200 MB. Never call it inside a transaction.
   * `VACUUM` writes the new file through the log, which grows to its size until the second checkpoint empties it.
   * `tempOnDisk` builds VACUUM's copy in a temporary file instead of memory, for a database too large to copy in memory.
   */
  compact({ tempOnDisk = false }: { tempOnDisk?: boolean } = {}): void {
    this.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    if (tempOnDisk) this.sqlite.pragma('temp_store = FILE');
    try {
      this.sqlite.exec('VACUUM');
    } finally {
      if (tempOnDisk) this.sqlite.pragma('temp_store = MEMORY');
    }
    this.sqlite.pragma('wal_checkpoint(TRUNCATE)');
  }

  /** The file's pages: how many, how many are free (left by deletes, reused by new rows) and their size in bytes. */
  pages(): { total: number; free: number; size: number } {
    return {
      total: this.sqlite.pragma('page_count', { simple: true }) as number,
      free: this.sqlite.pragma('freelist_count', { simple: true }) as number,
      size: this.sqlite.pragma('page_size', { simple: true }) as number,
    };
  }

  /** Copies the database, as it is now, into `file` with SQLite's online backup: writers keep going while it runs. */
  async backup(file: string): Promise<void> {
    await this.sqlite.backup(file);
  }

  /** The journal time (`when`) of the newest migration this database applied; null before the first. */
  lastMigrationAt(): number | null {
    try {
      const row = this.sqlite.prepare('SELECT max(created_at) AS at FROM __drizzle_migrations').get() as {
        at: number | null;
      };
      return row.at === null ? null : Number(row.at);
    } catch {
      return null;
    }
  }

  /** Moves the write-ahead log into the database file without blocking readers or writers. */
  checkpoint(): void {
    this.sqlite.pragma('wal_checkpoint(PASSIVE)');
  }

  /**
   * Sends an event that has no state change behind it. `write` would open and commit an empty transaction on the
   * daemon's one thread; a streaming run sends one of these per token.
   */
  emit: Emit = (event, data) => {
    this.hub.publish({ event, at: new Date().toISOString(), data } as WsEvent);
  };

  /**
   * Runs a state change in one transaction. Events passed to `emit` go out only after the commit;
   * a change that throws rolls back and sends none.
   */
  write<T>(change: (tx: Tx, emit: Emit) => T): T {
    const events: WsEvent[] = [];
    const emit: Emit = (event, data) => {
      events.push({ event, at: new Date().toISOString(), data } as WsEvent);
    };
    const result = this.db.transaction((tx) => change(tx, emit));
    for (const event of events) this.hub.publish(event);
    return result;
  }
}
