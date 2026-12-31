import { closeSync, openSync, writeSync } from 'node:fs';
import { ReadStream } from 'node:tty';
import type { Runtime } from '@ops-console/shared';
import { z } from 'zod';

/** `GET /machine/admin`, as the administrator-access spec gives it. */
const ADMIN_STATES = ['on', 'off', 'waiting_for_password', 'waiting_for_approval', 'not_working'] as const;
export type AdminStateName = (typeof ADMIN_STATES)[number];

const adminStateSchema = z.object({
  on: z.boolean(),
  os: z.enum(['darwin', 'linux', 'win32']),
  mechanism: z.enum(['sudo', 'elevated_task']),
  problem: z.string().nullable(),
  /** On unless the operator turned it off; waiting until the password or the UAC approval comes. */
  state: z.enum(ADMIN_STATES).optional(),
});
export type AdminState = z.infer<typeof adminStateSchema>;

/** The state, read from a daemon that reports it, or worked out from `on` and `problem` for one from before. */
export const stateOf = (admin: AdminState): AdminStateName =>
  admin.state ?? (admin.on ? 'on' : admin.problem ? 'not_working' : 'off');

/** What each state reads as on the terminal. */
export const STATE_LINES: Record<AdminStateName, string> = {
  on: 'on',
  off: 'off',
  waiting_for_password: 'waiting for your sudo password',
  waiting_for_approval: 'waiting for your approval (UAC)',
  not_working: 'not working: the stored sudo password is no longer accepted',
};

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export type AdminAnswer =
  | { ok: true; state: AdminState }
  | { ok: false; status: number; code: string | null; message: string };

/**
 * `GET` or `PUT /machine/admin` on the running daemon. `record_only` tells it the CLI has already changed the task
 * through UAC, so it keeps the preference and raises no UAC prompt of its own.
 */
export async function adminCall(
  runtime: Runtime,
  body?: { on: boolean; password?: string; record_only?: boolean },
): Promise<AdminAnswer> {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api/machine/admin`, {
    method: body ? 'PUT' : 'GET',
    headers: { Authorization: `Bearer ${runtime.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const json: unknown = await response.json().catch(() => null);
  if (response.ok) {
    const state = z.object({ data: adminStateSchema }).safeParse(json);
    if (state.success) return { ok: true, state: state.data.data };
    return { ok: false, status: response.status, code: null, message: 'the daemon answered something unexpected' };
  }
  const error = errorSchema.safeParse(json);
  return error.success
    ? { ok: false, status: response.status, ...error.data.error }
    : { ok: false, status: response.status, code: null, message: `the daemon answered ${response.status}` };
}

/** The mechanism as the operator reads it. */
export const mechanismName = (state: AdminState) =>
  state.mechanism === 'sudo' ? 'sudo, through the console' : 'the ops-console task, elevated';

/** Everything piped to this command, less one final line break: `admin on --password-stdin`. */
export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '');
}

/** Whether this command has a terminal to ask on, whatever its stdin is. */
export function hasTerminal(): boolean {
  try {
    closeSync(openSync('/dev/tty', 'r'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a password from the terminal with nothing echoed, whatever stdin is (`curl … | sh` pipes the script there).
 * `null` when no terminal is attached; `undefined` when the operator pressed Ctrl-C.
 */
export async function readPassword(prompt: string): Promise<string | null | undefined> {
  let fd: number;
  let out: number;
  try {
    fd = openSync('/dev/tty', 'r');
    out = openSync('/dev/tty', 'w');
  } catch {
    return null;
  }
  const input = new ReadStream(fd);
  const write = (text: string) => {
    try {
      writeSync(out, text);
    } catch {
      // A terminal that closed meanwhile; the read below ends too.
    }
  };
  // Before the prompt, so an answer pasted the moment it shows is not echoed.
  input.setRawMode(true);
  write(prompt);
  const value = await new Promise<string | undefined>((resolve) => {
    let typed: string[] = [];
    input.on('data', (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') return resolve(typed.join(''));
        if (char === '\u0003') return resolve(undefined);
        if (char === '\u007f' || char === '\b') typed = typed.slice(0, -1);
        else if (char >= ' ') typed.push(char);
      }
    });
    input.once('end', () => resolve(undefined));
  });
  input.setRawMode(false);
  input.destroy();
  write('\n');
  closeSync(out);
  return value;
}
