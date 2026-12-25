#!/usr/bin/env node
// The `ops-console` npm package's command: `npx ops-console [command]`. It installs the console with the install
// script the package carries when this machine has none, then runs the installed `ops-console` with the same
// arguments. No arguments starts the console and opens it. Plain Node, no dependencies: it runs before anything is
// installed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the installed console's command and VERSION live on this OS. */
export function installedPaths(platform, home, env) {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    const current = path.win32.join(local, 'ops-console', 'current');
    return {
      command: path.win32.join(current, 'bin', 'ops-console.cmd'),
      version: path.win32.join(current, 'VERSION'),
    };
  }
  const current = path.posix.join(home, '.ops-console', 'current');
  return { command: path.posix.join(current, 'bin', 'ops-console'), version: path.posix.join(current, 'VERSION') };
}

/** The install script in the package's own `folder`, as a command line for the OS. */
export function installCommand(platform, folder) {
  if (platform === 'win32') {
    const script = path.win32.join(folder, 'install.ps1');
    return { file: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script] };
  }
  return { file: 'sh', args: [path.posix.join(folder, 'install.sh')] };
}

/**
 * What the launcher runs, in order. An install comes first when none is there; `update` and `uninstall` act on what is
 * installed as it is. No arguments means `start`, then `open`.
 */
export function launchPlan({ platform, installed, folder, args }) {
  const steps = [];
  if (!installed) {
    if (args[0] === 'uninstall') return [{ kind: 'say', text: 'ops-console is not installed; nothing to remove' }];
    steps.push({ kind: 'install', ...installCommand(platform, folder) });
  }
  const runs = args.length === 0 ? [['start'], ['open']] : [args];
  for (const run of runs) steps.push({ kind: 'run', args: run });
  return steps;
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const { version } = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  const paths = installedPaths(process.platform, homedir(), process.env);
  const env = { ...process.env, OPS_CONSOLE_VERSION: version, OPS_CONSOLE_NO_OPEN: '1' };
  const plan = launchPlan({
    platform: process.platform,
    installed: existsSync(paths.command),
    folder: here,
    args: process.argv.slice(2),
  });
  for (const step of plan) {
    if (step.kind === 'say') {
      console.error(`ops-console: ${step.text}`);
      continue;
    }
    const [file, args] = step.kind === 'install' ? [step.file, step.args] : [paths.command, step.args];
    // A .cmd runs only through the shell on Windows.
    const result = spawnSync(file, args, {
      stdio: 'inherit',
      env,
      shell: process.platform === 'win32' && step.kind === 'run',
    });
    if (result.error) {
      console.error(`ops-console: ${result.error.message}`);
      process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

// `npx` starts this file through a link in `.bin`.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
