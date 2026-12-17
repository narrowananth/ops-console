import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';

/** What starts the Codex CLI: a program and the arguments that come before `app-server`. */
export type CodexCommand = { command: string; args: string[] };

/** The platform package each Mac and Linux build of `@openai/codex` ships its binary in, by target triple. */
const PLATFORMS: Record<string, { triple: string; pkg: string }> = {
  'darwin-arm64': { triple: 'aarch64-apple-darwin', pkg: '@openai/codex-darwin-arm64' },
  'darwin-x64': { triple: 'x86_64-apple-darwin', pkg: '@openai/codex-darwin-x64' },
  'linux-arm64': { triple: 'aarch64-unknown-linux-musl', pkg: '@openai/codex-linux-arm64' },
  'linux-x64': { triple: 'x86_64-unknown-linux-musl', pkg: '@openai/codex-linux-x64' },
};

/**
 * The pinned Codex CLI's binary, found as `@openai/codex` finds it: its platform package's
 * `vendor/<triple>/bin/codex`, resolved from the main package, which lists the platform packages as its own.
 */
export function pinnedCodex(): CodexCommand {
  const platform = PLATFORMS[`${process.platform}-${process.arch}`];
  if (!platform) throw new Error(`Codex does not run on ${process.platform} ${process.arch}`);
  const main = createRequire(import.meta.url).resolve('@openai/codex/package.json');
  const vendor = path.dirname(createRequire(main).resolve(`${platform.pkg}/package.json`));
  return { command: path.join(vendor, 'vendor', platform.triple, 'bin', 'codex'), args: [] };
}

/** One line from the app-server: a response to the console's request, a request of its own, or a notification. */
const incomingSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

/** The app-server answered a request with an error. */
export class CodexRpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
  ) {
    super(`${method}: ${message}`);
  }
}

/** The app-server's own requests: approvals, questions and token refreshes. Answers with the result to send back. */
export type ServerRequestHandler = (method: string, params: unknown) => Promise<unknown>;

const STDERR_KEPT = 4000;

/**
 * A `codex app-server` process over stdio: JSON-RPC 2.0 messages, one per line, without the `jsonrpc` field. The
 * console sends requests and notifications; the server answers, sends notifications and asks requests of its own.
 */
export class CodexAppServer {
  private nextId = 1;
  private readonly pending = new Map<number, { method: string; settle: (value: unknown, error?: Error) => void }>();
  private notifications: (method: string, params: unknown) => void = () => {};
  private requests: ServerRequestHandler = async (method) => {
    throw new CodexRpcError(method, -32601, 'not handled');
  };
  private stderr = '';
  /** Settles when the process ended, with the end of what it wrote to stderr. */
  readonly exited: Promise<string>;

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-STDERR_KEPT);
    });
    this.exited = new Promise((resolve) => {
      child.once('close', () => {
        const ended = new Error(`the Codex app-server exited${this.stderr ? `: ${this.stderr.trim()}` : ''}`);
        for (const { settle } of this.pending.values()) settle(undefined, ended);
        this.pending.clear();
        resolve(this.stderr);
      });
    });
    // A spawn failure (no binary) ends the process the same way.
    child.once('error', (error) => {
      this.stderr += error.message;
    });
    createInterface({ input: child.stdout }).on('line', (line) => this.receive(line));
  }

  /** Starts `codex app-server` with `CODEX_HOME` at `home` and each `-c key=value` in `config`. */
  static start(launch: CodexCommand, home: string, config: string[], env: Record<string, string> = {}): CodexAppServer {
    const child = spawn(launch.command, [...launch.args, ...config.flatMap((entry) => ['-c', entry]), 'app-server'], {
      env: { ...process.env, ...env, CODEX_HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return new CodexAppServer(child);
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notifications = handler;
  }

  onRequest(handler: ServerRequestHandler): void {
    this.requests = handler;
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        method,
        settle: (value, error) => (error ? reject(error) : resolve(value)),
      });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params });
  }

  /** Ends the process; a request still waiting fails. */
  close(): void {
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGTERM');
  }

  private send(message: object): void {
    if (!this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    if (line.trim() === '') return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return;
    }
    const parsed = incomingSchema.safeParse(raw);
    if (!parsed.success) return;
    const { id, method, params, result, error } = parsed.data;
    if (method !== undefined && id !== undefined) {
      void this.requests(method, params).then(
        (answer) => this.send({ id, result: answer }),
        (failure: unknown) =>
          this.send({
            id,
            error: {
              code: failure instanceof CodexRpcError ? failure.code : -32603,
              message: failure instanceof Error ? failure.message : String(failure),
            },
          }),
      );
      return;
    }
    if (method !== undefined) {
      this.notifications(method, params);
      return;
    }
    if (typeof id !== 'number') return;
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    if (error) waiting.settle(undefined, new CodexRpcError(waiting.method, error.code, error.message));
    else waiting.settle(result);
  }
}

/** The Codex home every run shares, under the data folder: its threads, so a thread resumes on any ChatGPT account. */
export async function codexHome(dataDir: string): Promise<string> {
  const home = path.join(dataDir, 'codex-home');
  await mkdir(home, { recursive: true, mode: 0o700 });
  return home;
}

/** The app-server keeps the tokens the console hands it in memory only. */
export const EPHEMERAL_AUTH = 'cli_auth_credentials_store="ephemeral"';

/** The tokens of a ChatGPT account the console signed in. */
export type ChatgptTokens = { accessToken: string; accountId: string; plan: string | null };

/** The handshake every connection opens with; with `tokens`, the app-server then runs as that ChatGPT account. */
export async function openSession(server: CodexAppServer, tokens: ChatgptTokens | null): Promise<void> {
  await server.request('initialize', {
    clientInfo: { name: 'ops-console', title: 'Ops Console', version: '1' },
    capabilities: { experimentalApi: true },
  });
  server.notify('initialized');
  if (tokens === null) return;
  await server.request('account/login/start', {
    type: 'chatgptAuthTokens',
    accessToken: tokens.accessToken,
    chatgptAccountId: tokens.accountId,
    chatgptPlanType: tokens.plan,
  });
}
