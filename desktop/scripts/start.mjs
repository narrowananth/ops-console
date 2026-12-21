// Runs the desktop app from source: `pnpm desktop` attaches to the installed console (starting it if needed);
// `pnpm desktop --dev` attaches to `pnpm dev`'s backend and shows Vite's UI on 4555.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { launcherBinary } from './electron-runtime.mjs';

const desktop = path.resolve(import.meta.dirname, '..');
const built = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: desktop, stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);

const env = { ...process.env };
if (process.argv.includes('--dev')) {
  env.OPS_CONSOLE_DESKTOP_UI = 'http://127.0.0.1:4555';
  env.OPS_CONSOLE_DATA_DIR = path.resolve(desktop, '../backend/.data');
}
const child = spawn(launcherBinary(), [desktop], { env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
