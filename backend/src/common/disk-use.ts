import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The sizes of the files under a path, added up, for Windows, which has no `du`; links are not followed. */
async function fileSizes(target: string): Promise<number> {
  const info = await lstat(target).catch(() => null);
  if (info === null) return 0;
  if (!info.isDirectory()) return info.size;
  const entries = await readdir(target).catch(() => []);
  let total = 0;
  for (const entry of entries) total += await fileSizes(path.join(target, entry));
  return total;
}

/** The bytes a path holds, as `du` counts them; 0 when it is not there. */
export async function diskUse(target: string): Promise<number> {
  if (process.platform === 'win32') return fileSizes(target);
  try {
    const { stdout } = await run('du', ['-sk', target], { timeout: 60_000 });
    return Number(stdout.split(/\s/, 1)[0]) * 1024 || 0;
  } catch {
    return 0;
  }
}
