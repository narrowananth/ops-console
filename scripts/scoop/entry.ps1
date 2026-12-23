# The ops-console command Scoop installs. It installs the manifest's version of the app into
# %LOCALAPPDATA%\ops-console, then runs the installed command: the Windows twin of the Brew entry command (ADR 0008).
# The release folder beside it holds what Scoop downloaded and checked: the zip, its checksum line and install.ps1.
$ErrorActionPreference = 'Stop'
$release = Join-Path $PSScriptRoot 'release'
$scoopVersion = [IO.File]::ReadAllText((Join-Path $release 'VERSION')).Trim()
$installDir = Join-Path $env:LOCALAPPDATA 'ops-console'
$installedCli = Join-Path $installDir 'current\bin\ops-console.cmd'
$versionFile = Join-Path $installDir 'current\VERSION'
$installed = if (Test-Path -LiteralPath $versionFile) { [IO.File]::ReadAllText($versionFile).Trim() } else { '' }
$command = if ($args.Count -gt 0) { [string]$args[0] } else { '' }

function Say([string]$message) { [Console]::Error.WriteLine("ops-console: $message") }

if (-not $installed -and $command -eq 'uninstall') {
  Say 'ops-console is not installed; nothing to remove'
  exit 0
}

# update and uninstall act on the installed app as it is, so an older app is not first upgraded to Scoop's.
$check = -not ($installed -and $command -in 'update', 'uninstall')
if ($check -and (-not $installed -or [version]$scoopVersion -gt [version]$installed)) {
  $running = $false
  if ($installed) {
    & $installedCli status *> $null
    $running = $LASTEXITCODE -eq 0
  }
  Say "installing $scoopVersion"
  $env:OPS_CONSOLE_RELEASE_URL = ([Uri]$release).AbsoluteUri
  $env:OPS_CONSOLE_NO_LINK = '1'
  # The release folder holds no Desktop app (Scoop has its own manifest), and the command typed says whether to open.
  $env:OPS_CONSOLE_NO_DESKTOP = '1'
  $env:OPS_CONSOLE_NO_OPEN = '1'
  # Windows PowerShell started from pwsh would inherit pwsh's module path and load none of its own modules.
  $modulePath = $env:PSModulePath
  Remove-Item Env:PSModulePath -ErrorAction SilentlyContinue
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $release 'install.ps1')
  $code = $LASTEXITCODE
  $env:PSModulePath = $modulePath
  if ($code -ne 0) { exit $code }
  if ($running) {
    # The new version's CLI: start on a running daemon only reports it.
    & $installedCli stop
    & $installedCli start
  }
}

# Scoop's shim puts this command on PATH; the app's own update makes no PATH entry that would shadow it.
$env:OPS_CONSOLE_NO_LINK = '1'
& $installedCli @args
exit $LASTEXITCODE
