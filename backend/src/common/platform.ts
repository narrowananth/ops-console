import {
  type ChildProcess,
  type ExecFileOptions,
  execFile,
  type PromiseWithChild,
  type SpawnOptions,
  spawn,
} from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type ConsolePaths, consolePaths, consolePlatform } from '@ops-console/shared';

type Env = Record<string, string | undefined>;

/** How long an opener may run before it counts as opened: `xdg-open` can stay until the browser it started quits. */
const OPENER_SETTLE_MS = 5_000;

/** The PATH of `env`, under whatever case Windows gave its name. */
function pathOf(env: Env): string {
  if (env.PATH !== undefined) return env.PATH;
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  return key === undefined ? '' : (env[key] ?? '');
}

function runnable(file: string, windows: boolean): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (!windows) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The first `name` on the PATH of `env` that runs, as the OS looks it up: on Windows each PATHEXT ending is tried
 * when `name` has none, and PATH splits on `;`. Null when none is there. No shell runs.
 */
export function findOnPath(name: string, platform: string = process.platform, env: Env = process.env): string | null {
  const windows = platform === 'win32';
  const endings =
    windows && path.win32.extname(name) === ''
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  for (const dir of pathOf(env)
    .split(windows ? ';' : ':')
    .filter(Boolean)) {
    for (const ending of endings) {
      const candidate = path.join(dir, `${name}${ending.toLowerCase()}`);
      if (runnable(candidate, windows)) return candidate;
    }
  }
  return null;
}

/**
 * `command` started so that the console goes first on a full machine: agents and a Repo's hooks run builds and tests
 * that take every core. What the program starts keeps its rank. macOS ranks by quality of service, behind every app the
 * operator uses, and a nice value moves nothing there; Linux by nice value, which a desktop may count only among the
 * console's own programs; Windows has no command that starts a program so and stays out of its way: `yieldRunning` ranks
 * it once it runs. A program that is not there is left as it is, so its own start fails and names it.
 */
export function yielding(
  command: string,
  args: readonly string[],
  env: Env = process.env,
  platform: string = process.platform,
): { command: string; args: string[] } {
  const ranked =
    platform === 'darwin'
      ? ['/usr/sbin/taskpolicy', '-c', 'utility']
      : platform === 'linux'
        ? ['nice', '-n', '10']
        : [];
  const [ranker, ...rank] = ranked;
  const found = path.isAbsolute(command) ? runnable(command, false) : findOnPath(command, platform, env) !== null;
  return ranker === undefined || !found
    ? { command, args: [...args] }
    : { command: ranker, args: [...rank, command, ...args] };
}

/**
 * The Windows half of `yielding`, for the program that just started as `pid`: below normal, behind the console and every
 * app the operator uses. Windows starts what such a program starts below normal too.
 */
export function yieldRunning(pid: number | undefined): void {
  if (process.platform !== 'win32' || pid === undefined) return;
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // It ended already.
  }
}

/**
 * The shell a Terminal opens: `$SHELL` on macOS and Linux, else zsh on macOS and bash on Linux. On Windows
 * PowerShell 7 (`pwsh`) when it is on the PATH, else the Windows PowerShell every Windows has.
 */
export function defaultShell(platform: string = process.platform, env: Env = process.env): string {
  if (platform === 'win32') return findOnPath('pwsh', platform, env) ?? 'powershell.exe';
  if (env.SHELL) return env.SHELL;
  return platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

/** The program and arguments that open `target`, a link or a path, with the OS's own opener. */
export function openerCommand(target: string, platform: string = process.platform): [string, string[]] {
  if (platform === 'darwin') return ['open', [target]];
  // url.dll takes the target as one argument and starts no shell, unlike `start` or `explorer`.
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', target]];
  return ['xdg-open', [target]];
}

/** Opens a link or a path in the operator's browser or file manager. Rejects when the opener is missing or fails. */
export function openExternal(target: string, platform: string = process.platform): Promise<void> {
  const [bin, args] = openerCommand(target, platform);
  return launch(bin, args, platform);
}

/**
 * The argv that starts a program the operator sees. Under the systemd user manager (`INVOCATION_ID` set on Linux) it
 * goes through `systemd-run --user --scope`, into a scope of its own: otherwise it sits in the daemon's cgroup, and
 * `ops-console stop` or an update ends the browser or editor with the daemon. Started directly without `systemd-run`.
 */
export function launchCommand(
  bin: string,
  args: string[],
  platform: string = process.platform,
  env: Env = process.env,
): [string, string[]] {
  if (platform !== 'linux' || !env.INVOCATION_ID) return [bin, args];
  const systemdRun = findOnPath('systemd-run', platform, env);
  return systemdRun === null
    ? [bin, args]
    : [systemdRun, ['--user', '--scope', '--quiet', '--collect', '--', bin, ...args]];
}

/**
 * Starts a program that shows something to the operator, with no shell. Rejects when it is missing or exits with an
 * error; one still running after a few seconds has shown it and is left to run.
 */
export function launch(bin: string, args: string[], platform: string = process.platform): Promise<void> {
  const [file, argv] = launchCommand(bin, args, platform);
  return new Promise((resolve, reject) => {
    const child = spawn(file, argv, { stdio: 'ignore', detached: platform !== 'win32', windowsHide: true });
    const timer = setTimeout(() => {
      child.unref();
      resolve();
    }, OPENER_SETTLE_MS);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${bin} exited with ${signal ?? `code ${code}`}`));
    });
  });
}

/** The console's folders and other apps' settings folder on this OS; an OS the console does not ship for reads as Linux. */
export function machinePaths(
  platform: string = process.platform,
  home: string = os.homedir(),
  env: Env = process.env,
): ConsolePaths {
  return consolePaths(consolePlatform(platform) ?? 'linux', home, env);
}

/** How a program is started: on Windows a batch file goes through `cmd.exe`, which then takes the line verbatim. */
export type ProgramCommand = { file: string; args: string[]; windowsVerbatimArguments?: true };

/** What cmd.exe reads as its own: each one is caret-escaped, as cross-spawn does. */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
/** What no escaping keeps from cmd: it expands `%NAME%` even inside quotes, and a line break ends the command. */
const CMD_UNSAFE = /[%\r\n]/;

/**
 * One argument for a batch file: quoted as the C runtime reads it back, then every cmd metacharacter caret-escaped
 * twice. cmd parses the line once to start the batch file, and again where the file passes `%*` on, as npm's and
 * every other wrapper does; nothing proves a batch file is not one, so every one gets both escapes.
 */
export function cmdArgument(arg: string): string {
  if (CMD_UNSAFE.test(arg)) {
    throw new Error('An argument for a Windows batch file cannot hold % or a line break: cmd.exe would read it');
  }
  let quoted = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  quoted = quoted.replace(/(?=(\\+?)?)\1$/, '$1$1');
  return `"${quoted}"`.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

/**
 * How to start `file` with `args` and no shell string built from them. On macOS and Linux, as given. On Windows the
 * program is looked up on the PATH with PATHEXT; a `.cmd` or `.bat`, which only cmd.exe runs, goes through
 * `cmd.exe /d /s /c` with each argument escaped so cmd reads it as data. Throws for an argument no escaping keeps
 * from a batch file: one holding `%` or a line break.
 */
export function programCommand(
  file: string,
  args: readonly string[],
  platform: string = process.platform,
  env: Env = process.env,
): ProgramCommand {
  if (platform !== 'win32') return { file, args: [...args] };
  const found = /[\\/]/.test(file) ? file : (findOnPath(file, platform, env) ?? file);
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args: [...args] };
  const line = [path.win32.normalize(found).replace(CMD_META, '^$1'), ...args.map((arg) => cmdArgument(arg))].join(' ');
  return {
    file: env.ComSpec || env.COMSPEC || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

/** The command a `cmd /c` registration runs; any other command as it is. */
export function withoutCmd(command: string, args: string[]): { command: string; args: string[] } {
  const [flag, inner, ...rest] = args;
  return /^cmd(\.exe)?$/i.test(command) && flag?.toLowerCase() === '/c' && inner !== undefined
    ? { command: inner, args: rest }
    : { command, args };
}

const execFileAsync = promisify(execFile);

/** How long a tree asked to stop by a timeout or an abort has before SIGKILL. */
export const KILL_GRACE_MS = 2_000;

/**
 * A timeout or an abort ends the whole tree the program started: Node's own kill ends only the program, such as
 * cmd.exe or `sh -c`, and npm or a server under it would run on. Windows ends the tree with `taskkill`. macOS and
 * Linux start the program in a process group of its own and signal the group: SIGTERM, then SIGKILL after
 * `KILL_GRACE_MS` for whatever is still there.
 */
function treeKill<T extends SpawnOptions | ExecFileOptions>(
  options: T,
): { options: T; group: boolean; watch: (child: ChildProcess) => { why: () => 'timeout' | 'abort' | null } } {
  if (options.timeout === undefined && options.signal === undefined) {
    return { options, group: false, watch: () => ({ why: () => null }) };
  }
  const { timeout, signal, ...rest } = options;
  const windows = process.platform === 'win32';
  return {
    options: (windows ? rest : { ...rest, detached: true }) as T,
    group: !windows,
    watch: (child) => {
      let why: 'timeout' | 'abort' | null = null;
      const end = (reason: 'timeout' | 'abort') => {
        if (why !== null || child.pid === undefined || child.exitCode !== null) return;
        why = reason;
        const pid = child.pid;
        if (windows) {
          killTree(pid, 'SIGKILL');
          return;
        }
        killTree(pid, 'SIGTERM');
        setTimeout(() => killTree(pid, 'SIGKILL'), KILL_GRACE_MS).unref();
      };
      const timer = timeout ? setTimeout(() => end('timeout'), timeout) : undefined;
      const abort = () => end('abort');
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      child.once('exit', () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      });
      return { why: () => why };
    },
  };
}

const DEFAULT_MAX_BUFFER = 1024 * 1024;

/**
 * `execFile` as a promise for a program in a process group of its own, which `execFile` can't start: it drops
 * `detached`. Resolves and rejects as `execFile` does, with `code`, `signal`, `stdout` and `stderr` on the error.
 */
function execInGroup(
  file: string,
  args: readonly string[],
  options: ExecFileOptions & { detached?: boolean },
): PromiseWithChild<{ stdout: string; stderr: string }> {
  const { maxBuffer = DEFAULT_MAX_BUFFER, encoding: _encoding, ...rest } = options;
  const child = spawn(file, args, { ...rest, stdio: 'pipe' });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let size = 0;
  let overflow = false;
  const take = (into: Buffer[]) => (chunk: Buffer) => {
    if (overflow) return;
    size += chunk.length;
    if (size > maxBuffer) {
      overflow = true;
      if (child.pid !== undefined) killTree(child.pid, 'SIGKILL');
      return;
    }
    into.push(chunk);
  };
  child.stdout?.on('data', take(out));
  child.stderr?.on('data', take(err));
  const promise = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', (error) => reject(Object.assign(error, { stdout: '', stderr: '' })));
    child.once('close', (code, signal) => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code === 0 && !overflow) return resolve({ stdout, stderr });
      const cmd = [file, ...args].join(' ');
      reject(
        Object.assign(new Error(overflow ? 'stdout maxBuffer length exceeded' : `Command failed: ${cmd}\n${stderr}`), {
          code: overflow ? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' : code,
          killed: signal !== null,
          signal,
          cmd,
          stdout,
          stderr,
        }),
      );
    });
  });
  return Object.assign(promise, { child });
}

/** `execFile` as a promise, through `programCommand`: a Windows batch file such as `npx.cmd` runs too. */
export function execProgram(
  file: string,
  args: readonly string[],
  options: ExecFileOptions = {},
): PromiseWithChild<{ stdout: string; stderr: string }> {
  const command = programCommand(file, args, process.platform, options.env ?? process.env);
  const guard = treeKill(options);
  const run = guard.group ? execInGroup : execFileAsync;
  const pending = run(command.file, command.args, {
    ...guard.options,
    encoding: 'utf8',
    ...(command.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  const ended = guard.watch(pending.child);
  // Read as Node's own timeout and abort read, so callers tell them apart the same way on every OS.
  const result = pending.catch((error: unknown) => {
    const why = ended.why();
    if (why === 'timeout' && error instanceof Error) throw Object.assign(error, { killed: true, signal: 'SIGTERM' });
    if (why === 'abort' && error instanceof Error)
      throw Object.assign(error, { name: 'AbortError', code: 'ABORT_ERR' });
    throw error;
  });
  return Object.assign(result, { child: pending.child });
}

/** `spawn` through `programCommand`, with spawn's own types: a Windows batch file such as `npx.cmd` runs too. */
export const spawnProgram = ((file: string, args?: readonly string[] | SpawnOptions, options?: SpawnOptions) => {
  const [argv, opts] = Array.isArray(args) ? [args, options ?? {}] : [[], (args as SpawnOptions | undefined) ?? {}];
  const command = programCommand(file, argv, process.platform, opts.env ?? process.env);
  const guard = treeKill(opts);
  const child = spawn(command.file, command.args, {
    ...guard.options,
    ...(command.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  guard.watch(child);
  return child;
}) as typeof spawn;

/**
 * Signals a process and what it started. On macOS and Linux that is its process group, so it must have been spawned
 * `detached`. Windows has no groups or signals: `taskkill /T /F` ends the tree. A process already gone is no error.
 */
export function killTree(pid: number, signal: NodeJS.Signals, platform: string = process.platform): void {
  if (platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once(
      'error',
      () => {},
    );
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}
