import { execFileSync } from 'node:child_process';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { access, constants, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import type { LocalToolId } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { AWS_CLI_FINGERPRINT, installAwsCli } from '../src/machine/aws-cli';
import { LocalToolsScanner, MachineHost, usualFolders } from '../src/machine/local-tools';
import {
  type Download,
  ExitCodeError,
  type InstallRoute,
  installCommands,
  installRelease,
  installRoute,
  type Release,
  userBinDir,
  wingetInstall,
  wingetRefused,
} from '../src/machine/package-manager';
import { parseRegPath, registryPath } from '../src/machine/windows-path';
import { mac } from './fakes/mac-host';
import { tempDir, writeProgram } from './helpers';

const assetOf = (route: InstallRoute, version: string, platform: string, arch: string) =>
  route.kind === 'release' ? route.release.asset(version, platform, arch) : null;

const releaseOf = (route: InstallRoute): Release => {
  const release = route.kind === 'release' || route.kind === 'winget' ? route.release : undefined;
  if (release === undefined) throw new Error(`expected a release, not ${route.kind}`);
  return release;
};

/** A publisher serving `files` by URL. */
const serve =
  (files: Record<string, Buffer | string>): Download =>
  async (url) => {
    const body = files[url];
    if (body === undefined) throw new Error(`no ${url}`);
    return Buffer.from(body);
  };

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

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

  it("on Linux with no Homebrew, installs each vendor's own build for this CPU, and never asks for Homebrew", () => {
    expect(releaseOf(installRoute('kubectl', 'linux', false, 'arm64')).from).toBe('dl.k8s.io');
    expect(assetOf(installRoute('helm', 'linux', false, 'arm64'), '4.3.3', 'linux', 'arm64')).toBe(
      'helm-v4.3.3-linux-arm64.tar.gz',
    );
    expect(assetOf(installRoute('terraform', 'linux', false, 'arm64'), '1.17.3', 'linux', 'arm64')).toBe(
      'terraform_1.17.3_linux_arm64.zip',
    );
    expect(assetOf(installRoute('tofu', 'linux', false, 'x64'), '1.13.12', 'linux', 'x64')).toBe(
      'tofu_1.13.12_linux_amd64.tar.gz',
    );
    expect(assetOf(installRoute('glab', 'linux', false, 'arm64'), '1.140.0', 'linux', 'arm64')).toBe(
      'glab_1.140.0_linux_arm64.tar.gz',
    );
    expect(installRoute('aws', 'linux', false, 'arm64')).toEqual({ kind: 'aws-cli' });
    expect(assetOf(installRoute('gh', 'linux', false, 'x64'), '2.108.0', 'linux', 'x64')).toBe(
      'gh_2.108.0_linux_amd64.tar.gz',
    );
    expect(assetOf(installRoute('uvx', 'linux', false, 'arm64'), '0.14.0', 'linux', 'arm64')).toBe(
      'uv-aarch64-unknown-linux-gnu.tar.gz',
    );
    expect(installRoute('az', 'linux', false, 'arm64', { manager: 'pacman', sudo: true })).toEqual({
      kind: 'system',
      manager: 'pacman',
      pkgs: ['azure-cli'],
    });
    expect(installRoute('az', 'linux', false, 'arm64', { manager: 'apt-get', sudo: true })).toEqual({
      kind: 'manual',
      hint: 'Install the Azure CLI from learn.microsoft.com/cli/azure/install-azure-cli',
    });
    expect(installRoute('brew', 'linux', false)).toEqual({
      kind: 'manual',
      hint: 'Optional on Linux: the console installs every program without it',
    });
    for (const id of ['kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gh', 'glab', 'uvx'] as const) {
      expect(installRoute(id, 'linux', false, 'arm64').kind).not.toBe('manual');
    }
  });

  it("gives each OS, CPU and distribution its vendor's own commands", () => {
    expect(installCommands('kubectl', 'darwin', 'arm64')).toEqual([
      { label: 'Homebrew', command: 'brew install kubernetes-cli' },
    ]);
    expect(installCommands('az', 'win32', 'arm64')).toEqual([
      { label: 'winget', command: 'winget install --id Microsoft.AzureCLI --exact' },
    ]);
    expect(installCommands('docker', 'win32', 'x64')).toEqual([
      { label: 'winget', command: 'winget install --id Docker.DockerDesktop --exact' },
    ]);
    const kubectl = installCommands('kubectl', 'linux', 'arm64', 'apt-get');
    expect(kubectl.map((one) => one.label)).toEqual(['Kubernetes']);
    expect(kubectl[0]?.command).toContain('/bin/linux/arm64/kubectl');
    expect(installCommands('kubectl', 'linux', 'arm64', 'pacman')[0]).toEqual({
      label: 'pacman',
      command: 'sudo pacman -S --needed --noconfirm kubectl',
    });
    expect(installCommands('nginx', 'linux', 'x64', 'apt-get')).toEqual([
      { label: 'apt', command: 'sudo apt-get update && sudo apt-get install -y nginx' },
    ]);
    expect(installCommands('aws', 'linux', 'arm64', 'dnf')[0]?.command).toContain(
      'https://awscli.amazonaws.com/awscli-exe-linux-aarch64.zip',
    );
    expect(installCommands('az', 'linux', 'arm64', 'apt-get')[0]?.command).toContain('deb_install.sh');
    expect(installCommands('brew', 'linux', 'arm64', 'apt-get')[0]?.command).toContain(
      'Homebrew/install/HEAD/install.sh',
    );
  });
  it('uses winget on Windows, else the release built for Windows, else says how by hand', () => {
    expect(installRoute('gh', 'win32', false, 'x64')).toMatchObject({ kind: 'winget', id: 'GitHub.cli' });
    expect(installRoute('nginx', 'win32', false, 'x64')).toEqual({ kind: 'winget', id: 'nginxinc.nginx' });
    expect(assetOf(installRoute('github-mcp-server', 'win32', false, 'x64'), '2.4.1', 'win32', 'x64')).toBe(
      'github-mcp-server_Windows_x86_64.zip',
    );
    expect(assetOf(installRoute('bkt', 'win32', false, 'x64'), '0.43.1', 'win32', 'x64')).toBe(
      'bkt_0.43.1_windows_x86_64.zip',
    );
    // pup and bkt publish no Windows arm64 build, and Windows on Arm runs the x86_64 one.
    expect(assetOf(installRoute('pup', 'win32', false, 'arm64'), '3.4.0', 'win32', 'arm64')).toBe(
      'pup_3.4.0_Windows_x86_64.zip',
    );
    expect(installRoute('docker', 'win32', false, 'x64').kind).toBe('manual');
    expect(installRoute('brew', 'win32', false)).toEqual({
      kind: 'manual',
      hint: 'Not used on Windows: the console installs with winget',
    });
  });

  it("keeps each program's own Windows build for when winget cannot install it", () => {
    const windowsBuild = (id: LocalToolId, version: string, arch: string) =>
      releaseOf(installRoute(id, 'win32', false, arch)).asset(version, 'win32', arch);
    expect(windowsBuild('gh', '2.108.0', 'x64')).toBe('gh_2.108.0_windows_amd64.zip');
    expect(windowsBuild('uvx', '0.14.0', 'arm64')).toBe('uv-aarch64-pc-windows-msvc.zip');
    expect(windowsBuild('kubectl', '1.38.0', 'x64')).toBe('kubectl.exe');
    expect(windowsBuild('helm', '4.3.3', 'arm64')).toBe('helm-v4.3.3-windows-arm64.zip');
    expect(windowsBuild('terraform', '1.17.3', 'arm64')).toBe('terraform_1.17.3_windows_arm64.zip');
    expect(windowsBuild('tofu', '1.13.12', 'x64')).toBe('tofu_1.13.12_windows_amd64.zip');
    expect(windowsBuild('glab', '1.141.0', 'arm64')).toBe('glab_1.141.0_windows_arm64.zip');
    // These have an installer only, which winget runs.
    for (const id of ['aws', 'az', 'gcloud', 'npx'] as const) {
      expect(installRoute(id, 'win32', false, 'x64')).toMatchObject({ kind: 'winget', release: undefined });
    }
  });

  it("shows the vendor's own Windows commands where winget has no package or its installer can fail", () => {
    expect(installCommands('cursor-agent', 'win32', 'x64')).toEqual([
      { label: 'Cursor, in PowerShell', command: "irm 'https://cursor.com/install?win32=true' | iex" },
    ]);
    expect(installCommands('gcloud', 'win32', 'x64').map((one) => one.label)).toEqual([
      'winget',
      'Google, in PowerShell',
    ]);
  });

  it("shows the row's Install button or its hint by that route, with the distribution's commands", async () => {
    const { host } = await mac({}, []);
    const ubuntu = { ...host, platform: 'linux', osRelease: async () => 'ID=ubuntu\nID_LIKE=debian\n' };
    const tools = await new LocalToolsScanner(ubuntu).scan();
    const row = (id: string) => tools.find((tool) => tool.id === id);
    expect(row('kubectl')).toMatchObject({ installable: true, hint: null });
    expect(row('kubectl')?.commands.map((one) => one.label)).toEqual(['Kubernetes']);
    expect(row('brew')).toMatchObject({
      installable: false,
      hint: 'Optional on Linux: the console installs every program without it',
    });
    // No apt-get on this PATH and no Administrator access: nginx says how, and its apt command is there to copy.
    expect(row('nginx')).toMatchObject({ installable: false });
    expect(row('nginx')?.commands).toEqual([
      { label: 'apt', command: 'sudo apt-get update && sudo apt-get install -y nginx' },
    ]);
    expect(row('github-mcp-server')).toMatchObject({ installable: true, hint: null });
    const windows = await new LocalToolsScanner({ ...host, platform: 'win32' }).scan();
    expect(windows.find((tool) => tool.id === 'helm')).toMatchObject({
      installable: true,
      hint: null,
      commands: [{ label: 'winget', command: 'winget install --id Helm.Helm --exact' }],
    });
  });
});

describe('winget', () => {
  /** A winget that ends each try with the next of `codes`; `calls` holds what followed the fixed arguments. */
  const winget = (...codes: number[]) => {
    const calls: string[][] = [];
    const stream = async (file: string, args: string[]) => {
      expect(args.slice(0, 7)).toEqual([
        'install',
        '--id',
        'Example.Tool',
        '--exact',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements',
      ]);
      calls.push(args.slice(7));
      const code = codes[calls.length - 1] ?? 0;
      if (code !== 0) throw new ExitCodeError(file, code);
    };
    return { calls, install: () => wingetInstall('Example.Tool', stream, () => {}) };
  };

  it('installs for the user', async () => {
    const { calls, install } = winget(0);
    await install();
    expect(calls).toEqual([['--scope', 'user']]);
  });

  it('installs machine-wide when winget refuses a portable package for the user of an elevated console', async () => {
    const { calls, install } = winget(0x8a15007d, 0);
    await install();
    expect(calls).toEqual([
      ['--scope', 'user'],
      ['--scope', 'machine'],
    ]);
  });

  it('installs without a scope when the package has no installer for the user', async () => {
    const { calls, install } = winget(0x8a150010, 0);
    await install();
    expect(calls).toEqual([['--scope', 'user'], []]);
  });

  it('says what any other code means, with no second try', async () => {
    const full = winget(0x8a150105);
    await expect(full.install()).rejects.toThrow('winget: the disk is full');
    expect(full.calls).toHaveLength(1);
    await expect(winget(0x8a150001).install()).rejects.toThrow('winget exited with code 0x8a150001');
    await expect(winget(1).install()).rejects.toThrow('winget exited with code 1');
  });

  it("knows a no from the operator or a policy, which the program's own release does not go around", async () => {
    const refused = (code: number) =>
      winget(code)
        .install()
        .then(() => null, wingetRefused);
    expect(await refused(0x8a15010c)).toBe(true);
    expect(await refused(0x8a15010f)).toBe(true);
    expect(await refused(0x8a15003a)).toBe(true);
    expect(await refused(0x8a150006)).toBe(false);
    expect(await refused(1)).toBe(false);
  });

  it("installs the program's own build into the user's bin folder when winget fails", async () => {
    const bin = await tempDir('winget-');
    const home = await tempDir('home-');
    await writeProgram(path.join(bin, 'winget'), '#!/bin/sh\necho winget is broken\nexit 9\n');
    const release: Release = {
      from: 'example.com',
      latest: async () => {
        throw new Error('asked example.com');
      },
      asset: () => 'tool.zip',
      checksums: () => 'sums',
      bins: ['tool'],
    };
    const said: string[] = [];
    const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const install = (route: InstallRoute) => new MachineHost('linux').install(route, env, (t) => said.push(t));
    await expect(install({ kind: 'winget', id: 'Example.Tool', release })).rejects.toThrow('asked example.com');
    expect(said.join('')).toContain('winget is broken\nwinget exited with code 9\n');
    await expect(install({ kind: 'winget', id: 'Example.Tool' })).rejects.toThrow('winget exited with code 9');
  });
});

describe("a program's own release", () => {
  const release = releaseOf(installRoute('uvx', 'linux', false, 'x64'));

  /** A GitHub release of uv as its API and download links serve it, with the checksum file `sums` makes. */
  async function fakeGithub(sums: (hash: string) => string): Promise<Download> {
    const work = await tempDir('release-');
    const folder = path.join(work, 'uv-x86_64-unknown-linux-gnu');
    await mkdir(folder);
    await writeFile(path.join(folder, 'uv'), '#!/bin/sh\necho uv\n');
    await writeFile(path.join(folder, 'uvx'), '#!/bin/sh\necho uvx\n');
    execFileSync('tar', ['-czf', path.join(work, 'uv.tar.gz'), '-C', work, 'uv-x86_64-unknown-linux-gnu']);
    const archive = await readFile(path.join(work, 'uv.tar.gz'));
    return serve({
      'https://api.github.com/repos/astral-sh/uv/releases/latest': JSON.stringify({
        tag_name: '0.14.0',
        assets: [
          { name: 'uv-x86_64-unknown-linux-gnu.tar.gz', browser_download_url: 'https://example.com/uv.tar.gz' },
          { name: 'sha256.sum', browser_download_url: 'https://example.com/sha256.sum' },
        ],
      }),
      'https://example.com/uv.tar.gz': archive,
      'https://example.com/sha256.sum': sums(sha256(archive)),
    });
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

  it("installs kubectl for this CPU from dl.k8s.io's stable version, checked against its bare .sha256", async () => {
    const bin = path.join(await tempDir('bin-'), 'bin');
    const kubectl = Buffer.from('#!/bin/sh\necho kubectl\n');
    const base = 'https://dl.k8s.io/release/v1.38.0/bin/linux/arm64';
    const download = serve({
      'https://dl.k8s.io/release/stable.txt': 'v1.38.0\n',
      [`${base}/kubectl`]: kubectl,
      [`${base}/kubectl.sha256`]: sha256(kubectl),
    });
    const options = { platform: 'linux', arch: 'arm64', binDir: bin, download, onOutput: () => {} };
    await installRelease(releaseOf(installRoute('kubectl', 'linux', false, 'arm64')), options);
    await access(path.join(bin, 'kubectl'), constants.X_OK);
    expect(await readFile(path.join(bin, 'kubectl'), 'utf8')).toBe(kubectl.toString());
  });

  it("installs Terraform from HashiCorp's zip once it matches SHA256SUMS, and nothing from a prerelease", async () => {
    const bin = path.join(await tempDir('bin-'), 'bin');
    const zip = zipOf([
      { name: 'LICENSE.txt', data: 'license' },
      { name: 'terraform', data: '#!/bin/sh\necho terraform\n', mode: 0o755 },
    ]);
    const latest = 'https://api.releases.hashicorp.com/v1/releases/terraform/latest';
    const files = {
      [latest]: JSON.stringify({ version: '1.17.3', is_prerelease: false }),
      'https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_linux_amd64.zip': zip,
      'https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_SHA256SUMS': `${sha256(zip)}  terraform_1.17.3_linux_amd64.zip\n`,
    };
    const terraform = releaseOf(installRoute('terraform', 'linux', false, 'x64'));
    const options = { platform: 'linux', arch: 'x64', binDir: bin, onOutput: () => {} };
    await installRelease(terraform, { ...options, download: serve(files) });
    expect(await readFile(path.join(bin, 'terraform'), 'utf8')).toContain('echo terraform');
    const prerelease = { ...files, [latest]: JSON.stringify({ version: '1.18.0', is_prerelease: true }) };
    await expect(installRelease(terraform, { ...options, download: serve(prerelease) })).rejects.toThrow('prerelease');
  });

  it('unpacks a zip on Windows itself, whatever tar the PATH finds first', async () => {
    const bin = path.join(await tempDir('bin-'), 'bin');
    const zip = zipOf([{ name: 'terraform.exe', data: 'terraform for Windows' }]);
    const base = 'https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3';
    const download = serve({
      'https://api.releases.hashicorp.com/v1/releases/terraform/latest': JSON.stringify({
        version: '1.17.3',
        is_prerelease: false,
      }),
      [`${base}_windows_amd64.zip`]: zip,
      [`${base}_SHA256SUMS`]: `${sha256(zip)}  terraform_1.17.3_windows_amd64.zip\n`,
    });
    const options = { platform: 'win32', arch: 'x64', binDir: bin, download, onOutput: () => {} };
    const before = process.env.PATH;
    process.env.PATH = await tempDir('no-tar-');
    try {
      await installRelease(releaseOf(installRoute('terraform', 'win32', false, 'x64')), options);
    } finally {
      process.env.PATH = before;
    }
    expect(await readFile(path.join(bin, 'terraform.exe'), 'utf8')).toBe('terraform for Windows');
  });
});

describe('AWS CLI v2', () => {
  const url = 'https://awscli.amazonaws.com/awscli-exe-linux-aarch64.zip';
  const zip = zipOf([
    { name: 'aws/README.md', data: 'read me' },
    { name: 'aws/install', data: '#!/bin/sh\n', mode: 0o755 },
  ]);

  it("runs AWS's own installer for the user once the zip matches AWS's signature", async () => {
    const signer = pgpSigner();
    const ran: { file: string; args: string[]; executable: boolean }[] = [];
    await installAwsCli({
      arch: 'arm64',
      home: '/home/op',
      binDir: '/home/op/.local/bin',
      download: serve({ [url]: zip, [`${url}.sig`]: signer.sign(zip) }),
      run: async (file, args) => {
        ran.push({
          file: path.basename(file),
          args,
          executable: await access(file, constants.X_OK).then(
            () => true,
            () => false,
          ),
        });
      },
      onOutput: () => {},
      key: signer,
    });
    expect(ran).toEqual([
      {
        file: 'install',
        args: ['-i', '/home/op/.local/aws-cli', '-b', '/home/op/.local/bin', '--update'],
        // Windows keeps no execute bit, and Node there reads X_OK as the file being there.
        executable: true,
      },
    ]);
  });

  it('runs nothing when the zip was changed, signed by another key, or the CPU has no build', async () => {
    const signer = pgpSigner();
    const ran: string[] = [];
    const options = {
      arch: 'arm64',
      home: '/home/op',
      binDir: '/home/op/.local/bin',
      run: async (file: string) => {
        ran.push(file);
      },
      onOutput: () => {},
      key: signer,
    };
    const changed = Buffer.from(zip);
    changed[40] = (changed[40] ?? 0) ^ 1;
    await expect(
      installAwsCli({ ...options, download: serve({ [url]: changed, [`${url}.sig`]: signer.sign(zip) }) }),
    ).rejects.toThrow('the signature does not match');
    await expect(
      installAwsCli({ ...options, download: serve({ [url]: zip, [`${url}.sig`]: pgpSigner().sign(zip) }) }),
    ).rejects.toThrow('the signature does not match');
    // The real key is pinned: a zip signed by any other key is refused.
    await expect(
      installAwsCli({
        ...options,
        key: undefined,
        download: serve({ [url]: zip, [`${url}.sig`]: signer.sign(zip) }),
      }),
    ).rejects.toThrow('the signature does not match');
    await expect(installAwsCli({ ...options, arch: 'ia32', download: serve({}) })).rejects.toThrow('no AWS CLI');
    expect(ran).toEqual([]);
    expect(AWS_CLI_FINGERPRINT.replace(/\s/g, '')).toHaveLength(40);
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
    await writeProgram(path.join(bin, 'npm'), `#!/bin/sh\necho "$@" > "${out}"\necho added 1 package\n`);
    const said: string[] = [];
    await new MachineHost('linux').install({ kind: 'npm', pkg: 'example-cli' }, { ...process.env, PATH: bin }, (text) =>
      said.push(text),
    );
    expect(await readFile(out, 'utf8')).toBe('install --global example-cli\n');
    expect(said.join('')).toContain('added 1 package');
  });
});

const u16 = (value: number) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
};
const u32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** A zip as the vendors build theirs: deflated files with Unix modes, made on Unix. */
function zipOf(files: { name: string; data: string; mode?: number }[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.data);
    const packed = deflateRawSync(data);
    const name = Buffer.from(file.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt8(20, 4);
    entry.writeUInt8(3, 5);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(((0o100000 | (file.mode ?? 0o644)) << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    directory.push(entry, name);
    offset += 30 + name.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}

/** An OpenPGP integer: its length in bits, then its bytes without leading zeros. */
function mpi(value: Buffer): Buffer {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) start++;
  const bytes = value.subarray(start);
  const top = bytes[0] ?? 0;
  return Buffer.concat([u16((bytes.length - 1) * 8 + (top === 0 ? 0 : Math.floor(Math.log2(top)) + 1)), bytes]);
}

/** A new-format OpenPGP packet. */
function packet(tag: number, body: Buffer): Buffer {
  const length =
    body.length < 192
      ? Buffer.from([body.length])
      : body.length < 8384
        ? Buffer.from([((body.length - 192) >> 8) + 192, (body.length - 192) & 0xff])
        : Buffer.concat([Buffer.from([255]), u32(body.length)]);
  return Buffer.concat([Buffer.from([0xc0 | tag]), length, body]);
}

/** A vendor's RSA signing key: the armored public key, its fingerprint, and detached signatures as AWS makes them. */
function pgpSigner() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const keyBody = Buffer.concat([
    Buffer.from([4]),
    u32(1_700_000_000),
    Buffer.from([1]),
    mpi(Buffer.from(jwk.n ?? '', 'base64url')),
    mpi(Buffer.from(jwk.e ?? '', 'base64url')),
  ]);
  const fingerprint = fingerprintOf(keyBody);
  const armored = `-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n${packet(6, keyBody).toString('base64')}\n=AAAA\n-----END PGP PUBLIC KEY BLOCK-----\n`;
  const sign = (data: Buffer): Buffer => {
    // v4, a binary document, RSA, SHA-256, no subpackets.
    const hashed = Buffer.concat([Buffer.from([4, 0x00, 1, 8]), u16(0)]);
    const trailer = Buffer.concat([Buffer.from([4, 0xff]), u32(hashed.length)]);
    const digest = createHash('sha256').update(data).update(hashed).update(trailer).digest();
    const value = createSign('sha256').update(data).update(hashed).update(trailer).sign(privateKey);
    return packet(2, Buffer.concat([hashed, u16(0), digest.subarray(0, 2), mpi(value)]));
  };
  return { armored, fingerprint, sign };
}

/** A v4 key's fingerprint: SHA-1 over the key packet's body with its old-format header. */
function fingerprintOf(keyBody: Buffer): string {
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from([0x99]), u16(keyBody.length), keyBody]))
    .digest('hex');
}
