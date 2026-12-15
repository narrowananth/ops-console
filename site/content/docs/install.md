# Install and update

Ops Console runs on macOS 13.5 or later, on Apple silicon or Intel. The install needs no sudo.

## Install

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
ops-console start
ops-console open
```

The installer puts a release in `~/.ops-console/versions/<version>`, points `~/.ops-console/current` at it and links `~/.local/bin/ops-console`. The release carries its own Node, so nothing else needs installing. To install a given version instead of the latest, set `OPS_CONSOLE_VERSION`:

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | OPS_CONSOLE_VERSION=0.1.60 sh
```

A shell running under Rosetta on an Apple silicon Mac installs the Apple silicon build.

If the installer or `ops-console start` fails, see [Troubleshooting](/docs/troubleshooting/).

### With Homebrew

```
brew tap narrowananth/ops-console https://github.com/narrowananth/ops-console
brew trust narrowananth/ops-console
brew install ops-console
ops-console start
ops-console open
```

Current Homebrew refuses a formula from a tap you have not trusted. If `brew trust` is not found, your Homebrew does not ask for it: skip that line.

Homebrew installs only the `ops-console` command. The first command you run installs the app into `~/.ops-console`, from the release Homebrew already downloaded and checked. After `brew upgrade`, the next command other than `update` or `uninstall` installs the new version when yours is older, and restarts a running console. It never installs an older version over a newer one, so `ops-console update` and the console's own update keep working. Homebrew needs to be the native one for your Mac: on Apple silicon that is the one in `/opt/homebrew`.

## Start at login

`ops-console start` registers a launchd job that starts the console at login and again if it stops. macOS lists it as Ops Console under System Settings › General › Login Items & Extensions › App Background Activity. Keep it switched on there, or it won't start at login. `ops-console stop` also turns it off, and it stays off across logins until the next `start`.

The console listens on `127.0.0.1:4545`. Set `OPS_CONSOLE_PORT` when you run `start` to use another port. Set it again on every later `start` and `update`, and after a Homebrew upgrade, or the console goes back to 4545. Several browsers can use the console at once, and `ops-console open "Google Chrome"` signs in a browser other than the default.

## Commands

| Command | What it does |
| ------- | ------------ |
| `ops-console start` | Start the daemon under launchd and keep it running |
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
| Data: database, Session worktrees, attachments, files the agent made, scratch copies, Claude account folders | `~/Library/Application Support/ops-console` |
| Daemon log | `~/Library/Logs/ops-console/daemon.log` |
| Secrets | The macOS Keychain, under the service `ops-console` |
| The install | `~/.ops-console` |

## Uninstall

`ops-console uninstall` removes the install and leaves your data and logs. If you installed with Homebrew, run it before `brew uninstall ops-console`, which removes only the command. To remove everything, delete the data folder and the log folder yourself, and the Keychain items named `ops-console` in Keychain Access. Disconnect your Connectors first, so each one revokes its access at the service. To delete Sessions and the files saved for them while keeping the console, use the Privacy tab of Accounts & Privacy instead.
