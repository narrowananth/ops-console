import { execFile } from 'node:child_process';

/** Runs a program and answers its standard output; rejects when it fails or takes over five seconds. */
export type Run = (file: string, args: string[]) => Promise<string>;

export const runProgram: Run = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 5_000, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    ),
  );

/** Windows' `NetworkCostType` of the internet connection: Fixed and Variable cost money per byte. */
export function windowsCostIsMetered(output: string): boolean {
  const cost = output.trim().toLowerCase();
  return cost === 'fixed' || cost === 'variable';
}

/** NetworkManager's `Metered` as `busctl` prints it (`u 1`): 1 is yes, 3 is guess-yes. */
export function networkManagerIsMetered(output: string): boolean {
  const value = /^u\s+(\d+)/.exec(output.trim())?.[1];
  return value === '1' || value === '3';
}

const WINDOWS_COST =
  '[void][Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime];' +
  '$p=[Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile();' +
  'if($p){$p.GetConnectionCost().NetworkCostType}else{"Unknown"}';

/**
 * Whether the machine's connection is metered, read fresh each time. macOS gives the main process no such reading, and a
 * read that fails counts as unmetered.
 */
export async function isMetered(platform: NodeJS.Platform, run: Run = runProgram): Promise<boolean> {
  try {
    if (platform === 'win32') {
      return windowsCostIsMetered(
        await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_COST]),
      );
    }
    if (platform === 'linux') {
      return networkManagerIsMetered(
        await run('busctl', [
          'get-property',
          'org.freedesktop.NetworkManager',
          '/org/freedesktop/NetworkManager',
          'org.freedesktop.NetworkManager',
          'Metered',
        ]),
      );
    }
    return false;
  } catch {
    return false;
  }
}
