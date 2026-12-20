import { readdir, readlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fakeAdminDaemon } from './admin-daemon';
import { install, machine, makeRelease, opsConsole } from './helpers';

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
    expect(result.stdout).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.0.0');
  });

  it('says nothing about PATH when ~/.local/bin is already on it', async () => {
    const m = await machine(release100, 0);
    const result = await install(m, { PATH: `${path.join(m.home, '.local/bin')}:${m.env.PATH}` });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('export PATH');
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
      expect(result.stdout).toContain('the first ops-console start in a terminal asks for it');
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
