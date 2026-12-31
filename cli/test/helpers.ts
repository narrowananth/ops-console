import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consolePaths } from '@ops-console/shared';

export const REPO = path.resolve(import.meta.dirname, '../..');
const FAKES = path.join(import.meta.dirname, 'fakes');

export async function tempDir(prefix = 'ops-console-cli-'): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

/** The host's CPU as release file names spell it. */
export const HOST_ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';

/**
 * A release folder shaped like a GitHub Release: the tarball and checksums.txt. The tarball's Node is a
 * link to the Node running the tests, and its native modules come from the backend's node_modules.
 */
export async function makeRelease(
  version: string,
  arch: 'arm64' | 'x64' = 'arm64',
  os: 'darwin' | 'linux' = 'darwin',
  options: { broken?: boolean } = {},
): Promise<string> {
  const stage = await tempDir('stage-');
  await writeFile(path.join(stage, 'VERSION'), `${version}\n`);
  await mkdir(path.join(stage, 'bin'));
  await cp(path.join(REPO, 'cli/bin/ops-console'), path.join(stage, 'bin/ops-console'));
  await mkdir(path.join(stage, 'node/bin'), { recursive: true });
  await symlink(process.execPath, path.join(stage, 'node/bin/node'));
  await mkdir(path.join(stage, 'Ops Console.app/Contents/MacOS'), { recursive: true });
  await symlink(process.execPath, path.join(stage, 'Ops Console.app/Contents/MacOS/Ops Console'));
  await mkdir(path.join(stage, 'cli'));
  await cp(path.join(REPO, 'cli/dist/ops-console.js'), path.join(stage, 'cli/ops-console.js'));
  await writeFile(path.join(stage, 'cli/package.json'), '{ "type": "module" }\n');
  await cp(path.join(REPO, 'backend/dist'), path.join(stage, 'app'), { recursive: true });
  await writeFile(path.join(stage, 'app/package.json'), '{ "type": "module" }\n');
  // A version that never comes up, as a daemon that fails its migration would.
  if (options.broken) await writeFile(path.join(stage, 'app/main.js'), 'process.exit(1);\n');
  await symlink(path.join(REPO, 'backend/node_modules'), path.join(stage, 'app/node_modules'));
  await cp(path.join(REPO, 'install.sh'), path.join(stage, 'install.sh'));

  const release = await tempDir('release-');
  const tarball = `ops-console-${os}-${arch}.tar.gz`;
  const tar = spawnSync('tar', ['-czf', path.join(release, tarball), '-C', stage, '.']);
  if (tar.status !== 0) throw new Error(String(tar.stderr));
  const sum = createHash('sha256')
    .update(await readFile(path.join(release, tarball)))
    .digest('hex');
  await writeFile(path.join(release, 'checksums.txt'), `${sum}  ${tarball}\n`);
  return release;
}

export type Machine = {
  home: string;
  env: NodeJS.ProcessEnv;
  installDir: string;
  dataDir: string;
  logFile: string;
  calls(): Promise<string[]>;
  opened(): Promise<string[]>;
};

/** The page a browser was given, by the file address that ends its command line. */
export const openedPage = (line: string) => fileURLToPath(line.slice(line.lastIndexOf('file:')));

/**
 * A fresh HOME with fake launchctl, systemctl, open, xdg-open, osascript, xdg-mime, sysctl, sw_vers, ldd and uname first
 * on PATH. The folders are the host's: the CLI under test picks its service manager from the OS it runs on. uname says
 * Darwin unless a test says otherwise, so install.sh takes the macOS path on any host.
 */
export async function machine(release: string, port: number): Promise<Machine> {
  const home = await tempDir('home-');
  const state = path.join(home, '.fake-launchctl');
  const openRecord = path.join(home, '.fake-open');
  const folders = consolePaths(process.platform === 'linux' ? 'linux' : 'darwin', home, {});
  return {
    home,
    installDir: folders.install,
    dataDir: folders.data,
    logFile: path.join(folders.logs, 'daemon.log'),
    env: {
      HOME: home,
      PATH: [FAKES, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
      OPS_CONSOLE_RELEASE_URL: `file://${release}`,
      OPS_CONSOLE_PORT: String(port),
      OPS_CONSOLE_START_TIMEOUT_MS: '15000',
      FAKE_LAUNCHCTL_STATE: state,
      FAKE_SYSTEMCTL_STATE: path.join(home, '.fake-systemctl'),
      FAKE_OPEN_RECORD: openRecord,
      // No Desktop app, whatever this machine has installed.
      OPS_CONSOLE_DESKTOP_APP: '',
      // Nor a Chrome: a daemon on macOS copies the one it finds as it starts.
      OPS_CONSOLE_CHROME_PATH: path.join(home, 'no-chrome'),
      FAKE_UNAME_S: 'Darwin',
      FAKE_UNAME_M: 'arm64',
    },
    async calls() {
      const fake = process.platform === 'linux' ? path.join(home, '.fake-systemctl') : state;
      return (await readFile(path.join(fake, 'calls.log'), 'utf8').catch(() => '')).trim().split('\n');
    },
    async opened() {
      return (await readFile(openRecord, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
    },
  };
}

/**
 * This process's environment with a fresh HOME, the fakes first on PATH and none of its OPS_CONSOLE_* values. A CLI
 * given this process's own environment writes the operator's service file and has the real launchd or systemd restart
 * the installed console, whatever data folder it was pointed at.
 */
export async function isolatedEnv(): Promise<NodeJS.ProcessEnv> {
  const home = await tempDir('home-');
  const kept = Object.entries(process.env).filter(([name]) => !name.startsWith('OPS_CONSOLE_'));
  return {
    ...Object.fromEntries(kept),
    HOME: home,
    PATH: [FAKES, process.env.PATH].join(path.delimiter),
    FAKE_LAUNCHCTL_STATE: path.join(home, '.fake-launchctl'),
    FAKE_SYSTEMCTL_STATE: path.join(home, '.fake-systemctl'),
    FAKE_OPEN_RECORD: path.join(home, '.fake-open'),
    OPS_CONSOLE_DESKTOP_APP: '',
    OPS_CONSOLE_START_TIMEOUT_MS: '5000',
  };
}

export type Result = { code: number | null; stdout: string; stderr: string };

/**
 * Runs a command in its own session, with no controlling terminal, as in CI: install.sh and `start` would otherwise ask
 * for a sudo password on the terminal running the tests. Windows has no such terminal to leave, and a detached child
 * there gets a console of its own, so its output never reaches the pipes.
 */
const NO_TERMINAL = process.platform !== 'win32';

export function run(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, detached: NO_TERMINAL });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

export function install(m: Machine, env: NodeJS.ProcessEnv = {}): Promise<Result> {
  return run('sh', [path.join(REPO, 'install.sh')], { ...m.env, ...env });
}

export function opsConsole(m: Machine, ...args: string[]): Promise<Result> {
  return run(path.join(m.home, '.local/bin/ops-console'), args, m.env);
}

/** Stops a daemon a test left running. */
export async function cleanup(m: Machine): Promise<void> {
  if (process.platform === 'linux') {
    await run('systemctl', ['--user', 'stop', 'ops-console.service'], m.env);
    const pid = Number.parseInt(await readFile(path.join(m.dataDir, 'daemon.pid'), 'utf8').catch(() => ''), 10);
    try {
      if (pid > 0) process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
    return;
  }
  await run('launchctl', ['bootout', `gui/${process.getuid?.()}/dev.ops-console`], m.env);
}

/** A fresh HOME whose only source of releases is the formula's folder, never a release URL. */
export async function bareMachine(port: number): Promise<Machine> {
  const m = await machine('/nonexistent', port);
  delete m.env.OPS_CONSOLE_RELEASE_URL;
  return m;
}

export type Cellar = { prefix: string; entry: string };

/**
 * What the Homebrew formula stages: the entry command in `bin`, and in `libexec` the formula's version, the
 * release tarball with its `checksums.txt` and the tarball's own install script.
 */
export async function makeCellar(release: string, version: string, installScript?: string): Promise<Cellar> {
  const prefix = await tempDir('cellar-');
  await mkdir(path.join(prefix, 'bin'));
  await cp(path.join(REPO, 'scripts/homebrew/entry.sh'), path.join(prefix, 'bin/ops-console'));
  const libexec = path.join(prefix, 'libexec');
  await cp(release, path.join(libexec, 'release'), { recursive: true });
  await writeFile(path.join(libexec, 'VERSION'), `${version}\n`);
  await cp(installScript ?? path.join(REPO, 'install.sh'), path.join(libexec, 'release/install.sh'));
  return { prefix, entry: path.join(prefix, 'bin/ops-console') };
}

export function brewEntry(cellar: Cellar, m: Machine, args: string[], env: NodeJS.ProcessEnv = {}, input?: string) {
  return new Promise<Result>((resolve) => {
    // No controlling terminal, as `run` gives.
    const child = spawn('sh', [cellar.entry, ...args], { env: { ...m.env, ...env }, detached: NO_TERMINAL });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}
