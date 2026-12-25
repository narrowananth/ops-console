import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { DB_BACKUP_DIR, ErrorCode, OPEN_PAGES_DIR, SERVICE_ENV_FILE } from '@ops-console/shared';
import { RUNTIME_FILE } from './data-dir';
import { ApiError } from './errors';

/** The daemon's own state in the data folder: its address and session token, its start settings and its database. */
const INTERNAL_NAMES = new Set([RUNTIME_FILE, SERVICE_ENV_FILE, 'state.db', 'state.db-wal', 'state.db-shm']);

/** Its internal folders: the database copy an update keeps, and the pages `ops-console open` signs a browser in with. */
const INTERNAL_FOLDERS = [DB_BACKUP_DIR, OPEN_PAGES_DIR];

/** Paths that reopen a file the daemon holds open, whatever it is. */
const DESCRIPTOR_FOLDERS = ['/dev/fd', '/proc/self/fd', '/dev/stdin'];
/** macOS's other ways to name any file: by its number, and with a rule for links before its path. */
const ALIAS_FOLDERS = ['/.vol', '/.nofollow', '/.resolve'];
/** Where macOS keeps the disk with the home folders, which it shows at `/` too. */
const DATA_VOLUME = '/system/volumes/data';

const realDirs = new Map<string, string>();

function realDir(dataDir: string): string {
  let real = realDirs.get(dataDir);
  if (real === undefined) {
    try {
      real = realpathSync(dataDir);
    } catch {
      real = path.resolve(dataDir);
    }
    realDirs.set(dataDir, real);
  }
  return real;
}

function under(file: string, folder: string): boolean {
  return file === folder || file.startsWith(`${folder}/`) || file.startsWith(folder + path.sep);
}

/**
 * Whether `file`, an absolute path, is a Server-internal file: one of the daemon's own state files in `dataDir`, a
 * file of its internal folders, or a path that can name any file, such as one under `/dev/fd`. Pass the path both as
 * named and with its links resolved; either matching refuses it. Upper and lower case count as the same: on macOS
 * `SERVICE.env` is `service.env`.
 */
export function isServerInternal(file: string, dataDir: string): boolean {
  const lower = file.toLowerCase();
  if ([...DESCRIPTOR_FOLDERS, ...ALIAS_FOLDERS].some((folder) => under(lower, folder))) return true;
  const named = under(lower, DATA_VOLUME) ? lower.slice(DATA_VOLUME.length) : lower;
  return [realDir(dataDir), path.resolve(dataDir)]
    .map((dir) => dir.toLowerCase())
    .some(
      (dir) =>
        (path.dirname(named) === dir && INTERNAL_NAMES.has(path.basename(named))) ||
        INTERNAL_FOLDERS.some((folder) => under(named, path.join(dir, folder))),
    );
}

/** Refuses a Server-internal file with 403 `server_internal_file`, after resolving its links. */
export async function refuseServerInternal(file: string, dataDir: string): Promise<void> {
  const absolute = path.resolve(file);
  const real = await realpath(absolute).catch(() => absolute);
  if (isServerInternal(absolute, dataDir) || isServerInternal(real, dataDir)) {
    throw new ApiError(403, ErrorCode.ServerInternalFile, `${file} is one of the console's own files`);
  }
}
