import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { type DaemonSpec, daemonSpec } from './daemon-spec';
import { SERVICE_FILE, SERVICE_NAME } from './paths';
import { powershellEnv } from './powershell';
import type { ServiceManager, ServiceResult } from './service';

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

/** Runs `daemon.cmd` with no window, and again a second after it stops, the way launchd's KeepAlive does. */
export function daemonVbs(cmdFile: string): string {
  const command = `"${cmdFile}"`.replaceAll('"', '""');
  return [
    'Set shell = CreateObject("WScript.Shell")',
    'Do',
    `  shell.Run "${command}", 0, True`,
    '  WScript.Sleep 1000',
    'Loop',
    '',
  ].join('\r\n');
}

/** The task: at this user's logon, hidden, with no time limit, restarted if `wscript` itself fails. */
export function taskXml(user: string, vbsFile: string, workingDir: string): string {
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
      <RunLevel>LeastPrivilege</RunLevel>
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

/**
 * Ending the task ends `wscript`; the daemon under it may outlive it. Every Node running this install's daemon script
 * is ended. The script reads the path from the environment, so no path is parsed as PowerShell.
 */
function endDaemon(spec: DaemonSpec): void {
  const script =
    'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | ' +
    'Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:OPS_CONSOLE_DAEMON) } | ' +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: powershellEnv({ OPS_CONSOLE_DAEMON: spec.args[0] ?? '' }),
    stdio: 'ignore',
    windowsHide: true,
  });
}

function taskUser(): string {
  const name = process.env.USERNAME ?? userInfo().username;
  return process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${name}` : name;
}

/**
 * The task for a `daemon.cmd` at `serviceFile`, with `daemon.vbs` beside it, running `spec()`. The CLI's own is
 * `taskScheduler`, on this install's folders.
 */
export function taskSchedulerFor(serviceFile: string, spec: () => DaemonSpec): ServiceManager {
  const folder = path.dirname(serviceFile);
  const vbsFile = path.join(folder, 'daemon.vbs');
  const xmlFile = path.join(folder, 'task.xml');

  /** Disabled first, so neither logon nor restart-on-failure starts it while it ends. */
  const unload = async (): Promise<void> => {
    schtasks('/change', '/tn', SERVICE_NAME, '/disable');
    schtasks('/end', '/tn', SERVICE_NAME);
    endDaemon(spec());
  };

  const load = async (): Promise<ServiceResult> => {
    const daemon = spec();
    await unload();
    await mkdir(folder, { recursive: true });
    await mkdir(path.dirname(daemon.logFile), { recursive: true });
    await writeFile(serviceFile, daemonCmd(daemon));
    await writeFile(vbsFile, utf16(daemonVbs(serviceFile)));
    await writeFile(xmlFile, utf16(taskXml(taskUser(), vbsFile, daemon.workingDir)));
    const created = schtasks('/create', '/tn', SERVICE_NAME, '/xml', xmlFile, '/f');
    await rm(xmlFile, { force: true });
    if (!created.ok) return created;
    return schtasks('/run', '/tn', SERVICE_NAME);
  };

  return {
    loadFailure: `schtasks could not register the ${SERVICE_NAME} task`,
    load,
    restart: load,
    unload,
    async remove() {
      await unload();
      schtasks('/delete', '/tn', SERVICE_NAME, '/f');
      await rm(serviceFile, { force: true });
      await rm(vbsFile, { force: true });
    },
  };
}

/** Windows' service manager: a Task Scheduler task at logon. */
export const taskScheduler: ServiceManager = taskSchedulerFor(SERVICE_FILE, daemonSpec);
