/** The data folder's file that names the daemon holding it. */
export const DAEMON_LOCK_FILE = 'daemon.lock';

/** The data folder's folder for the pages `ops-console open` hands a browser; each holds the session token. */
export const OPEN_PAGES_DIR = 'open-pages';

/** What `daemon.lock` says about its holder, a line each. Older daemons wrote fewer lines. */
export type LockHolder = {
  pid: number;
  /** When the holder started, in epoch ms, by its own clock. */
  started_at: number | null;
  /** Linux: the same moment in the kernel's ticks since boot, which setting the clock does not move. */
  ticks: string | null;
};

export function parseLock(text: string): LockHolder | null {
  const [pid = '', started = '', ticks = ''] = text.split('\n').map((line) => line.trim());
  const digits = /^\d+$/;
  if (!digits.test(pid)) return null;
  return {
    pid: Number(pid),
    started_at: digits.test(started) ? Number(started) : null,
    ticks: digits.test(ticks) ? ticks : null,
  };
}

/** The start time in Linux's `/proc/<pid>/stat`, field 22. The program's name, in brackets, may hold spaces. */
export function startTicks(stat: string): string | null {
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
}

/** The OS reports a start time to the second. */
const START_TOLERANCE_MS = 2_000;

/**
 * Whether a process the OS says started at `startedAt` can be the holder that wrote `lockedStart`. A pid is free again
 * only after its process ends, so another process with the holder's pid started later. The holder's own time is taken
 * once its code runs, which can be seconds after the OS made the process.
 */
export function startedAsHolder(lockedStart: number, startedAt: number): boolean {
  return startedAt <= lockedStart + START_TOLERANCE_MS;
}
