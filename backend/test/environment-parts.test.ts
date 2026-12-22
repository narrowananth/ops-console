import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AccessMode,
  DelegatedTaskState,
  lowerAccess,
  MachineKind,
  type Message,
  remoteOpenTargets,
  SessionState,
} from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { StaleWhileRevalidate } from '../src/common/stale-while-revalidate';
import { taskStateOf } from '../src/environments/delegated-tasks';
import { accessLimitOf, messageText } from '../src/environments/environment-host';
import { guestFileName, sniffImage } from '../src/environments/guest-links';
import { parseWslList } from '../src/environments/link-transports';
import { parsePairingLink } from '../src/environments/linked-environments';
import { detectedLabelOf, type MachineFacts, machineKindOf } from '../src/environments/machine-facts';
import { freeBranch, handoffConversation } from '../src/environments/machine-handoff';
import { LaunchFailed, launchScript, parseLaunch } from '../src/environments/remote-launch';
import { SshAskpass } from '../src/environments/ssh-askpass';
import { sshConfigHosts } from '../src/environments/ssh-config';
import { tempDir } from './helpers';

const run = promisify(execFile);

const facts = (over: Partial<MachineFacts>): MachineFacts => ({
  platform: 'linux',
  computerName: null,
  hostname: 'box',
  procVersion: null,
  container: false,
  vendor: null,
  product: null,
  chassis: null,
  battery: false,
  hypervisor: false,
  headless: false,
  ...over,
});

describe('Machine kind and Environment label', () => {
  it('reads the most specific kind first', () => {
    expect(machineKindOf(facts({ procVersion: 'Linux 5.15 microsoft-standard-WSL2' }))).toBe(MachineKind.Wsl);
    expect(machineKindOf(facts({ container: true, vendor: 'Amazon EC2' }))).toBe(MachineKind.Container);
    expect(machineKindOf(facts({ vendor: 'Amazon EC2', product: 'm5.large' }))).toBe(MachineKind.Cloud);
    expect(machineKindOf(facts({ vendor: 'QEMU' }))).toBe(MachineKind.VirtualMachine);
    expect(machineKindOf(facts({ platform: 'darwin', hypervisor: true }))).toBe(MachineKind.VirtualMachine);
    expect(machineKindOf(facts({ battery: true }))).toBe(MachineKind.Laptop);
    expect(machineKindOf(facts({ platform: 'darwin', product: 'MacBookPro18,1' }))).toBe(MachineKind.Laptop);
    expect(machineKindOf(facts({ chassis: 17 }))).toBe(MachineKind.Server);
    expect(machineKindOf(facts({ headless: true }))).toBe(MachineKind.Server);
    expect(machineKindOf(facts({ platform: 'darwin', product: 'Mac14,13' }))).toBe(MachineKind.Desktop);
  });

  it('names the machine by its computer name, else its host name', () => {
    expect(detectedLabelOf(facts({ computerName: "Ada's MacBook" }))).toBe("Ada's MacBook");
    expect(detectedLabelOf(facts({ hostname: 'devbox.local' }))).toBe('devbox');
    expect(detectedLabelOf(facts({ hostname: '' }))).toBe('This machine');
  });
});

describe('stale-while-revalidate', () => {
  it('waits only for the first read and refreshes a stale value in the background', async () => {
    let now = 0;
    let reads = 0;
    const cache = new StaleWhileRevalidate(
      async () => ++reads,
      100,
      0,
      () => now,
    );
    expect(cache.peek()).toBe(0);
    expect(await cache.get()).toBe(1);
    now = 50;
    expect(await cache.get()).toBe(1);
    now = 200;
    expect(await cache.get()).toBe(1);
    await cache.refresh();
    expect(cache.peek()).toBe(2);
  });

  it('keeps the last value when a read fails', async () => {
    let fail = false;
    const cache = new StaleWhileRevalidate(
      async () => {
        if (fail) throw new Error('down');
        return 'up';
      },
      0,
      'none',
    );
    expect(await cache.get()).toBe('up');
    fail = true;
    expect(await cache.refresh()).toBe('up');
  });
});

describe('~/.ssh/config hosts', () => {
  it('lists named hosts with their first HostName, User and Port, following Include', async () => {
    const home = await tempDir();
    await mkdir(path.join(home, '.ssh', 'config.d'), { recursive: true });
    await writeFile(
      path.join(home, '.ssh', 'config'),
      [
        'Include config.d/*',
        'Include config',
        'Host devbox build',
        '  HostName devbox.example.com',
        '  User ada',
        '  Port 2222',
        'Host *.example.com !bad',
        '  User nobody',
        'Match host other',
        '  User skipped',
      ].join('\n'),
    );
    await writeFile(
      path.join(home, '.ssh', 'config.d', 'work'),
      'Host gpu\n  HostName=gpu.example.com\nHost devbox\n  User first\n',
    );
    const hosts = await sshConfigHosts({ home });
    expect(hosts).toEqual([
      { alias: 'build', hostname: 'devbox.example.com', user: 'ada', port: 2222 },
      { alias: 'devbox', hostname: 'devbox.example.com', user: 'first', port: 2222 },
      { alias: 'gpu', hostname: 'gpu.example.com', user: null, port: null },
    ]);
  });

  it('is empty without a config', async () => {
    expect(await sshConfigHosts({ home: await tempDir() })).toEqual([]);
  });
});

describe('pairing links', () => {
  it('splits the address and the code', () => {
    expect(parsePairingLink('https://devbox.example.com/pair#code=abc123')).toEqual({
      url: 'https://devbox.example.com',
      code: 'abc123',
    });
    expect(parsePairingLink('http://10.0.0.2:4546', 'xyz')).toEqual({ url: 'http://10.0.0.2:4546', code: 'xyz' });
  });

  it('refuses a link with no code or another scheme', () => {
    expect(() => parsePairingLink('https://devbox.example.com/pair')).toThrow(/no code/);
    expect(() => parsePairingLink('ftp://devbox.example.com/#code=a')).toThrow(/http/);
    expect(() => parsePairingLink('not a link')).toThrow(/not a pairing link/);
  });
});

describe('WSL distributions', () => {
  it('reads the UTF-16 list and marks the default', () => {
    const output = Buffer.from(
      'Windows Subsystem for Linux Distributions:\r\nUbuntu-22.04 (Default)\r\ndocker-desktop\r\nbad name\r\n',
      'utf16le',
    );
    expect(parseWslList(output)).toEqual([
      { name: 'Ubuntu-22.04', default: true },
      { name: 'docker-desktop', default: false },
    ]);
  });
});

// The script runs in the linked machine's POSIX sh; Windows has none to run it in.
describe.skipIf(process.platform === 'win32')('the launch script', () => {
  it('hands over to an installed ops-console', async () => {
    const home = await tempDir();
    const bin = path.join(home, '.ops-console', 'current', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(
      path.join(bin, 'ops-console'),
      `#!/bin/sh\necho "args: $*" >&2\necho 'OPS_CONSOLE_LAUNCH {"port":4545,"token":"t0k","version":"9.9.9"}'\n`,
      { mode: 0o755 },
    );
    const script = launchScript({ version: '9.9.9', install: false });
    const { stdout, stderr } = await runScript(script, home);
    expect(stderr).toContain('args: __ssh-helper launch');
    expect(parseLaunch(stdout)).toEqual({ port: 4545, token: 't0k', version: '9.9.9' });
  });

  it('says it is missing when install is off', async () => {
    const { stdout } = await runScript(launchScript({ version: '1.0.0', install: false }), await tempDir());
    const error = (() => {
      try {
        parseLaunch(stdout);
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(LaunchFailed);
    expect((error as LaunchFailed).final).toBe(true);
    expect((error as Error).message).toMatch(/not installed there/);
  });

  it('refuses output with no marker or a bad one', () => {
    expect(() => parseLaunch('hello')).toThrow(/no answer/);
    expect(() => parseLaunch('OPS_CONSOLE_LAUNCH {bad')).toThrow(/unreadable/);
    const updating = (() => {
      try {
        parseLaunch('OPS_CONSOLE_LAUNCH {"error":"updating"}');
      } catch (caught) {
        return caught as LaunchFailed;
      }
    })();
    expect(updating?.final).toBe(false);
  });
});

async function runScript(script: string, home: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile('sh', ['-s'], { env: { HOME: home, PATH: '/usr/bin:/bin' } }, (error, stdout, stderr) =>
      error ? reject(error) : resolve({ stdout, stderr }),
    );
    child.stdin?.end(script);
  });
}

describe('SSH askpass', () => {
  it.skipIf(process.platform === 'win32')('hands the prompt to the console and prints its answer', async () => {
    const askpass = new SshAskpass(await tempDir());
    const prompts: string[] = [];
    const session = await askpass.open((prompt) => {
      prompts.push(prompt.text);
      prompt.answer('s3cret');
    });
    const { stdout } = await run(session.env.SSH_ASKPASS ?? '', ["ada@devbox's password:"], {
      env: { ...process.env, ...session.env },
    });
    session.close();
    expect(prompts).toEqual(["ada@devbox's password:"]);
    expect(stdout).toBe('s3cret\n');
  });

  it.skipIf(process.platform === 'win32')('fails the prompt on Cancel', async () => {
    const askpass = new SshAskpass(await tempDir());
    const session = await askpass.open((prompt) => prompt.answer(null));
    await expect(
      run(session.env.SSH_ASKPASS ?? '', ['Passphrase:'], { env: { ...process.env, ...session.env } }),
    ).rejects.toThrow();
    session.close();
  });
});

describe('remote open targets', () => {
  it('links a folder over SSH and WSL for VS Code and its kin', () => {
    const ssh = remoteOpenTargets({ kind: 'ssh', host: 'devbox', user: 'ada' }, '/home/ada/my repo');
    expect(ssh[0]).toEqual({
      editor: 'vscode',
      label: 'VS Code',
      url: 'vscode://vscode-remote/ssh-remote+ada%40devbox/home/ada/my%20repo',
    });
    expect(ssh.map((one) => one.editor)).toEqual(['vscode', 'cursor', 'windsurf']);
    expect(remoteOpenTargets({ kind: 'wsl', distro: 'Ubuntu' }, '/srv/app')[1]?.url).toBe(
      'cursor://vscode-remote/wsl+Ubuntu/srv/app',
    );
    expect(remoteOpenTargets({ kind: 'wsl', distro: 'Ubuntu' }, 'C:\\repo')).toEqual([]);
  });

  it('keeps the lower Access mode', () => {
    expect(lowerAccess(AccessMode.Full, AccessMode.AcceptEdits)).toBe(AccessMode.AcceptEdits);
    expect(lowerAccess(AccessMode.Supervised, AccessMode.Auto)).toBe(AccessMode.Supervised);
  });
});

const message = (role: 'user' | 'agent', text: string): Message => ({
  id: text.slice(0, 8),
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: '2026-12-22T00:00:00.000Z',
});

describe('forwarded calls', () => {
  it('runs a call with no or a bad limit header at Supervised', () => {
    expect(accessLimitOf(undefined)).toBe(AccessMode.Supervised);
    expect(accessLimitOf('root')).toBe(AccessMode.Supervised);
    expect(accessLimitOf([AccessMode.Auto])).toBe(AccessMode.Auto);
  });

  it('reads a message as its text', () => {
    expect(messageText(message('agent', ' done '))).toBe('done');
  });

  it('maps a Session state to a Delegated task state', () => {
    expect(taskStateOf(SessionState.Working)).toBe(DelegatedTaskState.Working);
    expect(taskStateOf(SessionState.WaitingApproval)).toBe(DelegatedTaskState.Waiting);
    expect(taskStateOf(SessionState.Failed)).toBe(DelegatedTaskState.Failed);
    expect(taskStateOf(SessionState.Idle)).toBe(DelegatedTaskState.Done);
  });
});

describe('Machine handoff', () => {
  it('carries the conversation, newest turns kept when it is long', () => {
    const short = handoffConversation([message('user', 'fix it'), message('agent', 'fixed')]);
    expect(short).toBe('Operator: fix it\n\nAgent: fixed');
    const long = handoffConversation([
      message('user', 'a'.repeat(30_000)),
      message('agent', 'b'.repeat(30_000)),
      message('user', 'last'),
    ]);
    expect(long.startsWith('(1 earlier turns left out)')).toBe(true);
    expect(long.endsWith('Operator: last')).toBe(true);
  });

  it('lands on a free branch name', async () => {
    const dir = await tempDir();
    await run('git', ['init', '--quiet', '-b', 'main', dir]);
    await run('git', [
      '-C',
      dir,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      'x',
    ]);
    expect(await freeBranch(dir, 'feature')).toBe('feature');
    expect(await freeBranch(dir, 'main')).toBe('main-moved-2');
  });
});

describe('guest attachments', () => {
  const bytes = (...b: number[]) => Uint8Array.from([...b, ...new Array(16).fill(0)]);

  it('reads an image type from its first bytes only', () => {
    expect(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffImage(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61))).toBe('image/gif');
    expect(sniffImage(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))).toBe('image/webp');
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45))).toBeNull();
  });

  it('keeps a file name and refuses paths to other machines or links', () => {
    expect(guestFileName('shot.png')).toBe('shot.png');
    expect(guestFileName('C:\\Users\\me\\shot.png')).toBe('shot.png');
    expect(guestFileName('../../etc/shot.png')).toBe('shot.png');
    expect(() => guestFileName('\\\\server\\share\\a.png')).toThrow();
    expect(() => guestFileName('//server/share/a.png')).toThrow();
    expect(() => guestFileName('https://example.com/a.png')).toThrow();
    expect(() => guestFileName('..')).toThrow();
  });
});
