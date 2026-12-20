import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LocalToolId } from '@ops-console/shared';
import { z } from 'zod';
import { execProgram } from '../common/platform';

/**
 * How the console installs one program on this OS. Every route is fixed per program, so no text from a request reaches a
 * command. `manual` has no Install button: its hint says how to install it by hand.
 */
export type InstallRoute =
  | { kind: 'brew'; args: string[] }
  | { kind: 'winget'; id: string }
  | { kind: 'release'; release: Release }
  | { kind: 'npm'; pkg: string }
  /** The distribution's own package manager through the console's `sudo`, while Administrator access is on. */
  | { kind: 'system'; manager: SystemManager; pkg: string }
  | { kind: 'manual'; hint: string };

/** A program's own GitHub release: the archive for this OS and CPU, checked against the release's checksum file. */
export type Release = {
  repo: string;
  /** The archive's name for a version, OS and CPU; null where the release has no build. */
  asset: (version: string, platform: string, arch: string) => string | null;
  /** The checksum file's name: `sha256  <asset>` lines. */
  checksums: (version: string) => string;
  /** The programs the archive holds, which go into the user's bin folder. */
  bins: string[];
};

/** Homebrew's formulae and casks on macOS: the routes the console has always used. Terraform comes from its own tap. */
const MAC_BREW: Partial<Record<LocalToolId, string[]>> = {
  docker: ['install', 'docker', 'colima'],
  kubectl: ['install', 'kubernetes-cli'],
  helm: ['install', 'helm'],
  terraform: ['install', 'hashicorp/tap/terraform'],
  tofu: ['install', 'opentofu'],
  aws: ['install', 'awscli'],
  gcloud: ['install', '--cask', 'gcloud-cli'],
  az: ['install', 'azure-cli'],
  nginx: ['install', 'nginx'],
  gh: ['install', 'gh'],
  'github-mcp-server': ['install', 'github-mcp-server'],
  glab: ['install', 'glab'],
  uvx: ['install', 'uv'],
  'cursor-agent': ['install', '--cask', 'cursor-cli'],
};

/** Homebrew on Linux takes the same formulae and taps, and no cask: Docker, gcloud and Cursor's CLI go another way. */
const LINUX_BREW: Partial<Record<LocalToolId, string[]>> = Object.fromEntries(
  Object.entries(MAC_BREW).filter(([id, args]) => id !== 'docker' && !args.includes('--cask')),
);

/** winget's package ids, each from the package's own manifest in winget-pkgs. */
const WINGET: Partial<Record<LocalToolId, string>> = {
  kubectl: 'Kubernetes.kubectl',
  helm: 'Helm.Helm',
  terraform: 'Hashicorp.Terraform',
  tofu: 'OpenTofu.Tofu',
  aws: 'Amazon.AWSCLI',
  gcloud: 'Google.CloudSDK',
  az: 'Microsoft.AzureCLI',
  gh: 'GitHub.cli',
  glab: 'GLab.GLab',
  uvx: 'astral-sh.uv',
  npx: 'OpenJS.NodeJS.LTS',
};

/** GoReleaser's names: `Linux`/`Windows` and `x86_64`/`arm64`, or lower case with `amd64`. */
const goArch = (arch: string, amd64 = 'x86_64') => (arch === 'x64' ? amd64 : arch === 'arm64' ? 'arm64' : null);
const goOs = (platform: string) => (platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : null);
const archive = (platform: string) => (platform === 'win32' ? 'zip' : 'tar.gz');

/** Releases checked against their assets on GitHub (github-mcp-server v2.4, pup v3.2, bkt v0.43, gh v2.108, uv 0.14). */
const RELEASES: Partial<Record<LocalToolId, Release>> = {
  'github-mcp-server': {
    repo: 'github/github-mcp-server',
    asset: (_v, platform, arch) => {
      const [o, a] = [goOs(platform), goArch(arch)];
      return o && a ? `github-mcp-server_${o}_${a}.${archive(platform)}` : null;
    },
    checksums: (v) => `github-mcp-server_${v}_checksums.txt`,
    bins: ['github-mcp-server'],
  },
  pup: {
    repo: 'datadog-labs/pup',
    asset: (v, platform, arch) => {
      const [o, a] = [goOs(platform), goArch(arch)];
      // Windows has an x86_64 build only.
      if (!o || !a || (platform === 'win32' && a !== 'x86_64')) return null;
      return `pup_${v}_${o}_${a}.${archive(platform)}`;
    },
    checksums: (v) => `pup_${v}_checksums.txt`,
    bins: ['pup'],
  },
  bkt: {
    repo: 'avivsinai/bitbucket-cli',
    asset: (v, platform, arch) => {
      const [o, a] = [goOs(platform)?.toLowerCase(), goArch(arch)];
      if (!o || !a || (platform === 'win32' && a !== 'x86_64')) return null;
      return `bkt_${v}_${o}_${a}.${archive(platform)}`;
    },
    checksums: () => 'checksums.txt',
    bins: ['bkt'],
  },
  gh: {
    repo: 'cli/cli',
    asset: (v, platform, arch) => {
      const a = goArch(arch, 'amd64');
      return platform === 'linux' && a ? `gh_${v}_linux_${a}.tar.gz` : null;
    },
    checksums: (v) => `gh_${v}_checksums.txt`,
    bins: ['gh'],
  },
  uvx: {
    repo: 'astral-sh/uv',
    asset: (_v, platform, arch) => {
      const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : null;
      return platform === 'linux' && cpu ? `uv-${cpu}-unknown-linux-gnu.tar.gz` : null;
    },
    checksums: () => 'sha256.sum',
    bins: ['uv', 'uvx'],
  },
};

/**
 * Programs only npm carries, by package: `npm install -g`. None is listed today: slashdocs is not on the npm registry
 * (`slashdocs` and `@slashdocs/cli` both answer 404), and every other program has a package manager or a release.
 */
const NPM: Partial<Record<LocalToolId, string>> = {};

/** The Linux package managers that install through `sudo`. */
export type SystemManager = 'apt-get' | 'dnf';

/**
 * What Debian and Ubuntu's apt and Fedora's dnf carry under the program's own name, chosen conservatively: kubectl,
 * Helm, glab and uv are not in the base repositories, and Fedora packages the AWS CLI apart from `awscli`.
 */
const SYSTEM: Partial<Record<LocalToolId, Partial<Record<SystemManager, string>>>> = {
  nginx: { 'apt-get': 'nginx', dnf: 'nginx' },
  docker: { 'apt-get': 'docker.io', dnf: 'moby-engine' },
  aws: { 'apt-get': 'awscli' },
  gh: { 'apt-get': 'gh', dnf: 'gh' },
};

/** How to get each program by hand where the console has no route on this OS. */
const BY_HAND: Partial<Record<LocalToolId, string>> = {
  docker: 'Install Docker Desktop or Docker Engine from docs.docker.com/get-docker',
  gcloud: 'Install the Google Cloud CLI from cloud.google.com/sdk/docs/install',
  nginx: 'Install nginx from nginx.org/en/download.html',
  slashdocs: 'Install the slashdocs CLI',
  npx: 'It comes with Node.js: install it from nodejs.org',
  'cursor-agent': "Install Cursor's CLI from cursor.com/cli",
  pup: 'Get it from github.com/datadog-labs/pup',
  bkt: 'Get it from github.com/avivsinai/bitbucket-cli',
};

const NEEDS_LINUX_BREW = 'Install Homebrew on Linux from brew.sh first';

/**
 * The route for `id` on this OS. macOS: Homebrew, as always. Linux: Homebrew on Linux when it is installed, else the
 * distribution's apt-get or dnf through the console's `sudo` while Administrator access is on, else the program's own
 * release, else the step to install Homebrew; without Administrator access nothing runs with sudo. Windows: winget, else the program's
 * own release. A program with none of these shows how to install it by hand.
 */
export function installRoute(
  id: LocalToolId,
  platform: string,
  hasBrew: boolean,
  arch: string = process.arch,
  /** The Linux package manager `sudo` can run, while Administrator access is on; null otherwise. */
  system: SystemManager | null = null,
): InstallRoute {
  const byHand = (fallback?: string): InstallRoute => ({
    kind: 'manual',
    hint: BY_HAND[id] ?? fallback ?? 'Install it by hand',
  });
  const release = RELEASES[id];
  const ownRelease = release !== undefined && release.asset('0', platform, arch) !== null;
  if (platform === 'darwin') {
    const args = MAC_BREW[id];
    if (args) return { kind: 'brew', args };
    return id === 'brew' ? byHand('Install Homebrew from brew.sh') : byHand();
  }
  if (platform === 'win32') {
    const wingetId = WINGET[id];
    if (wingetId) return { kind: 'winget', id: wingetId };
    if (release && ownRelease) return { kind: 'release', release };
    const pkg = NPM[id];
    if (pkg) return { kind: 'npm', pkg };
    return id === 'brew' ? byHand('Not used on Windows: the console installs with winget') : byHand();
  }
  const args = LINUX_BREW[id];
  if (args && hasBrew) return { kind: 'brew', args };
  const distro = system === null ? undefined : SYSTEM[id]?.[system];
  if (system !== null && distro !== undefined) return { kind: 'system', manager: system, pkg: distro };
  if (release && ownRelease) return { kind: 'release', release };
  const pkg = NPM[id];
  if (pkg) return { kind: 'npm', pkg };
  if (id === 'brew') return byHand('Install Homebrew on Linux from brew.sh');
  return args ? { kind: 'manual', hint: NEEDS_LINUX_BREW } : byHand();
}

/** Runs a program and hands on what it prints as it prints it; rejects when it fails, is missing or runs too long. */
export type Stream = (file: string, args: string[], onOutput: (text: string) => void) => Promise<void>;

const WINGET_BASE = ['--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements'];
/** What winget says when a package has no installer for the scope asked for. */
const NO_USER_INSTALLER = /No applicable installer found/i;

/**
 * `winget install` for the current user, where the package allows it; a package with only a machine-wide installer
 * is installed again without the scope, and Windows asks the operator to allow it.
 */
export async function wingetInstall(id: string, stream: Stream, onOutput: (text: string) => void): Promise<void> {
  let said = '';
  const hear = (text: string) => {
    said = (said + text).slice(-4000);
    onOutput(text);
  };
  try {
    await stream('winget', ['install', '--id', id, ...WINGET_BASE, '--scope', 'user'], hear);
  } catch (error) {
    if (!NO_USER_INSTALLER.test(said)) throw error;
    await stream('winget', ['install', '--id', id, ...WINGET_BASE], onOutput);
  }
}

const latestSchema = z.object({
  tag_name: z.string(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string() })),
});

/** Fetches a URL's body; rejects on a status that is not 2xx. Tests pass a fake GitHub. */
export type Download = (url: string) => Promise<Buffer>;

/** A download that has not finished by then has stalled: the install fails, and the queue moves on. */
const DOWNLOAD_MS = 10 * 60_000;

export const download: Download = async (url) => {
  const response = await fetch(url, {
    headers: { 'user-agent': 'ops-console', accept: '*/*' },
    signal: AbortSignal.timeout(DOWNLOAD_MS),
  });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

/**
 * Where a program from its own release goes: `~/.local/bin` on Linux; on Windows a folder of its own under the user's
 * Programs, apart from the console's install folder, which an uninstall deletes.
 */
export function userBinDir(
  platform: string = process.platform,
  home: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform !== 'win32') return path.posix.join(home, '.local', 'bin');
  const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
  return path.win32.join(local, 'Programs', 'ops-console-tools');
}

/**
 * Puts the Windows tools folder on the user's PATH, once. A fixed script: the folder comes in through an environment
 * variable, so no text of it is part of the script.
 */
export const USER_PATH_SCRIPT = [
  '$dir = $env:OPS_CONSOLE_TOOLS_DIR',
  "$path = [Environment]::GetEnvironmentVariable('Path', 'User')",
  "if (-not (@($path -split ';') -contains $dir)) { [Environment]::SetEnvironmentVariable('Path', ((@($path, $dir) | Where-Object { $_ }) -join ';'), 'User') }",
].join('; ');

/** Every file under `dir`, at any depth. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

/**
 * Installs a program from its latest GitHub release: the archive for this OS and CPU, checked against the release's
 * SHA-256 checksum, unpacked with `tar` (which reads a zip on Windows too), and its programs copied into `binDir`.
 */
export async function installRelease(
  release: Release,
  options: { platform: string; arch: string; binDir: string; download: Download; onOutput: (text: string) => void },
): Promise<void> {
  const { platform, arch, binDir, onOutput } = options;
  const api = `https://api.github.com/repos/${release.repo}/releases/latest`;
  const latest = latestSchema.parse(JSON.parse((await options.download(api)).toString('utf8')));
  const version = latest.tag_name.replace(/^v/, '');
  const name = release.asset(version, platform, arch);
  if (name === null) throw new Error(`${release.repo} has no build for this machine`);
  const url = (file: string) => {
    const found = latest.assets.find((asset) => asset.name === file);
    if (!found) throw new Error(`${release.repo} ${latest.tag_name} has no ${file}`);
    return found.browser_download_url;
  };
  onOutput(`Downloading ${name} from ${release.repo} ${latest.tag_name}\n`);
  const [archiveBytes, sums] = await Promise.all([
    options.download(url(name)),
    options.download(url(release.checksums(version))),
  ]);
  const expected = sums
    .toString('utf8')
    .split('\n')
    .map((line) => /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim()))
    .find((match) => match?.[2] === name)?.[1];
  if (expected === undefined) throw new Error(`the checksum file names no ${name}`);
  const actual = createHash('sha256').update(archiveBytes).digest('hex');
  if (actual.toLowerCase() !== expected.toLowerCase()) throw new Error(`${name} does not match its checksum`);
  onOutput('Checksum matches\n');
  const work = await mkdtemp(path.join(os.tmpdir(), 'ops-console-install-'));
  try {
    const file = path.join(work, name);
    await writeFile(file, archiveBytes);
    const unpacked = path.join(work, 'unpacked');
    await mkdir(unpacked);
    await execProgram('tar', ['-xf', file, '-C', unpacked], { timeout: 120_000 });
    const files = await filesUnder(unpacked);
    await mkdir(binDir, { recursive: true });
    for (const bin of release.bins) {
      const wanted = platform === 'win32' ? `${bin}.exe` : bin;
      const from = files.find((candidate) => path.basename(candidate) === wanted);
      if (from === undefined) throw new Error(`${name} holds no ${wanted}`);
      const to = path.join(binDir, wanted);
      await copyFile(from, to);
      if (platform !== 'win32') await chmod(to, 0o755);
      onOutput(`Installed ${to}\n`);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
