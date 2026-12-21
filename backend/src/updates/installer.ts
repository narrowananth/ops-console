import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const INSTALLER = Symbol('INSTALLER');

/** Installs a release over the running console and starts it again on the new version. */
export interface Installer {
  /**
   * Puts `version` in place, from `releaseUrl` (a Managed policy's mirror) or GitHub; the running daemon keeps going on
   * the old one until `restart`.
   */
  install(version: string, releaseUrl?: string | null): Promise<void>;
  /** Stops this daemon; its service manager starts it again from `current`, now the new version. */
  restart(): void;
}

/**
 * The installer's environment: the version asked for, and no PSModulePath. Windows PowerShell 5.1 started by a daemon
 * that pwsh launched would inherit pwsh's module path and load none of its own modules; sh ignores it.
 */
function installerEnv(base: NodeJS.ProcessEnv, version: string, releaseUrl: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, OPS_CONSOLE_VERSION: version };
  delete env.OPS_CONSOLE_RELEASE_URL;
  delete env.OPS_CONSOLE_CHANNEL;
  if (releaseUrl) env.OPS_CONSOLE_RELEASE_URL = releaseUrl;
  for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name];
  return env;
}

type InstallerOptions = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** This daemon's pid. */
  pid?: number;
  /** Ends this daemon the way a stop does. */
  stop?: () => void;
};

/**
 * Runs the installer of the installed version, `install.sh` or on Windows `install.ps1`, which points `current` at
 * the new one.
 */
export class ScriptInstaller implements Installer {
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pid: number;
  private readonly stop: () => void;

  /** `versionRoot`: the installed version folder, which holds the installer. */
  constructor(
    private readonly versionRoot: string,
    options: InstallerOptions = {},
  ) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.pid = options.pid ?? process.pid;
    // Windows has no SIGTERM to send; the daemon's own handler stops it as one would.
    this.stop =
      options.stop ??
      (() => (this.platform === 'win32' ? process.emit('SIGTERM', 'SIGTERM') : process.kill(this.pid, 'SIGTERM')));
  }

  install(version: string, releaseUrl: string | null = null): Promise<void> {
    const [command, ...args] =
      this.platform === 'win32'
        ? [
            'powershell',
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(this.versionRoot, 'install.ps1'),
          ]
        : ['sh', path.join(this.versionRoot, 'install.sh')];
    return new Promise((resolve, reject) => {
      const child = spawn(command ?? '', args, {
        env: { ...installerEnv(this.env, version, releaseUrl), OPS_CONSOLE_NO_OPEN: '1', OPS_CONSOLE_NO_DESKTOP: '1' },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else
          reject(
            new Error(stderr.trim().split(/\r?\n/).at(-1) || `${path.basename(args.at(-1) ?? '')} exited ${code}`),
          );
      });
    });
  }

  /**
   * launchd, the systemd unit and the scheduled task each start the daemon again once it stops. A daemon `ops-console
   * start` ran on its own, on Linux with no systemd user manager, has nothing to start it: the new version's CLI starts
   * it once this one has exited.
   */
  restart(): void {
    // A moment for the answer and the `update.changed` event to leave first.
    setTimeout(() => {
      if (this.detached()) this.startAfterExit();
      this.stop();
    }, 500);
  }

  /** `ops-console start` with no systemd user manager writes the daemon's pid here. */
  private detached(): boolean {
    const dataDir = this.env.OPS_CONSOLE_DATA_DIR;
    if (this.platform !== 'linux' || !dataDir) return false;
    try {
      return Number.parseInt(readFileSync(path.join(dataDir, 'daemon.pid'), 'utf8'), 10) === this.pid;
    } catch {
      return false;
    }
  }

  private startAfterExit(): void {
    // versions/<version>, or `current` itself when the daemon was started through it.
    const parent = path.dirname(this.versionRoot);
    const install = path.basename(parent) === 'versions' ? path.dirname(parent) : parent;
    const cli = path.join(install, 'current', 'bin', 'ops-console');
    // The pid and the command reach the script as arguments, never as script text.
    const waitThenStart = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec "$2" start';
    spawn('sh', ['-c', waitThenStart, 'sh', String(this.pid), cli], {
      env: this.env,
      detached: true,
      stdio: 'ignore',
    }).unref();
  }
}
