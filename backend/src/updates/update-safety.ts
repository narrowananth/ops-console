import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, rm, stat, statfs, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Store } from '../db/store';

export const UPDATE_SAFETY = Symbol('UPDATE_SAFETY');

/** The database copy an update keeps until the new version answers: `db-backup/<id>/state.db`. */
export type Snapshot = { dir: string; from: string; to: string };

/**
 * What keeps an update from losing the console: a copy of the database first, a watcher that puts the old version and
 * the copy back when the new one never answers, and the check that an older version can read this database.
 */
export interface UpdateSafety {
  /** Copies the database; throws `LowDiskError` when the disk cannot hold the copy, and nothing is stopped then. */
  snapshot(store: Store, from: string, to: string): Promise<Snapshot>;
  /** Starts the watcher, apart from this daemon, which outlives its restart. */
  watch(snapshot: Snapshot): void;
  /** The newest migration time the installed `version` knows; null when it cannot be read. */
  newestMigration(version: string): Promise<number | null>;
  /** Points `current` back at `version`, as it was before `install.sh` moved it. */
  pointCurrent(version: string): Promise<void>;
  /** The rollback the watcher recorded, once: it is deleted as it is read. */
  takeRollback(): z.infer<typeof rollbackSchema> | null;
}

export class LowDiskError extends Error {}

/** A full copy's worst case, as t3code's: the file and its log, 5% more, and 256 MiB to spare. */
export function backupBytesNeeded(databaseBytes: number): number {
  return Math.ceil(databaseBytes * 1.05) + 256 * 1024 * 1024;
}

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

export function lowDiskMessage(needed: number, free: number): string {
  return `Not enough free disk space to back up the database before updating: ${gb(needed)} GB needed, ${gb(free)} GB free. Free up disk space and try again.`;
}

/** The marker a snapshot leaves while its update is under way. */
export const RESTORE_PENDING = '.restore-pending';
export const ROLLBACK_FILE = 'update-rollback.json';
export const BACKUP_DIR = 'db-backup';

export const rollbackSchema = z.object({ from: z.string(), to: z.string(), at: z.string(), reason: z.string() });

/** The installed console's layout: `<install>/versions/<version>` and `current` pointing at one of them. */
export class FileUpdateSafety implements UpdateSafety {
  constructor(
    private readonly dataDir: string,
    /** The running version's folder, which holds its Node and CLI: the watcher runs on them. */
    private readonly versionRoot: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private get installDir(): string {
    const parent = path.dirname(this.versionRoot);
    return path.basename(parent) === 'versions' ? path.dirname(parent) : parent;
  }

  async snapshot(store: Store, from: string, to: string): Promise<Snapshot> {
    const sizes = await Promise.all(
      ['', '-wal'].map((end) =>
        stat(`${store.file}${end}`).then(
          (s) => s.size,
          () => 0,
        ),
      ),
    );
    const needed = backupBytesNeeded(sizes.reduce((a, b) => a + b, 0));
    const disk = await statfs(this.dataDir);
    const free = disk.bavail * disk.bsize;
    if (free < needed) throw new LowDiskError(lowDiskMessage(needed, free));
    const root = path.join(this.dataDir, BACKUP_DIR);
    // One copy at a time: the last update's copy goes once a new one starts.
    for (const old of await readdir(root).catch(() => []))
      await rm(path.join(root, old), { recursive: true, force: true });
    const dir = path.join(root, `${Date.now()}-${to}`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await store.backup(path.join(dir, 'state.db'));
    await writeFile(path.join(dir, RESTORE_PENDING), `${JSON.stringify({ from, to, at: new Date().toISOString() })}\n`);
    return { dir, from, to };
  }

  watch(snapshot: Snapshot): void {
    const windows = this.platform === 'win32';
    const node = windows
      ? path.join(this.versionRoot, 'node', 'node.exe')
      : path.join(this.versionRoot, 'node', 'bin', 'node');
    const cli = path.join(this.versionRoot, 'cli', 'ops-console.js');
    spawn(node, [cli, '__update-guard', '--from', snapshot.from, '--to', snapshot.to, '--backup', snapshot.dir], {
      env: { ...this.env, OPS_CONSOLE_DATA_DIR: this.dataDir },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  }

  async newestMigration(version: string): Promise<number | null> {
    try {
      const journal = z
        .object({ entries: z.array(z.object({ when: z.number() })) })
        .parse(
          JSON.parse(
            readFileSync(
              path.join(this.installDir, 'versions', version, 'app', 'drizzle', 'meta', '_journal.json'),
              'utf8',
            ),
          ),
        );
      return Math.max(0, ...journal.entries.map((entry) => entry.when));
    } catch {
      return null;
    }
  }

  async pointCurrent(version: string): Promise<void> {
    const current = path.join(this.installDir, 'current');
    const target = path.join(this.installDir, 'versions', version);
    await unlink(current).catch(() => rm(current, { recursive: false, force: true }));
    if (this.platform === 'win32') await symlink(target, current, 'junction');
    else await symlink(path.join('versions', version), current);
  }

  takeRollback(): z.infer<typeof rollbackSchema> | null {
    const file = path.join(this.dataDir, ROLLBACK_FILE);
    try {
      const parsed = rollbackSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      void rm(file, { force: true });
      return parsed;
    } catch {
      return null;
    }
  }
}

/** For a daemon with nothing installed to protect, as in tests: copies nothing and watches nothing. */
export const NO_SAFETY: UpdateSafety = {
  snapshot: async (_store, from, to) => ({ dir: '', from, to }),
  watch: () => undefined,
  newestMigration: async () => null,
  pointCurrent: async () => undefined,
  takeRollback: () => null,
};
