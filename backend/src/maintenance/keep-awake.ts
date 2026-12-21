import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { killTree } from '../common/platform';

/** A held sleep inhibitor: `exited` settles if it ends on its own, `release` ends it. */
export type InhibitorHold = { exited: Promise<string>; release(): void };

/** Takes a sleep inhibitor that lasts until released, or null on an OS with none. */
export interface SleepInhibitor {
  readonly supported: boolean;
  hold(): InhibitorHold;
}

export const SLEEP_INHIBITOR = Symbol('SLEEP_INHIBITOR');

// ES_CONTINUOUS | ES_SYSTEM_REQUIRED, held by the calling thread until the script ends.
const WINDOWS_HOLD_SCRIPT = `$t = Add-Type -Name Power -Namespace OpsConsole -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; [void]$t::SetThreadExecutionState([uint32]2147483649); [Console]::Out.WriteLine()`;

export type InhibitorCommand = { command: string; args: string[]; stdin: 'ignore' | 'pipe' };

/**
 * The program that holds sleep off until it exits, and exits on its own once the daemon has. Each prints a line once
 * it holds.
 */
export function inhibitorCommand(platform: string, daemonPid: number, isWsl: boolean): InhibitorCommand | null {
  // logind inside WSL cannot block Windows sleep. Windows cannot wait on a Linux pid, so the hold ends when its stdin
  // pipe closes, which also happens if the daemon dies.
  if (isWsl) {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', `${WINDOWS_HOLD_SCRIPT}; [void][Console]::In.ReadToEnd()`],
      stdin: 'pipe',
    };
  }
  switch (platform) {
    case 'darwin':
      return { command: 'sh', args: ['-c', 'echo && exec caffeinate -i -w "$0"', String(daemonPid)], stdin: 'ignore' };
    case 'linux':
      return {
        command: 'systemd-inhibit',
        args: [
          '--what=sleep',
          '--who=Ops Console',
          '--why=Agents are working',
          '--mode=block',
          // Not `tail --pid -f /dev/null`: uutils tail (Ubuntu 25.10+) wakes on every write to /dev/null.
          'sh',
          '-c',
          'echo && while kill -0 "$0" 2>/dev/null; do sleep 5; done',
          String(daemonPid),
        ],
        stdin: 'ignore',
      };
    case 'win32':
      return {
        command: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', `${WINDOWS_HOLD_SCRIPT}; Wait-Process -Id ${daemonPid}`],
        stdin: 'ignore',
      };
    default:
      return null;
  }
}

/** Services started by systemd lack WSL_DISTRO_NAME; the kernel release names Microsoft either way. */
function runsInWsl(platform: string): boolean {
  if (platform !== 'linux') return false;
  try {
    return readFileSync('/proc/sys/kernel/osrelease', 'utf8').toLowerCase().includes('microsoft');
  } catch {
    return false;
  }
}

/** This machine's inhibitor: a child process per hold. */
export class ProcessSleepInhibitor implements SleepInhibitor {
  private readonly command: InhibitorCommand | null;

  constructor(platform: string = process.platform) {
    this.command = inhibitorCommand(platform, process.pid, runsInWsl(platform));
  }

  get supported(): boolean {
    return this.command !== null;
  }

  hold(): InhibitorHold {
    const command = this.command;
    if (command === null) return { exited: new Promise(() => {}), release: () => {} };
    // Its own process group, so a release ends the shell loop under systemd-inhibit too.
    const child = spawn(command.command, command.args, {
      stdio: [command.stdin, 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.stdout?.resume();
    let released = false;
    const exited = new Promise<string>((resolve) => {
      child.once('error', (error) => resolve(error.message));
      child.once('exit', (code, signal) =>
        resolve(`exited with ${signal ?? `code ${code}`}${stderr ? `: ${stderr.trim()}` : ''}`),
      );
    });
    return {
      exited,
      release: () => {
        if (released || child.pid === undefined || child.exitCode !== null) return;
        released = true;
        killTree(child.pid, 'SIGTERM');
      },
    };
  }
}

/** Bridges gaps between back-to-back runs, so a long-idle machine does not sleep mid-queue. */
export const RELEASE_GRACE_MS = 60_000;
const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 600_000;

/**
 * Holds sleep off while `wanted` is true and for the grace after it turns false; wanted again within the grace keeps
 * the same hold. An inhibitor that exits while wanted is taken again after a backoff, so a machine with no logind does
 * not retry and warn without end.
 */
export class KeepAwake {
  private readonly logger = new Logger('keep-awake');
  private wanted = false;
  private hold: InhibitorHold | null = null;
  private graceTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private retryMs = FIRST_RETRY_MS;

  constructor(
    private readonly inhibitor: SleepInhibitor,
    private readonly onChange: () => void,
    private readonly graceMs = RELEASE_GRACE_MS,
  ) {}

  get holding(): boolean {
    return this.hold !== null;
  }

  /** Whether an agent is working and the setting is on. */
  want(wanted: boolean): void {
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    if (wanted) {
      if (this.graceTimer) clearTimeout(this.graceTimer);
      this.graceTimer = null;
      this.take();
      return;
    }
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      if (!this.wanted) this.releaseNow();
    }, this.graceMs);
    this.graceTimer.unref();
  }

  /** Ends the hold at once, as turning the setting off and a daemon stop do. */
  releaseNow(): void {
    this.wanted = false;
    for (const timer of [this.graceTimer, this.retryTimer]) if (timer) clearTimeout(timer);
    this.graceTimer = null;
    this.retryTimer = null;
    this.retryMs = FIRST_RETRY_MS;
    const hold = this.hold;
    this.hold = null;
    if (hold === null) return;
    hold.release();
    this.logger.log('released the sleep inhibitor');
    this.onChange();
  }

  private take(): void {
    if (this.hold !== null || this.retryTimer !== null || !this.inhibitor.supported) return;
    const hold = this.inhibitor.hold();
    this.hold = hold;
    this.logger.log('holding the sleep inhibitor while agents work');
    this.onChange();
    void hold.exited.then((why) => {
      if (this.hold !== hold) return;
      this.hold = null;
      this.onChange();
      if (!this.wanted && this.graceTimer === null) return;
      this.logger.warn(`the sleep inhibitor ${why}; trying again in ${Math.round(this.retryMs / 1000)} s`);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.wanted || this.graceTimer !== null) this.take();
      }, this.retryMs);
      this.retryTimer.unref();
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
    });
  }
}
