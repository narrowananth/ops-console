import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { type ProgramCommand, programCommand } from '../common/platform';

/** What one run of `op` printed. */
export type OpResult = { code: number; stdout: string; stderr: string };
/** Runs `op` with `args`, writing `input` to it when given. */
export type RunOp = (op: string, args: string[], input?: string) => Promise<OpResult>;

/** A read may wait on the operator's Touch ID or password in the 1Password app. */
const READ_LIMIT_MS = 90_000;

/**
 * What `op` is given of this process's environment: the operator's own `OP_*`, and where its settings, the 1Password
 * app and the network are. The rest can hold a run's or a server's credentials, and is not `op`'s.
 */
const OP_NAMES = new RegExp(
  `^(${[
    'OP_\\w+|HOME|USER|LOGNAME|PATH|TMPDIR|LANG|LC_\\w+|XDG_\\w+|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY',
    'HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR',
    'USERPROFILE|USERNAME|USERDOMAIN|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC',
    'PATHEXT|TEMP|TMP',
  ].join('|')})$`,
  'i',
);

const opEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => OP_NAMES.test(name)));

/** Runs `op` with no shell; a run past `limitMs` is killed and reads as failed. */
export const runOp =
  (limitMs = READ_LIMIT_MS): RunOp =>
  (op, args, input) =>
    new Promise((resolve) => {
      // Through `programCommand`: an `op` that a package manager put on Windows as a `.cmd` starts too.
      let command: ProgramCommand;
      try {
        command = programCommand(op, args);
      } catch (error) {
        resolve({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) });
        return;
      }
      const child = spawn(command.file, command.args, {
        env: opEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        ...(command.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        stderr += `\nop gave no answer in ${Math.round(limitMs / 1000)} seconds`;
        child.kill();
      }, limitMs);
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: error.message });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      });
      child.stdin.end(input ?? '');
    });

/** `op`'s own words for a failure, without its `[ERROR] <date>` prefix. */
export function opProblem(result: OpResult): string {
  const text = result.stderr
    .split('\n')
    .map((line) => line.replace(/^\[ERROR\]\s+\S+\s+\S+\s+/, '').trim())
    .filter(Boolean)
    .join(' ');
  return text || `op exited with code ${result.code}`;
}

/**
 * 1Password's CLI as a Secret provider. A read runs `op read` for one reference and `op inject` for several, so a
 * Connection with three references asks the operator once. `op` reads from 1Password's default account.
 */
export class OnePassword {
  readonly prefix = 'op://';

  constructor(
    private readonly findOp: () => Promise<string | null>,
    private readonly run: RunOp = runOp(),
  ) {}

  private async op(): Promise<string> {
    const op = await this.findOp();
    if (op === null)
      throw new Error('1Password CLI (op) is not installed: see https://developer.1password.com/docs/cli/get-started/');
    return op;
  }

  /** Each reference's secret, in order. Throws with `op`'s words when any one fails. */
  async read(references: readonly string[]): Promise<string[]> {
    if (references.length === 0) return [];
    const op = await this.op();
    if (references.length === 1) {
      const result = await this.run(op, ['read', '--no-newline', references[0] ?? '']);
      if (result.code !== 0) throw new Error(`1Password could not read ${references[0]}: ${opProblem(result)}`);
      return [result.stdout];
    }
    // A marker no secret holds parts the answers, which may run over several lines, as a private key does.
    const marker = `\n--ops-console-${randomUUID()}--\n`;
    const template = references.map((reference) => `{{ ${reference} }}`).join(marker);
    const result = await this.run(op, ['inject'], template);
    if (result.code !== 0) throw new Error(`1Password could not read ${references.join(', ')}: ${opProblem(result)}`);
    const values = result.stdout.split(marker);
    if (values.length !== references.length) throw new Error('1Password answered with a different number of secrets');
    return values;
  }
}
