import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { HANDOVER_FLAG, waitForHandover } from '../keychain/handover';
import { HANDOVER_LIMIT_MS, type Keychain } from '../keychain/keychain';
import { discardBroken, isModuleMissing, NpmPackages, type Prepared, QUICK_FAIL_MS } from './npm-packages';

/** The Keychain key holding a server's env vars, as one JSON object. */
export const secretsKey = (server: string) => `mcp:${server}`;

const envSchema = z.record(z.string(), z.string());

/** One env var stored for the MCP Server `server`, or null when the server has none or it is unreadable. */
export async function storedEnvVar(keychain: Keychain, server: string, name: string): Promise<string | null> {
  const stored = await keychain.get(secretsKey(server));
  return stored === null ? null : (parseEnv(stored)[name] ?? null);
}

/**
 * Stored beside a server's env vars: the exact command and arguments the console registered for it, as JSON. The
 * launcher hands the values to that command and no other, so a config file a run rewrote cannot borrow them.
 */
export const ARGV_KEY = '@argv';

/** A server's env vars with the command they belong to, as the item stores them. */
export function bindArgv(env: Record<string, string>, argv: string[]): Record<string, string> {
  return { ...env, [ARGV_KEY]: JSON.stringify(argv) };
}

/** The env vars stored under `mcp:<name>`, without the command they are bound to; anything unreadable is none. */
export function parseEnv(stored: string): Record<string, string> {
  try {
    const { [ARGV_KEY]: _bound, ...env } = envSchema.parse(JSON.parse(stored));
    return env;
  } catch {
    return {};
  }
}

/** The command an item's values are bound to; `null` when it names none. */
export function boundArgv(stored: string): string[] | null {
  try {
    const bound = envSchema.parse(JSON.parse(stored))[ARGV_KEY];
    return bound === undefined ? null : z.array(z.string()).parse(JSON.parse(bound));
  } catch {
    return null;
  }
}

/** Whether the launcher may hand an item's values to `argv`: only the very command the console registered. */
export function handsTo(stored: string, argv: string[]): boolean {
  const bound = boundArgv(stored);
  return bound !== null && bound.length === argv.length && bound.every((word, index) => word === argv[index]);
}

/** Variables that make Node or the dynamic loader run code of the caller's choosing in a process holding secrets. */
export function withoutLoaderVars(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => key !== 'NODE_OPTIONS' && key !== 'NODE_PATH' && !key.startsWith('DYLD_')),
  );
}

export const LAUNCHER_COMMAND = 'mcp-exec';

/**
 * A stored env key `@file:<name>` holds a file, not an env var: a server that only reads a key from a file path, as
 * Firebase's does, gets it written to a private folder (mode 700, the file 600) while it runs, then removed.
 */
export const FILE_PREFIX = '@file:';

/** Stands for that folder in the server's args and env values. */
export const FILES_DIR = '{{files}}';

/** The data folder, where the daemon keeps `runtime.json`. */
function dataDir(): string {
  return path.resolve(
    process.env.OPS_CONSOLE_DATA_DIR ?? path.join(homedir(), 'Library', 'Application Support', 'ops-console'),
  );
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
export const handoverFlag = (): string => path.join(dataDir(), HANDOVER_FLAG);

/** The env vars and args with the files written out and `FILES_DIR` filled in; `cleanup` removes the folder. */
export async function materialize(
  env: Record<string, string>,
  args: string[],
  base: string = tmpdir(),
): Promise<{ env: Record<string, string>; args: string[]; cleanup: () => Promise<void> }> {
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
  return [launcher, [LAUNCHER_COMMAND, name, '--', command, ...args]];
}

/** The server's own command, with the launcher prefix removed; `null` for a command that is not a launcher call. */
export function unwrapLauncher(
  launcher: string,
  command: string,
  args: string[],
): { name: string; command: string; args: string[] } | null {
  if (command !== launcher || args[0] !== LAUNCHER_COMMAND || args[2] !== '--') return null;
  if (args[1] === undefined || args[3] === undefined) return null;
  return { name: args[1], command: args[3], args: args.slice(4) };
}

/**
 * `ops-console mcp-exec <name> -- <command> [args]`: starts the command with the server's env vars from the
 * Keychain, so secrets reach that process and nothing else. They are handed only to the command the console registered
 * for the server, word for word; any other command gets nothing and the launcher exits 2. The environment loses
 * `NODE_OPTIONS`, `NODE_PATH` and `DYLD_*`, which would run code of the caller's choosing beside the secrets. Prints nothing: stdout belongs to the MCP protocol.
 * While a start moves the Keychain items it waits for that, since an item the old app still holds would ask for the
 * password and one in between would read as missing. An `npx -y <package>@latest` command runs the package from its
 * installed version (`npm-packages.ts`). A server that dies within seconds for a missing module has that install
 * removed and is started once more. Resolves with the exit code.
 */
export async function runMcpExec(
  argv: string[],
  keychain: Keychain,
  base: string = filesBase(),
  flag: string = handoverFlag(),
  packages: NpmPackages = new NpmPackages(packagesBase()),
): Promise<number> {
  const dash = argv.indexOf('--');
  const name = argv[0];
  const command = argv[dash + 1];
  if (!name || dash !== 1 || !command) return 2;
  await waitForHandover(flag, HANDOVER_LIMIT_MS);
  const stored = await keychain.get(secretsKey(name));
  if (stored !== null && !handsTo(stored, argv.slice(dash + 1))) {
    process.stderr.write(
      `mcp-exec: ${name}'s Keychain values are for the command Ops Console registered, not this one\n`,
    );
    return 2;
  }
  const ready = await materialize(stored === null ? {} : parseEnv(stored), argv.slice(dash + 2), base);
  // Every run starts every Connection's server; asking the npm registry each time costs CPU and a round trip per
  // server. Cached packages are used as they are, and a missing one is still fetched.
  const quiet = { npm_config_prefer_offline: 'true', npm_config_update_notifier: 'false', npm_config_fund: 'false' };
  const env = { ...quiet, ...withoutLoaderVars(process.env), ...ready.env };
  let prepared = await packages.prepare(command, ready.args);
  let result = await start(prepared, env);
  if (result.code !== 0 && result.ms < QUICK_FAIL_MS && isModuleMissing(result.stderr)) {
    await discardBroken(prepared, result.stderr);
    prepared = await packages.prepare(command, ready.args);
    result = await start(prepared, env);
  }
  await ready.cleanup();
  return result.code;
}

/** Runs one start with stdin and stdout shared, since the MCP protocol runs on them; stderr is passed on and kept. */
async function start(
  { command, args }: Prepared,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stderr: string; ms: number }> {
  const began = Date.now();
  const child = spawn(command, args, { stdio: ['inherit', 'inherit', 'pipe'], env });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk);
    stderr = (stderr + chunk.toString()).slice(-20_000);
  });
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, forward);
  const code = await new Promise<number>((resolve) => {
    child.once('error', () => resolve(127));
    child.once('close', (exit, signal) => resolve(exit ?? (signal ? 128 : 1)));
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.off(signal, forward);
  return { code, stderr, ms: Date.now() - began };
}
