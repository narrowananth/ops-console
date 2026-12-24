# Installs ops-console for the current user: irm <install url>/install.ps1 | iex
#
# OPS_CONSOLE_CHANNEL       stable (the default) or nightly: the track whose newest release installs
# OPS_CONSOLE_VERSION       install this version instead of the track's newest
# OPS_CONSOLE_RELEASE_URL   fetch the release files from this folder instead of GitHub
# OPS_CONSOLE_NO_LINK       add nothing to PATH and print no PATH hint
# OPS_CONSOLE_NO_ADMIN      turn Administrator access off (`ops-console admin off`); it stays off until `ops-console admin on`
# OPS_CONSOLE_DESKTOP       1 installs the desktop app too without asking; OPS_CONSOLE_NO_DESKTOP skips the question
# OPS_CONSOLE_NO_OPEN       leave the console closed after the first install
# OPS_CONSOLE_STALL_SECONDS try a download again once it stands still this long (30)
# OPS_CONSOLE_PROGRESS      show download progress outside a terminal too, as the desktop app does
#
# Administrator access is on unless turned off. An interactive first install starts the console, which asks UAC once;
# otherwise the first `ops-console start` asks. An interactive first install, not over SSH, also offers the desktop
# app and opens the console once it runs.
#
# Needs no administrator and writes only under %LOCALAPPDATA%. Runs on Windows PowerShell 5.1 and PowerShell 7.
# The work runs in a script block: `exit` in a script piped to iex would close the operator's window.
& {
  $ErrorActionPreference = 'Stop'
  # Invoke-WebRequest in Windows PowerShell draws progress so slowly that it slows the download itself.
  $ProgressPreference = 'SilentlyContinue'

  $repo = 'narrowananth/ops-console'
  $installDir = Join-Path $env:LOCALAPPDATA 'ops-console'
  $binDir = Join-Path $installDir 'bin'

  function Fail([string]$message) {
    throw "ops-console install: $message"
  }

  # The machine's own CPU. The system environment in the registry names it even to an x64 PowerShell that Windows on
  # ARM runs under emulation, where the process environment reads AMD64; .NET Framework's OSArchitecture can answer
  # nothing at all, so a blank answer never replaces one already read.
  $cpu = $env:PROCESSOR_ARCHITECTURE
  if ($env:PROCESSOR_ARCHITEW6432) { $cpu = $env:PROCESSOR_ARCHITEW6432 }
  try {
    $native = [string](Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' -Name PROCESSOR_ARCHITECTURE -ErrorAction Stop).PROCESSOR_ARCHITECTURE
    if ($native) { $cpu = $native }
  } catch {}
  try {
    $os = [string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
    if ($os) { $cpu = $os }
  } catch {}
  # The builds to take, best first. Windows 11 on ARM runs x64 programs, so an ARM64 machine falls back to the x64 build
  # when the release has no ARM64 one; Windows 10 on ARM cannot run them.
  switch (([string]$cpu).ToUpperInvariant()) {
    { $_ -in 'AMD64', 'X64' } { $arches = @('x64') }
    'ARM64' {
      $arches = if ([Environment]::OSVersion.Version.Build -ge 22000) { @('arm64', 'x64') } else { @('arm64') }
    }
    default { Fail "unsupported CPU '$cpu': ops-console runs on Windows x64 and ARM64" }
  }

  $channel = if ($env:OPS_CONSOLE_CHANNEL) { $env:OPS_CONSOLE_CHANNEL } else { 'stable' }
  if ($channel -notin 'stable', 'nightly') { Fail 'OPS_CONSOLE_CHANNEL must be stable or nightly' }

  # The newest nightly's tag, from the pointer the nightly job keeps (no API quota), else the API's release list.
  function Get-NewestNightly {
    $pattern = '^v?(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)$'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try {
      $pointer = Invoke-RestMethod -Uri "https://github.com/$repo/releases/download/update-feed/nightly.json" -UseBasicParsing
      if ($pointer.tag_name -match $pattern) { return $Matches[1] }
    } catch {}
    try {
      foreach ($release in Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=100" -UseBasicParsing) {
        if (-not $release.draft -and $release.tag_name -match $pattern) { return $Matches[1] }
      }
    } catch {}
    Fail 'could not find a nightly release; set OPS_CONSOLE_VERSION'
  }

  if ($env:OPS_CONSOLE_RELEASE_URL) {
    $base = $env:OPS_CONSOLE_RELEASE_URL.TrimEnd('/')
  } elseif ($env:OPS_CONSOLE_VERSION) {
    $base = "https://github.com/$repo/releases/download/v$($env:OPS_CONSOLE_VERSION)"
  } elseif ($channel -eq 'nightly') {
    $base = "https://github.com/$repo/releases/download/v$(Get-NewestNightly)"
  } else {
    $base = "https://github.com/$repo/releases/latest/download"
  }

  # .NET rather than Get-FileHash and Expand-Archive: those are script modules, which Windows PowerShell started from
  # pwsh cannot load, since it inherits pwsh's PSModulePath.
  function Get-Sha256([string]$file) {
    $stream = [IO.File]::OpenRead($file)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
      return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
      $sha.Dispose()
      $stream.Dispose()
    }
  }

  $stallSeconds = if ($env:OPS_CONSOLE_STALL_SECONDS) { [int]$env:OPS_CONSOLE_STALL_SECONDS } else { 30 }
  $inTerminal = -not [Console]::IsOutputRedirected

  # Downloads what a file still lacks. .NET rather than Invoke-WebRequest, which cannot resume in Windows PowerShell and
  # waits on a connection that stands still.
  function Receive-File([string]$url, [string]$destination) {
    [long]$done = 0
    if (Test-Path -LiteralPath $destination) { $done = (Get-Item -LiteralPath $destination).Length }
    $request = [Net.WebRequest]::Create($url)
    $request.Timeout = $stallSeconds * 1000
    if ($done -gt 0) { $request.AddRange($done) }
    $response = $null
    $to = $null
    $shown = -1
    try {
      $response = $request.GetResponse()
      # A server that cannot resume sends the whole file again.
      if ([int]$response.StatusCode -ne 206) { $done = 0 }
      [long]$total = 0
      if ($response.ContentLength -gt 0) { $total = $done + $response.ContentLength }
      $mode = if ($done -gt 0) { [IO.FileMode]::Append } else { [IO.FileMode]::Create }
      $to = New-Object IO.FileStream($destination, $mode)
      $from = $response.GetResponseStream()
      $buffer = New-Object byte[] 1048576
      while ($true) {
        $read = $from.ReadAsync($buffer, 0, $buffer.Length)
        if (-not $read.Wait($stallSeconds * 1000)) { throw 'the connection stalled' }
        if ($read.Result -eq 0) { break }
        $to.Write($buffer, 0, $read.Result)
        $done += $read.Result
        if ($total -lt 1048576) { continue }
        $percent = [int][Math]::Floor(100 * $done / $total)
        if ($percent -eq $shown) { continue }
        $shown = $percent
        $line = '  {0:N0} of {1:N0} MB, {2}%' -f ($done / 1MB), ($total / 1MB), $percent
        if ($inTerminal) { [Console]::Write("`r$line ") } elseif ($env:OPS_CONSOLE_PROGRESS) { [Console]::WriteLine($line) }
      }
      if ($done -lt $total) { throw 'the connection dropped' }
    } finally {
      if ($inTerminal -and $shown -ge 0) { [Console]::WriteLine() }
      if ($to) { $to.Dispose() }
      # First, or closing the response would read the rest of it.
      $request.Abort()
      if ($response) { $response.Dispose() }
    }
  }

  function Get-ReleaseFile([string]$name, [string]$destination) {
    $url = "$base/$name"
    if ($url.StartsWith('file:', [StringComparison]::OrdinalIgnoreCase)) {
      try { Copy-Item -LiteralPath ([Uri]$url).LocalPath -Destination $destination } catch { Fail "could not download $url" }
      return
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $tries = 5
    for ($try = 1; ; $try++) {
      try {
        Receive-File $url $destination
        return
      } catch {
        $problem = $_.Exception
        while ($problem.InnerException -and $problem -isnot [Net.WebException]) { $problem = $problem.InnerException }
        $reason = $problem.Message
        $status = 0
        if ($problem -is [Net.WebException] -and $problem.Response) {
          $status = [int]$problem.Response.StatusCode
          $reason = "the server answered $status"
        }
      }
      # A missing file or a refused request stays as it is however often it is tried.
      if ($try -ge $tries -or ($status -ge 400 -and $status -lt 500 -and $status -notin 416, 429)) {
        Fail "could not download ${url}: $reason. Nothing was installed; check the connection and run this again"
      }
      # The server cannot resume from this byte: start over.
      if ($status -eq 416) { Remove-Item -LiteralPath $destination -Force }
      # The host, not the output: a caller that collects what a function returns would swallow it.
      Write-Host "$reason; trying again (try $($try + 1) of $tries)"
      Start-Sleep -Seconds 2
    }
  }

  New-Item -ItemType Directory -Force -Path (Join-Path $installDir 'versions') | Out-Null
  # Work folders an earlier install could not remove whole.
  Get-ChildItem -LiteralPath $installDir -Directory -Filter '.install.*' -ErrorAction SilentlyContinue |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  $work = Join-Path $installDir (".install." + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    Get-ReleaseFile 'checksums.txt' (Join-Path $work 'checksums.txt')
    $sums = @{}
    $checksumLines = [IO.File]::ReadAllLines((Join-Path $work 'checksums.txt'))
    foreach ($line in $checksumLines) {
      $fields = $line.Trim() -split '\s+'
      if ($fields.Count -eq 2) { $sums[$fields[1]] = $fields[0].ToLowerInvariant() }
    }
    # The first build this release publishes, in the order above.
    $zip = $null
    foreach ($arch in $arches) {
      if ($sums.ContainsKey("ops-console-win32-$arch.zip")) { $zip = "ops-console-win32-$arch.zip"; break }
    }
    if (-not $zip) { Fail "this release has no build for Windows $($arches -join ' or ')" }
    if ($zip -ne "ops-console-win32-$($arches[0]).zip") {
      Write-Output "This release has no Windows $($arches[0]) build: installing the $arch build, which Windows runs under emulation."
    }
    $expected = $sums[$zip]
    Write-Output "Downloading $zip"
    Get-ReleaseFile $zip (Join-Path $work $zip)
    Write-Output 'Checking the download'
    $actual = Get-Sha256 (Join-Path $work $zip)
    if ($expected -ne $actual) { Fail "checksum mismatch for $zip; nothing was installed" }

    Write-Output 'Unpacking'
    $unpacked = Join-Path $work 'unpacked'
    New-Item -ItemType Directory -Path $unpacked | Out-Null
    # Windows' own tar unpacks the zip's thousands of files far faster than Expand-Archive.
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (Test-Path -LiteralPath $tar) {
      & $tar -xf (Join-Path $work $zip) -C $unpacked
      if ($LASTEXITCODE -ne 0) { Fail "could not unpack $zip; check the free disk space. Nothing was installed" }
    } else {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $work $zip), $unpacked)
    }
    $versionFile = Join-Path $unpacked 'VERSION'
    $version = if (Test-Path -LiteralPath $versionFile) { [IO.File]::ReadAllText($versionFile).Trim() } else { '' }
    if (-not $version) { Fail "$zip has no VERSION" }

    $current = Join-Path $installDir 'current'
    $previous = $null
    $currentItem = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
    if ($currentItem -and $currentItem.LinkType -eq 'Junction') {
      $previous = Split-Path -Leaf (@($currentItem.Target)[0])
    }

    $versionDir = Join-Path $installDir "versions\$version"
    if (Test-Path -LiteralPath $versionDir) {
      # Moved aside whole, never deleted in place: Windows refuses the move while a file in it runs, and then nothing
      # of the installed copy is lost. The work folder, removed below, takes it.
      try {
        Move-Item -LiteralPath $versionDir -Destination (Join-Path $work 'replaced')
      } catch {
        Fail "ops-console $version cannot be replaced while it runs from $versionDir; run ops-console stop, then install again"
      }
    }
    Move-Item -LiteralPath $unpacked -Destination $versionDir

    # A junction, since a symbolic link needs Developer Mode. Directory.Delete removes the junction, never its target.
    if ($currentItem) { [IO.Directory]::Delete($current, $false) }
    New-Item -ItemType Junction -Path $current -Target $versionDir | Out-Null
  } finally {
    # Best effort: what Windows still holds open goes at the next install.
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }

  if (-not $env:OPS_CONSOLE_NO_LINK) {
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    # No `call`: control passes to the version's script for good, so this file is not read again.
    $shim = "@echo off`r`n`"%~dp0..\current\bin\ops-console.cmd`" %*`r`n"
    [IO.File]::WriteAllText((Join-Path $binDir 'ops-console.cmd'), $shim, [Text.Encoding]::ASCII)
  }

  # Compiled code is keyed by file content; entries for versions that are gone would only pile up.
  Remove-Item -LiteralPath (Join-Path $installDir 'compile-cache') -Recurse -Force -ErrorAction SilentlyContinue

  # Reinstalling the current version leaves the previous one in place.
  if ($previous -ne $version) {
    foreach ($dir in Get-ChildItem -LiteralPath (Join-Path $installDir 'versions') -Directory) {
      if ($dir.Name -ne $version -and $dir.Name -ne $previous) {
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  }

  Write-Output "Installed ops-console $version"
  if (-not $env:OPS_CONSOLE_NO_LINK) {
    # The raw value keeps entries such as %USERPROFILE%\bin unexpanded; setx would also cut it at 1024 characters.
    $key = Get-Item -LiteralPath 'HKCU:\Environment'
    $userPath = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    $entries = @($userPath -split ';' | Where-Object { $_ })
    if (-not ($entries | Where-Object { $_.TrimEnd('\') -ieq $binDir })) {
      Set-ItemProperty -LiteralPath 'HKCU:\Environment' -Name 'Path' -Type ExpandString -Value (($entries + $binDir) -join ';')
      # Setting any user variable through .NET tells running programs, Explorer among them, that the environment changed.
      [Environment]::SetEnvironmentVariable('OPS_CONSOLE_PATH_CHANGED', '1', 'User')
      [Environment]::SetEnvironmentVariable('OPS_CONSOLE_PATH_CHANGED', $null, 'User')
      Write-Output "Added $binDir to your PATH. Open a new terminal to use ops-console."
    }
    if (-not (($env:Path -split ';') | Where-Object { $_.TrimEnd('\') -ieq $binDir })) { $env:Path = "$binDir;$env:Path" }
  }
  # Administrator access is on unless the operator turned it off (ADR 0015). OPS_CONSOLE_NO_ADMIN turns it off, and it
  # stays off across updates. Otherwise an interactive first install starts the console, which asks UAC while it waits
  # for approval and never when it was turned off; a non-interactive one leaves that to the first `ops-console start`.
  $cli = Join-Path $installDir 'current\bin\ops-console.cmd'
  if ($env:OPS_CONSOLE_NO_ADMIN) {
    & $cli admin off | Out-Null
    if ($LASTEXITCODE -eq 0) {
      Write-Output 'Administrator access is off, as OPS_CONSOLE_NO_ADMIN asked. Turn it on with: ops-console admin on'
    } else {
      Write-Output 'Administrator access could not be turned off; run: ops-console admin off'
    }
  }

  # A person at this machine: an interactive session that is not SSH.
  $atDesk = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not $env:SSH_CONNECTION -and -not $env:SSH_CLIENT

  # The desktop app: a window of its own onto this console, from the same release, installed for this user by its own
  # installer. Asked once, on a first install at the desk; OPS_CONSOLE_DESKTOP=1 installs it anyway.
  function Install-Desktop {
    $setup = "ops-console-desktop-win-$arch.exe"
    $folder = Join-Path ([IO.Path]::GetTempPath()) ("ops-console-desktop." + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $folder | Out-Null
    try {
      Write-Output "Downloading $setup"
      try { Get-ReleaseFile $setup (Join-Path $folder $setup) } catch {
        Write-Output "The desktop app could not be downloaded; get it from https://github.com/$repo/releases"
        return
      }
      $want = $null
      foreach ($line in $checksumLines) {
        $fields = $line.Trim() -split '\s+'
        if ($fields.Count -eq 2 -and $fields[1] -eq $setup) { $want = $fields[0].ToLowerInvariant() }
      }
      if (-not $want -or $want -ne (Get-Sha256 (Join-Path $folder $setup))) {
        Write-Output 'The desktop app did not match its checksum and was not installed.'
        return
      }
      $process = Start-Process -FilePath (Join-Path $folder $setup) -ArgumentList '/S' -Wait -PassThru
      if ($process.ExitCode -eq 0) { Write-Output 'Installed the Ops Console desktop app.' }
      else { Write-Output "The desktop app's installer exited $($process.ExitCode)." }
    } finally {
      Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  if (-not $previous -and -not $env:OPS_CONSOLE_NO_DESKTOP) {
    if ($env:OPS_CONSOLE_DESKTOP) {
      Install-Desktop
    } elseif ($atDesk) {
      $answer = Read-Host 'Install the Ops Console desktop app too? [y/N]'
      if ($answer -match '^[yY]') { Install-Desktop }
    }
  }

  if (-not $env:OPS_CONSOLE_NO_ADMIN -and -not $previous) {
    if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
      & $cli start
      if ($LASTEXITCODE -ne 0) {
        Write-Output 'ops-console did not start; run: ops-console start'
      } elseif ($atDesk -and -not $env:OPS_CONSOLE_NO_OPEN) {
        # Opens it once, in the desktop app when it was just installed, else the browser.
        & $cli open
      }
    } else {
      Write-Output 'Administrator access waits for your approval, unless you turned it off: the first ops-console start asks UAC for it.'
    }
  }
  Write-Output 'Run: ops-console start; ops-console open'
}
