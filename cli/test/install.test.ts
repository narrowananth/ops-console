import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fakeAdminDaemon } from './admin-daemon';
import { install, type Machine, machine, makeRelease, opsConsole, REPO, run } from './helpers';
import { serve } from './release-server';

let release100: string;
let release110: string;
let release120: string;

beforeAll(async () => {
  if (process.platform === 'win32') return;
  [release100, release110, release120] = await Promise.all([
    makeRelease('1.0.0'),
    makeRelease('1.1.0'),
    makeRelease('1.2.0'),
  ]);
});

/** The install by somebody whose shell is `shell`, with its output on a terminal through `script`, which runs $SHELL. */
function installOnTerminal(m: Machine, shell: string, env: NodeJS.ProcessEnv = {}): Promise<string> {
  const command = `env SHELL=/bin/${shell} sh '${path.join(REPO, 'install.sh')}'`;
  const pipeline =
    process.platform === 'darwin' ? `script -q /dev/null ${command} </dev/null` : `script -qec "${command}" /dev/null`;
  return run('sh', ['-c', pipeline], { ...m.env, ...env }).then((result) => {
    expect(result.code).toBe(0);
    return result.stdout.replaceAll('\r', '');
  });
}

const fileUrl = (dir: string) => ({ OPS_CONSOLE_RELEASE_URL: `file://${dir}` });

// install.sh runs under sh; Windows installs through install.ps1.
describe.skipIf(process.platform === 'win32')('install.sh', () => {
  it('installs a checked release under the home folder and links the command', async () => {
    const m = await machine(release100, 0);
    const result = await install(m);

    expect(result.code).toBe(0);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
    expect(await readlink(path.join(m.home, '.local/bin/ops-console'))).toBe(
      path.join(m.installDir, 'current/bin/ops-console'),
    );
    // Nobody reads this install's output, so no shell profile changes; what it prints runs as printed.
    expect(result.stdout).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(result.stdout).toContain('Run: ~/.local/bin/ops-console start && ~/.local/bin/ops-console open');
    expect(await readdir(m.home)).not.toContain('.zshrc');
    expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.0.0');
  });

  it('says nothing about PATH when ~/.local/bin is already on it', async () => {
    const m = await machine(release100, 0);
    const result = await install(m, { PATH: `${path.join(m.home, '.local/bin')}:${m.env.PATH}` });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('export PATH');
    expect(result.stdout).toContain('Run: ops-console start && ops-console open');
  });

  // The line and its mark are the ones the desktop app's Add to PATH writes (desktop/src/cli-command.ts).
  it.each([
    ['zsh', 'Darwin', '.zshrc', 'export PATH="$PATH:$HOME/.local/bin"'],
    ['bash', 'Linux', '.bashrc', 'export PATH="$PATH:$HOME/.local/bin"'],
    ['fish', 'Linux', '.config/fish/config.fish', 'fish_add_path --append --path $HOME/.local/bin'],
  ])('in a terminal puts ~/.local/bin on the PATH of new %s shells on %s, once', async (shell, os, file, line) => {
    const linux = os === 'Linux';
    const m = await machine(linux ? await makeRelease('1.0.0', 'arm64', 'linux') : release100, 0);
    const profile = path.join(m.home, file);
    const env = { FAKE_UNAME_S: os };
    // The first install is made without a terminal: in one it would start the console.
    await install(m, env);
    if (file === '.bashrc') await writeFile(profile, 'alias ll="ls -l"');

    const first = await installOnTerminal(m, shell, env);
    expect(first).toContain(`Added ${path.join(m.home, '.local/bin')} to your PATH in ${profile}`);
    expect(first).toContain('Open a new terminal to use ops-console by its name.');
    expect(first).toContain('Run: ~/.local/bin/ops-console start && ~/.local/bin/ops-console open');
    const written = `\n# Added by Ops Console\n${line}\n`;
    expect(await readFile(profile, 'utf8')).toBe(file === '.bashrc' ? `alias ll="ls -l"${written}` : written);

    const again = await installOnTerminal(m, shell, env);
    expect(again).not.toContain('Added ');
    expect(again).toContain('Open a new terminal to use ops-console by its name.');
    expect((await readFile(profile, 'utf8')).split(line)).toHaveLength(2);
  });

  it.each([
    ['a shell it does not know', 'tcsh', 0o644],
    ['a shell profile it cannot write', 'zsh', 0o444],
  ])('in a terminal prints the line to add for %s', async (_, shell, mode) => {
    const m = await machine(release100, 0);
    const profile = path.join(m.home, '.zshrc');
    await writeFile(profile, '# mine\n');
    await chmod(profile, mode);
    await install(m);
    const printed = await installOnTerminal(m, shell);
    expect(printed).toContain('Add this line to your shell profile:');
    expect(printed).not.toContain('Added ');
    expect(await readFile(profile, 'utf8')).toBe('# mine\n');
  });

  it('makes no link and prints no PATH hint when OPS_CONSOLE_NO_LINK is set, and leaves an existing link alone', async () => {
    const m = await machine(release100, 0);
    const link = path.join(m.home, '.local/bin/ops-console');
    const result = await install(m, { OPS_CONSOLE_NO_LINK: '1' });

    expect(result.code).toBe(0);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
    await expect(readlink(link)).rejects.toThrow();
    expect(result.stdout).not.toContain('export PATH');

    await install(m);
    const target = await readlink(link);
    await install(m, { OPS_CONSOLE_NO_LINK: '1', ...fileUrl(release110) });
    expect(await readlink(link)).toBe(target);
  });

  it('installs the x64 tarball on an Intel Mac', async () => {
    const intel = await makeRelease('1.0.0', 'x64');
    const m = await machine(intel, 0);
    const result = await install(m, { FAKE_UNAME_M: 'x86_64' });
    expect(result.code).toBe(0);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
  });

  it('installs the arm64 tarball from a shell running under Rosetta', async () => {
    const m = await machine(release100, 0);
    const result = await install(m, { FAKE_UNAME_M: 'x86_64', FAKE_SYSCTL_TRANSLATED: '1' });
    expect(result.code).toBe(0);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
  });

  it.each([
    ['resumes a download whose connection drops', 'drops', /^bytes=[1-9]\d*-$/],
    ['starts over when the server cannot resume', 'drops, no resume', undefined],
    ['tries again after a server error', 'errors once', undefined],
  ] as const)('%s', async (_, trouble, lastRange) => {
    const m = await machine(release100, 0);
    const server = await serve(release100, trouble);
    try {
      const result = await install(m, server.env);
      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/Downloading ops-console-darwin-arm64\.tar\.gz \(\d+ MB\)/);
      expect(result.stderr).toContain('trying again from');
      if (lastRange) expect(server.ranges.at(-1)).toMatch(lastRange);
      else expect(server.ranges.at(-1)).toBeUndefined();
      expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.0.0');
    } finally {
      server.close();
    }
  });

  it('gives up on a download that keeps standing still, and leaves nothing behind', async () => {
    const m = await machine(release100, 0);
    const server = await serve(release100, 'stalls');
    try {
      const result = await install(m, { ...server.env, OPS_CONSOLE_STALL_SECONDS: '1' });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('the connection stalled');
      expect(result.stderr).toContain('nothing was installed');
      expect(server.ranges).toHaveLength(5);
      expect(await readdir(m.installDir)).toEqual(['versions']);
    } finally {
      server.close();
    }
  }, 60_000);

  it('asks once for a file the release does not have', async () => {
    const m = await machine(release100, 0);
    const server = await serve(release100, 'missing');
    try {
      const result = await install(m, server.env);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('the server answered 404');
      expect(server.ranges).toHaveLength(1);
    } finally {
      server.close();
    }
  });

  it('installs from a folder that no longer exists', async () => {
    const m = await machine(release100, 0);
    const gone = await mkdtemp(path.join(tmpdir(), 'gone-'));
    const child = spawn('sh', ['-c', 'rmdir "$PWD" && . "$0"', path.join(REPO, 'install.sh')], {
      env: m.env,
      cwd: gone,
      detached: true,
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    expect(await new Promise((resolve) => child.on('exit', resolve))).toBe(0);
    expect(stderr).toBe('');
    await rm(gone, { recursive: true, force: true });
  });

  it('refuses a tarball whose checksum does not match, and leaves current alone', async () => {
    const m = await machine(release100, 0);
    await install(m);
    const tampered = await makeRelease('1.1.0');
    await writeFile(path.join(tampered, 'checksums.txt'), `${'0'.repeat(64)}  ops-console-darwin-arm64.tar.gz\n`);

    const result = await install(m, fileUrl(tampered));

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/checksum mismatch/);
    expect(await readdir(path.join(m.installDir, 'versions'))).toEqual(['1.0.0']);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
  });

  it('refuses a release with no checksum for the tarball', async () => {
    const m = await machine(release100, 0);
    await install(m);
    const unsigned = await makeRelease('1.1.0');
    await writeFile(path.join(unsigned, 'checksums.txt'), '');

    const result = await install(m, fileUrl(unsigned));

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/no entry/);
    expect(await readdir(path.join(m.installDir, 'versions'))).toEqual(['1.0.0']);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
  });

  it.each([
    ['x86_64', 'x64'],
    ['aarch64', 'arm64'],
  ])('installs the linux-%s build on Linux %s', async (cpu, arch) => {
    const linux = await makeRelease('1.0.0', arch as 'x64' | 'arm64', 'linux');
    const m = await machine(linux, 0);
    const result = await install(m, { FAKE_UNAME_S: 'Linux', FAKE_UNAME_M: cpu });

    expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`Downloading ops-console-linux-${arch}.tar.gz`);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.0.0');
    expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.0.0');
  });

  it('refuses Linux with musl libc, naming it', async () => {
    const linux = await makeRelease('1.0.0', 'x64', 'linux');
    const m = await machine(linux, 0);
    const result = await install(m, { FAKE_UNAME_S: 'Linux', FAKE_UNAME_M: 'x86_64', FAKE_LDD_MUSL: '1' });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('musl');
    await expect(readdir(path.join(m.installDir, 'versions'))).rejects.toThrow(/ENOENT/);
  });

  it('refuses a Mac older than macOS 13.5, naming its version', async () => {
    const m = await machine(release100, 0);
    const result = await install(m, { FAKE_SW_VERS: '13.4.1' });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('13.4.1');
  });

  it.each([
    ['Linux', 'riscv64'],
    ['Linux', 'armv7l'],
    ['FreeBSD', 'amd64'],
    ['Darwin', 'i386'],
  ])('refuses %s %s, naming the platform', async (os, cpu) => {
    const m = await machine(release100, 0);
    const result = await install(m, { FAKE_UNAME_S: os, FAKE_UNAME_M: cpu });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`${os} ${cpu}`);
  });

  it.each([
    ['', {}],
    [' in CI', { CI: 'true' }],
  ])(
    'leaves Administrator access waiting on a first install with no terminal%s, and says start asks',
    async (_, env) => {
      const m = await machine(release100, 0);
      const result = await install(m, env);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Administrator access waits for your sudo password');
      expect(result.stdout).toContain('the first ~/.local/bin/ops-console start in a terminal asks for it');
    },
  );

  it('turns Administrator access off with OPS_CONSOLE_NO_ADMIN, through ops-console admin off', async () => {
    const m = await machine(release100, 0);
    const daemon = await fakeAdminDaemon('waiting_for_password');
    try {
      const result = await install(m, { OPS_CONSOLE_NO_ADMIN: '1', OPS_CONSOLE_DATA_DIR: daemon.dataDir });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Administrator access is off, as OPS_CONSOLE_NO_ADMIN asked');
      expect(daemon.state).toMatchObject({ state: 'off', puts: [false] });
    } finally {
      await daemon.close();
    }
  });

  it('says nothing of Administrator access when it updates an install', async () => {
    const m = await machine(release100, 0);
    await install(m);
    const result = await install(m, fileUrl(release110));
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('Administrator access');
  });

  it('keeps the previous version when the current one is installed again', async () => {
    const m = await machine(release100, 0);
    await install(m);
    await install(m, fileUrl(release110));
    await install(m, fileUrl(release110));

    expect((await readdir(path.join(m.installDir, 'versions'))).sort()).toEqual(['1.0.0', '1.1.0']);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.1.0');
  });

  it('keeps the current and previous versions and removes older ones', async () => {
    const m = await machine(release100, 0);
    await install(m);
    await install(m, fileUrl(release110));
    await install(m, fileUrl(release120));

    expect((await readdir(path.join(m.installDir, 'versions'))).sort()).toEqual(['1.1.0', '1.2.0']);
    expect(await readlink(path.join(m.installDir, 'current'))).toBe('versions/1.2.0');
    expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.2.0');
  });
});
