import { readlink } from 'node:fs/promises';
import { output } from './command';

/**
 * The folder a process works in now, as a shell is after `cd`: `/proc` on Linux, `lsof` on macOS. Null on Windows, or
 * when the process is gone.
 */
export async function currentFolder(pid: number, platform: string = process.platform): Promise<string | null> {
  if (platform === 'linux') return readlink(`/proc/${pid}/cwd`).catch(() => null);
  if (platform !== 'darwin') return null;
  const text = await output('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).catch(() => '');
  const line = text.split('\n').find((one) => one.startsWith('n'));
  return line ? line.slice(1) : null;
}
