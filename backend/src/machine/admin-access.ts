import { spawn } from 'node:child_process';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { type AdminAccess, consolePlatform, ErrorCode } from '@ops-console/shared';
import { z } from 'zod';
import { LocalToolsNote } from '../agent/local-tools-note';
import { adminBin, setAdminBin } from '../common/admin-path';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { execProgram, findOnPath, machinePaths } from '../common/platform';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { powershell } from '../processes/powershell';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

import { ADMIN_PASSWORD_KEY } from './admin-key';

export { ADMIN_PASSWORD_KEY };

/** A stored password is checked against sudo again at most this often, when the state is read. */
export const RECHECK_MS = 60_000;
const SUDO_MS = 15_000;
/** `ops-console admin on|off` waits on the operator's UAC answer. */
const WINDOWS_CLI_MS = 5 * 60_000;

export const ADMIN_HOST = Symbol('ADMIN_HOST');

/** Where Administrator access runs: the OS, the files its `sudo` wrapper names, and how Windows answers. Tests pass a fake. */
export type AdminHost = {
  platform: string;
  /** The folder of the daemon's entries, where `askpass.js` is. */
  appDir: string;
  /** The Node that runs the askpass helper. */
  nodePath: string;
  /** The Keychain service the helper reads, when it is not the default. */
  keychainService: string | undefined;
  /** `ops-console.cmd` of the installed version, which raises UAC and re-registers the task (Windows). */
  windowsCli: string;
  /** Whether this process runs elevated (Windows). */
  elevated(): Promise<boolean>;
  /** The folders only root writes where a system keeps `sudo`, looked at before PATH. */
  systemBins: string[];
  /** How long a stored password's check holds; a minute unless a test says. */
  recheckMs: number;
};

/** The daemon's own: its entries beside `main.js`, the Node running it, the installed command. */
export function machineAdminHost(): AdminHost {
  return {
    platform: process.platform,
    appDir: path.resolve(process.env.OPS_CONSOLE_APP_DIR ?? path.dirname(process.argv[1] ?? '.')),
    nodePath: process.execPath,
    keychainService: process.env.OPS_CONSOLE_KEYCHAIN_SERVICE || undefined,
    recheckMs: RECHECK_MS,
    // The second is NixOS's, which has no `/usr/bin/sudo`.
    systemBins: ['/usr/bin', '/run/wrappers/bin'],
    windowsCli: path.win32.join(machinePaths('win32', os.homedir()).install, 'current', 'bin', 'ops-console.cmd'),
    elevated: async () =>
      (
        await powershell(
          '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
        )
      ).trim() === 'True',
  };
}

/** `value` as one word of a POSIX shell, whatever it holds. */
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The system's `sudo`: one in `systemBins`, else the first on PATH that is not the console's own wrapper. */
function realSudo(systemBins: string[]): string {
  const wrapper = adminBin();
  const searchPath = [...systemBins, ...(process.env.PATH ?? '').split(path.delimiter)]
    .filter((entry) => entry !== '' && entry !== wrapper)
    .join(path.delimiter);
  return findOnPath('sudo', process.platform, { PATH: searchPath }) ?? '/usr/bin/sudo';
}

/** Whether sudo takes `password`: `sudo -S -k -v` with the password on stdin, never in an argument. */
export function sudoAccepts(password: string, sudo: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(sudo, ['-S', '-k', '-v', '-p', ''], {
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['pipe', 'ignore', 'ignore'],
      timeout: SUDO_MS,
    });
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
    // A sudo that exits before it reads (a missing one, a lockout) fails the write with EPIPE; its exit code answers.
    child.stdin.on('error', () => {});
    child.stdin.end(`${password}\n`);
  });
}

/** Whether sudo runs with no password at all, as a `NOPASSWD` rule or a passwordless account allows: `sudo -n true`. */
function sudoNeedsNoPassword(sudo: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(sudo, ['-n', 'true'], {
      env: { ...process.env, LC_ALL: 'C' },
      stdio: 'ignore',
      timeout: SUDO_MS,
    });
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
}

/** The settings key of the operator's choice: Administrator access is on unless they turned it off. */
export const ADMIN_SETTING = 'admin';
const preferenceSchema = z.enum(['on', 'off']);

const WAITING_FOR_PASSWORD =
  'Administrator access is waiting for the operator: sudo will ask for a password; tell the operator to enter it in the console banner.';
const WAITING_FOR_APPROVAL =
  'Administrator access is waiting for the operator: tell the operator to approve it in the console banner.';

/**
 * Administrator access, on unless the operator turned it off. On Linux and macOS a `sudo` wrapper, first on the PATH
 * of what the console starts, runs the system's `sudo -A` with an askpass helper reading the stored password; with
 * passwordless sudo it needs none. On Windows the daemon runs elevated once the operator approves UAC.
 */
@Injectable()
export class AdminAccessService implements OnModuleInit, OnModuleDestroy {
  private readonly os: AdminAccess['os'];
  /** The last state worked out, which the agent's note reads, and when the sudo checks behind it ran. */
  private current: { at: number; access: AdminAccess } | null = null;
  private elevated: boolean | null = null;

  constructor(
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(ADMIN_HOST) private readonly host: AdminHost,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(LocalToolsNote) note: LocalToolsNote,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    this.os = consolePlatform(host.platform) ?? 'linux';
    // A change through the settings is read at once, not after the minute a state is kept.
    registry.register({
      key: ADMIN_SETTING,
      schema: preferenceSchema,
      default: 'on',
      onChange: () => {
        this.current = null;
      },
    });
    note.useAdmin(() => this.note());
  }

  private get sudo(): boolean {
    return this.os !== 'win32';
  }

  /** Where the wrapper and the helper live while it is on. */
  get binDir(): string {
    return path.join(this.dataDir, 'admin-bin');
  }

  onModuleInit(): void {
    // In the background: a Keychain call may wait on the handover, and the daemon answers meanwhile.
    void this.state().catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    if (adminBin() === this.binDir) setAdminBin(null);
  }

  private preference(): 'on' | 'off' {
    return this.settings.get(ADMIN_SETTING, preferenceSchema);
  }

  /**
   * Where it stands now. The sudo checks behind it (the stored password, or passwordless sudo) run again at most once a
   * minute; the wrapper follows the answer.
   */
  async state(): Promise<AdminAccess> {
    if (this.current !== null && Date.now() - this.current.at < this.host.recheckMs) return this.current.access;
    const access = await this.work();
    this.current = { at: Date.now(), access };
    return access;
  }

  private async work(): Promise<AdminAccess> {
    const off = this.preference() === 'off';
    if (!this.sudo) {
      this.elevated ??= await this.host.elevated().catch(() => false);
      const state = off ? 'off' : this.elevated ? 'on' : 'waiting_for_approval';
      return { on: this.elevated, state, os: this.os, mechanism: 'elevated_task', problem: null };
    }
    const access = (state: AdminAccess['state'], problem: string | null = null): AdminAccess => ({
      on: state === 'on',
      state,
      os: this.os,
      mechanism: 'sudo',
      problem,
    });
    if (off) {
      await this.wrap(false);
      return access('off');
    }
    const password = await this.keychain.get(ADMIN_PASSWORD_KEY);
    const sudo = realSudo(this.host.systemBins);
    const working = password === null ? await sudoNeedsNoPassword(sudo) : await sudoAccepts(password, sudo);
    // With passwordless sudo the wrapper needs no password: its helper finds none and sudo never asks for one.
    await this.wrap(working);
    if (working) return access('on');
    return password === null ? access('waiting_for_password') : access('not_working', 'password no longer accepted');
  }

  /**
   * The command the change runs, for its Action Log row: the password check and store on Linux and macOS, the installed
   * command on Windows. Never the password.
   */
  commandFor(on: boolean, recordOnly: boolean): string {
    if (this.sudo) {
      return on
        ? 'set admin on; with a password, sudo -S -k -v, then store admin:sudo-password'
        : 'set admin off; delete admin:sudo-password';
    }
    return recordOnly ? `set admin ${on ? 'on' : 'off'}` : `${this.host.windowsCli} admin ${on ? 'on' : 'off'}`;
  }

  /**
   * Turns it on or off and keeps the choice. Linux and macOS: off deletes the stored password first, and it stays on
   * when that fails; on with a password checks it with sudo and stores it. Windows: the installed command raises UAC,
   * re-registers the task and restarts the daemon, unless `recordOnly` says the CLI did that already.
   */
  async turn(on: boolean, password: string | undefined, recordOnly = false): Promise<AdminAccess> {
    if (!this.sudo && !recordOnly) {
      try {
        await execProgram(this.host.windowsCli, ['admin', on ? 'on' : 'off'], { timeout: WINDOWS_CLI_MS });
      } catch {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          'Windows did not allow it: the UAC prompt was refused or failed',
        );
      }
    }
    if (this.sudo && !on) await this.keychain.delete(ADMIN_PASSWORD_KEY);
    this.settings.update({ [ADMIN_SETTING]: on ? 'on' : 'off' });
    this.current = null;
    if (this.sudo && on && password !== undefined) {
      if (!(await sudoAccepts(password, realSudo(this.host.systemBins)))) {
        throw new ApiError(409, ErrorCode.InvalidState, 'sudo did not accept that password');
      }
      await this.keychain.set(ADMIN_PASSWORD_KEY, password);
    }
    return this.state();
  }

  /** What a run is told: that it is on, or that it waits for the operator; nothing while it is off. */
  private note(): string {
    const state = this.current?.access.state;
    if (state === 'on') {
      return this.sudo
        ? 'Administrator access is on: run root commands as `sudo -A <command>` (no prompt; `SUDO_ASKPASS` is set). Commands run as root can change the whole machine.'
        : 'Administrator access is on: you run as Administrator.';
    }
    if (state === 'waiting_for_password' || state === 'not_working') return WAITING_FOR_PASSWORD;
    return state === 'waiting_for_approval' ? WAITING_FOR_APPROVAL : '';
  }

  /**
   * Writes the wrapper and the helper (mode 700) and puts their folder first on the PATH of what the console starts,
   * or takes both away. The wrapper names the system's `sudo` by its path, so it never runs itself.
   */
  private async wrap(on: boolean): Promise<void> {
    if (!on) {
      if (adminBin() === this.binDir) setAdminBin(null);
      await rm(this.binDir, { recursive: true, force: true });
      return;
    }
    const sudo = realSudo(this.host.systemBins);
    const askpass = path.join(this.binDir, 'askpass');
    const service = this.host.keychainService;
    await mkdir(this.binDir, { recursive: true, mode: 0o700 });
    await chmod(this.binDir, 0o700);
    const files: [string, string][] = [
      ['sudo', `#!/bin/sh\nSUDO_ASKPASS=${quoted(askpass)} exec ${quoted(sudo)} -A "$@"\n`],
      [
        'askpass',
        [
          '#!/bin/sh',
          // No loader variable a caller set runs code beside the password.
          'unset NODE_OPTIONS NODE_PATH',
          `${service === undefined ? '' : `OPS_CONSOLE_KEYCHAIN_SERVICE=${quoted(service)} `}exec ${quoted(this.host.nodePath)} ${quoted(path.join(this.host.appDir, 'askpass.js'))}`,
          '',
        ].join('\n'),
      ],
    ];
    for (const [name, text] of files) {
      const file = path.join(this.binDir, name);
      await writeFile(file, text, { mode: 0o700 });
      await chmod(file, 0o700);
    }
    setAdminBin(this.binDir);
  }
}
