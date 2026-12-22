import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { ErrorCode, SERVICE_ENV_FILE } from '@ops-console/shared';
import { RUNTIME_FILE } from './data-dir';
import { ApiError } from './errors';

/** The daemon's own state in the data folder: its address and session token, its start settings and its database. */
const INTERNAL_NAMES = new Set([RUNTIME_FILE, SERVICE_ENV_FILE, 'state.db', 'state.db-wal', 'state.db-shm']);

/** Paths that reopen a file the daemon holds open, whatever it is. */
const DESCRIPTOR_FOLDERS = ['/dev/fd', '/proc/self/fd', '/dev/stdin'];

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
  return file === folder || file.startsWith(`${folder}/`);
}

/**
 * Whether `file`, an absolute path, is a Server-internal file: one of the daemon's own state files in `dataDir`, or a
 * path under `/dev/fd`. Pass the path both as named and with its links resolved; either matching refuses it.
 */
export function isServerInternal(file: string, dataDir: string): boolean {
  if (DESCRIPTOR_FOLDERS.some((folder) => under(file, folder))) return true;
  const dir = path.dirname(file);
  if (!INTERNAL_NAMES.has(path.basename(file))) return false;
  return dir === realDir(dataDir) || dir === path.resolve(dataDir);
}

/** Refuses a Server-internal file with 403 `server_internal_file`, after resolving its links. */
export async function refuseServerInternal(file: string, dataDir: string): Promise<void> {
  const absolute = path.resolve(file);
  const real = await realpath(absolute).catch(() => absolute);
  if (isServerInternal(absolute, dataDir) || isServerInternal(real, dataDir)) {
    throw new ApiError(403, ErrorCode.ServerInternalFile, `${file} is one of the console's own files`);
  }
}
