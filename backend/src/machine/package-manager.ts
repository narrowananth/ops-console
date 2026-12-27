import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LocalToolCommand, LocalToolId } from '@ops-console/shared';
import { z } from 'zod';
import { execProgram } from '../common/platform';
import { awsCpu, awsZipUrl } from './aws-cli';
import { unzip } from './unzip';

/**
 * How the console installs one program on this OS. Every route is fixed per program, so no text from a request reaches a
 * command. `manual` has no Install button: its hint says how to install it by hand, beside the program's commands.
 */
export type InstallRoute =
  | { kind: 'brew'; args: string[] }
  /** winget, and the program's own release for when winget fails. */
  | { kind: 'winget'; id: string; release?: Release }
  | { kind: 'release'; release: Release }
  | { kind: 'npm'; pkg: string }
  /** The distribution's own package manager through the console's `sudo`, while Administrator access is on. */
  | { kind: 'system'; manager: SystemManager; pkgs: string[] }
  /** AWS CLI v2 from AWS's signed zip, for the user. */
  | { kind: 'aws-cli' }
  | { kind: 'manual'; hint: string };

/** Where a release's files are: its version, and the address of each file by name. */
export type Published = { version: string; url: (file: string) => string };

/** Fetches a URL's body; rejects on a status that is not 2xx. Tests pass a fake publisher. */
export type Download = (url: string) => Promise<Buffer>;

/**
 * A program's own build, from its publisher: the file for this OS and CPU, checked against the SHA-256 the publisher
 * lists beside it. A `.tar.gz` or `.zip` is unpacked; any other file is the program itself.
 */
export type Release = {
  /** Who publishes it: a GitHub repo, or the vendor's download site. */
  from: string;
  /** The latest version and where its files are. */
  latest: (download: Download, platform: string, arch: string) => Promise<Published>;
  /** The file's name for a version, OS and CPU; null where the publisher has no build. */
  asset: (version: string, platform: string, arch: string) => string | null;
  /** The file listing the asset's SHA-256: `sha256  <asset>` lines, or the bare hash. */
  checksums: (version: string, asset: string) => string;
  /** The programs it holds, which go into the user's bin folder. */
  bins: string[];
};

/** The Linux package managers that install through `sudo`, each named for the distributions that use it. */
export type SystemManager = 'apt-get' | 'dnf' | 'pacman';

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

/** Homebrew on Linux, where the operator has it, takes the same formulae and taps, and no cask. */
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
  nginx: 'nginxinc.nginx',
};

/** Docker Desktop on Windows: shown to run, not installed by the console, since it needs WSL and a restart. */
const WINGET_BY_HAND: Partial<Record<LocalToolId, string>> = { docker: 'Docker.DockerDesktop' };

/** GoReleaser's names: `Linux`/`Windows` and `x86_64`/`arm64`, or lower case with `amd64`. */
const goArch = (arch: string, amd64 = 'x86_64') => (arch === 'x64' ? amd64 : arch === 'arm64' ? 'arm64' : null);
const goOs = (platform: string) => (platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : null);
const archive = (platform: string) => (platform === 'win32' ? 'zip' : 'tar.gz');
/** `linux` or `windows` with `amd64` or `arm64`, as Kubernetes, Helm, HashiCorp, OpenTofu, GitLab and GitHub name theirs. */
const goBuild = (platform: string, arch: string, separator: string) => {
  const [o, a] = [goOs(platform)?.toLowerCase(), goArch(arch, 'amd64')];
  return o && a ? `${o}${separator}${a}` : null;
};
/** For a program whose only Windows build is x86_64, which Windows on Arm runs too. */
const x64OnWindows = (platform: string, arch: string) =>
  goArch(arch) && platform === 'win32' ? 'x86_64' : goArch(arch);

/** A version a publisher names, before it goes into an address. */
const versionSchema = z.string().regex(/^v?\d+\.\d+\.\d+$/);

const githubLatestSchema = z.object({
  tag_name: versionSchema,
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string() })),
});

const json = async (download: Download, url: string): Promise<unknown> =>
  JSON.parse((await download(url)).toString('utf8'));

/** The latest release of a GitHub repo, its files by their asset names. */
async function githubLatest(repo: string, download: Download): Promise<Published & { tag: string }> {
  const latest = githubLatestSchema.parse(await json(download, `https://api.github.com/repos/${repo}/releases/latest`));
  return {
    version: latest.tag_name.replace(/^v/, ''),
    tag: latest.tag_name,
    url: (file) => {
      const found = latest.assets.find((asset) => asset.name === file);
      if (!found) throw new Error(`${repo} ${latest.tag_name} has no ${file}`);
      return found.browser_download_url;
    },
  };
}

const github = (repo: string, release: Omit<Release, 'from' | 'latest'>): Release => ({
  ...release,
  from: repo,
  latest: (download) => githubLatest(repo, download),
});

const gitlabLatestSchema = z.object({
  tag_name: versionSchema,
  assets: z.object({ links: z.array(z.object({ name: z.string(), direct_asset_url: z.string() })) }),
});

const hashicorpLatestSchema = z.object({ version: versionSchema, is_prerelease: z.boolean() });

/**
 * Builds checked against what each publisher serves for Linux and Windows (December 2026): github-mcp-server v2.4, pup
 * v3.4, bkt v0.46, gh v2.108, uv 0.14 and OpenTofu v1.13 on GitHub; kubectl v1.38 on dl.k8s.io (its `.sha256` holds the
 * bare hash); Helm v4.3 on get.helm.sh (`.sha256sum` beside each archive); Terraform 1.17 on releases.hashicorp.com
 * (`SHA256SUMS`); glab v1.141 on gitlab.com (`checksums.txt`).
 */
const RELEASES: Partial<Record<LocalToolId, Release>> = {
  'github-mcp-server': github('github/github-mcp-server', {
    asset: (_v, platform, arch) => {
      const [o, a] = [goOs(platform), goArch(arch)];
      return o && a ? `github-mcp-server_${o}_${a}.${archive(platform)}` : null;
    },
    checksums: (v) => `github-mcp-server_${v}_checksums.txt`,
    bins: ['github-mcp-server'],
  }),
  pup: github('datadog-labs/pup', {
    asset: (v, platform, arch) => {
      const [o, a] = [goOs(platform), x64OnWindows(platform, arch)];
      return o && a ? `pup_${v}_${o}_${a}.${archive(platform)}` : null;
    },
    checksums: (v) => `pup_${v}_checksums.txt`,
    bins: ['pup'],
  }),
  bkt: github('avivsinai/bitbucket-cli', {
    asset: (v, platform, arch) => {
      const [o, a] = [goOs(platform)?.toLowerCase(), x64OnWindows(platform, arch)];
      return o && a ? `bkt_${v}_${o}_${a}.${archive(platform)}` : null;
    },
    checksums: () => 'checksums.txt',
    bins: ['bkt'],
  }),
  gh: github('cli/cli', {
    asset: (v, platform, arch) => {
      const build = goBuild(platform, arch, '_');
      return build && `gh_${v}_${build}.${archive(platform)}`;
    },
    checksums: (v) => `gh_${v}_checksums.txt`,
    bins: ['gh'],
  }),
  uvx: github('astral-sh/uv', {
    asset: (_v, platform, arch) => {
      const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : null;
      if (cpu === null) return null;
      if (platform === 'win32') return `uv-${cpu}-pc-windows-msvc.zip`;
      return platform === 'linux' ? `uv-${cpu}-unknown-linux-gnu.tar.gz` : null;
    },
    checksums: () => 'sha256.sum',
    bins: ['uv', 'uvx'],
  }),
  tofu: github('opentofu/opentofu', {
    asset: (v, platform, arch) => {
      const build = goBuild(platform, arch, '_');
      return build && `tofu_${v}_${build}.${archive(platform)}`;
    },
    checksums: (v) => `tofu_${v}_SHA256SUMS`,
    bins: ['tofu'],
  }),
  kubectl: {
    from: 'dl.k8s.io',
    latest: async (download, platform, arch) => {
      const tag = versionSchema.parse((await download('https://dl.k8s.io/release/stable.txt')).toString('utf8').trim());
      const build = goBuild(platform, arch, '/');
      return {
        version: tag.replace(/^v/, ''),
        url: (file) => `https://dl.k8s.io/release/${tag}/bin/${build}/${file}`,
      };
    },
    asset: (_v, platform, arch) => {
      if (goBuild(platform, arch, '/') === null) return null;
      return platform === 'win32' ? 'kubectl.exe' : 'kubectl';
    },
    checksums: (_v, asset) => `${asset}.sha256`,
    bins: ['kubectl'],
  },
  helm: {
    from: 'get.helm.sh',
    latest: async (download) => {
      const { version } = await githubLatest('helm/helm', download);
      return { version, url: (file) => `https://get.helm.sh/${file}` };
    },
    asset: (v, platform, arch) => {
      const build = goBuild(platform, arch, '-');
      return build && `helm-v${v}-${build}.${archive(platform)}`;
    },
    checksums: (_v, asset) => `${asset}.sha256sum`,
    bins: ['helm'],
  },
  terraform: {
    from: 'releases.hashicorp.com',
    latest: async (download) => {
      const latest = hashicorpLatestSchema.parse(
        await json(download, 'https://api.releases.hashicorp.com/v1/releases/terraform/latest'),
      );
      if (latest.is_prerelease) throw new Error('HashiCorp names a prerelease as the latest Terraform');
      const version = latest.version.replace(/^v/, '');
      return { version, url: (file) => `https://releases.hashicorp.com/terraform/${version}/${file}` };
    },
    asset: (v, platform, arch) => {
      const build = goBuild(platform, arch, '_');
      return build && `terraform_${v}_${build}.zip`;
    },
    checksums: (v) => `terraform_${v}_SHA256SUMS`,
    bins: ['terraform'],
  },
  glab: {
    from: 'gitlab.com/gitlab-org/cli',
    latest: async (download) => {
      const latest = gitlabLatestSchema.parse(
        await json(download, 'https://gitlab.com/api/v4/projects/gitlab-org%2Fcli/releases/permalink/latest'),
      );
      return {
        version: latest.tag_name.replace(/^v/, ''),
        url: (file) => {
          const found = latest.assets.links.find((link) => link.name === file);
          if (!found) throw new Error(`glab ${latest.tag_name} has no ${file}`);
          return found.direct_asset_url;
        },
      };
    },
    asset: (v, platform, arch) => {
      const build = goBuild(platform, arch, '_');
      return build && `glab_${v}_${build}.${archive(platform)}`;
    },
    checksums: () => 'checksums.txt',
    bins: ['glab'],
  },
};

/**
 * Programs only npm carries, by package: `npm install -g`. None is listed today: slashdocs is not on the npm registry
 * (`slashdocs` and `@slashdocs/cli` both answer 404), and every other program has a package manager or a release.
 */
const NPM: Partial<Record<LocalToolId, string>> = {};

/**
 * The distributions' own packages where they keep up with the program, by package manager. Checked against Arch's
 * [extra] and Fedora 44 (December 2026); Debian and Ubuntu carry only nginx, Docker and Node.js current enough. Fedora's
 * `nodejs` and `npm` are not checked: Fedora ships Node by major version, and these are the names its docs give.
 */
const SYSTEM: Partial<Record<LocalToolId, Partial<Record<SystemManager, string[]>>>> = {
  nginx: { 'apt-get': ['nginx'], dnf: ['nginx'], pacman: ['nginx'] },
  docker: { 'apt-get': ['docker.io'], dnf: ['moby-engine'], pacman: ['docker'] },
  kubectl: { pacman: ['kubectl'] },
  helm: { dnf: ['helm'], pacman: ['helm'] },
  terraform: { pacman: ['terraform'] },
  tofu: { pacman: ['opentofu'] },
  az: { dnf: ['azure-cli'], pacman: ['azure-cli'] },
  gh: { dnf: ['gh'], pacman: ['github-cli'] },
  glab: { pacman: ['glab'] },
  uvx: { dnf: ['uv'], pacman: ['uv'] },
  npx: { 'apt-get': ['nodejs', 'npm'], dnf: ['nodejs', 'npm'], pacman: ['nodejs', 'npm'] },
};

/** How to get each program by hand where the console has no route on this OS. */
const BY_HAND: Partial<Record<LocalToolId, string>> = {
  docker: 'Install Docker Desktop or Docker Engine from docs.docker.com/get-docker',
  gcloud: 'Install the Google Cloud CLI from cloud.google.com/sdk/docs/install',
  az: 'Install the Azure CLI from learn.microsoft.com/cli/azure/install-azure-cli',
  nginx: 'Install nginx from nginx.org/en/download.html',
  slashdocs: 'Install the slashdocs CLI',
  npx: 'It comes with Node.js: install it from nodejs.org',
  'cursor-agent': "Install Cursor's CLI from cursor.com/cli",
  pup: 'Get it from github.com/datadog-labs/pup',
  bkt: 'Get it from github.com/avivsinai/bitbucket-cli',
};

/** What a Linux distribution with this package manager has, and whether the console's `sudo` can run it. */
export type LinuxSystem = { manager: SystemManager | null; sudo: boolean };

const NO_LINUX: LinuxSystem = { manager: null, sudo: false };

/**
 * The route for `id` on this OS. macOS: Homebrew, as always. Windows: winget, with the program's own release for when
 * winget fails, else that release alone. Linux: Homebrew on Linux only where the operator has it; else the
 * distribution's package through the console's `sudo` while Administrator access is on; else AWS's or the program's own
 * build into the user's folders. A program with none of these shows how to install it by hand.
 */
export function installRoute(
  id: LocalToolId,
  platform: string,
  hasBrew: boolean,
  arch: string = process.arch,
  linux: LinuxSystem = NO_LINUX,
): InstallRoute {
  const byHand = (fallback?: string): InstallRoute => ({
    kind: 'manual',
    hint: BY_HAND[id] ?? fallback ?? 'Install it by hand',
  });
  const published = RELEASES[id];
  const release = published?.asset('0.0.0', platform, arch) ? published : undefined;
  if (platform === 'darwin') {
    const args = MAC_BREW[id];
    if (args) return { kind: 'brew', args };
    return id === 'brew' ? byHand('Install Homebrew from brew.sh') : byHand();
  }
  if (platform === 'win32') {
    const wingetId = WINGET[id];
    if (wingetId) return { kind: 'winget', id: wingetId, release };
    if (release) return { kind: 'release', release };
    const pkg = NPM[id];
    if (pkg) return { kind: 'npm', pkg };
    return id === 'brew' ? byHand('Not used on Windows: the console installs with winget') : byHand();
  }
  const args = LINUX_BREW[id];
  if (args && hasBrew) return { kind: 'brew', args };
  const pkgs = linux.manager === null ? undefined : SYSTEM[id]?.[linux.manager];
  if (linux.manager !== null && pkgs !== undefined && linux.sudo)
    return { kind: 'system', manager: linux.manager, pkgs };
  if (id === 'aws' && awsCpu(arch) !== null) return { kind: 'aws-cli' };
  if (release) return { kind: 'release', release };
  const pkg = NPM[id];
  if (pkg) return { kind: 'npm', pkg };
  if (id === 'brew') return byHand('Optional on Linux: the console installs every program without it');
  if (pkgs !== undefined)
    return { kind: 'manual', hint: `Turn Administrator access on to install it with ${linux.manager}` };
  return byHand();
}

const BREW_SCRIPT = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

/** The line that installs `pkgs` with a distribution's package manager. */
function systemCommand(manager: SystemManager, pkgs: string[]): LocalToolCommand {
  const names = pkgs.join(' ');
  if (manager === 'apt-get') {
    return { label: 'apt', command: `sudo apt-get update && sudo apt-get install -y ${names}` };
  }
  if (manager === 'dnf') return { label: 'dnf', command: `sudo dnf install -y ${names}` };
  return { label: 'pacman', command: `sudo pacman -S --needed --noconfirm ${names}` };
}

/**
 * Each vendor's own Linux steps, copied from its install guide (December 2026): kubernetes.io, helm.sh, opentofu.org,
 * developer.hashicorp.com, docs.aws.amazon.com, learn.microsoft.com, cloud.google.com, docs.docker.com, the GitHub CLI's
 * install_linux.md, docs.astral.sh and brew.sh. Cursor's is the script cursor.com/install serves; its guide did not load.
 */
function vendorLinux(id: LocalToolId, arch: string, manager: SystemManager | null): LocalToolCommand[] {
  const k8s = goArch(arch, 'amd64');
  const aws = awsCpu(arch);
  switch (id) {
    case 'kubectl':
      return k8s
        ? [
            {
              label: 'Kubernetes',
              command: [
                `curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/${k8s}/kubectl"`,
                'chmod +x kubectl',
                'mkdir -p ~/.local/bin',
                'mv ./kubectl ~/.local/bin/kubectl',
              ].join('\n'),
            },
          ]
        : [];
    case 'helm':
      return [
        {
          label: 'Helm',
          command: [
            'curl -fsSL -o get_helm.sh https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-4',
            'chmod 700 get_helm.sh',
            './get_helm.sh',
          ].join('\n'),
        },
      ];
    case 'tofu':
      return [
        {
          label: 'OpenTofu',
          command: [
            "curl --proto '=https' --tlsv1.2 -fsSL https://get.opentofu.org/install-opentofu.sh -o install-opentofu.sh",
            'chmod +x install-opentofu.sh',
            './install-opentofu.sh --install-method standalone',
            'rm -f install-opentofu.sh',
          ].join('\n'),
        },
      ];
    case 'terraform':
      if (manager === 'apt-get') {
        return [
          {
            label: 'HashiCorp',
            command: [
              'wget -O - https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg',
              `echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(grep -oP '(?<=UBUNTU_CODENAME=).*' /etc/os-release || lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/hashicorp.list`,
              'sudo apt update && sudo apt install terraform',
            ].join('\n'),
          },
        ];
      }
      if (manager === 'dnf') {
        return [
          {
            label: 'HashiCorp',
            command: [
              'wget -O- https://rpm.releases.hashicorp.com/fedora/hashicorp.repo | sudo tee /etc/yum.repos.d/hashicorp.repo',
              'sudo dnf -y install terraform',
            ].join('\n'),
          },
        ];
      }
      return [];
    case 'aws':
      return aws
        ? [
            {
              label: 'AWS',
              command: [
                `curl "${awsZipUrl(aws)}" -o "awscliv2.zip"`,
                'unzip awscliv2.zip',
                './aws/install -i ~/.local/aws-cli -b ~/.local/bin',
              ].join('\n'),
            },
          ]
        : [];
    case 'az':
      if (manager === 'apt-get') {
        return [
          {
            label: 'Microsoft',
            command: "curl -fsSL 'https://azurecliprod.blob.core.windows.net/$root/deb_install.sh' | sudo bash",
          },
        ];
      }
      return manager === 'dnf' || manager === 'pacman'
        ? []
        : [{ label: 'Microsoft', command: 'curl -L https://aka.ms/InstallAzureCli | bash' }];
    case 'gcloud':
      return [{ label: 'Google', command: 'curl https://sdk.cloud.google.com | bash' }];
    case 'docker':
      return [
        { label: 'Docker', command: 'curl -fsSL https://get.docker.com -o get-docker.sh\nsudo sh get-docker.sh' },
      ];
    case 'gh':
      return manager === 'apt-get'
        ? [
            {
              label: 'GitHub',
              command: [
                '(type -p wget >/dev/null || (sudo apt update && sudo apt install wget -y)) \\',
                '\t&& sudo mkdir -p -m 755 /etc/apt/keyrings \\',
                '\t&& out=$(mktemp) && wget -nv -O$out https://cli.github.com/packages/githubcli-archive-keyring.gpg \\',
                '\t&& cat $out | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null \\',
                '\t&& sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \\',
                '\t&& sudo mkdir -p -m 755 /etc/apt/sources.list.d \\',
                '\t&& echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null \\',
                '\t&& sudo apt update \\',
                '\t&& sudo apt install gh -y',
              ].join('\n'),
            },
          ]
        : [];
    case 'uvx':
      return [{ label: 'Astral', command: 'curl -LsSf https://astral.sh/uv/install.sh | sh' }];
    case 'cursor-agent':
      return [{ label: 'Cursor', command: 'curl https://cursor.com/install -fsS | bash' }];
    case 'brew':
      return [{ label: 'Homebrew', command: BREW_SCRIPT }];
    default:
      return [];
  }
}

/** The vendors' own Windows steps, from cloud.google.com/sdk/docs/install and the script cursor.com/install serves. */
const VENDOR_WINDOWS: Partial<Record<LocalToolId, LocalToolCommand>> = {
  gcloud: {
    label: 'Google, in PowerShell',
    command: [
      '(New-Object Net.WebClient).DownloadFile("https://dl.google.com/dl/cloudsdk/channels/rapid/GoogleCloudSDKInstaller.exe", "$env:Temp\\GoogleCloudSDKInstaller.exe")',
      '& $env:Temp\\GoogleCloudSDKInstaller.exe',
    ].join('\n'),
  },
  'cursor-agent': { label: 'Cursor, in PowerShell', command: "irm 'https://cursor.com/install?win32=true' | iex" },
};

/**
 * The commands that install `id` on this OS, CPU and distribution, from each vendor's own guide, for the operator to
 * run in a terminal. They are shown, never run: the console installs only by the fixed routes above.
 */
export function installCommands(
  id: LocalToolId,
  platform: string,
  arch: string = process.arch,
  manager: SystemManager | null = null,
): LocalToolCommand[] {
  if (platform === 'darwin') {
    if (id === 'brew') return [{ label: 'Homebrew', command: BREW_SCRIPT }];
    const args = MAC_BREW[id];
    if (args) return [{ label: 'Homebrew', command: `brew ${args.join(' ')}` }];
    return id === 'npx' ? [{ label: 'Homebrew', command: 'brew install node' }] : [];
  }
  if (platform === 'win32') {
    const wingetId = WINGET[id] ?? WINGET_BY_HAND[id];
    const winget = wingetId ? [{ label: 'winget', command: `winget install --id ${wingetId} --exact` }] : [];
    const vendor = VENDOR_WINDOWS[id];
    return vendor ? [...winget, vendor] : winget;
  }
  const pkgs = manager === null ? undefined : SYSTEM[id]?.[manager];
  const distro = manager !== null && pkgs !== undefined ? [systemCommand(manager, pkgs)] : [];
  return [...distro, ...vendorLinux(id, arch, manager)];
}

/** The package manager a Linux distribution uses, from `/etc/os-release`'s ID and ID_LIKE; null when none is known. */
export function linuxManager(osRelease: string): SystemManager | null {
  const field = (key: string) =>
    new RegExp(`^${key}=(.*)$`, 'm')
      .exec(osRelease)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .toLowerCase() ?? '';
  const ids = [field('ID'), ...field('ID_LIKE').split(/\s+/)].filter(Boolean);
  for (const id of ids) {
    if (id === 'debian' || id === 'ubuntu') return 'apt-get';
    if (id === 'fedora' || id === 'rhel' || id === 'centos') return 'dnf';
    if (id === 'arch') return 'pacman';
  }
  return null;
}

/** Runs a program and hands on what it prints as it prints it; rejects when it fails, is missing or runs too long. */
export type Stream = (file: string, args: string[], onOutput: (text: string) => void) => Promise<void>;

/** A program that ran and ended with a code other than 0. Windows writes its own codes, all above 0xffff, in hex. */
export class ExitCodeError extends Error {
  constructor(
    program: string,
    readonly code: number | null,
  ) {
    super(`${program} exited with code ${code !== null && code > 0xffff ? `0x${code.toString(16)}` : code}`);
  }
}

const WINGET_BASE = ['--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements'];
/** The package has no installer for the scope asked for. */
const WINGET_NO_INSTALLER = 0x8a150010;
/** winget refuses a portable package for the user from an elevated process, which the daemon is by default (ADR 0015). */
const WINGET_USER_SCOPE_ELEVATED = 0x8a15007d;

/** What winget's exit codes mean, from winget-cli's doc/windows/package-manager/winget/returnCodes.md. */
const WINGET_REASONS = new Map<number | null, string>([
  [0x8a150006, "the vendor's own installer failed"],
  [WINGET_NO_INSTALLER, 'the package has no installer for this PC'],
  [0x8a150011, 'the download does not match its checksum'],
  [0x8a15002b, 'the package is installed already, but not where the console looks'],
  [0x8a15003a, "your organization's policy blocks it"],
  [0x8a150102, 'another install is running: try again once it ends'],
  [0x8a150105, 'the disk is full'],
  [0x8a150109, 'restart Windows to finish the install'],
  [0x8a15010a, 'restart Windows, then try again'],
  [0x8a15010c, 'the install was cancelled'],
  [0x8a15010f, "your organization's policy blocks it"],
]);
/** A policy's no and the operator's: the program's own release does not go around them. */
const WINGET_REFUSED = new Set<number | null>([0x8a15003a, 0x8a15010c, 0x8a15010f]);

/** Whether winget failed because the operator or a policy said no. */
export const wingetRefused = (error: unknown) =>
  error instanceof Error && error.cause instanceof ExitCodeError && WINGET_REFUSED.has(error.cause.code);

/**
 * `winget install` for the current user, where the package allows it. A portable package goes machine-wide when the
 * daemon is elevated, and a package with only a machine-wide installer is installed again without the scope.
 */
export async function wingetInstall(id: string, stream: Stream, onOutput: (text: string) => void): Promise<void> {
  const install = (...scope: string[]) => stream('winget', ['install', '--id', id, ...WINGET_BASE, ...scope], onOutput);
  try {
    await install('--scope', 'user').catch((error: unknown) => {
      const code = error instanceof ExitCodeError ? error.code : null;
      if (code === WINGET_USER_SCOPE_ELEVATED) return install('--scope', 'machine');
      if (code === WINGET_NO_INSTALLER) return install();
      throw error;
    });
  } catch (error) {
    const reason = error instanceof ExitCodeError ? WINGET_REASONS.get(error.code) : undefined;
    throw reason === undefined ? error : new Error(`winget: ${reason}`, { cause: error });
  }
}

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

/** The SHA-256 a checksum file gives `name`: its `sha256  <name>` line, or the file's one bare hash. */
function checksumOf(sums: string, name: string): string | undefined {
  const lines = sums.split('\n').map((line) => line.trim());
  const listed = lines.map((line) => /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line)).find((match) => match?.[2] === name);
  if (listed) return listed[1];
  const bare = lines.filter(Boolean);
  return bare.length === 1 && /^[0-9a-f]{64}$/i.test(bare[0] ?? '') ? bare[0] : undefined;
}

/**
 * Installs a program from its publisher's latest build for this OS and CPU, checked against the SHA-256 the publisher
 * lists, and copies its programs into `binDir`. A `.tar.gz` unpacks with `tar`; a zip unpacks in the daemon, since Linux
 * may lack `unzip` and Git's `tar`, which reads no zip, may come first on a Windows PATH. Any other file is the program
 * itself.
 */
export async function installRelease(
  release: Release,
  options: { platform: string; arch: string; binDir: string; download: Download; onOutput: (text: string) => void },
): Promise<void> {
  const { platform, arch, binDir, onOutput } = options;
  const published = await release.latest(options.download, platform, arch);
  const name = release.asset(published.version, platform, arch);
  if (name === null) throw new Error(`${release.from} has no build for this machine`);
  onOutput(`Downloading ${name} from ${release.from}, version ${published.version}\n`);
  const [bytes, sums] = await Promise.all([
    options.download(published.url(name)),
    options.download(published.url(release.checksums(published.version, name))),
  ]);
  const expected = checksumOf(sums.toString('utf8'), name);
  if (expected === undefined) throw new Error(`the checksum file names no ${name}`);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual.toLowerCase() !== expected.toLowerCase()) throw new Error(`${name} does not match its checksum`);
  onOutput('Checksum matches\n');
  const work = await mkdtemp(path.join(os.tmpdir(), 'ops-console-install-'));
  try {
    const unpacked = path.join(work, 'unpacked');
    await mkdir(unpacked);
    if (name.endsWith('.zip')) await unzip(bytes, unpacked);
    else if (name.endsWith('.tar.gz')) {
      const file = path.join(work, name);
      await writeFile(file, bytes);
      await execProgram('tar', ['-xf', file, '-C', unpacked], { timeout: 120_000 });
    } else await writeFile(path.join(unpacked, name), bytes);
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
