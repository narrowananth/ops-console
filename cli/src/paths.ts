import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ConsolePlatform, consolePaths, consolePlatform } from '@ops-console/shared';

type Env = Record<string, string | undefined>;

/** Every file and folder the CLI reads or writes on one OS. */
export type CliPaths = {
  install: string;
  /** Node keeps compiled code here, so the daemon's 6 MB bundle is not parsed again on every start. */
  compileCache: string;
  /** The program the service manager runs: Ops Console.app on a Mac, so macOS lists it by that name; else Node. */
  program: string;
  daemon: string;
  /** The bundled Node every `ops-console` command runs on, and the command's own script: what the desktop app runs. */
  node: string;
  entry: string;
  binLink: string;
  data: string;
  runtimeFile: string;
  logs: string;
  logFile: string;
  /** launchd's plist on macOS, the systemd user unit on Linux, the task's wrapper script on Windows. */
  serviceFile: string;
  /** Where the daemon started with no systemd user manager writes its pid. */
  pidFile: string;
};

export const LABEL = 'dev.ops-console';
/** The systemd unit and the scheduled task share this name. */
export const SERVICE_NAME = 'ops-console';

export function cliPaths(platform: ConsolePlatform, home: string, env: Env): CliPaths {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const folders = consolePaths(platform, home, env);
  const current = p.join(folders.install, 'current');
  const byOs = {
    darwin: {
      program: p.join(current, 'Ops Console.app', 'Contents', 'MacOS', 'Ops Console'),
      binLink: p.join(home, '.local', 'bin', 'ops-console'),
      serviceFile: p.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`),
    },
    linux: {
      program: p.join(current, 'node', 'bin', 'node'),
      binLink: p.join(home, '.local', 'bin', 'ops-console'),
      // The user manager reads ~/.config, whatever XDG_CONFIG_HOME the shell running `start` sets.
      serviceFile: p.join(home, '.config', 'systemd', 'user', `${SERVICE_NAME}.service`),
    },
    win32: {
      program: p.join(current, 'node', 'node.exe'),
      binLink: p.join(folders.install, 'bin', 'ops-console.cmd'),
      serviceFile: p.join(folders.install, 'daemon.cmd'),
    },
  }[platform];
  return {
    install: folders.install,
    compileCache: p.join(folders.install, 'compile-cache'),
    daemon: p.join(current, 'app', 'main.js'),
    node: platform === 'win32' ? p.join(current, 'node', 'node.exe') : p.join(current, 'node', 'bin', 'node'),
    entry: p.join(current, 'cli', 'ops-console.js'),
    data: folders.data,
    runtimeFile: p.join(folders.data, 'runtime.json'),
    logs: folders.logs,
    logFile: p.join(folders.logs, 'daemon.log'),
    pidFile: p.join(folders.data, 'daemon.pid'),
    ...byOs,
  };
}

function hostPlatform(): ConsolePlatform {
  const platform = consolePlatform(process.platform);
  if (!platform) throw new Error(`ops-console does not run on ${process.platform}`);
  return platform;
}

export const PLATFORM = hostPlatform();
const paths = cliPaths(PLATFORM, homedir(), process.env);

export const INSTALL_DIR = paths.install;
export const COMPILE_CACHE = paths.compileCache;
export const CURRENT_APP = paths.program;
export const CURRENT_DAEMON = paths.daemon;
export const BIN_LINK = paths.binLink;
export const PLIST = paths.serviceFile;
export const SERVICE_FILE = paths.serviceFile;
export const PID_FILE = paths.pidFile;
export const DATA_DIR = paths.data;
export const RUNTIME_FILE = paths.runtimeFile;
export const LOG_DIR = paths.logs;
export const LOG_FILE = paths.logFile;

/** The installed version folder: `cli/ops-console.js` sits one level below it. */
export const VERSION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
