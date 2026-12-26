import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
  CONNECTOR_NAMES,
  ConnectorId,
  ErrorCode,
  LOCAL_TOOL_IDS,
  type LocalTool,
  type LocalToolCommand,
  type LocalToolId,
  type LocalToolItem,
  PROGRAM_IDS,
} from '@ops-console/shared';
import { LocalToolsNote } from '../agent/local-tools-note';
import { adminBin, withAdminPath } from '../common/admin-path';
import { ApiError, validationFailed } from '../common/errors';
import { readListeners } from '../common/listeners';
import { defaultShell, execProgram, findOnPath, killTree, spawnProgram } from '../common/platform';
import { STORE, type Store } from '../db/store';
import { powershell } from '../processes/powershell';
import { installAwsCli } from './aws-cli';
import {
  download,
  ExitCodeError,
  type InstallRoute,
  installCommands,
  installRelease,
  installRoute,
  type LinuxSystem,
  linuxManager,
  type Release,
  type SystemManager,
  USER_PATH_SCRIPT,
  userBinDir,
  wingetInstall,
  wingetRefused,
} from './package-manager';
import { registryPath } from './windows-path';

const run = promisify(execFile);

/** How long one tool may take to answer. */
const CHECK_MS = 8_000;
/** The Python CLIs (`az`, `gcloud`) start slowly: `az --version` took 12 s cold on an M-series Mac. */
const SLOW_CHECK_MS = 45_000;
const INSTALL_MS = 10 * 60_000;
/** How many of Homebrew's last lines a row keeps, and how long each may be. */
const OUTPUT_LINES = 8;
const OUTPUT_LINE_CHARS = 300;
const HOMEBREW_MISSING = 'Homebrew is missing: install it from brew.sh, then try again';
const SUDO_MISSING = 'sudo is missing: turn Administrator access on again, then try again';
const NPM_MISSING = 'npm is missing: install Node.js from nodejs.org, then try again';
const WINGET_MISSING = 'winget is missing: install App Installer from the Microsoft Store, then try again';

/** How long a process group has to stop after SIGTERM before SIGKILL, and again after SIGKILL. */
const STOP_GRACE_MS = 2_000;

const took = (ms: number) =>
  `took longer than ${ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${ms / 1000} s` : `${ms / 60_000} min`}`;

/** Sends `signal` to every process in the group; a group with none left is already stopped. */
function signalGroup(group: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
}

/** Waits up to `ms` for the group to have no process left. */
async function groupGone(group: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (signalGroup(group, 0)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/** SIGTERM to the group, then SIGKILL to what is left; answers once none of it runs. */
async function stopGroup(group: number): Promise<void> {
  signalGroup(group, 'SIGTERM');
  if (await groupGone(group, STOP_GRACE_MS)) return;
  signalGroup(group, 'SIGKILL');
  await groupGone(group, STOP_GRACE_MS);
}

/** Runs a tool and answers what it printed; `timeoutMs` is how long it may take, 8 seconds when left out. */
type Exec = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs?: number) => Promise<string>;

export const LOCAL_TOOLS_ENV = Symbol('LOCAL_TOOLS_ENV');

/** One socket a program listens on: its command name, the port, and the address it is bound to (`127.0.0.1`, `*`, `[::1]`). */
export interface Listener {
  command: string;
  port: number;
  address: string;
}

/** What a scan needs from the machine: the PATH of the operator's login shell, and a way to run a tool. Tests pass fakes. */
export interface LocalToolsHost {
  /** The PATH a terminal of the operator has, which the daemon's own, from launchd, does not. */
  loginPath(): Promise<string>;
  exec: Exec;
  /** The OS the tools are on, which picks each program's install route. */
  platform: string;
  /**
   * Installs a program by its route (`brew`, `winget` or the program's own release), handing on what it prints as it
   * prints it; rejects when it fails, the package manager is missing, or it runs too long.
   */
  install(route: InstallRoute, env: NodeJS.ProcessEnv, onOutput: (text: string) => void): Promise<void>;
  /** The programs listening on TCP ports; empty when it cannot be read. */
  listeners(): Promise<Listener[]>;
  /** Where nginx keeps its logs: Homebrew's folders on macOS, Apple silicon's first; `/var/log/nginx` on Linux. */
  nginxLogFolders: readonly string[];
  /** Linux's `/etc/os-release`, which names the distribution; empty where there is none. */
  osRelease?(): Promise<string>;
}

/** Reads `lsof -F pcn`: a `p` line starts a process, `c` names its command, each `n` is `address:port`. */
export function parseListeners(text: string): Listener[] {
  const found: Listener[] = [];
  let command = '';
  for (const line of text.split('\n')) {
    const value = line.slice(1);
    if (line.startsWith('p')) command = '';
    else if (line.startsWith('c')) command = value;
    else if (line.startsWith('n') && command) {
      const split = value.lastIndexOf(':');
      const port = Number(value.slice(split + 1));
      if (split > 0 && Number.isInteger(port)) found.push({ command, port, address: value.slice(0, split) });
    }
  }
  return found;
}

/** Where each OS keeps its tools beyond the login PATH. Windows installers put theirs under Program Files. */
export function usualFolders(platform: string, env: NodeJS.ProcessEnv): string[] {
  const home = os.homedir();
  // Homebrew on Linux, and the user's bin folder the console installs a release into.
  if (platform === 'linux') {
    return [
      '/usr/local/bin',
      '/usr/bin',
      '/home/linuxbrew/.linuxbrew/bin',
      path.posix.join(home, '.linuxbrew', 'bin'),
      userBinDir(platform),
    ];
  }
  if (platform !== 'win32') return [];
  const programs = env.ProgramFiles || 'C:\\Program Files';
  const programs32 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    ...[
      'Docker\\Docker\\resources\\bin',
      'Amazon\\AWSCLIV2',
      'Microsoft SDKs\\Azure\\CLI2\\wbin',
      'GitHub CLI',
      'Git\\cmd',
      'nodejs',
      'glab',
      // winget's links to the portable packages it installs machine-wide; the user's are below.
      'WinGet\\Links',
    ].map((folder) => `${programs}\\${folder}`),
    `${local}\\Microsoft\\WinGet\\Links`,
    // gcloud's installs for every user and for one, and Cursor's own installer.
    `${programs32}\\Google\\Cloud SDK\\google-cloud-sdk\\bin`,
    `${local}\\Google\\Cloud SDK\\google-cloud-sdk\\bin`,
    `${local}\\cursor-agent`,
    userBinDir(platform, home, env),
  ];
}

/** Reads the PATH from the operator's login shell, as their terminal builds it, and the OS's usual tool folders. */
export class MachineHost implements LocalToolsHost {
  readonly nginxLogFolders: readonly string[];

  constructor(readonly platform: string = process.platform) {
    this.nginxLogFolders =
      platform === 'darwin'
        ? ['/opt/homebrew/var/log/nginx', '/usr/local/var/log/nginx']
        : platform === 'linux'
          ? ['/var/log/nginx']
          : [];
  }

  /**
   * Windows has no login shell to ask: its PATH is the registry's as it is now, so a program installed since the daemon
   * started is found, then the daemon's own.
   */
  async loginPath(): Promise<string> {
    const windows = this.platform === 'win32';
    const login = windows ? `${await registryPath()};${process.env.PATH ?? ''}` : await this.shellPath();
    const separator = windows ? ';' : ':';
    const folders = [...login.split(separator), ...usualFolders(this.platform, process.env)].filter(Boolean);
    return [...new Set(folders)].join(separator);
  }

  private async shellPath(): Promise<string> {
    try {
      const { stdout } = await run(defaultShell(this.platform), ['-ilc', 'printf "\\n__PATH__%s__PATH__\\n" "$PATH"'], {
        timeout: CHECK_MS,
      });
      return /__PATH__(.*)__PATH__/.exec(stdout)?.[1] || (process.env.PATH ?? '');
    } catch {
      return process.env.PATH ?? '';
    }
  }

  async osRelease(): Promise<string> {
    if (this.platform !== 'linux') return '';
    for (const file of ['/etc/os-release', '/usr/lib/os-release']) {
      const text = await readFile(file, 'utf8').catch(() => null);
      if (text !== null) return text;
    }
    return '';
  }

  async exec(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = CHECK_MS): Promise<string> {
    try {
      const { stdout, stderr } = await execProgram(file, args, { env, timeout: timeoutMs, maxBuffer: 1024 * 1024 });
      return `${stdout}${stderr}`;
    } catch (error) {
      // A tool that ran out of time reads as that, not as "Command failed" with the tool's path.
      if ((error as { killed?: boolean }).killed) throw new Error(took(timeoutMs));
      throw error;
    }
  }

  async install(route: InstallRoute, env: NodeJS.ProcessEnv, onOutput: (text: string) => void): Promise<void> {
    await this.installBy(route, env, onOutput);
    // What the install added to Windows' PATH reaches the commands the daemon starts from now on.
    if (this.platform === 'win32')
      process.env.PATH = pathWithUsualFolders('win32', { ...process.env, PATH: await this.loginPath() });
  }

  private async installBy(
    route: InstallRoute,
    env: NodeJS.ProcessEnv,
    onOutput: (text: string) => void,
  ): Promise<void> {
    if (route.kind === 'brew') return this.brew(route.args, env, onOutput);
    if (route.kind === 'winget') {
      try {
        return await wingetInstall(
          route.id,
          (file, args, out) => this.stream(file, args, env, out, INSTALL_MS, WINGET_MISSING),
          onOutput,
        );
      } catch (error) {
        if (route.release === undefined || wingetRefused(error)) throw error;
        onOutput(`${error instanceof Error ? error.message : String(error)}\n`);
        return this.release(route.release, onOutput);
      }
    }
    if (route.kind === 'npm') {
      return this.stream('npm', ['install', '--global', route.pkg], env, onOutput, INSTALL_MS, NPM_MISSING);
    }
    if (route.kind === 'system') {
      // `sudo` is the console's own, first on this PATH: it asks nothing. apt's package lists may be missing or stale.
      const sudo = (args: string[]) => this.stream('sudo', args, env, onOutput, INSTALL_MS, SUDO_MISSING);
      if (route.manager === 'pacman') return sudo(['pacman', '-S', '--needed', '--noconfirm', ...route.pkgs]);
      if (route.manager === 'apt-get') await sudo(['apt-get', 'update']);
      return sudo([route.manager, 'install', '-y', ...route.pkgs]);
    }
    if (route.kind === 'aws-cli') {
      return installAwsCli({
        arch: process.arch,
        home: os.homedir(),
        binDir: userBinDir(this.platform),
        download,
        run: (file, args) => this.stream(file, args, env, onOutput, INSTALL_MS, `${file} is missing`),
        onOutput,
      });
    }
    if (route.kind === 'release') return this.release(route.release, onOutput);
    throw new Error(route.hint);
  }

  private async release(release: Release, onOutput: (text: string) => void): Promise<void> {
    const binDir = userBinDir(this.platform);
    await installRelease(release, { platform: this.platform, arch: process.arch, binDir, download, onOutput });
    // The tools folder goes on the user's PATH once, so a terminal opened later finds what is in it too.
    if (this.platform === 'win32') await powershell(USER_PATH_SCRIPT, 30_000, { OPS_CONSOLE_TOOLS_DIR: binDir });
  }

  brew(
    args: string[],
    env: NodeJS.ProcessEnv,
    onOutput: (text: string) => void,
    timeoutMs = INSTALL_MS,
  ): Promise<void> {
    return this.stream(
      'brew',
      args,
      { ...env, HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' },
      onOutput,
      timeoutMs,
      HOMEBREW_MISSING,
    );
  }

  /** Runs a package manager, handing on what it prints; `missing` is what a missing one reads as. */
  private stream(
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    onOutput: (text: string) => void,
    timeoutMs: number,
    missing: string,
  ): Promise<void> {
    // Process groups belong to the OS the daemon runs on, whichever OS's tools this host reads.
    const windows = process.platform === 'win32';
    const name = path.basename(file);
    return new Promise((resolve, reject) => {
      // Its own process group, so running out of time stops what it started (a download, a build) as well. Windows has
      // no groups: the tree is ended with taskkill.
      const child = spawnProgram(file, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: !windows,
        windowsHide: true,
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        const group = child.pid;
        if (group === undefined) return;
        if (windows) {
          killTree(group, 'SIGKILL');
          reject(new Error(took(timeoutMs)));
        } else void stopGroup(group).then(() => reject(new Error(took(timeoutMs))));
      }, timeoutMs);
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8');
        stream.on('data', onOutput);
      }
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(error.code === 'ENOENT' ? new Error(missing) : error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        if (timedOut) return;
        if (code === 0) resolve();
        else reject(signal ? new Error(`${name} stopped (signal ${signal})`) : new ExitCodeError(name, code));
      });
    });
  }

  /** From `lsof` on macOS; from `ss` (or `lsof`) on Linux and `Get-NetTCPConnection` on Windows. */
  async listeners(): Promise<Listener[]> {
    if (this.platform !== 'darwin') return readListeners(this.platform).catch(() => []);
    const args = ['+c', '0', '-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'];
    try {
      const { stdout } = await run('/usr/sbin/lsof', args, {
        timeout: CHECK_MS,
        maxBuffer: 10 * 1024 * 1024,
      });
      return parseListeners(stdout);
    } catch {
      return [];
    }
  }
}

/** `command` in a folder of `searchPath`, with Windows' program endings tried there. */
export async function onPath(command: string, searchPath: string): Promise<string | null> {
  return findOnPath(command, process.platform, { PATH: searchPath, PATHEXT: process.env.PATHEXT });
}

const firstLine = (text: string) =>
  text
    .split('\n')
    .find((line) => line.trim() !== '')
    ?.trim() ?? '';
const version = (text: string) => /v?(\d+\.\d+(?:\.\d+)?)/.exec(text)?.[0] ?? (firstLine(text).slice(0, 60) || null);
const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

type Probe = {
  versionArgs: string[];
  name: string;
  command?: string;
  limitMs?: number;
  /** The Connectors that run or install with it; none for a Local tool. */
  usedBy?: ConnectorId[];
};

const PROBES: Record<LocalToolId, Probe> = {
  docker: { name: 'Docker', versionArgs: ['--version'] },
  kubectl: { name: 'kubectl', versionArgs: ['version', '--client'] },
  helm: { name: 'Helm', versionArgs: ['version', '--short'] },
  terraform: { name: 'Terraform', versionArgs: ['version'] },
  tofu: { name: 'OpenTofu', versionArgs: ['version'] },
  aws: { name: 'AWS CLI', versionArgs: ['--version'] },
  gcloud: { name: 'Google Cloud CLI', versionArgs: ['--version'], limitMs: SLOW_CHECK_MS },
  az: { name: 'Azure CLI', versionArgs: ['--version'], limitMs: SLOW_CHECK_MS },
  nginx: { name: 'nginx', versionArgs: ['-v'] },
  pup: {
    name: 'Datadog pup',
    versionArgs: ['--version'],
    usedBy: [ConnectorId.Datadog],
  },
  gh: { name: 'GitHub CLI', versionArgs: ['--version'], usedBy: [ConnectorId.Github] },
  'github-mcp-server': { name: 'GitHub MCP server', versionArgs: ['--version'], usedBy: [ConnectorId.Github] },
  glab: { name: 'GitLab CLI', versionArgs: ['--version'], usedBy: [ConnectorId.Gitlab] },
  bkt: {
    name: 'Bitbucket CLI',
    versionArgs: ['--version'],
    usedBy: [ConnectorId.Bitbucket],
  },
  slashdocs: {
    name: 'slashdocs CLI',
    versionArgs: ['version'],
    usedBy: [ConnectorId.Slashdocs],
  },
  uvx: { name: 'uv (uvx)', versionArgs: ['--version'], usedBy: [ConnectorId.Aws] },
  npx: {
    name: 'Node (npx)',
    versionArgs: ['--version'],
    usedBy: [
      ConnectorId.Render,
      ConnectorId.Terraform,
      ConnectorId.Jenkins,
      ConnectorId.AzureDevOps,
      ConnectorId.Outlook,
      ConnectorId.Teams,
    ],
  },
  'cursor-agent': { name: "Cursor's CLI (cursor-agent)", versionArgs: ['--version'] },
  brew: {
    name: 'Homebrew',
    versionArgs: ['--version'],
    usedBy: [ConnectorId.Github, ConnectorId.Gitlab],
  },
};

const isTool = (id: LocalToolId) => (LOCAL_TOOL_IDS as readonly string[]).includes(id);

/** How this machine installs each program: the console's route, and the commands the operator can run instead. */
type Routes = { route: (id: LocalToolId) => InstallRoute; commands: (id: LocalToolId) => LocalToolCommand[] };

/** A program's row before anything is known about it; `route` is how this OS installs it. */
function blank(id: LocalToolId, found: boolean, route: InstallRoute, commands: LocalToolCommand[]): LocalTool {
  const probe = PROBES[id];
  const installable = route.kind !== 'manual';
  return {
    id,
    name: probe.name,
    found,
    version: null,
    detail: null,
    installing: false,
    items: [],
    kind: isTool(id) ? 'tool' : 'connector',
    used_by: (probe.usedBy ?? []).map((connector) => CONNECTOR_NAMES[connector]),
    installable,
    hint: route.kind === 'manual' ? route.hint : null,
    queued: false,
    commands,
    output: [],
    install_failed: false,
  };
}

const isFolder = (folder: string) =>
  stat(folder).then(
    (found) => found.isDirectory(),
    () => false,
  );

/** The first of `folders` that exists; it is only looked at, never opened. */
async function firstFolder(folders: readonly string[]): Promise<string | null> {
  for (const folder of folders) if (await isFolder(folder)) return folder;
  return null;
}

/** The message of a failed check, one line, so a row says why without a stack. */
const reason = (error: unknown) =>
  `could not read: ${firstLine(error instanceof Error ? error.message : String(error)).slice(0, 120)}`;

/**
 * Looks at the Mac's own command line tools: whether each is installed on the operator's login PATH, its version and the
 * one fact worth showing. It runs the tool's own commands and never opens a config file, so no token or certificate is read.
 */
export class LocalToolsScanner {
  constructor(private readonly host: LocalToolsHost) {}

  /** How this OS installs `id`, with Homebrew and the Linux package manager as the login PATH finds them now. */
  async route(id: LocalToolId): Promise<InstallRoute> {
    return this.routeOn(id, await this.host.loginPath());
  }

  /**
   * Installs one tool by its route, with the login PATH, handing on what it prints; rejects when it fails. The
   * console's `sudo` comes first on that PATH while Administrator access is on.
   */
  async install(id: LocalToolId, onOutput: (text: string) => void): Promise<void> {
    const searchPath = await this.host.loginPath();
    const route = await this.routeOn(id, searchPath);
    await this.host.install(route, { ...process.env, PATH: withAdminPath(searchPath) }, onOutput);
  }

  /** Looks at one program again, on the login PATH as it is now. */
  async probe(id: LocalToolId): Promise<LocalTool> {
    const searchPath = await this.host.loginPath();
    return this.one(id, searchPath, { ...process.env, PATH: searchPath }, await this.routes(searchPath));
  }

  private async routeOn(id: LocalToolId, searchPath: string): Promise<InstallRoute> {
    return (await this.routes(searchPath)).route(id);
  }

  /**
   * The route of each program, from what the login PATH holds: Homebrew, and the distribution's package manager for the
   * console's `sudo`; and the commands for this OS, CPU and distribution.
   */
  private async routes(searchPath: string): Promise<Routes> {
    const { platform } = this.host;
    const brew = (await onPath('brew', searchPath)) !== null;
    const linux = await linuxSystem(platform, searchPath, (await this.host.osRelease?.()) ?? '');
    return {
      route: (id) => installRoute(id, platform, brew, process.arch, linux),
      commands: (id) => installCommands(id, platform, process.arch, linux.manager),
    };
  }

  async hasHomebrew(): Promise<boolean> {
    return (await onPath('brew', await this.host.loginPath())) !== null;
  }

  async scan(): Promise<LocalTool[]> {
    const searchPath = await this.host.loginPath();
    const env = { ...process.env, PATH: searchPath };
    const routes = await this.routes(searchPath);
    return Promise.all(PROGRAM_IDS.map((id) => this.one(id, searchPath, env, routes)));
  }

  private async one(id: LocalToolId, searchPath: string, env: NodeJS.ProcessEnv, routes: Routes): Promise<LocalTool> {
    const probe = PROBES[id];
    const limit = probe.limitMs ?? CHECK_MS;
    const bin = await onPath(id, searchPath);
    const [route, commands] = [routes.route(id), routes.commands(id)];
    if (!bin) return blank(id, false, route, commands);
    const tool = blank(id, true, route, commands);
    try {
      tool.version = version(await this.host.exec(bin, probe.versionArgs, env, limit));
    } catch (error) {
      tool.detail = reason(error);
      return tool;
    }
    try {
      await this.facts(tool, bin, env, limit);
    } catch (error) {
      tool.detail = tool.detail ?? reason(error);
    }
    return tool;
  }

  private async facts(tool: LocalTool, bin: string, env: NodeJS.ProcessEnv, limitMs: number): Promise<void> {
    if (tool.id === 'docker') {
      const [context, daemon] = await Promise.allSettled([
        this.host.exec(bin, ['context', 'show'], env, limitMs),
        this.host.exec(bin, ['info', '--format', '{{.ServerVersion}}'], env, limitMs),
      ]);
      if (context.status === 'fulfilled') tool.items.push({ name: firstLine(context.value), note: 'context' });
      if (daemon.status === 'rejected') tool.detail = 'installed, not running';
    } else if (tool.id === 'kubectl') {
      const [names, current] = await Promise.allSettled([
        this.host.exec(bin, ['config', 'get-contexts', '-o', 'name'], env, limitMs),
        this.host.exec(bin, ['config', 'current-context'], env, limitMs),
      ]);
      const now = current.status === 'fulfilled' ? firstLine(current.value) : null;
      const items: LocalToolItem[] =
        names.status === 'fulfilled'
          ? lines(names.value).map((name) => ({ name, note: name === now ? 'current' : null }))
          : [];
      tool.items = items.sort((a, b) => Number(b.note === 'current') - Number(a.note === 'current'));
    } else if (tool.id === 'aws') {
      const profiles = await this.host.exec(bin, ['configure', 'list-profiles'], env, limitMs).catch(() => '');
      tool.items = lines(profiles).map((name) => ({ name, note: null }));
    } else if (tool.id === 'nginx') {
      const folder = await firstFolder(this.host.nginxLogFolders);
      if (folder) tool.items = [{ name: folder, note: 'logs' }];
    }
  }
}

/** The tools the Mac has, kept in memory: looked at when the daemon starts and when the operator presses Sync. */
@Injectable()
export class LocalToolsService implements OnApplicationBootstrap {
  private tools: LocalTool[] | null = null;
  private reading: Promise<LocalTool[]> | null = null;
  /** Installing or waiting to, in the order asked. */
  private readonly installing = new Set<LocalToolId>();
  private readonly queue: LocalToolId[] = [];
  /** The one being installed now; the rest of `installing` wait in `queue`. */
  private running: LocalToolId | null = null;
  private draining = false;
  /** Homebrew's last lines, for the program it installs and for each whose install failed. */
  private readonly output = new Map<LocalToolId, OutputTail>();
  private readonly failed = new Map<LocalToolId, string>();
  /** The rows looked at after an install while a scan ran, which that scan saw before. */
  private readonly probedDuringScan = new Map<LocalToolId, LocalTool>();

  constructor(
    @Inject(LOCAL_TOOLS_ENV) private readonly scanner: LocalToolsScanner,
    @Inject(STORE) private readonly store: Store,
    @Inject(LocalToolsNote) note: LocalToolsNote,
  ) {
    note.use((kubeContexts) => noteOf(this.view(this.tools ?? []), kubeContexts));
  }

  onApplicationBootstrap(): void {
    void this.refresh().catch(() => undefined);
  }

  async list(): Promise<LocalTool[]> {
    return this.view(this.tools ?? (await this.refresh()));
  }

  /** One scan at a time: a press of Sync during a scan waits for it. */
  async refresh(): Promise<LocalTool[]> {
    if (this.reading === null) {
      this.probedDuringScan.clear();
      this.reading = this.scanner
        .scan()
        .then((tools) => {
          // A program installed while the scan ran was looked at after it, so its row is the newer one.
          this.tools = tools.map((tool) => this.probedDuringScan.get(tool.id) ?? tool);
          return this.tools;
        })
        .finally(() => {
          this.reading = null;
        });
    }
    // Sync clears the failures, and their lines.
    for (const id of this.failed.keys()) this.output.delete(id);
    this.failed.clear();
    return this.view(await this.reading);
  }

  /**
   * Installs the tools asked for that are not on the Mac, one at a time in the background, and answers at once. A request
   * while an install runs queues behind it. The operator's click is the approval; the commands are fixed per tool.
   */
  async install(ids: LocalToolId[]): Promise<LocalTool[]> {
    const routes = await Promise.all(ids.map(async (id) => ({ id, route: await this.scanner.route(id) })));
    for (const { id, route } of routes) {
      if (route.kind === 'manual') {
        throw validationFailed(`${PROBES[id].name} cannot be installed from the console. ${route.hint}`);
      }
    }
    const current = await this.list();
    const todo = [...new Set(ids)].filter(
      (id) => !this.installing.has(id) && !current.find((tool) => tool.id === id)?.found,
    );
    if (todo.length === 0) return current;
    // On macOS Homebrew is the only route, as it always was.
    if (routes.some(({ route }) => route.kind === 'brew') && !(await this.scanner.hasHomebrew())) {
      throw new ApiError(409, ErrorCode.InvalidState, HOMEBREW_MISSING);
    }
    for (const id of todo) {
      this.installing.add(id);
      this.failed.delete(id);
      this.output.delete(id);
      this.queue.push(id);
    }
    if (!this.draining) void this.drain();
    return this.view(current);
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      for (let id = this.queue.shift(); id !== undefined; id = this.queue.shift()) await this.installOne(id);
    } finally {
      this.draining = false;
    }
  }

  /**
   * Streams Homebrew's lines to the row as it prints them. Once it ends, that program alone is looked at again, so its row
   * shows it installed before it stops reading as installing.
   */
  private async installOne(id: LocalToolId): Promise<void> {
    const tail = new OutputTail();
    this.output.set(id, tail);
    this.running = id;
    this.changed(id);
    let failure: string | null = null;
    try {
      await this.scanner.install(id, (text) => {
        if (tail.add(text)) this.changed(id);
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    tail.end();
    if (failure === null) {
      const tool = await this.scanner.probe(id);
      this.tools = (this.tools ?? []).map((one) => (one.id === id ? tool : one));
      if (this.reading !== null) this.probedDuringScan.set(id, tool);
      this.output.delete(id);
    } else {
      // Homebrew's own error line says more than its exit code.
      this.failed.set(id, `install failed: ${(tail.lastError ?? firstLine(failure)).slice(0, 160)}`);
    }
    this.installing.delete(id);
    this.running = null;
    this.changed(id);
  }

  /** Sends the program's row to the pages. */
  private changed(id: LocalToolId): void {
    const tool = this.view(this.tools ?? []).find((one) => one.id === id);
    if (tool) this.store.emit('local_tool.changed', { tool });
  }

  private view(tools: LocalTool[]): LocalTool[] {
    return tools.map((tool) => ({
      ...tool,
      installing: this.running === tool.id,
      queued: this.installing.has(tool.id) && this.running !== tool.id,
      detail: this.failed.get(tool.id) ?? tool.detail,
      output: this.output.get(tool.id)?.lines ?? [],
      install_failed: this.failed.has(tool.id),
    }));
  }
}

/**
 * Homebrew's output as its last lines; a line printed in pieces is joined, and a carriage return ends a line. Its last
 * `Error:` line is kept apart, since the hints Homebrew prints after it can push it out of the lines.
 */
class OutputTail {
  lines: string[] = [];
  lastError: string | null = null;
  private partial = '';
  private ended = false;

  /** Answers whether a line was added; nothing is once the install ended. */
  add(text: string): boolean {
    if (this.ended) return false;
    const pieces = (this.partial + text).split(/\r\n|\r|\n/);
    this.partial = (pieces.pop() ?? '').slice(0, OUTPUT_LINE_CHARS);
    return this.keep(pieces);
  }

  end(): void {
    this.keep([this.partial]);
    this.partial = '';
    this.ended = true;
  }

  private keep(pieces: string[]): boolean {
    const added = pieces.filter((line) => line.trim() !== '').map((line) => line.trimEnd().slice(0, OUTPUT_LINE_CHARS));
    if (added.length === 0) return false;
    this.lastError = added.findLast((line) => line.startsWith('Error:')) ?? this.lastError;
    this.lines = [...this.lines, ...added].slice(-OUTPUT_LINES);
    return true;
  }
}

/** The line a run's system prompt carries about the Mac's tools; empty when none is installed. */
function noteOf(tools: LocalTool[], kubeContexts: boolean): string {
  // The programs a Connector uses are not tools the agent runs here: it is told only about the Local tools.
  const found = tools.filter((tool) => tool.found && tool.kind === 'tool');
  if (found.length === 0) return '';
  const describe = (tool: LocalTool) => {
    const facts = [tool.version, tool.detail];
    if (tool.id === 'docker') facts.push(...tool.items.map((item) => `context ${item.name}`));
    if (tool.id === 'kubectl' && kubeContexts && tool.items.length > 0) {
      const current = tool.items.find((item) => item.note === 'current');
      const names = tool.items.map((item) => item.name);
      facts.push(`${tool.items.length} contexts${current ? `, current ${current.name}` : ''}: ${names.join(', ')}`);
    }
    if (tool.id === 'nginx') {
      facts.push('run `nginx -t` to test the config and `nginx -T` to test and print it');
      const logs = tool.items.find((item) => item.note === 'logs');
      if (logs) facts.push(`access.log and error.log in ${logs.name}`);
    }
    return `${tool.id} (${facts.filter(Boolean).join('; ')})`;
  };
  return `Tools on this machine. ${found.map(describe).join(', ')}. They run with the operator's own logins, as in their terminal. Read a cluster or a container before you change it, and say which context a kubectl command will use.`;
}

/**
 * `env.PATH` with the OS's usual tool folders after it, so a program the console installed into one of them runs by
 * name. The systemd user manager and Task Scheduler start the daemon with a PATH that lacks them. macOS's comes from
 * the login shell already.
 */
export function pathWithUsualFolders(platform: string, env: NodeJS.ProcessEnv): string | undefined {
  if (platform === 'darwin') return env.PATH;
  const separator = platform === 'win32' ? ';' : ':';
  const current = (env.PATH ?? '').split(separator).filter(Boolean);
  return [...new Set([...current, ...usualFolders(platform, env)])].join(separator);
}

/**
 * The package manager of this Linux distribution, named by `/etc/os-release`, else the first of apt-get, dnf and pacman on
 * the login PATH; and whether the console's `sudo` can run it: Administrator access is on and the manager is there.
 */
export async function linuxSystem(platform: string, searchPath: string, osRelease: string): Promise<LinuxSystem> {
  if (platform !== 'linux') return { manager: null, sudo: false };
  const named = linuxManager(osRelease);
  const candidates: SystemManager[] = named === null ? ['apt-get', 'dnf', 'pacman'] : [named];
  for (const manager of candidates) {
    if ((await onPath(manager, searchPath)) !== null) return { manager, sudo: adminBin() !== null };
  }
  return { manager: named, sudo: false };
}
