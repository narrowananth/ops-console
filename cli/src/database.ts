import { constants } from 'node:fs';
import { access, realpath, stat, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { reclaimSpaceMessage, reclaimSpaceNeeded, sqliteTempCandidates } from '@ops-console/shared';

/** What the doctor read from `state.db`. `dev` and `ino` name the file, so a reclaim knows it is the one inspected. */
export type DatabaseReport = {
  bytes: number;
  reclaimableBytes: number;
  /** `ok`, or the first problem `PRAGMA quick_check` names. */
  integrity: string;
  dev: number;
  ino: number;
};

/** A repair that stopped, with the line to print. */
export class RepairError extends Error {}

const number = (db: DatabaseSync, pragma: string): number => {
  const row = db.prepare(`PRAGMA ${pragma}`).get() as Record<string, unknown> | undefined;
  const value = row ? Object.values(row)[0] : undefined;
  if (typeof value !== 'number') throw new Error(`SQLite gave no ${pragma}`);
  return value;
};

/** Opens `state.db` read-only and checks it; null when there is none. */
export async function inspectDatabase(file: string): Promise<DatabaseReport | null> {
  const info = await stat(file).catch(() => null);
  if (info === null) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const size = number(db, 'page_size');
    const rows = db.prepare('PRAGMA quick_check').all() as Record<string, unknown>[];
    const first = rows[0] ? String(Object.values(rows[0])[0]) : 'ok';
    return {
      bytes: number(db, 'page_count') * size,
      reclaimableBytes: number(db, 'freelist_count') * size,
      integrity: first,
      dev: info.dev,
      ino: info.ino,
    };
  } finally {
    db.close();
  }
}

/** SQLite's temporary folder: the first candidate that is a folder this user can write and search. */
async function sqliteTempDir(): Promise<string> {
  for (const dir of sqliteTempCandidates(process.platform, process.env, os.tmpdir())) {
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) continue;
    if (
      await access(dir, constants.W_OK | constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return dir;
  }
  return '.';
}

async function volume(dir: string): Promise<{ dev: number; free: number }> {
  const [info, fs] = await Promise.all([stat(dir), statfs(dir)]);
  return { dev: info.dev, free: fs.bavail * fs.bsize };
}

/** Null when the disk holds a reclaim of `liveBytes`, else the line to stop with. */
export async function reclaimSpaceProblem(file: string, liveBytes: number): Promise<string | null> {
  const databaseDir = path.dirname(await realpath(file));
  const tempDir = await sqliteTempDir();
  const [database, temp] = await Promise.all([volume(databaseDir), volume(tempDir)]);
  const needed = reclaimSpaceNeeded(liveBytes, database.dev === temp.dev);
  if (database.free < needed.database) return reclaimSpaceMessage(databaseDir, needed.database, database.free);
  if (temp.free < needed.temp) return reclaimSpaceMessage(tempDir, needed.temp, temp.free);
  return null;
}

export type ReclaimStep = 'lock' | 'vacuum' | 'checkpoint';

/**
 * Rebuilds the file with VACUUM, its temporary copy on disk, and empties the write-ahead log. It never makes a database:
 * the file must be the one `inspected` named. An exclusive lock with no wait is refused while any other connection
 * has the file open, which is how a daemon still running is found.
 */
export async function reclaimDatabase(
  file: string,
  inspected: DatabaseReport,
  onStep: (step: ReclaimStep) => void,
): Promise<{ beforeBytes: number; afterBytes: number }> {
  const info = await stat(file).catch(() => null);
  if (info === null || info.dev !== inspected.dev || info.ino !== inspected.ino) {
    throw new RepairError('The database changed. Check storage and try again.');
  }
  const db = new DatabaseSync(file);
  try {
    onStep('lock');
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('PRAGMA main.locking_mode = EXCLUSIVE');
    try {
      db.exec('BEGIN EXCLUSIVE');
      db.exec('COMMIT');
    } catch {
      throw new RepairError(
        'Another program has the database open. Close other Ops Console apps and ops-console commands on this machine, then try again.',
      );
    }
    onStep('vacuum');
    db.exec('PRAGMA temp_store = FILE');
    db.exec('VACUUM');
    onStep('checkpoint');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
  return { beforeBytes: inspected.bytes, afterBytes: (await stat(file)).size };
}
