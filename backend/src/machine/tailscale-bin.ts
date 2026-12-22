import { accessSync, constants, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findOnPath } from '../common/platform';

/**
 * Where Tailscale's CLI lives off the login PATH. On macOS the app's own binary is the CLI, for the standalone and App
 * Store builds alike; Homebrew's formula links `tailscale` into its bin folder. Linux packages put it in `/usr/bin`,
 * the snap in `/snap/bin`; the Windows installer in Program Files.
 */
export function tailscalePlaces(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string[] {
  if (platform === 'darwin') {
    const app = path.join('Tailscale.app', 'Contents', 'MacOS', 'Tailscale');
    return [
      '/opt/homebrew/bin/tailscale',
      '/usr/local/bin/tailscale',
      path.join('/Applications', app),
      path.join(home, 'Applications', app),
    ];
  }
  if (platform === 'win32') {
    return [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)']]
      .filter((folder): folder is string => folder !== undefined && folder !== '')
      .map((folder) => path.join(folder, 'Tailscale', 'tailscale.exe'));
  }
  return ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale'];
}

function runnable(file: string, platform: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `tailscale` on the login PATH, else the first of `places` that runs; null when this machine has neither. */
export function findTailscale(
  searchPath: string,
  platform: string = process.platform,
  places: string[] = tailscalePlaces(platform),
): string | null {
  const onPath = findOnPath('tailscale', platform, { PATH: searchPath, PATHEXT: process.env.PATHEXT });
  return onPath ?? places.find((place) => runnable(place, platform)) ?? null;
}
