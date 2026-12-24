import { spawn } from 'node:child_process';

const SOURCE = 'https://raw.githubusercontent.com/narrowananth/ops-console/main';

/** The install command as the status page shows it, to run in a terminal. */
export const installCommand = (platform: NodeJS.Platform) =>
  platform === 'win32' ? `irm ${SOURCE}/install.ps1 | iex` : `curl -fsSL ${SOURCE}/install.sh | sh`;

export type InstallScript = { file: string; args: string[] };

/** The same install run by the app. The script is fetched whole first: a pipe would hide a failed download. */
export function installScript(platform: NodeJS.Platform): InstallScript {
  if (platform === 'win32') {
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `$ProgressPreference = 'SilentlyContinue'; ${installCommand(platform)}`,
      ],
    };
  }
  const fetched = `script=$(curl -fsSL --connect-timeout 20 --max-time 60 ${SOURCE}/install.sh)`;
  return { file: '/bin/sh', args: ['-c', `${fetched} && printf '%s\\n' "$script" | sh`] };
}

/** What the script last printed, or how far its current download is. */
export type InstallProgress = { line: string } | { percent: number };

/** One piece of the script's output: curl's and install.ps1's progress both carry a percentage. */
export function readProgress(piece: string): InstallProgress | null {
  const line = piece.trim();
  if (line === '') return null;
  const percent = /^(?:[#=O\s-]*|[\d.,\s]+ of [\d.,\s]+ MB, )(\d{1,3})(?:[.,]\d+)?%$/.exec(line)?.[1];
  if (percent !== undefined) return { percent: Math.min(100, Number(percent)) };
  // The bar curl draws before it knows the size.
  return /^[#=O\s-]+$/.test(line) ? null : { line };
}

/**
 * Runs the install script without a terminal, so it asks nothing: the first start asks for Administrator access. The
 * app opens the console itself once it is installed.
 */
export function runInstall(
  script: InstallScript,
  env: NodeJS.ProcessEnv,
  report: (progress: InstallProgress) => void,
): { done: Promise<{ code: number; output: string }>; stop: () => void } {
  const posix = process.platform !== 'win32';
  const child = spawn(script.file, script.args, {
    env: { ...env, OPS_CONSOLE_PROGRESS: '1', OPS_CONSOLE_NO_DESKTOP: '1', OPS_CONSOLE_NO_OPEN: '1' },
    // A group of its own has no terminal to ask on, and stops whole.
    detached: posix,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end();
  const lines: string[] = [];
  const read = (stream: NodeJS.ReadableStream) => {
    let rest = '';
    const take = (piece: string) => {
      const progress = readProgress(piece);
      if (progress === null) return;
      if ('line' in progress) lines.push(progress.line);
      report(progress);
    };
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const pieces = (rest + chunk).split(/[\r\n]/);
      rest = pieces.pop() ?? '';
      pieces.forEach(take);
    });
    stream.on('end', () => take(rest));
  };
  read(child.stdout);
  read(child.stderr);
  const done = new Promise<{ code: number; output: string }>((resolve) => {
    child.on('error', (error) => resolve({ code: 1, output: error.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, output: lines.join('\n') }));
  });
  const stop = () => {
    if (posix && child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    } else child.kill();
  };
  return { done, stop };
}
