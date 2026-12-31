import { link, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { DB_BACKUP_DIR, RESTORE_PENDING } from '@ops-console/shared';
import { z } from 'zod';

/** How long the copy from before an update that changed the tables stays. */
const KEEP_MS = 3 * 86_400_000;
const KEPT = 'before-';

const updateSchema = z.object({ to: z.string().regex(/^[\w.-]+$/) });

/**
 * Keeps the copy the update under way made, as `db-backup/before-<version>`. The update's watcher deletes its own copy
 * and runs from the old version, so this one is a second name for the same file: no copying, no extra disk.
 */
export async function keepUpdateCopy(
  dataDir: string,
  log: { log(message: string): void; warn(message: string): void },
): Promise<void> {
  const root = path.join(dataDir, DB_BACKUP_DIR);
  for (const name of await readdir(root).catch(() => [])) {
    const marker = await readFile(path.join(root, name, RESTORE_PENDING), 'utf8').catch(() => null);
    if (marker === null) continue;
    try {
      const kept = path.join(root, `${KEPT}${updateSchema.parse(JSON.parse(marker)).to}`);
      await mkdir(kept, { mode: 0o700 });
      await link(path.join(root, name, 'state.db'), path.join(kept, 'state.db'));
      log.log(`kept the database from before this update in ${kept} for 3 days`);
    } catch (error) {
      log.warn(
        `could not keep the database from before this update: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}

/** Deletes a kept copy past its time. A copy an update rolled back to has no `before-` name and stays. */
export async function sweepKeptCopies(dataDir: string, now = Date.now()): Promise<void> {
  const root = path.join(dataDir, DB_BACKUP_DIR);
  for (const name of await readdir(root).catch(() => [])) {
    if (!name.startsWith(KEPT)) continue;
    const copy = await stat(path.join(root, name, 'state.db')).catch(() => null);
    if (copy === null || now - copy.mtimeMs > KEEP_MS)
      await rm(path.join(root, name), { recursive: true, force: true });
  }
}
