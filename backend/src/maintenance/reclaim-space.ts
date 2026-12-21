import { constants } from 'node:fs';
import { access, realpath, stat, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { reclaimSpaceMessage, reclaimSpaceNeeded, sqliteTempCandidates } from '@ops-console/shared';

/** The folder SQLite builds VACUUM's copy in: the first candidate that is a folder this user can write and search. */
async function sqliteTempDir(): Promise<string> {
  for (const dir of sqliteTempCandidates(process.platform, process.env, os.tmpdir())) {
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) continue;
    const usable = await access(dir, constants.W_OK | constants.X_OK).then(
      () => true,
      () => false,
    );
    if (usable) return dir;
  }
  return '.';
}

async function volume(dir: string): Promise<{ dev: number; free: number }> {
  const [info, fs] = await Promise.all([stat(dir), statfs(dir)]);
  return { dev: info.dev, free: fs.bavail * fs.bsize };
}

/**
 * Null when the disk holds a reclaim of `liveBytes`, else the message to stop with. SQLite keeps the write-ahead log
 * beside the resolved file, not beside a link to it.
 */
export async function reclaimSpaceProblem(databaseFile: string, liveBytes: number): Promise<string | null> {
  const databaseDir = path.dirname(await realpath(databaseFile));
  const tempDir = await sqliteTempDir();
  const [database, temp] = await Promise.all([volume(databaseDir), volume(tempDir)]);
  const needed = reclaimSpaceNeeded(liveBytes, database.dev === temp.dev);
  if (database.free < needed.database) return reclaimSpaceMessage(databaseDir, needed.database, database.free);
  if (temp.free < needed.temp) return reclaimSpaceMessage(tempDir, needed.temp, temp.free);
  return null;
}
