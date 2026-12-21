import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { execProgram } from '../common/platform';
import { jsonArray, powershellEnv } from '../processes/powershell';

/** One process in one reading of the process table. `command` is the full command line on Windows, else null. */
export type ProcessReading = {
  pid: number;
  ppid: number;
  startTimeMs: number;
  name: string;
  status: string;
  /** CPU time used since it started. */
  cpuTimeMs: number;
  rssBytes: number;
  /** What the OS reports as its CPU share, for a first reading with nothing to compare against. */
  cpuPercent: number;
  command: string | null;
};

/** `[[dd-]hh:]mm:ss[.cc]`, as `ps` prints `time` and `etime`, in ms; null when it is not one. */
export function psDuration(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return Math.round(
    ((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000,
  );
}

/** `ps -axo pid=,ppid=,rss=,pcpu=,time=,etime=,stat=,comm=` as readings, start times taken from `now`. */
export function parsePsResources(text: string, now: number): ProcessReading[] {
  return text.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) return [];
    const [, pid, ppid, rss, pcpu, time, etime, stat, comm] = match;
    const cpuTimeMs = psDuration(time ?? '');
    const elapsedMs = psDuration(etime ?? '');
    if (cpuTimeMs === null || elapsedMs === null) return [];
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        startTimeMs: now - elapsedMs,
        name: path.basename((comm ?? '').trim()),
        status: stat ?? '',
        cpuTimeMs,
        rssBytes: Number(rss) * 1024,
        cpuPercent: Number(pcpu),
        command: null,
      },
    ];
  });
}

const cimResourcesSchema = z.array(
  z.object({
    ProcessId: z.number().int(),
    ParentProcessId: z.number().int(),
    Name: z.string().nullable(),
    CommandLine: z.string().nullable(),
    WorkingSetSize: z.number().nullable(),
    UserModeTime: z.number().nullable(),
    KernelModeTime: z.number().nullable(),
    Created: z.number().nullable(),
  }),
);

/** Windows has no `ps`: CIM lists each process with its memory, CPU time (100 ns units) and start. Fixed text. */
const CIM_RESOURCES =
  "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,UserModeTime,KernelModeTime,@{ n = 'Created'; e = { if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null } } })";

/** CIM's JSON as readings, names without `.exe`. */
export function parseCimResources(json: string): ProcessReading[] {
  return cimResourcesSchema.parse(jsonArray(json)).map((entry) => ({
    pid: entry.ProcessId,
    ppid: entry.ParentProcessId,
    startTimeMs: entry.Created ?? 0,
    name: (entry.Name ?? '').replace(/\.exe$/i, ''),
    status: 'R',
    cpuTimeMs: Math.round(((entry.UserModeTime ?? 0) + (entry.KernelModeTime ?? 0)) / 10_000),
    rssBytes: entry.WorkingSetSize ?? 0,
    cpuPercent: 0,
    command: entry.CommandLine,
  }));
}

/**
 * Linux's `/proc/<pid>/stat`: user plus system CPU time in clock ticks (100 a second on every common kernel), finer than
 * the whole seconds `ps` prints there, so a 5-second interval does not read 0.5 s of work as 0% or 20%.
 */
export function procStatCpuMs(text: string, ticksPerSecond = 100): number | null {
  // After `pid (comm) ` the fields start at the state, field 3; utime and stime are fields 14 and 15.
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const user = Number(fields[11]);
  const system = Number(fields[12]);
  if (fields.length < 13 || !Number.isFinite(user) || !Number.isFinite(system)) return null;
  return ((user + system) * 1000) / ticksPerSecond;
}

function withProcCpu(readings: ProcessReading[]): Promise<ProcessReading[]> {
  return Promise.all(
    readings.map(async (reading) => {
      const text = await readFile(`/proc/${reading.pid}/stat`, 'utf8').catch(() => null);
      const cpuTimeMs = text === null ? null : procStatCpuMs(text);
      return cpuTimeMs === null ? reading : { ...reading, cpuTimeMs };
    }),
  );
}

/**
 * Every process with its CPU time and memory: `ps` on macOS and Linux (CPU time from `/proc` on Linux), CIM on
 * Windows. `spawned` hears the pid of the program each read starts.
 */
export async function readProcessResources(spawned: (pid: number) => void): Promise<ProcessReading[]> {
  if (process.platform === 'win32') {
    const pending = execProgram('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM_RESOURCES], {
      env: powershellEnv(),
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    });
    if (pending.child.pid !== undefined) spawned(pending.child.pid);
    return parseCimResources((await pending).stdout);
  }
  const now = Date.now();
  const pending = execProgram('ps', ['-axo', 'pid=,ppid=,rss=,pcpu=,time=,etime=,stat=,comm='], {
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (pending.child.pid !== undefined) spawned(pending.child.pid);
  const readings = parsePsResources((await pending).stdout, now);
  return process.platform === 'linux' ? withProcCpu(readings) : readings;
}
