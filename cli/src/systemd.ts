import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type DaemonSpec, daemonSpec } from './daemon-spec';
import { PID_FILE, SERVICE_FILE, SERVICE_NAME } from './paths';
import { alive, exited, type ServiceDiagnosis, type ServiceManager, type ServiceResult } from './service';

const UNIT = `${SERVICE_NAME}.service`;
const SESSION_VARIABLES = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'];
/** The daemon ends itself 20 seconds into a stop; past this it is killed. */
const STOP_TIMEOUT_MS = 25_000;

/** `%` starts a specifier in every unit setting. */
const specifiers = (text: string) => text.replaceAll('%', '%%');
const quoted = (text: string) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/**
 * The user unit: the daemon on `current`, started at login and again whenever it stops. KillMode stays at its default,
 * so a stop ends everything the daemon started, headless Chrome and MCP servers among them. The browser and editors it
 * opens for the operator leave its cgroup through `systemd-run --user --scope` and outlive it.
 */
export function systemdUnit(spec: DaemonSpec): string {
  // ExecStart also expands `$NAME`; Environment does not.
  const exec = [spec.program, ...spec.args].map((word) => quoted(specifiers(word).replaceAll('$', '$$$$'))).join(' ');
  const env = Object.entries(spec.env)
    .map(([name, value]) => `Environment=${quoted(specifiers(`${name}=${value}`))}`)
    .join('\n');
  const log = specifiers(spec.logFile);
  return `[Unit]
Description=Ops Console

[Service]
ExecStart=${exec}
${env}
StandardOutput=append:${log}
StandardError=append:${log}
Restart=always
RestartSec=1

[Install]
WantedBy=default.target
`;
}

function systemctl(...args: string[]): ServiceResult {
  const result = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

/** A container, or WSL without systemd, has no user manager to talk to. */
const hasUserManager = () => systemctl('show-environment').ok;

async function load(): Promise<ServiceResult> {
  const spec = daemonSpec();
  await stopDetached(spec);
  // The operator's alone: the log holds what commands print, a secret included (ADR 0004).
  const logs = path.dirname(spec.logFile);
  await mkdir(logs, { recursive: true, mode: 0o700 });
  // A file system without modes keeps its own, and the daemon still starts.
  await chmod(logs, 0o700).catch(() => {});
  if (!hasUserManager()) return startDetached(spec);
  await mkdir(path.dirname(SERVICE_FILE), { recursive: true });
  await writeFile(SERVICE_FILE, systemdUnit(spec));
  // The user manager starts at login, often before the desktop: without these the daemon's folder dialog, opener and
  // Secret Service find no display and no session bus. Only what this shell has set is imported.
  const session = SESSION_VARIABLES.filter((name) => process.env[name]);
  const importSession = session.length > 0 ? [['import-environment', ...session]] : [];
  // `restart` starts a stopped unit and replaces a running one, so a wedged daemon does not survive a start.
  for (const args of [...importSession, ['daemon-reload'], ['enable', UNIT], ['restart', UNIT]]) {
    const result = systemctl(...args);
    if (!result.ok) return result;
  }
  return { ok: true, output: '' };
}

/** With no user manager: the daemon runs on its own, its pid in the data folder, until logout or `stop`. */
async function startDetached(spec: DaemonSpec): Promise<ServiceResult> {
  await mkdir(path.dirname(PID_FILE), { recursive: true, mode: 0o700 });
  const out = openSync(spec.logFile, 'a');
  const child = spawn(spec.program, spec.args, {
    cwd: spec.workingDir,
    env: { ...process.env, ...spec.env },
    detached: true,
    stdio: ['ignore', out, out],
  });
  closeSync(out);
  const started = await new Promise<Error | null>((resolve) => {
    child.once('spawn', () => resolve(null));
    child.once('error', resolve);
  });
  if (started || child.pid === undefined) return { ok: false, output: started?.message ?? 'no pid' };
  child.unref();
  await writeFile(PID_FILE, `${child.pid}\n`);
  return {
    ok: true,
    output: '',
    notice: 'No systemd user manager runs here: ops-console runs until you log out and will not start at login.',
  };
}

/**
 * Ends the daemon `startDetached` started. A pid file left from before a reboot may name another process by now, so
 * only a process running the daemon's own script is signalled.
 */
async function stopDetached(spec: DaemonSpec): Promise<void> {
  const pid = Number.parseInt(await readFile(PID_FILE, 'utf8').catch(() => ''), 10);
  if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
    const cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    if (cmdline.split('\0').includes(spec.args[0] ?? '')) {
      process.kill(pid, 'SIGTERM');
      if (!(await exited(pid, STOP_TIMEOUT_MS))) process.kill(pid, 'SIGKILL');
    }
  }
  await rm(PID_FILE, { force: true });
}

async function unload(): Promise<void> {
  if (hasUserManager()) {
    systemctl('stop', UNIT);
    systemctl('disable', UNIT);
  }
  await stopDetached(daemonSpec());
}

/**
 * The unit first: no user manager, no unit file, a unit from another version, not enabled, not running. Then lingering,
 * without which the unit stops at logout and does not start at boot.
 */
async function diagnose(): Promise<ServiceDiagnosis> {
  const of = (state: ServiceDiagnosis['state'], detail: string): ServiceDiagnosis => ({
    manager: 'systemd',
    state,
    detail,
  });
  if (!hasUserManager()) {
    return of(
      'user-manager-unavailable',
      'no systemd user manager: the daemon runs until logout and does not start at login. Run systemctl --user status in a login session to check',
    );
  }
  const written = await readFile(SERVICE_FILE, 'utf8').catch(() => null);
  if (written === null) return of('not-installed', `no unit at ${SERVICE_FILE}; run ops-console start`);
  if (written !== systemdUnit(daemonSpec()))
    return of('restart-pending', `${UNIT} is from another version; run ops-console start`);
  if (systemctl('is-enabled', UNIT).output !== 'enabled')
    return of('service-disabled', `${UNIT} is not enabled; run ops-console start`);
  if (!systemctl('is-active', UNIT).ok) {
    return of(
      'service-stopped',
      `${UNIT} is not running; check systemctl --user status ${UNIT}, then run ops-console start`,
    );
  }
  const user = process.env.USER ?? process.env.LOGNAME ?? '';
  const linger = spawnSync('loginctl', ['show-user', user, '--property=Linger'], { encoding: 'utf8' });
  const value = linger.status === 0 ? /^Linger=(yes|no)$/m.exec(linger.stdout ?? '')?.[1] : undefined;
  if (value === undefined) {
    return of(
      'linger-unavailable',
      'could not read lingering: check loginctl show-user "$(id -un)" --property=Linger and systemd-logind',
    );
  }
  if (value === 'no') {
    return of(
      'linger-disabled',
      'lingering is off, so the console stops at logout: run sudo loginctl enable-linger "$(id -un)"',
    );
  }
  return of('ok', `${UNIT} is enabled and running`);
}

/** Linux's service manager: the systemd user manager, or a detached daemon where none runs. */
export const systemd: ServiceManager = {
  loadFailure: `systemctl --user could not start ${SERVICE_FILE}`,
  load,
  restart: load,
  unload,
  async remove() {
    await unload();
    await rm(SERVICE_FILE, { force: true });
    if (hasUserManager()) systemctl('daemon-reload');
  },
  diagnose,
};
