import { execFileSync, execSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import path from 'node:path';
import {
  ContainerAction,
  createServerTerminalSchema,
  HealthStatus,
  KubernetesKind,
  type Server,
  ServerAuth,
  type ServerSample,
  ServerTerminalKind,
  type ServerUpdates,
  serverOverviewSchema,
  serverWorkloadsSchema,
  workloadActionSchema,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionsModule } from '../src/connections/connections.module';
import { serverSamples } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { containerAddress, openDoor } from '../src/servers/door';
import { databaseOf, overviewScript, readOverview } from '../src/servers/overview';
import { actionCommand, engineCommand, terminalCommand } from '../src/servers/remote-commands';
import { loginIn } from '../src/servers/server-databases.service';
import { ServerTerminalsService } from '../src/servers/server-terminals.service';
import { ServersModule } from '../src/servers/servers.module';
import { ServersService } from '../src/servers/servers.service';
import { type Ssh, sshConfig } from '../src/servers/ssh';
import { FailureKind, readFailure, SshFailure, withRetries } from '../src/servers/ssh-failure';
import { packagesIn, readUpdates } from '../src/servers/updates';
import { POWERSHELL, WINDOWS_ADMIN, windowsOverview, windowsUpdates } from '../src/servers/windows';
import { NO_WORKLOADS, readWorkloads, workloadsScript } from '../src/servers/workloads';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import type { FakeKeychain } from './fakes/keychain';
import { FakeProbe } from './fakes/probe';
import { fakeSsh, LINUX_OVERVIEW, WORKLOADS } from './fakes/ssh';
import { fakeProgram, tempDir, writeProgram } from './helpers';

describe('what ssh says', () => {
  const failed = (stderr: string, began = false) => readFailure({ stdout: '', stderr, exitCode: 255 }, began);

  it.each([
    ['ssh: Could not resolve hostname shop.example.com: Name or service not known', 'unreachable'],
    ['ssh: connect to host shop.example.com port 22: No route to host', 'unreachable'],
    ['ssh: connect to host shop.example.com port 22: Connection refused\r', 'refused'],
    ['ssh: connect to host shop.example.com port 22: Operation timed out', 'timeout'],
    ['Connection timed out during banner exchange', 'timeout'],
    ['kex_exchange_identification: read: Connection reset by peer', 'refused'],
    ['me@shop.example.com: Permission denied (publickey,password).', 'auth'],
    ['Load key "/keys/id": error in libcrypto\nme@shop.example.com: Permission denied (publickey).', 'key'],
    ['No ED25519 host key is known for ops-1 and you have requested strict checking.', 'untrusted'],
    ['@  WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!  @\nHost key verification failed.', 'changed'],
    ['bastion: sign-in needed\nConnection closed by UNKNOWN port 65535', 'proxy'],
    ['Host key verification failed.\r\nConnection closed by UNKNOWN port 65535', 'proxy'],
  ])('reads %j as %s', (stderr, kind) => {
    expect(failed(stderr)).toMatchObject({ kind, began: false });
  });

  it("gives the proxy's own words, and ssh's when it knows nothing better", () => {
    expect(failed('bastion: sign-in needed\nConnection closed by UNKNOWN port 65535')?.message).toContain(
      '(bastion: sign-in needed)',
    );
    expect(failed('Bad configuration option: colour')?.message).toBe('ssh failed: Bad configuration option: colour');
  });

  it("takes the command's exit code as an answer, 255 too, and a line that dropped as a failure", () => {
    expect(readFailure({ stdout: '', stderr: 'no such file', exitCode: 2 }, true)).toBeNull();
    expect(failed('my own error', true)).toBeNull();
    expect(failed('client_loop: send disconnect: Broken pipe', true)).toMatchObject({ kind: 'dropped', began: true });
  });

  it('counts a line that dropped as cut off when nothing told whether the command started', () => {
    const raw = (stderr: string) => readFailure({ stdout: 'half', stderr, exitCode: 255 }, null);
    expect(raw('client_loop: send disconnect: Broken pipe')).toMatchObject({
      kind: 'dropped',
      began: true,
      output: { stdout: 'half' },
    });
    expect(raw('Connection closed by UNKNOWN port 65535')).toMatchObject({ kind: 'proxy', began: false });
    expect(raw('ssh: connect to host shop.example.com port 22: Connection refused')).toMatchObject({ kind: 'refused' });
  });

  /** Tries work that fails as `kind`, and says how long it waited and what it threw. */
  async function tries(kind: FailureKind, options: { began: boolean; read: boolean }) {
    const waits: number[] = [];
    const work = async () => {
      throw new SshFailure(kind, 'It failed.', options.began);
    };
    const error = await withRetries(work, { read: options.read, wait: async (ms) => void waits.push(ms) }).catch(
      (thrown: SshFailure) => thrown,
    );
    return { waits, message: (error as SshFailure).message };
  }

  it('tries again only what clears by itself and did not start, and a read whose line dropped', async () => {
    const twice = { waits: [3_000, 6_000], message: 'It failed. Tried 3 times.' };
    const once = { waits: [], message: 'It failed.' };
    expect(await tries(FailureKind.Refused, { began: false, read: false })).toEqual(twice);
    expect(await tries(FailureKind.Dropped, { began: true, read: true })).toEqual(twice);
    expect(await tries(FailureKind.Dropped, { began: true, read: false })).toEqual(once);
    expect(await tries(FailureKind.Timeout, { began: true, read: true })).toEqual(once);
    expect(await tries(FailureKind.Auth, { began: false, read: true })).toEqual(once);
    expect(await tries(FailureKind.Changed, { began: false, read: true })).toEqual(once);
  });
});

describe('the ssh config of a Server', () => {
  const settings = {
    id: 'one',
    address: 'shop.example.com',
    port: 2222,
    user: 'deploy',
    auth: ServerAuth.KeyFile,
    key_path: '/keys/my key',
    host_key: null,
  };

  it("sets the Server's own values under its address alone, before the operator's config", () => {
    const config = sshConfig(settings, '/data folder/known_hosts', { userConfig: '/home/me/.ssh/config' });
    const [own = '', rest = ''] = config.split('Host *');
    expect(own.startsWith('Host shop.example.com\n')).toBe(true);
    for (const line of [
      'HostKeyAlias ops-one',
      'UserKnownHostsFile "/data folder/known_hosts"',
      'StrictHostKeyChecking yes',
      'Port 2222',
      'User deploy',
      'IdentityFile "/keys/my key"',
      'IdentitiesOnly yes',
    ]) {
      expect(own).toContain(`  ${line}\n`);
    }
    expect(rest).toContain('Include "/home/me/.ssh/config"');
  });

  it("leaves port, user and keys to the operator's config when the Server names none", () => {
    const config = sshConfig({ ...settings, port: null, user: null, auth: ServerAuth.Agent, key_path: null }, '/k');
    expect(config).not.toMatch(/^ {2}(Port|User|IdentityFile|IdentitiesOnly) /m);
  });
});

describe('the overview of a Server', () => {
  it('reads a Linux machine', () => {
    const overview = readOverview(LINUX_OVERVIEW);
    expect(overview).toMatchObject({
      system: 'Ubuntu 24.04.1 LTS',
      uptime_s: 93784,
      cpus: 4,
      cpu_percent: 50,
      load: [0.52, 0.4, 0.31],
      memory: { total: 8_000_000 * 1024, used: 2_000_000 * 1024 },
      disks: [
        { mount: '/', total: 50_000_000 * 1024, used: 20_000_000 * 1024 },
        { mount: '/srv/big files', total: 100_000_000 * 1024, used: 10_000_000 * 1024 },
      ],
      swap: { total: 2_000_000 * 1024, used: 500_000 * 1024 },
      network: { received: 1000, sent: 250 },
      programs: [
        { name: 'node', processes: 3, cpu_percent: 21.5, memory: 700_000_000 },
        { name: 'postgres', processes: 9, cpu_percent: 0.4, memory: 900_000_000 },
      ],
      failed_services: ['shop-backup'],
      updates: 2,
      restart_needed: true,
      engine: 'docker',
    });
    expect(overview?.containers).toEqual([
      expect.objectContaining({
        name: 'shop-app',
        cpu_percent: 2.5,
        memory: 12.5 * 2 ** 20,
        database: null,
        project: 'shop',
      }),
      expect.objectContaining({ name: 'shop-db', cpu_percent: 0.1, database: 'postgres', project: null }),
      expect.objectContaining({ name: 'shop-cache', state: 'exited', cpu_percent: null, database: 'redis' }),
    ]);
  });

  it('reads a Mac', () => {
    const overview = readOverview(`@@begin
@@platform
mac
@@system
macOS 26.1
@@boot
{ sec = 1766000000, usec = 123 } Wed Dec 17 19:33:20 2025
1766086400
@@cpus
10
@@load
{ 2.10 1.90 1.80 }
@@pages
17179869184
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            200000.
Pages inactive:                          190000.
Pages wired down:                        100000.
Pages occupied by compressor:             50000.
@@idle
CPU usage: 12.50% user, 7.50% sys, 80.0% idle
@@disks
Filesystem     1024-blocks      Used Available Capacity  Mounted on
/dev/disk3s1s1   900000000  12000000 300000000     4%    /
/dev/disk3s6     900000000   1000000 300000000     1%    /System/Volumes/VM
map auto_home            0         0         0   100%    /System/Volumes/Data/home
/dev/disk5s1     100000000  40000000  60000000    40%    /Volumes/Backup Disk
@@engine
none
@@machine
host=studio
kernel=Darwin 26.1.0
architecture=arm64
sys_vendor=Apple
product_name=MacBook Pro (14-inch)
@@processor
Model name: Apple M0
Socket(s): 1
Core(s) per socket: 10
@@drives
disk0\t1954210120\t0\tAPPLE SSD\t
@@cards
en0\tup\tyes\t\t192.0.2.20\t
@@end
`);
    expect(overview).toMatchObject({
      system: 'macOS 26.1',
      uptime_s: 86_400,
      cpus: 10,
      cpu_percent: 20,
      load: [2.1, 1.9, 1.8],
      memory: { total: 17_179_869_184, used: 350_000 * 16_384 },
      disks: [
        { mount: '/', total: 900_000_000 * 1024, used: 600_000_000 * 1024 },
        { mount: '/Volumes/Backup Disk', total: 100_000_000 * 1024, used: 40_000_000 * 1024 },
      ],
      updates: null,
      restart_needed: null,
      engine: 'none',
      containers: [],
      specification: {
        host: 'studio',
        kernel: 'Darwin 26.1.0',
        architecture: 'arm64',
        model: 'Apple MacBook Pro (14-inch)',
        kind: 'laptop',
        firmware: null,
        processor: { model: 'Apple M0', sockets: 1, cores: 10, max_mhz: null },
        heat: null,
        memory_slots: null,
        memory_modules: [],
        graphics: [],
        drives: [{ name: 'disk0', model: 'APPLE SSD', size: 1954210120 * 512, kind: 'ssd', heat: null }],
        cards: [{ name: 'en0', model: null, wireless: true, up: true, speed_mbps: null, address: '192.0.2.20' }],
      },
    });
  });

  it('reads what a Linux machine is made of, without what its makers left unfilled', () => {
    expect(readOverview(LINUX_OVERVIEW)?.specification).toEqual({
      host: 'web-1',
      kernel: 'Linux 6.8.0-45-generic',
      architecture: 'x86_64',
      model: 'Example Tower 100',
      kind: 'desktop',
      firmware: 'Example Firmware F.10 (01/02/2025)',
      processor: { model: 'Intel Core i5-0000', sockets: 1, cores: 2, max_mhz: 3600 },
      heat: { celsius: 61, high: 80 },
      memory_slots: 2,
      memory_modules: [{ size: 8 * 2 ** 30, type: 'DDR4', speed: 2666 }],
      graphics: ['Intel UHD Graphics 600'],
      drives: [
        {
          name: 'nvme0n1',
          model: 'Example NVMe 1000',
          size: 2000409264 * 512,
          kind: 'nvme',
          heat: { celsius: 91, high: 85 },
        },
        { name: 'sda', model: 'Example SSD 500', size: 1000215216 * 512, kind: 'ssd', heat: { celsius: 38, high: 70 } },
      ],
      cards: [
        {
          name: 'eth0',
          model: 'Example EX8000 Gigabit Ethernet',
          wireless: false,
          up: true,
          speed_mbps: 1000,
          address: '192.0.2.10',
        },
        { name: 'wlan0', model: null, wireless: true, up: false, speed_mbps: null, address: null },
      ],
    });
  });

  it('knows a virtual machine, a container and a board', () => {
    const read = (...lines: string[]) =>
      readOverview(['@@begin', '@@system', 'Linux', ...lines, '@@end', ''].join('\n'))?.specification;
    expect(
      read(
        '@@machine',
        'sys_vendor=QEMU',
        'product_name=Standard PC',
        'chassis_type=1',
        'virtual=kvm',
        '@@drives',
        'sda\t2048\t1\t\t',
      ),
    ).toMatchObject({ model: 'QEMU Standard PC', kind: 'virtual', drives: [{ kind: 'virtual', heat: null }] });
    expect(read('@@machine', 'virtual=lxc')).toMatchObject({ model: null, kind: 'container', processor: null });
    expect(
      read(
        '@@machine',
        'device_tree=Example Board 5',
        'virtual=none',
        '@@processor',
        'Model name: Cortex-A00',
        'Core(s) per cluster: 4',
        'Socket(s): -',
        'Cluster(s): 1',
        '@@heat',
        '52000 - 110000',
        '@@drives',
        'mmcblk0\t124735488\t0\tSD64G\t- - -',
      ),
    ).toMatchObject({
      model: 'Example Board 5',
      kind: 'board',
      processor: { model: 'Cortex-A00', sockets: null, cores: 4 },
      heat: { celsius: 52, high: 110 },
      memory_slots: null,
      drives: [{ kind: 'card' }],
    });
  });

  it('names a processor in full and counts the cores of each kind, and the slots of every memory array', () => {
    const read = (...lines: string[]) =>
      readOverview(['@@begin', '@@system', 'Linux', ...lines, '@@end', ''].join('\n'))?.specification;
    const model = (name: string) => read('@@processor', `Model name: ${name}`)?.processor?.model;
    expect(model('Intel(R) Xeon(R) CPU           E5-0000 v4 @ 2.40GHz')).toBe('Intel Xeon E5-0000 v4');
    expect(model('AMD EPYC 0000 64-Core Processor')).toBe('AMD EPYC 0000');
    const mixed = ['Cortex-A00', 'Cortex-A01'].flatMap((name) => [
      `Model name: ${name}`,
      'Core(s) per socket: 4',
      'Socket(s): 1',
    ]);
    expect(read('@@processor', ...mixed)?.processor).toMatchObject({ model: 'Cortex-A00 and Cortex-A01', cores: 8 });
    const modules = [0, 1, 2, 3].map((at) =>
      at === 3 ? `MEMORY_DEVICE_${at}_PRESENT=0` : `MEMORY_DEVICE_${at}_SIZE=17179869184`,
    );
    const memory = ['@@modules', 'MEMORY_ARRAY_NUM_DEVICES=2', ...modules];
    expect(read(...memory)).toMatchObject({ memory_slots: 4, memory_modules: [{}, {}, {}] });
    expect(read('@@machine', 'virtual=vmware', ...memory)).toMatchObject({ memory_slots: null });
  });

  it('reads this machine', { timeout: 120_000 }, () => {
    const stdout = execFileSync('sh', ['-s'], { input: overviewScript(false), encoding: 'utf8' });
    const read = serverOverviewSchema.parse(readOverview(stdout));
    expect(read.specification).toMatchObject({ host: expect.any(String), kernel: expect.any(String) });
    expect(read.specification?.architecture).toBeTruthy();
  });

  it('reads nothing from a machine whose shell did not run the script', () => {
    expect(readOverview("'sh' is not recognized as an internal or external command")).toBeNull();
  });

  it('knows a database by its image, and only one a Connection can reach through a Server', () => {
    expect(databaseOf('postgres:16')).toBe('postgres');
    expect(databaseOf('docker.io/library/mariadb:11')).toBe('mariadb');
    expect(databaseOf('example/shop:1')).toBeNull();
  });
});

describe('what runs on a Server', () => {
  it('reads each part the machine has', () => {
    const { kubernetes, terraform, services, pm2, ports, tools } = readWorkloads(WORKLOADS);
    expect(kubernetes).toMatchObject({
      problem: null,
      nodes: [
        { name: 'node-1', ready: true },
        { name: 'node-2', ready: false },
      ],
      workloads: [
        { kind: 'deployment', name: 'web', ready: 2, wanted: 3, images: ['example/web:1', 'example/proxy:2'] },
        { kind: 'statefulset', name: 'db', ready: 0, wanted: 1 },
        { kind: 'daemonset', name: 'net', ready: 2, wanted: 2 },
      ],
      pods: [
        { name: 'web-1', status: 'Running', ready: 2, containers: 2, restarts: 1, node: 'node-1' },
        { name: 'web-2', status: 'CrashLoopBackOff', ready: 1, containers: 2, restarts: 7 },
        { name: 'web-3', status: 'Pending', ready: 0, containers: 0, restarts: 0, node: null },
      ],
    });
    expect(terraform).toEqual({
      programs: ['Terraform v1.17.2'],
      folders: [
        {
          path: '/srv/infra',
          resources: 12,
          version: '1.17.2',
          backend: 'local',
          workspaces: ['staging'],
          changed_at: '2025-12-17T19:33:20.000Z',
        },
        { path: '/srv/dns', resources: null, version: null, backend: 's3', workspaces: [], changed_at: null },
      ],
    });
    expect(services).toMatchObject([
      { name: 'shop-backup', active: 'failed', own: true, memory: null },
      { name: 'shop-worker', active: 'active', own: true, memory: null },
      { name: 'cron', own: false, memory: 400_000 },
    ]);
    expect(pm2).toEqual([{ id: 0, name: 'api', status: 'online', cpu_percent: 1.5, memory: 52_428_800, restarts: 4 }]);
    expect(ports).toEqual([
      { port: 80, local: false, program: 'nginx' },
      { port: 5432, local: true, program: null },
    ]);
    expect(tools).toEqual(['nginx', 'node']);
  });

  it('leaves out what the machine does not have, and says why a cluster did not answer', () => {
    expect(readWorkloads('@@begin\n@@netstat\n@@tools\n@@end\n')).toEqual(NO_WORKLOADS);
    const cluster = (said: string) => readWorkloads(`@@begin\n@@kubernetes\n@@problem\n${said}\n@@end\n`);
    expect(cluster('Unable to connect to the server: timeout').kubernetes).toMatchObject({
      problem: 'Unable to connect to the server: timeout',
      pods: [],
    });
    expect(cluster('The connection to the server localhost:8080 was refused')).toMatchObject({
      kubernetes: null,
      tools: ['kubectl'],
    });
  });

  it('takes no node from what kubectl says beside them', () => {
    const nodes = (...lines: string[]) =>
      readWorkloads(`@@begin\n@@kubernetes\n@@nodes\n${lines.join('\n')}\n@@end\n`).kubernetes?.nodes;
    expect(nodes('No resources found')).toEqual([]);
    expect(nodes('Warning: version skew of 3', 'E1217 10:00:00 memcache.go:265] skipped', 'n-1 True v1.33.0')).toEqual([
      { name: 'n-1', ready: true, version: 'v1.33.0' },
    ]);
  });

  it('reads this machine', { timeout: 60_000 }, () => {
    const stdout = execFileSync('sh', ['-s'], { input: workloadsScript(), encoding: 'utf8' });
    expect(stdout).toContain('@@end');
    expect(serverWorkloadsSchema.safeParse(readWorkloads(stdout)).error).toBeUndefined();
  });

  it('counts a Terraform state on the machine, and leaves its secrets there', async () => {
    const home = await tempDir('ops-console-terraform-');
    const state = { terraform_version: '1.9.0', resources: [{ mode: 'managed', secret: 'pw-in-state' }] };
    await mkdir(path.join(home, 'infra/.terraform'), { recursive: true });
    await writeFile(path.join(home, 'infra/terraform.tfstate'), JSON.stringify(state, null, 2));
    const backend = { backend: { type: 'local', config: {} } };
    await writeFile(path.join(home, 'infra/.terraform/terraform.tfstate'), JSON.stringify(backend, null, 2));
    const stdout = execFileSync('sh', ['-s'], {
      input: workloadsScript(),
      env: { HOME: home, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
    });
    expect(readWorkloads(stdout).terraform?.folders).toContainEqual(
      expect.objectContaining({ path: path.join(home, 'infra'), resources: 1, version: '1.9.0', backend: 'local' }),
    );
    expect(stdout).not.toContain('pw-in-state');
  });
});

describe('the updates of a Server', () => {
  it.each([
    [
      'apt-get',
      [
        'Inst libssl3 [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates [amd64]) []',
        'Inst linux-image-6.8.0-50-generic (6.8.0-50.51 Ubuntu:24.04/noble-updates [amd64])',
        'Conf libssl3 (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates [amd64])',
      ],
      [
        ['libssl3', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', 'package'],
        ['linux-image-6.8.0-50-generic', null, '6.8.0-50.51', 'kernel'],
      ],
    ],
    [
      'dnf',
      [
        '',
        'kernel-core.x86_64    6.14.5-100.fc41    updates',
        'vim-data.noarch    2:9.1.1275-1.fc41    updates',
        'glibc.i686    2.40-28.fc41    updates',
        'glibc.x86_64    2.40-28.fc41    updates',
        'python3-with-a-long-name.noarch',
        '                 1.2-3.fc41    updates',
        'Obsoleting packages',
        'old.noarch    1.0-1    updates',
      ],
      [
        ['kernel-core', '6.11.4-301.fc41', '6.14.5-100.fc41', 'kernel'],
        ['vim-data', null, '9.1.1275-1.fc41', 'package'],
        ['glibc', null, '2.40-28.fc41', 'package'],
        ['python3-with-a-long-name', null, '1.2-3.fc41', 'package'],
      ],
    ],
    [
      'zypper',
      ['S | Repository | Name | Current | Available | Arch', 'v | repo-oss | curl | 8.6.0-1.1 | 8.7.1-1.1 | x86_64'],
      [['curl', '8.6.0-1.1', '8.7.1-1.1', 'package']],
    ],
    ['pacman', ['linux 6.12.1.arch1-1 -> 6.12.4.arch1-1'], [['linux', '6.12.1.arch1-1', '6.12.4.arch1-1', 'kernel']]],
    [
      'apk',
      ['Installed:      Available:', 'busybox-extras-1.37.0-r12   < 1.37.0-r13'],
      [['busybox-extras', '1.37.0-r12', '1.37.0-r13', 'package']],
    ],
    [
      'softwareupdate',
      ['Example 26.2-25C1\tmacOS Example 26.2\t26.2'],
      [['macOS Example 26.2', null, '26.2', 'system']],
    ],
    ['brew', ['wget (1.24.5) < 1.25.0'], [['wget', '1.24.5', '1.25.0', 'package']]],
  ])('reads the list of %s', (manager, lines, updates) => {
    const installed = ['kernel-core.x86_64 6.10.0-1.fc41', 'kernel-core.x86_64 6.11.4-301.fc41'];
    const read = packagesIn(manager, lines, installed);
    expect(read.map(({ name, current, version, kind }) => [name, current, version, kind])).toEqual(updates);
  });

  it('tells a run that goes on, ended well, failed, or was cut off, and settles its log', () => {
    const run = (...lines: string[]) =>
      readUpdates(
        ['@@begin', '@@run', 'action=install', 'started=1766000000', ...lines, '@@end', '10%\r100%', '@@end', ''].join(
          '\n',
        ),
      ).run;
    expect(run('pid=7', 'running=yes')).toMatchObject({ state: 'running', exit_code: null, log: '100%\n@@end' });
    expect(run('code=0', 'ended=1766000060')).toMatchObject({ state: 'done', ended_at: '2025-12-17T19:34:20.000Z' });
    expect(run('code=100', 'ended=1766000060')).toMatchObject({ state: 'failed', exit_code: 100 });
    expect(run('pid=7')).toMatchObject({ state: 'interrupted', ended_at: null });
  });

  it('says nothing of a list that could not be read', () => {
    expect(readUpdates('@@begin\n@@manager\ndnf\n@@end\n')).toEqual({
      manager: 'dnf',
      packages: null,
      restart_needed: null,
      run: null,
    });
  });
});

// What no other machine has: Windows Update, the registry and the scheduled tasks.
describe.runIf(process.platform === 'win32')('a Windows Server', () => {
  const powershell = (script: string) => execSync(POWERSHELL, { input: script, encoding: 'utf8' });

  it('reads this machine', { timeout: 120_000 }, () => {
    const overview = serverOverviewSchema.parse(readOverview(powershell(windowsOverview(false))));
    expect(overview).toMatchObject({
      platform: 'windows',
      system: expect.stringContaining('Windows'),
      cpus: expect.any(Number),
      memory: { total: expect.any(Number) },
      restart_needed: expect.any(Boolean),
    });
    expect(overview.disks.map((disk) => disk.mount)).toContain('C:');
    expect(overview.programs).not.toEqual([]);
  });

  it('reads the last run, and whether the user is an administrator', { timeout: 120_000 }, () => {
    expect(readUpdates(powershell(windowsUpdates(false))).run).toBeNull();
    expect(powershell(WINDOWS_ADMIN).trim()).toMatch(/^(yes|no)$/);
  });
});

describe('a command for a workload', () => {
  const shell = ServerTerminalKind.Shell;
  const logs = ServerTerminalKind.Logs;

  it('is one line that a shell can read', () => {
    const commands = [
      terminalCommand({ kind: shell, target: { kind: 'container', name: 'shop-app' } }),
      terminalCommand({ kind: shell, target: { kind: 'pod', namespace: 'shop', name: 'web-1' } }),
      terminalCommand({ kind: shell, target: { kind: 'folder', path: '/srv/my infra' } }),
      terminalCommand({ kind: logs, target: { kind: 'service', name: 'getty@tty1' } }),
      terminalCommand({ kind: logs, target: { kind: 'pod', namespace: 'shop', name: 'web-1' } }),
      actionCommand({ kind: 'service', name: 'shop-worker', action: ContainerAction.Restart }),
      actionCommand({ kind: 'pm2', id: 0, action: ContainerAction.Stop }),
      actionCommand({ kind: KubernetesKind.Deployment, namespace: 'shop', name: 'web' }),
    ];
    for (const command of commands) {
      expect(command).not.toContain('\n');
      execFileSync('sh', ['-n', '-c', command ?? '']);
      const [, inner = ''] = /^sh -c '([^']*)'$/.exec(command ?? '') ?? [];
      expect(inner).not.toBe('');
      execFileSync('sh', ['-n', '-c', inner]);
    }
    expect(terminalCommand({ kind: shell })).toBeNull();
  });

  it('takes no name that a shell would read as more than a name', () => {
    const folder = (at: string) =>
      createServerTerminalSchema.safeParse({ kind: 'shell', target: { kind: 'folder', path: at } }).success;
    expect(folder('/srv/my infra')).toBe(true);
    for (const at of ['srv', '/srv/$(id)', '/srv/`id`', '/srv/"x', "/srv/'x", '/srv/a\nb'])
      expect(folder(at)).toBe(false);
    const service = (name: string) => workloadActionSchema.safeParse({ kind: 'service', name, action: 'stop' }).success;
    expect(service('systemd-fsck@dev-sda1')).toBe(true);
    for (const name of ['-H', 'a b', 'a;b', 'a"b', '$a']) expect(service(name)).toBe(false);
  });
});

describe('a command for the container engine', () => {
  it('is one line', () => {
    expect(engineCommand('ps')).not.toContain('\n');
  });

  it.skipIf(!existsSync('/bin/csh'))('runs under csh as a login shell too', async () => {
    const { folder } = await fakeSsh();
    const env = { PATH: `${path.join(folder, 'engine')}:/usr/bin:/bin` };
    const command = engineCommand('inspect --format "{{json .Config}}" shop-db');
    expect(execFileSync('/bin/csh', ['-f', '-c', command], { env, encoding: 'utf8' })).toBe('{}');
  });
});

describe('a database in a container', () => {
  const inspected = (network: object, running = true) => `${running} ${JSON.stringify(network)}\n`;

  it('is reached at the port it publishes, else at its own address', () => {
    const published = (HostIp: string) => ({ Ports: { '5432/tcp': [{ HostIp, HostPort: '6000' }] }, IPAddress: '' });
    expect(containerAddress(inspected(published('0.0.0.0')), 5432)).toEqual({ host: '127.0.0.1', port: 6000 });
    expect(containerAddress(inspected(published('10.0.0.5')), 5432)).toEqual({ host: '10.0.0.5', port: 6000 });
    const own = { Ports: { '5432/tcp': null }, IPAddress: '', Networks: { shop: { IPAddress: '172.20.0.4' } } };
    expect(containerAddress(inspected(own), 5432)).toEqual({ host: '172.20.0.4', port: 5432 });
    expect(containerAddress(inspected({ Ports: {}, Networks: { host: { IPAddress: '' } } }), 5432)).toEqual({
      host: '127.0.0.1',
      port: 5432,
    });
    expect(containerAddress(inspected(own, false), 5432)).toBeNull();
  });

  it('is signed in to with what its image was given', () => {
    expect(loginIn('postgres', { Env: ['POSTGRES_PASSWORD=a=b'] })).toEqual({
      user: 'postgres',
      database: 'postgres',
      password: 'a=b',
    });
    expect(loginIn('mysql', { Env: ['MYSQL_ROOT_PASSWORD=root', 'MYSQL_DATABASE=shop'] })).toEqual({
      user: 'root',
      database: 'shop',
      password: 'root',
    });
    expect(loginIn('mariadb', { Env: ['MARIADB_USER=shop', 'MARIADB_PASSWORD=pw'] })).toMatchObject({
      user: 'shop',
      password: 'pw',
    });
    expect(loginIn('redis', { Cmd: ['redis-server', '--requirepass', 'pw'] }).password).toBe('pw');
    const shell = ['sh', '-c', 'redis-server --requirepass "$REDIS_PASS"'];
    expect(loginIn('redis', { Env: ['REDIS_PASS=named'], Cmd: shell }).password).toBe('named');
    expect(loginIn('redis', {}).password).toBeNull();
  });
});

// The scripted `ssh` is a shell script.
describe('a Server door', () => {
  /** What a program at the door reads until the door closes on it, and why, asked at that moment. */
  async function visit(script: string) {
    const ssh = {
      run: async () => ({ stdout: '', stderr: '', exitCode: 0, ms: 0 }),
      forward: async () => ({ child: spawn(process.execPath, ['-e', script]), cleanup: async () => {} }),
    } as unknown as Ssh;
    const door = await openDoor(ssh, { server: 's', host: '127.0.0.1', port: 5432, container: null });
    const seen = await new Promise((resolve, reject) => {
      let text = '';
      const socket = connect(door.port, '127.0.0.1');
      socket.on('data', (data) => {
        text += data;
      });
      socket.once('close', () => resolve({ text, problem: door.problem() }));
      socket.once('error', reject);
    });
    await door.close();
    return seen;
  }

  it('knows why it reached nothing before the program at it is let go', async () => {
    const script = `require('node:fs').closeSync(1);
      setTimeout(() => { console.error('channel 0: open failed: connect failed'); process.exit(255); }, 300);`;
    expect(await visit(script)).toEqual({ text: '', problem: 'Nothing answers at 127.0.0.1:5432 on the Server.' });
  });

  it('closes on the program once the database does, though ssh waits for more', async () => {
    const script = `const fs = require('node:fs');
      fs.writeSync(1, 'bye'); fs.closeSync(1);
      process.stdin.resume().once('end', () => process.exit(0));`;
    expect(await visit(script)).toEqual({ text: 'bye', problem: null });
  });
});

describe.skipIf(process.platform === 'win32')('a Server behind a scripted ssh', () => {
  const running: AgentDaemon[] = [];
  afterEach(async () => {
    for (const daemon of running.splice(0)) await daemon.stop();
  });

  async function start(password?: string, op?: string) {
    const ssh = await fakeSsh(password);
    const tester = new FakeConnectionTester();
    const daemon = await startAgentDaemon({
      op,
      modules: [
        ServersModule.forRoot({ ssh: { program: ssh.program } }),
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
        ConnectionsModule.forRoot({ tester, launchDir: '/opt/ops-console/app/launch' }),
      ],
    });
    running.push(daemon);
    const http = api(daemon);
    const add = async (body: object): Promise<Server> => {
      const added = (await http.post('/servers', { name: 'shop', address: 'shop.example.com', ...body })).body.data;
      return (await http.post(`/servers/${added.id}/trust`, { fingerprint: added.seen_fingerprint })).body.data;
    };
    const check = async (id: string): Promise<Server> => (await http.post(`/servers/${id}/checks`)).body.data;
    /** The next calls went out: `count` more than `before`. */
    const called = (before: number, count: number) =>
      until(
        async () => (await ssh.calls()).length,
        (length) => length >= before + count,
        'the calls',
      );
    return { ssh, daemon, http, tester, add, check, called };
  }

  it('signs in with a password, which only the prompt of the Server itself gets', async () => {
    const { ssh, daemon, add } = await start('pass $1 "word"');
    const server = await add({ user: 'me', auth: 'password', secret: 'pass $1 "word"' });
    expect(server).toMatchObject({ status: 'ok', secret_stored: true });
    expect((daemon.keychain as FakeKeychain).values.get(`server:${server.id}`)).toBe('pass $1 "word"');
    expect(await readdir(path.join(ssh.folder))).toContain('bastion');
    expect((await ssh.calls()).join()).not.toContain('pass $1');

    const wrong = await add({ name: 'wrong', user: 'me', auth: 'password', secret: 'other' });
    expect(wrong).toMatchObject({
      status: 'auth',
      status_detail: 'The machine refused the sign-in. Check the user, and the key or password.',
    });
  });

  it('reads again when the line drops during a check', async () => {
    const { ssh, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const before = (await ssh.calls()).length;
    await ssh.next('dropped');
    expect((await http.post(`/servers/${id}/checks`)).body.data).toMatchObject({ status: 'ok', status_detail: null });
    expect((await ssh.calls()).length).toBe(before + 2);
  });

  it('does not run an action again when the line drops, since it may have worked', async () => {
    const { ssh, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const before = (await ssh.calls()).length;
    await ssh.next('dropped');
    const answer = await http.post(`/servers/${id}/containers/shop-app/actions`, { action: 'restart' });
    expect(answer.status).toBe(502);
    expect(answer.body.error).toEqual({
      code: 'server_unreachable',
      message: 'shop: The connection dropped during the call.',
    });
    expect((await ssh.calls()).length).toBe(before + 1);
  });

  it('keeps one point a minute for the trends, and drops them with the address', async () => {
    const { daemon, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    await http.post(`/servers/${id}/checks`);
    const { db } = daemon.app.get<Store>(STORE);
    const hour = 60 * 60_000;
    // The start of an hour, so both are in the same stretch.
    const threeDaysAgo = (Math.floor(Date.now() / hour) - 3 * 24) * hour;
    const at = (after: number) => new Date(threeDaysAgo + after).toISOString();
    const old = { serverId: id, cpuPercent: 10 };
    db.insert(serverSamples)
      .values([
        { ...old, at: at(0) },
        { ...old, at: at(1), cpuPercent: 30 },
      ])
      .run();
    const history = async (range = '') =>
      (await http.get(`/servers/${id}/history${range}`)).body.data as ServerSample[];
    const today = await history();
    expect(today.length).toBeLessThanOrEqual(2);
    expect(today[0]).toMatchObject({ cpu_percent: 50, memory_percent: 25, disk_percent: 40, load: 0.52, sent: 250 });
    expect((await history('?range=7d'))[0]).toMatchObject({ cpu_percent: 20, load: null });
    expect((await http.get(`/servers/${id}/history?range=2y`)).status).toBe(400);
    await http.patch(`/servers/${id}`, { port: 2222 });
    expect(await history('?range=30d')).toEqual([]);
  });

  it('reads the workloads, and gives the words of a program that refused', async () => {
    const { ssh, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    expect((await http.get(`/servers/${id}/workloads`)).body.data).toMatchObject({ pm2: [{ name: 'api' }] });
    await writeProgram(path.join(ssh.folder, 'engine/kubectl'), '#!/bin/sh\necho "no such $5" >&2; exit 1\n');
    const action = { kind: 'deployment', namespace: 'shop', name: 'web' };
    const refused = await http.post(`/servers/${id}/workloads/actions`, action);
    expect(refused.status).toBe(502);
    expect(refused.body.error).toEqual({ code: 'command_failed', message: 'shop: no such deployment/web' });
    await writeProgram(
      path.join(ssh.folder, 'engine/kubectl'),
      '#!/bin/sh\necho "sudo: a password is required" >&2; exit 1\n',
    );
    const asked = await http.post(`/servers/${id}/workloads/actions`, action);
    expect(asked.body.error.message).toContain('Save it as the administrator password');
    await ssh.next('denied');
    expect((await http.get(`/servers/${id}/workloads`)).status).toBeGreaterThanOrEqual(400);
  });

  it('answers sudo with the administrator password, wherever a command asks', async () => {
    const { ssh, daemon, http, add } = await start();
    const password = `pa'ss $HOME "x"`;
    await writeFile(path.join(ssh.folder, 'engine/sudo-password'), password);
    const { id } = await add({ auth: 'agent', admin_password: 'wrong' });
    const admin = async () => (await http.get(`/servers/${id}/admin`)).body.data;
    expect(await admin()).toEqual({ kind: 'none', detail: expect.stringContaining('did not take the password') });
    const saved = await http.patch(`/servers/${id}`, { admin_password: password });
    expect(saved.body.data).toMatchObject({ admin_password_stored: true, status: 'ok' });
    expect(JSON.stringify(saved.body)).not.toContain('ss $HOME');
    expect(await admin()).toEqual({ kind: 'password', detail: null });

    const run = (command: string) => daemon.app.get(ServersService).run(id, { command, admin: true });
    expect(await run('sudo -n echo one; sudo echo "$SUDO_ASKPASS"; exit 3')).toMatchObject({ exitCode: 3 });
    const { stdout } = await run('echo "$SUDO_ASKPASS"; sudo echo done');
    expect(stdout).toContain('done');
    expect(existsSync(path.dirname(stdout.split('\n')[0] ?? ''))).toBe(false);
    expect((await ssh.calls()).join()).not.toContain('ss $HOME');

    const { values } = daemon.keychain as FakeKeychain;
    expect(values.get(`server-sudo:${id}`)).toBe(password);
    await http.patch(`/servers/${id}`, { admin_password: null });
    expect(values.has(`server-sudo:${id}`)).toBe(false);
    expect(await admin()).toEqual({ kind: 'none', detail: expect.stringContaining('sudo asks for a password') });
    await http.patch(`/servers/${id}`, { admin_password: password });
    await http.delete(`/servers/${id}`);
    expect(values.has(`server-sudo:${id}`)).toBe(false);
  });

  it('restarts the machine, and says so until it is up again', { timeout: 30_000 }, async () => {
    const { ssh, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const answer = await http.post(`/servers/${id}/restart`);
    expect(answer.body.data).toMatchObject({ restarting_since: expect.any(String) });
    expect(await readFile(path.join(ssh.folder, 'engine/restarts'), 'utf8')).toMatch(/reboot|shutdown -r now/);
    await writeFile(path.join(ssh.folder, 'overview'), LINUX_OVERVIEW.replace('@@uptime\n93784.21', '@@uptime\n1.50'));
    const back = await until(
      async () => (await http.get('/servers')).body.data as Server[],
      ([one]) => one?.restarting_since === null,
      'the machine to be up again',
      15_000,
    );
    expect(back[0]).toMatchObject({ status: 'ok' });
  });

  it('does not say it restarts when sudo refused', async () => {
    const { ssh, http, add } = await start();
    await writeFile(path.join(ssh.folder, 'engine/sudo-password'), 'pw');
    const { id } = await add({ auth: 'agent' });
    const answer = await http.post(`/servers/${id}/restart`);
    expect(answer.body.error).toMatchObject({ code: 'command_failed', message: expect.stringContaining('sudo asks') });
    expect((await http.get('/servers')).body.data).toMatchObject([{ restarting_since: null }]);
  });

  it('lists the updates, installs them on the machine and keeps the log there', async () => {
    const { http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const updates = async () => (await http.get(`/servers/${id}/updates`)).body.data as ServerUpdates;
    expect(await updates()).toMatchObject({
      manager: 'apt',
      packages: [{ name: 'openssl', current: '3.0.13', version: '3.0.14', kind: 'package' }],
      run: null,
    });
    expect((await http.post(`/servers/${id}/updates`, { action: 'install' })).status).toBeLessThan(300);
    const run = await until(
      async () => (await http.get(`/servers/${id}/updates/run`)).body.data as ServerUpdates['run'],
      (one) => one?.state !== 'running',
      'the install',
    );
    expect(run).toMatchObject({ action: 'install', state: 'done', exit_code: 0, log: 'Unpacking openssl' });
    expect((await updates()).packages).toEqual([]);
    expect((await http.get('/servers')).body.data).toMatchObject([{ overview: { updates: 0 } }]);
  });

  it('counts waiting updates once an hour, and keeps the number between', async () => {
    const { http, add } = await start();
    const { id, overview } = await add({ auth: 'agent' });
    expect(overview).toMatchObject({ updates: 2, updates_at: expect.any(String) });
    const again = (await http.post(`/servers/${id}/checks`)).body.data as Server;
    expect(again.overview).toMatchObject({ updates: 2, updates_at: overview?.updates_at });
  });

  it('keeps the count of the Updates tab over a check that started before it', async () => {
    const { ssh, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const before = (await ssh.calls()).length;
    await ssh.next('held');
    const check = http.post(`/servers/${id}/checks`).then((answer) => answer.body.data as Server);
    await until(ssh.calls, (calls) => calls.length > before, 'the check');
    await http.get(`/servers/${id}/updates`);
    await ssh.release();
    expect((await check).overview).toMatchObject({ updates: 1 });
  });

  it('signs in with a Secret reference, and keeps only the reference', async () => {
    const op = fakeProgram(path.resolve(import.meta.dirname, 'fakes/op.mjs'));
    const { daemon, add } = await start('s3cr3t-pass-1', op);
    const server = await add({ user: 'me', auth: 'password', secret: 'op://Dev/db/password' });
    expect(server).toMatchObject({ status: 'ok', secret_stored: true });
    const { values } = daemon.keychain as FakeKeychain;
    expect(values.get(`server:${server.id}`)).toBe('op://Dev/db/password');
    expect(JSON.stringify([...values])).not.toContain('s3cr3t-pass-1');
  });

  it('forgets the fingerprint with the address or port, and keeps it with the user', async () => {
    const { http, add } = await start();
    const server = await add({ auth: 'agent' });
    const change = async (body: object): Promise<Server> => (await http.patch(`/servers/${server.id}`, body)).body.data;
    expect(await change({ user: 'other' })).toMatchObject({ status: 'ok', fingerprint: server.fingerprint });
    expect(await change({ port: 2222 })).toMatchObject({
      status: 'auth',
      fingerprint: null,
      seen_fingerprint: server.fingerprint,
      overview: null,
    });
  });

  it('shares one call between two checks at once', async () => {
    const { ssh, add, check, called } = await start();
    const { id } = await add({ auth: 'agent' });
    const before = (await ssh.calls()).length;
    await ssh.next('held');
    const first = check(id);
    await called(before, 1);
    const second = check(id);
    await ssh.release();
    expect([(await first).status, (await second).status]).toEqual(['ok', 'ok']);
    expect((await ssh.calls()).length).toBe(before + 1);
  });

  it('leaves out what a check under way finds when the sign-in changes meanwhile', async () => {
    const { ssh, http, add, check, called } = await start();
    const { id } = await add({ auth: 'agent' });
    const before = (await ssh.calls()).length;
    await ssh.next('held-denied');
    const old = check(id);
    await called(before, 1);
    const changed = await http.patch(`/servers/${id}`, { user: 'other' });
    expect(changed.body.data).toMatchObject({ status: 'ok', user: 'other' });
    await ssh.release();
    expect(await old).toMatchObject({ status: 'ok', status_detail: null });
  });

  it('keeps a character that arrives in two halves', async () => {
    const { daemon, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const command = "printf '\\303'; sleep 0.3; printf '\\251'";
    expect((await daemon.app.get(ServersService).run(id, { command })).stdout).toBe('é');
  });

  it('ends its terminals when it moves or is deleted', async () => {
    const { daemon, http, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const open = () => daemon.app.get(ServerTerminalsService).list(id);
    const shell = () => http.post(`/servers/${id}/terminals`, { kind: 'shell' });
    expect((await shell()).status).toBe(201);
    expect(open()).toMatchObject([{ running: true }]);
    await http.patch(`/servers/${id}`, { name: 'renamed' });
    expect(open()).toHaveLength(1);
    const { seen_fingerprint } = (await http.patch(`/servers/${id}`, { port: 2222 })).body.data;
    expect(open()).toEqual([]);

    await http.post(`/servers/${id}/trust`, { fingerprint: seen_fingerprint });
    expect((await shell()).status).toBe(201);
    expect((await http.delete(`/servers/${id}`)).status).toBe(204);
    expect(open()).toEqual([]);
  });

  it('shows a new fingerprint that a terminal met', async () => {
    const { ssh, http, add } = await start();
    const { id, fingerprint } = await add({ auth: 'agent' });
    await ssh.next('changed', 'changed');
    await http.post(`/servers/${id}/terminals`, { kind: 'shell' });
    const [server] = await until(
      async () => (await http.get('/servers')).body.data as Server[],
      ([one]) => one?.status === 'auth',
      'the check after the terminal',
    );
    expect(server?.status_detail).toContain(`You trusted ${fingerprint}, and it shows `);
  });

  it('refuses a type that has no host and port, one nothing reaches, and a certificate check', async () => {
    const { http, tester, add } = await start();
    const { id } = await add({ auth: 'agent' });
    const refused = async (type: string, config: object) => {
      const answer = await http.post(`/servers/${id}/connections`, { type, name: 'db', config, secret: 'pw' });
      expect(answer.status).toBe(400);
      return answer.body.error.message;
    };
    expect(await refused('mongodb', { database: 'orders' })).toContain(
      'mongodb cannot go through a Server: its address is not a host and port',
    );
    expect(await refused('presto', { host: '127.0.0.1', port: 8080, user: 'me' })).toContain(
      'presto cannot go through a Server: the console has no MCP Server that reaches it',
    );
    expect(await refused('postgres', { user: 'a', database: 'b', tls: 'verify-full' })).toContain(
      'verify-full checks the host name',
    );
    expect(tester.runs).toEqual([]);
  });

  it('stores no Connection whose check failed', async () => {
    const { http, daemon, tester, add } = await start();
    const { id } = await add({ auth: 'agent' });
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'password refused' };
    const body = { type: 'postgres', name: 'pg-shop', config: { user: 'a', database: 'b' }, secret: 'pw-kept-out' };
    const answer = await http.post(`/servers/${id}/connections`, body);
    expect(answer.status).toBe(502);
    expect(answer.body.error).toEqual({ code: 'upstream_failed', message: 'the check failed: password refused' });
    expect((await http.get('/connections')).body.data).toEqual([]);
    expect([...(daemon.keychain as FakeKeychain).values.values()]).not.toContain('pw-kept-out');
  });
});
