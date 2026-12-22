import { chmod, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Runtime } from '@ops-console/shared';
import { powershell } from '../processes/powershell';
import { execProgram } from './platform';

export const DATA_DIR = Symbol('DATA_DIR');

/** The data folder's file with the daemon's port and session token, which reaches its API as the operator. */
export const RUNTIME_FILE = 'runtime.json';

/** The OS reports a start time to the second; a holder whose time is this close is the one that wrote the lock. */
const START_TOLERANCE_MS = 2_000;

/** When `pid` started, in epoch ms, as the OS reports it; null when it can't tell. */
export type StartTimeReader = (pid: number) => Promise<number | null>;

/** This process's own start time, in epoch ms. */
const ownStart = (): number => Date.now() - Math.round(process.uptime() * 1000);

/**
 * Takes `daemon.lock` in the data folder for this process. The lock names the holder's pid and its start time. A
 * holder that still runs and started then owns the folder. A lock whose pid is gone, or is now a different process
 * that took the pid after a crash, is taken over. A lock with no start time, from an older daemon, goes by pid alone.
 */
export async function lockDataDir(
  dataDir: string,
  startedAt: StartTimeReader = processStartedAt,
): Promise<() => Promise<void>> {
  const file = path.join(dataDir, 'daemon.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx');
      await handle.writeFile(`${process.pid}\n${ownStart()}\n`);
      await handle.close();
      return () => rm(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holder = parseLock(await readFile(file, 'utf8'));
      if (holder && (await holds(holder, startedAt))) {
        throw new Error(`another daemon (pid ${holder.pid}) is already running on ${dataDir}`);
      }
      await rm(file, { force: true });
    }
  }
  throw new Error(`could not take ${file}`);
}

type LockHolder = { pid: number; started_at: number | null };

/** The pid on the first line, as `doctor` reads it, and the start time on the second. */
function parseLock(text: string): LockHolder | null {
  const [pidLine = '', startLine = ''] = text.split('\n');
  if (!/^\d+$/.test(pidLine.trim())) return null;
  const started = /^\d+$/.test(startLine.trim()) ? Number(startLine.trim()) : null;
  return { pid: Number(pidLine.trim()), started_at: started };
}

async function holds(holder: LockHolder, startedAt: StartTimeReader): Promise<boolean> {
  if (!isRunning(holder.pid)) return false;
  if (holder.started_at === null) return true;
  const actual = await startedAt(holder.pid);
  return actual === null || Math.abs(actual - holder.started_at) <= START_TOLERANCE_MS;
}

/** `ps -o lstart=` on macOS and Linux, PowerShell's StartTime on Windows. */
export async function processStartedAt(pid: number): Promise<number | null> {
  try {
    if (process.platform === 'win32') {
      const text = await powershell(
        '(Get-Process -Id ([int]$env:OC_PID)).StartTime.ToUniversalTime().ToString("o")',
        10_000,
        { OC_PID: String(pid) },
      );
      const at = Date.parse(text.trim());
      return Number.isNaN(at) ? null : at;
    }
    const { stdout } = await execProgram('ps', ['-o', 'lstart=', '-p', String(pid)], {
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 5_000,
    });
    const at = Date.parse(stdout.trim());
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The runtime file holds the session token, so only the operator may read it. */
export async function writeRuntimeFile(dataDir: string, runtime: Runtime): Promise<() => Promise<void>> {
  const file = path.join(dataDir, RUNTIME_FILE);
  const temp = `${file}.tmp`;
  await writeFile(temp, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, file);
  return () => rm(file, { force: true });
}
