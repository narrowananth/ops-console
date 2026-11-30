import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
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
import { z } from 'zod';
import { LocalToolsNote } from '../agent/local-tools-note';
import { ApiError, validationFailed } from '../common/errors';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

const run = promisify(execFile);

/** The settings key that holds the kube contexts the operator marked PROD. */
export const PROD_KUBE_CONTEXTS_KEY = 'prod_kube_contexts';
const prodContextsSchema = z.array(z.string());

/** How long one tool may take to answer. */
const CHECK_MS = 8_000;
/** The Python CLIs (`az`, `gcloud`) start slowly: `az --version` took 12 s cold on an M-series Mac. */
const SLOW_CHECK_MS = 45_000;
const INSTALL_MS = 10 * 60_000;

/** Runs a tool and answers what it printed; `timeoutMs` is how long it may take, 8 seconds when left out. */
export type Exec = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs?: number) => Promise<string>;

export const LOCAL_TOOLS_ENV = Symbol('LOCAL_TOOLS_ENV');

/** One socket a program listens on: its command name, the port, and the address it is bound to (`127.0.0.1`, `*`, `[::1]`). */
export interface Listener {
  command: string;
  port: number;
  address: string;
}

/** What a scan needs from the Mac: the PATH of the operator's login shell, and a way to run a tool. Tests pass fakes. */
export interface LocalToolsHost {
  /** The PATH a terminal of the operator has, which the daemon's own, from launchd, does not. */
  loginPath(): Promise<string>;
  exec: Exec;
  /** Runs `brew <args>`; rejects with Homebrew's own message. */
  brew(args: string[], env: NodeJS.ProcessEnv): Promise<void>;
  /** The programs listening on TCP ports; empty when it cannot be read. */
  listeners(): Promise<Listener[]>;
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

/** Reads the PATH from the operator's login shell, as their terminal builds it. */
export class MacHost implements LocalToolsHost {
  async loginPath(): Promise<string> {
    const shell = process.env.SHELL || '/bin/zsh';
    try {
      const { stdout } = await run(shell, ['-ilc', 'printf "\\n__PATH__%s__PATH__\\n" "$PATH"'], {
        timeout: CHECK_MS,
      });
      return /__PATH__(.*)__PATH__/.exec(stdout)?.[1] || (process.env.PATH ?? '');
    } catch {
      return process.env.PATH ?? '';
    }
  }

  async exec(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = CHECK_MS): Promise<string> {
    try {
      const { stdout, stderr } = await run(file, args, { env, timeout: timeoutMs, maxBuffer: 1024 * 1024 });
      return `${stdout}${stderr}`;
    } catch (error) {
      // A tool that ran out of time reads as that, not as "Command failed" with the tool's path.
      if ((error as { killed?: boolean }).killed) {
        throw new Error(`took longer than ${timeoutMs < 1000 ? `${timeoutMs} ms` : `${timeoutMs / 1000} s`}`);
      }
      throw error;
    }
  }

  async brew(args: string[], env: NodeJS.ProcessEnv): Promise<void> {
    await run('brew', args, {
      env: { ...env, HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' },
      timeout: INSTALL_MS,
      maxBuffer: 10 * 1024 * 1024,
    });
  }

  async listeners(): Promise<Listener[]> {
    const args = ['+c', '0', '-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'];
    try {
      const { stdout } = await run('/usr/sbin/lsof', args, { timeout: CHECK_MS, maxBuffer: 10 * 1024 * 1024 });
      return parseListeners(stdout);
    } catch {
      return [];
    }
  }
}

export async function onPath(command: string, searchPath: string): Promise<string | null> {
  for (const dir of searchPath.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, command);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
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
  gh: ['install', 'gh'],
  'github-mcp-server': ['install', 'github-mcp-server'],
  glab: ['install', 'glab'],
  uvx: ['install', 'uv'],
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
  uvx: { name: 'uv (uvx)', versionArgs: ['--version'], usedBy: [ConnectorId.CloudWatchLogs] },
  npx: {
    name: 'Node (npx)',
    versionArgs: ['--version'],
    usedBy: [ConnectorId.Render, ConnectorId.Terraform],
    hint: 'It comes with Node.js',
  },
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
  };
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

  /** Installs one tool with Homebrew, found on the login PATH; rejects with Homebrew's reason. */
  async install(id: LocalToolId): Promise<void> {
    const formula = BREW[id];
    if (formula === undefined) throw new Error(`${PROBES[id].name} has no Homebrew command`);
    const searchPath = await this.host.loginPath();
    await this.host.brew(formula, { ...process.env, PATH: searchPath });
  }

  /** The context `kubectl` uses now, asked of kubectl itself; null when kubectl is missing, fails or times out. */
  async currentKubeContext(): Promise<string | null> {
    try {
      const searchPath = await this.host.loginPath();
      const bin = await onPath('kubectl', searchPath);
      if (!bin) return null;
      const out = await this.host.exec(bin, ['config', 'current-context'], { ...process.env, PATH: searchPath });
      return firstLine(out) || null;
    } catch {
      return null;
    }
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
      if (context.status === 'fulfilled')
        tool.items.push({ name: firstLine(context.value), note: 'context', prod: false });
      if (daemon.status === 'rejected') tool.detail = 'installed, not running';
    } else if (tool.id === 'kubectl') {
      const [names, current] = await Promise.allSettled([
        this.host.exec(bin, ['config', 'get-contexts', '-o', 'name'], env, limitMs),
        this.host.exec(bin, ['config', 'current-context'], env, limitMs),
      ]);
      const now = current.status === 'fulfilled' ? firstLine(current.value) : null;
      const items: LocalToolItem[] =
        names.status === 'fulfilled'
          ? lines(names.value).map((name) => ({ name, note: name === now ? 'current' : null, prod: false }))
          : [];
      tool.items = items.sort((a, b) => Number(b.note === 'current') - Number(a.note === 'current'));
    } else if (tool.id === 'aws') {
      const profiles = await this.host.exec(bin, ['configure', 'list-profiles'], env, limitMs).catch(() => '');
      tool.items = lines(profiles).map((name) => ({ name, note: null, prod: false }));
    }
  }
}

/** The tools the Mac has, kept in memory: looked at when the daemon starts and when the operator presses Sync. */
@Injectable()
export class LocalToolsService implements OnApplicationBootstrap {
  private tools: LocalTool[] | null = null;
  private reading: Promise<LocalTool[]> | null = null;
  private readonly installing = new Set<LocalToolId>();
  private readonly failed = new Map<LocalToolId, string>();
  private installRunning = false;

  constructor(
    @Inject(LOCAL_TOOLS_ENV) private readonly scanner: LocalToolsScanner,
    @Inject(LocalToolsNote) note: LocalToolsNote,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: PROD_KUBE_CONTEXTS_KEY, schema: prodContextsSchema, default: [] });
    note.use((kubeContexts) => noteOf(this.view(this.tools ?? []), kubeContexts), {
      current: () => this.currentKubeContext(),
      prod: () => this.prodContexts(),
    });
  }

  /**
   * The context a kubectl command with no flag changes, read from kubectl at the moment of asking: a `use-context` or a
   * terminal may have switched it since the last scan. The last scan's answer stands in when kubectl does not answer.
   */
  async currentKubeContext(): Promise<string | null> {
    return (await this.scanner.currentKubeContext()) ?? this.scanned().current;
  }

  private scanned(): { current: string | null } {
    const kubectl = this.tools?.find((tool) => tool.id === 'kubectl');
    return { current: kubectl?.items.find((item) => item.note === 'current')?.name ?? null };
  }

  /** Marks a kube context PROD, or unmarks it. */
  markKubeContext(context: string, prod: boolean): void {
    const marked = this.prodContexts();
    if (marked.includes(context) === prod) return;
    this.settings.update({
      [PROD_KUBE_CONTEXTS_KEY]: prod ? [...marked, context] : marked.filter((one) => one !== context),
    });
  }

  private prodContexts(): string[] {
    return this.settings.get(PROD_KUBE_CONTEXTS_KEY, prodContextsSchema);
  }

  onApplicationBootstrap(): void {
    void this.refresh().catch(() => undefined);
  }

  async list(): Promise<LocalTool[]> {
    return this.view(this.tools ?? (await this.refresh()));
  }

  /** One scan at a time: a press of Sync during a scan waits for it. */
  async refresh(): Promise<LocalTool[]> {
    this.reading ??= this.scanner
      .scan()
      .then((tools) => {
        this.tools = tools;
        return tools;
      })
      .finally(() => {
        this.reading = null;
      });
    this.failed.clear();
    return this.view(await this.reading);
  }

  /**
   * Installs the tools asked for that are not on the Mac, one at a time in the background, and answers at once. The
   * operator's click is the approval; the commands are fixed per tool.
   */
  async install(ids: LocalToolId[]): Promise<LocalTool[]> {
    const unsupported = ids.find((id) => BREW[id] === undefined);
    if (unsupported !== undefined) {
      const { name, hint } = PROBES[unsupported];
      throw validationFailed(`${name} cannot be installed from the console. ${hint ?? ''}`.trim());
    }
    if (this.installRunning) throw new ApiError(409, ErrorCode.InvalidState, 'an install is already running');
    const current = await this.list();
    const todo = [...new Set(ids)].filter((id) => !current.find((tool) => tool.id === id)?.found);
    if (todo.length === 0) return current;
    if (!(await this.scanner.hasHomebrew())) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Homebrew is missing: install it from brew.sh, then try again');
    }
    this.installRunning = true;
    for (const id of todo) {
      this.installing.add(id);
      this.failed.delete(id);
    }
    void this.installAll(todo);
    return this.view(current);
  }

  private async installAll(ids: LocalToolId[]): Promise<void> {
    try {
      for (const id of ids) {
        try {
          await this.scanner.install(id);
        } catch (error) {
          this.failed.set(
            id,
            `install failed: ${firstLine(error instanceof Error ? error.message : String(error)).slice(0, 160)}`,
          );
        }
        this.installing.delete(id);
      }
    } finally {
      this.installRunning = false;
      this.installing.clear();
      // A look at the Mac again, which keeps the failures shown on their rows.
      const failures = new Map(this.failed);
      await this.refresh().catch(() => undefined);
      for (const [id, text] of failures) this.failed.set(id, text);
    }
  }

  private view(tools: LocalTool[]): LocalTool[] {
    const prod = new Set(this.prodContexts());
    return tools.map((tool) => ({
      ...tool,
      installing: this.installing.has(tool.id),
      detail: this.failed.get(tool.id) ?? tool.detail,
      items: tool.id === 'kubectl' ? tool.items.map((item) => ({ ...item, prod: prod.has(item.name) })) : tool.items,
    }));
  }
}

/** The line a run's system prompt carries about the Mac's tools; empty when none is installed. */
export function noteOf(tools: LocalTool[], kubeContexts: boolean): string {
  // The programs a Connector uses are not tools the agent runs here: it is told only about the Local tools.
  const found = tools.filter((tool) => tool.found && tool.kind === 'tool');
  if (found.length === 0) return '';
  const describe = (tool: LocalTool) => {
    const facts = [tool.version, tool.detail];
    if (tool.id === 'docker') facts.push(...tool.items.map((item) => `context ${item.name}`));
    if (tool.id === 'kubectl' && kubeContexts && tool.items.length > 0) {
      const current = tool.items.find((item) => item.note === 'current');
      const names = tool.items.map((item) => (item.prod ? `${item.name} (PROD: changes always ask)` : item.name));
      facts.push(`${tool.items.length} contexts${current ? `, current ${current.name}` : ''}: ${names.join(', ')}`);
    }
    return `${tool.id} (${facts.filter(Boolean).join('; ')})`;
  };
  return `Tools on this Mac. ${found.map(describe).join(', ')}. They run with the operator's own logins, inside your sandbox, as in their terminal. A command that changes something asks the operator first (docker run, exec or build; kubectl apply, exec or scale; helm install; terraform import), and a delete, a terraform apply or destroy, and any command the console cannot place always ask. Read a cluster or a container before you change it, and say which context a kubectl command will use.`;
}
