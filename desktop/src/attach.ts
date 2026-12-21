import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Runtime } from '@ops-console/shared';

/** A daemon whose process lives but is busy, as in its first seconds, gets this long to answer health, as `start` gives. */
export const BUSY_MS = 15_000;

/** What the desktop app shows instead of the console when it has no daemon to load it from. */
export type AttachProblem =
  /** No installed console: the desktop app is a window onto the daemon and brings none of its own. */
  | { kind: 'not_installed' }
  /** `ops-console start` failed, or the daemon it started never answered. `output` is what the command printed. */
  | { kind: 'start_failed'; output: string }
  /** A development run, which never starts a daemon: `pnpm dev` does. */
  | { kind: 'dev_not_running' };

export type Attached = { ok: true; runtime: Runtime } | { ok: false; problem: AttachProblem };

/** The installed `ops-console` command: the bundled Node and the command's script, as its wrapper runs them. */
export type InstalledCli = { node: string; entry: string };

export type AttachDeps = {
  /** The running daemon, or `null` when none answers health within `patienceMs`. */
  running: (patienceMs: number) => Promise<Runtime | null>;
  /** `null` when no console is installed, or for a development run, which attaches only. */
  cli: InstalledCli | null;
  /** Whether this is a development run. */
  dev: boolean;
  /** Runs `ops-console start` and resolves with its exit code and what it printed. */
  start: (cli: InstalledCli) => Promise<{ code: number; output: string }>;
};

/**
 * Attaches to the running daemon, or starts the installed one through its own CLI and attaches once it answers. The
 * CLI's `start` registers the daemon with the Service manager, so it keeps running after the desktop app quits.
 */
export async function attachDaemon(deps: AttachDeps): Promise<Attached> {
  const running = await deps.running(BUSY_MS);
  if (running) return { ok: true, runtime: running };
  if (deps.dev) return { ok: false, problem: { kind: 'dev_not_running' } };
  if (deps.cli === null) return { ok: false, problem: { kind: 'not_installed' } };
  const started = await deps.start(deps.cli);
  if (started.code !== 0) return { ok: false, problem: { kind: 'start_failed', output: started.output } };
  const answered = await deps.running(BUSY_MS);
  if (answered) return { ok: true, runtime: answered };
  return {
    ok: false,
    problem: { kind: 'start_failed', output: `${started.output}\nThe daemon did not answer after it started.`.trim() },
  };
}

/** The installed command when both its Node and its script are on disk. */
export function installedCli(paths: InstalledCli): InstalledCli | null {
  return existsSync(paths.node) && existsSync(paths.entry) ? paths : null;
}

/** How long `ops-console start` may take: it waits up to 15 seconds for the daemon, plus launchd or systemd. */
const START_TIMEOUT_MS = 60_000;

/**
 * Runs `ops-console start` with the operator's login PATH, which the daemon inherits so it finds `claude` and the other
 * CLIs: an app opened from the Finder, the Start menu or a desktop launcher has only the system's.
 */
export function runStart(cli: InstalledCli, env: NodeJS.ProcessEnv): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      cli.node,
      [cli.entry, 'start'],
      { env: { ...env, UV_THREADPOOL_SIZE: env.UV_THREADPOOL_SIZE ?? '16' }, timeout: START_TIMEOUT_MS },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        if (!error) {
          resolve({ code: 0, output });
          return;
        }
        const code = typeof error.code === 'number' ? error.code : 1;
        resolve({ code: code === 0 ? 1 : code, output: output || error.message });
      },
    );
  });
}

/** How long the login shell may take to print its PATH: a slow `.zshrc` must not hold the window. */
const LOGIN_SHELL_TIMEOUT_MS = 5_000;

/**
 * The PATH the operator's login shell sets, on macOS and Linux; `null` when the shell fails or takes too long, and on
 * Windows, where an app started from the Start menu already gets the user's PATH.
 */
export function loginShellPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (platform === 'win32') return Promise.resolve(null);
  const shell = env.SHELL?.trim() || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  const marker = '__OPS_CONSOLE_PATH__';
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
      { env, timeout: LOGIN_SHELL_TIMEOUT_MS },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        // Profiles print banners; the PATH is what sits between the markers.
        const found = stdout.split(marker)[1];
        resolve(found?.trim() ? found.trim() : null);
      },
    );
  });
}

/** The login PATH first, then whatever the app was started with, each folder once. */
export function mergePaths(login: string | null, current: string | undefined, separator: string): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const folder of [...(login ?? '').split(separator), ...(current ?? '').split(separator)]) {
    if (folder === '' || seen.has(folder)) continue;
    seen.add(folder);
    merged.push(folder);
  }
  return merged.join(separator);
}
