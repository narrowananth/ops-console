# Install

Install Ops Console with one command on macOS, Linux or Windows. It needs no sudo or administrator rights to install, and it carries its own Node.

## Check your machine

| OS | Versions | CPUs |
| -- | -------- | ---- |
| macOS | 13.5 or later | Apple silicon or Intel |
| Linux | glibc; Ubuntu 22.04 or later is the reference | x64 or arm64 |
| Windows | 10 1809 or later | x64 or ARM64 |

The Browser panel also needs Google Chrome (or Chromium on Linux).

On Windows on ARM64, the installer uses the ARM64 build from the next release on. Until then it installs the x64 build, which Windows 11 runs under emulation.

## Run the installer

<div class="os-tabs">
<div data-os="macOS">

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
ops-console start
ops-console open
```

Or with Homebrew. If `brew trust` is not found, skip that line.

```
brew tap narrowananth/ops-console https://github.com/narrowananth/ops-console
brew trust narrowananth/ops-console
brew install ops-console
ops-console start
ops-console open
```

</div>
<div data-os="Linux">

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
ops-console start
ops-console open
```

If the installer says `~/.local/bin` is not on your PATH, add the line it prints to your shell profile. Homebrew on Linux is optional. If you have it, the macOS commands work too. Without it, the console installs tools with your distribution's package manager or each vendor's own download.

</div>
<div data-os="Windows">

In PowerShell:

```
irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex
ops-console start
ops-console open
```

Open a new terminal before the first `ops-console`. Or with Scoop. Install Scoop first from [scoop.sh](https://scoop.sh), then run:

```
scoop bucket add ops-console https://github.com/narrowananth/ops-console
scoop install ops-console
ops-console start
ops-console open
```

</div>
</div>

`ops-console start` starts the console and keeps it running across logins. `ops-console open` opens it signed in, in the [desktop app](/docs/desktop/) when it is installed, else your browser. Next, follow the [Quick start](/docs/quick-start/).

A first install in a terminal at the machine also asks whether to install the desktop app, then starts the console and opens it. Over SSH, with no desktop to show windows on, or from a script, it opens nothing; run `ops-console open` yourself.

Homebrew and Scoop install only the `ops-console` command; the first command you run installs the app from the package they downloaded.

## What the installer asks

A first install asks one question at the end: may the agent run commands as administrator?

- macOS and Linux: type your sudo password. The installer checks it and keeps it in your OS secret store.
- Windows: answer one UAC prompt.

Skip it, and [Administrator access](/docs/administrator-access/) waits: the next `ops-console start` in a terminal asks, and the console shows a banner until you give it. An update never asks again.

<div class="callout">

To turn it off, run `curl … | OPS_CONSOLE_NO_ADMIN=1 sh`, set `$env:OPS_CONSOLE_NO_ADMIN = '1'` before `irm` on Windows, or run `ops-console admin off` any time. It stays off until `ops-console admin on`.

</div>

## Install a given version or the Nightly track

Run `curl … | OPS_CONSOLE_VERSION=1.2.0 sh`, or set `$env:OPS_CONSOLE_VERSION = '1.2.0'` before `irm` on Windows. The [release notes](/releases/) list every version.

For nightly builds, run `curl … | OPS_CONSOLE_CHANNEL=nightly sh`, or set `$env:OPS_CONSOLE_CHANNEL = 'nightly'` on Windows. A nightly console updates to newer nightlies; see [Update](/docs/update/#tracks) to move back.

## The desktop app

To install it without the question, add `OPS_CONSOLE_DESKTOP=1`; to never be asked, `OPS_CONSOLE_NO_DESKTOP=1`. With Homebrew, run `brew install --cask narrowananth/ops-console/ops-console-desktop`; with Scoop, `scoop install ops-console/ops-console-desktop`. See [Desktop app](/docs/desktop/).

If the install fails, see [Troubleshooting](/docs/troubleshooting/).
