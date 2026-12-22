# CLI and files

Every `ops-console` command, the environment variables it reads, and where the console keeps its files on each OS.

## Commands

| Command | What it does |
| ------- | ------------ |
| `ops-console start` | Start the console under the Service manager and keep it running. Prints the version, port and pid |
| `ops-console stop` | Stop it, and turn off starting at login, until the next `start` |
| `ops-console serve [--port <n>]` | Run the console in this terminal instead of under the Service manager, for a container, CI or a host with none. Its log prints to the terminal and Ctrl-C stops it. Refuses while the console already runs |
| `ops-console status` | Print `running` with pid, version, port and health, or `stopped` (exit code 3) |
| `ops-console status --json` | The same as one JSON object for scripts, with the data folder, the log, the Service manager's state and the machine's resource levels |
| `ops-console doctor` | Check the Service manager, the data folder, the database, the free disk and the port, then offer repairs: Reclaim database space, and Start the service again. In a terminal it asks before each repair |
| `ops-console doctor --dry-run` | Print the checks and repairs and change nothing |
| `ops-console doctor --fix` | Run the recommended repairs without asking. Reclaim stops the console while it rebuilds the database and starts it again after |
| `ops-console open [browser]` | Open the console signed in: in the [desktop app](/docs/desktop/) when it is installed, else the browser. A browser named here, `OPS_CONSOLE_BROWSER` or the one `ops-console browser` remembers opens that browser instead. On macOS name an app, such as `"Google Chrome"`; on Linux and Windows a program on your PATH |
| `ops-console open --browser` | Open it in the default browser, even with the desktop app installed |
| `ops-console browser <name>` | Remember the browser `open` uses |
| `ops-console browser default` | Forget it: `open` uses the desktop app, else the default browser |
| `ops-console browser show` | Print what `open` uses now |
| `ops-console logs` | Follow the console's log, from its last 100 lines |
| `ops-console update` | Install the newest release of the installed version's track. A running console restarts on it once you say yes; it copies the database first, and goes back to the old version and the copy if the new one does not answer within 10 minutes |
| `ops-console update <version>` | Install that exact version, such as `2.3.0` or `2.3.1-nightly.20261221.4` |
| `ops-console update --channel nightly` | Move to the Nightly track, or `--channel stable` back to Stable |
| `ops-console update --allow-downgrade` | Let an older version replace this one, as moving from Nightly back to Stable needs. It still refuses a version that cannot read your database |
| `ops-console update --yes` | Restart a running console without asking, as a script needs |
| `ops-console uninstall` | Turn off Administrator access and remove the install. Data and logs stay |
| `ops-console admin on` | Turn on [Administrator access](/docs/administrator-access/). Asks for your sudo password on macOS and Linux, or one UAC prompt on Windows |
| `ops-console admin on --password-stdin` | The same, reading the password from a pipe |
| `ops-console admin off` | Turn Administrator access off |
| `ops-console admin status` | Print `on` or `off` and how it works (exit code 3 while off) |
| `ops-console service install` | Install and start the background service, or repair it |
| `ops-console service status` | Show the service's state, its log and its health checks |
| `ops-console service restart` | Restart the service, as a change to `service.env` needs |
| `ops-console service uninstall` | Stop the service and take it out of startup |
| `ops-console service protect [--undo] [--yes]` | Linux: systemd settings so the system ends agents before the console when memory runs out. Asks for sudo. `--undo` removes them. See [Background work](/docs/maintenance/) |
| `ops-console up` | Start the service if it is not running, and print how other devices reach it |
| `ops-console up --lan` | The same, and open the console to this network: sets `OPS_CONSOLE_LAN=true` in `service.env` and turns [Remote access](/docs/remote-access/) to This network. `--no-lan` turns it off again |
| `ops-console remote` | Print Remote access: the mode, the Remote port, the addresses and the devices |
| `ops-console remote off`, `lan` or `tailscale` | Set Remote access: this machine only, this network over plain HTTP, or your tailnet over HTTPS. `--port <n>` sets the Remote port |
| `ops-console remote approval on` or `off` | Turn Require approval for new devices on or off |
| `ops-console pair [--scope <scope>]… [--name <label>]` | Make a Pairing code for another device: a QR code, a link and a code to type, valid 10 minutes, once. `read` is always on; add `sessions`, `connections`, `terminal` or `settings` |
| `ops-console devices` | List Paired devices with their Verification codes |
| `ops-console devices approve <code-or-id>` | Let in the waiting device that shows that Verification code |
| `ops-console devices deny <code-or-id>` | Turn a waiting device away |
| `ops-console devices revoke <code-or-id>` | End a Paired device at once |
| `ops-console trace summary` | The busiest spans in the trace files. `--since 30m` keeps the last half hour; `--limit <n>` lists more than 25. See [Diagnostics](/docs/diagnostics/) |
| `ops-console feedback "<what happened>"` | Keep a report about Ops Console on this machine and print a GitHub issue link filled in with it. Nothing is sent. `--kind bug\|confusing\|missing\|other`, `--about <what>`, `--expected <text>` and `--workaround <text>` fill in the rest |
| `ops-console feedback list [--json]` | List the kept reports with their issue links |
| `ops-console triage ["<what went wrong>"]` | Start a Triage Session: an agent looks into an Ops Console problem with this install's facts and drafts an issue for you to file |
| `ops-console --version` | Print the installed version |

Any other command prints the usage and exits with code 2.

## Environment variables

| Variable | Read by | What it does |
| -------- | ------- | ------------ |
| `OPS_CONSOLE_PORT` | `start`, `serve`, `update`, `doctor` | Listen on this port instead of 4545. Set it on every `start` |
| `OPS_CONSOLE_START_TIMEOUT_MS` | `start` | How long to wait for the console to answer, 15000 by default |
| `OPS_CONSOLE_VERSION` | Installers | Install this version instead of the latest |
| `OPS_CONSOLE_CHANNEL` | Installers | `stable` (the default) or `nightly` |
| `OPS_CONSOLE_DESKTOP` | Installers | `1` installs the desktop app too without asking |
| `OPS_CONSOLE_NO_DESKTOP` | Installers | Never ask about the desktop app |
| `OPS_CONSOLE_NO_OPEN` | Installers | Leave the console closed after the first install |
| `OPS_CONSOLE_BROWSER` | `open` | The browser `open` uses, over the one `ops-console browser` remembers |
| `BROWSER` | `open` on Linux | The browser, when nothing else names one and no desktop app is installed |
| `OPS_CONSOLE_DISABLE_AUTO_UPDATE` | Desktop app | Turn the desktop app's own updates off |
| `OPS_CONSOLE_NO_ADMIN` | Installers | Turn Administrator access off at install (it is on by default) |
| `OPS_CONSOLE_NO_LINK` | Installers | Add no command link or PATH entry |
| `OPS_CONSOLE_CHROME_PATH` | The console | The Chrome the Browser panel runs |
| `OPS_CONSOLE_LAN` | The console, from `service.env` | `true` starts the console with Remote access on This network; `false` keeps This network off. `ops-console up --lan` sets it |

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
| Desktop app | `~/Applications/Ops Console.app` or `/Applications/Ops Console.app`; its own files in `~/Library/Application Support/ops-console-desktop` |
| Managed policy | `/Library/Application Support/OpsConsole/policy.json` |

</div>
<div data-os="Linux">

| What | Where |
| ---- | ----- |
| Install | `~/.ops-console` |
| Command | `~/.local/bin/ops-console` |
| Data | `~/.local/share/ops-console`, or under `$XDG_DATA_HOME` |
| Log | `~/.local/state/ops-console/daemon.log`, or under `$XDG_STATE_HOME` |
| Service file | `~/.config/systemd/user/ops-console.service` |
| Desktop app | `~/Applications/Ops-Console.AppImage` |
| Managed policy | `/etc/ops-console/policy.json` |

</div>
<div data-os="Windows">

| What | Where |
| ---- | ----- |
| Install | `%LOCALAPPDATA%\ops-console` |
| Command | `%LOCALAPPDATA%\ops-console\bin\ops-console.cmd` |
| Data | `%LOCALAPPDATA%\ops-console\data` |
| Log | `%LOCALAPPDATA%\ops-console\logs\daemon.log` |
| Service | Task Scheduler task `ops-console` |
| Desktop app | `%LOCALAPPDATA%\Programs\Ops Console` |
| Managed policy | `C:\Program Files\OpsConsole\policy.json` |

</div>
</div>

The data folder holds `browser.json` (the browser `ops-console browser` set), `db-backup` (the copy of the database the last update kept), the database (`state.db`), Session worktrees, attachments, Output files, the Browser panel's profiles and the shared Claude Code home. Secrets are not there: they are in your OS secret store, under the service `ops-console`.
