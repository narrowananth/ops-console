import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { isSecretReference } from '@ops-console/shared';
import { z } from 'zod';
import { machinePaths, spawnProgram } from '../common/platform';
import { HANDOVER_FLAG, waitForHandover } from '../keychain/handover';
import { HANDOVER_LIMIT_MS, type Keychain } from '../keychain/keychain';
import { doorIn, openDoor, throughDoor } from '../servers/door';
import { Ssh } from '../servers/ssh';
import { discardBroken, isModuleMissing, NpmPackages, type Prepared, QUICK_FAIL_MS } from './npm-packages';
import {
  argvHash,
  type OnDemandPlaces,
  onDemandPlaces,
  passThrough,
  readKept,
  readStartList,
  START_NOW_ENV,
  type Started,
  serveOnDemand,
  ToolsWatch,
} from './on-demand';

/** The Keychain key holding a server's env vars, as one JSON object. */
export const secretsKey = (server: string) => `mcp:${server}`;

const envSchema = z.record(z.string(), z.string());

/** One env var stored for the MCP Server `server`, or null when the server has none or it is unreadable. */
export async function storedEnvVar(keychain: Keychain, server: string, name: string): Promise<string | null> {
  const stored = await keychain.get(secretsKey(server));
  return stored === null ? null : (parseEnv(stored)[name] ?? null);
}

/**
 * The Keychain key beside `mcp:<name>` holding the exact command and arguments the console registered for the server, as
 * JSON. The launcher hands the server's values to that command and no other, so a config file a run rewrote cannot
 * borrow them.
 */
export const argvKey = (server: string) => `mcp-argv:${server}`;

/** The env vars stored under `mcp:<name>`; anything unreadable is no env vars. */
export function parseEnv(stored: string): Record<string, string> {
  try {
    return envSchema.parse(JSON.parse(stored));
  } catch {
    return {};
  }
}

/** Whether the launcher may hand a server's values to `argv`: only the very command `bound` names, word for word. */
export function handsTo(bound: string | null, argv: string[]): boolean {
  if (bound === null) return false;
  let words: string[];
  try {
    words = z.array(z.string()).parse(JSON.parse(bound));
  } catch {
    return false;
  }
  return words.length === argv.length && words.every((word, index) => word === argv[index]);
}

/** Variables that make Node or the dynamic loader run code of the caller's choosing in a process holding secrets. */
function withoutLoaderVars(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => key !== 'NODE_OPTIONS' && key !== 'NODE_PATH' && !key.startsWith('DYLD_')),
  );
}

const LAUNCHER_COMMAND = 'mcp-exec';
/** The console's own commands a registration or a run starts. */
const HELPERS = [LAUNCHER_COMMAND, 'google-mcp', 'hosted-mcp', 'console-mcp'] as const;
export type Helper = (typeof HELPERS)[number];

/**
 * The command the console registers its servers with: `OPS_CONSOLE_LAUNCHER`, else the installed `ops-console`. On
 * Windows the installed version's own `node.exe`, which runs each helper's script: Claude Code and Codex start a
 * registered command with no shell, and only cmd.exe runs `ops-console.cmd`.
 */
export function defaultLauncher(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.OPS_CONSOLE_LAUNCHER) return env.OPS_CONSOLE_LAUNCHER;
  const { install } = machinePaths(platform, home, env);
  if (platform === 'win32') return path.win32.join(install, 'current', 'node', 'node.exe');
  return path.posix.join(install, 'current', 'bin', 'ops-console');
}

/** A launcher that is the bundled `node.exe`: a helper is then `<version>\app\<helper>.js`, run by it. */
const runsScripts = (launcher: string): boolean => /(^|[\\/])node\.exe$/i.test(launcher);

const helperScript = (launcher: string, helper: Helper): string =>
  path.win32.join(path.win32.dirname(path.win32.dirname(launcher)), 'app', `${helper}.js`);

/** The argv that starts the console's `helper` with `args` through `launcher`. */
export function helperArgv(launcher: string, helper: Helper, args: string[]): [string, string[]] {
  return [launcher, [runsScripts(launcher) ? helperScript(launcher, helper) : helper, ...args]];
}

/** The helper an argv starts through `launcher`, with the helper's own args; null for any other command. */
function helperOf(launcher: string, command: string, args: string[]): { helper: string; args: string[] } | null {
  const [first, ...rest] = args;
  if (command !== launcher || first === undefined) return null;
  if (!runsScripts(launcher)) return { helper: first, args: rest };
  const helper = HELPERS.find((name) => helperScript(launcher, name).toLowerCase() === first.toLowerCase());
  return helper === undefined ? null : { helper, args: rest };
}

/** A helper's name as `ops-console <helper>` takes it, or null for a word that names none. */
export const helperNamed = (word: string): Helper | null => HELPERS.find((name) => name === word) ?? null;

/**
 * A stored env key `@file:<name>` holds a file, not an env var: a server that only reads a key from a file path, as
 * Firebase's does, gets it written to a private folder (mode 700, the file 600) while it runs, then removed.
 */
export const FILE_PREFIX = '@file:';

/** Stands for that folder in the server's args and env values. */
export const FILES_DIR = '{{files}}';

/**
 * A stored env key `@secret` holds a Secret reference whose secret the server reads inside a longer value: an address, a
 * config file or an `Authorization` header. The secret goes in at the marks below when the server starts, and the
 * server never gets this entry.
 */
export const SECRET_ENTRY = '@secret';
/** Stands for that secret, as it is. */
const SECRET_PLAIN = '{{secret}}';
/** Stands for that secret, encoded for a URL. */
export const SECRET_IN_URL = '{{secret_url}}';
/** Stands for that secret as a JSON string. */
export const SECRET_IN_JSON = '{{secret_json}}';
/** Stands for the base64 of `user:secret`; the mark carries the user, encoded for a URL. */
const secretInBasic = (user: string): string => `{{secret_basic:${encodeURIComponent(user)}}}`;
const SECRET_MARK = /\{\{secret(?:_(url|json|basic):?([^{}]*))?\}\}/g;

const base64 = (text: string): string => Buffer.from(text).toString('base64');

/** The entry the marks are filled from, for a secret that is a Secret reference. */
export const byReference = (secret: string | null): Record<string, string> =>
  secret !== null && isSecretReference(secret) ? { [SECRET_ENTRY]: secret } : {};

/** The env var `name` holding `Bearer <secret>`. */
export const bearerEnv = (name: string, secret: string): Record<string, string> => ({
  [name]: `Bearer ${isSecretReference(secret) ? SECRET_PLAIN : secret}`,
  ...byReference(secret),
});

/** The env var `name` holding `prefix` and the base64 of `user:secret`, as HTTP Basic takes them. */
export const basicEnv = (name: string, user: string, secret: string, prefix = 'Basic '): Record<string, string> => ({
  [name]: `${prefix}${isSecretReference(secret) ? secretInBasic(user) : base64(`${user}:${secret}`)}`,
  ...byReference(secret),
});

/** The env a server is started with: each mark filled in from the `@secret` entry, and the entry gone. */
function withSecret({ [SECRET_ENTRY]: secret, ...env }: Record<string, string>): Record<string, string> {
  if (secret === undefined) return env;
  const fill = (_mark: string, form: string | undefined, user: string) => {
    if (form === 'url') return encodeURIComponent(secret);
    if (form === 'json') return JSON.stringify(secret);
    if (form === 'basic') return base64(`${decodeURIComponent(user)}:${secret}`);
    return secret;
  };
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value.replace(SECRET_MARK, fill)]));
}

/** The data folder, where the daemon keeps `runtime.json`. */
function dataDir(): string {
  return path.resolve(machinePaths().data);
}

/**
 * Where those files go: a folder under the data folder, not the user temp folder a run's commands can list.
 */
export function filesBase(): string {
  return path.join(dataDir(), 'mcp-files');
}

/** Where the npm packages MCP servers start from are installed, one folder per package and version. */
export function packagesBase(): string {
  return path.join(dataDir(), 'mcp-packages');
}

/** The file that exists while a start moves the Keychain items to its app. */
const handoverFlag = (): string => path.join(dataDir(), HANDOVER_FLAG);

/** The env vars and args with the secret, the files and `FILES_DIR` filled in; `cleanup` removes the files' folder. */
export async function materialize(
  stored: Record<string, string>,
  args: string[],
  base: string = tmpdir(),
): Promise<{ env: Record<string, string>; args: string[]; cleanup: () => Promise<void> }> {
  const env = withSecret(stored);
  const files = Object.entries(env).filter(([key]) => key.startsWith(FILE_PREFIX));
  if (files.length === 0) return { env, args, cleanup: async () => {} };
  await mkdir(base, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(base, 'ops-console-mcp-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    for (const [key, content] of files) {
      const name = key.slice(FILE_PREFIX.length);
      if (name === '' || name !== path.basename(name)) continue;
      await writeFile(path.join(dir, name), content, { mode: 0o600 });
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  const fill = (value: string) => value.split(FILES_DIR).join(dir);
  return {
    env: Object.fromEntries(
      Object.entries(env)
        .filter(([key]) => !key.startsWith(FILE_PREFIX))
        .map(([key, value]) => [key, fill(value)]),
    ),
    args: args.map(fill),
    cleanup,
  };
}

/** The argv `claude mcp add` registers for a stdio server whose env vars the console holds. */
export function launcherArgv(launcher: string, name: string, command: string, args: string[]): [string, string[]] {
  return helperArgv(launcher, LAUNCHER_COMMAND, [name, '--', command, ...args]);
}

/**
 * The server's own command, with the launcher prefix removed; `null` for a command that is not a launcher call. A
 * helper it runs through the launcher reads as `<launcher> <helper> …` whichever way the OS starts it.
 */
export function unwrapLauncher(
  launcher: string,
  command: string,
  args: string[],
): { name: string; command: string; args: string[] } | null {
  const exec = helperOf(launcher, command, args);
  if (exec?.helper !== LAUNCHER_COMMAND || exec.args[1] !== '--') return null;
  const [name, , inner, ...rest] = exec.args;
  if (name === undefined || inner === undefined) return null;
  const helper = helperOf(launcher, inner, rest);
  return { name, command: inner, args: helper ? [helper.helper, ...helper.args] : rest };
}

/**
 * `ops-console mcp-exec <name> -- <command> [args]`: starts the command with the server's env vars from the
 * Keychain, so secrets reach that process and nothing else. They are handed only to the command the console registered
 * for the server, word for word; any other command gets nothing and the launcher exits 2. The environment loses
 * `NODE_OPTIONS`, `NODE_PATH` and `DYLD_*`, which would run code of the caller's choosing beside the secrets. Prints
 * nothing: stdout belongs to the MCP protocol.
 * While a start moves the Keychain items it waits for that, since an item the old app still holds would ask for the
 * password and one in between would read as missing. An `npx -y <package>@latest` command, or one with an exact version,
 * runs the package from its installed version (`npm-packages.ts`). A server that dies within seconds for a missing
 * module has that install removed and is started once more. A server not on the Start with every Session list whose
 * tools are kept starts on demand (`on-demand.ts`). A server of a Connection through a Server gets a Server door, open
 * until it exits. Resolves with the exit code.
 */
export async function runMcpExec(
  argv: string[],
  keychain: Keychain,
  base: string = filesBase(),
  flag: string = handoverFlag(),
  packages: NpmPackages = new NpmPackages(packagesBase()),
  onDemand: { places: OnDemandPlaces; io?: { stdin: Readable; stdout: Writable } } = {
    places: onDemandPlaces(dataDir()),
  },
): Promise<number> {
  const dash = argv.indexOf('--');
  const name = argv[0];
  const command = argv[dash + 1];
  if (!name || dash !== 1 || !command) return 2;
  await waitForHandover(flag, HANDOVER_LIMIT_MS);
  const stored = await keychain.get(secretsKey(name));
  if (stored !== null && !handsTo(await keychain.get(argvKey(name)), argv.slice(dash + 1))) {
    process.stderr.write(
      `mcp-exec: ${name}'s Keychain values are for the command Ops Console registered, not this one\n`,
    );
    return 2;
  }
  const ready = await opened(stored === null ? {} : parseEnv(stored), argv.slice(dash + 2), base, keychain);
  // Every run starts every Connection's server; asking the npm registry each time costs CPU and a round trip per
  // server. Cached packages are used as they are, and a missing one is still fetched.
  const quiet = { npm_config_prefer_offline: 'true', npm_config_update_notifier: 'false', npm_config_fund: 'false' };
  const env = { ...quiet, ...withoutLoaderVars(process.env), ...ready.env };
  const agent = onDemand.io ?? { stdin: process.stdin, stdout: process.stdout };
  const serverArgv = argv.slice(dash + 1);
  const argvId = argvHash(serverArgv);
  const watch = new ToolsWatch(onDemand.places.toolsDir, name, argvId);
  const startNow =
    process.env[START_NOW_ENV] === '1' || (await readStartList(onDemand.places.startList)).includes(name);
  const kept = startNow ? null : await readKept(onDemand.places.toolsDir, name, argvId);
  const first = await packages.prepare(command, ready.args).catch(sayRefused);
  if (!first) {
    await ready.cleanup();
    return 1;
  }
  const server = () => startPiped(first, env, packages, command, ready.args);
  const code = kept ? await serveOnDemand(agent, kept, server, watch, name) : await passThrough(agent, server(), watch);
  await watch.written();
  await ready.cleanup();
  return code;
}

/** The env and args the server starts with, its Server door open when the Connection goes through a Server. */
async function opened(
  stored: Record<string, string>,
  args: string[],
  base: string,
  keychain: Keychain,
): Promise<Awaited<ReturnType<typeof materialize>>> {
  const target = doorIn(stored);
  if (target === null) return materialize(stored, args, base);
  const ssh = new Ssh(dataDir(), keychain);
  const door = await openDoor(ssh, target);
  const filled = throughDoor(stored, args, door.port);
  const ready = await materialize(filled.env, filled.args, base);
  const cleanup = async () => {
    await door.close();
    await ssh.close();
    await ready.cleanup();
  };
  return { ...ready, cleanup };
}

/** Says why the server's package cannot start on stderr, which an agent keeps with the server's failure. */
function sayRefused(error: Error): null {
  process.stderr.write(`mcp-exec: ${error.message}\n`);
  return null;
}

/**
 * Starts the server with stdin and stdout piped, since the launcher watches the MCP messages on them; stderr is passed
 * on. One that dies within seconds for a missing module, before it answered anything, has that install removed and is
 * started once more with what it was sent.
 */
function startPiped(
  first: Prepared,
  env: NodeJS.ProcessEnv,
  packages: NpmPackages,
  command: string,
  args: string[],
): Started {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const sent: Buffer[] = [];
  let answered = false;
  let ended = false;
  let stopped = false;
  let child: ChildProcessWithoutNullStreams | null = null;
  const run = (prepared: Prepared) => {
    const began = Date.now();
    const one = spawnProgram(prepared.command, prepared.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, ...prepared.env },
      cwd: prepared.cwd,
    });
    child = one;
    let stderr = '';
    one.stdin.on('error', () => {});
    for (const chunk of sent) one.stdin.write(chunk);
    if (ended) one.stdin.end();
    one.stdout.on('data', (chunk: Buffer) => {
      answered = true;
      sent.length = 0;
      stdout.write(chunk);
    });
    one.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk.toString()).slice(-20_000);
    });
    return new Promise<{ code: number; stderr: string; ms: number }>((resolve) => {
      one.once('error', () => resolve({ code: 127, stderr, ms: Date.now() - began }));
      one.once('close', (exit, signal) =>
        resolve({ code: exit ?? (signal ? 128 : 1), stderr, ms: Date.now() - began }),
      );
    });
  };
  stdin.on('data', (chunk: Buffer) => {
    if (!answered) sent.push(chunk);
    child?.stdin.write(chunk);
  });
  stdin.once('end', () => {
    ended = true;
    child?.stdin.end();
  });
  const forward = (signal: NodeJS.Signals) => child?.kill(signal);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, forward);
  const exited = (async () => {
    let result = await run(first);
    if (result.code !== 0 && !answered && !stopped && result.ms < QUICK_FAIL_MS && isModuleMissing(result.stderr)) {
      await discardBroken(first, result.stderr);
      const again = await packages.prepare(command, args).catch(sayRefused);
      if (again) result = await run(again);
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.off(signal, forward);
    stdout.end();
    return result.code;
  })();
  const stop = () => {
    stopped = true;
    child?.kill();
  };
  return { stdin, stdout, exited, stop };
}
