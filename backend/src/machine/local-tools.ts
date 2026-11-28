import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { LOCAL_TOOL_IDS, type LocalTool, type LocalToolId, type LocalToolItem } from '@ops-console/shared';
import { LocalToolsNote } from '../agent/local-tools-note';

const run = promisify(execFile);

/** How long one tool may take to answer; `az` and a stopped Docker are the slow ones. */
const CHECK_MS = 8_000;

export type Exec = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;

export const LOCAL_TOOLS_ENV = Symbol('LOCAL_TOOLS_ENV');

/** What a scan needs from the Mac: the PATH of the operator's login shell, and a way to run a tool. Tests pass fakes. */
export interface LocalToolsHost {
  /** The PATH a terminal of the operator has, which the daemon's own, from launchd, does not. */
  loginPath(): Promise<string>;
  exec: Exec;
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

  async exec(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
    const { stdout, stderr } = await run(file, args, { env, timeout: CHECK_MS, maxBuffer: 1024 * 1024 });
    return `${stdout}${stderr}`;
  }
}

async function onPath(command: string, searchPath: string): Promise<string | null> {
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

type Probe = { versionArgs: string[]; name: string; command?: string };

const PROBES: Record<LocalToolId, Probe> = {
  docker: { name: 'Docker', versionArgs: ['--version'] },
  kubectl: { name: 'kubectl', versionArgs: ['version', '--client'] },
  helm: { name: 'Helm', versionArgs: ['version', '--short'] },
  terraform: { name: 'Terraform', versionArgs: ['version'] },
  tofu: { name: 'OpenTofu', versionArgs: ['version'] },
  aws: { name: 'AWS CLI', versionArgs: ['--version'] },
  gcloud: { name: 'Google Cloud CLI', versionArgs: ['--version'] },
  az: { name: 'Azure CLI', versionArgs: ['--version'] },
};

/** The message of a failed check, one line, so a row says why without a stack. */
const reason = (error: unknown) =>
  `could not read: ${firstLine(error instanceof Error ? error.message : String(error)).slice(0, 120)}`;

/**
 * Looks at the Mac's own command line tools: whether each is installed on the operator's login PATH, its version and the
 * one fact worth showing. It runs the tool's own commands and never opens a config file, so no token or certificate is read.
 */
export class LocalToolsScanner {
  constructor(private readonly host: LocalToolsHost) {}

  async scan(): Promise<LocalTool[]> {
    const searchPath = await this.host.loginPath();
    const env = { ...process.env, PATH: searchPath };
    return Promise.all(LOCAL_TOOL_IDS.map((id) => this.one(id, searchPath, env)));
  }

  private async one(id: LocalToolId, searchPath: string, env: NodeJS.ProcessEnv): Promise<LocalTool> {
    const probe = PROBES[id];
    const bin = await onPath(id, searchPath);
    if (!bin) return { id, name: probe.name, found: false, version: null, detail: null, items: [] };
    const tool: LocalTool = { id, name: probe.name, found: true, version: null, detail: null, items: [] };
    try {
      tool.version = version(await this.host.exec(bin, probe.versionArgs, env));
    } catch (error) {
      tool.detail = reason(error);
      return tool;
    }
    try {
      await this.facts(tool, bin, env);
    } catch (error) {
      tool.detail = tool.detail ?? reason(error);
    }
    return tool;
  }

  private async facts(tool: LocalTool, bin: string, env: NodeJS.ProcessEnv): Promise<void> {
    if (tool.id === 'docker') {
      const [context, daemon] = await Promise.allSettled([
        this.host.exec(bin, ['context', 'show'], env),
        this.host.exec(bin, ['info', '--format', '{{.ServerVersion}}'], env),
      ]);
      if (context.status === 'fulfilled') tool.items.push({ name: firstLine(context.value), note: 'context' });
      if (daemon.status === 'rejected') tool.detail = 'installed, not running';
    } else if (tool.id === 'kubectl') {
      const [names, current] = await Promise.allSettled([
        this.host.exec(bin, ['config', 'get-contexts', '-o', 'name'], env),
        this.host.exec(bin, ['config', 'current-context'], env),
      ]);
      const now = current.status === 'fulfilled' ? firstLine(current.value) : null;
      const items: LocalToolItem[] =
        names.status === 'fulfilled'
          ? lines(names.value).map((name) => ({ name, note: name === now ? 'current' : null }))
          : [];
      tool.items = items.sort((a, b) => Number(b.note === 'current') - Number(a.note === 'current'));
    } else if (tool.id === 'aws') {
      const profiles = await this.host.exec(bin, ['configure', 'list-profiles'], env).catch(() => '');
      tool.items = lines(profiles).map((name) => ({ name, note: null }));
    }
  }
}

/** The tools the Mac has, kept in memory: looked at when the daemon starts and when the operator presses Refresh. */
@Injectable()
export class LocalToolsService implements OnApplicationBootstrap {
  private tools: LocalTool[] | null = null;
  private reading: Promise<LocalTool[]> | null = null;

  constructor(
    @Inject(LOCAL_TOOLS_ENV) private readonly scanner: LocalToolsScanner,
    @Inject(LocalToolsNote) note: LocalToolsNote,
  ) {
    note.use((kubeContexts) => noteOf(this.tools ?? [], kubeContexts));
  }

  onApplicationBootstrap(): void {
    void this.refresh().catch(() => undefined);
  }

  async list(): Promise<LocalTool[]> {
    return this.tools ?? this.refresh();
  }

  /** One scan at a time: a press of Refresh during a scan waits for it. */
  refresh(): Promise<LocalTool[]> {
    this.reading ??= this.scanner
      .scan()
      .then((tools) => {
        this.tools = tools;
        return tools;
      })
      .finally(() => {
        this.reading = null;
      });
    return this.reading;
  }
}

/** The line a run's system prompt carries about the Mac's tools; empty when none is installed. */
export function noteOf(tools: LocalTool[], kubeContexts: boolean): string {
  const found = tools.filter((tool) => tool.found);
  if (found.length === 0) return '';
  const describe = (tool: LocalTool) => {
    const facts = [tool.version, tool.detail];
    if (tool.id === 'docker') facts.push(...tool.items.map((item) => `context ${item.name}`));
    if (tool.id === 'kubectl' && kubeContexts && tool.items.length > 0) {
      const current = tool.items.find((item) => item.note === 'current');
      facts.push(
        `${tool.items.length} contexts${current ? `, current ${current.name}` : ''}: ${tool.items.map((item) => item.name).join(', ')}`,
      );
    }
    return `${tool.id} (${facts.filter(Boolean).join('; ')})`;
  };
  return `Tools on this Mac. ${found.map(describe).join(', ')}. They run with the operator's own logins, inside your sandbox, as in their terminal. A command that changes something asks the operator first (docker run, exec or build; kubectl apply, exec or scale; helm install; terraform import), and a delete, a terraform apply or destroy, and any command the console cannot place always ask. Read a cluster or a container before you change it, and say which context a kubectl command will use.`;
}
