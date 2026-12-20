import path from 'node:path';

/**
 * The folder holding the console's `sudo` wrapper and askpass helper while Administrator access is on (Linux and macOS),
 * else null. The Administrator access service sets it; whatever builds an environment for a command the console starts
 * puts it first on that PATH, so the command's `sudo` is the wrapper, and sets `SUDO_ASKPASS` to the helper, so
 * `sudo -A` works even where a shell rebuilt PATH with the system's `sudo` first (macOS's `path_helper`).
 */
let bin: string | null = null;

export function setAdminBin(folder: string | null): void {
  const before = bin;
  bin = folder;
  // The daemon's own PATH reaches every environment built from `process.env`: runs, integration CLIs, Setup tools.
  const rest = (process.env.PATH ?? '').split(path.delimiter).filter((entry) => entry !== '' && entry !== before);
  process.env.PATH = [...(folder === null ? [] : [folder]), ...rest].join(path.delimiter);
  if (folder === null) delete process.env.SUDO_ASKPASS;
  else process.env.SUDO_ASKPASS = askpassIn(folder);
}

const askpassIn = (folder: string) => path.join(folder, 'askpass');

/** The askpass helper `sudo -A` runs while Administrator access is on; null while it is off. */
export function adminAskpass(): string | null {
  return bin === null ? null : askpassIn(bin);
}

export function adminBin(): string | null {
  return bin;
}

/** `searchPath` with the wrapper's folder first while Administrator access is on; as it was otherwise. */
export function withAdminPath(searchPath: string): string {
  if (bin === null) return searchPath;
  const rest = searchPath.split(path.delimiter).filter((entry) => entry !== '' && entry !== bin);
  return [bin, ...rest].join(path.delimiter);
}
