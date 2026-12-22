import { COMPILE_CACHE, CURRENT_APP, CURRENT_DAEMON, DATA_DIR, INSTALL_DIR, LOG_FILE } from './paths';

/** What every service manager runs: the program, its arguments, its environment and the log its output goes to. */
export type DaemonSpec = {
  program: string;
  args: string[];
  env: Record<string, string>;
  logFile: string;
  workingDir: string;
};

/**
 * Service managers start the daemon with a bare PATH and their own idea of HOME. The daemon gets the operator's PATH,
 * so it finds `claude`, and the data folder this CLI reads the runtime file from. A pool of 16 threads keeps a few
 * Keychain calls that wait for a password from holding every thread the daemon's files and DNS share.
 */
export function daemonEnv(): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    OPS_CONSOLE_DATA_DIR: DATA_DIR,
    UV_THREADPOOL_SIZE: '16',
    NODE_COMPILE_CACHE: COMPILE_CACHE,
    // The daemon rotates the log the service manager appends its output to.
    OPS_CONSOLE_LOG_FILE: LOG_FILE,
  };
  if (process.env.OPS_CONSOLE_PORT) env.OPS_CONSOLE_PORT = process.env.OPS_CONSOLE_PORT;
  return env;
}

export function daemonSpec(): DaemonSpec {
  return {
    program: CURRENT_APP,
    args: [CURRENT_DAEMON],
    env: daemonEnv(),
    logFile: LOG_FILE,
    workingDir: INSTALL_DIR,
  };
}
