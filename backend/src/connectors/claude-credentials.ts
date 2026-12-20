import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const run = promisify(execFile);

export const CLAUDE_CREDENTIALS = Symbol('CLAUDE_CREDENTIALS');

/** The Keychain item Claude Code keeps its sign-ins in. It holds Claude's own sign-in too: only `mcpOAuth` is read. */
const SERVICE = 'Claude Code-credentials';

/**
 * The item of the Claude Code that runs with `configDir` as its `CLAUDE_CONFIG_DIR`: each Claude account's folder has
 * its own, named by the first 8 hex of the folder's SHA-256.
 */
function credentialsItem(configDir: string | null): string {
  if (configDir === null) return SERVICE;
  return `${SERVICE}-${createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)}`;
}

/** An access token Claude Code stored for an MCP server, with when it ends in ms since the epoch; null when it is unknown. */
export type StoredToken = { accessToken: string; expiresAt: number | null };

/** What one account's item says of a server: its token, no sign-in for it, or why the item could not be read. */
export type StoredSignIn = { token: StoredToken } | { none: true } | { unread: string };

/**
 * The sign-in Claude Code stored for an MCP server. The console reads it and never writes or refreshes it, so Claude
 * Code stays the only one that refreshes (ADR 0005). Tests replace it.
 */
export interface ClaudeCredentials {
  /**
   * The token for the server registered under `name` at `url`, from the item of the Claude Code folder `configDir`, or
   * Claude Code's unsuffixed item when `null`; null when Claude Code holds none, or the OS refused the read.
   */
  mcpToken(name: string, url: string, configDir?: string | null): Promise<StoredToken | null>;
  /** The same, from the item of the Claude account whose folder is `configDir`, with why it could not be read. */
  mcpSignIn(name: string, url: string, configDir: string): Promise<StoredSignIn>;
  /**
   * The Claude sign-in Claude Code keeps for the account whose folder is `configDir`: its OAuth access token and when it
   * ends. `null` when there is none or the OS refused the read. Read only; Claude Code alone refreshes it.
   */
  claudeToken(configDir: string): Promise<StoredToken | null>;
}

const entrySchema = z.object({
  serverName: z.string(),
  serverUrl: z.string().optional(),
  accessToken: z.string().optional(),
  expiresAt: z.number().optional(),
});
const itemSchema = z.object({ mcpOAuth: z.record(z.string(), entrySchema).optional() });
const claudeSchema = z.object({
  claudeAiOauth: z.object({ accessToken: z.string().min(1), expiresAt: z.number().optional() }),
});

/** A stored expiry is milliseconds; a value that small is seconds. */
const asMilliseconds = (at: number): number => (at < 1e11 ? at * 1000 : at);

const sameUrl = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/** Reads Claude Code's sign-ins from wherever this OS keeps them; subclasses say where with `item`. */
abstract class StoredClaudeCredentials implements ClaudeCredentials {
  async mcpToken(name: string, url: string, configDir: string | null = null): Promise<StoredToken | null> {
    const read = await this.read(name, url, configDir);
    return 'token' in read ? read.token : null;
  }

  mcpSignIn(name: string, url: string, configDir: string): Promise<StoredSignIn> {
    return this.read(name, url, configDir);
  }

  async claudeToken(configDir: string): Promise<StoredToken | null> {
    const raw = await this.item(configDir);
    if (typeof raw !== 'string') return null;
    const item = claudeSchema.safeParse(safeJson(raw));
    if (!item.success) return null;
    const { accessToken, expiresAt } = item.data.claudeAiOauth;
    return { accessToken, expiresAt: expiresAt ? asMilliseconds(expiresAt) : null };
  }

  private async read(name: string, url: string, configDir: string | null): Promise<StoredSignIn> {
    const raw = await this.item(configDir);
    return typeof raw === 'string' ? signInOf(raw, name, url) : raw;
  }

  /** The item's text, or why it could not be read. */
  protected abstract item(configDir: string | null): Promise<string | { unread: string }>;
}

/** Claude Code's item in the login Keychain, read through the `security` tool. The first read shows a macOS prompt. */
export class MacClaudeCredentials extends StoredClaudeCredentials {
  protected async item(configDir: string | null): Promise<string | { unread: string }> {
    if (process.platform !== 'darwin') return { unread: 'only macOS keeps Claude Code sign-ins in the Keychain' };
    try {
      const { stdout } = await run('security', ['find-generic-password', '-s', credentialsItem(configDir), '-w'], {
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      // 44 is `security`'s "not found"; anything else is the operator refusing the prompt or the Keychain locked.
      return (error as { code?: unknown }).code === 44
        ? { unread: 'Claude Code keeps no sign-in item for this account' }
        : { unread: "macOS did not let the console read Claude Code's sign-in" };
    }
  }
}

/**
 * Claude Code's sign-ins on Linux and Windows: `.credentials.json` in its config folder, which is `configDir`, else
 * `$CLAUDE_CONFIG_DIR`, else `~/.claude`.
 */
export class FileClaudeCredentials extends StoredClaudeCredentials {
  constructor(
    private readonly home: string = homedir(),
    private readonly env: Record<string, string | undefined> = process.env,
  ) {
    super();
  }

  protected async item(configDir: string | null): Promise<string | { unread: string }> {
    const folder = configDir ?? (this.env.CLAUDE_CONFIG_DIR || path.join(this.home, '.claude'));
    try {
      return await readFile(path.join(folder, '.credentials.json'), 'utf8');
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { unread: 'Claude Code keeps no sign-in item for this account' }
        : { unread: "the console could not read Claude Code's sign-in file" };
    }
  }
}

/** Claude Code's sign-ins where it keeps them on `platform`: the Keychain item on macOS, a file elsewhere. */
export function systemClaudeCredentials(platform: NodeJS.Platform = process.platform): ClaudeCredentials {
  return platform === 'darwin' ? new MacClaudeCredentials() : new FileClaudeCredentials();
}

/** What Claude Code's item says of the server registered under `name` at `url`: its name and address both must match. */
export function signInOf(raw: string, name: string, url: string): StoredSignIn {
  const item = itemSchema.safeParse(safeJson(raw));
  if (!item.success) return { unread: "Claude Code's sign-in item reads in a form the console does not know" };
  const entry = Object.values(item.data.mcpOAuth ?? {}).find(
    (found) => found.serverName === name && found.serverUrl !== undefined && sameUrl(found.serverUrl, url),
  );
  if (entry?.accessToken === undefined || entry.accessToken === '') return { none: true };
  return {
    token: { accessToken: entry.accessToken, expiresAt: entry.expiresAt ? asMilliseconds(entry.expiresAt) : null },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}
