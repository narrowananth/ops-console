import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DAEMON_LOCK_FILE,
  healthSchema,
  type LockHolder,
  parseLock,
  type Runtime,
  runtimeSchema,
  startedAsHolder,
  startTicks,
} from '@ops-console/shared';
import { z } from 'zod';
import { DATA_DIR } from './paths';
import { powershellEnv } from './powershell';

const execFileAsync = promisify(execFile);
const healthBodySchema = z.object({ data: healthSchema });

/**
 * Whether `pid` is a live process that may be the operator's daemon. One this user may not signal is another user's on
 * macOS and Linux; on Windows it can be the daemon, elevated.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The OS did not say when the process in the lock started, so it may be another program with a crashed daemon's pid.
 * An error and no `null`: a caller told that no daemon runs would restart one that does.
 */
export class UnprovenDaemon extends Error {
  constructor(pid: number, reason: string) {
    super(
      `Could not check that process ${pid} is the Ops Console daemon, so nothing was sent to it and nothing was changed: ${reason}`,
    );
  }
}

/** When `pid` started, in epoch ms, from `ps` on macOS and PowerShell on Windows, elevated processes included. */
async function processStartedAt(pid: number): Promise<number> {
  const windows = process.platform === 'win32';
  const [program, args, env] = windows
    ? [
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          // The module by its name: PowerShell reads every module installed to find a cmdlet's, slowly with no cache.
          `Import-Module CimCmdlets; ([DateTimeOffset](Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CreationDate).ToUnixTimeMilliseconds()`,
        ],
        powershellEnv(),
      ]
    : ['ps', ['-o', 'lstart=', '-p', String(pid)], { ...process.env, LC_ALL: 'C' }];
  let text: string;
  try {
    text = (await execFileAsync(program, args, { env, timeout: 30_000, windowsHide: true })).stdout.trim();
  } catch (error) {
    throw new UnprovenDaemon(pid, errorLine(error));
  }
  const at = windows ? Number.parseInt(text, 10) : Date.parse(text);
  if (Number.isNaN(at)) throw new UnprovenDaemon(pid, `${program} did not say when it started.`);
  return at;
}

const errorLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';

/**
 * Whether the live process with the holder's pid is the one that took the lock, not a later one the OS gave the pid to.
 * A lock an older daemon wrote without its start time goes by pid alone, so updating from that version works.
 */
async function stillHolder(holder: LockHolder): Promise<boolean> {
  if (process.platform === 'linux') {
    if (holder.ticks === null) return true;
    const stat = await readFile(`/proc/${holder.pid}/stat`, 'utf8').catch(() => null);
    return stat !== null && startTicks(stat) === holder.ticks;
  }
  if (holder.started_at === null) return true;
  return startedAsHolder(holder.started_at, await processStartedAt(holder.pid));
}

/** The lock `stillHolder` last said yes to: its daemon answers health since, so the OS is not asked again. */
let proven: string | null = null;

/** Whether `pid` is alive and is the process that holds the data folder's `daemon.lock`. */
async function holdsLock(dataDir: string, pid: number): Promise<boolean> {
  const text = await readFile(path.join(dataDir, DAEMON_LOCK_FILE), 'utf8').catch(() => '');
  const holder = parseLock(text);
  if (holder?.pid !== pid || !alive(pid)) return false;
  if (text === proven) return true;
  if (!(await stillHolder(holder))) return false;
  proven = text;
  return true;
}

async function readRuntime(dataDir: string): Promise<Runtime | null> {
  try {
    return runtimeSchema.parse(JSON.parse(await readFile(path.join(dataDir, 'runtime.json'), 'utf8')));
  } catch {
    return null;
  }
}

/**
 * The daemon `runtime.json` names, or null when that process no longer holds the data folder. A crash leaves the file
 * behind and its port free for any program, another user's included, so nothing secret goes there before this says yes.
 * Throws `UnprovenDaemon` when the OS can't tell.
 */
export async function daemonOf(dataDir: string): Promise<Runtime | null> {
  const runtime = await readRuntime(dataDir);
  return runtime !== null && (await holdsLock(dataDir, runtime.pid)) ? runtime : null;
}

async function answersHealth(runtime: Runtime): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/api/health`, {
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(2000),
    });
    return response.ok && healthBodySchema.safeParse(await response.json()).success;
  } catch {
    return false;
  }
}

/**
 * The running daemon, or `null` when none holds the data folder or it does not answer health. With `patienceMs`, a
 * daemon whose process is alive but busy, as in its first seconds, gets that long to answer before it counts as down.
 * Throws `UnprovenDaemon` when the OS can't tell whether the process is the daemon.
 */
export async function runningDaemon(patienceMs = 0): Promise<Runtime | null> {
  const runtime = await readRuntime(DATA_DIR);
  if (runtime === null) return null;
  const deadline = Date.now() + patienceMs;
  while (await holdsLock(DATA_DIR, runtime.pid)) {
    if (await answersHealth(runtime)) return runtime;
    proven = null;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}

/**
 * The running daemon, with the OS asked again whether it is the daemon. For after a question to the operator, which can
 * take minutes: the daemon may have ended since, and its pid and port gone to another program.
 */
export function runningDaemonAnew(patienceMs = 0): Promise<Runtime | null> {
  proven = null;
  return runningDaemon(patienceMs);
}
