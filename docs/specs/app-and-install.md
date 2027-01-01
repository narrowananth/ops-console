# App and install

**Status:** current
**Screens:** the sign-in and daemon-down panels; the sidebar's Update card and version line; Settings › General › On
this machine and Background work; Settings › Appearance › Display; Settings › About; the Desktop app's window, menus,
status page and recovery page

How Ops Console gets onto a machine and keeps running there. The operator installs it with one script, Homebrew, Scoop,
npm or the AUR, then runs `ops-console start` and `ops-console open`. A daemon the OS's Service manager keeps alive
serves the UI and the API on loopback, holds secrets in the OS Keychain, and updates itself. The Desktop app is an
optional window onto that daemon.

## Behavior

### Install script

1. `curl -fsSL <install url> | sh` on macOS (arm64, x64) or Linux (glibc x64, arm64) downloads
   `ops-console-<os>-<arch>.tar.gz` and `checksums.txt`, checks the SHA-256, extracts to
   `~/.ops-console/versions/<version>`, points `~/.ops-console/current` at it and links `~/.local/bin/ops-console`. It
   needs no sudo and writes only under the home folder. When `~/.local/bin` is not on `PATH`, a run in a terminal adds
   it for new terminals and names the file: one marked line, the one Add to PATH writes, in `.zshrc`, in `.bashrc` on
   Linux or in fish's `config.fish`. Outside a terminal, for another shell or a file it cannot write, it prints the line
   to add. The commands it names then start with `~/.local/bin/`, so they run as printed.
2. The release it takes: `OPS_CONSOLE_RELEASE_URL` (a folder), else `OPS_CONSOLE_VERSION`, else the newest release of
   `OPS_CONSOLE_CHANNEL` (`stable`, the default, or `nightly`). The newest nightly comes from the `update-feed`
   release's `nightly.json`, else the releases API.
3. A missing or wrong checksum stops the script non-zero; nothing is extracted and `current` is unchanged. Each
   download names its size and shows its progress in a terminal, or with `OPS_CONSOLE_PROGRESS` set. One that drops or
   stands still for `OPS_CONSOLE_STALL_SECONDS` (30) goes on from where it stopped, five tries in all; then the script
   stops non-zero and says why. A file the server refuses is asked for once. The script also runs from a folder that is
   gone.
4. Any other OS or CPU, musl Linux, or macOS before 13.5 stops the script non-zero and names the reason. A shell under
   Rosetta on Apple silicon installs the arm64 build.
5. Installing over a version keeps the current and the previous version folders and removes older ones.
6. `OPS_CONSOLE_NO_LINK` makes no link, adds nothing to PATH and prints no PATH hint. `OPS_CONSOLE_NO_ADMIN` runs
   `ops-console admin off`.
7. A first install at a terminal at the machine (not over SSH; on Linux with a display) asks whether to install the
   Desktop app too, then starts the console (asking for the sudo password while Administrator access waits) and opens
   it. `OPS_CONSOLE_DESKTOP=1` installs the Desktop app without asking, `OPS_CONSOLE_NO_DESKTOP` never asks and
   `OPS_CONSOLE_NO_OPEN` leaves it closed. The Desktop app is checked against `checksums.txt` too: macOS copies it to
   `~/Applications/Ops Console.app`, Linux saves the AppImage in `~/Applications` with a `.desktop` entry that handles
   `ops-console://`. The release also has a `.deb` for Debian and Ubuntu, which installs to `/opt/Ops Console`; the
   script leaves it to the operator, since it needs sudo. The app is named Ops Console on every OS (`Ops Console.app`,
   `Ops Console.exe`, the Linux menu entry); only its download files and the Linux program are `ops-console-desktop`.
8. `irm <install url>/install.ps1 | iex` installs on Windows x64 or arm64 (arm64 takes its own build): the zip is
   checked against `checksums.txt`, unpacked to `%LOCALAPPDATA%\ops-console\versions\<version>`, `current` is a
   directory junction, and `%LOCALAPPDATA%\ops-console\bin` (holding `ops-console.cmd`) joins the user's PATH. It hashes
   with .NET so Windows PowerShell 5.1 started from pwsh works. Downloads behave as in 3. On Windows 11 arm64 it takes
   the x64 build when a release has no arm64 one, and says so. A version that is running cannot be replaced: the script
   says to run `ops-console stop`, then install again. The first install asks, starts and opens as in 7, and the Desktop
   app's installer runs silently after its checksum matches.

### Package managers

9. `brew tap narrowananth/ops-console <repo url>` (and `brew trust` where Homebrew asks), then `brew install
   ops-console`, installs only the Brew entry command on macOS and Linux. The formula keeps the release tarball,
   a `checksums.txt` line and the install script from the tarball.
10. The Brew entry command installs the formula's version when no app is installed or the installed one is older, then
    runs the command typed with the same arguments, stdin and exit code. Its own messages go to stderr. An installed
    version equal to or newer than the formula's runs as is: it never downgrades. After an install over a running
    daemon it stops and starts the daemon on the new version.
11. Through the entry command, `update` and `uninstall` act on the installed app with no version check. With no app,
    `uninstall` says nothing is installed and exits 0, and `update` installs first, then updates.
12. Every install the entry command makes sets `OPS_CONSOLE_NO_LINK`, so no `~/.local/bin` link shadows it. A link made
    earlier still works, and a shell that finds it first skips the version check. It also sets `OPS_CONSOLE_NO_DESKTOP`
    and `OPS_CONSOLE_NO_OPEN`: the release folder holds no Desktop app, and `brew test` runs the command on a terminal
    where nobody answers a question. A first install at a terminal still starts the console, and asks for the sudo
    password while Administrator access waits.
13. A failed install prints the script's message, runs no command, leaves the installed version and exits non-zero. A
    Rosetta Homebrew on Apple silicon (an x64 formula tarball on arm64 hardware) refuses to install and says the native
    Homebrew is needed.
14. `brew uninstall` removes only the command; the formula's notes say to run `ops-console uninstall` first. The notes
    also name the Desktop app's cask.
15. Scoop: `scoop bucket add ops-console <repo url>`, `scoop install ops-console`. The manifest keeps the zip
    unextracted and its entry command (`scripts/scoop/entry.ps1`) behaves as the Brew entry command does, installing
    into `%LOCALAPPDATA%\ops-console` with the same three variables.
16. `npx ops-console` installs the release the package names with the install script the package carries, then starts
    and opens the console; `npx ops-console <command>` installs when no app is installed and runs the command. It never
    compares versions with an installed app, and `uninstall` with none says there is nothing to remove and exits 0. A
    first install may still ask about the Desktop app. Nightlies are on npm under the `nightly` tag. The AUR package
    `ops-console-bin` carries the release tarball for x86_64 and aarch64 and the Brew entry command.

### Service manager and CLI

17. `ops-console start` registers the daemon with the Service manager and returns once `GET /api/health` answers. If it
    does not answer within 15 seconds (`OPS_CONSOLE_START_TIMEOUT_MS`), it unloads the job, prints what this start wrote
    to the log (past 60 lines the first 40 and the last 20) and exits non-zero. A running daemon is reported and the
    command exits 0. While Administrator access waits, `start` in a terminal asks for the password first.
    - macOS: `~/Library/LaunchAgents/dev.ops-console.plist` (`RunAtLoad`, `KeepAlive`) in `gui/<uid>`, running the
      `Ops Console.app` bundle of the bundled Node so macOS names it Ops Console.
    - Linux: a systemd user unit `ops-console.service` (`Restart=always`, `WantedBy=default.target`) in
      `~/.config/systemd/user`, whatever `XDG_CONFIG_HOME` says. `start` first imports `DISPLAY`, `WAYLAND_DISPLAY`,
      `XAUTHORITY` and `DBUS_SESSION_BUS_ADDRESS` into the user manager. With no user manager it runs the daemon
      detached, says it will not start at login, and writes `daemon.pid`; `stop` ends that pid only while it runs the
      daemon's own script.
    - Windows: a Task Scheduler task `ops-console`, at logon, with no window, through a VBScript wrapper that starts the
      daemon again when it stops unless `stop-requested` is in the data folder. `start` deletes that file.
18. `ops-console stop` unloads and disables the job, so the daemon stays stopped across logins. On Windows it calls
    `POST /api/daemon/stop` and waits; only a daemon that does not answer or has not ended after 25 seconds is ended by
    force (one UAC prompt when it runs elevated).
19. `ops-console status` prints running or stopped with pid, version, port and health; it exits 0 running, 3 stopped.
    `--json` prints one object: `running`, `pid`, `version`, `port`, `health`, `data_dir`, `log_file`, `service`
    (`manager`, `state`) and `resources` (the daemon's resource levels, or null).
20. `ops-console open [app] [--browser]` opens the console signed in with the Session token from the runtime file. It
    opens the Desktop app when one is installed; a browser app named, `--browser`, `OPS_CONSOLE_BROWSER` or the browser
    saved with `ops-console browser <name>` opens a browser instead. With the daemon stopped it says to run `start` and
    exits 1. On Linux the terminal shows none of the browser's own messages.
    - Every user of the computer can read a command line, so the token is on none. The browser gets a page in
      `open-pages/` in the data folder (mode 0600), which sends it on to
      `http://127.0.0.1:<port>/#token=<token>&page=<path>` and holds nothing else. The page is deleted after a minute;
      one left behind goes at the next `open` or daemon start.
    - `open` prints the signed-in link to open by hand when the browser may not read the page: a snap or a Flatpak, a
      default browser it can't tell or that does not open HTML files, the `$BROWSER` of a Session's terminal, or a
      running daemon of an older version. It prints the link too when the page can't be written or the browser does not
      start.
21. `ops-console browser [<name>|default|show]` remembers, forgets or shows that browser (`browser.json`).
    `browser setup [--yes]` checks for a Chrome the Browser panel can run; on Linux with none it prints the package
    manager's install command and with `--yes` runs it under sudo. `browser open <url>` inside a Session's terminal
    (known by `OPS_CONSOLE_PROCESS_ID`) opens the address in that Session's Browser panel, elsewhere in this machine's
    browser.
22. `ops-console logs` follows the daemon log, where each control character but a new line and a tab is written as its
    code (`\u001b`). `ops-console --version` prints the installed version.
23. `ops-console uninstall` stops the daemon, removes the Service manager entry, the install folder and the link (on
    Windows its `bin` from the user's PATH), and prints the data and log folders it left. On macOS and Linux it first
    turns Administrator access off when the daemon runs; with the daemon stopped, the stored sudo password stays in the
    Keychain. It leaves the Desktop app installed.
24. `ops-console serve [--port <n>]` runs the installed daemon in the terminal with the service's environment, less
    `OPS_CONSOLE_LOG_FILE`, since it leaves the service's log alone. It forwards Ctrl-C and SIGTERM, exits with the
    daemon's code, and refuses while a daemon holds the data folder.
25. `ops-console service install|status|restart|uninstall`: `install` registers and starts the daemon as `start` does
    (or says it is already installed and current); `status` prints `Status:`, `Unit:` and `Logs:`, on Linux also
    `Memory protection:` and `OOM score:`, plus `[<state>] <detail>` and a `Next:` fix for a problem, exiting 0 only when
    fine; `restart` starts it again on the installed version; `uninstall` removes the registration and keeps data, logs
    and `service.env`.
26. `ops-console service protect [--undo] [--yes]` on Linux, not as root, writes systemd drop-ins named
    `90-ops-console-protect.conf` so the OOM killer ends agents before the daemon: with one `sudo` call `MemoryLow=2G`
    on `user.slice`, `user-<uid>.slice` and `user@<uid>.service` (with `OOMScoreAdjust=-900`); as the operator
    `DefaultOOMScoreAdjust=200`, `app.slice` `MemoryLow=1536M`, `init.scope` `MemoryLow=256M` and the unit's
    `OOMScoreAdjust=-900`. It offers to protect `tailscaled` and SSH too, with `MemoryLow=512M` on `system.slice` and
    `MemoryLow=256M` and `OOMScoreAdjust=-900` on each of their units. It prints every file, asks `Apply these
    settings?`, and takes back its own drop-ins when `sudo` fails. `--undo` removes them, keeping a shared one while
    another user's remains.
27. On Linux the daemon raises every process it starts, and their children, to `oom_score_adj` 300 when lower.
28. `service.env` in the data folder holds `KEY=VALUE` lines the daemon adds to its environment at each start: literal
    values, `#` comments, `export ` allowed. Quotes keep spaces, `#` and line breaks, and the last line for a name wins.
    A value here wins over the one the Service manager passed. It cannot set `PATH`, `OPS_CONSOLE_DATA_DIR`,
    `NODE_COMPILE_CACHE` or `UV_THREADPOOL_SIZE`; the daemon logs the names it ignored. The CLI reads `OPS_CONSOLE_PORT`
    from it before the shell's and passes over one that is not a port. It survives installs, updates and uninstall.
29. Work commands call the running daemon's API with the Session token and exit 1 when it is down; `--json` prints the
    daemon's answer. In text from the daemon each control character prints as its code (`\u001b`), in `--json` too, so a
    title or a reply can't control the terminal; new lines and tabs stay in longer text. `feedback`, `theme`,
    `admin` and `trace summary` print names and the daemon's text the same way.
    - `session list [--repo] [--archived] [--limit] [--json]`, `session start <repo|path|none> [--branch] [--new-branch]
      [--title] [--model] [<message>|-] [--wait]`, `session send <id> <message|-> [--wait]` (a working Session queues
      it), `session show <id> [--messages <n>]`, `session configure <id> [--model] [--effort] [--access] [--title]`,
      `session archive|unarchive|read|unread <id>`. `--wait` prints the reply and exits 0 done, 1 failed, 3 waiting on
      the operator; with `--json` it prints `session`, `reply` and `outcome`. With no `--branch` a Session starts from
      the Repo's current branch, else its default one; `none` starts one with no Repo. `session list` shows 50 (at most
      200) and `session show` the last 10 messages, unless told otherwise.
    - `repo list`, `repo add <path>`, `repo rename|hide|unhide <repo>`, `repo remove <repo>
      [--keep-sessions|--delete-sessions]`; a Repo with Sessions needs one flag. A Repo is named by id, name or a path
      inside it.
    - `usage [cost|tokens|limits] [--range today|7d|30d|90d|all]`, `cost` over `7d` by default.
    - A mistyped command, option or value exits 2.
30. `ops-console admin on|off|status`, `theme …` and `policy …` are covered under Administrator access, Themes and the
    Managed policy.

### Daemon start and life

31. The daemon listens on `127.0.0.1:<port>` only: 4545, or `OPS_CONSOLE_PORT`. `/api/*` is REST, `/ws` the event
    socket, `/browser/<id>`, `/browser/<id>/devtools`, `/processes/<id>` and `/server-terminals/<id>` the sockets of a
    browser tab, its DevTools, a Session process and a terminal on a server, and every other path the built UI, where a
    GET for an unknown route gets `index.html`. A socket on any other path is dropped. Each socket is pinged every 20
    seconds and closed when it missed the last ping. A JSON body may hold 2 MB. A taken port ends the daemon with a log
    line naming it. The console page runs only script files the daemon serves and inline scripts of the console's own,
    loads no `<object>` or `<embed>`, and no other site can frame it. `/agent-page.html` holds a page an agent wrote (an
    `html_render` page or an MCP app) in a sandbox with an origin of its own, so its scripts reach neither the console
    page nor its storage.
32. A request whose `Host` is not a loopback name gets 403 `host_not_allowed`; one with `Sec-Fetch-Site: cross-site` or
    a non-loopback `Origin` gets 403 `cross_site`, except a browser tab that opens `/`, as the page of 20 does, since a
    browser counts a file as another site, and a frame that loads `/agent-page.html`, as a page in it does when it
    reloads itself. A request with no Session token gets 401 `unauthorized`, `/api/health` too; a socket without it is
    refused. A GET may carry a Media ticket in its place. Routes that read or save a file a client names refuse
    Server-internal files with `server_internal_file`.
33. At start the daemon writes `runtime.json` (`pid`, `port`, `version`, `started_at`, a new Session token) with mode
    `0600` once the port is open; a clean stop removes it. One a crash left is deleted, with `open-pages/`, once the new
    daemon holds the lock and before it listens.
34. `daemon.lock` holds the pid and when that process started. A live holder stops the new daemon before it opens
    `state.db`, with a log line naming the folder and the pid. A dead pid, or a live pid that started at another time,
    is taken over. When the OS can't say when a live pid started, the lock counts as held. A clean stop removes the
    lock.
    - The CLI, the Desktop app and a Linux terminal's `$BROWSER` program send the Session token, and the CLI the sudo
      password, only while the process `runtime.json` names is alive and is the one that took the lock. Otherwise no
      daemon runs, as far as they can say. A lock from an older version that lacks the start time goes by pid alone.
    - When the OS can't say when that process started, a CLI command sends and changes nothing, prints "Could not check
      that process <pid> is the Ops Console daemon, so nothing was sent to it and nothing was changed:" with the reason,
      and exits 1.
    - Before each request to the daemon, the Hosted bridge and the Console tools bridge ask `GET /api/health` with no
      token and a random `x-ops-console-challenge`. The 401 carries `x-ops-console-proof`, the challenge's HMAC-SHA256
      keyed with the Session token. A program without the right proof gets nothing more, and the agent reads that the
      console is not running. They do not ask the OS: on Windows that starts PowerShell, which held a run's first tool
      call for 18 seconds and more.
35. An empty data folder gets `state.db` with every migration; a later start applies only new ones. A failing migration
    rolls back, the daemon exits and the log names it. A `state.db` that is corrupt or not a database stops the start
    with one line: the file, how to start over, where the pre-update copy is, and `ops-console doctor`.
36. After migrations and before the port opens, every registered start-up recovery runs in order. Start-up work that
    could pile up goes into the Start-up queue, which opens 3 seconds after the port, runs two tasks at a time in order
    with a 1-second rest after each, and logs a task that throws.
37. A scheduled job runs at each slot; one whose slot passed while the daemon was stopped runs once at start, through
    the Start-up queue. A job that throws is logged and runs at its next slot.
38. An unhandled rejection is logged once by its text and the daemon keeps running; an uncaught exception is logged
    before Node stops. The log named by `OPS_CONSOLE_LOG_FILE` rotates past 10 MB by copy and truncate, keeping three
    copies. The log never holds the Session token or a Keychain value.
39. A command run with a timeout or an abort gets a process group of its own. On macOS and Linux the group gets SIGTERM,
    then SIGKILL two seconds later; on Windows the tree is killed at once.
40. `GET /api/settings` returns every registered key, stored or default. `PATCH /api/settings` validates each key with
    its schema: an unknown key or bad value is 400 `validation_failed` naming it and nothing is written; a key the
    Managed policy locks is 409 `setting_locked` unless the value is the policy's own. A setting the policy names but
    leaves unlocked only replaces the default. `settings.updated` names the keys after the commit.
41. Lists page with `limit` (50, at most 200) and `cursor`; `meta.next_cursor` is null on the last page. A WebSocket
    event goes out only after its transaction commits.

### Keychain

42. Each Keychain `get`, `set` and `delete` waits at most 60 seconds, then fails 503 `keychain_timeout`; a late answer is
    dropped. At most two calls are out at once, a call that starts while a wait shows fails at once, values read or
    written stay in daemon memory, and the daemon starts with 16 libuv threads.
43. A call pending past 10 seconds shows a banner above every page, "Keychain is waiting for its password prompt" with
    "Answer it on this machine.", and the Keychain row reads waiting since the oldest pending call. Both clear when no
    call is pending. Every open browser and a reload show it; a restart clears it.
44. A run that hits `keychain_timeout` ends failed with the Keychain message, shown above its Session's message box
    until its next run or a restart.
45. On Windows a value too long for one Credential Manager item is split over `<key>`, `<key>#1` and on (1,000 UTF-16
    characters a part), read back whole and deleted together. On Linux with no Secret Service, saving a secret fails
    503 `keychain_unavailable` naming GNOME Keyring or KWallet.
46. Any stored secret, or a string inside a stored JSON secret, may be an `op://vault/item/field` Secret reference. The
    Keychain keeps the reference, also when the rest of its item is saved again; each reader gets the secret through the
    1Password CLI, held in memory five minutes. `op` starts with the operator's `OP_*` variables
    and the ones that say where its files, the 1Password app and a proxy are, and no other.
47. Keychain handover, macOS only: the first start of a new version runs the previous version's app to take its items
    and writes them under the new app. The previous app is the one `keychain-owner.json` records, else the candidate in
    another `versions/` folder whose executable changed last. Before anything is taken it must pass three checks: its
    real path is inside another version folder, `/usr/bin/codesign --verify --strict` passes on its bundle within 10
    seconds, and its `CFBundleIdentifier` equals this app's.
48. A failed check refuses the handover: no `take`, no write, `keychain-owner.json` as it was, one `WARN` log line, and
    no fallback to another candidate. A recorded owner whose executable is gone is no refusal: this app is recorded and
    nothing moves. The refusal lives in daemon memory; `keychain.handover_refused` fires once, the Keychain row shows
    "Handover refused: previous app failed its check" with the reason, and the next start checks again.
49. A failed write during the handover puts the items back with the previous app's `put`. A call for an item the
    handover still has to move waits up to 90 seconds for it, then fails `keychain_timeout`. The handover reads the
    keys from `keychain-manifest.json` (names only); with no manifest the previous app scans the keychain once and the
    console writes the manifest.

### Linux, Windows and macOS differences

50. Data and logs: macOS `~/Library/Application Support/ops-console` and `~/Library/Logs/ops-console`; Linux
    `$XDG_DATA_HOME/ops-console` (`~/.local/share`) and `$XDG_STATE_HOME/ops-console` (`~/.local/state`); Windows
    `%LOCALAPPDATA%\ops-console\data` and `\logs`. `OPS_CONSOLE_DATA_DIR` wins. On macOS and Linux the data folder has
    mode 0700: the daemon creates it so and sets it on an existing one at each start. When that fails it logs a warning
    and starts. On Linux `ops-console start` gives the log folder mode 0700 the same way, with no warning when it fails.
51. Openers: `open`, `xdg-open` (under systemd through `systemd-run --user --scope`, so `stop` leaves it), and `rundll32
    url.dll,FileProtocolHandler` on Windows. A failed open shows the link to copy. For its page (20) the CLI names the
    default browser to `open`, which it reads with `osascript`, on Linux reads which browser `xdg-open` would start
    with `xdg-mime`, and on Windows starts the default browser's program, which it reads from the registry. Choose
    folder uses `osascript`, `zenity` or `kdialog`, or the PowerShell dialog; with none it says to type the path.
52. Terminals run `$SHELL` (zsh on macOS, bash on Linux when unset), on Windows `pwsh` when found, else Windows
    PowerShell. The PowerShell the CLI and the installer run, and the one the daemon reads processes, ports and
    Credential Manager or opens the folder dialog with, gets no `PSModulePath` from the console, since one left by
    `pwsh` breaks Windows PowerShell's own modules.
53. Claude Code's sign-in is read from its Keychain item on macOS and from `<config dir>/.credentials.json` on Linux and
    Windows. Programs that exist only as `.cmd` run through `cmd.exe /d /s /c` with each argument escaped; MCP helpers
    on Windows are registered as the bundled `node.exe` on the script.
54. Local tools and Connector programs install by the first route the OS has. With none, the row shows the manual way
    and no Install.
    - macOS: Homebrew.
    - Windows: winget. When it fails, or has no such program, the program's own release checked against its checksum,
      but not when the operator cancelled winget or a policy blocks it. An elevated daemon installs a portable package
      for the whole machine, since winget refuses one for the user there.
    - Linux: Homebrew when present; else, with Administrator access on, the distribution's package through `apt-get`,
      `dnf` or `pacman`; else AWS's own build for the AWS CLI or the program's own checked release. With Administrator
      access off, a program only the distribution has says to turn it on.
55. Listeners come from `ss -ltnp`, `lsof` or `/proc/net/tcp` on Linux and `Get-NetTCPConnection` on Windows; the
    process tree on Windows from the CIM table. `list_keychain_items` and `read_keychain_secret` read the Secret Service
    through `gdbus` and Credential Manager through PowerShell.
56. Start at login reads the launchd job, the systemd unit or the task. On Linux and Windows it can be switched (an
    Action Log row per switch); on macOS the row opens Login Items and a switch is 409. Full Disk Access shows only on
    macOS, as on, off with Open System Settings, or "off · dev build" under `pnpm dev`, and nothing when the daemon
    cannot read it. Local tools themselves are in `mcp-servers.md`. The stall warning ignores a window in which the
    machine slept, by wall clock against monotonic clock.

### Administrator access

57. Administrator access is on by default for every install. `ops-console admin off`, Turn off, or
    `OPS_CONSOLE_NO_ADMIN` at install turns it off, and that holds across updates until `admin on`. On Linux and macOS
    turning it off deletes the stored password first; when the Keychain does not delete it, Administrator access stays
    on and the error says so.
58. Linux and macOS: the grant is the sudo password, checked with `sudo -S -k -v` and stored as `admin:sudo-password`.
    That `sudo` is `/usr/bin/sudo`, else `/run/wrappers/bin/sudo` (NixOS), else the first on PATH. Where
    `sudo -n true` already works, none is stored. With no terminal at install the state is `waiting_for_password`: the
    next `start` or `open` in a terminal asks, and a banner with a Masked field shows on every page. Every process the
    console starts finds `admin-bin` (a `sudo` wrapper running `sudo -A`, and an askpass helper, mode 700) first on PATH
    with `SUDO_ASKPASS` set.
59. Windows: one UAC prompt registers the task with highest privileges, so the daemon and all it starts run elevated. A
    refused prompt leaves `waiting_for_approval`; the daemon starts unelevated and the banner and next `start` ask again.
60. `admin on [--password-stdin]`, `admin off`, `admin status` (exit 0 on, 3 off, 4 waiting or not working). A wrong
    password stores nothing. The terminal echoes nothing of the password, from before the prompt shows. Once it is
    typed, the CLI checks again that the daemon is the one that holds the data folder, as `start` and `open` do; when it
    has stopped, the password is sent nowhere. `start` and `open` in a terminal ask again when the stored password stops
    working. `admin on` and `admin off` start a stopped daemon; `admin status` with no daemon exits 1.
61. The agent's instructions say it is on and how: `sudo -A <command>` on Linux and macOS, running as Administrator on
    Windows, or that it waits for the operator. When sudo stops accepting the stored password, the row reads "not
    working" and "sudo no longer accepts the stored password: enter it again.", with a Masked field, Save and Turn off;
    the banner says sudo no longer accepts the password the console keeps.

### Updates

62. The daemon follows the Update track of the version it runs: Stable (tagged releases) or Nightly
    (`<x.y.z+1>-nightly.<yyyymmdd>.<run>` prereleases). It reads the newest release 10 seconds after start and every 10
    minutes, through `releases/latest`'s redirect or the nightly pointer, asking GitHub's API only for a tag not seen.
    It reads nothing in a development build. An unreachable GitHub is reported and the last answer kept.
63. Update automatically (`updates.auto_update`) is on by default and installs a newer release of the track by itself.
    An update waits while any agent run goes: auto-update always waits; Update with runs going asks Update anyway or
    Wait until idle; Update now in the waiting card installs at once. A failed automatic install is not retried; Try
    again is.
64. An install may name another track or an exact version. An older version needs `allow_downgrade` and is refused when
    the database holds a migration that version does not know (`current` goes back).
65. Before the restart the daemon copies `state.db` with SQLite's online backup to `db-backup/<id>`,
    installs, and restarts through the Service manager. A watcher waits up to 10 minutes for the new version to answer;
    if it does not, the daemon stops, the copy replaces the database, `current` points back, the old version starts,
    and `update-rollback.json` makes its next start show the update as failed with the reason. A new version that
    answers removes the copy. When its start changed the tables, the copy stays as `db-backup/before-<version>` until
    the daily clean-up finds it 3 days old or the next update starts. A copy that cannot be kept is a warning in the
    log. A start that changes no table keeps none, and neither does a first install.
66. The first start on a new version shows an Updated to vX notice with whether auto-update did it and a link to the
    notes; closed, it stays closed.
67. `ops-console update [<version>] [--channel stable|nightly] [--allow-downgrade] [--yes]` follows the same rules from
    the CLI, through the installed version's install script with `OPS_CONSOLE_NO_OPEN` and `OPS_CONSOLE_NO_DESKTOP`. It
    restarts a running daemon only with `--yes` or a yes at the prompt; with no terminal it installs and leaves the old
    daemon running, saying how to restart. The copy and the rollback watcher apply as in 65.
68. A Managed policy may turn updates off (`mode: off`: status `disabled`, nothing checks or installs, the CLI and the
    Desktop app refuse with its message), keep every install on Stable (`allowNightly: false`), or name an HTTPS mirror
    feed. A policy the CLI or Desktop app cannot use turns their updates off and says why.

### Desktop app

69. Launching the Desktop app attaches to the daemon from the runtime file (34) and loads its UI signed in, as
    `ops-console open` does. With none answering it runs the installed `current` command's `start` with the login
    shell's PATH (read with `$SHELL -ilc` within 5 seconds; Windows skips it), showing "Starting Ops Console…". No
    console installed shows Install, the install command to run by hand, and Try again; a start that fails shows what
    `start` printed. Install runs the same script without a terminal, so it asks nothing, shows its progress and last
    lines, then attaches as above; a failed install shows all it printed and can be tried again. Quitting the app stops
    a running install.
70. Once attached, the app asks the daemon's health every 5 seconds. A daemon that stops answering is started again
    through the installed command, after half a second doubling to at most 10 seconds, without end. From the third failed
    start a recovery page says why, shows what `start` printed, offers Try again, Copy details, Quit and the app's own
    update when one is known (else the releases page), and says the app keeps trying. The main window shows it while it
    has no console to show; beside a console it is a window of its own. The Service manager still owns the daemon, and
    it keeps running after the app quits. A development run never starts a daemon.
71. A page that lost its token asks the app to sign in again: the app loads the same page with the current token, or
    keeps "Run `ops-console open` to sign in." when the token did not change.
72. Desktop links: `ops-console://sessions/<id>[?message=<id>]` opens the Session (with that message in view) and
    `ops-console://pull-requests/<repo id>/<number>` the pull request, in the main window, through the page's router
    once it is ready. Ids match `[A-Za-z0-9_-]{1,128}` and the number is a positive whole number; anything else opens
    nothing. One app runs at a time: a second launch hands over its link, or brings the window up, and quits.
73. A page of the same console the UI opens (a Session window, a browser tab window) opens as an app window; an http or
    https page opens in the default browser; anything else opens nothing.
74. Open in a window, in the Session header, opens `/session-window/<id>`: the Session alone, one window per Session,
    also as a pop-up in a plain browser. While it is out, the Sessions page shows "This Session is open in its own
    window." with Show the window and Bring it back. Links in it to other pages open in the window that opened it.
75. Menus: App (macOS only: About, Check for Updates…, Settings…, Services, Hide, Quit), File (Close Window on macOS,
    else Settings… and Quit, named Exit on Windows), Edit (with Paste as Text, Cmd/Ctrl+Shift+V), View (reload,
    DevTools, Custom frontend items, zoom, full screen), Window and Help (Docs, Show the Daemon Log, Restart the Daemon,
    Report an Issue, and off macOS Check for Updates… and About). Settings… is Cmd/Ctrl+, and opens Settings. On Windows
    and Linux, Alt pressed and released alone opens the menu. Menus, dialogs and status pages follow the console's
    Language setting, English where the app has no text.
76. In the Desktop app, Check for Updates… opens Settings › About at the Desktop app section and runs the check there.
    The row follows it: Checking…, up to date, a version to Download, Downloading…, Restart once it is ready, or why
    this copy cannot update, with a link to Releases. The row's own Check for Updates does the same.
77. The app's own updates: a packaged app checks its track's feed 15 seconds after launch, every hour, 15 seconds after
    the machine wakes, and once more two minutes after a failed background check. A newer build downloads in the
    background unless the connection is metered (Windows cost Fixed or Variable, NetworkManager Metered yes or
    guess-yes; macOS reads unmetered), where Settings › About says it is paused with Download. A failed background
    download waits 24 hours once. Restart installs. An install that has not taken five minutes after its restart is
    flagged. The track (Stable or Nightly) is chosen per device; moving to the other track checks at once.
78. A copy that cannot update never checks in the background and says why: a development run,
    `OPS_CONSOLE_DISABLE_AUTO_UPDATE`, a Linux build that is neither the AppImage nor installed from the `.deb`, an
    unsigned macOS build, or a Managed policy that turned updates off. An update of the `.deb` asks for the password
    once; without it the update stays ready and Settings › About shows the error.
79. The app reports its update state to `PUT /api/desktop-app` every 5 seconds and on each change. Settings › About in a
    browser on this machine shows "Desktop app on <machine>" while a report is under 15 seconds old, with Check,
    Download or Restart; the app runs each action on its next report.
80. Custom frontend (View › Use Custom Frontend…): the UI from a development server on this machine, the LAN or the
    tailnet, which must prove the Ops Console Vite plugin's key, or from a build folder with `index.html`. A native
    trust prompt shows the key's fingerprint for a new address off this machine, and for a saved address, a loopback one
    too, that answers with another key; the first use of a loopback address asks nothing. A public host is refused, and
    the prompt warns of a plain HTTP address on the LAN. A saved source that is missing, or answers with another key, at
    launch shows the daemon's own UI and stays saved. Only the UI's files change source: `/api`, `/ws`, `/terminals`,
    `/server-terminals`, `/browser`, `/processes`, `/mcp`, `/oauth` and `/.well-known` stay the daemon's. A server that
    goes away shows a page with Try again and Use bundled frontend; a folder reloads when its `index.html` changes.
    Restore Bundled Frontend, there while a source is saved, goes back.
81. On macOS the app can be the default browser, and opens HTML files too. A web page it gets opens a pull request of an
    imported Repo on its page (Settings › Diffs & pull requests › Open pull requests in Ops Console, on by default),
    else a tab in the open Session's Browser panel when that panel shows, else a new Session with no Repo browsing it.
    Links wait until the page is ready.
82. SnapShot (Cmd+Shift+Option+S, Ctrl+Shift+Alt+S; Settings › General, Desktop app only, on by default) opens the OS's
    screenshot tool and puts the capture in the open Session's Draft, with the front window's accessibility text as
    `snapshot-text.txt` on macOS and Windows (cut at 200,000 characters). A tool that saves the capture to a file gets a
    path in a temporary folder only the operator can open, deleted afterwards. macOS missing Screen Recording or
    Accessibility shows the console's own dialog with Open System Settings and Take without text. No open Session says
    to open one.
83. A right click in a text field opens the console's own menu with up to five spelling suggestions, Add to Dictionary,
    Cut, Copy, Paste and Select All; on a link Copy Link, on a selection Copy. A Files tab row drags out as the file
    when it is an existing regular file.
84. On Linux the window and the System theme follow the desktop portal's dark mode, GNOME's 12/24-hour clock sets the
    Locale time format, and middle-click paste follows `gtk-enable-primary-paste`. A link, a second launch or a
    SnapShot brings the window to the front past Windows' focus rule.

### Sign-in, shell and display

85. Opening `/#token=<token>` stores the token in local storage and removes it from the address bar; `&page=<path>`
    names the page to show. In a browser that already has a token, one the daemon does not accept changes neither that
    token nor the page. A stored token the daemon refuses is cleared. With no token, or a refused one, the page shows
    "Run `ops-console open` to sign in."; with no daemon answering, "The console daemon is not running. Run `ops-console
    start`.". The page reloads when the daemon's version changes.
86. The sidebar's top row has the logo and the name, or the logo alone with icons only. In the Desktop app on macOS the
    traffic lights have a strip of their own above that row; in full screen macOS hides them and the strip goes. Every
    row of the sidebar is 36 px high with an 18 px icon, the icons in one column under the logo and the names in one
    under its name; with icons only, the logo and every row are 36 px squares. Below it the sidebar groups Work
    (Sessions, Pull requests, Monitor) and Set up (Repos, Integrations, Servers, Skills), with the Resource notice, the
    Update card, Running, the account usage card, Settings, the theme and collapse buttons and the version line at its
    foot. A page link opens the address it had when last left; `/` opens the last page visited. Every page's top row has
    one height and one line under it. In the Desktop app on Windows and Linux the window buttons sit at the right end of
    that row, the page's own buttons stop before them, and the line runs on under them.
87. The Update card shows when an update is due and auto-update is off, waiting, installing or failed: Update and What's
    new, Update now while waiting, Updating to vX, the error with Try again. The version line opens the version panel:
    installed and latest, last check with Check now, notes, Update automatically and Update ("Update to vX when idle"
    while runs go).
88. Settings › Appearance › Display size: Small (80%), Medium (90%, the default) or Large (100%), kept per browser in
    `ops-console-ui-scale` and applied before first paint with CSS `zoom` on the root. Pointer and box reads convert to
    console pixels; a terminal draws unzoomed with its font scaled.

### Release

89. A `v*.*.*` tag builds `ops-console-darwin-arm64.tar.gz`, `-darwin-x64`, `-linux-x64`, `-linux-arm64`,
    `ops-console-win32-x64.zip` and `-win32-arm64.zip` with one `checksums.txt`, installs and starts each on its own
    OS's runner, and only then publishes. The packages in each archive are the versions and hashes `pnpm-lock.yaml`
    pins, only those `pnpm-workspace.yaml` allows run an install script, and a build that installed any other version
    fails. The Windows archives carry Microsoft's C++ runtime beside each native module that needs it, since Windows
    does not come with it. The Linux archives need glibc 2.35 or newer. Only the jobs that publish the release or push a
    branch can write to the repository, and every action runs at a pinned commit. Nothing else starts a build by itself:
    running the workflow by hand is a dry run, which builds and tests every artifact and publishes nothing, or with
    `nightly` set publishes a nightly from that commit. The Desktop installers (dmg and zip per Mac architecture, NSIS
    for Windows x64 and arm64, a deb and an AppImage for Linux x64 and arm64) and electron-updater's feed join the same
    release; signing comes from the environment, else macOS is signed ad hoc. The AppImage carries its own FUSE library,
    so it needs only `fusermount3`, which desktop distributions have. The `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD`
    secrets sign the macOS app with a Developer ID under the hardened runtime; `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`
    and `APPLE_TEAM_ID` beside them notarize it; `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` sign the Windows installers.
    Each of these secrets reaches only the step that signs, on the OS it signs for. The job checks what it signed. When
    the only failed jobs of a tag's run are ones GitHub found no runner for, `runner-retry.yml` re-runs them, up to the
    run's fifth attempt; a Release run started by hand is not retried. The `MAC_RUNNER` repository variable moves the
    darwin-arm64 build and the macOS Desktop job to a self-hosted runner with that label, run by a macOS user of its own
    that never logs in, with `OPS_CONSOLE_PORT` set; unset, they run on `macos-latest`. On that runner each job works in
    an empty home folder of its own in the runner's temp folder, with its own keychain, and removes both at the end,
    also when it fails, so no job finds what an earlier one left there. That user has no launchd GUI domain and no login
    keychain, so there the arm64 smoke unlocks the job's keychain and starts the installed daemon directly, without
    launchd or admin access.
90. Before publishing, each Windows installer is checked for its architecture, feed size and sha512 (and signature when
    signed), installed silently, run 15 seconds and uninstalled. On Ubuntu 26.04 of each architecture apt installs the
    deb with nothing else, the installed app and the AppImage each show a window for 15 seconds, and apt removes the deb.
91. After publishing a stable release, the job renders the formula (four tarballs), the Desktop cask and both Scoop
    manifests, installs the formula from a local tap, runs `brew audit --strict`, `brew style` and its test, then
    commits them to `main`. A failure fails that job and leaves the release up. npm (stable and nightly) and the AUR
    (stable) publish only when their token or key exists.
92. Release notes group commits by area, fixes and unnamed last, drop merges and housekeeping, and link every commit
    since the last release of the same track. `RELEASE_WEBHOOK_URL` announces a release to Discord or Slack.
93. `desktop-macos-preview.yml`, run by hand on a branch, builds the macOS dmgs and keeps them 14 days as an artifact.
94. `pnpm check` runs lint, the site and scripts tests, and typecheck and tests in every package, never downloading
    Electron. `pnpm install` sets up a husky pre-push hook that runs it on the machine that pushes, and a failure stops
    the push. When the branch differs from `origin/main` only in the site and docs, it runs `pnpm check:site`: lint and
    the site's tests. The hook refuses a commit that is not the one checked out, and a folder with uncommitted changes.
    Files that passed the full check are not checked again (the last 50 sets), and a push that only deletes branches
    checks nothing. The install also sets git's `core.sshCommand`, when the checkout has none, to send keepalives:
    GitHub closes an SSH connection that is silent while the checks run. No check runs on GitHub by itself. `ci.yml`,
    run by hand, runs `pnpm check` on macOS, and on Linux and Windows the typecheck, the backend and CLI tests, page
    tests and a drive of the running daemon. `runner-retry.yml` re-runs its jobs that GitHub found no runner for in the
    same way.

### More on starting, updating and the Desktop app

95. A stop that takes over 20 seconds ends the daemon with exit code 1. A Managed policy the daemon cannot enforce, such
    as one that names an unknown setting or a value its schema refuses, stops the start with exit code 78.
96. An update is refused, before anything stops, when the disk cannot hold the database copy of 65: the size of
    `state.db` and its WAL plus 5%, and 256 MB free besides.
97. While an update restarts the daemon, the page reads "Ops Console is restarting on v<version>. This page reloads by
    itself."
98. On macOS and Linux the Desktop app's first launch links the installed `ops-console` into `~/.local/bin`, when
    nothing is there and no other `ops-console` is on PATH. It tries once, so a link the operator removes stays removed.
    The `ops-console` row in Settings › About removes only a link the console made, and Install there makes it again.
99. A Desktop page that crashes reloads after half a second, at most three times a minute. Closing the last window quits
    the app, except on macOS.

## Settled

- **One port, loopback only**: UI and API on `127.0.0.1:4545` (ADR 0003). `pnpm dev` runs the backend on 4556 and Vite
  on 4555, proxying `/api`, `/ws`, `/terminals`, `/server-terminals`, `/browser` and `/processes`; its Keychain service is
  `ops-console-dev`.
- **Token**: 32 random bytes, base64url, new each start; REST sends `Authorization: Bearer`, the socket sends
  `["ops-console", "<token>"]` as subprotocols so it stays out of URLs.
- **Install folder**: `~/.ops-console` (`%LOCALAPPDATA%\ops-console` on Windows) with `versions/<version>` and `current`.
  The tarball carries its own Node 24, native modules built for it, the built backend and frontend and the launcher.
  It leaves out what the daemon never reads: source maps, type declarations, debug symbols, native modules' sources and
  their builds for other systems.
  The system Node is never used.
- **Store**: one SQLite file, WAL, `foreign_keys`, `busy_timeout` 5000, `STRICT` tables, uuid text ids, ISO UTC times,
  enums in `shared/` only (ADR 0001).
- **Wrapper around the install script**: Homebrew, Scoop, npm and the AUR install an entry command; the app stays in the
  home folder so launchd, the version-folder check and self-update are the same for every route (ADR 0008).
- **Service manager per OS**: launchd, the systemd user manager, Task Scheduler. A Windows service would run outside the
  user's session and miss Credential Manager.
- **Keychain**: `@napi-rs/keyring` on every OS, the term meaning the OS secret store (ADR 0004). No plain-file fallback.
- **Handover check**: path, `codesign` and bundle id; no `cdhash` pin, since a new Node makes a new `cdhash`. A refusal
  never retries and is never stored.
- **Administrator access scope**: only processes the console starts get password-free `sudo`; no `sudoers` rule
  (ADR 0015).
- **Desktop app holds no daemon**: it starts and restarts the installed one through `ops-console start` and loads the UI
  the daemon serves (ADR 0016).
- **Update guard**: one update's database copy at a time, a 10-minute window to answer, and rollback by the old
  version's files.
- **Kept copy is a hard link**: the watcher that deletes the update's copy runs from the old version, so the new one
  gives the file a second name before it answers. It takes no more disk until the first name goes.

## Not required

- **Signed or notarized builds**: releases are ad hoc until the signing secrets exist; files fetched with `curl` carry no quarantine flag.
- **Backups beyond the update copy**: the operator copies `state.db` while the daemon is stopped.
- **A command that goes back to a kept copy**: the operator stops the console and puts the file in place of `state.db`.
- **Two first runs of an entry command at once**: the second may fail; the operator runs it again.
- **Removing the app on `brew uninstall`**: Homebrew has no uninstall hook.
- **Start at login with no systemd**: the detached daemon runs until logout.
- **Exact job timing**: a job runs within a few seconds of its slot.
- **Window size and position across Desktop launches**, and Session windows across a reload of the Sessions page.
- **A Desktop update request across a daemon restart**: lost; the operator asks again.

## Safety

- The install scripts need no sudo, write only under the home folder, and install nothing without a matching checksum.
- The daemon binds loopback, checks `Host` and `Origin`, and needs the Session token on every route and socket. The
  token is in `runtime.json` (mode 0600), which an agent run's commands can read as the operator (ADR 0003, ADR 0006).
  Other users of the computer can open no file in the data folder, and the token is on no command line.
- The console page's script rule (31) leaves styles, pictures, frames and requests open, because themes, messages and
  the Inspector load them from other addresses. The UI from a Custom frontend or a development server carries no such
  rule.
- `POST /api/daemon/stop` sits behind the token, so a run that reads it can stop the daemon.
- Administrator access widens what a run may do: system packages, files and services, with nothing asked first. No
  page or API answer returns the password; each command keeps its Action Log row.
- The Desktop app's renderers are sandboxed with context isolation and no Node; its bridge calls are taken only from the
  main window's page. A Custom frontend server must prove its key, and the trust prompt is native so a page cannot fake
  it.

## Database

`settings` (`key`, `value` JSON, `updated_at`): a row only once a key is changed. The Administrator access choice is the
key `admin`, `on` by default. Files in the data folder this area owns: `runtime.json`, `daemon.lock`, `daemon.pid`
(detached Linux), `stop-requested` (Windows), `service.env`, `keychain-owner.json`, `keychain-manifest.json`,
`admin-bin/`, `db-backup/`, `open-pages/`, `update.json` (the update under way), `update-rollback.json`, `browser.json`.
See `backend/src/db/schema.ts`.

## API

Success bodies are `{ data }`, `{ data, meta }` for lists, or 204. Errors are `{ error: { code, message } }`; `message`
never holds a secret.

| Status | Code | When |
| ------ | ---- | ---- |
| 400 | `validation_failed` | bad body, query or params; `message` names the fields |
| 401 | `unauthorized` | missing or wrong token |
| 403 | `host_not_allowed` | `Host` not a loopback name |
| 403 | `cross_site` | cross-site `Sec-Fetch-Site`, except a tab opening `/` or a frame loading `/agent-page.html`, or a foreign `Origin` |
| 404 | `not_found` | no such row or `/api` path |
| 409 | `invalid_state` | the state does not allow the action |
| 409 | `setting_locked` | the Managed policy locks the key |
| 409 | `desktop_app_absent` | no Desktop app report in the last 15 seconds |
| 502 | `upstream_failed` | an outside system or CLI failed |
| 503 | `keychain_timeout` | a Keychain call passed its limit |
| 503 | `keychain_unavailable` | Linux with no Secret Service |
| 500 | `internal` | unexpected; the log has it |

- `GET /api/health` → `{ status: "ok", version, started_at }`.
- `GET /api/settings`, `PATCH /api/settings` `{ "<key>": value }`.
- `GET /api/updates` → `UpdateState`: `current`, `channel`, `latest`, `tracks`, `status` (`dev | disabled | unknown |
  up_to_date | available | waiting | updating | failed`), `checked_at`, `error`, `auto_update`, `runs_going`, `updated`,
  `policy`, `continue_after_restart`, `rolled_back`. `POST /api/updates/checks` `{ channel? }` reads now. `POST
  /api/updates` `{ when: "now" | "idle", channel?, version?, allow_downgrade? }` → 202; 409 `invalid_state` in a
  development build, with updates off, nightly refused, same version, or a downgrade not allowed; 502 when the newest
  release cannot be read.
- `GET /api/terminals/keychain-wait` → `{ waiting, since, pending }`; `GET /api/terminals/keychain-handover` →
  `{ refused, reason }`.
- `GET /api/terminals/start-at-login` → `{ os, on, dev_build }` (`on` null before `start`); `PUT` `{ on }` (409 on macOS
  or before `start`, 502 when the switch fails); `POST /api/terminals/start-at-login/settings` opens Login Items. `GET
  /api/terminals/disk-access` → `{ granted, app_path }`, `POST /api/terminals/disk-access/settings`.
- `GET /api/machine/admin` → `{ on, state, os, mechanism: "sudo" | "elevated_task", problem }`, `state` one of `on | off
  | waiting_for_password | waiting_for_approval | not_working`; `PUT` `{ on, password?, record_only? }` writes an Action
  Log row; 409 for a wrong password or a refused UAC prompt. Turned on with no password where sudo needs one, the choice
  is kept and the state waits.
- `POST /api/daemon/stop` → 202 `{ stopping: true }`, an Action Log row and `stop-requested`, then a SIGTERM-like stop.
- `PUT /api/desktop-app` `{ state }` → `{ actions }`; `GET /api/desktop-app` → `{ state, seen_at }` or null;
  `POST /api/desktop-app/requests` `{ action: "check" | "download" | "install" }` → 202, the same action twice runs once.
- WebSocket `/ws`, envelope `{ event, at, data }`, server to client only: `settings.updated { keys }`,
  `update.changed { status }`, `keychain.wait_changed { waiting, since, pending }`,
  `keychain.handover_refused { refused, reason }`, `desktop_app.changed { app }`.

## UI

- **Sign-in panel** and **daemon-down panel**: one line each (85).
- **Keychain banner** above every page during a wait, no close button. **Administrator access banner** with a Masked
  field while the password waits, or a UAC ask on Windows.
- **Settings › General › On this machine**: Start at login (switch, or Open Login Items on macOS), Administrator access
  (on, off, waiting or not working, the OS mechanism named, Turn on or Turn off; while it waits or does not work, a
  Masked field with Save, or Approve (UAC) on Windows), Keychain (asks each time, waiting since, or Handover refused
  with the reason; no control), Full Disk Access (macOS only).
- **Settings › Appearance › Display**: the Display size segmented control.
- **Settings › About**: the daemon's version and updates, the Desktop app section in the app (track, state, Download,
  Restart, the metered pause, why it cannot update) or "Desktop app on <machine>" in a browser, and the `ops-console`
  command row in the app (link, Remove, Add to PATH).
- **Desktop status page** (before the UI loads): Starting Ops Console…, not installed, the daemon did not start, or the
  dev backend is not running, each with Try again. **Recovery page**: 70.

## Tests

- `cli/test/install.test.ts`, `install-ps1.test.ts`: 1-8. `brew-entry.test.ts`, `brew-formula.test.ts`,
  `scoop-manifest.test.ts`: 9-15. `release-scripts.test.ts`: 16, 90-92. `scripts/pipeline.test.mjs`: 89, 94.
- `cli/test/cli.test.ts`, `cli-linux.test.ts`, `task-scheduler.test.ts`, `service-files.test.ts`: 17-23, 25, 67.
  `follow-log.test.ts`: 22. `open-page.test.ts`: 20. `daemon.test.ts`: 34. `serve.test.ts`: 24. `service-env.test.ts`,
  `protect.test.ts`: 25-28. `work-commands.test.ts`: 21, 29. `feedback.test.ts`, `theme.test.ts`: 29. `admin.test.ts`:
  57-60. `update-channels.test.ts`: 20-21, 64-65, 67-68. `paths.test.ts`, `powershell.test.ts`: 50, 52.
- `backend/test/daemon.test.ts`, `api.test.ts`, `ws.test.ts`, `startup-queue.test.ts`, `scheduler.test.ts`,
  `defects.test.ts`: 31-41. `daemon-stop.test.ts`: 18. `http-transport.test.ts`: 32. `crashed-daemon.test.ts`: 34.
  `kept-copy.test.ts`: the kept copy in 65.
- `backend/test/keychain-timeouts.test.ts`, `keychain-wait.test.ts`, `keychain-platforms.test.ts`,
  `secret-references.test.ts`: 42-46. `keychain-handover.test.ts`, `keychain-handover-state.test.ts`: 47-49.
- `backend/test/platform.test.ts`, `listeners.test.ts`, `os-keychains.test.ts`, `install-routes.test.ts`,
  `machine.test.ts`, `loop-lag.test.ts`, `claude-credentials-file.test.ts`: 50-56. `admin-access.test.ts`: 57-61.
- `backend/test/updates.test.ts`: 62-66. `release-channels.test.ts`: 62, 64-65, 68, 96. `desktop-app.test.ts`: 79.
- `desktop/test/attach.test.ts`, `shell-and-daemon.test.ts`: 69-71, 98-99. `install-console.test.ts`: 69.
  `links.test.ts`, `open-policy.test.ts`: 72-73. `menu.test.ts`: 75. `updates.test.ts`, `metered.test.ts`: 77-78.
  `app-report.test.ts`: 79. `custom-frontend.test.ts`: 80. `snapshot.test.ts`: 82. `text-menu.test.ts`,
  `drag-out.test.ts`: 83. `linux-desktop.test.ts`: 84. `builder-config.test.ts`: 89.
- `frontend/e2e/shell.spec.ts`: 85-86. `updates.spec.ts`, `desktop-and-updates.spec.ts`: 76, 79, 87.
  `session-window.spec.ts`: 74. `desktop-native.spec.ts`: 82-83. `keychain-wait.spec.ts`, `keychain-handover.spec.ts`:
  43, 48. `display-size.spec.ts`: 88. `managed-policy.spec.ts`: 40. `dev-proxy.spec.ts`: the Vite proxy in Settled.

## Rejected

- **App in the Cellar or Scoop's folder**: moves the Service manager's target on every upgrade and turns off self-update.
- **The system Node**, **`node:sqlite`**, **two ports in production**, **the token in a query string**.
- **A daemon inside the Desktop app**: native modules would need Electron's ABI and two daemons would fight over the data
  folder. **The UI bundled in the app**: it would drift from the daemon's API.
- **A `sudoers` `NOPASSWD` rule** or **a root daemon**: root for every program, or for the browser and MCP servers.
- **Pinning the previous app's `cdhash`**, **trying the next candidate after a failed check**, **an override to hand
  over anyway**.
- **winget for the console itself**: each release would need a pull request to `microsoft/winget-pkgs`.
- **A plain-file secret store where no Secret Service runs**: readable by every process of the user and copied to
  backups.
