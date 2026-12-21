import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { HostPower } from '@ops-console/shared';

const run = promisify(execFile);

/** One reading of the machine's lock, low power mode and power source; null where it could not tell. */
export type PowerReading = Omit<HostPower, 'read_at'>;

/** What this OS lets the daemon read at all. */
export type PowerDetects = { locked: boolean; low_power: boolean; on_battery: boolean };

export interface HostPowerProbe {
  readonly detects: PowerDetects;
  read(): Promise<PowerReading>;
}

const UNKNOWN: PowerReading = { locked: null, low_power: null, on_battery: null };

async function output(program: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run(program, args, { timeout: 5000, encoding: 'utf8', windowsHide: true });
    return stdout;
  } catch {
    return null;
  }
}

/** `ioreg -n Root -d1`: the console user's session says whether its screen is locked. */
export function darwinLocked(ioreg: string | null): boolean | null {
  if (ioreg === null) return null;
  return /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(ioreg) || /"IOConsoleLocked"\s*=\s*Yes/.test(ioreg);
}

/** `pmset -g batt`: "Now drawing from 'Battery Power'" or "'AC Power'". */
export function darwinOnBattery(batt: string | null): boolean | null {
  if (batt === null) return null;
  if (/'Battery Power'/.test(batt)) return true;
  if (/'AC Power'|'UPS Power'/.test(batt)) return false;
  return null;
}

/** `pmset -g`: `lowpowermode 1`, or `powermode 1` where newer Macs name it so. */
export function darwinLowPower(pmset: string | null): boolean | null {
  if (pmset === null) return null;
  const match = /^\s*(?:lowpowermode|powermode)\s+(\d+)/m.exec(pmset);
  return match ? match[1] === '1' : false;
}

/** The power supplies under `/sys/class/power_supply`: mains online is AC; else a discharging battery is battery. */
export async function linuxOnBattery(root = '/sys/class/power_supply'): Promise<boolean | null> {
  const names = await readdir(root).catch(() => null);
  if (names === null || names.length === 0) return null;
  const read = (name: string, field: string) =>
    readFile(path.join(root, name, field), 'utf8').then(
      (text) => text.trim(),
      () => null,
    );
  let battery = false;
  for (const name of names) {
    const type = await read(name, 'type');
    if (type === 'Mains' && (await read(name, 'online')) === '1') return false;
    if (type === 'Battery') {
      battery = true;
      if ((await read(name, 'status')) === 'Discharging') return true;
    }
  }
  return battery ? false : null;
}

/** macOS: `ioreg` and `pmset`. Linux: logind's LockedHint, sysfs and the platform profile. Windows: the battery only. */
export class MachineHostPower implements HostPowerProbe {
  readonly detects: PowerDetects;

  constructor(private readonly platform: string = process.platform) {
    this.detects =
      platform === 'win32'
        ? { locked: false, low_power: false, on_battery: true }
        : { locked: true, low_power: true, on_battery: true };
  }

  async read(): Promise<PowerReading> {
    if (this.platform === 'darwin') return this.darwin();
    if (this.platform === 'linux') return this.linux();
    if (this.platform === 'win32') return this.windows();
    return UNKNOWN;
  }

  private async darwin(): Promise<PowerReading> {
    const [ioreg, batt, pmset] = await Promise.all([
      output('ioreg', ['-n', 'Root', '-d1']),
      output('pmset', ['-g', 'batt']),
      output('pmset', ['-g']),
    ]);
    return { locked: darwinLocked(ioreg), low_power: darwinLowPower(pmset), on_battery: darwinOnBattery(batt) };
  }

  private async linux(): Promise<PowerReading> {
    const [locked, lowPower, onBattery] = await Promise.all([
      this.linuxLocked(),
      this.linuxLowPower(),
      linuxOnBattery(),
    ]);
    return { locked, low_power: lowPower, on_battery: onBattery };
  }

  private async linuxLocked(): Promise<boolean | null> {
    let session = process.env.XDG_SESSION_ID;
    if (!session) {
      const user = os.userInfo().username;
      session = (await output('loginctl', ['show-user', user, '-p', 'Display', '--value']))?.trim();
    }
    if (!session) return null;
    const hint = (await output('loginctl', ['show-session', session, '-p', 'LockedHint', '--value']))?.trim();
    return hint === 'yes' ? true : hint === 'no' ? false : null;
  }

  private async linuxLowPower(): Promise<boolean | null> {
    const profile = await readFile('/sys/firmware/acpi/platform_profile', 'utf8').then(
      (text) => text.trim(),
      () => null,
    );
    if (profile !== null) return profile === 'low-power';
    const daemon = (await output('powerprofilesctl', ['get']))?.trim();
    return daemon ? daemon === 'power-saver' : null;
  }

  private async windows(): Promise<PowerReading> {
    const status = (
      await output('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus',
      ])
    )?.trim();
    // No battery prints nothing: a desktop is on AC. BatteryStatus 1 is discharging.
    return { locked: null, low_power: null, on_battery: status === undefined ? null : status === '1' };
  }
}
