import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Options, query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnv } from '../claude-cli/claude-cli';
import { gitPool } from '../common/spawn-pool';
import { NO_PROGRAMS } from '../repos/git';
import { maskSecrets } from '../secrets/secret-values';
import { START_NOW_ENV } from './on-demand';

const exec = promisify(execFile);

export const PROBE = Symbol('PROBE');

export type ProbedServer = {
  name: string;
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
  error: string | null;
  tools: string[];
};

/** One server, as `one` connects it on its own. */
export type OneServer =
  | { name: string; transport: 'http' | 'sse'; url: string; headers: Record<string, string> }
  | { name: string; transport: 'stdio'; command: string; args: string[]; env: Record<string, string>; cwd: string };

/** Asks Claude Code which MCP servers one account's config connects. Tests replace it with a scripted fake. */
export interface Probe {
  /**
   * `cwd` is the folder `local` and `project` scope servers belong to. Throws when Claude Code does not answer or
   * `signal` aborts.
   */
  run(configDir: string, cwd: string, signal?: AbortSignal): Promise<ProbedServer[]>;
  /**
   * Connects one server alone, with the account's stored sign-in: seconds, where `run` starts every server in the
   * config. Throws when Claude Code does not answer or `signal` aborts.
   */
  one(configDir: string, server: OneServer, options?: { signal?: AbortSignal; waitMs?: number }): Promise<ProbedServer>;
}

/** How long servers get to connect; a server still starting then reads `failed` or `pending`, the rest as they stand. */
const WAIT_MS = 30_000;
/** Ends a session that does not answer at all, such as one stuck before init. */
const TIMEOUT_MS = WAIT_MS + 15_000;
const POLL_MS = 500;
/** A stdio server that failed its first start gets this long on the second: the download is done by then. */
export const RETRY_WAIT_MS = 8_000;

const localSettings = (cwd: string) => path.join(cwd, '.claude', 'settings.local.json');

/**
 * Whether `.claude/settings.local.json`, where Claude Code keeps the operator's approvals, may be read. One that git
 * tracks came with the Repo; any answer other than "not tracked" counts as tracked, as it does in Claude Code.
 */
async function ownsLocalSettings(cwd: string): Promise<boolean> {
  // The path as it is on disk: git compares letter case, and `.claude` may be a link to a tracked folder.
  const file = await realpath(localSettings(cwd)).catch(() => null);
  if (file === null) return true;
  return gitPool
    .run(() => exec('git', [...NO_PROGRAMS, 'ls-files', '--error-unmatch', '--', file], { cwd }))
    .then(
      () => false,
      (error: { code?: unknown }) => error.code === 1,
    );
}

/** A settings file or `.mcp.json`; a missing or half-written one reads as empty. */
async function readObject(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The servers of the folder's `.mcp.json` the operator approved in their own Claude settings, as the file holds them.
 * Settings that came with the Repo can reject a server and never approve one.
 */
async function approvedServers(configDir: string, cwd: string, ownsLocal: boolean): Promise<Options['mcpServers']> {
  const [project, user, local, committed] = await Promise.all(
    [
      path.join(cwd, '.mcp.json'),
      path.join(configDir, 'settings.json'),
      localSettings(cwd),
      path.join(cwd, '.claude', 'settings.json'),
    ].map(readObject),
  );
  const lists = (settings: Record<string, unknown> | undefined, key: string, name: string) => {
    const names = settings?.[key];
    return Array.isArray(names) && names.includes(name);
  };
  const approved = (name: string) =>
    [user, ownsLocal ? local : undefined].some(
      (settings) => settings?.enableAllProjectMcpServers === true || lists(settings, 'enabledMcpjsonServers', name),
    ) && ![user, local, committed].some((settings) => lists(settings, 'disabledMcpjsonServers', name));
  return Object.fromEntries(
    Object.entries(project?.mcpServers ?? {}).filter(([name]) => approved(name)),
  ) as Options['mcpServers'];
}

/**
 * An Agent SDK session under the account's config dir, started with a prompt that never arrives. Claude Code
 * connects the servers in its config and reports each state and tool list; no model turn runs, so no tokens are spent.
 */
export class SdkProbe implements Probe {
  /**
   * Claude Code approves every `.mcp.json` server by itself in a session with no one to ask, and runs the programs a
   * settings file names. So it reads no file that came with the Repo, and gets the approved servers by name.
   */
  async run(configDir: string, cwd: string, signal?: AbortSignal): Promise<ProbedServer[]> {
    const ownsLocal = await ownsLocalSettings(cwd);
    const mcpServers = await approvedServers(configDir, cwd, ownsLocal);
    return this.ask(configDir, cwd, { settingSources: ownsLocal ? ['user', 'local'] : ['user'], mcpServers }, signal);
  }

  async one(
    configDir: string,
    server: OneServer,
    { signal, waitMs }: { signal?: AbortSignal; waitMs?: number } = {},
  ): Promise<ProbedServer> {
    const config =
      server.transport === 'stdio'
        ? { type: 'stdio' as const, command: server.command, args: server.args, env: server.env }
        : { type: server.transport, url: server.url, headers: server.headers };
    const servers = await this.ask(
      configDir,
      server.transport === 'stdio' ? server.cwd : process.cwd(),
      { settingSources: [], strictMcpConfig: true, mcpServers: { [server.name]: config } },
      signal,
      waitMs,
    );
    const found = servers.find((item) => item.name === server.name);
    if (!found) throw new Error(`Claude Code did not load ${server.name}`);
    return found;
  }

  private async ask(
    configDir: string,
    cwd: string,
    { mcpServers, ...options }: Partial<Options>,
    signal?: AbortSignal,
    waitMs = WAIT_MS,
  ): Promise<ProbedServer[]> {
    const abort = new AbortController();
    // The daemon stopping ends the session, and with it the servers it started.
    if (signal?.aborted) throw new Error('the daemon is stopping');
    signal?.addEventListener('abort', () => abort.abort(), { once: true });
    const timer = setTimeout(() => abort.abort(), waitMs + (TIMEOUT_MS - WAIT_MS));
    const idle = (async function* (): AsyncGenerator<SDKUserMessage> {
      await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
    })();
    const session = query({
      prompt: idle,
      options: {
        abortController: abort,
        cwd,
        // Every server really starts, so its status is its own and not its kept tools'. Claude Code answers nothing
        // else while it connects the servers handed over below, so it gives up on one when this Probe would.
        env: { ...claudeEnv(configDir), [START_NOW_ENV]: '1', MCP_TIMEOUT: String(waitMs) },
        persistSession: false,
        settings: { disableAllHooks: true },
        allowedTools: [],
        stderr: () => {},
        ...options,
      },
    });
    try {
      await session.initializationResult();
      const deadline = Date.now() + waitMs;
      // Over stdin: as an option they go on Claude Code's command line, where `ps` shows their tokens to every user.
      if (mcpServers) await session.setMcpServers(mcpServers);
      for (;;) {
        if (abort.signal.aborted) throw new Error('the Probe was stopped');
        const servers = await session.mcpServerStatus();
        if (servers.every((server) => server.status !== 'pending') || Date.now() >= deadline) {
          return servers.map((server) => ({
            name: server.name,
            status: server.status,
            error: server.error ? maskSecrets(server.error).split('\n', 1).join('').slice(0, 200) : null,
            tools: (server.tools ?? []).map((tool) => tool.name),
          }));
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
