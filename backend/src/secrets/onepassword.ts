import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { SecretProvider } from '@ops-console/shared';
import { SecretProviderId } from '@ops-console/shared';
import { type ProgramCommand, programCommand } from '../common/platform';

/** What one run of `op` printed. */
export type OpResult = { code: number; stdout: string; stderr: string };
/** Runs `op` with `args`, writing `input` to it when given. */
export type RunOp = (op: string, args: string[], input?: string) => Promise<OpResult>;

/** A read may wait on the operator's Touch ID or password in the 1Password app. */
const READ_LIMIT_MS = 90_000;
const STATUS_LIMIT_MS = 15_000;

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
 * Connection with three references asks the operator once. `account`, when set, goes to every run as `--account`, and
 * the status checks that `op` is signed in to it.
 */
export class OnePassword {
  readonly prefix = 'op://';

  constructor(
    private readonly findOp: () => Promise<string | null>,
    private readonly account: () => string,
    private readonly run: RunOp = runOp(),
    private readonly runStatus: RunOp = runOp(STATUS_LIMIT_MS),
  ) {}

  private accountArgs(): string[] {
    const account = this.account();
    return account ? ['--account', account] : [];
  }

  private async op(): Promise<string> {
    const op = await this.findOp();
    if (op === null) throw new Error('1Password CLI (op) is not installed: Settings › Secrets says how to add it');
    return op;
  }

  /** Each reference's secret, in order. Throws with `op`'s words when any one fails. */
  async read(references: readonly string[]): Promise<string[]> {
    if (references.length === 0) return [];
    const op = await this.op();
    if (references.length === 1) {
      const result = await this.run(op, ['read', '--no-newline', ...this.accountArgs(), references[0] ?? '']);
      if (result.code !== 0) throw new Error(`1Password could not read ${references[0]}: ${opProblem(result)}`);
      return [result.stdout];
    }
    // A marker no secret holds parts the answers, which may run over several lines, as a private key does.
    const marker = `\n--ops-console-${randomUUID()}--\n`;
    const template = references.map((reference) => `{{ ${reference} }}`).join(marker);
    const result = await this.run(op, ['inject', ...this.accountArgs()], template);
    if (result.code !== 0) throw new Error(`1Password could not read ${references.join(', ')}: ${opProblem(result)}`);
    const values = result.stdout.split(marker);
    if (values.length !== references.length) throw new Error('1Password answered with a different number of secrets');
    return values;
  }

  /** Installed, its version, and whom it is signed in as. */
  async status(): Promise<SecretProvider> {
    const base = {
      id: SecretProviderId.OnePassword,
      label: '1Password',
      prefix: this.prefix,
      account: this.account(),
    } as const;
    const op = await this.findOp();
    if (op === null) {
      return { ...base, version: null, signed_in_as: null, problem: 'The 1Password CLI (op) is not installed.' };
    }
    const version = await this.runStatus(op, ['--version']);
    if (version.code !== 0) return { ...base, version: null, signed_in_as: null, problem: opProblem(version) };
    const whoami = await this.runStatus(op, ['whoami', '--format', 'json', ...this.accountArgs()]);
    const who = whoami.code === 0 ? signedInAs(whoami.stdout) : null;
    return {
      ...base,
      version: version.stdout.trim(),
      signed_in_as: who,
      problem:
        who !== null
          ? null
          : `Not signed in${base.account ? ` to ${base.account}` : ''}: ${opProblem(whoami)}. Turn on "Integrate with 1Password CLI" in the 1Password app, or run op signin.`,
    };
  }
}

function signedInAs(json: string): string | null {
  try {
    const who = JSON.parse(json) as { email?: unknown; url?: unknown };
    const parts = [who.email, who.url].filter((part): part is string => typeof part === 'string' && part !== '');
    return parts.length > 0 ? parts.join(' on ') : 'signed in';
  } catch {
    return null;
  }
}
