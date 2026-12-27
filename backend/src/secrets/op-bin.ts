import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { findOnPath } from '../common/platform';

/** Where 1Password's installers put `op` off a service's PATH: Homebrew, the macOS and Linux packages, winget. */
export function opPlaces(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'win32') {
    // winget's links: the user's, and the machine-wide ones an elevated install makes.
    return [
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'op.exe'),
      env.ProgramFiles && path.join(env.ProgramFiles, 'WinGet', 'Links', 'op.exe'),
    ].filter((place): place is string => Boolean(place));
  }
  return ['/opt/homebrew/bin/op', '/usr/local/bin/op', '/usr/bin/op'];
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

/** `op` on `searchPath`, else the first of its usual places that runs; null when this machine has none. */
export function findOp(searchPath: string, platform: string = process.platform): string | null {
  const onPath = findOnPath('op', platform, { PATH: searchPath, PATHEXT: process.env.PATHEXT });
  return onPath ?? opPlaces(platform).find((place) => runnable(place, platform)) ?? null;
}
