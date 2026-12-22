import { execFileSync } from 'node:child_process';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { access, constants, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AWS_CLI_FINGERPRINT, installAwsCli } from '../src/machine/aws-cli';
import { LocalToolsScanner, MachineHost, usualFolders } from '../src/machine/local-tools';
import {
  type Download,
  type InstallRoute,
  installCommands,
  installRelease,
  installRoute,
  type Release,
  userBinDir,
  wingetInstall,
} from '../src/machine/package-manager';
import { findTailscale, tailscalePlaces } from '../src/machine/tailscale-bin';
import { parseRegPath, registryPath } from '../src/machine/windows-path';
import { mac } from './fakes/mac-host';
import { tempDir, writeProgram } from './helpers';

const assetOf = (route: InstallRoute, version: string, platform: string, arch: string) =>
  route.kind === 'release' ? route.release.asset(version, platform, arch) : null;

const releaseOf = (route: InstallRoute): Release => {
  if (route.kind !== 'release') throw new Error(`expected a release, not ${route.kind}`);
  return route.release;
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

describe('Tailscale', () => {
  it("installs the app from Homebrew's cask on macOS, winget's package on Windows, the distribution's on Linux", () => {
    expect(installRoute('tailscale', 'darwin', true)).toEqual({
      kind: 'brew',
      args: ['install', '--cask', 'tailscale-app'],
    });
    expect(installRoute('tailscale', 'win32', false, 'arm64')).toEqual({ kind: 'winget', id: 'Tailscale.Tailscale' });
    expect(installRoute('tailscale', 'linux', false, 'x64', { manager: 'dnf', sudo: true })).toEqual({
      kind: 'system',
      manager: 'dnf',
      pkgs: ['tailscale'],
    });
    expect(installRoute('tailscale', 'linux', false, 'x64', { manager: 'pacman', sudo: false })).toEqual({
      kind: 'manual',
      hint: 'Turn Administrator access on to install it with pacman',
    });
    // Homebrew on Linux gets no cask, and Debian and Ubuntu carry no package: the vendor's script, to run by hand.
    expect(installRoute('tailscale', 'linux', true, 'x64', { manager: 'apt-get', sudo: true })).toEqual({
      kind: 'manual',
      hint: 'Install Tailscale from tailscale.com/download',
    });
    expect(installCommands('tailscale', 'linux', 'x64', 'apt-get')).toEqual([
      { label: 'Tailscale', command: 'curl -fsSL https://tailscale.com/install.sh | sh' },
    ]);
    expect(installCommands('tailscale', 'darwin', 'arm64')).toEqual([
      { label: 'Homebrew', command: 'brew install --cask tailscale-app' },
    ]);
  });

  it("finds the CLI on the login PATH first, else inside the macOS app or Windows' Program Files", async () => {
    const home = await tempDir('tailscale-home');
    const app = path.join(home, 'Applications', 'Tailscale.app', 'Contents', 'MacOS');
    await mkdir(app, { recursive: true });
    await writeProgram(path.join(app, 'Tailscale'), '#!/bin/sh\n');
    const macPlaces = tailscalePlaces('darwin', {}, home).filter((place) => place.startsWith(home));
    expect(macPlaces).toHaveLength(1);
    expect(findTailscale('', 'darwin', macPlaces)).toBe(path.join(app, 'Tailscale'));

    const bin = await tempDir('tailscale-path');
    const onPath = await writeProgram(path.join(bin, 'tailscale'), '#!/bin/sh\n');
    expect(findTailscale(bin, process.platform, macPlaces)).toBe(onPath);

    const programs = await tempDir('tailscale-programs');
    await mkdir(path.join(programs, 'Tailscale'));
    await writeFile(path.join(programs, 'Tailscale', 'tailscale.exe'), '');
    const windowsPlaces = tailscalePlaces('win32', { ProgramFiles: programs });
    expect(findTailscale('', 'win32', windowsPlaces)).toBe(path.join(programs, 'Tailscale', 'tailscale.exe'));

    expect(findTailscale('', 'linux', [path.join(home, 'none', 'tailscale')])).toBeNull();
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
        // Windows keeps no execute bit; the installer runs only on Linux.
        executable: process.platform !== 'win32',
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
