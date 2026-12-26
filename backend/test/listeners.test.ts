import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseLsof,
  parseNetstat,
  parseNetTcp,
  parseProcNet,
  parseSs,
  readListeners,
  readProcListeners,
} from '../src/common/listeners';
import { familyOf, parseCimTable, processTable } from '../src/processes/process-tree';
import { tempDir } from './helpers';

describe('listening sockets on Linux and Windows', () => {
  it("reads ss's lines, with each process `ss` can name and the address as lsof writes it", () => {
    const ss = [
      'LISTEN 0      4096       127.0.0.1:5432       0.0.0.0:*    users:(("postgres",pid=812,fd=6))',
      'LISTEN 0      511          0.0.0.0:5173       0.0.0.0:*    users:(("node",pid=4321,fd=23),("node",pid=4322,fd=23))',
      'LISTEN 0      511             [::]:8080          [::]:*    users:(("python3",pid=77,fd=3))',
      'LISTEN 0      128            [::1]:6379          [::]:*    users:(("redis-server",pid=90,fd=7))',
      'LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*',
    ].join('\n');
    expect(parseSs(ss)).toEqual([
      { pid: 812, command: 'postgres', port: 5432, address: '127.0.0.1' },
      { pid: 4321, command: 'node', port: 5173, address: '*' },
      { pid: 4322, command: 'node', port: 5173, address: '*' },
      { pid: 77, command: 'python3', port: 8080, address: '[::]' },
      { pid: 90, command: 'redis-server', port: 6379, address: '[::1]' },
      { pid: 0, command: '', port: 53, address: '127.0.0.53' },
    ]);
  });

  it("reads Get-NetTCPConnection's JSON, each owner named from the process table read with it, without .exe", () => {
    const json = JSON.stringify({
      processes: [
        { ProcessId: 3100, ParentProcessId: 4, Name: 'postgres.exe', Created: 1000 },
        { ProcessId: 4100, ParentProcessId: 4, Name: 'node.exe', Created: 2000 },
      ],
      listeners: [
        { address: '0.0.0.0', port: 5432, pid: 3100 },
        { address: '::', port: 5173, pid: 4100 },
        { address: '::1', port: 6379, pid: 4200 },
      ],
    });
    const { listeners, table } = parseNetTcp(json);
    expect(listeners).toEqual([
      { pid: 3100, command: 'postgres', port: 5432, address: '*' },
      { pid: 4100, command: 'node', port: 5173, address: '[::]' },
      { pid: 4200, command: '', port: 6379, address: '[::1]' },
    ]);
    expect(table.map((entry) => entry.pid)).toEqual([3100, 4100]);
  });

  it.runIf(process.platform !== 'win32')('reads lsof where Linux has no ss on the PATH', async () => {
    const bin = await tempDir('no-ss-');
    await writeFile(path.join(bin, 'lsof'), "#!/bin/sh\nprintf 'p812\\ncpostgres\\nn127.0.0.1:5432\\n'\n", {
      mode: 0o755,
    });
    const saved = process.env.PATH;
    process.env.PATH = bin;
    try {
      expect(await readListeners('linux')).toEqual([
        { pid: 812, command: 'postgres', port: 5432, address: '127.0.0.1' },
      ]);
    } finally {
      process.env.PATH = saved;
    }
  });

  it("reads lsof's fields where Linux has no ss", () => {
    expect(parseLsof('p812\ncpostgres\nn127.0.0.1:5432\nn[::1]:5432\n')).toEqual([
      { pid: 812, command: 'postgres', port: 5432, address: '127.0.0.1' },
      { pid: 812, command: 'postgres', port: 5432, address: '[::1]' },
    ]);
  });

  /** Whether `readListeners` finds a server this process listens on, named as the program it runs. */
  async function findsOwnServer(): Promise<boolean> {
    const { createServer } = await import('node:net');
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    try {
      return (await readListeners()).some((one) => one.port === port && one.pid === process.pid);
    } finally {
      server.close();
    }
  }

  it.runIf(process.platform === 'linux')('finds a server this process listens on', async () => {
    expect(await findsOwnServer()).toBe(true);
  });

  it.runIf(process.platform === 'linux')('finds it from /proc on a machine with neither ss nor lsof', async () => {
    const saved = process.env.PATH;
    process.env.PATH = await tempDir('no-tools-');
    try {
      expect(await findsOwnServer()).toBe(true);
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe("Linux's own socket tables, where neither ss nor lsof is installed", () => {
  const header = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
  const row = (sl: number, local: string, state: string, inode: number) =>
    `   ${sl}: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0\n`;

  /** A `/proc` with `tcp`, `tcp6`, and each process's `exe`, `cwd` and socket descriptors. */
  async function fakeProc(processes: { pid: number; exe: string; cwd: string; sockets: number[] }[]) {
    const root = await tempDir('proc-');
    await mkdir(path.join(root, 'net'));
    await writeFile(
      path.join(root, 'net', 'tcp'),
      header +
        row(0, '0100007F:1435', '0A', 5001) + // 127.0.0.1:5173, node's
        row(1, '00000000:1538', '0A', 5002) + // *:5432, another user's postgres
        row(2, '0100007F:9C40', '01', 5003), // an established connection, not a listener
    );
    await writeFile(
      path.join(root, 'net', 'tcp6'),
      header +
        row(0, '00000000000000000000000001000000:18EB', '0A', 5004) + // [::1]:6379
        row(1, '0000000000000000FFFF00000100007F:1F90', '0A', 5005) + // ::ffff:127.0.0.1:8080
        row(2, '00000000000000000000000000000000:0050', '0A', 5006), // [::]:80
    );
    for (const { pid, exe, cwd, sockets } of processes) {
      await mkdir(path.join(root, String(pid), 'fd'), { recursive: true });
      await symlink(exe, path.join(root, String(pid), 'exe'));
      await symlink(cwd, path.join(root, String(pid), 'cwd'));
      await symlink('/dev/null', path.join(root, String(pid), 'fd', '0'));
      for (const [index, inode] of sockets.entries()) {
        await symlink(`socket:[${inode}]`, path.join(root, String(pid), 'fd', String(index + 3)));
      }
    }
    return root;
  }

  it('reads each listener with the process holding its socket, and pid 0 for one no readable process holds', async () => {
    const root = await fakeProc([
      { pid: 4321, exe: '/usr/local/bin/node', cwd: '/home/op/web', sockets: [5001, 5005] },
      { pid: 90, exe: '/usr/bin/redis-server (deleted)', cwd: '/', sockets: [5004] },
    ]);
    expect(await readProcListeners(root)).toEqual([
      { pid: 4321, command: 'node', port: 5173, address: '127.0.0.1' },
      { pid: 0, command: '', port: 5432, address: '*' },
      { pid: 90, command: 'redis-server', port: 6379, address: '[::1]' },
      { pid: 4321, command: 'node', port: 8080, address: '127.0.0.1' },
      { pid: 0, command: '', port: 80, address: '[::]' },
    ]);
  });

  it('names the user each listening socket belongs to, a process it cannot read included', async () => {
    const root = await fakeProc([]);
    const table = await readFile(path.join(root, 'net', 'tcp'), 'utf8');
    expect(parseProcNet(table).map(({ port, uid }) => ({ port, uid }))).toEqual([
      { port: 5173, uid: 1000 },
      { port: 5432, uid: 1000 },
    ]);
  });

  it('finds nothing where the tables cannot be read', async () => {
    expect(await readProcListeners(await tempDir('no-proc-'))).toEqual([]);
  });
});

describe("macOS' socket table, which names every user's listeners", () => {
  const listening = [
    { pid: 2834, port: 8317, address: '127.0.0.1' },
    { pid: 611, port: 7000, address: '*' },
    { pid: 611, port: 7000, address: '[::]' },
    { pid: 90, port: 6379, address: '[::1]' },
  ];

  it('reads the pid behind a program name with spaces', () => {
    const netstat = [
      'Active Internet connections (including servers)',
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)      rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1 usecnt rtncnt fltrs',
      'tcp4       0      0  127.0.0.1.8317         *.*                    LISTEN             0            0  131072  131072      cliproxyapi:2834  00100 00000006 000000000000155d 00000000 00000800      1      0 000000',
      'tcp4       0      0  *.7000                 *.*                    LISTEN             0            0  131072  131072 Control Centre H:611   00180 00000006 000000000000155e 00000000 00000800      1      0 000000',
      'tcp46      0      0  *.7000                 *.*                    LISTEN             0            0  131072  131072 Control Centre H:611   00180 00000006 000000000000155f 00000000 00000800      1      0 000000',
      'tcp6       0      0  ::1.6379               *.*                    LISTEN             0            0  131072  131072     redis-server:90    00180 00000006 0000000000001560 00000000 00000800      1      0 000000',
      'tcp4       0      0  127.0.0.1.8317         127.0.0.1.51515        ESTABLISHED        0            0  407296  146988      cliproxyapi:2834  00102 00000000 0000000000001561 00000080 04000900      1      0 000000',
    ].join('\n');
    expect(parseNetstat(netstat)).toEqual(listening);
  });

  it('reads the pid column of an older macOS', () => {
    const netstat = [
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)     rhiwat shiwat    pid   epid state  options',
      'tcp4       0      0  127.0.0.1.8317         *.*                    LISTEN      131072 131072   2834      0 0x0100 0x00000006',
    ].join('\n');
    expect(parseNetstat(netstat)).toEqual(listening.slice(0, 1));
  });
});

describe('the Windows process table', () => {
  it("follows parents from CIM's table, each process its own group, names without .exe", () => {
    const table = parseCimTable(
      JSON.stringify([
        { ProcessId: 10, ParentProcessId: 1, Name: 'pwsh.exe', Created: 1000 },
        { ProcessId: 11, ParentProcessId: 10, Name: 'claude.EXE', Created: 2000 },
        { ProcessId: 12, ParentProcessId: 11, Name: 'esbuild.exe', Created: 2000 },
        { ProcessId: 20, ParentProcessId: 1, Name: 'explorer.exe', Created: null },
      ]),
    );
    expect(table[1]).toEqual({ pid: 11, ppid: 10, pgid: 11, command: 'claude' });
    expect([...familyOf(table, 10)].sort()).toEqual([10, 11, 12]);
  });

  it("drops a parent link to a process that took a dead parent's id later", () => {
    // 30's parent ended; Windows gave its id 10 to a terminal started after 30.
    const table = parseCimTable(
      JSON.stringify([
        { ProcessId: 10, ParentProcessId: 1, Name: 'pwsh.exe', Created: 5000 },
        { ProcessId: 30, ParentProcessId: 10, Name: 'svchost.exe', Created: 1000 },
        { ProcessId: 31, ParentProcessId: 10, Name: 'node.exe', Created: 6000 },
      ]),
    );
    expect([...familyOf(table, 10)].sort()).toEqual([10, 31]);
  });

  it('holds this process on the OS the tests run on', async () => {
    expect((await processTable()).some((entry) => entry.pid === process.pid && entry.ppid === process.ppid)).toBe(true);
  });
});
