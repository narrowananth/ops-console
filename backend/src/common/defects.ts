import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { writeHeapSnapshot } from 'node:v8';

/** Distinct defects logged; past this a new one is still logged but no longer remembered. */
const REMEMBERED = 200;

const describe = (reason: unknown): string =>
  reason instanceof Error ? (reason.stack ?? `${reason.name}: ${reason.message}`) : String(reason);

/**
 * Logs each unhandled promise rejection once, by its text, and keeps the daemon running: one stray promise must not
 * end every Session's run. An uncaught exception is logged before Node ends the process as it always does; the service
 * manager starts it again. Returns the function that stops watching.
 */
export function watchDefects(error: (message: string) => void): () => void {
  const seen = new Set<string>();
  const onRejection = (reason: unknown) => {
    const text = describe(reason);
    if (seen.has(text)) return;
    if (seen.size < REMEMBERED) seen.add(text);
    error(`unhandled rejection: ${text}`);
  };
  const onException = (cause: unknown, origin: string) => {
    error(
      `${origin === 'unhandledRejection' ? 'unhandled rejection' : 'uncaught exception'}, stopping: ${describe(cause)}`,
    );
  };
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtExceptionMonitor', onException);
  return () => {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtExceptionMonitor', onException);
  };
}

/** The folder heap snapshots go to: the data folder's `logs`, which Storage cleanup sweeps. */
export const heapSnapshotDir = (dataDir: string): string => path.join(dataDir, 'logs');

/**
 * Writes a `.heapsnapshot` of the daemon to `dir`, for Chrome DevTools' Memory tab. The daemon's one thread stops
 * while V8 writes it, for a second or more on a large heap.
 */
export async function takeHeapSnapshot(dir: string, at = new Date()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const name = `ops-console-${at.toISOString().replace(/[:.]/g, '-')}-${process.pid}.heapsnapshot`;
  return writeHeapSnapshot(path.join(dir, name));
}

/** On macOS and Linux, `kill -USR2 <pid>` writes a heap snapshot, as t3code's server does. */
export function heapSnapshotOnSignal(dir: string, log: (message: string) => void): () => void {
  if (process.platform === 'win32') return () => {};
  const onSignal = () => {
    takeHeapSnapshot(dir).then(
      (file) => log(`wrote a heap snapshot to ${file}`),
      (error: unknown) => log(`could not write a heap snapshot: ${describe(error)}`),
    );
  };
  process.on('SIGUSR2', onSignal);
  return () => {
    process.off('SIGUSR2', onSignal);
  };
}
