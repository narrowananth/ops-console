import { ErrorCode, type McpOAuthClient } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { execProgram, programCommand, spawnProgram } from '../common/platform';
import { loadPty } from '../common/pty';

const run = execProgram;

export const CLAUDE_CLI = Symbol('CLAUDE_CLI');

export type McpScope = 'local' | 'project' | 'user';
const serverConfigSchema = z.discriminatedUnion('transport', [
  z.object({
    name: z.string(),
    transport: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: z.record(z.string(), z.string()),
  }),
  z.object({
    name: z.string(),
    transport: z.enum(['http', 'sse']),
    url: z.url(),
    headers: z.record(z.string(), z.string()),
  }),
]);
export type McpServerConfig = z.infer<typeof serverConfigSchema>;

/**
 * What `claude mcp add` takes. No secret goes on its command line, where `ps` shows it to every user of the machine:
 * `mcpAdd` leaves out the headers and a URL's sign-in and query, and the caller writes them with `writeUrlAndHeaders`.
 */
export type McpServerToAdd = (
  | { name: string; transport: 'stdio'; command: string; args: string[] }
  | {
      name: string;
      transport: 'http' | 'sse';
      url: string;
      headers: Record<string, string>;
      oauth?: McpOAuthClient | null;
    }
) & { scope: McpScope };

/** Which account's config `claude mcp` edits; `cwd` is the directory a `local` scope server belongs to. */
export type McpTarget = { configDir: ConfigDir; cwd?: string };

const authStatusSchema = z.object({
  loggedIn: z.boolean(),
  email: z.string().nullish(),
  subscriptionType: z.string().nullish(),
});

export type AuthStatus = { signedIn: boolean; email: string | null; plan: string | null };

/** `null` runs `claude` with the operator's own Claude Code setup; a path sets `CLAUDE_CONFIG_DIR`. */
export type ConfigDir = string | null;

export const LOGIN_TIMEOUT_MS = 5 * 60_000;

/**
 * What an Agent account adds to a `claude` it runs as: its Environment, set over the daemon's and under the config
 * dir, and its Check timeout for `auth status` (docs/specs/agents-and-accounts.md).
 */
export type AccountRun = { env?: Record<string, string>; timeoutMs?: number };

/** A sign-in started by `authLogin`. */
export type AuthLogin = {
  /** The page to sign in on, from any browser; rejects when the sign-in ends before the CLI prints it. */
  link: Promise<string>;
  /** Hands the CLI the code Anthropic shows after a sign-in through `link`. */
  sendCode: (code: string) => void;
  /** Resolves once signed in; rejects with the CLI's reason when the sign-in fails, is stopped or times out. */
  done: Promise<void>;
};

/**
 * What the shell can hand `claude` that beats the config dir's own sign-in: three credentials, and an API host
 * that answers the account's token with 401 (a gateway expects its own token).
 */
const ENV_CREDENTIALS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL'];

/**
 * The environment for `claude` under a config dir. An added account signs in through its own dir, so shell
 * credentials are dropped: left in, every account reads as signed in and runs bill the shell's login, or fail.
 */
export function claudeEnv(configDir: ConfigDir): NodeJS.ProcessEnv {
  if (configDir === null) return process.env;
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
  for (const name of ENV_CREDENTIALS) delete env[name];
  return env;
}

/** `claudeEnv` with an account's own variables over the daemon's; the config dir stays the account's. */
export function accountEnv(configDir: ConfigDir, own: Record<string, string>): NodeJS.ProcessEnv {
  const env = claudeEnv(configDir);
  return Object.keys(own).length === 0
    ? env
    : { ...env, ...own, ...(configDir === null ? {} : { CLAUDE_CONFIG_DIR: configDir }) };
}

/** A server's URL without its sign-in and query, which may carry a key: `ps` shows a command line to every user. */
export function bareUrl(given: string): string {
  const url = new URL(given);
  if (!url.username && !url.password && !url.search) return given;
  url.username = '';
  url.password = '';
  url.search = '';
  return url.href;
}

/** `claude mcp get` joins args with spaces, so an arg holding a space comes back split. */
export class ClaudeCli {
  /** Ends the `claude` calls under way when the daemon stops. */
  private readonly stopping = new AbortController();

  constructor(readonly bin = 'claude') {}

  /** Stops every `claude` call under way and refuses new ones: the daemon is shutting down. */
  stopAll(): void {
    this.stopping.abort();
  }

  async mcpGet(name: string): Promise<McpServerConfig> {
    const output = await this.exec(['mcp', 'get', name], 'mcp get', { configDir: null });
    const fields = new Map<string, string>();
    const block: Record<string, string> = {};
    let inBlock = false;
    for (const line of output.split('\n')) {
      const nested = /^ {4,}(\S.*)$/.exec(line);
      const field = /^ {2}([A-Za-z]+): ?(.*)$/.exec(line);
      if (nested && inBlock) {
        const pair = /^([^=:]+)(?:=|: )(.*)$/.exec(nested[1] ?? '');
        if (pair) block[(pair[1] ?? '').trim()] = pair[2] ?? '';
      } else if (field) {
        fields.set(field[1] ?? '', field[2] ?? '');
        inBlock = field[1] === 'Environment' || field[1] === 'Headers';
      }
    }
    const type = fields.get('Type');
    return serverConfigSchema.parse(
      type === 'stdio'
        ? { name, transport: 'stdio', command: fields.get('Command'), args: splitArgs(fields.get('Args')), env: block }
        : { name, transport: type, url: fields.get('URL'), headers: block },
    );
  }

  async mcpAdd(server: McpServerToAdd, target: McpTarget): Promise<void> {
    const args =
      server.transport === 'stdio'
        ? [server.name, '--', server.command, ...server.args]
        : [
            '--transport',
            server.transport,
            ...(server.oauth
              ? ['--client-id', server.oauth.client_id, '--callback-port', String(server.oauth.callback_port)]
              : []),
            server.name,
            bareUrl(server.url),
          ];
    await this.exec(['mcp', 'add', '--scope', server.scope, ...args], 'mcp add', target);
  }

  async mcpRemove(name: string, scope: McpScope, target: McpTarget): Promise<void> {
    await this.exec(['mcp', 'remove', name, '--scope', scope], 'mcp remove', target);
  }

  /**
   * Opens the browser and ends when the operator finishes the server's sign-in, or on `signal` or the timeout.
   * `claude mcp login` refuses to start without a terminal on stdin, so it runs in a pseudo-terminal.
   */
  async mcpLogin(name: string, configDir: ConfigDir, signal: AbortSignal): Promise<void> {
    const pty = await loadPty();
    const env = Object.fromEntries(
      Object.entries(claudeEnv(configDir)).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    const command = programCommand(this.bin, ['mcp', 'login', name], process.platform, env);
    // node-pty quotes an argument list itself; a cmd.exe line, already escaped, goes as one string.
    const args = command.windowsVerbatimArguments ? command.args.join(' ') : command.args;
    const login = pty.spawn(command.file, args, { cols: 120, rows: 30, env });
    const stop = () => login.kill();
    const timer = setTimeout(stop, LOGIN_TIMEOUT_MS);
    signal.addEventListener('abort', stop, { once: true });
    // Only the last few lines are kept, for the reason a sign-in failed; earlier ones hold the sign-in URL.
    let tail = '';
    login.onData((data) => {
      tail = (tail + data).slice(-2000);
    });
    const exitCode = await new Promise<number>((resolve) => login.onExit((event) => resolve(event.exitCode)));
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    if (exitCode !== 0) throw new ApiError(502, ErrorCode.UpstreamFailed, loginFailure(tail));
  }

  async mcpLogout(name: string, configDir: ConfigDir): Promise<void> {
    await this.exec(['mcp', 'logout', name], 'mcp logout', { configDir });
  }

  async authStatus(configDir: ConfigDir, account: AccountRun = {}): Promise<AuthStatus> {
    // Signed out exits 1, with the same JSON on stdout.
    const output = await this.exec(['auth', 'status', '--json'], 'auth status', { configDir }, [0, 1], account);
    const status = authStatusSchema.parse(JSON.parse(output));
    return { signedIn: status.loggedIn, email: status.email ?? null, plan: status.subscriptionType ?? null };
  }

  /**
   * Starts Anthropic's sign-in. It ends when someone finishes it, or on `signal` or the timeout. With `openBrowser`
   * the CLI opens a browser tab on this machine. Without it, the sign-in goes through the link the CLI prints, which
   * works in any browser. Anthropic then shows a one-time code that goes back to the CLI through `sendCode`.
   */
  authLogin(
    configDir: ConfigDir,
    signal: AbortSignal,
    {
      openBrowser,
      timeoutMs,
      env: own = {},
    }: { openBrowser: boolean; timeoutMs: number; env?: Record<string, string> },
  ): AuthLogin {
    // The CLI runs `$BROWSER <url>` in place of `open`; `true` does nothing.
    const base = accountEnv(configDir, own);
    const env = openBrowser ? base : { ...base, BROWSER: 'true' };
    const child = spawnProgram(this.bin, ['auth', 'login', '--claudeai'], { env, signal, timeout: timeoutMs });
    child.on('error', () => {});
    child.stdin.on('error', () => {});
    // Only a sign-in through the link takes a pasted code.
    if (openBrowser) child.stdin.end();
    let output = '';
    // A program that cannot start (not found, not executable) closes with no output: say which one, not just "failed".
    let startError: string | null = null;
    child.on('error', (error: NodeJS.ErrnoException) => {
      startError =
        error.code === 'ENOENT'
          ? `Claude Code is not installed: ${this.bin} was not found`
          : `Claude Code could not start: ${error.message}`;
    });
    const link = new Promise<string>((resolve, reject) => {
      const read = (data: Buffer) => {
        output = (output + data.toString()).slice(-4000);
        const url = /visit: (https:\/\/\S+)/.exec(output)?.[1];
        if (url) resolve(url);
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('close', () => reject(new Error('the sign-in ended before it printed a link')));
    });
    link.catch(() => {});
    const done = new Promise<void>((resolve, reject) => {
      // Ends at once on `signal`, as it did before the CLI exits.
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new ApiError(502, ErrorCode.UpstreamFailed, startError ?? authLoginFailure(output)));
      });
    });
    return {
      link,
      sendCode: (code) => {
        if (child.stdin.writable) child.stdin.write(`${code}\n`);
      },
      done,
    };
  }

  async authLogout(configDir: ConfigDir, account: AccountRun = {}): Promise<void> {
    await this.exec(['auth', 'logout'], 'auth logout', { configDir }, [0], account);
  }

  /** Errors name the subcommand only: arguments and output may hold secrets. */
  private async exec(
    args: string[],
    subcommand: string,
    { configDir, cwd }: McpTarget,
    exitCodes = [0],
    account: AccountRun = {},
  ): Promise<string> {
    try {
      const { stdout } = await run(this.bin, args, {
        maxBuffer: 10 * 1024 * 1024,
        env: accountEnv(configDir, account.env ?? {}),
        cwd,
        signal: this.stopping.signal,
        ...(account.timeoutMs === undefined ? {} : { timeout: account.timeoutMs }),
      });
      return stdout;
    } catch (error) {
      const { code, stdout, killed } = error as { code?: unknown; stdout?: unknown; killed?: unknown };
      if (typeof code === 'number' && exitCodes.includes(code) && typeof stdout === 'string') return stdout;
      if (killed === true && account.timeoutMs !== undefined && !this.stopping.signal.aborted) {
        throw new ApiError(
          504,
          ErrorCode.UpstreamFailed,
          `\`claude ${subcommand}\` did not answer within ${account.timeoutMs / 1000} s`,
        );
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`claude ${subcommand}\` failed (${String(code)})`);
    }
  }
}

/** Claude Code's own reason from `claude mcp login` output, URLs dropped; a generic line when it gave none. */
function loginFailure(output: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
  const plain = output.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[a-zA-Z]/g, '');
  const line = plain.match(/Couldn't complete authentication[^\r\n]*/)?.[0];
  return line ? line.replace(/https?:\/\/\S+/g, '<url>').trim() : '`claude mcp login` failed';
}

/** Claude Code's reason from `claude auth login` output, without its "sign in again" advice or URLs. */
function authLoginFailure(output: string): string {
  const line = output.match(/Login failed: ([^\r\n]*)/)?.[1];
  if (!line) return '`claude auth login` failed';
  return line
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\s*Sign in again[^.]*\./, '')
    .trim();
}

function splitArgs(text: string | undefined): string[] {
  return text?.trim() ? text.trim().split(/\s+/) : [];
}
