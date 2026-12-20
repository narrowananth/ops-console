import path from 'node:path';
import { commandLines } from '../processes/process-tree';

/**
 * Ends a Chrome that an earlier daemon left behind after it was killed: any process whose command line names a profile
 * folder under `<dataDir>/browser/`. A daemon never starts with a Chrome of its own running, so these have no owner.
 */
export async function killOrphanChromes(dataDir: string): Promise<number> {
  const marker = `--user-data-dir=${path.join(dataDir, 'browser')}${path.sep}`;
  let listing: Awaited<ReturnType<typeof commandLines>>;
  try {
    listing = await commandLines();
  } catch {
    return 0;
  }
  let killed = 0;
  for (const { pid, command } of listing) {
    if (!command.includes(marker) || pid === process.pid) continue;
    try {
      process.kill(pid, 'SIGKILL');
      killed++;
    } catch {}
  }
  return killed;
}
