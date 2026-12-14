import { execFile } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { promisify } from 'node:util';

/** A stall this long, seen in a check, is worth a line in the log. */
const WARN_AT_MS = 250;
const CHECK_EVERY_MS = 30_000;

const run = promisify(execFile);

/** When the Mac last went to sleep (epoch ms), from `kern.sleeptime`; `null` elsewhere or when it cannot be read. */
export async function lastMacSleep(): Promise<number | null> {
  if (process.platform !== 'darwin') return null;
  const { stdout } = await run('sysctl', ['-n', 'kern.sleeptime']).catch(() => ({ stdout: '' }));
  const seconds = /sec = (\d+)/.exec(stdout)?.[1];
  return seconds === undefined ? null : Number(seconds) * 1000;
}

/**
 * Watches how long the daemon's one thread goes without answering, and logs a warning when a stall passes a quarter of a second.
 * Everything shares that thread: requests, the socket, every agent's stream and the database. The warning says when
 * the console felt slow, so a slow spell can be set against what was running. Returns the function that stops it.
 *
 * Node's clock runs on while the Mac sleeps, so a sleep reads as a delay. At night the Mac sleeps in dark wakes of a
 * few seconds, so a window in which it went to sleep says nothing about the daemon.
 */
export function watchLoopLag(
  warn: (message: string) => void,
  options: { everyMs?: number; lastSleep?: () => Promise<number | null> } = {},
): () => void {
  const every = options.everyMs ?? CHECK_EVERY_MS;
  const lastSleep = options.lastSleep ?? lastMacSleep;
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  let windowStart = Date.now();
  const timer = setInterval(() => {
    const worst = histogram.max / 1e6;
    const typical = histogram.percentile(99) / 1e6;
    histogram.reset();
    const started = windowStart;
    windowStart = Date.now();
    // A delay longer than the check itself is the Mac asleep, not the daemon stalled.
    if (worst < WARN_AT_MS || worst >= every) return;
    void lastSleep().then((slept) => {
      if (slept !== null && slept >= started) return;
      warn(
        `the daemon stalled for ${Math.round(worst)} ms in the last ${every / 1000} s (p99 ${Math.round(typical)} ms)`,
      );
    });
  }, every);
  timer.unref();
  return () => {
    clearInterval(timer);
    histogram.disable();
  };
}
