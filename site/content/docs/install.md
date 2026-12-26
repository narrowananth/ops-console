# Install

Install Ops Console with one command on macOS, Linux or Windows. The install needs no sudo or administrator rights, and it brings its own Node.

## Requirements

| OS | Versions | CPUs |
| -- | -------- | ---- |
| macOS | 13.5 or later | Apple silicon or Intel |
| Linux | glibc; Ubuntu 22.04 or later is the reference | x64 or arm64 |
| Windows | 10 1809 or later | x64, or ARM64 on Windows 11 |

Alpine and other musl Linux are not built; the installer refuses them by name. The Browser panel needs Google Chrome, or Chromium on Linux.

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

If the installer adds `~/.local/bin` to your PATH, open a new terminal before the first `ops-console`.

</div>
<div data-os="Linux">

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
ops-console start
ops-console open
```

If the installer adds `~/.local/bin` to your PATH, open a new terminal before the first `ops-console`. If it says the folder is not on your PATH, add the line it prints to your shell profile first. Homebrew on Linux works with the macOS commands.

</div>
<div data-os="Windows">

In PowerShell:

```
irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex
ops-console start
ops-console open
```

Open a new terminal before the first `ops-console`. Or with [Scoop](https://scoop.sh):

```
scoop bucket add ops-console https://github.com/narrowananth/ops-console
scoop install ops-console
ops-console start
ops-console open
```

</div>
</div>

`ops-console start` starts the console and keeps it running across logins. `ops-console open` opens it signed in, in the desktop app when it is installed, else in your browser. Then follow the [Quick start](/docs/quick-start/).

A first install in a terminal at the machine asks whether to add the desktop app, then starts the console and opens it. Over SSH or from a script it opens nothing.

### Installer options

Set these before the command, such as `curl … | OPS_CONSOLE_VERSION=1.2.0 sh`, or with `$env:NAME = 'value'` before `irm` on Windows.

| Variable | Does |
| -------- | ---- |
| `OPS_CONSOLE_VERSION` | Installs this version. The [release notes](/releases/) list them |
| `OPS_CONSOLE_CHANNEL` | `nightly` follows the Nightly track |
| `OPS_CONSOLE_DESKTOP` | `1` adds the desktop app without asking |
| `OPS_CONSOLE_NO_DESKTOP` | `1` never asks about the desktop app |
| `OPS_CONSOLE_NO_ADMIN` | `1` leaves Administrator access off |
| `OPS_CONSOLE_STALL_SECONDS` | Tries a download again once it stands still this many seconds, 30 by default |

## Administrator access

The first install asks whether the agent may run commands as administrator, such as installing a system package. On macOS and Linux you type your sudo password, which the console checks and keeps in your OS secret store. On Windows you answer one UAC prompt and the console runs elevated. Skip it and the console shows a banner until you decide.

<div class="callout warn">

Nothing asks before an admin command. A mistaken run can change system files or install packages. Turn it off if the agent should never change the operating system.

</div>

Run `ops-console admin on`, `ops-console admin off` or `ops-console admin status`, or use the Administrator access row in Settings › General. When your password changes the row reads not working; turn it on again with the new one.

## Desktop app

The desktop app shows the console in a window of its own. It updates itself on Linux and Windows. It attaches to the console that `ops-console start` runs, and starts it when none answers.

| OS | Add it |
| -- | ------ |
| macOS | `brew install --cask narrowananth/ops-console/ops-console-desktop`, or the installer with `OPS_CONSOLE_DESKTOP=1` |
| Linux | The `.deb` on the [Download](/download/) page for Debian and Ubuntu, or the installer with `OPS_CONSOLE_DESKTOP=1`, which puts the AppImage in `~/Applications` |
| Windows | `scoop install ops-console/ops-console-desktop`, or the installer with `OPS_CONSOLE_DESKTOP` set to `1` |

The installers are also on the [Download](/download/) page. On Linux, take the arm64 file when `uname -m` prints `aarch64` and the x64 one when it prints `x86_64`: a file for the other processor does not open, and most desktops say nothing. Open the `.deb` to install it, or run `sudo apt install ./ops-console-desktop-linux-arm64.deb` in the folder that holds it. An AppImage you download needs `chmod +x` before it opens.

On macOS you can make the app your default browser: pull request links of your Repos then open in the console.

### The first open on macOS

The app is not notarized by Apple yet, so macOS stops a copy that came from a browser or Homebrew with `Apple could not verify "Ops Console" is free of malware`. To open it:

1. Open Ops Console from Applications and press Done on the warning.
2. In System Settings › Privacy & Security, scroll to Security and press Open Anyway beside Ops Console.
3. Confirm with your password or Touch ID.

Or clear the download mark in a terminal, then open the app:

```
xattr -dr com.apple.quarantine "/Applications/Ops Console.app"
```

The installer's own download carries no such mark. On a Mac without Ops Console, this adds the console and the app with no warning:

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | OPS_CONSOLE_DESKTOP=1 sh
```

The app cannot update itself on macOS until it is signed. Get each new version from the [Download](/download/) page and open it the same way.

### The download warning on Windows

The installer has no signing certificate yet, so Edge stops a copy you download with it and says it `isn't commonly downloaded`. To install it:

1. In Edge's Downloads, open the menu beside the file and press Keep, then Show more and Keep anyway.
2. Open the file. If Windows says `Windows protected your PC`, press More info, then Run anyway.

The install script's own download gets no such warning. On a PC without Ops Console, this adds the console and the app:

```
$env:OPS_CONSOLE_DESKTOP = '1'; irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex
```

### Custom frontend

View › Use Custom Frontend… shows the console's web UI from a development server or a build folder of your own checkout, such as `http://127.0.0.1:4555` or `frontend/dist`. A Custom frontend runs with your access, so use only code you trust. View › Restore Bundled Frontend goes back.

## Update

Click the version at the foot of the sidebar, then Update. The console restarts and the page reconnects; runs it stopped carry on after the restart. Update everything in Settings › About also updates the agent CLIs and, on Linux and Windows, the desktop app.

From a terminal:

```
ops-console update
```

With Homebrew or Scoop, run `brew upgrade ops-console` or `scoop update ops-console`.

Stable takes tagged releases. Nightly takes builds of `main` made between releases. Switch in Settings › About › Update track, or with `ops-console update --channel nightly`. Going back to Stable needs `ops-console update --channel stable --allow-downgrade`.

Before an update the console copies its database into `db-backup` in the data folder. If the new version does not answer within 10 minutes, it goes back to the old one and restores the copy.

An administrator can manage updates for every user of a machine with a policy file (paths in [Files and folders](#files-and-folders)). It can turn updates off, point them at a mirror, keep the machine on Stable, and cap the Access mode Sessions may use.

## Change the port

The console listens on `127.0.0.1:4545`. To use another port, run `OPS_CONSOLE_PORT=4546 ops-console start`, and set the variable on every `start` and `update`.

## Uninstall

1. Disconnect your Connectors in Integrations, so each service takes its access back.
2. Run `ops-console uninstall`. It turns Administrator access off and removes the app and the command. Your data and logs stay.
3. If you used Homebrew or Scoop, run `brew uninstall ops-console` or `scoop uninstall ops-console`.

To remove everything, also delete the data and log folders below, and the items named `ops-console` in your OS secret store.

## Commands

| Command | Does |
| ------- | ---- |
| `ops-console start` | Start the console and keep it running across logins |
| `ops-console stop` | Stop it until the next `start` |
| `ops-console open` | Open it signed in. `--browser` opens your browser even with the desktop app installed |
| `ops-console status` | Print `running` or `stopped`. `--json` for scripts |
| `ops-console logs` | Follow the console's log |
| `ops-console update` | Install the newest release of your track |
| `ops-console doctor` | Check the service, data folder, database, disk and port, and offer repairs |
| `ops-console admin on`, `off`, `status` | Administrator access |
| `ops-console serve` | Run in this terminal, for a container or CI with no service manager |
| `ops-console uninstall` | Remove the install. Data and logs stay |

## Platform notes

| | macOS | Linux | Windows |
| - | ----- | ----- | ------- |
| Starts at login with | launchd | a systemd user unit | Task Scheduler |
| Secrets go to | Login Keychain | Secret Service (GNOME Keyring or KWallet) | Credential Manager |
| Missing programs install with | Homebrew | Homebrew, else `apt-get` or `dnf`, else the vendor's release | winget, else the vendor's release |
| Terminals run | Your login shell | Your login shell | PowerShell 7, else Windows PowerShell |

Start at login is in Settings › General under On this machine. On Linux with no systemd user manager, such as WSL without systemd, the console runs only until you log out; in WSL, set `systemd=true` under `[boot]` in `/etc/wsl.conf`. On a Linux server, start GNOME Keyring or KWallet before you save a password.

## Files and folders

| What | macOS | Linux | Windows |
| ---- | ----- | ----- | ------- |
| Data | `~/Library/Application Support/ops-console` | `~/.local/share/ops-console` | `%LOCALAPPDATA%\ops-console\data` |
| Log | `~/Library/Logs/ops-console/daemon.log` | `~/.local/state/ops-console/daemon.log` | `%LOCALAPPDATA%\ops-console\logs\daemon.log` |
| Install | `~/.ops-console` | `~/.ops-console` | `%LOCALAPPDATA%\ops-console` |
| Managed policy | `/Library/Application Support/OpsConsole/policy.json` | `/etc/ops-console/policy.json` | `C:\Program Files\OpsConsole\policy.json` |

The data folder holds the database, Session worktrees, attachments and Output files. The secrets you save are in your OS secret store instead, but a secret that a command prints is kept here with the rest of its output. If something fails, see [Troubleshooting](/docs/troubleshooting/).
