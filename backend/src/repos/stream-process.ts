import { spawn } from 'node:child_process';
import { yielding, yieldRunning } from '../common/platform';

export type OutputStream = 'stdout' | 'stderr';

/** One line a streamed process printed, without its line break. */
export type OutputLine = { stream: OutputStream; text: string };

export type Streamed = { code: number | null; timedOut: boolean; tail: string[] };

/** Lines a streamed process keeps for its error message. */
const TAIL_LINES = 40;

/**
 * Runs `bin` with `args` in `cwd` and hands each line it prints to `onLine` as it comes; carriage-return progress
 * (`50%\r60%\r`) counts as lines too. Resolves with the exit code and the last lines, never rejects: the caller decides
 * what a code means. `timeout` kills the process tree's leader. The process ranks below the console (`yielding`): a
 * Repo's hook may run its whole test suite.
 */
export function streamProcess(
  bin: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    onLine?: (line: OutputLine) => void;
    timeout?: number;
    signal?: AbortSignal;
  },
): Promise<Streamed> {
  return new Promise((resolve) => {
    const tail: string[] = [];
    let timedOut = false;
    const ranked = yielding(bin, args, options.env);
    const child = spawn(ranked.command, ranked.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.signal ? { signal: options.signal } : {}),
    });
    yieldRunning(child.pid);
    const timer =
      options.timeout === undefined
        ? null
        : setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
          }, options.timeout);
    const reader = (stream: OutputStream) => {
      let rest = '';
      return {
        data: (chunk: Buffer) => {
          const parts = (rest + chunk.toString('utf8')).split(/\r\n|\n|\r/);
          rest = parts.pop() ?? '';
          for (const text of parts) emit(stream, text);
        },
        end: () => {
          if (rest !== '') emit(stream, rest);
          rest = '';
        },
      };
    };
    const emit = (stream: OutputStream, text: string) => {
      if (text.trim() === '') return;
      tail.push(text);
      if (tail.length > TAIL_LINES) tail.shift();
      options.onLine?.({ stream, text });
    };
    const out = reader('stdout');
    const err = reader('stderr');
    child.stdout.on('data', out.data);
    child.stderr.on('data', err.data);
    child.once('error', (error) => {
      if (timer) clearTimeout(timer);
      emit('stderr', error.message);
      resolve({ code: null, timedOut, tail });
    });
    child.once('close', (code) => {
      if (timer) clearTimeout(timer);
      out.end();
      err.end();
      resolve({ code, timedOut, tail });
    });
  });
}
