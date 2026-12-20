import { readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { output } from '../processes/command';
import { powershell } from '../processes/powershell';
import {
  CIM_PROCESSES,
  cimEntries,
  cimProcessesSchema,
  type ProcessEntry,
  rememberTable,
} from '../processes/process-tree';
import { execProgram } from './platform';

/**
 * A listening TCP socket and the process behind it; `pid` 0 with an empty `command` when the OS does not say whose it is. `address` is written as `lsof` writes it: `*` for every IPv4
 * address, `[::]` for every IPv6 one, `127.0.0.1`, `[::1]`. `command` is the program's name, without `.exe`.
 */
export type Listener = { pid: number; command: string; port: number; address: string };

/** An address as `lsof` writes it, whichever tool read it. */
function lsofAddress(address: string): string {
  const bare = address.replace(/%[^\]]*$/, '');
  if (bare === '0.0.0.0' || bare === '*') return '*';
  if (bare === '::' || bare === '[::]') return '[::]';
  if (bare.includes(':') && !bare.startsWith('[')) return `[${bare}]`;
  return bare;
}

/** `lsof -F pcn` lines: `p<pid>`, `c<command>`, then `n<host>:<port>` per socket. */
export function parseLsof(text: string): Listener[] {
  const found: Listener[] = [];
  let pid = 0;
  let command = '';
  for (const line of text.split('\n')) {
    const value = line.slice(1);
    if (line.startsWith('p')) {
      pid = Number(value);
      command = '';
    } else if (line.startsWith('c')) command = value;
    else if (line.startsWith('n') && command) {
      const split = value.lastIndexOf(':');
      const port = Number(value.slice(split + 1));
      if (split > 0 && Number.isInteger(port)) found.push({ pid, command, port, address: value.slice(0, split) });
    }
  }
  return found;
}

/**
 * `ss -ltnpH` lines: `LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=812,fd=6))`. A socket of another
 * user's process, such as a system Postgres, has no `users:` part, since `ss` needs root to name it: it is kept with
 * pid 0 and no command.
 */
export function parseSs(text: string): Listener[] {
  const found: Listener[] = [];
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/);
    const local = fields[3];
    if (fields[0] !== 'LISTEN' || local === undefined) continue;
    const split = local.lastIndexOf(':');
    const port = Number(local.slice(split + 1));
    if (split <= 0 || !Number.isInteger(port)) continue;
    const address = lsofAddress(local.slice(0, split));
    const users = [...line.matchAll(/\("([^"]*)",pid=(\d+)/g)];
    if (users.length === 0) found.push({ pid: 0, command: '', port, address });
    for (const user of users) found.push({ pid: Number(user[2]), command: user[1] ?? '', port, address });
  }
  return found;
}

const netTcpSchema = z.object({
  processes: cimProcessesSchema,
  listeners: z.array(z.object({ address: z.string(), port: z.number().int(), pid: z.number().int() })),
});

/**
 * Windows' listening sockets and the process table in one PowerShell, since each start of it costs a second or so.
 * Fixed text, no input in it.
 */
const NET_TCP_SCRIPT = [
  `$processes = ${CIM_PROCESSES}`,
  '$listeners = @(Get-NetTCPConnection -State Listen | ForEach-Object { [pscustomobject]@{ address = [string]$_.LocalAddress; port = [int]$_.LocalPort; pid = [int]$_.OwningProcess } })',
  'ConvertTo-Json -Compress -Depth 4 -InputObject @{ processes = $processes; listeners = $listeners }',
].join('; ');

/** `Get-NetTCPConnection`'s listeners, each named from the process table read with them, and that table. */
export function parseNetTcp(json: string): { listeners: Listener[]; table: ProcessEntry[] } {
  const read = netTcpSchema.parse(JSON.parse(json));
  const table = cimEntries(read.processes);
  const names = new Map(table.map((entry) => [entry.pid, entry.command]));
  return {
    table,
    listeners: read.listeners.map((entry) => ({
      pid: entry.pid,
      command: names.get(entry.pid) ?? '',
      port: entry.port,
      address: lsofAddress(entry.address),
    })),
  };
}

/**
 * The TCP listeners of this machine on Linux and Windows: `ss` on Linux, else `lsof` where `ss` is missing, and
 * `Get-NetTCPConnection` on Windows. macOS reads `lsof` where it is needed, as before.
 */
export async function readListeners(platform: string = process.platform): Promise<Listener[]> {
  if (platform === 'win32') {
    const { listeners, table } = parseNetTcp(await powershell(NET_TCP_SCRIPT));
    // The Session's servers are found through this table: it serves the process tree's next read.
    rememberTable(table);
    return listeners;
  }
  try {
    return parseSs((await execProgram('ss', ['-ltnpH'], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 })).stdout);
  } catch {
    // No `ss`, or one that failed: `lsof` reads the same sockets.
    return parseLsof(await output('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn']));
  }
}

/** A Linux process's working folder from `/proc`; empty when it is another user's or gone. */
export function procCwd(pid: number): Promise<string> {
  return readlink(`/proc/${pid}/cwd`).catch(() => '');
}

/**
 * A Linux process's program name, as `ps` names one on macOS: the file it runs, from `/proc/<pid>/exe`, else its first
 * argument. `ss` and `comm` give a thread's name instead, which Node sets to `MainThread`. Empty when it is another
 * user's or gone.
 */
export async function procName(pid: number): Promise<string> {
  const exe = await readlink(`/proc/${pid}/exe`).catch(() => '');
  if (exe !== '') return path.basename(exe.replace(/ \(deleted\)$/, ''));
  const argv0 = (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).split('\0')[0] ?? '';
  return argv0 === '' ? '' : path.basename(argv0);
}
