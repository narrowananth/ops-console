import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { execProgram, withoutCmd } from '../common/platform';

/** Runs `npm <args>` and resolves with its stdout. Tests pass a fake. */
export type NpmRunner = (args: string[]) => Promise<string>;

export interface PackageDeps {
  npm: NpmRunner;
  now: () => number;
  /** How long a start waits for another process's install before it gives up and runs `npx`. */
  lockTimeoutMs: number;
  /** Told why a start falls back to plain `npx`, and when a server stays out of the Session's folder. */
  say: (text: string) => void;
}

/**
 * What to spawn. `dir` is the version folder it runs from; null when it is the plain command. `cwd` is the folder to
 * start it in, without one where the launcher stands, and `env` what to add to its environment.
 */
export type Prepared = {
  command: string;
  args: string[];
  dir: string | null;
  cwd?: string;
  env?: Record<string, string>;
};

/**
 * The shell `npx` starts a server with, on macOS and Linux: it goes back to the folder the server belongs in, then
 * runs the system's own `sh`. The server gets neither variable, so an npm it runs uses its usual shell.
 */
const NPX_SHELL = `#!/bin/sh
folder=$OPS_CONSOLE_SERVER_FOLDER
unset OPS_CONSOLE_SERVER_FOLDER npm_config_script_shell
cd "\${folder:?}" || exit 1
exec /bin/sh "$@"
`;

/** A server that dies this fast with a missing module has a broken install. */
export const QUICK_FAIL_MS = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_MS = DAY_MS;
/**
 * How old a release is before `latest` takes it, dependencies included. A stolen publisher account's release is
 * usually found and pulled within hours; a fix from the vendor arrives this much later.
 */
const RELEASE_AGE_MS = 3 * DAY_MS;
/** What npm says when no release of the package, or of one it needs, is as old as `--before` asks. */
const NONE_OLD_ENOUGH = /\bENOVERSIONS\b|with a date before/;
const STALE_LOCK_MS = 10 * 60 * 1000;
const POLL_MS = 100;
const NPM_TIMEOUT_MS = 10 * 60 * 1000;
const NPM_ENV = { npm_config_update_notifier: 'false', npm_config_fund: 'false' };

const run = execProgram;
const realNpm: NpmRunner = async (args) =>
  (
    await run('npm', args, {
      env: { ...process.env, ...NPM_ENV },
      maxBuffer: 16 * 1024 * 1024,
      timeout: NPM_TIMEOUT_MS,
    })
  ).stdout;

/**
 * Dependencies whose install script builds or fetches a native binding the server cannot start without. npm 11 runs a
 * dependency's install script only when the project's `allowScripts` names it, so the install writes one that does.
 */
const INSTALL_SCRIPTS: Record<string, string[]> = {
  '@confluentinc/mcp-confluent': ['@confluentinc/kafka-javascript'],
};

const PACKAGE_NAME = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/;
const VERSION = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+-]*$/);
const pointerSchema = z.object({ version: VERSION, checkedAt: z.number() });
const manifestSchema = z.object({
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  version: VERSION,
});

const EXACT_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/**
 * `-y <pkg>@latest …`, `-y <pkg>@<exact version> …` or `<pkg> …`: the package, its version and the arguments after it.
 * Any other `npx` form is not ours.
 */
function parseNpx(args: string[]): { name: string; version: string; rest: string[] } | null {
  let first = 0;
  while (args[first] === '-y' || args[first] === '--yes') first++;
  const spec = args[first] ?? '';
  const at = spec.lastIndexOf('@');
  const version = at > 0 ? spec.slice(at + 1) : 'latest';
  if (version !== 'latest' && !EXACT_VERSION.test(version)) return null;
  const name = at > 0 ? spec.slice(0, at) : spec;
  return PACKAGE_NAME.test(name) ? { name, version, rest: args.slice(first + 1) } : null;
}

/**
 * The words that make a program one that fetches an npm package and runs it, and the words that make it something else.
 * The first of either in its arguments decides: `npm --silent exec x` fetches, `npm run exec` runs a script.
 */
const FETCHING: Record<string, { words: string[]; others: string[]; shell?: true }> = {
  npm: { words: ['exec', 'x'], others: ['run', 'run-script', 'start', 'test'], shell: true },
  pnpm: { words: ['dlx'], others: ['run', 'exec', 'start', 'test'] },
  pn: { words: ['dlx'], others: ['run', 'exec', 'start', 'test'] },
  bun: { words: ['x'], others: ['run', 'start', 'test'] },
  yarn: { words: ['dlx'], others: ['run', 'exec', 'start', 'test'] },
};

/**
 * Whether the command fetches a package and runs it, under any path and with a Windows ending: `args` is what comes
 * after the word that asks for it, and `shell` says it starts the package with npm's `--script-shell`. Null for any
 * other command.
 */
function fetcherOf(command: string, args: string[]): { args: string[]; shell: boolean } | null {
  const program = path.win32.basename(command).replace(/\.(cmd|exe|ps1)$/i, '');
  if (program === 'npx') return { args, shell: true };
  if (program === 'bunx' || program === 'pnpx' || program === 'pnx') return { args, shell: false };
  const fetching = Object.hasOwn(FETCHING, program) ? FETCHING[program] : undefined;
  if (!fetching) return null;
  const at = args.findIndex((arg) => fetching.words.includes(arg) || fetching.others.includes(arg));
  if (!fetching.words.includes(args[at] ?? '')) return null;
  return { args: args.slice(at + 1), shell: fetching.shell === true };
}

/** The options of those programs that take no value. */
const BARE_OPTIONS = new Set([
  '--',
  '-y',
  '--yes',
  '--no',
  '--no-install',
  '-q',
  '--quiet',
  '-s',
  '--silent',
  '--verbose',
  '--offline',
  '--prefer-offline',
  '--prefer-online',
  '--ignore-scripts',
  '--bun',
]);

/**
 * Whether a fetching call names its package by a path, which is looked up from the folder the call starts in. A path
 * after any other option without `=` may be that option's value, so the call then counts as naming none.
 */
function namesPath(args: string[]): boolean {
  for (const [index, arg] of args.entries()) {
    const option = /^(?:--package|-p)(?:=(.*))?$/.exec(arg);
    if (option || !arg.startsWith('-')) {
      const named = option ? (option[1] ?? args[index + 1] ?? '') : arg;
      return /^(\.|file:)/.test(named);
    }
    if (!arg.includes('=') && !BARE_OPTIONS.has(arg)) return false;
  }
  return false;
}

/** An agent keeps a server's stderr with its log, and the daemon's own goes to the daemon log. */
const toStderr = (text: string) => void process.stderr.write(`mcp-packages: ${text}\n`);

/** No release is old enough for `latest`: starting the plain `npx` call instead would take one that is too new. */
class NoneOldEnough extends Error {
  constructor(name: string) {
    super(
      `Every release of ${name}, or of a package it needs, is too new: Ops Console waits three days, or longer when ` +
        `your npm settings say so. To take one now, register \`npx -y ${name}@<version>\`.`,
    );
  }
}

/** True when the stderr of a server says a module it needs is not there. */
export function isModuleMissing(stderr: string): boolean {
  return /MODULE_NOT_FOUND|Cannot find module/.test(stderr);
}

/**
 * Removes the install a failed start ran from: the version folder, or for the `npx` fallback the `_npx/<hash>` folder
 * the error's require stack names. The next start installs it again.
 */
export async function discardBroken(prepared: Prepared, stderr: string): Promise<void> {
  // `/…/_npx/<hash>/` on macOS and Linux, `C:\…\_npx\<hash>\` on Windows.
  const dir = prepared.dir ?? stderr.match(/((?:[A-Za-z]:)?[\\/][^\s'"():]*[\\/]_npx[\\/][0-9a-f]{16})[\\/]/)?.[1];
  if (dir) await rm(dir, { recursive: true, force: true });
}

/**
 * Installs the npm packages that MCP servers start from, once per version, under `base`:
 * `<base>/<package>/<version>/` and `<base>/<package>/current.json`, which names the version a start uses. A package
 * asked for at an exact version has a folder of its own, `<base>/<package>@<version>/`, laid out the same. A version
 * folder is built in a temporary sibling and renamed into place, then never changes, so a start that overlaps an
 * install or a refresh cannot see a half-written one the way it can in the shared `npx` cache.
 */
export class NpmPackages {
  private readonly deps: PackageDeps;
  private readonly refreshing = new Set<Promise<void>>();

  constructor(
    private readonly base: string,
    deps: Partial<PackageDeps> = {},
  ) {
    this.deps = { npm: realNpm, now: Date.now, lockTimeoutMs: 120_000, say: toStderr, ...deps };
  }

  /**
   * The command to spawn for `command args`. An `npx` call for one package runs the installed bin directly; any other
   * command, and any failure here, returns the call as it was. It rejects only while no release of the package is old
   * enough. A `cmd /c` registration, as Windows needs one, counts as the command it runs.
   */
  async prepare(command: string, args: string[]): Promise<Prepared> {
    const inner = withoutCmd(command, args);
    const prepared = await this.prepareInner(inner.command, inner.args);
    return prepared.dir === null && prepared.cwd === undefined ? { command, args, dir: null } : prepared;
  }

  private async prepareInner(command: string, args: string[]): Promise<Prepared> {
    const parsed = command === 'npx' ? parseNpx(args) : null;
    if (!parsed) return this.plain(command, args);
    const root = this.rootOf(parsed.name, parsed.version);
    try {
      const current = (await readCurrent(root)) ?? (await this.installFirst(parsed.name, root, parsed.version));
      const bin = await binOf(current.dir, parsed.name);
      if (!bin) return await this.fallBack(parsed, 'it names no program', command, args);
      if (parsed.version === 'latest' && this.deps.now() - current.checkedAt >= REFRESH_MS)
        this.refreshLater(parsed.name, root);
      // Windows runs no script by its first line: the bundled Node runs it.
      if (process.platform === 'win32')
        return { command: process.execPath, args: [bin, ...parsed.rest], dir: current.dir };
      return { command: bin, args: parsed.rest, dir: current.dir };
    } catch (error) {
      if (error instanceof NoneOldEnough) throw error;
      // No npm, no network with nothing installed, or a lock that stayed held: npx may still manage.
      // An npm failure is its command, then npm's own lines, the last of which only name a log file.
      const reason = String((error as Error).message)
        .split('\n')
        .slice(0, 3)
        .join(' ');
      return this.fallBack(parsed, reason, command, args);
    }
  }

  private fallBack(
    asked: { name: string; version: string },
    reason: string,
    command: string,
    args: string[],
  ): Promise<Prepared> {
    const wait = asked.version === 'latest' ? ', which does not wait for a release to be three days old' : '';
    this.deps.say(`${asked.name} does not start from an install of its own (${reason}), so it starts with npx${wait}`);
    return this.plain(command, args);
  }

  /**
   * The call as it was. A program that fetches packages takes its settings and its programs, `node` and `sh` included,
   * from the folder it starts in, and the launcher stands in the Session's. So it starts in an empty one, and a
   * repository's files never choose what gets the server's secrets. With `npx` and `npm exec` the server itself goes
   * back to the Session's folder through `NPX_SHELL`, a script Windows cannot run; there, and with the programs that
   * have no such setting, it stays in the empty folder. A package or a program named by a path from the Session's folder
   * is the operator's own choice and keeps that folder.
   */
  private async plain(command: string, args: string[]): Promise<Prepared> {
    const fetcher = fetcherOf(command, args);
    const fromHere = /[\\/]/.test(command) && !path.isAbsolute(command);
    if (!fetcher || fromHere || namesPath(fetcher.args)) return { command, args, dir: null };
    const cwd = path.join(this.base, '.empty');
    await mkdir(cwd, { recursive: true });
    if (!fetcher.shell || process.platform === 'win32') {
      this.deps.say(`the server starts in an empty folder, so a relative path does not lead to the Session's folder`);
      return { command, args, dir: null, cwd };
    }
    const shell = path.join(this.base, '.npx-shell');
    const temp = `${shell}.${randomUUID()}.tmp`;
    await writeFile(temp, NPX_SHELL, { mode: 0o700 });
    await rename(temp, shell);
    const env = { OPS_CONSOLE_SERVER_FOLDER: process.cwd() };
    // Before the operator's own options, so a `--script-shell` of theirs wins.
    return { command, args: [`--script-shell=${shell}`, ...args], dir: null, cwd, env };
  }

  /** The version a start of the package would use; null when it is not installed here. */
  async installedVersion(name: string): Promise<string | null> {
    return (await readCurrent(this.rootOf(name)))?.version ?? null;
  }

  /**
   * Installs the package's latest version unless one is there, as a first start would; resolves with the version.
   * Unlike `prepare`, a failure rejects with npm's reason.
   */
  async ensure(name: string): Promise<string> {
    if (!PACKAGE_NAME.test(name)) throw new Error(`${name} is not an npm package name`);
    const root = this.rootOf(name);
    const current = (await readCurrent(root)) ?? (await this.installFirst(name, root, 'latest'));
    return path.basename(current.dir);
  }

  private rootOf(name: string, version = 'latest'): string {
    return path.join(this.base, `${name.replace('/', '_')}${version === 'latest' ? '' : `@${version}`}`);
  }

  /** Resolves when the background refreshes started so far are done. */
  async settled(): Promise<void> {
    while (this.refreshing.size > 0) await Promise.all([...this.refreshing]);
  }

  private async installFirst(name: string, root: string, version: string) {
    await mkdir(root, { recursive: true });
    const release = await this.lock(root, this.deps.lockTimeoutMs);
    if (!release) throw new Error('the install lock stayed held');
    try {
      // Another process may have finished while this one waited.
      return (await readCurrent(root)) ?? (await this.install(name, root, version));
    } finally {
      await release();
    }
  }

  private refreshLater(name: string, root: string): void {
    const job = this.refresh(name, root)
      .catch(() => {
        // Best effort: the version in use keeps working, and the next day asks again.
      })
      .finally(() => this.refreshing.delete(job));
    this.refreshing.add(job);
  }

  /** At most once a day across processes: the check time is written before npm is asked. */
  private async refresh(name: string, root: string): Promise<void> {
    const release = await this.lock(root, 0);
    if (!release) return;
    try {
      const current = await readCurrent(root);
      if (!current || this.deps.now() - current.checkedAt < REFRESH_MS) return;
      await writePointer(root, { version: current.version, checkedAt: this.deps.now() });
      const latest = VERSION.parse((await this.deps.npm(['view', name, 'version', '--prefix', root])).trim());
      // Asks for `latest` again, since the version npm names may still be too new.
      if (latest !== current.version) await this.install(name, root, 'latest');
      await prune(root);
    } finally {
      await release();
    }
  }

  /** Installs `name@version` in a temporary sibling, renames it to its version folder and points `current` at it. */
  private async install(name: string, root: string, version: string) {
    const tmp = await mkdtemp(path.join(root, '.tmp-'));
    try {
      const scripts = INSTALL_SCRIPTS[name];
      if (scripts)
        await writeFile(
          path.join(tmp, 'package.json'),
          JSON.stringify({ private: true, allowScripts: Object.fromEntries(scripts.map((one) => [one, true])) }),
        );
      const args = [
        'install',
        '--prefix',
        tmp,
        `${name}@${version}`,
        '--no-audit',
        '--no-fund',
        '--ignore-scripts=false',
      ];
      if (version === 'latest') args.push(`--before=${(await this.newestTaken(root)).toISOString()}`);
      await this.deps.npm(args).catch((error: Error & { stderr?: string }) => {
        const refused = version === 'latest' && NONE_OLD_ENOUGH.test(`${error.message}\n${error.stderr ?? ''}`);
        throw refused ? new NoneOldEnough(name) : error;
      });
      const manifest = await readManifest(tmp, name);
      const dir = path.join(root, manifest.version);
      // A folder of that version already there is complete, since it too was renamed into place.
      await rename(tmp, dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
      });
      const checkedAt = this.deps.now();
      await writePointer(root, { version: manifest.version, checkedAt });
      return { dir, checkedAt };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /**
   * How new a release `latest` takes: one from three days ago, or from before that when the operator's own npm settings
   * ask for it, which the `--before` of an install would otherwise replace.
   */
  private async newestTaken(root: string): Promise<Date> {
    const settings = await this.deps
      .npm(['config', 'get', 'before', 'min-release-age', '--prefix', root])
      .catch(() => '');
    const setting = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(settings)?.[1] ?? '';
    const now = this.deps.now();
    const theirs = [Date.parse(setting('before')), now - Number.parseFloat(setting('min-release-age')) * DAY_MS];
    return new Date(Math.min(now - RELEASE_AGE_MS, ...theirs.filter(Number.isFinite)));
  }

  /**
   * A lock folder made with `mkdir`, shared by every process. One held by a dead process, or for over ten minutes, is
   * taken over. Resolves with its release, or null when it stayed held past `waitMs`.
   */
  private async lock(root: string, waitMs: number): Promise<(() => Promise<void>) | null> {
    const lock = path.join(root, '.lock');
    const until = this.deps.now() + waitMs;
    for (;;) {
      try {
        await mkdir(lock);
        await writeFile(path.join(lock, 'pid'), String(process.pid));
        return () => rm(lock, { recursive: true, force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      if (await this.isStale(lock)) {
        // One rename wins when several processes take over at once.
        const aside = `${lock}.stale-${process.pid}-${this.deps.now()}`;
        await rename(lock, aside)
          .then(() => rm(aside, { recursive: true, force: true }))
          .catch(() => {});
        continue;
      }
      if (this.deps.now() >= until) return null;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  private async isStale(lock: string): Promise<boolean> {
    const held = await stat(lock).catch(() => null);
    if (!held) return true;
    if (this.deps.now() - held.mtimeMs > STALE_LOCK_MS) return true;
    const pid = Number(await readFile(path.join(lock, 'pid'), 'utf8').catch(() => ''));
    return Number.isInteger(pid) && pid > 0 && !alive(pid);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** The version `current.json` names, when its folder is there. */
async function readCurrent(root: string): Promise<{ dir: string; version: string; checkedAt: number } | null> {
  try {
    const pointer = pointerSchema.parse(JSON.parse(await readFile(path.join(root, 'current.json'), 'utf8')));
    const dir = path.join(root, pointer.version);
    return (await stat(dir)).isDirectory() ? { dir, ...pointer } : null;
  } catch {
    return null;
  }
}

async function writePointer(root: string, pointer: z.infer<typeof pointerSchema>): Promise<void> {
  const file = path.join(root, 'current.json');
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(pointer));
  await rename(tmp, file);
}

async function readManifest(dir: string, name: string) {
  return manifestSchema.parse(JSON.parse(await readFile(path.join(dir, 'node_modules', name, 'package.json'), 'utf8')));
}

/** The file to run: `bin` as a string, else the entry named like the package, else the first. Null when it has none. */
async function binOf(dir: string, name: string): Promise<string | null> {
  const { bin } = await readManifest(dir, name);
  const relative = typeof bin === 'string' ? bin : bin && (bin[name.split('/').pop() ?? ''] ?? Object.values(bin)[0]);
  return relative ? path.resolve(dir, 'node_modules', name, relative) : null;
}

/** Keeps `current` and the newest other version, for a server still running from it, and drops the rest. */
async function prune(root: string): Promise<void> {
  const current = (await readCurrent(root))?.version;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries)
    if (entry.name.startsWith('.tmp-')) await rm(path.join(root, entry.name), { recursive: true, force: true });
  const versions = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== current)
      .map(async (entry) => ({ name: entry.name, at: (await stat(path.join(root, entry.name))).mtimeMs })),
  );
  for (const old of versions.sort((a, b) => b.at - a.at).slice(1))
    await rm(path.join(root, old.name), { recursive: true, force: true });
}
