import { readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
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
  const options = { timeout: 5000, maxBuffer: 16 * 1024 * 1024 };
  try {
    return parseSs((await execProgram('ss', ['-ltnpH'], options)).stdout);
  } catch {
    // No `ss`, or one that failed: `lsof` reads the same sockets.
  }
  try {
    return parseLsof((await execProgram('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'], options)).stdout);
  } catch (error) {
    // `lsof` exits 1 when nothing listens: what it printed is the answer.
    const { code, stdout } = error as { code?: unknown; stdout?: unknown };
    if (code !== 'ENOENT' && typeof stdout === 'string') return parseLsof(stdout);
  }
  // A minimal machine, such as a container, with neither tool: the kernel's own tables.
  return readProcListeners();
}

/** An address from `/proc/net/tcp` (8 hex digits) or `tcp6` (32), each 32-bit word in host order, as `lsof` writes it. */
function procAddress(hex: string): string {
  const words = hex.match(/.{8}/g) ?? [];
  const bytes = words.flatMap((word) => (word.match(/../g) ?? []).reverse().map((pair) => Number.parseInt(pair, 16)));
  if (bytes.length === 4) return lsofAddress(bytes.join('.'));
  // An IPv4 address mapped into IPv6 (`::ffff:a.b.c.d`) is that IPv4 address.
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return lsofAddress(bytes.slice(12).join('.'));
  }
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push((((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0)).toString(16));
  const joined = groups.join(':');
  if (joined === '0:0:0:0:0:0:0:0') return '[::]';
  if (joined === '0:0:0:0:0:0:0:1') return '[::1]';
  return `[${joined}]`;
}

/** The listening sockets in a `/proc/net/tcp` or `tcp6` table: state `0A`, with the inode that owns each. */
export function parseProcNet(text: string): { inode: string; port: number; address: string }[] {
  const found: { inode: string; port: number; address: string }[] = [];
  for (const line of text.split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/);
    const [local, state, inode] = [fields[1], fields[3], fields[9]];
    if (state !== '0A' || local === undefined || inode === undefined) continue;
    const [address, port] = local.split(':');
    if (address === undefined || port === undefined) continue;
    found.push({ inode, port: Number.parseInt(port, 16), address: procAddress(address) });
  }
  return found;
}

/**
 * The TCP listeners from the kernel's tables under `root` (`/proc`), each owned by the process holding its socket: the
 * `socket:[inode]` links in `/proc/<pid>/fd`, readable for the user's own processes. A socket with no owner found keeps
 * pid 0 and no command, as `ss` gives another user's. Tests pass a fake `/proc`.
 */
export async function readProcListeners(root = '/proc'): Promise<Listener[]> {
  const tables = await Promise.all(
    ['tcp', 'tcp6'].map((name) => readFile(path.join(root, 'net', name), 'utf8').catch(() => '')),
  );
  const sockets = tables.flatMap(parseProcNet);
  if (sockets.length === 0) return [];
  const wanted = new Set(sockets.map((socket) => socket.inode));
  const owners = new Map<string, number>();
  const pids = (await readdir(root).catch(() => [])).filter((name) => /^\d+$/.test(name));
  for (const pid of pids) {
    const fds = await readdir(path.join(root, pid, 'fd')).catch(() => []);
    for (const fd of fds) {
      const inode = /^socket:\[(\d+)\]$/.exec(await readlink(path.join(root, pid, 'fd', fd)).catch(() => ''))?.[1];
      if (inode !== undefined && wanted.has(inode) && !owners.has(inode)) owners.set(inode, Number(pid));
    }
  }
  return Promise.all(
    sockets.map(async ({ inode, port, address }) => {
      const pid = owners.get(inode) ?? 0;
      return { pid, command: pid === 0 ? '' : await procName(pid, root), port, address };
    }),
  );
}

/** A Linux process's working folder from `/proc`; empty when it is another user's or gone. */
export function procCwd(pid: number, root = '/proc'): Promise<string> {
  return readlink(path.join(root, String(pid), 'cwd')).catch(() => '');
}

/**
 * A Linux process's program name, as `ps` names one on macOS: the file it runs, from `/proc/<pid>/exe`, else its first
 * argument. `ss` and `comm` give a thread's name instead, which Node sets to `MainThread`. Empty when it is another
 * user's or gone.
 */
export async function procName(pid: number, root = '/proc'): Promise<string> {
  const exe = await readlink(path.join(root, String(pid), 'exe')).catch(() => '');
  if (exe !== '') return path.basename(exe.replace(/ \(deleted\)$/, ''));
  const argv0 = (await readFile(path.join(root, String(pid), 'cmdline'), 'utf8').catch(() => '')).split('\0')[0] ?? '';
  return argv0 === '' ? '' : path.basename(argv0);
}
