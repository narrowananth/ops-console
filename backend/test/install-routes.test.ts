import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, constants, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalToolsScanner, MachineHost, usualFolders } from '../src/machine/local-tools';
import {
  type Download,
  type InstallRoute,
  installRelease,
  installRoute,
  type Release,
  userBinDir,
  wingetInstall,
} from '../src/machine/package-manager';
import { parseRegPath, registryPath } from '../src/machine/windows-path';
import { mac } from './fakes/mac-host';
import { tempDir } from './helpers';

const assetOf = (route: InstallRoute, version: string, platform: string, arch: string) =>
  route.kind === 'release' ? route.release.asset(version, platform, arch) : null;

describe('how each OS installs a program', () => {
  it('keeps Homebrew on macOS, as before', () => {
    expect(installRoute('gh', 'darwin', true)).toEqual({ kind: 'brew', args: ['install', 'gh'] });
    expect(installRoute('gcloud', 'darwin', false)).toEqual({
      kind: 'brew',
      args: ['install', '--cask', 'gcloud-cli'],
    });
    expect(installRoute('pup', 'darwin', true)).toEqual({
      kind: 'manual',
      hint: 'Get it from github.com/datadog-labs/pup',
    });
  });

  it('uses Homebrew on Linux for its formulae, never a cask, and a release where Homebrew has none', () => {
    expect(installRoute('kubectl', 'linux', true, 'x64')).toEqual({
      kind: 'brew',
      args: ['install', 'kubernetes-cli'],
    });
    expect(installRoute('gcloud', 'linux', true, 'x64').kind).toBe('manual');
    expect(installRoute('cursor-agent', 'linux', true, 'x64').kind).toBe('manual');
    expect(installRoute('docker', 'linux', true, 'x64')).toEqual({
      kind: 'manual',
      hint: 'Install Docker Desktop or Docker Engine from docs.docker.com/get-docker',
    });
    expect(assetOf(installRoute('pup', 'linux', true, 'arm64'), '3.2.7', 'linux', 'arm64')).toBe(
      'pup_3.2.7_Linux_arm64.tar.gz',
    );
  });

  it('on Linux with no Homebrew, installs from a release or says to install Homebrew, and never sudo', () => {
    expect(installRoute('kubectl', 'linux', false, 'x64')).toEqual({
      kind: 'manual',
      hint: 'Install Homebrew on Linux from brew.sh, then Install',
    });
    expect(assetOf(installRoute('gh', 'linux', false, 'x64'), '2.108.0', 'linux', 'x64')).toBe(
      'gh_2.108.0_linux_amd64.tar.gz',
    );
    expect(assetOf(installRoute('uvx', 'linux', false, 'arm64'), '0.14.0', 'linux', 'arm64')).toBe(
      'uv-aarch64-unknown-linux-gnu.tar.gz',
    );
    expect(installRoute('brew', 'linux', false)).toEqual({
      kind: 'manual',
      hint: 'Install Homebrew on Linux from brew.sh',
    });
  });

  it('uses winget on Windows, else the release built for Windows, else says how by hand', () => {
    expect(installRoute('gh', 'win32', false, 'x64')).toEqual({ kind: 'winget', id: 'GitHub.cli' });
    expect(installRoute('uvx', 'win32', false, 'x64')).toEqual({ kind: 'winget', id: 'astral-sh.uv' });
    expect(assetOf(installRoute('github-mcp-server', 'win32', false, 'x64'), '2.4.1', 'win32', 'x64')).toBe(
      'github-mcp-server_Windows_x86_64.zip',
    );
    expect(assetOf(installRoute('bkt', 'win32', false, 'x64'), '0.43.1', 'win32', 'x64')).toBe(
      'bkt_0.43.1_windows_x86_64.zip',
    );
    // pup and bkt publish no Windows arm64 build.
    expect(installRoute('pup', 'win32', false, 'arm64').kind).toBe('manual');
    expect(installRoute('docker', 'win32', false, 'x64').kind).toBe('manual');
    expect(installRoute('brew', 'win32', false)).toEqual({
      kind: 'manual',
      hint: 'Not used on Windows: the console installs with winget',
    });
  });

  it("shows the row's Install button or its hint by that route", async () => {
    const { host } = await mac({}, []);
    const tools = await new LocalToolsScanner({ ...host, platform: 'linux' }).scan();
    const row = (id: string) => tools.find((tool) => tool.id === id);
    expect(row('kubectl')).toMatchObject({
      installable: false,
      hint: 'Install Homebrew on Linux from brew.sh, then Install',
    });
    expect(row('github-mcp-server')).toMatchObject({ installable: true, hint: null });
    const windows = await new LocalToolsScanner({ ...host, platform: 'win32' }).scan();
    expect(windows.find((tool) => tool.id === 'helm')).toMatchObject({ installable: true, hint: null });
  });
});

describe('winget', () => {
  it('installs for the user, and again machine-wide only when the package has no user installer', async () => {
    const calls: string[][] = [];
    await wingetInstall(
      'Amazon.AWSCLI',
      async (_file, args, onOutput) => {
        calls.push(args);
        if (args.includes('--scope')) {
          onOutput('No applicable installer found; see logs for more details.\n');
          throw new Error('winget exited with code 1');
        }
      },
      () => {},
    );
    expect(calls).toEqual([
      [
        'install',
        '--id',
        'Amazon.AWSCLI',
        '--exact',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements',
        '--scope',
        'user',
      ],
      [
        'install',
        '--id',
        'Amazon.AWSCLI',
        '--exact',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements',
      ],
    ]);
  });

  it('passes any other failure on, with no second try', async () => {
    let tries = 0;
    const failing = wingetInstall(
      'Helm.Helm',
      async (_file, _args, onOutput) => {
        tries++;
        onOutput('No package found matching input criteria.\n');
        throw new Error('winget exited with code 1');
      },
      () => {},
    );
    await expect(failing).rejects.toThrow('winget exited with code 1');
    expect(tries).toBe(1);
  });
});

describe("a program's own release", () => {
  const release: Release = {
    repo: 'astral-sh/uv',
    asset: () => 'uv-x86_64-unknown-linux-gnu.tar.gz',
    checksums: () => 'sha256.sum',
    bins: ['uv', 'uvx'],
  };

  /** A GitHub release of uv as its API and download links serve it, with the checksum file `sums` makes. */
  async function fakeGithub(sums: (hash: string) => string): Promise<Download> {
    const work = await tempDir('release-');
    const folder = path.join(work, 'uv-x86_64-unknown-linux-gnu');
    await mkdir(folder);
    await writeFile(path.join(folder, 'uv'), '#!/bin/sh\necho uv\n');
    await writeFile(path.join(folder, 'uvx'), '#!/bin/sh\necho uvx\n');
    execFileSync('tar', ['-czf', path.join(work, 'uv.tar.gz'), '-C', work, 'uv-x86_64-unknown-linux-gnu']);
    const archive = await readFile(path.join(work, 'uv.tar.gz'));
    const hash = createHash('sha256').update(archive).digest('hex');
    const files: Record<string, Buffer> = {
      'https://api.github.com/repos/astral-sh/uv/releases/latest': Buffer.from(
        JSON.stringify({
          tag_name: '0.14.0',
          assets: [
            { name: 'uv-x86_64-unknown-linux-gnu.tar.gz', browser_download_url: 'https://example.com/uv.tar.gz' },
            { name: 'sha256.sum', browser_download_url: 'https://example.com/sha256.sum' },
          ],
        }),
      ),
      'https://example.com/uv.tar.gz': archive,
      'https://example.com/sha256.sum': Buffer.from(sums(hash)),
    };
    return async (url) => {
      const body = files[url];
      if (body === undefined) throw new Error(`no ${url}`);
      return body;
    };
  }

  it("puts the release's programs in the user's bin folder once the archive matches its checksum", async () => {
    const bin = path.join(await tempDir('bin-'), '.local', 'bin');
    const said: string[] = [];
    const download = await fakeGithub(
      (hash) => `${'0'.repeat(64)} *source.tar.gz\n${hash} *uv-x86_64-unknown-linux-gnu.tar.gz\n`,
    );
    await installRelease(release, {
      platform: 'linux',
      arch: 'x64',
      binDir: bin,
      download,
      onOutput: (t) => said.push(t),
    });
    expect((await readdir(bin)).sort()).toEqual(['uv', 'uvx']);
    await access(path.join(bin, 'uvx'), constants.X_OK);
    expect(said.join('')).toContain('Checksum matches');
  });

  it('installs nothing from an archive that does not match its checksum, or that the checksum file leaves out', async () => {
    const bin = path.join(await tempDir('bin-'), 'bin');
    const options = { platform: 'linux', arch: 'x64', binDir: bin, onOutput: () => {} };
    const tampered = await fakeGithub(() => `${'a'.repeat(64)}  uv-x86_64-unknown-linux-gnu.tar.gz\n`);
    await expect(installRelease(release, { ...options, download: tampered })).rejects.toThrow(
      'uv-x86_64-unknown-linux-gnu.tar.gz does not match its checksum',
    );
    const unlisted = await fakeGithub(() => `${'a'.repeat(64)}  something-else.tar.gz\n`);
    await expect(installRelease(release, { ...options, download: unlisted })).rejects.toThrow('names no');
    await expect(readdir(bin)).rejects.toThrow();
  });
});

describe('the Windows PATH and tools folder', () => {
  it("reads the machine's then the user's Path from the registry, variables expanded", async () => {
    const answers: Record<string, string> = {
      'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment':
        '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\...\\Environment\r\n    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\Program Files\\Git\\cmd\r\n',
      'HKCU\\Environment':
        '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %LOCALAPPDATA%\\Microsoft\\WinGet\\Links;%NOPE%\\bin\r\n',
    };
    const env = { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\op\\AppData\\Local' };
    expect(await registryPath(env, async (key) => answers[key] ?? '')).toBe(
      'C:\\Windows\\system32;C:\\Program Files\\Git\\cmd;C:\\Users\\op\\AppData\\Local\\Microsoft\\WinGet\\Links;%NOPE%\\bin',
    );
    expect(
      await registryPath(env, async () => {
        throw new Error('ERROR: The system was unable to find the specified registry key or value.');
      }),
    ).toBe('');
    expect(parseRegPath('HKEY_CURRENT_USER\\Environment\r\n    TEMP    REG_SZ    C:\\t')).toBeNull();
  });

  it("keeps released tools apart from the console's own folder, which an uninstall deletes, and searches there", () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\op\\AppData\\Local' };
    expect(userBinDir('win32', 'C:\\Users\\op', env)).toBe(
      'C:\\Users\\op\\AppData\\Local\\Programs\\ops-console-tools',
    );
    expect(usualFolders('win32', env)).toContain('C:\\Users\\op\\AppData\\Local\\Programs\\ops-console-tools');
    expect(userBinDir('linux', '/home/op')).toBe('/home/op/.local/bin');
  });
});

describe('npm', () => {
  it('installs a package globally with npm, handing on what it prints', async () => {
    const bin = await tempDir('npm-');
    const out = path.join(bin, 'args');
    await writeFile(path.join(bin, 'npm'), `#!/bin/sh\necho "$@" > "${out}"\necho added 1 package\n`, { mode: 0o755 });
    const said: string[] = [];
    await new MachineHost('linux').install({ kind: 'npm', pkg: 'example-cli' }, { ...process.env, PATH: bin }, (text) =>
      said.push(text),
    );
    expect(await readFile(out, 'utf8')).toBe('install --global example-cli\n');
    expect(said.join('')).toContain('added 1 package');
  });
});
