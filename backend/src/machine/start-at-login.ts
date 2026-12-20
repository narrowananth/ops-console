import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { consolePlatform, type StartAtLogin } from '@ops-console/shared';
import { appPath } from './disk-access';

const exec = promisify(execFile);

/** System Settings › General › Login Items & Extensions, where App Background Activity lists the agent. */
const SETTINGS_URL = 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension';
/** The launchd label `ops-console start` loads; the dev build's is `dev.ops-console.dev`. */
const LABEL = 'dev.ops-console';
/** The systemd user unit and the scheduled task `ops-console start` writes on Linux and Windows. */
const UNIT = 'ops-console.service';
const TASK = 'ops-console';

export const START_AT_LOGIN = Symbol('START_AT_LOGIN');

/** Whether the service manager starts the daemon at login: launchd on macOS, systemd on Linux, Task Scheduler on Windows. */
export interface StartAtLoginGate {
  check(): Promise<StartAtLogin>;
  /** Opens Login Items & Extensions in System Settings; nothing off macOS. */
  openSettings(): Promise<void>;
  /**
   * The command that turns starting at login on or off: the systemd unit's or the scheduled task's. Null on macOS,
   * where the operator switches it in Login Items, and where nothing is set up yet to switch.
   */
  switchCommand(on: boolean): Promise<string[] | null>;
  /** Runs `switchCommand(on)`; rejects when the service manager refuses. */
  turn(on: boolean): Promise<void>;
}

/** Runs a service manager command and answers what it printed; rejects when it exits with an error. */
export type ServiceRun = (file: string, args: string[]) => Promise<string>;

const runService: ServiceRun = async (file, args) => (await exec(file, args, { windowsHide: true })).stdout;

/** Where the daemon reads the service manager from; tests pass another OS, home and a fake command. */
export type ServiceHost = {
  platform: string;
  home: string;
  run: ServiceRun;
};

export class ServiceStartAtLogin implements StartAtLoginGate {
  private readonly host: ServiceHost;

  constructor(host: Partial<ServiceHost> = {}) {
    this.host = { platform: process.platform, home: os.homedir(), run: runService, ...host };
  }

  async check(): Promise<StartAtLogin> {
    const os = consolePlatform(this.host.platform);
    if (os === 'win32') return { on: await this.scheduledTask(), dev_build: false, os };
    if (os !== 'darwin') return { on: os === 'linux' ? await this.systemd() : null, dev_build: false, os: 'linux' };
    const app = appPath();
    // `pnpm dev` runs its app only while it runs, from a plist outside LaunchAgents, so login never starts it.
    if (app === null || app.endsWith(' (dev).app')) return { on: false, dev_build: true, os };
    const plist = path.join(this.host.home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
    return { on: existsSync(plist) && !(await this.launchdDisabled()), dev_build: false, os };
  }

  async openSettings(): Promise<void> {
    if (this.host.platform !== 'darwin') return;
    await this.host.run('open', [SETTINGS_URL]);
  }

  /**
   * `systemctl --user enable` or `disable` on Linux, `schtasks /change /enable` or `/disable` on Windows. Neither starts
   * or stops the daemon that is running now: only the next login changes.
   */
  async switchCommand(on: boolean): Promise<string[] | null> {
    const { on: now } = await this.check();
    if (now === null) return null;
    if (this.host.platform === 'linux') return ['systemctl', '--user', on ? 'enable' : 'disable', UNIT];
    if (this.host.platform === 'win32') return ['schtasks', '/change', '/tn', TASK, on ? '/enable' : '/disable'];
    return null;
  }

  async turn(on: boolean): Promise<void> {
    const command = await this.switchCommand(on);
    if (command === null) throw new Error('Start at login has nothing to switch here');
    const [file = '', ...args] = command;
    await this.host.run(file, args);
  }

  /** `ops-console stop` disables the label, so it stays stopped across logins until the next start. */
  private async launchdDisabled(): Promise<boolean> {
    try {
      const stdout = await this.host.run('launchctl', ['print-disabled', `gui/${process.getuid?.() ?? 0}`]);
      return new RegExp(`"${LABEL.replaceAll('.', '\\.')}" => (disabled|true)`).test(stdout);
    } catch {
      return false;
    }
  }

  /**
   * Null with no unit written; `ops-console stop` disables it. `is-enabled` exits non-zero for any state but enabled.
   * The CLI writes the unit under `~/.config` whatever XDG_CONFIG_HOME says, so it is read from there too.
   */
  private async systemd(): Promise<boolean | null> {
    if (!existsSync(path.join(this.host.home, '.config', 'systemd', 'user', UNIT))) return null;
    try {
      return (await this.host.run('systemctl', ['--user', 'is-enabled', UNIT])).trim() === 'enabled';
    } catch {
      return false;
    }
  }

  /**
   * Null with no task registered. Read from the task's XML, whose names Windows does not translate, unlike the status
   * column. schtasks may print it as UTF-16, so the NULs go first.
   */
  private async scheduledTask(): Promise<boolean | null> {
    let xml: string;
    try {
      xml = (await this.host.run('schtasks', ['/query', '/tn', TASK, '/xml'])).replaceAll('\0', '');
    } catch {
      return null;
    }
    const settings = /<Settings>([\s\S]*?)<\/Settings>/.exec(xml)?.[1] ?? '';
    return !/<Enabled>\s*false\s*<\/Enabled>/i.test(settings);
  }
}
