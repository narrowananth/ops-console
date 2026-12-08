import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { redact } from '../action-log/redact';

const exec = promisify(execFile);

/** The integration CLIs a run may ask the console to run for it, as the operator. */
const INTEGRATION_CLIS = ['pup', 'gh', 'glab', 'bkt', 'slashdocs'] as const;
export type IntegrationCliName = (typeof INTEGRATION_CLIS)[number];

export const integrationInputSchema = z.object({
  cli: z.enum(INTEGRATION_CLIS),
  /** The command words first (`pr view 12`), then the flags (`--repo owner/name`). One argument per entry, no shell. */
  args: z.array(z.string().max(20_000)).min(1).max(40),
});
export type IntegrationInput = z.infer<typeof integrationInputSchema>;

/** What the agent's `run_integration` tool calls. */
export interface IntegrationRunner {
  /** Runs a command as the operator. Output is redacted and cut to a size the agent can read. */
  run(input: IntegrationInput): Promise<{ text: string; ok: boolean }>;
}

const OUTPUT_CHARS = 100_000;
const TIMEOUT_MS = 60_000;

/** The environment a CLI gets: where to find itself and its own sign-in, and nothing of the daemon's. */
export function cliEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const pick = (name: string) => (source[name] ? { [name]: source[name] as string } : {});
  const bins = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const base = (source.PATH ?? '').split(':').filter(Boolean);
  return {
    ...pick('HOME'),
    ...pick('USER'),
    ...pick('LOGNAME'),
    ...pick('LANG'),
    ...pick('TMPDIR'),
    PATH: [...new Set([...base, ...bins])].join(':'),
    NO_COLOR: '1',
    GH_PROMPT_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

/**
 * Runs `cli` with `args` in `cwd`, no shell, no stdin, under a time and size cap. Never throws on a failed command.
 */
export async function runCli(
  cli: IntegrationCliName,
  args: string[],
  cwd: string,
): Promise<{ text: string; ok: boolean }> {
  try {
    const pending = exec(cli, args, {
      cwd,
      env: cliEnv(),
      timeout: TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    pending.child.stdin?.end();
    const { stdout, stderr } = await pending;
    return { text: cap(`${stdout}${stderr ? `\n${stderr}` : ''}`), ok: true };
  } catch (error) {
    const { stdout, stderr, killed, code } = error as {
      stdout?: unknown;
      stderr?: unknown;
      killed?: boolean;
      code?: unknown;
    };
    const out = `${typeof stdout === 'string' ? stdout : ''}${typeof stderr === 'string' && stderr ? `\n${stderr}` : ''}`;
    const why = killed
      ? `${cli} ran past ${TIMEOUT_MS / 1000} seconds and was stopped.`
      : code === 'ENOENT'
        ? `${cli} is not installed.`
        : '';
    return { text: cap(`${why}\n${out}`.trim() || `${cli} failed.`), ok: false };
  }
}

function cap(text: string): string {
  const safe = redact(text);
  return safe.length > OUTPUT_CHARS ? `${safe.slice(0, OUTPUT_CHARS)}\n… cut at ${OUTPUT_CHARS} characters.` : safe;
}
