# Install and update

Ops Console runs on macOS 13.5 or later (Apple silicon or Intel), on Linux with glibc (x64 or arm64; Ubuntu 22.04 or later is the reference) and on Windows 10 1809 or later (x64). The install needs no sudo and no administrator.

## Install

On macOS and Linux:

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
ops-console start
ops-console open
```

On Windows, in PowerShell:

```
irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex
ops-console start
ops-console open
```

On Windows the installer puts the release in `%LOCALAPPDATA%\ops-console\versions\<version>`, points the `current` folder at it and adds `%LOCALAPPDATA%\ops-console\bin` to your PATH. Open a new terminal before the first `ops-console`. Set `$env:OPS_CONSOLE_VERSION` before the `irm` line to install a given version.

The installer puts a release in `~/.ops-console/versions/<version>`, points `~/.ops-console/current` at it and links `~/.local/bin/ops-console`. The release carries its own Node, so nothing else needs installing. To install a given version instead of the latest, set `OPS_CONSOLE_VERSION`:

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | OPS_CONSOLE_VERSION=0.1.60 sh
```

A shell running under Rosetta on an Apple silicon Mac installs the Apple silicon build.

If the installer or `ops-console start` fails, see [Troubleshooting](/docs/troubleshooting/).

### With Homebrew (macOS and Linux)

```
brew tap narrowananth/ops-console https://github.com/narrowananth/ops-console
brew trust narrowananth/ops-console
brew install ops-console
ops-console start
ops-console open
```

Current Homebrew refuses a formula from a tap you have not trusted. If `brew trust` is not found, your Homebrew does not ask for it: skip that line.

Homebrew installs only the `ops-console` command. The first command you run installs the app into `~/.ops-console`, from the release Homebrew already downloaded and checked. After `brew upgrade`, the next command other than `update` or `uninstall` installs the new version when yours is older, and restarts a running console. It never installs an older version over a newer one, so `ops-console update` and the console's own update keep working. On a Mac, Homebrew needs to be the native one: on Apple silicon that is the one in `/opt/homebrew`.

### With Scoop (Windows)

```
scoop bucket add ops-console https://github.com/narrowananth/ops-console
scoop install ops-console
ops-console start
ops-console open
```

Scoop installs only the `ops-console` command, as Homebrew does. The first command you run installs the app into `%LOCALAPPDATA%\ops-console` from the zip Scoop already downloaded and checked, and after `scoop update` the next command installs the newer version and restarts a running console. Run `ops-console uninstall` before `scoop uninstall ops-console`, which removes only the command.

## Start at login

On Linux, `ops-console start` writes a systemd user unit, `ops-console.service`, enables it and starts it, so the console starts at login and again if it stops. Without a systemd user manager, as in a container or in WSL without systemd, it runs the console in the background until you log out and says so. On Windows it registers a Task Scheduler task named `ops-console` that runs at logon with no window and restarts on failure. `ops-console stop` stops it and turns it off on both.

On macOS, `ops-console start` registers a launchd job that starts the console at login and again if it stops. macOS lists it as Ops Console under System Settings › General › Login Items & Extensions › App Background Activity. Keep it switched on there, or it won't start at login. `ops-console stop` also turns it off, and it stays off across logins until the next `start`.

The console listens on `127.0.0.1:4545`. Set `OPS_CONSOLE_PORT` when you run `start` to use another port. Set it again on every later `start` and `update`, and after a Homebrew upgrade, or the console goes back to 4545. Several browsers can use the console at once, and `ops-console open "Google Chrome"` signs in a browser other than the default.

## Commands

| Command | What it does |
| ------- | ------------ |
| `ops-console start` | Start the daemon under launchd, systemd or Task Scheduler and keep it running |
| `ops-console stop` | Stop it until the next `start` |
| `ops-console status` | Running or stopped, with pid, version, port and health |
| `ops-console open [app]` | Open the console signed in, in the default browser or the browser app named |
| `ops-console logs` | Follow the daemon log |
| `ops-console update` | Install the latest release and restart a running daemon |
| `ops-console uninstall` | Remove the install. Data and logs stay |
| `ops-console --version` | Print the installed version |

## Update

Run `ops-console update`. It installs the latest release and restarts a running daemon. It keeps the new version and the previous one. The console can also do it: the version at the foot of the sidebar opens a panel with the release notes, Check now and an Update button. While agent runs are going, the button reads Update to the version when idle and waits for them. The Update automatically switch, on at first, installs new versions when no agent runs. `ops-console update` restarts at once and stops the agent runs that are going. What changed in each version is in the [release notes](/releases/).

## Where things live

| What | Where |
| ---- | ----- |
| Data: database, Session worktrees, attachments, files the agent made, scratch copies, agent account folders | macOS `~/Library/Application Support/ops-console`; Linux `~/.local/share/ops-console`; Windows `%LOCALAPPDATA%\ops-console\data` |
| Daemon log | macOS `~/Library/Logs/ops-console/daemon.log`; Linux `~/.local/state/ops-console/daemon.log`; Windows `%LOCALAPPDATA%\ops-console\logs\daemon.log` |
| Secrets | Under the service `ops-console` in the macOS Keychain, the Secret Service (GNOME Keyring or KWallet) on Linux, or Credential Manager on Windows |
| The install | `~/.ops-console`; Windows `%LOCALAPPDATA%\ops-console` |

## Uninstall

`ops-console uninstall` removes the install and leaves your data and logs. If you installed with Homebrew or Scoop, run it before `brew uninstall ops-console` or `scoop uninstall ops-console`, which remove only the command. To remove everything, delete the data folder and the log folder yourself, and the items named `ops-console` in your secret store: Keychain Access on macOS, Seahorse or KWallet Manager on Linux, Credential Manager on Windows. Disconnect your Connectors first, so each one revokes its access at the service. To delete Sessions and the files saved for them while keeping the console, use the Privacy tab of Settings instead.
