import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
  CONNECTOR_NAMES,
  ConnectorId,
  ErrorCode,
  LOCAL_TOOL_IDS,
  type LocalTool,
  type LocalToolId,
  type LocalToolItem,
  PROGRAM_IDS,
} from '@ops-console/shared';
import { LocalToolsNote } from '../agent/local-tools-note';
import { ApiError, validationFailed } from '../common/errors';
import { defaultShell, execProgram, findOnPath } from '../common/platform';
import { STORE, type Store } from '../db/store';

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
  /** Runs `brew <args>`, handing on what it prints as it prints it; rejects when it fails, is missing or runs too long. */
  brew(args: string[], env: NodeJS.ProcessEnv, onOutput: (text: string) => void): Promise<void>;
  /** The programs listening on TCP ports; empty when it cannot be read. */
  listeners(): Promise<Listener[]>;
  /** Where nginx keeps its logs: Homebrew's folders on macOS, Apple silicon's first; `/var/log/nginx` on Linux. */
  nginxLogFolders: readonly string[];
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
function usualFolders(platform: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'linux') return ['/usr/local/bin', '/usr/bin'];
  if (platform !== 'win32') return [];
  const programs = env.ProgramFiles || 'C:\\Program Files';
  return [
    'Docker\\Docker\\resources\\bin',
    'Amazon\\AWSCLIV2',
    'Microsoft SDKs\\Azure\\CLI2\\wbin',
    'GitHub CLI',
    'Git\\cmd',
    'nodejs',
  ].map((folder) => `${programs}\\${folder}`);
}

/** Reads the PATH from the operator's login shell, as their terminal builds it, and the OS's usual tool folders. */
export class MachineHost implements LocalToolsHost {
  readonly nginxLogFolders: readonly string[];

  constructor(private readonly platform: string = process.platform) {
    this.nginxLogFolders =
      platform === 'darwin'
        ? ['/opt/homebrew/var/log/nginx', '/usr/local/var/log/nginx']
        : platform === 'linux'
          ? ['/var/log/nginx']
          : [];
  }

  /** Windows has no login shell to ask: its PATH comes whole from the user's environment. */
  async loginPath(): Promise<string> {
    const windows = this.platform === 'win32';
    const login = windows ? (process.env.PATH ?? '') : await this.shellPath();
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

  brew(
    args: string[],
    env: NodeJS.ProcessEnv,
    onOutput: (text: string) => void,
    timeoutMs = INSTALL_MS,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      // Its own process group, so running out of time stops what it started (a download, a build) as well.
      const child = spawn('brew', args, {
        env: { ...env, HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        const group = child.pid;
        if (group === undefined) return;
        void stopGroup(group).then(() => reject(new Error(took(timeoutMs))));
      }, timeoutMs);
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8');
        stream.on('data', onOutput);
      }
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(error.code === 'ENOENT' ? new Error(HOMEBREW_MISSING) : error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        if (timedOut) return;
        if (code === 0) resolve();
        else reject(new Error(signal ? `brew stopped (signal ${signal})` : `brew exited with code ${code}`));
      });
    });
  }

  /** From `lsof`, which Windows lacks: there none is found. */
  async listeners(): Promise<Listener[]> {
    if (this.platform === 'win32') return [];
    const args = ['+c', '0', '-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'];
    try {
      const { stdout } = await run(this.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', args, {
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
  /** Where to get it, for a program Homebrew cannot install from here. */
  hint?: string;
};

/**
 * What `brew` installs for each program: fixed, so no text from a request reaches a command. Homebrew's own list has no
 * Terraform. A program with no entry cannot be installed from the console; its probe says where to get it.
 */
const BREW: Partial<Record<LocalToolId, string[]>> = {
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
    hint: 'Get it from github.com/datadog-labs/pup',
  },
  gh: { name: 'GitHub CLI', versionArgs: ['--version'], usedBy: [ConnectorId.Github] },
  'github-mcp-server': { name: 'GitHub MCP server', versionArgs: ['--version'], usedBy: [ConnectorId.Github] },
  glab: { name: 'GitLab CLI', versionArgs: ['--version'], usedBy: [ConnectorId.Gitlab] },
  bkt: {
    name: 'Bitbucket CLI',
    versionArgs: ['--version'],
    usedBy: [ConnectorId.Bitbucket],
    hint: 'Get it from github.com/avivsinai/bitbucket-cli',
  },
  slashdocs: {
    name: 'slashdocs CLI',
    versionArgs: ['version'],
    usedBy: [ConnectorId.Slashdocs],
    hint: 'Install the slashdocs CLI',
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
    hint: 'It comes with Node.js',
  },
  'cursor-agent': { name: "Cursor's CLI (cursor-agent)", versionArgs: ['--version'] },
  brew: {
    name: 'Homebrew',
    versionArgs: ['--version'],
    usedBy: [ConnectorId.Github, ConnectorId.Gitlab],
    hint: 'Install Homebrew from brew.sh',
  },
};

const isTool = (id: LocalToolId) => (LOCAL_TOOL_IDS as readonly string[]).includes(id);

/** A program's row before anything is known about it. */
function blank(id: LocalToolId, found: boolean): LocalTool {
  const probe = PROBES[id];
  const installable = BREW[id] !== undefined;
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
    hint: installable ? null : (probe.hint ?? null),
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

  /** Installs one tool with Homebrew, found on the login PATH, handing on what it prints; rejects when it fails. */
  async install(id: LocalToolId, onOutput: (text: string) => void): Promise<void> {
    const formula = BREW[id];
    if (formula === undefined) throw new Error(`${PROBES[id].name} has no Homebrew command`);
    const searchPath = await this.host.loginPath();
    await this.host.brew(formula, { ...process.env, PATH: searchPath }, onOutput);
  }

  /** Looks at one program again, on the login PATH as it is now. */
  async probe(id: LocalToolId): Promise<LocalTool> {
    const searchPath = await this.host.loginPath();
    return this.one(id, searchPath, { ...process.env, PATH: searchPath });
  }

  async hasHomebrew(): Promise<boolean> {
    return (await onPath('brew', await this.host.loginPath())) !== null;
  }

  async scan(): Promise<LocalTool[]> {
    const searchPath = await this.host.loginPath();
    const env = { ...process.env, PATH: searchPath };
    return Promise.all(PROGRAM_IDS.map((id) => this.one(id, searchPath, env)));
  }

  private async one(id: LocalToolId, searchPath: string, env: NodeJS.ProcessEnv): Promise<LocalTool> {
    const probe = PROBES[id];
    const limit = probe.limitMs ?? CHECK_MS;
    const bin = await onPath(id, searchPath);
    if (!bin) return blank(id, false);
    const tool = blank(id, true);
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
    const unsupported = ids.find((id) => BREW[id] === undefined);
    if (unsupported !== undefined) {
      const { name, hint } = PROBES[unsupported];
      throw validationFailed(`${name} cannot be installed from the console. ${hint ?? ''}`.trim());
    }
    const current = await this.list();
    const todo = [...new Set(ids)].filter(
      (id) => !this.installing.has(id) && !current.find((tool) => tool.id === id)?.found,
    );
    if (todo.length === 0) return current;
    if (process.platform !== 'darwin') {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The console installs tools with Homebrew, on macOS only: install it yourself',
      );
    }
    if (!(await this.scanner.hasHomebrew())) throw new ApiError(409, ErrorCode.InvalidState, HOMEBREW_MISSING);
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
    this.changed(id);
  }

  /** Sends the program's row to the pages; the hub masks secret values on the way out. */
  private changed(id: LocalToolId): void {
    const tool = this.view(this.tools ?? []).find((one) => one.id === id);
    if (tool) this.store.emit('local_tool.changed', { tool });
  }

  private view(tools: LocalTool[]): LocalTool[] {
    return tools.map((tool) => ({
      ...tool,
      installing: this.installing.has(tool.id),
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
