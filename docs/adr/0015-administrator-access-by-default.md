# Ops Console has administrator access by default

Administrator access is on by default on every OS and for every install. It goes off only when the operator says so:
`ops-console admin off`, Turn off in the console, or `OPS_CONSOLE_NO_ADMIN=1` at install. That choice is kept until
`admin on`. The OS still needs the operator's one-time grant, the sudo password or one UAC prompt, so until it is given
the console reads "waiting" and asks at the next terminal `start` and in a banner on every page.

- **Linux and macOS:** the installer checks the operator's sudo password with `sudo -S -k -v` and keeps it in the OS
  secret store as `admin:sudo-password` ([ADR 0004](0004-secrets-in-keychain.md)). The daemon writes a `sudo` wrapper and
  an askpass helper, mode 700, to `admin-bin` in its data folder. Everything the console starts finds that folder first
  on its PATH and gets `SUDO_ASKPASS` set to the helper: agent runs, Session processes (Terminals), integration CLIs,
  Setup tools and tool installs. The wrapper runs the system's `sudo -A`, and the helper reads the password and hands it
  only to `sudo`. A login shell can rebuild PATH with the system's `sudo` first, as macOS's `path_helper` does, so a run
  is told to use `sudo -A <command>`, which works through `SUDO_ASKPASS` either way. Programs the operator starts outside
  the console still ask for the password.
- **Windows:** the installer's one UAC prompt registers the console's task with highest privileges (`RunLevel
  HighestAvailable`), so the daemon and everything it starts run elevated. UAC has no per-call elevation that a
  background process could answer. Turning it on or off registers the task again, which takes one UAC prompt each
  time. `ops-console stop`, `update` and `uninstall` take none. A normal user can't end an elevated daemon, so the CLI
  asks it to stop itself through `POST /api/daemon/stop`, on `127.0.0.1` with the session token
  ([ADR 0003](0003-local-only-server.md)). The daemon writes `stop-requested` in its data folder, so the loop in the
  task's wrapper does not start it again, and exits; the next `start` deletes the file. Only a daemon that doesn't answer,
  or hasn't ended after 25 seconds, is ended by force, which for an elevated task takes one UAC prompt. `uninstall`
  deletes the task as the user and asks UAC only when Windows refuses.

Admin commands run without asking, like every other command ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). They
keep their Action Log rows, and no page or API answer returns the stored password. A password that stops working,
say after the operator changes it, makes the helper fail, `sudo` fails with its own error, and Settings › General says
sudo no longer accepts the stored password until the operator enters it again.

The trade-off is reach against risk. With it, a run can install system packages, edit system files, manage services and
read other users' data, which the operator wants from an ops agent. Since nothing asks first, a mistaken or
prompt-injected run can do the same damage to the operating system. Scoping the password-free `sudo` to the console's own
processes keeps the operator's other programs at their normal rights. A `sudoers` rule would not. It is hard to undo once
operators build runs that expect root.

## Considered Options

- **A `sudoers` `NOPASSWD: ALL` drop-in:** no stored password, but every program of the operator's user gets root.
- **The daemon running as root on Linux and macOS:** its data, browser and MCP servers would all run as root.
- **Asking at each admin command** (a sudo prompt, the macOS admin dialog or UAC): the operator approves each one, but runs
  stop and wait, which ADR 0006 rules out.
- **Off by default, opt in:** the safer default, which the operator declined.
- **On only after an interactive install:** a Homebrew, Scoop or scripted install would leave it off. The operator wants it
  on unless they turn it off, so a missing grant reads as waiting, not off.
- **A UAC prompt for each `stop`, `update` and `uninstall` on Windows:** the CLI would end the elevated task as
  administrator. It needs no route, but the operator would answer UAC for every restart.
