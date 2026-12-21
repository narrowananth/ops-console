import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { maintenanceSchema, type Runtime } from '@ops-console/shared';
import { z } from 'zod';
import { adminCall, hasTerminal, mechanismName, readPassword, readStdin, STATE_LINES, stateOf } from './admin';
import { runningDaemon } from './daemon';
import { runDoctor } from './doctor';
import { followLog } from './follow-log';
import { launchd } from './launchd';
import { BIN_LINK, DATA_DIR, INSTALL_DIR, LOG_DIR, LOG_FILE, PLATFORM, VERSION_ROOT } from './paths';
import { powershellEnv } from './powershell';
import { devices, pair, remote } from './remote';
import type { ServiceManager } from './service';
import { systemd } from './systemd';
import { taskScheduler } from './task-scheduler';

const manager: ServiceManager = { darwin: launchd, linux: systemd, win32: taskScheduler }[PLATFORM];

/** The daemon's port, as `ops-console start` passes it on. */
const PORT = z.coerce.number().int().min(0).max(65535).default(4545).parse(process.env.OPS_CONSOLE_PORT);

const START_TIMEOUT_MS = z.coerce
  .number()
  .int()
  .positive()
  .default(15_000)
  .parse(process.env.OPS_CONSOLE_START_TIMEOUT_MS);

/** A daemon whose process lives but is busy, as in its first seconds, gets this long to answer health. */
const BUSY_MS = 15_000;

const USAGE = `Usage: ops-console <command>

  start       Start the daemon and keep it running
  stop        Stop the daemon until the next start
  status [--json]
              Show whether the daemon runs; --json prints it as one JSON object for scripts
  doctor [--dry-run] [--fix]
              Check the service, the data folder, the database, the disk and the port, and offer repairs.
              --dry-run changes nothing; --fix runs the recommended repairs without asking
  open [app]  Open the console in the browser, or in the browser app named
  logs        Follow the daemon log
  update      Install the latest version
  uninstall   Remove ops-console, keeping data and logs
  admin on|off|status
              Administrator access, on unless you turn it off. On macOS and Linux, admin on asks for
              your sudo password on the terminal, or reads it from stdin with --password-stdin; start
              and open ask for it in a terminal while it is waiting. On Windows, admin on and a start
              that finds it waiting ask UAC once. admin off keeps it off across updates.
              admin status exits 0 when on, 3 when off, 4 while waiting or not working.
  remote [off|lan|tailscale] [--port <n>]
              Show Remote access, or set it: off (this machine only), lan (this network, plain HTTP)
              or tailscale (your tailnet, HTTPS through Tailscale Serve).
  remote approval on|off
              Require approval for new devices: a device that pairs waits until you approve it here.
  pair [--scope <scope>]… [--name <label>]
              Make a Pairing code for another device: a QR code, a link and a code to type, valid 10
              minutes, once. read is always on; add sessions, connections, terminal or settings.
  devices [approve|deny|revoke <code-or-id>]
              List Paired devices with their verification codes. approve lets in the waiting device
              that shows the code, deny turns it away, revoke ends a device at once.
  --version   Print the installed version`;

async function start(): Promise<number> {
  const running = await runningDaemon(BUSY_MS);
  if (running) {
    console.log(`ops-console is already running (pid ${running.pid}, port ${running.port}).`);
  } else {
    const code = await launch();
    if (code !== 0) return code;
  }
  await completeAdmin();
  return 0;
}

/**
 * Administrator access is on unless the operator turned it off, so `start` and `open` finish turning it on: in a
 * terminal they ask for the sudo password while it waits for one (macOS, Linux), and `start` asks UAC while it waits for
 * approval (Windows). Nothing here fails the command; a daemon from before Administrator access is left alone.
 */
async function completeAdmin(windowsApproval = true): Promise<void> {
  const running = await runningDaemon();
  if (!running) return;
  const answer = await adminCall(running).catch(() => null);
  if (!answer?.ok) return;
  const state = stateOf(answer.state);
  if (PLATFORM === 'win32') {
    if (state !== 'waiting_for_approval' || !windowsApproval) return;
    const result = await taskScheduler.setAdmin(true);
    if (!result.ok) {
      // A refused prompt leaves the daemon running as it was, not elevated.
      console.log('Administrator access is waiting for your approval (UAC); run ops-console admin on to try again.');
      return;
    }
    if ((await answered(running.pid)) !== 0) return;
    const restarted = await runningDaemon();
    if (restarted) await adminCall(restarted, { on: true, record_only: true }).catch(() => undefined);
    console.log('Administrator access is on: the console runs elevated.');
    return;
  }
  if (state !== 'waiting_for_password' && state !== 'not_working') return;
  if (!hasTerminal()) {
    console.log(
      'Administrator access is waiting for your sudo password: run ops-console admin on in a terminal, or pipe it to ops-console admin on --password-stdin.',
    );
    return;
  }
  console.log(
    'Ops Console asks for your sudo password once so its agent can run admin commands (stored in your OS keychain; `ops-console admin off` turns it off).',
  );
  const typed = await readPassword(
    `Administrator access is ${STATE_LINES[state]}. sudo password for ${userInfo().username} (Enter to skip): `,
  );
  if (!typed) {
    console.log('Administrator access is still waiting; ops-console admin on asks again.');
    return;
  }
  const put = await adminCall(running, { on: true, password: typed }).catch(() => null);
  if (put?.ok) console.log('Administrator access is on: commands the console starts run sudo with no prompt.');
  else
    console.log(
      'sudo did not accept that password; Administrator access is still waiting. Run ops-console admin on to try again.',
    );
}

/** Loads the job, or with `replacing` restarts it, and waits until a daemon other than the one `replacing` names answers. */
async function launch(replacing?: number): Promise<number> {
  const loaded = await (replacing === undefined ? manager.load() : manager.restart());
  if (!loaded.ok) {
    console.error(`${manager.loadFailure}: ${loaded.output}`);
    return 1;
  }
  return answered(replacing, loaded.notice);
}

/** Waits until a daemon other than the one `replacing` names answers; stops the job and shows the log if none does. */
async function answered(replacing?: number, notice?: string): Promise<number> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const running = await runningDaemon();
    if (running && running.pid !== replacing) {
      console.log(
        `ops-console ${running.version} is running on http://127.0.0.1:${running.port} (pid ${running.pid}).`,
      );
      if (notice) console.log(notice);
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await manager.unload();
  console.error(
    `The daemon did not answer within ${Math.round(START_TIMEOUT_MS / 1000)} seconds. Last lines of ${LOG_FILE}:`,
  );
  console.error(await logTail(20));
  return 1;
}

async function logTail(lines: number): Promise<string> {
  try {
    return (await readFile(LOG_FILE, 'utf8')).trimEnd().split(/\r?\n/).slice(-lines).join('\n');
  } catch {
    return '(no log yet)';
  }
}

async function stop(): Promise<number> {
  await manager.unload();
  console.log('ops-console stopped.');
  return 0;
}

async function status(): Promise<number> {
  const running = await runningDaemon(BUSY_MS);
  if (process.argv.includes('--json')) {
    const service = await manager.diagnose();
    console.log(
      JSON.stringify({
        running: running !== null,
        pid: running?.pid ?? null,
        version: running?.version ?? null,
        port: running?.port ?? null,
        health: running ? 'ok' : null,
        data_dir: DATA_DIR,
        log_file: LOG_FILE,
        service: { manager: service.manager, state: service.state },
        resources: running ? await resourcesOf(running) : null,
      }),
    );
    return running ? 0 : 3;
  }
  if (!running) {
    console.log('stopped');
    return 3;
  }
  console.log(`running
pid      ${running.pid}
version  ${running.version}
port     ${running.port}
health   ok`);
  return 0;
}

/** The running daemon's resource levels; null from a daemon without them. */
async function resourcesOf(running: Runtime): Promise<unknown> {
  try {
    const response = await fetch(`http://127.0.0.1:${running.port}/api/maintenance`, {
      headers: { Authorization: `Bearer ${running.token}` },
      signal: AbortSignal.timeout(2000),
    });
    const body = (await response.json()) as { data?: unknown };
    const parsed = maintenanceSchema.safeParse(body.data);
    return parsed.success ? parsed.data.resources : null;
  } catch {
    return null;
  }
}

const DOCTOR_FLAGS = new Set(['--dry-run', '--fix']);

async function doctor(): Promise<number> {
  const flags = process.argv.slice(3);
  if (flags.some((flag) => !DOCTOR_FLAGS.has(flag))) {
    console.error(USAGE);
    return 2;
  }
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return runDoctor(
    {
      dataDir: DATA_DIR,
      port: PORT,
      service: manager,
      runningDaemon: () => runningDaemon(BUSY_MS),
      out: (line) => console.log(line),
      ask: terminal
        ? async (question, yes) => {
            const prompt = createInterface({ input: process.stdin, output: process.stdout });
            try {
              const answer = (await prompt.question(`${question} ${yes ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
              return answer === '' ? yes : answer.startsWith('y');
            } finally {
              prompt.close();
            }
          }
        : null,
    },
    { dryRun: flags.includes('--dry-run'), fix: flags.includes('--fix') },
  );
}

async function open(): Promise<number> {
  const running = await runningDaemon(BUSY_MS);
  if (!running) {
    console.error('The daemon is not running. Run `ops-console start`.');
    return 1;
  }
  // Only the password: UAC belongs to start, which may register the task again.
  await completeAdmin(false);
  const url = `http://127.0.0.1:${running.port}/#token=${running.token}`;
  // A second browser signs in the same way, by name; the token never shows in the terminal.
  const browser = process.argv[3];
  console.log(`Opening http://127.0.0.1:${running.port}${browser ? ` in ${browser}` : ''}`);
  if (PLATFORM === 'darwin') {
    return spawnSync('open', browser ? ['-a', browser, url] : [url], { stdio: 'inherit' }).status ?? 1;
  }
  // A browser named on Linux or Windows is a program on PATH, given the URL as its one argument.
  if (browser) return runDetached(browser, [url]);
  // rundll32 takes the URL as one argument and runs no shell, so the `&` and `#` in it reach the browser.
  const [opener, ...args] = PLATFORM === 'linux' ? ['xdg-open'] : ['rundll32', 'url.dll,FileProtocolHandler'];
  return spawnSync(opener ?? '', [...args, url], { stdio: 'inherit' }).status ?? 1;
}

/** Starts a browser that may keep running long after this command returns. */
function runDetached(program: string, args: string[]): Promise<number> {
  const child = spawn(program, args, { detached: true, stdio: 'ignore' });
  return new Promise((resolve) => {
    child.once('spawn', () => {
      child.unref();
      resolve(0);
    });
    child.once('error', (error) => {
      console.error(`Could not run ${program}: ${error.message}`);
      resolve(1);
    });
  });
}

function logs(): Promise<number> {
  if (PLATFORM === 'win32') return followLog(LOG_FILE, 100);
  const tail = spawn('tail', ['-n', '100', '-F', LOG_FILE], { stdio: 'inherit' });
  return new Promise((resolve) => tail.on('exit', (code) => resolve(code ?? 0)));
}

async function update(): Promise<number> {
  const before = await runningDaemon(BUSY_MS);
  // The installer takes the latest release; PSModulePath goes for Windows PowerShell's sake, and means nothing to sh.
  const env = powershellEnv();
  delete env.OPS_CONSOLE_VERSION;
  const [command, ...args] =
    PLATFORM === 'win32'
      ? ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(VERSION_ROOT, 'install.ps1')]
      : ['sh', path.join(VERSION_ROOT, 'install.sh')];
  const installed = spawnSync(command ?? '', args, { stdio: 'inherit', env });
  if (installed.status !== 0) return installed.status ?? 1;
  if (!before) return 0;
  return launch(before.pid);
}

async function uninstall(): Promise<number> {
  // The stored sudo password goes first, while the daemon that holds it runs; a stopped daemon is left as it is. On
  // Windows the elevated task goes with the task, through UAC.
  const running = PLATFORM === 'win32' ? null : await runningDaemon();
  if (running) await adminCall(running, { on: false }).catch(() => undefined);
  await manager.remove();
  const left = await removeInstall();
  if ((await lstat(BIN_LINK).catch(() => null))?.isSymbolicLink()) await rm(BIN_LINK);
  if (PLATFORM === 'win32') removeFromUserPath(path.dirname(BIN_LINK));
  if (left.length > 0) removeLater(left);
  console.log(`ops-console removed. Left in place:
  data  ${DATA_DIR}
  logs  ${LOG_DIR}`);
  return 0;
}

/**
 * Removes the install folder but the data and logs inside it, as on Windows. Returns what is still in use: on Windows
 * the Node running this command and the script that started it.
 */
async function removeInstall(): Promise<string[]> {
  const keep = [DATA_DIR, LOG_DIR].map((dir) => path.resolve(dir));
  const inside = (dir: string) => keep.some((kept) => kept === dir || kept.startsWith(`${dir}${path.sep}`));
  const left: string[] = [];
  const remove = async (target: string) => {
    if (keep.includes(path.resolve(target))) return;
    if (!inside(path.resolve(target))) {
      await rm(target, { recursive: true, force: true }).catch((error: unknown) => {
        if (PLATFORM !== 'win32') throw error;
        left.push(target);
      });
      return;
    }
    for (const entry of await readdir(target).catch(() => [])) await remove(path.join(target, entry));
  };
  await remove(INSTALL_DIR);
  return left;
}

/** Windows keeps a running program's files; a hidden PowerShell removes them once this command has exited. */
function removeLater(targets: string[]): void {
  const script =
    'Start-Sleep -Seconds 3; ' +
    '$env:OPS_CONSOLE_REMOVE.Split([char]10) | ForEach-Object { Remove-Item -LiteralPath $_ -Recurse -Force -ErrorAction SilentlyContinue }; ' +
    'if (-not (Get-ChildItem -LiteralPath $env:OPS_CONSOLE_INSTALL -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $env:OPS_CONSOLE_INSTALL -Force -ErrorAction SilentlyContinue }';
  spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
    env: powershellEnv({ OPS_CONSOLE_REMOVE: targets.join('\n'), OPS_CONSOLE_INSTALL: INSTALL_DIR }),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

/** Takes the install's `bin` off the user's PATH, which `install.ps1` put there, as raw as `install.ps1` reads it. */
function removeFromUserPath(binDir: string): void {
  const script = [
    "$key = Get-Item -LiteralPath 'HKCU:\\Environment'",
    "$path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
    "$kept = @($path -split ';' | Where-Object { $_ -and $_.TrimEnd('\\') -ine $env:OPS_CONSOLE_BIN })",
    "if ($kept.Count -ne @($path -split ';' | Where-Object { $_ }).Count) {",
    "  Set-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name 'Path' -Type ExpandString -Value ($kept -join ';')",
    "  [Environment]::SetEnvironmentVariable('OPS_CONSOLE_PATH_CHANGED', '1', 'User')",
    "  [Environment]::SetEnvironmentVariable('OPS_CONSOLE_PATH_CHANGED', $null, 'User')",
    '}',
  ].join('\n');
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: powershellEnv({ OPS_CONSOLE_BIN: binDir }),
    stdio: 'ignore',
    windowsHide: true,
  });
}

/** `admin on|off|status`: Administrator access (docs/specs/administrator-access.md). */
async function admin(): Promise<number> {
  const action = process.argv[3];
  if (action === 'status') return adminStatus();
  if (action !== 'on' && action !== 'off') {
    console.error(USAGE);
    return 2;
  }
  if (PLATFORM === 'win32') return windowsAdmin(action === 'on');
  const fromStdin = process.argv.includes('--password-stdin');
  if (action === 'on' && !fromStdin && !hasTerminal()) {
    console.error('No terminal to ask for the password: run ops-console admin on in a terminal.');
    return 1;
  }
  // The daemon checks the password and keeps it, so it runs first.
  let running = await runningDaemon(BUSY_MS);
  if (!running) {
    const started = await launch();
    if (started !== 0) return started;
    running = await runningDaemon();
    if (!running) return 1;
  }
  let password: string | undefined;
  if (action === 'on') {
    if (fromStdin) password = await readStdin();
    else {
      console.log(
        'Ops Console asks for your sudo password once so its agent can run admin commands (stored in your OS keychain; `ops-console admin off` turns it off).',
      );
      const typed = await readPassword(`sudo password for ${userInfo().username}: `);
      if (typed === null) {
        console.error('No terminal to ask for the password: run ops-console admin on in a terminal.');
        return 1;
      }
      if (typed === undefined) return 130;
      password = typed;
    }
  }
  const answer = await adminCall(running, action === 'on' ? { on: true, password } : { on: false });
  if (!answer.ok) {
    console.error(
      answer.code === 'invalid_state' && action === 'on'
        ? 'sudo did not accept that password; nothing was stored.'
        : `Administrator access did not change: ${answer.message}`,
    );
    return 1;
  }
  console.log(
    answer.state.on
      ? `Administrator access is on: commands the console starts run sudo with no prompt (${mechanismName(answer.state)}).`
      : 'Administrator access is off, and stays off until ops-console admin on: the stored sudo password is gone.',
  );
  return 0;
}

/**
 * Windows: the task registered again with or without highest privileges, after one UAC prompt, and started; then the
 * daemon keeps the choice, so `off` stays off across updates. A task that already runs as asked needs no prompt.
 */
async function windowsAdmin(on: boolean): Promise<number> {
  if (taskScheduler.elevated() !== on) {
    const before = await runningDaemon();
    const result = await taskScheduler.setAdmin(on);
    if (!result.ok) {
      console.error(result.refused ? result.output : `${taskScheduler.loadFailure}: ${result.output}`);
      return 1;
    }
    const code = await answered(before?.pid);
    if (code !== 0) return code;
  } else if (!(await runningDaemon(BUSY_MS))) {
    const code = await launch();
    if (code !== 0) return code;
  }
  const running = await runningDaemon();
  if (running) await adminCall(running, { on, record_only: true }).catch(() => undefined);
  console.log(
    `Administrator access is ${on ? 'on: the console runs elevated' : 'off, and stays off until ops-console admin on'}.`,
  );
  return 0;
}

/** Exit codes: 0 on, 3 off, 4 waiting for the password or approval, or not working. */
async function adminStatus(): Promise<number> {
  const running = await runningDaemon(BUSY_MS);
  if (!running) {
    console.error('The daemon is not running. Run `ops-console start`.');
    return 1;
  }
  const answer = await adminCall(running);
  if (!answer.ok) {
    console.error(`Could not read Administrator access: ${answer.message}`);
    return 1;
  }
  const state = stateOf(answer.state);
  const problem = answer.state.problem ? `\nproblem    ${answer.state.problem}` : '';
  console.log(`${STATE_LINES[state]}\nmechanism  ${mechanismName(answer.state)}${problem}`);
  return state === 'on' ? 0 : state === 'off' ? 3 : 4;
}

/** Runs a Remote access command against the running daemon, as a Loopback client. */
function withDaemon(run: (runtime: Runtime, args: string[]) => Promise<number>): () => Promise<number> {
  return async () => {
    const running = await runningDaemon(BUSY_MS);
    if (!running) {
      console.error('The daemon is not running. Run `ops-console start`.');
      return 1;
    }
    return run(running, process.argv.slice(3));
  };
}

function version(): number {
  const file = path.join(VERSION_ROOT, 'VERSION');
  console.log(existsSync(file) ? readFileSync(file, 'utf8').trim() : 'dev');
  return 0;
}

const commands: Record<string, () => Promise<number> | number> = {
  start,
  stop,
  status,
  doctor,
  open,
  logs,
  update,
  uninstall,
  admin,
  remote: withDaemon(remote),
  pair: withDaemon(pair),
  devices: withDaemon(devices),
  '--version': version,
};

const command = commands[process.argv[2] ?? ''];
if (command) {
  process.exitCode = await command();
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
