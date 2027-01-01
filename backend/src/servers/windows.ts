import { UpdateAction } from '@ops-console/shared';

const encoded = (script: string): string => Buffer.from(script, 'utf16le').toString('base64');

/** Reads the script from stdin: a command line on Windows holds 8,191 characters. */
const BOOTSTRAP = `$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
& ([scriptblock]::Create(($input | Out-String)))`;

/** What `ssh` runs on a Windows Server for a script of ours, whatever its login shell is. The scripts are ASCII. */
export const POWERSHELL = `powershell -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ${encoded(BOOTSTRAP)}`;

const WAITING = `function Waiting([bool]$online) {
  $searcher = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
  $searcher.Online = $online
  $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'").Updates
}`;

const RESTART_NEEDED = `function RestartNeeded {
  $keys = 'Component Based Servicing\\RebootPending', 'WindowsUpdate\\Auto Update\\RebootRequired'
  $set = $keys | Where-Object { Test-Path "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\$_" }
  if ($set) { 'yes' } else { 'no' }
}`;

/**
 * The overview of a Windows Server, in the parts of the POSIX script and in their shapes, so one reader takes both. A
 * part that fails is left out.
 */
const OVERVIEW = `$ErrorActionPreference = 'Stop'
function Part($name, $read) { try { $lines = @(& $read); "@@$name"; $lines } catch { } }
function Cards {
  "$([Diagnostics.Stopwatch]::GetTimestamp() / [Diagnostics.Stopwatch]::Frequency) 0"
  $n = 0
  Get-NetAdapter -Physical | Get-NetAdapterStatistics | ForEach-Object { $n++; "card\${n}: $($_.ReceivedBytes) 0 0 0 0 0 0 0 $($_.SentBytes)" }
}
function Spent { $spent = @{}; Get-Process | ForEach-Object { if ($_.CPU -ne $null) { $spent[$_.Id] = $_.CPU } }; $spent }
'@@begin'
'@@platform'
'windows'
$os = try { Get-CimInstance Win32_OperatingSystem } catch { $null }
'@@system'
if ($os) { $os.Caption } else { [Environment]::OSVersion.VersionString }
$cpus = [Environment]::ProcessorCount
Part 'cpus' { $cpus }
if ($os) {
  Part 'uptime' { [int64]((Get-Date) - $os.LastBootUpTime).TotalSeconds }
  Part 'memory' {
    "MemTotal: $($os.TotalVisibleMemorySize) kB"
    "MemAvailable: $($os.FreePhysicalMemory) kB"
    $file = Get-CimInstance Win32_PageFileUsage | Measure-Object AllocatedBaseSize, CurrentUsage -Sum
    if ($file) { "SwapTotal: $(1024 * $file[0].Sum) kB"; "SwapFree: $(1024 * ($file[0].Sum - $file[1].Sum)) kB" }
  }
}
$cards = try { @(Cards) } catch { @() }
$before = Spent
$clock = [Diagnostics.Stopwatch]::StartNew()
Part 'idle' { "$(100 - (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average)% idle" }
if ($clock.ElapsedMilliseconds -lt 1000) { Start-Sleep -Milliseconds (1000 - $clock.ElapsedMilliseconds) }
Part 'programs' {
  $share = 100 / ($clock.Elapsed.TotalSeconds * $cpus)
  $programs = Get-Process | Where-Object { $_.Id -ne 0 } | Group-Object ProcessName | ForEach-Object {
    $cpu = 0; $memory = 0
    foreach ($one in $_.Group) {
      $memory += $one.WorkingSet64
      if ($before.ContainsKey($one.Id) -and $one.CPU -ne $null) { $cpu += $one.CPU - $before[$one.Id] }
    }
    New-Object psobject -Property @{ Name = $_.Name; Count = $_.Count; Cpu = [Math]::Round([Math]::Max(0, $cpu * $share), 1); Memory = $memory }
  }
  $top = @($programs | Sort-Object Cpu -Descending | Select-Object -First 6) + @($programs | Sort-Object Memory -Descending | Select-Object -First 6)
  $top | ForEach-Object { ($_.Name, $_.Count, $_.Cpu, $_.Memory) -join "\`t" }
}
Part 'network' { $cards; Cards }
Part 'disks' {
  'Filesystem 1024-blocks Used Available Capacity Mounted'
  Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.Size } | ForEach-Object {
    $size = [int64]($_.Size / 1024); $free = [int64]($_.FreeSpace / 1024)
    "$($_.DeviceID) $size $($size - $free) $free 0% $($_.DeviceID)"
  }
}
Part 'restart' { RestartNeeded }
if ($count) { Part 'manager' { 'Windows Update' }; Part 'waiting' { Waiting $false | ForEach-Object { $_.Title } } }
'@@end'
`;

/** A number with a decimal comma is not one to the reader. */
const INVARIANT = '[Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::InvariantCulture';

export const windowsOverview = (countUpdates: boolean): string =>
  `${INVARIANT}\n$count = $${countUpdates}\n${WAITING}\n${RESTART_NEEDED}\n${OVERVIEW}`;

const FOLDER = '$folder = "$env:ProgramData\\ops-console"';
const TASK = 'ops-console-updates';
const NOW = '[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()';
const TASK_RUNS = `function TaskRuns { try { (Get-ScheduledTask -TaskName ${TASK} -ErrorAction Stop).State -in 'Running', 'Queued' } catch { $false } }`;

const READ = `'@@begin'
if ($list) {
  '@@manager'
  'Windows Update'
  try { $titles = @(Waiting $false | ForEach-Object { $_.Title }); '@@waiting'; $titles } catch { }
  '@@restart'
  RestartNeeded
}
if (Test-Path "$folder\\updates.state") {
  '@@run'
  Get-Content "$folder\\updates.state"
  if (TaskRuns) { 'running=yes' }
}
'@@end'
if (Test-Path "$folder\\updates.log") { Get-Content "$folder\\updates.log" -Encoding UTF8 -Tail 500 }
`;

export const windowsUpdates = (list: boolean): string =>
  `${FOLDER}\n$list = $${list}\n${WAITING}\n${RESTART_NEEDED}\n${TASK_RUNS}\n${READ}`;

/**
 * Downloads and installs one update after another, so the log tells how far it is. Result 2 is installed; one that
 * asks a person something is left out.
 */
const JOB = `function Say($text) { Add-Content "$folder\\updates.log" $text -Encoding UTF8 }
$code = 0
try {
  Say 'Looking for updates'
  $found = @(Waiting $true)
  Say "$($found.Count) found"
  if ($install) {
    $session = New-Object -ComObject Microsoft.Update.Session
    foreach ($update in $found) {
      if ($update.InstallationBehavior.CanRequestUserInput) { Say "Left out, since it asks questions: $($update.Title)"; continue }
      if (-not $update.EulaAccepted) { $update.AcceptEula() }
      $one = New-Object -ComObject Microsoft.Update.UpdateColl
      [void]$one.Add($update)
      Say "Downloading $($update.Title)"
      $downloader = $session.CreateUpdateDownloader(); $downloader.Updates = $one; [void]$downloader.Download()
      Say "Installing $($update.Title)"
      $installer = $session.CreateUpdateInstaller(); $installer.Updates = $one; $result = $installer.Install()
      if ($result.ResultCode -eq 2) { Say 'Installed' }
      else { $code = 1; Say ('Failed: 0x{0:X8}' -f $result.GetUpdateResult(0).HResult) }
      if ($result.RebootRequired) { Say 'It needs a restart' }
    }
  }
} catch { $code = 1; Say "$_" }
Add-Content "$folder\\updates.state" "code=$code", "ended=$(${NOW})"
`;

/** Windows Update refuses to install for a user who signed in over the network, so a task of the system does it. */
export function windowsStart(action: UpdateAction): string {
  const job = `${FOLDER}\n$install = $${action === UpdateAction.Install}\n${WAITING}\n${JOB}`;
  return `$ErrorActionPreference = 'Stop'
${FOLDER}
${TASK_RUNS}
try {
  if (-not (TaskRuns)) {
    [void](New-Item -ItemType Directory -Force $folder)
    $run = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -NonInteractive -EncodedCommand ${encoded(job)}'
    $limit = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromHours(6)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    [void](Register-ScheduledTask -TaskName ${TASK} -Action $run -Settings $limit -User SYSTEM -RunLevel Highest -Force)
    Set-Content "$folder\\updates.log" '' -Encoding UTF8
    Set-Content "$folder\\updates.state" 'action=${action}', "started=$(${NOW})"
    Start-ScheduledTask -TaskName ${TASK}
    $tries = 0
    while (-not (TaskRuns) -and -not (Select-String '^code=' "$folder\\updates.state" -Quiet) -and $tries++ -lt 20) { Start-Sleep -Milliseconds 250 }
  }
} catch { [Console]::Error.WriteLine("$_"); exit 1 }
`;
}

/** Whether the signed-in user is an administrator, which OpenSSH for Windows then makes the whole session. */
export const WINDOWS_ADMIN = `$me = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
if ($me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'yes' } else { 'no' }
`;

/** In 5 seconds, so the answer still arrives. Programs that are open are closed. */
export const WINDOWS_RESTART = 'shutdown.exe /r /t 5 | Out-String; exit $LASTEXITCODE';
