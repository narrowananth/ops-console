import { readFile } from 'node:fs/promises';
import { healthSchema, type Runtime, runtimeSchema } from '@ops-console/shared';
import { z } from 'zod';
import { RUNTIME_FILE } from './paths';

const healthBodySchema = z.object({ data: healthSchema });

/** Whether `pid` is a live process this user may signal. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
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
 * The running daemon, or `null` when no runtime file exists or the daemon does not answer health. With `patienceMs`, a
 * daemon whose process is alive but busy, as in its first seconds, gets that long to answer before it counts as down.
 */
export async function runningDaemon(patienceMs = 0): Promise<Runtime | null> {
  let runtime: Runtime;
  try {
    runtime = runtimeSchema.parse(JSON.parse(await readFile(RUNTIME_FILE, 'utf8')));
  } catch {
    return null;
  }
  const deadline = Date.now() + patienceMs;
  for (;;) {
    if (await answersHealth(runtime)) return runtime;
    if (Date.now() >= deadline || !alive(runtime.pid)) return null;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
