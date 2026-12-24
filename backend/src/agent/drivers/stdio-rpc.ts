import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { pastProxy } from '../../common/outbound-http';
import { spawnProgram } from '../../common/platform';
import { maskSecrets } from '../../secrets/secret-values';

/** One line from the server: a response to the console's request, a request of its own, or a notification. */
const incomingSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

/** The server answered a request with an error. */
export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
  ) {
    super(`${method}: ${message}`);
  }
}

/** The server's own requests, such as approvals and questions. Answers with the result to send back. */
export type ServerRequestHandler = (method: string, params: unknown) => Promise<unknown>;

const STDERR_KEPT = 4000;

/**
 * An agent CLI's server over stdio: JSON-RPC 2.0 messages, one per line, with the `jsonrpc` field or, for Codex's
 * app-server, without it. The console sends requests and notifications; the server answers, sends notifications and
 * asks requests of its own.
 */
export class StdioRpc {
  private nextId = 1;
  private readonly pending = new Map<number, { method: string; settle: (value: unknown, error?: Error) => void }>();
  private notifications: (method: string, params: unknown) => void = () => {};
  private requests: ServerRequestHandler = async (method) => {
    throw new RpcError(method, -32601, 'not handled');
  };
  private stderr = '';
  /** Settles when the process ended, with the end of what it wrote to stderr. */
  readonly exited: Promise<string>;

  protected constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    /** What the error names when the process ends, such as `the Codex app-server`. */
    private readonly label: string,
    /** Whether each message carries `jsonrpc: "2.0"`, as ACP's do. */
    private readonly versioned: boolean,
  ) {
    child.stderr.on('data', (chunk: Buffer) => {
      // Masked before the cut: a mask misses a secret that was cut short.
      this.stderr = maskSecrets(this.stderr + chunk.toString('utf8')).slice(-STDERR_KEPT);
    });
    this.exited = new Promise((resolve) => {
      child.once('close', () => {
        const ended = new Error(`${this.label} exited${this.stderr ? `: ${this.stderr.trim()}` : ''}`);
        for (const { settle } of this.pending.values()) settle(undefined, ended);
        this.pending.clear();
        resolve(this.stderr);
      });
    });
    // A spawn failure (no binary) ends the process the same way.
    child.once('error', (error) => {
      this.stderr += error.message;
    });
    // A server that exits at once leaves a write with nowhere to go: that is its exit, not the daemon's.
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => this.receive(line));
  }

  /** Starts `command` with `args` and the console's environment, `env` on top. */
  static spawn(
    command: string,
    args: string[],
    env: Record<string, string>,
    label: string,
    versioned: boolean,
  ): StdioRpc {
    const child = spawnProgram(command, args, {
      env: pastProxy({ ...process.env, ...env }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return new StdioRpc(child, label, versioned);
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
    this.child.stdin.write(`${JSON.stringify(this.versioned ? { jsonrpc: '2.0', ...message } : message)}\n`);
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
              code: failure instanceof RpcError ? failure.code : -32603,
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
    if (error) waiting.settle(undefined, new RpcError(waiting.method, error.code, error.message));
    else waiting.settle(result);
  }
}
