import { z } from 'zod';
import { execProgram } from '../common/platform';
import { output } from './command';

export type ProcessEntry = { pid: number; ppid: number; pgid: number; command: string };

let last: { at: number; table: Promise<ProcessEntry[]> } | null = null;

/**
 * Every process with its parent, group and executable. A reading no older than `maxAgeMs` is shared, and callers that
 * arrive while one runs wait for it: the local-server scan and the process list share one `ps`. Stopping a process
 * reads fresh (the default).
 */
export function processTable(maxAgeMs = 0): Promise<ProcessEntry[]> {
  // Windows has no `ps`: no process is found there.
  if (process.platform === 'win32') return Promise.resolve([]);
  if (last && Date.now() - last.at <= maxAgeMs) return last.table;
  const table = output('ps', ['-axo', 'pid=,ppid=,pgid=,comm=']).then((text) =>
    text.split('\n').flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      return match
        ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4] ?? '' }]
        : [];
    }),
  );
  const mine = { at: Date.now(), table };
  last = mine;
  table.catch(() => {
    if (last === mine) last = null;
  });
  return table;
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
    const { stdout } = await execProgram('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM_SCRIPT], {
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    });
    return cimSchema
      .parse(JSON.parse(stdout))
      .flatMap((entry) => (entry.CommandLine ? [{ pid: entry.ProcessId, command: entry.CommandLine }] : []));
  }
  const { stdout } = await execProgram('ps', ['-axo', 'pid=,command='], { maxBuffer: 20_000_000 });
  return stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), command: match[2] ?? '' }] : [];
  });
}
