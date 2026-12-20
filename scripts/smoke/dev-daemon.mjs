// Starts the daemon `pnpm build` made (backend/dist/main.js) on a fresh data folder and its own Keychain service, drives
// it with e2e.mjs, then stops it:
//   node scripts/smoke/dev-daemon.mjs [e2e.mjs arguments, such as --admin]
// CI runs it on every pull request, on Linux inside scripts/smoke/linux-session.sh for the Secret Service. The daemon's
// log is printed when a step fails.
import { spawn } from 'node:child_process';
import { mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../..');
const dataDir = mkdtempSync(path.join(tmpdir(), 'ops-console-smoke-'));
const logFile = path.join(dataDir, 'daemon.log');
const env = {
  ...process.env,
  OPS_CONSOLE_DATA_DIR: dataDir,
  OPS_CONSOLE_PORT: '0',
  // Items of their own, apart from an installed console's and from `pnpm dev`'s.
  OPS_CONSOLE_KEYCHAIN_SERVICE: 'ops-console-smoke',
};

const log = openSync(logFile, 'a');
const daemon = spawn(process.execPath, [path.join(repo, 'backend/dist/main.js')], { env, stdio: ['ignore', log, log] });
const exited = new Promise((resolve) => daemon.once('exit', resolve));

// Arguments pass through to e2e.mjs, such as --admin.
const smoke = spawn(process.execPath, [path.join(import.meta.dirname, 'e2e.mjs'), ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
});
const code = await new Promise((resolve) => smoke.once('exit', (status) => resolve(status ?? 1)));

daemon.kill('SIGTERM');
await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 25_000))]);
if (code !== 0) {
  console.error(`\n--- daemon log (${logFile}) ---`);
  console.error(readFileSync(logFile, 'utf8').split('\n').slice(-60).join('\n'));
}
process.exit(code);
