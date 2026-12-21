import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';
import {
  CALM_LEVELS,
  nextPressureLevels,
  PRESSURE_KINDS,
  PressureLevel,
  type PressureLevels,
  type PressureSample,
  type Resources,
  roundCoarsely,
} from '@ops-console/shared';

const execFileAsync = promisify(execFile);

/** Reads the machine once; a value this OS or this reading lacks is null. */
export interface ResourceProbes {
  sample(): Promise<PressureSample>;
}

export const RESOURCE_PROBES = Symbol('RESOURCE_PROBES');

/** A PSI file's `some` or `full` average over 10 or 60 s, in percent. */
export function psiAverage(text: string, kind: 'some' | 'full', window: 'avg10' | 'avg60'): number | null {
  const value = new RegExp(`^${kind} .*\\b${window}=(\\d+(?:\\.\\d+)?)`, 'm').exec(text)?.[1];
  return value === undefined ? null : Number(value);
}

/** MemAvailable over MemTotal from `/proc/meminfo`. */
function availableShare(meminfo: string): number | null {
  const total = /^MemTotal:\s+(\d+)/m.exec(meminfo)?.[1];
  const available = /^MemAvailable:\s+(\d+)/m.exec(meminfo)?.[1];
  if (!total || !available || Number(total) === 0) return null;
  return Number(available) / Number(total);
}

const readText = (file: string) => readFile(file, 'utf8').catch(() => null);

/** This machine: PSI and `/proc/meminfo` on Linux, the kernel's memory pressure on macOS, load and free disk anywhere. */
export class MachineResourceProbes implements ResourceProbes {
  private lastCpu: { idle: number; total: number } | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly platform: string = process.platform,
  ) {}

  async sample(): Promise<PressureSample> {
    const [disk, linux, darwinMemoryLevel] = await Promise.all([
      statfs(this.dataDir).catch(() => null),
      this.platform === 'linux' ? this.linux() : null,
      this.platform === 'darwin' ? this.darwinMemory() : null,
    ]);
    const psi = (text: string | null | undefined, kind: 'some' | 'full', window: 'avg10' | 'avg60') =>
      text ? psiAverage(text, kind, window) : null;
    return {
      memorySome: psi(linux?.memory, 'some', 'avg10'),
      memoryFull: psi(linux?.memory, 'full', 'avg10'),
      memoryAvailableShare: linux?.meminfo ? availableShare(linux.meminfo) : null,
      darwinMemoryLevel,
      cpuSome: psi(linux?.cpu, 'some', 'avg60'),
      ioFull: psi(linux?.io, 'full', 'avg60'),
      // Windows reports a load of 0 always.
      loadPerCpu: this.platform === 'win32' ? null : (os.loadavg()[0] ?? 0) / os.availableParallelism(),
      cpuIdle: this.cpuIdle(),
      diskFreeBytes: disk ? disk.bavail * disk.bsize : null,
      diskTotalBytes: disk ? disk.blocks * disk.bsize : null,
    };
  }

  private async linux() {
    const [memory, cpu, io, meminfo] = await Promise.all(
      ['/proc/pressure/memory', '/proc/pressure/cpu', '/proc/pressure/io', '/proc/meminfo'].map(readText),
    );
    return { memory, cpu, io, meminfo };
  }

  private async darwinMemory(): Promise<number | null> {
    try {
      const { stdout } = await execFileAsync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
        timeout: 2000,
      });
      const level = Number.parseInt(stdout.trim(), 10);
      return Number.isInteger(level) ? level : null;
    } catch {
      return null;
    }
  }

  /** Share of CPU time idle since the last reading; null on the first. */
  private cpuIdle(): number | null {
    const now = os.cpus().reduce(
      (sum, cpu) => {
        const { user, nice, sys, idle, irq } = cpu.times;
        return { idle: sum.idle + idle, total: sum.total + user + nice + sys + idle + irq };
      },
      { idle: 0, total: 0 },
    );
    const last = this.lastCpu;
    this.lastCpu = now;
    if (last === null || now.total <= last.total) return null;
    return (now.idle - last.idle) / (now.total - last.total);
  }
}

/** Sampling stops while the machine sleeps; after a longer gap a problem may have cleared and come back. */
const EPISODE_GAP_MS = 30_000;

/** The graded levels, when each warning began, and the data folder's free space, kept across readings. */
export class ResourceLevels {
  private levels: PressureLevels = CALM_LEVELS;
  private since: Resources['severe_since'] = {};
  private diskFree: number | null = null;
  private lastAt: number | null = null;

  /** Takes one reading; true when what `current` answers changed. */
  apply(sample: PressureSample, now: number): boolean {
    const before = JSON.stringify(this.current());
    const gap = this.lastAt !== null && now - this.lastAt > EPISODE_GAP_MS;
    this.lastAt = now;
    this.levels = nextPressureLevels(this.levels, sample);
    const since: Resources['severe_since'] = {};
    for (const kind of PRESSURE_KINDS) {
      if (this.levels[kind] !== PressureLevel.Severe) continue;
      since[kind] = (gap ? undefined : this.since[kind]) ?? now;
    }
    this.since = since;
    if (sample.diskFreeBytes !== null) this.diskFree = roundCoarsely(sample.diskFreeBytes);
    return JSON.stringify(this.current()) !== before;
  }

  current(): Resources {
    return { ...this.levels, disk_free_bytes: this.diskFree, severe_since: { ...this.since } };
  }
}
