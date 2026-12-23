import { z } from 'zod';
import { execProgram } from '../common/platform';
import { output } from './command';
import { jsonArray, powershell } from './powershell';

export type ProcessEntry = { pid: number; ppid: number; pgid: number; command: string };

let last: { at: number; table: Promise<ProcessEntry[]> } | null = null;

export const cimProcessesSchema = z.array(
  z.object({
    ProcessId: z.number().int(),
    ParentProcessId: z.number().int(),
    Name: z.string().nullable(),
    Created: z.number().nullable(),
  }),
);
/**
 * Windows has no `ps`: CIM lists every process with its parent, executable and start time (Unix ms). Fixed text, no
 * input in it.
 */
export const CIM_PROCESSES =
  "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{ n = 'Created'; e = { if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null } } })";
const CIM_TABLE_SCRIPT = `ConvertTo-Json -Compress -InputObject ${CIM_PROCESSES}`;

/**
 * The process table from CIM's JSON, names without `.exe`. Windows has no process groups: each process is its own, so a
 * family follows parents only. Windows keeps a parent's id after the parent ends and reuses ids, so a parent created
 * after its child is another process that took the id: the link is dropped.
 */
export function parseCimTable(json: string): ProcessEntry[] {
  return cimEntries(cimProcessesSchema.parse(jsonArray(json)));
}

/** The table from CIM's processes as `cimProcessesSchema` reads them. */
export function cimEntries(entries: z.infer<typeof cimProcessesSchema>): ProcessEntry[] {
  const created = new Map(entries.map((entry) => [entry.ProcessId, entry.Created]));
  return entries.map((entry) => {
    const parentCreated = created.get(entry.ParentProcessId);
    const stale =
      parentCreated !== undefined && parentCreated !== null && entry.Created !== null && parentCreated > entry.Created;
    return {
      pid: entry.ProcessId,
      ppid: stale ? 0 : entry.ParentProcessId,
      pgid: entry.ProcessId,
      command: (entry.Name ?? '').replace(/\.exe$/i, ''),
    };
  });
}

/** `ps -axo pid=,ppid=,pgid=,comm=` as entries. */
function parsePs(text: string): ProcessEntry[] {
  return text.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match
      ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4] ?? '' }]
      : [];
  });
}

/**
 * Every process with its parent, group and executable: `ps` on macOS and Linux, CIM on Windows. A reading no older than
 * `maxAgeMs` is shared, and callers that arrive while one runs wait for it: the local-server scan and the process list
 * share one read. Stopping a process reads fresh (the default).
 */
export function processTable(maxAgeMs = 0): Promise<ProcessEntry[]> {
  if (last && Date.now() - last.at <= maxAgeMs) return last.table;
  const table =
    process.platform === 'win32'
      ? powershell(CIM_TABLE_SCRIPT).then(parseCimTable)
      : output('ps', ['-axo', 'pid=,ppid=,pgid=,comm=']).then(parsePs);
  const mine = { at: Date.now(), table };
  last = mine;
  table.catch(() => {
    if (last === mine) last = null;
  });
  return table;
}

/**
 * Keeps a table read along with something else, as Windows' listener read does, so the next `processTable` within its
 * age starts no PowerShell of its own.
 */
export function rememberTable(table: ProcessEntry[]): void {
  last = { at: Date.now(), table: Promise.resolve(table) };
}

/**
 * `root` and everything it started. A login shell does job control, so its children sit in process groups of their
 * own: the family follows parents and the groups of members, not only the root's group.
 */
export function familyOf(table: ProcessEntry[], root: number): Set<number> {
  const family = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    const groups = new Set(table.filter((entry) => family.has(entry.pid)).map((entry) => entry.pgid));
    for (const entry of table) {
      if (!family.has(entry.pid) && (family.has(entry.ppid) || groups.has(entry.pgid))) {
        family.add(entry.pid);
        grew = true;
      }
    }
  }
  return family;
}

/** `root` and the processes it started, by parent links only: no process group is followed. */
export function descendantsOf(table: ProcessEntry[], root: number): Set<number> {
  const found = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of table) {
      if (!found.has(entry.pid) && found.has(entry.ppid)) {
        found.add(entry.pid);
        grew = true;
      }
    }
  }
  return found;
}

/** Polls `done` until it holds or `ms` pass; false when time ran out. */
export const waitUntil = async (done: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
};

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

export function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Already gone.
  }
}

/** One process and the command line it was started with. */
export type CommandLine = { pid: number; command: string };

const cimSchema = z.array(z.object({ ProcessId: z.number().int(), CommandLine: z.string().nullable() }));
/** Windows has no `ps`: CIM lists every process with its command line, as JSON. Fixed text, no input in it. */
const CIM_SCRIPT =
  'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine)';

/** Every process's command line: `ps` on macOS and Linux, CIM through PowerShell on Windows. */
export async function commandLines(platform: string = process.platform): Promise<CommandLine[]> {
  if (platform === 'win32') {
    return cimSchema
      .parse(jsonArray(await powershell(CIM_SCRIPT)))
      .flatMap((entry) => (entry.CommandLine ? [{ pid: entry.ProcessId, command: entry.CommandLine }] : []));
  }
  const { stdout } = await execProgram('ps', ['-axo', 'pid=,command='], { maxBuffer: 20_000_000 });
  return stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), command: match[2] ?? '' }] : [];
  });
}
