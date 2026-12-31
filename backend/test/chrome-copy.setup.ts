import path from 'node:path';
import { copyChrome, dropOldChromes, findChrome } from '../src/browser/browser-options';

/**
 * Gives every Chrome test one copy of Chrome that macOS has scanned already. Each test's daemon has a data folder of its
 * own, and would otherwise copy the app and have it scanned again. Kept in `node_modules` for the next run.
 */
export default async function setup(): Promise<void> {
  const chrome = findChrome();
  if (process.platform !== 'darwin' || chrome === null || process.env.OPS_CONSOLE_CHROME_PATH !== undefined) return;
  const folder = path.join(import.meta.dirname, '../node_modules/.cache/ops-console-test');
  await dropOldChromes(chrome, folder);
  process.env.OPS_CONSOLE_CHROME_PATH = await copyChrome(chrome, folder);
}
