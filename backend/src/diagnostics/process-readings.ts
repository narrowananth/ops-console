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
  /** Bytes read and written since it started; null where the OS does not say (macOS). */
  readBytes: number | null;
  writeBytes: number | null;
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
        readBytes: null,
        writeBytes: null,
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
    ReadTransferCount: z.number().nullable().optional(),
    WriteTransferCount: z.number().nullable().optional(),
  }),
);

/** Windows has no `ps`: CIM lists each process with its memory, CPU time (100 ns units) and start. Fixed text. */
const CIM_RESOURCES =
  "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,UserModeTime,KernelModeTime,ReadTransferCount,WriteTransferCount,@{ n = 'Created'; e = { if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null } } })";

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
    readBytes: entry.ReadTransferCount ?? null,
    writeBytes: entry.WriteTransferCount ?? null,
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

/** Linux's `/proc/<pid>/io`: the bytes the process made storage read and write. Another user's process has none. */
export function procIoBytes(text: string): { readBytes: number; writeBytes: number } | null {
  const field = (name: string) => {
    const match = new RegExp(`^${name}:\\s*(\\d+)`, 'm').exec(text);
    return match ? Number(match[1]) : null;
  };
  const readBytes = field('read_bytes');
  const writeBytes = field('write_bytes');
  return readBytes === null || writeBytes === null ? null : { readBytes, writeBytes };
}

/** Readings of the daemon's own tree get `/proc` CPU time and I/O; `wanted` names them, so other users' are skipped. */
function withProc(readings: ProcessReading[], wanted: (reading: ProcessReading) => boolean): Promise<ProcessReading[]> {
  return Promise.all(
    readings.map(async (reading) => {
      if (!wanted(reading)) return reading;
      const [stat, io] = await Promise.all([
        readFile(`/proc/${reading.pid}/stat`, 'utf8').catch(() => null),
        readFile(`/proc/${reading.pid}/io`, 'utf8').catch(() => null),
      ]);
      const cpuTimeMs = stat === null ? null : procStatCpuMs(stat);
      const bytes = io === null ? null : procIoBytes(io);
      return {
        ...reading,
        ...(cpuTimeMs === null ? {} : { cpuTimeMs }),
        ...(bytes === null ? {} : bytes),
      };
    }),
  );
}

/** The daemon's own processes: its pid and every pid under it, by parent ids in one table. */
export function treeOf(readings: ProcessReading[], root: number): Set<number> {
  const children = new Map<number, number[]>();
  for (const one of readings) {
    if (one.pid === one.ppid) continue;
    children.set(one.ppid, [...(children.get(one.ppid) ?? []), one.pid]);
  }
  const found = new Set<number>();
  const stack = [root];
  while (stack.length > 0) {
    const pid = stack.pop() as number;
    if (found.has(pid)) continue;
    found.add(pid);
    stack.push(...(children.get(pid) ?? []));
  }
  return found;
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
  if (process.platform !== 'linux') return readings;
  const mine = treeOf(readings, process.pid);
  return withProc(readings, (reading) => mine.has(reading.pid));
}
