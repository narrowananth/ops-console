import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseLsof, parseNetTcp, parseSs, readListeners } from '../src/common/listeners';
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

  it.runIf(process.platform === 'linux')('finds a server this process listens on', async () => {
    const { createServer } = await import('node:net');
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    try {
      expect((await readListeners()).some((one) => one.port === port && one.pid === process.pid)).toBe(true);
    } finally {
      server.close();
    }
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
