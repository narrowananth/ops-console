# CLI and files

Every `ops-console` command, the environment variables it reads, and where the console keeps its files on each OS.

## Commands

| Command | What it does |
| ------- | ------------ |
| `ops-console start` | Start the console under the Service manager and keep it running. Prints the version, port and pid |
| `ops-console stop` | Stop it, and turn off starting at login, until the next `start` |
| `ops-console status` | Print `running` with pid, version, port and health, or `stopped` (exit code 3) |
| `ops-console status --json` | The same as one JSON object for scripts, with the data folder, the log, the Service manager's state and the machine's resource levels |
| `ops-console doctor` | Check the Service manager, the data folder, the database, the free disk and the port, then offer repairs: Reclaim database space, and Start the service again. In a terminal it asks before each repair |
| `ops-console doctor --dry-run` | Print the checks and repairs and change nothing |
| `ops-console doctor --fix` | Run the recommended repairs without asking. Reclaim stops the console while it rebuilds the database and starts it again after |
| `ops-console open [browser]` | Open the console signed in, in the default browser or the one named. On macOS name an app, such as `"Google Chrome"`; on Linux and Windows a program on your PATH |
| `ops-console logs` | Follow the console's log, from its last 100 lines |
| `ops-console update` | Install the latest release and restart a running console |
| `ops-console uninstall` | Turn off Administrator access and remove the install. Data and logs stay |
| `ops-console admin on` | Turn on [Administrator access](/docs/administrator-access/). Asks for your sudo password on macOS and Linux, or one UAC prompt on Windows |
| `ops-console admin on --password-stdin` | The same, reading the password from a pipe |
| `ops-console admin off` | Turn Administrator access off |
| `ops-console admin status` | Print `on` or `off` and how it works (exit code 3 while off) |
| `ops-console --version` | Print the installed version |

Any other command prints the usage and exits with code 2.

## Environment variables

| Variable | Read by | What it does |
| -------- | ------- | ------------ |
| `OPS_CONSOLE_PORT` | `start`, `update`, `doctor` | Listen on this port instead of 4545. Set it on every `start` |
| `OPS_CONSOLE_START_TIMEOUT_MS` | `start` | How long to wait for the console to answer, 15000 by default |
| `OPS_CONSOLE_VERSION` | Installers | Install this version instead of the latest |
| `OPS_CONSOLE_NO_ADMIN` | Installers | Turn Administrator access off at install (it is on by default) |
| `OPS_CONSOLE_NO_LINK` | Installers | Add no command link or PATH entry |
| `OPS_CONSOLE_CHROME_PATH` | The console | The Chrome the Browser panel runs |

## Files and folders

<div class="os-tabs">
<div data-os="macOS">

| What | Where |
| ---- | ----- |
| Install | `~/.ops-console` |
| Command | `~/.local/bin/ops-console` |
| Data | `~/Library/Application Support/ops-console` |
| Log | `~/Library/Logs/ops-console/daemon.log` |
| Service file | `~/Library/LaunchAgents/dev.ops-console.plist` |

</div>
<div data-os="Linux">

| What | Where |
| ---- | ----- |
| Install | `~/.ops-console` |
| Command | `~/.local/bin/ops-console` |
| Data | `~/.local/share/ops-console`, or under `$XDG_DATA_HOME` |
| Log | `~/.local/state/ops-console/daemon.log`, or under `$XDG_STATE_HOME` |
| Service file | `~/.config/systemd/user/ops-console.service` |

</div>
<div data-os="Windows">

| What | Where |
| ---- | ----- |
| Install | `%LOCALAPPDATA%\ops-console` |
| Command | `%LOCALAPPDATA%\ops-console\bin\ops-console.cmd` |
| Data | `%LOCALAPPDATA%\ops-console\data` |
| Log | `%LOCALAPPDATA%\ops-console\logs\daemon.log` |
| Service | Task Scheduler task `ops-console` |

</div>
</div>

The data folder holds the database (`state.db`), Session worktrees, attachments, Output files, the Browser panel's profiles and the shared Claude Code home. Secrets are not there: they are in your OS secret store, under the service `ops-console`.
