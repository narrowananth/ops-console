import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** A cgroup v2 `cpu.max` (`max 100000` or `200000 100000`) as cores; null with no cap. */
export function cgroupCpuCores(text: string | null): number | null {
  if (text === null) return null;
  const [quota, period] = text.trim().split(/\s+/);
  if (quota === undefined || quota === 'max' || period === undefined) return null;
  const cores = Number(quota) / Number(period);
  return Number.isFinite(cores) && cores > 0 ? cores : null;
}

/** A cgroup v2 `memory.max` in bytes; null for `max` or no file. */
export function cgroupMemoryBytes(text: string | null): number | null {
  if (text === null) return null;
  const value = text.trim();
  if (value === 'max' || !/^\d+$/.test(value)) return null;
  return Number(value);
}

export type MachineFootprint = {
  platform: string;
  arch: string;
  cpus: number;
  cpuLimit: number | null;
  loadAverage: [number, number, number] | null;
  totalMemory: number;
  freeMemory: number;
  memoryLimit: number | null;
  diskFree: number | null;
  diskTotal: number | null;
};

/** The cgroup the daemon runs in, from `/proc/self/cgroup`'s v2 line, under `root`. */
async function cgroupFolder(root: string): Promise<string | null> {
  const text = await readFile('/proc/self/cgroup', 'utf8').catch(() => null);
  const line = text?.split('\n').find((one) => one.startsWith('0::'));
  return line === undefined ? null : path.join(root, line.slice(3).trim());
}

/**
 * The machine as the daemon sees it: cores and any cgroup cap on them, load, memory and any cap on it, and the free
 * space of the disk holding `dataDir`.
 */
export async function readFootprint(dataDir: string, platform: string = process.platform): Promise<MachineFootprint> {
  let cpuLimit: number | null = null;
  let memoryLimit: number | null = null;
  if (platform === 'linux') {
    const folder = await cgroupFolder('/sys/fs/cgroup');
    if (folder !== null) {
      const read = (name: string) => readFile(path.join(folder, name), 'utf8').catch(() => null);
      cpuLimit = cgroupCpuCores(await read('cpu.max'));
      memoryLimit = cgroupMemoryBytes(await read('memory.max'));
    }
  }
  const disk = await statfs(dataDir).catch(() => null);
  const load = os.loadavg();
  return {
    platform,
    arch: process.arch,
    cpus: os.availableParallelism?.() ?? os.cpus().length,
    cpuLimit,
    loadAverage: platform === 'win32' ? null : [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    memoryLimit,
    diskFree: disk === null ? null : disk.bavail * disk.bsize,
    diskTotal: disk === null ? null : disk.blocks * disk.bsize,
  };
}
