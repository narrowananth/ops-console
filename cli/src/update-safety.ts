import { copyFile, mkdir, readdir, readFile, rm, stat, statfs, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  backupBytesNeeded,
  DB_BACKUP_DIR,
  lowDiskMessage,
  RESTORE_PENDING,
  type Runtime,
  UPDATE_ROLLBACK_FILE,
} from '@ops-console/shared';
import { z } from 'zod';
import type { ServiceManager } from './service';

/** The disk cannot hold a copy of the database: nothing was stopped. */
export class LowDisk extends Error {}

/** Where an update's pieces sit on this machine. */
export type UpdateFolders = { dataDir: string; installDir: string; platform: NodeJS.Platform };

const database = (folders: UpdateFolders) => path.join(folders.dataDir, 'state.db');

/** Refuses before anything stops when the disk cannot hold a copy of the database. */
export async function checkBackupSpace(folders: UpdateFolders): Promise<void> {
  const sizes = await Promise.all(
    ['', '-wal'].map((end) =>
      stat(`${database(folders)}${end}`).then(
        (s) => s.size,
        () => 0,
      ),
    ),
  );
  const needed = backupBytesNeeded(sizes.reduce((a, b) => a + b, 0));
  const disk = await statfs(folders.dataDir);
  const free = disk.bavail * disk.bsize;
  if (free < needed) throw new LowDisk(lowDiskMessage(needed, free));
}

/**
 * Copies the database with SQLite's online backup, so the daemon keeps writing while it runs, into a fresh
 * `db-backup/<id>` beside a marker naming the update. An earlier copy goes: one is kept at a time.
 */
export async function snapshotDatabase(folders: UpdateFolders, from: string, to: string): Promise<string> {
  const root = path.join(folders.dataDir, DB_BACKUP_DIR);
  for (const old of await readdir(root).catch(() => []))
    await rm(path.join(root, old), { recursive: true, force: true });
  const dir = path.join(root, `${Date.now()}-${to}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = database(folders);
  if (await stat(file).catch(() => null)) {
    const db = new DatabaseSync(file);
    try {
      await backup(db, path.join(dir, 'state.db'));
    } finally {
      db.close();
    }
  }
  await writeFile(path.join(dir, RESTORE_PENDING), `${JSON.stringify({ from, to, at: new Date().toISOString() })}\n`);
  return dir;
}

/** The newest migration the installed `version` knows (its journal's newest `when`); null when unreadable. */
export async function newestMigration(folders: UpdateFolders, version: string): Promise<number | null> {
  try {
    const file = path.join(folders.installDir, 'versions', version, 'app', 'drizzle', 'meta', '_journal.json');
    const journal = z
      .object({ entries: z.array(z.object({ when: z.number() })) })
      .parse(JSON.parse(await readFile(file, 'utf8')));
    return Math.max(0, ...journal.entries.map((entry) => entry.when));
  } catch {
    return null;
  }
}

/** The newest migration this database applied; null before the first or with no database. */
export function lastMigration(folders: UpdateFolders): number | null {
  try {
    const db = new DatabaseSync(database(folders), { readOnly: true });
    try {
      const row = db.prepare('SELECT max(created_at) AS at FROM __drizzle_migrations').get() as { at: number | null };
      return row.at === null ? null : Number(row.at);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Whether an older `version` reads this database: its migrations reach as far as the database's. */
export async function readsDatabase(folders: UpdateFolders, version: string): Promise<boolean> {
  const knows = await newestMigration(folders, version);
  const applied = lastMigration(folders);
  return knows === null || applied === null || applied <= knows;
}

/** Points `current` at an installed version, as `install.sh` and `install.ps1` do. */
export async function pointCurrent(folders: UpdateFolders, version: string): Promise<void> {
  const current = path.join(folders.installDir, 'current');
  await unlink(current).catch(() => rm(current, { force: true }));
  if (folders.platform === 'win32') {
    await symlink(path.join(folders.installDir, 'versions', version), current, 'junction');
  } else {
    await symlink(path.join('versions', version), current);
  }
}

/** Puts the copy back over the database, with no log or shared-memory file left beside it. */
async function restoreDatabase(folders: UpdateFolders, backupDir: string): Promise<void> {
  const copy = path.join(backupDir, 'state.db');
  if (!(await stat(copy).catch(() => null))) return;
  const file = database(folders);
  await rm(`${file}-wal`, { force: true });
  await rm(`${file}-shm`, { force: true });
  await copyFile(copy, file);
}

export type GuardDeps = {
  folders: UpdateFolders;
  manager: ServiceManager;
  running: () => Promise<Runtime | null>;
  /** How long the new version has to answer. */
  deadlineMs: number;
  sleep?: (ms: number) => Promise<void>;
};

/** Waits for a daemon on `to` to answer health; false once `deadlineMs` passes. */
export async function answersOn(deps: GuardDeps, to: string): Promise<boolean> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + deps.deadlineMs;
  while (Date.now() < deadline) {
    // One the OS can't vouch for yet is asked about again.
    const running = await deps.running().catch(() => null);
    if (running?.version === to) return true;
    await sleep(1000);
  }
  return false;
}

/**
 * The update is through: the copy goes. Otherwise the console goes back: the daemon stops, the copy replaces the
 * database, `current` points at the old version again, the daemon starts on it and says what happened at its next
 * start. The copy stays, as t3code keeps its retained backup, until the next update.
 */
export async function settleUpdate(
  deps: GuardDeps,
  update: { from: string; to: string; backupDir: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (await answersOn(deps, update.to)) {
    await rm(update.backupDir, { recursive: true, force: true });
    return { ok: true };
  }
  const seconds = Math.round(deps.deadlineMs / 1000);
  const reason = `it did not answer within ${seconds < 120 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`}`;
  await deps.manager.unload();
  await restoreDatabase(deps.folders, update.backupDir);
  await rm(path.join(update.backupDir, RESTORE_PENDING), { force: true });
  await pointCurrent(deps.folders, update.from);
  await writeFile(
    path.join(deps.folders.dataDir, UPDATE_ROLLBACK_FILE),
    `${JSON.stringify({ from: update.from, to: update.to, at: new Date().toISOString(), reason })}\n`,
  );
  await deps.manager.load();
  return { ok: false, reason };
}
