# Administrator access

**Status:** shipped
**Design:** Accounts & Privacy, On this machine. A new Administrator access row beside Start at login.

## Problem

Ops Console runs as the operator's user. The agent can't read or change anything outside that user's rights: system
files, system services, other users' data, `apt` or `dnf` installs, or `C:\Windows` and HKLM on Windows. The operator
wants the console to have administrator power on every OS by default, so a run can do anything the machine's
administrator can.

## Behavior

1. Administrator access is on by default on every OS, for every install (script, Homebrew, Scoop, with or without a
   terminal). Only `ops-console admin off`, Turn off in the console, or `OPS_CONSOLE_NO_ADMIN=1` at install turns it off,
   and that choice is kept across updates and reinstalls until `admin on`.
2. "On" needs the operator's one-time grant, which the OS requires.
   - **Linux and macOS:** an install with a terminal asks for the sudo password, without echo, checks it with
     `sudo -S -k -v` and stores it in the OS secret store under `admin:sudo-password`. Without a terminal, or with the
     prompt skipped, the state is `waiting_for_password`. The next `ops-console start` or `open` in a terminal asks, and
     the console shows a banner with a Masked field on every page until it is given. Where `sudo -n true` already
     succeeds, admin works at once with no password stored.
   - **Windows:** the install, or the next `ops-console start`, raises one UAC prompt that registers the `ops-console`
     task with highest privileges. A refused prompt leaves the state `waiting_for_approval`: the daemon still starts
     unelevated, and the banner and the next `start` ask again.
3. `ops-console admin on`, `admin off` and `admin status` turn it on, off, or read it on every OS. `admin on` asks the
   same way as the installer, or reads the password from stdin with `--password-stdin`. A wrong password stores nothing
   and says so. `admin status` exits 0 when on, 3 when off and 4 while it waits for the password or approval or the password stopped working.
4. **Linux and macOS with it on:** every agent run, Session process (Terminals), integration CLI, Setup tool command and
   tool install the console starts finds a `sudo` first on its PATH, from `admin-bin` in the data folder, and gets
   `SUDO_ASKPASS` set to the askpass helper. That `sudo` runs the system's `sudo -A`. The helper reads the password from
   the OS secret store and hands it only to `sudo`. A run's `sudo apt install …` works with no prompt, and so does
   `sudo -A …` where a login shell put the system's `sudo` first on PATH. Programs the operator starts outside the console
   still ask for the password.
5. **Windows with it on:** the daemon runs elevated, and so does everything it starts. That covers runs, Terminals and
   installs. `ops-console stop`, `update` and `uninstall` raise no UAC prompt: the CLI asks the daemon to stop itself
   through `POST /daemon/stop`, and the daemon writes `stop-requested` in its data folder so the task's wrapper does not
   start it again. Only a daemon that doesn't answer, or hasn't ended after 25 seconds, is ended by force through UAC.
6. The agent's instructions say Administrator access is on, and what that means on this OS: on Linux and macOS, run root
   commands as `sudo -A <command>`; on Windows, the agent runs as Administrator.
7. Each command a run executes keeps its Action Log row, as before. The stored password is a stored secret: it shows as
   `[redacted]` wherever it would reach the operator, including in a run's output.
8. Accounts & Privacy shows Administrator access as on, off, waiting or not working, with the OS's mechanism named.
   - **Turn off** deletes the stored password (Linux, macOS) or re-registers the task without highest privileges
     (Windows, one UAC prompt), and restarts the daemon.
   - **Turn on**, on Linux and macOS, takes the password in a Masked field, checks it, and stores it. On Windows it raises
     the UAC prompt.
9. A password that stops working, for example after the operator changes it, makes the askpass helper fail. `sudo` then
   fails with its own error, and Administrator access reads "password no longer accepted" with Turn on to re-enter it.
10. Linux tool installs with Administrator access on and no Homebrew use the system package manager (`apt-get` or `dnf`)
    for the programs it carries. Otherwise they use the existing routes.
11. `ops-console uninstall` turns Administrator access off first.
12. macOS behaviour is unchanged when Administrator access is off.

## Settled

- **Default:** on, at interactive install, as the operator chose.
- **Scope on Linux and macOS:** only processes the console starts get password-free `sudo`. No `sudoers` rule, so the
  operator's other programs still ask.
- **Scope on Windows:** the console's task runs with highest privileges (`RunLevel HighestAvailable`). UAC has no per-call
  elevation a background process could answer, so the whole daemon is elevated.
- **Where the password lives:** the OS secret store, key `admin:sudo-password`, like every other secret (ADR 0004).
- **No blocks:** an admin command runs without asking, like every other command (ADR 0006).

## Not required

- Scoping the stored password on Linux to the console alone. The Secret Service lets any process of the user read it,
  the same as every other secret the console keeps there.
- Root for the daemon process itself on Linux and macOS. Only commands run through `sudo` are root.

## Safety

This widens what a run can do. A run can now change the operating system, other users' files and system security
settings. A prompt-injected run can do the same. The console asks nothing first (ADR 0006). The Action Log and masking
are unchanged.

## API

### `GET /machine/admin`

`{ data: { on: boolean, os: "darwin" | "linux" | "win32", mechanism: "sudo" | "elevated_task", problem: string | null } }`

### `PUT /machine/admin`

Body `{ on: boolean, password?: string }`. `password` is required to turn on for Linux and macOS. It writes an Action Log
row before it runs.

| Status | Error code         | When                                                    |
| ------ | ------------------ | ------------------------------------------------------- |
| 400    | `validation_failed` | `on: true` with no password on Linux or macOS          |
| 409    | `invalid_state`     | the password is wrong, or the UAC prompt was refused   |

### `POST /daemon/stop`

No body. Answers `202` with `{ data: { stopping: true } }`, writes an Action Log row and `stop-requested` in the data
folder, then stops the daemon the way a `SIGTERM` does. The CLI uses it on Windows for every stop, elevated or not.

## Rejected

- **A `sudoers` `NOPASSWD: ALL` rule:** simpler, but it gives every program of the operator's user root, not just the
  console.
- **Running the daemon as root (Linux, macOS):** it would own its files as root and run the browser and every MCP server
  as root.
- **Asking at each admin command:** safer, but runs would stop for the operator, against ADR 0006.

## Glossary

- **Administrator access:** the console's power to run commands as the machine's administrator: password-free `sudo` for
  what it starts on Linux and macOS, an elevated daemon on Windows. On by default at interactive install.

## ADR

- **ADR 0015, Ops Console has administrator access by default:** the decision, the scope and the trade-off above.

## Seams

- **CLI against fake `sudo` and `schtasks`:** 1, 2, 3, 11.
- **The `sudo` wrapper and askpass helper, unit, with a fake system `sudo`:** 4, 9.
- **Backend + SQLite, `/machine/admin`:** 6, 7, 8, 9.
- **Linux install routes, unit:** 10.
- **`/daemon/stop` and the task's stop file, backend unit and CLI against fake `schtasks`:** 5.
- **Release dry run and e2e:** an admin command runs on the macOS, Linux and Windows runners, which allow passwordless
  `sudo` and admin.

## Out of scope

- A per-command allowlist of admin commands.
