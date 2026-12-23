import path from 'node:path';
import Database from 'better-sqlite3';

/** SQLite's codes for a file that is not a database or whose pages don't add up. */
const DAMAGED = new Set(['SQLITE_CORRUPT', 'SQLITE_NOTADB']);

/** The database file can't be read as a database. The message says what the operator can do about it. */
export class DamagedDatabase extends Error {
  constructor(file: string, code: string) {
    super(
      [
        `the database ${file} is damaged (${code}).`,
        'Ops Console keeps Sessions, Connections and settings in it, so it cannot start on it.',
        `To start over, stop the console and move ${path.basename(file)} and its -wal and -shm files out of ${path.dirname(file)}; the next start makes an empty one.`,
        `A copy from before the last update may be in ${path.join(path.dirname(file), 'db-backup')}.`,
        'Run `ops-console doctor` to check the file.',
      ].join(' '),
    );
    this.name = 'DamagedDatabase';
  }
}

export function openSqlite(dataDir: string): Database.Database {
  const file = path.join(dataDir, 'state.db');
  let sqlite: Database.Database | null = null;
  try {
    sqlite = new Database(file);
    return configure(sqlite);
  } catch (error) {
    sqlite?.close();
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && DAMAGED.has(code)) throw new DamagedDatabase(file, code);
    throw error;
  }
}

function configure(sqlite: Database.Database): Database.Database {
  sqlite.pragma('journal_mode = WAL');
  // The driver is synchronous, so every commit holds the daemon's one thread. In WAL mode NORMAL waits for the disk
  // only at a checkpoint, not at each commit, and loses no committed data short of a power cut.
  sqlite.pragma('synchronous = NORMAL');
  // A log that grew once (a migration, a big delete) is cut back to this after the next checkpoint.
  sqlite.pragma(`journal_size_limit = ${32 * 1024 * 1024}`);
  // The default page cache is 2 MB; the file is tens of MB and the daemon's one thread waits on every read it misses.
  sqlite.pragma('cache_size = -65536');
  sqlite.pragma('temp_store = MEMORY');
  sqlite.pragma('mmap_size = 268435456');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  // Reads the schema, so a damaged first page fails here, at start, rather than on the first query.
  sqlite.prepare('SELECT count(*) FROM sqlite_master').get();
  return sqlite;
}
