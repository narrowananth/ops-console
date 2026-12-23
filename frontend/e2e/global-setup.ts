import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../..');
// One file per run: another run on this machine (a second checkout, a CI job on a shared runner) would otherwise overwrite
// the address the specs read, and their requests would go to a daemon that has stopped. The workers inherit the name.
process.env.OC_E2E_DAEMON_FILE ??= path.join(tmpdir(), `ops-console-e2e-daemon-${process.pid}.json`);
export const DAEMON_FILE = process.env.OC_E2E_DAEMON_FILE;

/** Runs a build script with this Node, as no shell: Windows starts no `pnpm.cmd` without one. */
function build(dir: string, script: string, args: string[] = []): void {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: path.join(repo, dir), stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${dir} build failed`);
}

/** Where Chrome's DevTools frontend is once built; the Inspector spec reads it. */
const DEVTOOLS_PIN = path.join(repo, 'frontend/public/devtools-frontend/PIN');

/**
 * Administrator access is on by default, and on a machine whose sudo asks for a password its banner tops every page.
 * The suite's daemon keeps the choice off, through the settings: `PUT /machine/admin` would also delete a stored sudo
 * password from the Keychain, which this daemon shares with an installed console. The specs of Administrator access
 * answer its route themselves.
 */
async function adminOff(url: string, token: string): Promise<void> {
  const answer = await fetch(`${url}/api/settings`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ admin: 'off' }),
  });
  if (!answer.ok) throw new Error(`turning Administrator access off answered ${answer.status}`);
}

/** A fresh console opens on Welcome; the suite's specs start past it, and the Welcome spec opens it itself. */
async function welcomeDone(url: string, token: string): Promise<void> {
  const answer = await fetch(`${url}/api/welcome/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  if (!answer.ok) throw new Error(`finishing Welcome answered ${answer.status}`);
}

/**
 * Whether the daemon found a Chrome to run, by its own rule for this OS: the browser specs skip without one, or fail on
 * CI. Asked through a Session made for the question and deleted after.
 */
async function daemonHasChrome(url: string, token: string): Promise<boolean> {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const made = await fetch(`${url}/api/sessions`, { method: 'POST', headers, body: '{"kind":"anonymous"}' });
  const { data } = (await made.json()) as { data: { id: string } };
  try {
    const state = (await (await fetch(`${url}/api/sessions/${data.id}/browser`, { headers })).json()) as {
      data: { chrome: string };
    };
    return state.data.chrome === 'ready';
  } finally {
    await fetch(`${url}/api/sessions/${data.id}`, { method: 'DELETE', headers });
  }
}

/** Builds the daemon and UI, lays them out as the release tarball does, and starts the daemon. */
export default async function setup(): Promise<() => Promise<void>> {
  // CI builds Chrome's DevTools for the Inspector window; elsewhere `pnpm devtools-frontend` does, and the spec skips
  // without it. Its build (depot_tools, gn, `rm`) runs only on macOS and Linux: Windows uses a build restored into
  // frontend/public, else the Inspector spec skips there.
  if (process.env.CI && process.platform !== 'win32') build('.', 'scripts/devtools-frontend.mjs');
  if (process.env.CI && process.platform === 'win32' && !existsSync(DEVTOOLS_PIN)) process.env.OC_E2E_NO_DEVTOOLS = '1';
  build('backend', 'scripts/build.mjs');
  build('frontend', path.join(repo, 'frontend/node_modules/vite/bin/vite.js'), ['build', '--logLevel', 'warn']);

  // Inside backend/, so the daemon finds backend/node_modules by Node's own walk up the folders. A link to it from a
  // temp folder failed on Windows: Node did not resolve packages through the junction and pnpm's links behind it.
  const cache = path.join(repo, 'backend', '.cache');
  await mkdir(cache, { recursive: true });
  const app = await mkdtemp(path.join(cache, 'e2e-app-'));
  await cp(path.join(repo, 'backend/dist'), app, { recursive: true });
  await cp(path.join(repo, 'frontend/dist'), path.join(app, 'public'), { recursive: true });
  await writeFile(path.join(app, 'package.json'), '{ "type": "module" }\n');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ops-console-e2e-data-'));

  // The daemon's log goes to a file, not the test output; it is printed when the daemon does not start or stops early.
  const logFile = path.join(dataDir, 'e2e-daemon.log');
  const log = openSync(logFile, 'a');
  const daemon: ChildProcess = spawn(process.execPath, [path.join(app, 'main.js')], {
    env: { ...process.env, OPS_CONSOLE_DATA_DIR: dataDir, OPS_CONSOLE_PORT: '0' },
    stdio: ['ignore', log, log],
  });
  const printLog = () => process.stderr.write(readFileSync(logFile, 'utf8'));
  // Set before the setup stops the daemon itself: it exits 0 on SIGTERM, which is no early stop.
  let stopping = false;
  daemon.once('exit', (code, signal) => {
    if (stopping) return;
    process.stderr.write(`e2e daemon exited early (${code ?? signal}):\n`);
    printLog();
  });
  const runtimeFile = path.join(dataDir, 'runtime.json');
  // A loaded machine (several checkouts building at once) takes well over 15 seconds to load the bundle and migrate.
  const deadline = Date.now() + 90_000;
  let runtime: { port: number; token: string } | null = null;
  while (runtime === null) {
    if (Date.now() > deadline) {
      printLog();
      throw new Error('daemon did not start');
    }
    runtime = await readFile(runtimeFile, 'utf8').then(JSON.parse, () => null);
    if (runtime === null) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const url = `http://127.0.0.1:${runtime.port}`;
  await adminOff(url, runtime.token);
  await welcomeDone(url, runtime.token);
  await writeFile(
    DAEMON_FILE,
    JSON.stringify({ url, token: runtime.token, chrome: await daemonHasChrome(url, runtime.token) }),
  );
  // Every page starts at Large, 100%: the specs measure pixels at the browser's own size.
  const storage = process.env.OC_E2E_STORAGE_FILE;
  if (storage) {
    const origin = `http://127.0.0.1:${runtime.port}`;
    await writeFile(
      storage,
      JSON.stringify({
        cookies: [],
        origins: [{ origin, localStorage: [{ name: 'ops-console-ui-scale', value: 'large' }] }],
      }),
    );
  }

  // A run stopped by a signal or a crash skips the returned teardown; without this the daemon and the temp dirs outlive it.
  const stopSync = () => {
    stopping = true;
    daemon.kill('SIGTERM');
    rmSync(DAEMON_FILE, { force: true });
    if (process.env.OC_E2E_STORAGE_FILE) rmSync(process.env.OC_E2E_STORAGE_FILE, { force: true });
    rmSync(app, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  };
  process.once('exit', stopSync);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      stopSync();
      process.exit(1);
    });
  }

  return async () => {
    process.off('exit', stopSync);
    if (daemon.exitCode === null) {
      stopping = true;
      daemon.kill('SIGTERM');
      await new Promise((resolve) => daemon.once('exit', resolve));
    }
    await rm(DAEMON_FILE, { force: true });
    if (process.env.OC_E2E_STORAGE_FILE) await rm(process.env.OC_E2E_STORAGE_FILE, { force: true });
    await rm(app, { recursive: true, force: true });
    // A process the daemon started can still be writing there as it exits; a retry waits it out.
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
}
