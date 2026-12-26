import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { daemonOf } from './daemon';
import { type DaemonSpec, daemonSpec } from './daemon-spec';
import { SERVICE_FILE, SERVICE_NAME } from './paths';
import { powershellEnv } from './powershell';
import type { ServiceDiagnosis, ServiceManager, ServiceResult } from './service';

const xmlEscape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** A task cannot set environment variables, so this script does, then runs the daemon with its output in the log. */
export function daemonCmd(spec: DaemonSpec): string {
  // In a batch file `%` starts a variable; `%%` is a literal one. Paths are UTF-8, read after the code page switch.
  const batch = (text: string) => text.replaceAll('%', '%%');
  const env = Object.entries(spec.env).map(([name, value]) => `set "${name}=${batch(value)}"`);
  const command = [spec.program, ...spec.args].map((word) => `"${batch(word)}"`).join(' ');
  return [
    '@echo off',
    'chcp 65001 >nul',
    ...env,
    `cd /d "${batch(spec.workingDir)}"`,
    `${command} >> "${batch(spec.logFile)}" 2>&1`,
    '',
  ].join('\r\n');
}

/**
 * Runs `daemon.cmd` with no window, and again a second after it stops, the way launchd's KeepAlive does, unless the
 * daemon stopped because `ops-console stop` asked it to.
 */
export function daemonVbs(cmdFile: string, stopFile: string): string {
  const quote = (text: string) => text.replaceAll('"', '""');
  return [
    'Set shell = CreateObject("WScript.Shell")',
    'Set files = CreateObject("Scripting.FileSystemObject")',
    'Do',
    // The daemon writes this file when `ops-console stop` asks it to end; `start` removes it.
    `  If Not files.FileExists("${quote(stopFile)}") Then shell.Run """${quote(cmdFile)}""", 0, True`,
    '  WScript.Sleep 1000',
    'Loop',
    '',
  ].join('\r\n');
}

/**
 * The task: at this user's logon, hidden, with no time limit, restarted if `wscript` itself fails. `elevated` runs it with
 * highest privileges, which is Administrator access on Windows.
 */
export function taskXml(user: string, vbsFile: string, workingDir: string, elevated = false): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Ops Console</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xmlEscape(user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlEscape(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>${elevated ? 'HighestAvailable' : 'LeastPrivilege'}</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>wscript.exe</Command>
      <Arguments>//B //NoLogo "${xmlEscape(vbsFile)}"</Arguments>
      <WorkingDirectory>${xmlEscape(workingDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/** UTF-16 with a byte-order mark: what `schtasks /xml` and `wscript` read whatever the user's code page. */
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

function schtasks(...args: string[]): ServiceResult {
  const result = spawnSync('schtasks', args, { encoding: 'utf8', windowsHide: true });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

/** Finds every Node running this install's daemon script; `$daemon` holds the script's path. */
const DAEMON_PROCESSES =
  'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | ' +
  'Where-Object { $_.CommandLine -and $_.CommandLine.Contains($daemon) } | ' +
  'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';

/**
 * Ending the task ends `wscript`; the daemon under it may outlive it. Every Node running this install's daemon script
 * is ended. The script reads the path from the environment, so no path is parsed as PowerShell.
 */
function endDaemon(spec: DaemonSpec): void {
  spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', `$daemon = $env:OPS_CONSOLE_DAEMON; ${DAEMON_PROCESSES}`],
    {
      env: powershellEnv({ OPS_CONSOLE_DAEMON: spec.args[0] ?? '' }),
      stdio: 'ignore',
      windowsHide: true,
    },
  );
}

/** One step of a change to the task: a `schtasks` call, or ending the daemon. `must` steps decide the result. */
export type TaskStep = { schtasks: string[]; must?: boolean } | { endDaemon: string };
/** Runs steps as administrator after one UAC prompt. `refused` when the operator, or Windows, said no. */
export type Elevate = (steps: TaskStep[]) => { ok: boolean; refused: boolean; output: string };

const psQuote = (text: string) => `'${text.replaceAll("'", "''")}'`;
/** Windows refuses an elevation the operator cancels with ERROR_CANCELLED. */
const CANCELLED = 1223;

/**
 * UAC: a hidden Windows PowerShell started with `-Verb RunAs` runs the steps. The steps travel as an encoded command, so
 * nothing in them is parsed by a shell; paths in them are quoted as PowerShell literals.
 */
export const uacElevate: Elevate = (steps) => {
  const lines = [
    // An elevated PowerShell may inherit pwsh's module path; Windows PowerShell's own is set back for Get-CimInstance.
    '$env:PSModulePath = "$env:ProgramFiles\\WindowsPowerShell\\Modules;$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\Modules"',
    '$code = 0',
    ...steps.map((step) =>
      'schtasks' in step
        ? `& schtasks.exe ${step.schtasks.map(psQuote).join(' ')} | Out-Null${step.must ? '; if ($LASTEXITCODE -ne 0) { $code = $LASTEXITCODE }' : ''}`
        : `$daemon = ${psQuote(step.endDaemon)}; ${DAEMON_PROCESSES}`,
    ),
    'exit $code',
  ];
  const encoded = Buffer.from(lines.join('\n'), 'utf16le').toString('base64');
  const outer =
    "try { $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden " +
    `-ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'; exit $p.ExitCode } ` +
    `catch { [Console]::Error.WriteLine($_.Exception.Message); exit ${CANCELLED} }`;
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', outer], {
    encoding: 'utf8',
    env: powershellEnv(),
    windowsHide: true,
  });
  return {
    ok: result.status === 0,
    refused: result.status === CANCELLED,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
  };
};

/** How long a daemon asked to stop gets to end before the CLI ends it as administrator. */
const STOP_TIMEOUT_MS = 25_000;

/**
 * Asks the daemon to stop itself (`POST /api/daemon/stop`, which writes `stop-requested` in its data folder first) and
 * waits until it no longer answers. A daemon running elevated stops this way with no UAC prompt. `false` when no daemon
 * answered the request or none is proven to run, or when one did and has not ended in time.
 */
export async function requestStop(dataDir: string, timeoutMs = STOP_TIMEOUT_MS): Promise<boolean> {
  const runtime = await daemonOf(dataDir).catch(() => null);
  if (runtime === null) return false;
  const url = (route: string) => `http://127.0.0.1:${runtime.port}/api/${route}`;
  try {
    const asked = await fetch(url('daemon/stop'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!asked.ok) return false;
  } catch {
    return false;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      // Any answer means it still runs. No token: once it has ended, another program may answer on its port.
      await fetch(url('health'), { signal: AbortSignal.timeout(1000) });
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

function taskUser(): string {
  const name = process.env.USERNAME ?? userInfo().username;
  return process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${name}` : name;
}

/** The scheduled task, with Administrator access turned on and off through UAC. */
export type TaskScheduler = ServiceManager & {
  /** Whether the registered task runs with highest privileges. */
  elevated(): boolean;
  /** Registers the task again with or without highest privileges, after one UAC prompt, and starts it. */
  setAdmin(on: boolean): Promise<ServiceResult & { refused: boolean }>;
};

/**
 * The task for a `daemon.cmd` at `serviceFile`, with `daemon.vbs` beside it, running `spec()`. The CLI's own is
 * `taskScheduler`, on this install's folders.
 *
 * An elevated task's daemon is out of a normal user's reach: only an administrator can end it, change the task or
 * register it again. Changes to it go through `elevate`, so `stop`, `update` and `uninstall` ask UAC once each, and a
 * start that only enables and runs it asks only when Windows refuses. Its RunLevel is never changed by a restart.
 */
export function taskSchedulerFor(
  serviceFile: string,
  spec: () => DaemonSpec,
  elevate: Elevate = uacElevate,
): TaskScheduler {
  const folder = path.dirname(serviceFile);
  const vbsFile = path.join(folder, 'daemon.vbs');
  const xmlFile = path.join(folder, 'task.xml');
  const task = (...args: string[]) => [...args.slice(0, 1), '/tn', SERVICE_NAME, ...args.slice(1)];
  /** Disabled first, so neither logon nor restart-on-failure starts it while it ends. */
  const stopSteps = (): TaskStep[] => [
    { schtasks: task('/change', '/disable') },
    { schtasks: task('/end') },
    { endDaemon: spec().args[0] ?? '' },
  ];
  const startSteps: TaskStep[] = [
    { schtasks: task('/change', '/enable'), must: true },
    { schtasks: task('/run'), must: true },
  ];

  const elevated = (): boolean => {
    const query = schtasks('/query', '/tn', SERVICE_NAME, '/xml');
    return query.ok && query.output.includes('<RunLevel>HighestAvailable</RunLevel>');
  };

  /** Runs steps as this user; `ok` when every `must` step succeeded. */
  const asUser = (steps: TaskStep[]): ServiceResult => {
    const outputs: string[] = [];
    let ok = true;
    for (const step of steps) {
      if ('endDaemon' in step) {
        endDaemon(spec());
        continue;
      }
      const result = schtasks(...step.schtasks);
      if (step.must && !result.ok) {
        ok = false;
        outputs.push(result.output);
      }
    }
    return { ok, output: outputs.join('\n') };
  };

  const asAdmin = (steps: TaskStep[]): ServiceResult & { refused: boolean } => {
    const result = elevate(steps);
    return result.refused ? { ...result, output: 'Windows did not allow administrator access (UAC refused)' } : result;
  };

  /** Writes the wrappers and the task's XML, which `/create` reads. */
  const writeFiles = async (admin: boolean) => {
    const daemon = spec();
    await mkdir(folder, { recursive: true });
    await mkdir(path.dirname(daemon.logFile), { recursive: true });
    await writeFile(serviceFile, daemonCmd(daemon));
    await writeFile(vbsFile, utf16(daemonVbs(serviceFile, stopFile())));
    await writeFile(xmlFile, utf16(taskXml(taskUser(), vbsFile, daemon.workingDir, admin)));
  };
  const createSteps: TaskStep[] = [
    { schtasks: ['/create', '/tn', SERVICE_NAME, '/xml', xmlFile, '/f'], must: true },
    { schtasks: task('/run'), must: true },
  ];

  const dataDir = () => spec().env.OPS_CONSOLE_DATA_DIR ?? folder;
  const stopFile = () => path.join(dataDir(), 'stop-requested');
  /** A start runs the daemon again: the loop in daemon.vbs waits while this file is there. */
  const clearStop = () => rm(stopFile(), { force: true });

  /**
   * The daemon is asked to stop itself first, which needs no administrator even when it runs elevated. Only a daemon
   * that does not answer, or does not end, is ended by force: as this user, or for an elevated task after one UAC prompt.
   */
  const unload = async (): Promise<void> => {
    if (await requestStop(dataDir())) {
      // Kept down at the next logon too; an elevated task may refuse this user, and the stop file then holds it.
      asUser([{ schtasks: task('/change', '/disable') }, { schtasks: task('/end') }]);
      return;
    }
    if (elevated()) asAdmin(stopSteps());
    else asUser(stopSteps());
  };

  const load = async (): Promise<ServiceResult> => {
    await clearStop();
    if (elevated()) {
      // Registered elevated: started again as it is, never registered again, so its RunLevel stays.
      await writeFiles(true);
      await rm(xmlFile, { force: true });
      asUser([{ schtasks: task('/end') }]);
      const started = asUser(startSteps);
      return started.ok ? started : asAdmin([...stopSteps(), ...startSteps]);
    }
    await unload();
    await clearStop();
    await writeFiles(false);
    const created = asUser(createSteps);
    await rm(xmlFile, { force: true });
    return created;
  };

  return {
    loadFailure: `schtasks could not register the ${SERVICE_NAME} task`,
    load,
    async restart() {
      if (!elevated()) return load();
      await writeFiles(true);
      await rm(xmlFile, { force: true });
      if (await requestStop(dataDir())) {
        await clearStop();
        const started = asUser([{ schtasks: task('/run'), must: true }]);
        if (started.ok) return started;
      }
      await clearStop();
      return asAdmin([...stopSteps(), ...startSteps]);
    },
    unload,
    elevated,
    async setAdmin(on) {
      // The stop runs with the rest as administrator: an elevated daemon only ends that way, and a refused prompt then
      // leaves the console running as it was.
      await writeFiles(on);
      await clearStop();
      const result = asAdmin([...stopSteps(), ...createSteps]);
      await rm(xmlFile, { force: true });
      return result;
    },
    async remove() {
      const steps = [...stopSteps(), { schtasks: ['/delete', '/tn', SERVICE_NAME, '/f'], must: true }];
      const stopped = await requestStop(dataDir());
      // A task this user may delete goes without a prompt; one only an administrator may change goes through UAC.
      const removed = asUser(stopped ? steps.filter((step) => !('endDaemon' in step)) : steps);
      if (!removed.ok) asAdmin(steps);
      await rm(serviceFile, { force: true });
      await rm(vbsFile, { force: true });
      await clearStop();
    },
    async diagnose(): Promise<ServiceDiagnosis> {
      const of = (state: ServiceDiagnosis['state'], detail: string): ServiceDiagnosis => ({
        manager: 'task-scheduler',
        state,
        detail,
      });
      const query = schtasks('/query', '/tn', SERVICE_NAME, '/fo', 'csv', '/nh');
      if (!query.ok) return of('not-installed', `no scheduled task ${SERVICE_NAME}; run ops-console start`);
      const written = await readFile(serviceFile, 'utf8').catch(() => null);
      if (written !== daemonCmd(spec()))
        return of('restart-pending', `${serviceFile} is from another version; run ops-console start`);
      // The CSV's last column is the task's status: Ready, Running or Disabled.
      const status = /"([^"]*)"\s*$/.exec(query.output)?.[1] ?? '';
      if (status === 'Disabled')
        return of('service-disabled', `the ${SERVICE_NAME} task is disabled; run ops-console start`);
      if (status !== 'Running')
        return of('service-stopped', `the ${SERVICE_NAME} task is not running; run ops-console start`);
      return of('ok', `the ${SERVICE_NAME} task is running`);
    },
  };
}

/** Windows' service manager: a Task Scheduler task at logon. */
export const taskScheduler: TaskScheduler = taskSchedulerFor(SERVICE_FILE, daemonSpec);
