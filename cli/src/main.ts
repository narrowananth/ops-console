import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { runningDaemon } from './daemon';
import { followLog } from './follow-log';
import { launchd } from './launchd';
import { BIN_LINK, DATA_DIR, INSTALL_DIR, LOG_DIR, LOG_FILE, PLATFORM, VERSION_ROOT } from './paths';
import { powershellEnv } from './powershell';
import type { ServiceManager } from './service';
import { systemd } from './systemd';
import { taskScheduler } from './task-scheduler';

const manager: ServiceManager = { darwin: launchd, linux: systemd, win32: taskScheduler }[PLATFORM];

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
  status      Show whether the daemon runs
  open [app]  Open the console in the browser, or in the browser app named
  logs        Follow the daemon log
  update      Install the latest version
  uninstall   Remove ops-console, keeping data and logs
  --version   Print the installed version`;

async function start(): Promise<number> {
  const running = await runningDaemon(BUSY_MS);
  if (running) {
    console.log(`ops-console is already running (pid ${running.pid}, port ${running.port}).`);
    return 0;
  }
  return launch();
}

/** Loads the job, or with `replacing` restarts it, and waits until a daemon other than the one `replacing` names answers. */
async function launch(replacing?: number): Promise<number> {
  const loaded = await (replacing === undefined ? manager.load() : manager.restart());
  if (!loaded.ok) {
    console.error(`${manager.loadFailure}: ${loaded.output}`);
    return 1;
  }
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const running = await runningDaemon();
    if (running && running.pid !== replacing) {
      console.log(
        `ops-console ${running.version} is running on http://127.0.0.1:${running.port} (pid ${running.pid}).`,
      );
      if (loaded.notice) console.log(loaded.notice);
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

async function open(): Promise<number> {
  const running = await runningDaemon(BUSY_MS);
  if (!running) {
    console.error('The daemon is not running. Run `ops-console start`.');
    return 1;
  }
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

function version(): number {
  const file = path.join(VERSION_ROOT, 'VERSION');
  console.log(existsSync(file) ? readFileSync(file, 'utf8').trim() : 'dev');
  return 0;
}

const commands: Record<string, () => Promise<number> | number> = {
  start,
  stop,
  status,
  open,
  logs,
  update,
  uninstall,
  '--version': version,
};

const command = commands[process.argv[2] ?? ''];
if (command) {
  process.exitCode = await command();
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
