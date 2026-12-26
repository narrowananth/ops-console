import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  channelOfVersion,
  compareVersions,
  downgradeRefused,
  exactVersionSchema,
  feedReleaseFolder,
  isNightlyVersion,
  maintenanceSchema,
  managedNightlyDeniedMessage,
  plain,
  ReleaseChannel,
  type Runtime,
  readManagedPolicy,
  rolledBackMessage,
  schemaRefused,
  UPDATE_GUARD_MS,
  UpdateMode,
} from '@ops-console/shared';
import { z } from 'zod';
import { adminCall, hasTerminal, mechanismName, readPassword, readStdin, STATE_LINES, stateOf } from './admin';
import {
  chromeInstallCommand,
  findChrome,
  installedDesktop,
  onPath,
  openTarget,
  rememberBrowser,
  rememberedBrowser,
} from './browser';
import { runningDaemon, runningDaemonAnew, UnprovenDaemon } from './daemon';
import { call } from './daemon-call';
import { daemonSpec } from './daemon-spec';
import { runDoctor } from './doctor';
import { feedback, triage } from './feedback';
import { followLog } from './follow-log';
import { launchd } from './launchd';
import { pageOpener, removePageLater, takesOpenPage, writeOpenPage } from './open-page';
import {
  BIN_LINK,
  DATA_DIR,
  INSTALL_DIR,
  LOG_DIR,
  LOG_FILE,
  PLATFORM,
  SERVICE_FILE,
  SERVICE_NAME,
  VERSION_ROOT,
} from './paths';
import { policyCommand } from './policy';
import { policyIo } from './policy-io';
import { powershellEnv } from './powershell';
import { machineProtectHost, protect, protectedService, unprotect } from './protect';
import { newestVersion, readUpdatePolicy } from './releases';
import { serve } from './serve';
import type { ServiceManager } from './service';
import { readServiceEnv } from './service-env';
import { serviceStatusLines } from './service-status';
import { systemd } from './systemd';
import { taskScheduler } from './task-scheduler';
import { theme } from './theme';
import { traceSummary } from './trace';
import { checkBackupSpace, pointCurrent, readsDatabase, settleUpdate, snapshotDatabase } from './update-safety';
import { repo, session, usage, type WorkContext } from './work';

const manager: ServiceManager = { darwin: launchd, linux: systemd, win32: taskScheduler }[PLATFORM];

const serviceEnv = readServiceEnv(DATA_DIR);

const portSchema = z.coerce.number().int().min(1).max(65535);

/**
 * The daemon's port: `service.env` wins, as the daemon reads it at start, then the shell's, then 4545. A value that is
 * not a port is passed over, so a bad line cannot stop `doctor` or `uninstall` from running.
 */
const PORT =
  [serviceEnv.values.OPS_CONSOLE_PORT, process.env.OPS_CONSOLE_PORT]
    .map((value) => (value?.trim() ? portSchema.safeParse(value) : null))
    .find((parsed) => parsed?.success)?.data ?? 4545;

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
  serve [--port <n>]
              Run the daemon in this terminal instead of as a service, for containers, CI or hosts with
              no service manager. Its log goes to the terminal; Ctrl-C stops it
  status [--json]
              Show whether the daemon runs; --json prints it as one JSON object for scripts
  doctor [--dry-run] [--fix]
              Check the service, the data folder, the database, the disk and the port, and offer repairs.
              --dry-run changes nothing; --fix runs the recommended repairs without asking
  service install|status|restart|uninstall
              Install and start the background service (or repair it), show its state, log and health
              checks, restart it, or stop it and remove it from startup
  service protect [--undo] [--yes]
              Linux: systemd drop-ins so the OOM killer ends agents before the console (asks for sudo;
              optionally protects tailscaled and ssh). --undo removes them. Restart the service after.
  trace summary [--since <duration>] [--limit <n>] [--base-dir <dir>]
              The busiest spans in the daemon's trace files: count, rate, p50, p90, longest, interrupted,
              failed. --since 30m keeps spans that ended in the last 30 minutes; --limit defaults to 25.
  open [app] [--browser]
              Open the console signed in: in the desktop app when it is installed, else the browser.
              A browser app named, --browser (the default browser), OPS_CONSOLE_BROWSER or the browser
              set with ops-console browser opens a browser instead
  browser [<name>|default|show]
              Remember the browser open uses (an app name on macOS, a program elsewhere), go back to the
              default one, or show which it uses
  browser setup [--yes]
              Check for a Chrome the Browser panel can run. On Linux with none, print the install
              command; --yes runs it under sudo
  browser open <url>
              In a Session's terminal, open the address in that Session's Browser panel; elsewhere in
              this machine's browser
  logs        Follow the daemon log
  update [<version>] [--channel stable|nightly] [--allow-downgrade] [--yes]
              Install the newest release of the installed version's track, or the version named,
              keeping a copy of the database; a daemon that does not answer on the new version goes
              back to this one and the copy. --yes restarts a running daemon without asking
  uninstall   Remove ops-console, keeping data and logs
  admin on|off|status
              Administrator access, on unless you turn it off. On macOS and Linux, admin on asks for
              your sudo password on the terminal, or reads it from stdin with --password-stdin; start
              and open ask for it in a terminal while it is waiting. On Windows, admin on and a start
              that finds it waiting ask UAC once. admin off keeps it off across updates.
              admin status exits 0 when on, 3 when off, 4 while waiting or not working.
  theme show | theme clear
              Show the Environment theme and mode and the Published themes, or clear the theme
  theme set <id|file.json> [--id <id>] [--appearance light|dark|system]
              Set the theme every browser of this console switches to once: a built-in or Published
              theme's id, or a theme file to publish (under its file name or --id) and set. --appearance
              sets the mode too, or alone. A browser keeps the operator's own later pick.
  policy show | check <file> | settings | templates <folder> [--policy <file>]
              The Managed policy an administrator deployed: show prints it and whether the running
              daemon loaded it; check validates a draft before deploying it (exit 1 when the daemon
              would refuse it); settings lists the Settings keys a policy may manage; templates
              writes the Group Policy ADMX and ADML and a macOS configuration profile
  session list|start|send|show|configure|archive|unarchive|read|unread …
              List Sessions, start one, send it a message (--wait prints the reply; exit 0 done,
              1 failed, 3 waiting on you), show or change one. ops-console session shows each form
  repo list|add|rename|hide|unhide|remove …
              List, import, rename, hide or remove Repos, named by id, name or a path inside
  usage [cost|tokens|limits] [--range today|7d|30d|90d|all] [--json]
              What the Usage page shows: cost or tokens per day, or each account's limits
  feedback [--kind bug|confusing|missing|other] [--about <what>] [--expected <text>] <what happened>
              Keep a report about Ops Console on this machine and print a GitHub issue link filled in
              with it. Nothing is sent. feedback list shows the kept reports (--json for scripts)
  triage [<what went wrong>]
              Start a Triage Session: an agent looks into an Ops Console problem with this install's
              facts and drafts an issue for you to file
  --version   Print the installed version

service.env in the data folder holds KEY=VALUE lines the daemon reads at each start (not PATH or the
console's own variables). It survives updates and uninstall; run ops-console service restart after editing.`;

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
    const logged = await logSize();
    const result = await taskScheduler.setAdmin(true);
    if (!result.ok) {
      // A refused prompt leaves the daemon running as it was, not elevated.
      console.log('Administrator access is waiting for your approval (UAC); run ops-console admin on to try again.');
      return;
    }
    if ((await answered(logged, running.pid)) !== 0) return;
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
  const now = await runningDaemonAnew(BUSY_MS).catch(() => null);
  if (!now) {
    console.log('The daemon stopped, so your password was not sent. Run ops-console admin on to try again.');
    return;
  }
  const put = await adminCall(now, { on: true, password: typed }).catch(() => null);
  if (put?.ok) console.log('Administrator access is on: commands the console starts run sudo with no prompt.');
  else
    console.log(
      'sudo did not accept that password; Administrator access is still waiting. Run ops-console admin on to try again.',
    );
}

/** Loads the job, or with `replacing` restarts it, and waits until a daemon other than the one `replacing` names answers. */
async function launch(replacing?: number): Promise<number> {
  const logged = await logSize();
  const loaded = await (replacing === undefined ? manager.load() : manager.restart());
  if (!loaded.ok) {
    console.error(`${manager.loadFailure}: ${loaded.output}`);
    return 1;
  }
  return answered(logged, replacing, loaded.notice);
}

/**
 * Waits until a daemon other than the one `replacing` names answers. If none does, stops the job and shows what the
 * daemon wrote to the log past `logged`, its size before the start.
 */
async function answered(logged: number, replacing?: number, notice?: string): Promise<number> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  let doubt: unknown = null;
  while (Date.now() < deadline) {
    doubt = null;
    const running = await runningDaemon().catch((error: unknown) => {
      doubt = error;
      return null;
    });
    if (running && running.pid !== replacing) {
      console.log(
        `ops-console ${running.version} is running on http://127.0.0.1:${running.port} (pid ${running.pid}).`,
      );
      if (notice) console.log(notice);
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  // It may well run: stopping it would be no answer to a check that failed.
  if (doubt !== null) throw doubt;
  await manager.unload();
  console.error(
    `The daemon did not answer within ${Math.round(START_TIMEOUT_MS / 1000)} seconds. What it wrote to ${LOG_FILE}:`,
  );
  console.error(await logSince(logged));
  return 1;
}

const logSize = async () => (await stat(LOG_FILE).catch(() => null))?.size ?? 0;

/**
 * The log past `from`. A long one is cut in its middle: a daemon that ends at once is started over and over, and its
 * last lines are the end of one more stack, while the first ones hold the reason.
 */
async function logSince(from: number): Promise<string> {
  const log = await readFile(LOG_FILE).catch(() => Buffer.alloc(0));
  // A log rotated meanwhile is shorter than it was.
  const lines = log
    .subarray(log.length < from ? 0 : from)
    .toString('utf8')
    .trimEnd()
    .split(/\r?\n/);
  if (lines.length > 60) lines.splice(40, lines.length - 60, '…');
  return lines.join('\n') || '(nothing)';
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
      ask: terminal ? askYesNo : null,
      serviceEnvIgnored: serviceEnv.ignored,
    },
    { dryRun: flags.includes('--dry-run'), fix: flags.includes('--fix') },
  );
}

/** Asks yes or no on the terminal; Enter takes the default. */
async function askYesNo(question: string, yes: boolean): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await prompt.question(`${question} ${yes ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    return answer === '' ? yes : answer.startsWith('y');
  } finally {
    prompt.close();
  }
}

const SERVICE_USAGE = 'Usage: ops-console service install|status|restart|uninstall|protect [--undo] [--yes]';

/** `service <action>`: t3code's background service commands, on launchd, systemd or Task Scheduler. */
async function service(): Promise<number> {
  const action = process.argv[3];
  const version = installedVersion();
  switch (action) {
    case 'install': {
      const [diagnosis, running] = await Promise.all([manager.diagnose(), runningDaemon(BUSY_MS)]);
      if (diagnosis.state === 'ok' && running) {
        console.log(`Ops Console service is already installed with ops-console@${version} (${SERVICE_FILE})`);
        return 0;
      }
      const code = await launch(running?.pid);
      if (code !== 0) return code;
      console.log(`Service installed · ops-console@${version}\nLog: ${LOG_FILE}`);
      await completeAdmin();
      return 0;
    }
    case 'status':
      return serviceStatus(version);
    case 'restart': {
      if ((await manager.diagnose()).state === 'not-installed') {
        console.error('The Ops Console service is not installed. Run ops-console service install.');
        return 1;
      }
      const before = await runningDaemon();
      const code = await launch(before?.pid ?? -1);
      if (code !== 0) return code;
      console.log(`Restarted the Ops Console service on ops-console@${version}.`);
      return 0;
    }
    case 'uninstall':
      await manager.remove();
      console.log('Removed the Ops Console service.');
      return 0;
    case 'protect':
      return serviceProtect(process.argv.slice(4));
    default:
      console.error(SERVICE_USAGE);
      return 2;
  }
}

const protectPlace = () => ({
  uid: process.getuid?.() ?? 0,
  systemDir: '/etc/systemd/system',
  userUnitDir: path.dirname(SERVICE_FILE),
  service: `${SERVICE_NAME}.service`,
});

/** The daemon's OOM score as the kernel holds it; null when systemd names no running process. */
function oomScore(): number | null {
  const shown = spawnSync('systemctl', ['--user', 'show', '--property=MainPID', '--value', `${SERVICE_NAME}.service`], {
    encoding: 'utf8',
  });
  const pid = Number.parseInt((shown.stdout ?? '').trim(), 10);
  if (!(pid > 0)) return null;
  try {
    return Number.parseInt(readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8').trim(), 10);
  } catch {
    return null;
  }
}

async function serviceStatus(version: string): Promise<number> {
  const diagnosis = await manager.diagnose();
  const lines = serviceStatusLines({
    diagnosis,
    version,
    unit: SERVICE_FILE,
    logs: LOG_FILE,
    ...(PLATFORM === 'linux'
      ? { linux: { protectedService: protectedService(protectPlace()), oomScore: oomScore() } }
      : {}),
  });
  console.log(lines.join('\n'));
  return diagnosis.state === 'ok' ? 0 : 1;
}

async function serviceProtect(args: string[]): Promise<number> {
  if (args.some((arg) => arg !== '--undo' && arg !== '--yes')) {
    console.error(SERVICE_USAGE);
    return 2;
  }
  if (PLATFORM !== 'linux') {
    console.error('ops-console service protect is for Linux, where systemd and the OOM killer decide what ends first.');
    return 1;
  }
  if (process.getuid?.() === 0) {
    console.error('Run ops-console service protect as your normal user, without sudo. It asks for sudo.');
    return 1;
  }
  const yes = args.includes('--yes');
  if (!yes && !hasTerminal()) {
    console.error('Run in a terminal to confirm the changes, or pass --yes.');
    return 1;
  }
  const host = machineProtectHost(protectPlace(), (line) => console.log(line), askYesNo);
  return args.includes('--undo') ? unprotect(host, yes) : protect(host, yes);
}

async function open(): Promise<number> {
  // Only the password: UAC belongs to start, which may register the task again.
  if (await runningDaemon(BUSY_MS)) await completeAdmin(false);
  const running = await runningDaemonAnew(BUSY_MS);
  if (!running) {
    console.error('The daemon is not running. Run `ops-console start`.');
    return 1;
  }
  return openOn(running, process.argv.slice(3), '/');
}

/** Opens the console signed in, at `page` in a browser; the desktop app opens where it was. */
async function openOn(running: Runtime, args: string[], page: string): Promise<number> {
  const target = openTarget({
    named: args.find((arg) => !arg.startsWith('--')) ?? null,
    forceBrowser: args.includes('--browser'),
    env: process.env,
    remembered: rememberedBrowser(DATA_DIR),
    desktop: installedDesktop(PLATFORM, homedir(), process.env),
    platform: PLATFORM,
  });
  if (target.kind === 'desktop') {
    // The app attaches to the running daemon and signs itself in from the runtime file.
    console.log('Opening the Ops Console desktop app');
    if (PLATFORM === 'darwin') return spawnSync('open', ['-a', target.app], { stdio: 'inherit' }).status ?? 1;
    return runDetached(target.app, []);
  }
  const browser = target.browser;
  // A full disk takes no page; the link still signs the operator in.
  const file = (await takesOpenPage(running.port))
    ? await writeOpenPage(DATA_DIR, running, page).catch(() => null)
    : null;
  const opener = file && pageOpener(browser, file, PLATFORM);
  if (!file || !opener) {
    if (file) await rm(file, { force: true });
    console.log(`Open this link in ${browser ?? 'your browser'} to sign in:\n${signedInLink(running, page)}`);
    return 0;
  }
  console.log(`Opening http://127.0.0.1:${running.port}${page === '/' ? '' : page}${browser ? ` in ${browser}` : ''}`);
  removePageLater(file);
  const [program = '', ...openerArgs] = opener;
  const code =
    // A browser named on Linux, and any on Windows, is a program that keeps running.
    PLATFORM === 'win32' || (browser && PLATFORM !== 'darwin')
      ? await runDetached(program, openerArgs)
      : (spawnSync(program, openerArgs, { stdio: OPENER_OUTPUT }).status ?? 1);
  if (code !== 0) console.error(`The browser did not open. Open this link yourself:\n${signedInLink(running, page)}`);
  return code;
}

/** On Linux `xdg-open` becomes the browser, whose own messages would land in the terminal long after the prompt is back. */
const OPENER_OUTPUT = PLATFORM === 'linux' ? 'ignore' : 'inherit';

/** For a browser that `open` can't start: a terminal shows it to the operator alone. */
const signedInLink = ({ port, token }: Runtime, page: string) => `http://127.0.0.1:${port}${page}#token=${token}`;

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

/** `browser [<name>|default|show]`: the browser `open` uses, kept in the data folder. */
async function browser(): Promise<number> {
  const [choice, ...extra] = process.argv.slice(3);
  if (choice === 'setup') return browserSetup(extra);
  if (choice === 'open') return browserOpen(extra);
  if (extra.length > 0 || choice === '') {
    console.error(USAGE);
    return 2;
  }
  if (choice === undefined || choice === 'show') {
    const target = openTarget({
      named: null,
      forceBrowser: false,
      env: process.env,
      remembered: rememberedBrowser(DATA_DIR),
      desktop: installedDesktop(PLATFORM, homedir(), process.env),
      platform: PLATFORM,
    });
    const why = { named: '', env: ' (OPS_CONSOLE_BROWSER)', remembered: '', 'linux-env': ' ($BROWSER)', default: '' };
    console.log(
      target.kind === 'desktop'
        ? `the desktop app, ${target.app} (ops-console open --browser opens the default browser)`
        : `${target.browser ?? 'the default browser'}${why[target.why]}`,
    );
    return 0;
  }
  if (choice === 'default') {
    await rememberBrowser(DATA_DIR, null);
    console.log('ops-console open uses the desktop app when it is installed, else the default browser.');
    return 0;
  }
  await rememberBrowser(DATA_DIR, choice);
  console.log(`ops-console open uses ${choice}. ops-console browser default goes back.`);
  return 0;
}

/**
 * `browser setup [--yes]`: whether the Browser panel has a Chrome to run. On Linux with none, the package manager's
 * install command, printed first and run under sudo only with `--yes`.
 */
async function browserSetup(args: string[]): Promise<number> {
  const yes = args.includes('--yes');
  if (args.some((arg) => arg !== '--yes')) {
    console.error('Usage: ops-console browser setup [--yes]');
    return 2;
  }
  const found = findChrome(PLATFORM, process.env);
  if (found !== null) {
    console.log(`The Browser panel runs ${found}.`);
    return 0;
  }
  if (process.env.OPS_CONSOLE_CHROME_PATH !== undefined) {
    console.error(`OPS_CONSOLE_CHROME_PATH names ${process.env.OPS_CONSOLE_CHROME_PATH}, which is not there.`);
    return 1;
  }
  if (PLATFORM !== 'linux') {
    console.error(
      'No Google Chrome found. Install it from https://www.google.com/chrome/ and the Browser panel uses it.',
    );
    return 1;
  }
  const command = chromeInstallCommand((program) => onPath(program, PLATFORM, process.env) !== null);
  if (command === null) {
    console.error(
      "No Chrome or Chromium found, and no package manager this knows. Install Chromium with your system's.",
    );
    return 1;
  }
  console.log(`No Chrome or Chromium found. It installs with:\n  ${command.join(' ')}`);
  if (!yes) {
    console.log('Run ops-console browser setup --yes to run it.');
    return 1;
  }
  const result = spawnSync(command[0] as string, command.slice(1), { stdio: 'inherit' });
  if (result.status !== 0) return result.status ?? 1;
  const installed = findChrome(PLATFORM, process.env);
  console.log(installed ? `The Browser panel runs ${installed}.` : 'Installed, but no Chromium is on the PATH yet.');
  return installed ? 0 : 1;
}

/**
 * `browser open <url>`: in a Session's terminal, which names its process by OPS_CONSOLE_PROCESS_ID, the address opens in
 * that Session's Browser panel. Anywhere else it opens in this machine's browser.
 */
async function browserOpen(args: string[]): Promise<number> {
  const [url, ...extra] = args;
  if (url === undefined || extra.length > 0) {
    console.error('Usage: ops-console browser open <url>');
    return 2;
  }
  const processId = process.env.OPS_CONSOLE_PROCESS_ID;
  if (processId) {
    const running = await runningDaemon(BUSY_MS);
    if (!running) {
      console.error('The daemon is not running. Run `ops-console start`.');
      return 1;
    }
    const answer = await call(running, 'POST', `/processes/${encodeURIComponent(processId)}/open-url`, null, { url });
    if (!answer.ok) {
      console.error(`Ops Console could not open ${url}: ${plain(answer.message)}`);
      return 1;
    }
    console.log(`Opened ${url} in the Session's Browser panel.`);
    return 0;
  }
  if (PLATFORM === 'win32') {
    return spawnSync('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'inherit' }).status ?? 1;
  }
  const code = spawnSync(PLATFORM === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: OPENER_OUTPUT }).status ?? 1;
  if (code !== 0) console.error(`The browser did not open ${url}.`);
  return code;
}

/** The version the installed command belongs to. */
function installedVersion(): string {
  const file = path.join(VERSION_ROOT, 'VERSION');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : 'dev';
}

/** The version `current` points at now. */
function currentVersion(): string | null {
  try {
    return readFileSync(path.join(INSTALL_DIR, 'current', 'VERSION'), 'utf8').trim();
  } catch {
    return null;
  }
}

const UPDATE_SWITCHES = new Set(['--allow-downgrade', '--yes', '-y']);

/** How long a new version gets to answer: OPS_CONSOLE_UPDATE_GUARD_MS, for tests, else 10 minutes. */
const GUARD_MS = z.coerce
  .number()
  .int()
  .positive()
  .default(UPDATE_GUARD_MS)
  .parse(process.env.OPS_CONSOLE_UPDATE_GUARD_MS);

const folders = () => ({ dataDir: DATA_DIR, installDir: INSTALL_DIR, platform: PLATFORM });

/**
 * `update [<version>] [--channel stable|nightly] [--allow-downgrade] [--yes]`, as t3code's `t3 update`: the newest
 * release of the installed version's track, another track's, or the version named. An older version needs
 * `--allow-downgrade` and must read this database. The Managed policy may turn updates off, keep the machine on Stable
 * or name a mirror. A running daemon restarts on the new version once the operator says so (`--yes`, or yes at the
 * prompt), after a copy of its database; one that does not answer on it goes back to this version and the copy.
 */
async function update(): Promise<number> {
  const args = process.argv.slice(3);
  let channelFlag: string | null = null;
  let version: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--channel') channelFlag = args[++i] ?? '';
    else if (arg.startsWith('--channel=')) channelFlag = arg.slice('--channel='.length);
    else if (UPDATE_SWITCHES.has(arg)) continue;
    else if (!arg.startsWith('-') && version === null) version = arg.replace(/^v/, '');
    else {
      console.error(USAGE);
      return 2;
    }
  }
  const allowDowngrade = args.includes('--allow-downgrade');
  const yes = args.includes('--yes') || args.includes('-y');
  if (channelFlag !== null && channelFlag !== ReleaseChannel.Stable && channelFlag !== ReleaseChannel.Nightly) {
    console.error('--channel takes stable or nightly.');
    return 2;
  }
  if (version !== null && !exactVersionSchema.safeParse(version).success) {
    console.error(`'${version}' is not an exact ops-console version.`);
    return 2;
  }
  const policy = readUpdatePolicy();
  if (policy.mode === UpdateMode.Off) {
    console.error(policy.message ?? 'Updates are turned off on this machine.');
    return 1;
  }
  const installed = installedVersion();
  const before = await runningDaemon(BUSY_MS);
  const newestInstalled = before && compareVersions(before.version, installed) > 0 ? before.version : installed;
  const channel =
    (channelFlag as ReleaseChannel | null) ?? (version ? channelOfVersion(version) : channelOfVersion(installed));
  if ((channel === ReleaseChannel.Nightly || (version !== null && isNightlyVersion(version))) && !policy.allowNightly) {
    console.error(
      policy.organization
        ? managedNightlyDeniedMessage(policy.organization)
        : (policy.message ?? 'Nightly updates are turned off on this machine.'),
    );
    return 1;
  }
  // OPS_CONSOLE_RELEASE_URL names a release folder, whose version shows only once it is installed.
  const releaseFolder = process.env.OPS_CONSOLE_RELEASE_URL?.trim() || null;
  let target = version;
  if (target === null && releaseFolder === null) {
    try {
      target = await newestVersion(channel, policy);
    } catch (error) {
      console.error(`Could not find the newest ${channel} release: ${(error as Error).message}`);
      return 1;
    }
  }
  if (target !== null) {
    const order = compareVersions(target, newestInstalled);
    if (order === 0) {
      console.log(`ops-console is already on ${target} (${channel}).`);
      return 0;
    }
    if (order < 0 && !allowDowngrade) {
      console.error(downgradeRefused(target, newestInstalled));
      return 1;
    }
  }
  // PSModulePath goes for Windows PowerShell's sake, and means nothing to sh.
  const env = powershellEnv();
  delete env.OPS_CONSOLE_VERSION;
  delete env.OPS_CONSOLE_CHANNEL;
  if (target !== null) env.OPS_CONSOLE_VERSION = target;
  if (releaseFolder === null && policy.feedUrl && target !== null) {
    env.OPS_CONSOLE_RELEASE_URL = feedReleaseFolder(policy.feedUrl, target);
  }
  // An update installs the console alone: it neither opens it nor offers the Desktop app, which updates itself.
  env.OPS_CONSOLE_NO_OPEN = '1';
  env.OPS_CONSOLE_NO_DESKTOP = '1';
  const [command, ...installArgs] =
    PLATFORM === 'win32'
      ? ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(VERSION_ROOT, 'install.ps1')]
      : ['sh', path.join(VERSION_ROOT, 'install.sh')];
  const ran = spawnSync(command ?? '', installArgs, { stdio: 'inherit', env });
  if (ran.status !== 0) return ran.status ?? 1;
  const now = currentVersion() ?? target ?? installed;
  if (compareVersions(now, newestInstalled) < 0) {
    // What a release folder held may turn out older; and an older version must read this database.
    const refusal = !allowDowngrade
      ? downgradeRefused(now, newestInstalled)
      : !(await readsDatabase(folders(), now))
        ? schemaRefused(now)
        : null;
    if (refusal !== null) {
      await pointCurrent(folders(), installed);
      console.error(refusal);
      return 1;
    }
  }
  if (!before || before.version === now) return 0;
  if (!yes) {
    console.log(
      'Restarting the daemon stops the agent runs going; they carry on after it unless Carry on runs after a restart is off.',
    );
    if (!hasTerminal() || !(await confirm('Restart the daemon on the new version now?', true))) {
      console.log(
        `ops-console ${now} is installed; the daemon still runs ${before.version}. Restart it with ops-console update --yes, or ops-console stop and ops-console start.`,
      );
      return 0;
    }
  }
  let backupDir: string;
  try {
    await checkBackupSpace(folders());
    backupDir = await snapshotDatabase(folders(), before.version, now);
  } catch (error) {
    console.error(`${(error as Error).message} The daemon was not stopped.`);
    return 1;
  }
  const restarted = await manager.restart();
  if (!restarted.ok) {
    console.error(`${manager.loadFailure}: ${restarted.output}`);
    return 1;
  }
  const settled = await settleUpdate(
    { folders: folders(), manager, running: () => runningDaemon(), deadlineMs: GUARD_MS },
    { from: before.version, to: now, backupDir },
  );
  if (!settled.ok) {
    console.error(rolledBackMessage({ from: before.version, to: now, reason: settled.reason }));
    return 1;
  }
  const running = await runningDaemon();
  if (running) {
    console.log(`ops-console ${running.version} is running on http://127.0.0.1:${running.port} (pid ${running.pid}).`);
    if (restarted.notice) console.log(restarted.notice);
  }
  return 0;
}

/**
 * `__update-guard --from <v> --to <v> --backup <dir>`: the watcher a daemon starts before it restarts on an update, on
 * the old version's own files. It waits for the new version to answer; otherwise it brings the old one back with the
 * database copy.
 */
async function updateGuard(): Promise<number> {
  const args = process.argv.slice(3);
  const value = (flag: string) => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? '') : '');
  const [from, to, backupDir] = [value('--from'), value('--to'), value('--backup')];
  if (!from || !to || !backupDir) return 2;
  const settled = await settleUpdate(
    { folders: folders(), manager, running: () => runningDaemon(), deadlineMs: GUARD_MS },
    { from, to, backupDir },
  );
  return settled.ok ? 0 : 1;
}

async function confirm(question: string, yes: boolean): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await prompt.question(`${question} ${yes ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    return answer === '' ? yes : answer.startsWith('y');
  } finally {
    prompt.close();
  }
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
  data  ${DATA_DIR} (service.env included)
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

/** `admin on|off|status`: Administrator access (docs/specs/app-and-install.md). */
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
    running = await runningDaemonAnew(BUSY_MS);
    if (!running) {
      console.error('The daemon stopped, so your password was not sent. Run ops-console admin on to try again.');
      return 1;
    }
  }
  const answer = await adminCall(running, action === 'on' ? { on: true, password } : { on: false });
  if (!answer.ok) {
    console.error(
      answer.code === 'invalid_state' && action === 'on'
        ? 'sudo did not accept that password; nothing was stored.'
        : `Administrator access did not change: ${plain(answer.message)}`,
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
    const logged = await logSize();
    const result = await taskScheduler.setAdmin(on);
    if (!result.ok) {
      console.error(result.refused ? result.output : `${taskScheduler.loadFailure}: ${result.output}`);
      return 1;
    }
    const code = await answered(logged, before?.pid);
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
    console.error(`Could not read Administrator access: ${plain(answer.message)}`);
    return 1;
  }
  const state = stateOf(answer.state);
  const problem = answer.state.problem ? `\nproblem    ${plain(answer.state.problem)}` : '';
  console.log(`${STATE_LINES[state]}\nmechanism  ${mechanismName(answer.state)}${problem}`);
  return state === 'on' ? 0 : state === 'off' ? 3 : 4;
}

/** Runs a command against the running daemon. */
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

/** A work command against the running daemon: stdin, this folder, and opening the console at a page. */
function withWork(
  run: (runtime: Runtime, args: string[], context: WorkContext) => Promise<number>,
): () => Promise<number> {
  return withDaemon((runtime, args) =>
    run(runtime, args, {
      readStdin,
      cwd: process.cwd(),
      dataDir: DATA_DIR,
      openPage: (page) => openOn(runtime, [], page),
    }),
  );
}

function version(): number {
  console.log(installedVersion());
  return 0;
}

const commands: Record<string, () => Promise<number> | number> = {
  start,
  stop,
  serve: () =>
    serve(process.argv.slice(3), {
      spec: daemonSpec(),
      running: () => runningDaemon(),
      out: (text) => console.log(text),
      err: (text) => console.error(text),
    }),
  status,
  doctor,
  open,
  logs,
  update,
  browser,
  '__update-guard': updateGuard,
  uninstall,
  admin,
  service,
  trace: () =>
    traceSummary(
      process.argv.slice(3),
      // The daemon reads its trace variables from `service.env` too.
      { ...process.env, ...serviceEnv.values },
      DATA_DIR,
      (text) => console.log(text),
      (text) => console.error(text),
    ),
  theme: withDaemon(theme),
  policy: () =>
    policyCommand(process.argv.slice(3), {
      installed: () => readManagedPolicy(policyIo()),
      daemon: () => runningDaemon(BUSY_MS),
      log: (text) => console.log(text),
      error: (text) => console.error(text),
    }),
  session: withWork(session),
  repo: withWork(repo),
  usage: withDaemon(usage),
  feedback: withDaemon((running, args) =>
    feedback(
      running,
      args,
      (text) => console.log(text),
      (text) => console.error(text),
    ),
  ),
  triage: withDaemon((running, args) =>
    triage(
      running,
      args,
      (text) => console.log(text),
      (text) => console.error(text),
    ),
  ),
  '--version': version,
};

const command = commands[process.argv[2] ?? ''];
if (command) {
  try {
    process.exitCode = await command();
  } catch (error) {
    if (!(error instanceof UnprovenDaemon)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
