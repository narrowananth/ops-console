// Electron's own install script is off in `pnpm install` (pnpm-workspace.yaml), so CI never downloads the runtime.
// The desktop scripts fetch it the first time they need it.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The Electron binary, downloaded first if this checkout has none yet. */
export function electronBinary() {
  try {
    return require('electron');
  } catch {
    const install = require.resolve('electron/install.js');
    console.log('Downloading the Electron runtime…');
    const result = spawnSync(process.execPath, [install], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Electron did not download; see the output above.');
    return require('electron');
  }
}
