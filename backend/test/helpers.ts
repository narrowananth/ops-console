import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DynamicModule } from '@nestjs/common';
import { parsePolicyDocument } from '@ops-console/shared';
import Database from 'better-sqlite3';
import { type Daemon, startDaemon } from '../src/daemon';
import { applyMigrations } from '../src/db/migrate';
import { Store } from '../src/db/store';
import type { KeychainHandoverTracker } from '../src/keychain/handover-state';
import type { Keychain } from '../src/keychain/keychain';
import type { KeychainWaitTracker } from '../src/keychain/keychain-wait';
import { ManagedPolicy, UNMANAGED } from '../src/policy/managed-policy';
import { FakeKeychain } from './fakes/keychain';

const WINDOWS = process.platform === 'win32';

/** Git for Windows' bash, which GitHub's Windows runners carry, for the `#!/bin/sh` fakes. */
const GIT_BASH = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');

/**
 * Windows starts no script by its `#!` line. A `.cmd` beside it runs the script through node or Git Bash, as npm's
 * own wrappers run a package's script, and the console finds `<name>.cmd` through PATHEXT and starts it through
 * cmd.exe as it starts any batch file.
 */
function windowsLauncher(script: string, shebang: string): string {
  const interpreter = /\bnode\b/.test(shebang) ? process.execPath : GIT_BASH;
  // Bash reads a forward-slash path the same; node takes either.
  const target = interpreter === GIT_BASH ? script.replaceAll('\\', '/') : script;
  return `@"${interpreter}" "${target}" %*\r\n`;
}

/**
 * A fake program kept in `test/fakes` (a `#!/usr/bin/env node` script), as the path the console starts it by: the
 * script itself on macOS and Linux, a `.cmd` that runs it on Windows.
 */
export function fakeProgram(script: string): string {
  if (!WINDOWS) return script;
  const launcher = path.join(mkdtempSync(path.join(tmpdir(), 'ops-console-fake-')), `${path.parse(script).name}.cmd`);
  writeFileSync(launcher, windowsLauncher(script, '#!/usr/bin/env node'));
  return launcher;
}

/**
 * Writes `file` as an executable script, `#!/bin/sh` or `#!/usr/bin/env node` first, and returns the path the
 * console starts it by: `file` on macOS and Linux, and on Windows `file.cmd`, written beside it, which runs it.
 * Either way the console finds it on a PATH by its bare name.
 */
export async function writeProgram(file: string, script: string): Promise<string> {
  await writeFile(file, script);
  await chmod(file, 0o755);
  if (!WINDOWS) return file;
  await writeFile(`${file}.cmd`, windowsLauncher(file, script.split('\n', 1)[0] ?? ''));
  return `${file}.cmd`;
}

/**
 * Writes `file` as a `#!/bin/sh` program of `body` that starts at once. macOS scans a new program at its first start,
 * which takes seconds on a busy Mac, so that start happens here and not inside the limit the console gives a program.
 */
export async function writeScannedScript(file: string, body: string): Promise<string> {
  await writeFile(file, `#!/bin/sh\n[ "$1" = --scan ] && exit 0\n${body}\n`);
  await chmod(file, 0o755);
  if (process.platform === 'darwin') await promisify(execFile)(file, ['--scan']);
  return file;
}

/** The CPU time `run` takes on this thread in milliseconds, which other work on the machine does not stretch. */
export async function cpuTime(run: () => unknown): Promise<number> {
  const before = process.threadCpuUsage();
  await run();
  const { user, system } = process.threadCpuUsage(before);
  return (user + system) / 1000;
}

/** A stdio server as the console registers it with Claude Code: through the launcher, which starts it on demand. */
export const launched = (launcher: string, name: string, command: string, ...args: string[]) => ({
  command: launcher,
  args: ['mcp-exec', name, '--', command, ...args],
});

export const FAKE_CLAUDE = fakeProgram(path.resolve(import.meta.dirname, 'fakes/claude.mjs'));
export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../drizzle');

/** A migrated database in memory, for a unit that only needs rows. */
export function memoryStore(): Store {
  const sqlite = new Database(':memory:');
  applyMigrations(sqlite, MIGRATIONS_DIR, () => {});
  return new Store(sqlite, { publish: () => undefined } as never);
}

export async function tempDir(prefix = 'ops-console-'): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

/** `keychain` is the stored Keychain under the daemon's Secret reference resolver: a `FakeKeychain` unless given. */
export type TestDaemon = Daemon & { log: string[]; keychain: Keychain };

export async function startTestDaemon(
  options: {
    dataDir?: string;
    uiDir?: string | null;
    migrationsDir?: string;
    port?: number;
    modules?: DynamicModule[];
    log?: string[];
    claudeBin?: string;
    /** Stands in for the login Keychain; give `keychainWait` too when it reports to one. */
    keychain?: Keychain;
    keychainWait?: KeychainWaitTracker;
    keychainHandover?: KeychainHandoverTracker;
    /** The OTLP variables the daemon reads; none by default, whatever the test runner's environment holds. */
    otlpEnv?: NodeJS.ProcessEnv;
    /** The trace file's variables; none by default, so the file goes in the data folder. */
    traceEnv?: NodeJS.ProcessEnv;
    /** The version the daemon reports; `1.2.3-test` by default. */
    version?: string;
    /** A Managed policy document, as an administrator would deploy it; none by default, whatever this machine has. */
    policy?: object;
    /** Runs the heavy reads on the read thread, as the installed daemon does; off, they run on the daemon's own. */
    readThread?: boolean;
    /** Where 1Password's `op` is; none by default, whatever the test machine has. */
    op?: string | null;
  } = {},
): Promise<TestDaemon> {
  const log = options.log ?? [];
  const keychain = options.keychain ?? new FakeKeychain();
  const daemon = await startDaemon({
    dataDir: options.dataDir ?? (await tempDir()),
    port: options.port ?? 0,
    version: options.version ?? '1.2.3-test',
    uiDir: options.uiDir ?? null,
    migrationsDir: options.migrationsDir ?? MIGRATIONS_DIR,
    writeLog: (line) => log.push(line),
    modules: options.modules ?? [],
    claudeBin: options.claudeBin ?? FAKE_CLAUDE,
    keychain,
    otlpEnv: options.otlpEnv ?? {},
    traceEnv: options.traceEnv ?? {},
    policy: options.policy === undefined ? UNMANAGED : testPolicy(options.policy),
    readThread: options.readThread ?? false,
    findOp: async () => options.op ?? null,
    ...(options.keychainWait ? { keychainWait: options.keychainWait } : {}),
    ...(options.keychainHandover ? { keychainHandover: options.keychainHandover } : {}),
  });
  return Object.assign(daemon, { log, keychain });
}

/** A policy document as the daemon would load it from `/test/policy.json`. */
export function testPolicy(document: object): ManagedPolicy {
  return new ManagedPolicy({
    source: '/test/policy.json',
    document: parsePolicyDocument(document, '/test/policy.json'),
  });
}

export async function removeDir(dir: string): Promise<void> {
  // Windows refuses to remove a folder a closing process still holds open (EBUSY) for a moment.
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

export async function freePort(): Promise<number> {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as import('node:net').AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
