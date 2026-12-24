import { chmod, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DAEMON_LOCK_FILE,
  type LockHolder,
  OPEN_PAGES_DIR,
  parseLock,
  type Runtime,
  runtimeSchema,
  startedAsHolder,
  startTicks,
} from '@ops-console/shared';
import { powershell } from '../processes/powershell';
import { execProgram } from './platform';

export const DATA_DIR = Symbol('DATA_DIR');

/** The data folder's file with the daemon's port and session token, which reaches its API as the operator. */
export const RUNTIME_FILE = 'runtime.json';

/** When `pid` started, in epoch ms, as the OS reports it; null when it can't tell. */
export type StartTimeReader = (pid: number) => Promise<number | null>;

/** This process's own start time, in epoch ms. */
const ownStart = (): number => Date.now() - Math.round(process.uptime() * 1000);

/** On Linux, `pid`'s start in the kernel's ticks since boot, which the CLI compares; null elsewhere. */
async function linuxTicks(pid: number): Promise<string | null> {
  if (process.platform !== 'linux') return null;
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
  return stat === null ? null : startTicks(stat);
}

/**
 * Takes `daemon.lock` in the data folder for this process. The lock names the holder's pid and when it started. A
 * holder that still runs and started then owns the folder. A lock whose pid is gone, or is now a different process
 * that took the pid after a crash, is taken over. A lock with no start time, from an older daemon, goes by pid alone.
 * The CLI reads the lock too, before it sends the token to the port in the runtime file.
 */
export async function lockDataDir(
  dataDir: string,
  startedAt: StartTimeReader = processStartedAt,
): Promise<() => Promise<void>> {
  const file = path.join(dataDir, DAEMON_LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx');
      await handle.writeFile(`${process.pid}\n${ownStart()}\n${(await linuxTicks(process.pid)) ?? ''}\n`);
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

async function holds(holder: LockHolder, startedAt: StartTimeReader): Promise<boolean> {
  if (!isRunning(holder.pid)) return false;
  if (holder.ticks !== null) return (await linuxTicks(holder.pid)) === holder.ticks;
  if (holder.started_at === null) return true;
  const actual = await startedAt(holder.pid);
  return actual === null || startedAsHolder(holder.started_at, actual);
}

/** `ps -o lstart=` on macOS and Linux; on Windows WMI, which tells an elevated process's start to any program. */
export async function processStartedAt(pid: number): Promise<number | null> {
  try {
    if (process.platform === 'win32') {
      const text = await powershell(
        '(Get-CimInstance Win32_Process -Filter "ProcessId = $env:OC_PID").CreationDate.ToUniversalTime().ToString("o")',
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

/** The lock `provenRuntime` last said yes to, so a bridge asks the OS once and not at every call. */
let proven: string | null = null;

/**
 * The daemon a bridge may send the session token to: the one `runtimeFile` names, while that process holds the lock
 * beside it. A crash leaves the file behind and its port free for any program. Null too when the OS can't tell when the
 * process started.
 */
export async function provenRuntime(runtimeFile: string): Promise<Runtime | null> {
  try {
    const runtime = runtimeSchema.parse(JSON.parse(await readFile(runtimeFile, 'utf8')));
    const lock = await readFile(path.join(path.dirname(runtimeFile), DAEMON_LOCK_FILE), 'utf8');
    const holder = parseLock(lock);
    if (holder?.pid !== runtime.pid || !isRunning(holder.pid)) return null;
    const startedAt: StartTimeReader = async (pid) => (await processStartedAt(pid)) ?? Number.POSITIVE_INFINITY;
    if (lock !== proven && !(await holds(holder, startedAt))) return null;
    proven = lock;
    return runtime;
  } catch {
    return null;
  }
}

/** Removes what a daemon that crashed left with its token in it: the runtime file and the pages `open` wrote. */
export async function removeLeftoverTokens(dataDir: string): Promise<void> {
  await rm(path.join(dataDir, RUNTIME_FILE), { force: true });
  await rm(path.join(dataDir, OPEN_PAGES_DIR), { recursive: true, force: true });
}
