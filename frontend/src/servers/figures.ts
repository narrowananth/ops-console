import type { ServerOverview, ServerSpecification } from '@ops-console/shared';
import { formatBytes } from '../lib/bytes';

type Amount = { total: number; used: number };

export const percentOf = ({ total, used }: Amount): number => (total > 0 ? (used / total) * 100 : 0);

export function fullestDisk(overview: ServerOverview): ServerOverview['disks'][number] | null {
  return overview.disks.reduce<ServerOverview['disks'][number] | null>(
    (fullest, disk) => (fullest === null || percentOf(disk) > percentOf(fullest) ? disk : fullest),
    null,
  );
}

/** `12 days 4 h`, `3 h 20 min`, `8 min`. */
export function uptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days} ${days === 1 ? 'day' : 'days'} ${hours % 24} h`;
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** `1 update`, `4 updates`. */
export const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** `16 GB, 1 module of DDR4-2400`; without the kind where the modules differ. */
export function memoryText(modules: ServerSpecification['memory_modules']): string {
  const bytes = modules.reduce((sum, one) => sum + one.size, 0);
  const size = bytes < 1024 ** 3 ? formatBytes(bytes) : `${Math.round(bytes / 1024 ** 3)} GB`;
  const kinds = new Set(modules.map(({ type, speed }) => [type, speed].filter(Boolean).join('-')));
  const [kind] = kinds;
  return `${size}, ${plural(modules.length, 'module')}${kinds.size === 1 && kind ? ` of ${kind}` : ''}`;
}

type Point = { at: number; value: number };

/**
 * The points in runs: a stretch with no readings is a gap, not a line drawn through it. With no page open, readings are
 * as far apart as the checks (`every`), so the line runs through that and breaks once two are missing.
 */
export function runsOf(points: Point[], step: number, every: number): Point[][] {
  const widest = Math.max(3 * step, 2.5 * every);
  const runs: Point[][] = [];
  for (const point of points) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run && last && point.at - last.at <= widest) run.push(point);
    else runs.push([point]);
  }
  return runs;
}
