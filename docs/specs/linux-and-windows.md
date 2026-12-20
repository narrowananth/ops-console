# Linux and Windows

**Status:** shipped
**Design:** none. Accounts & Privacy keeps its rows. Full Disk Access shows only on a Mac.

## Problem

Ops Console installs and runs only on a Mac. An operator on Ubuntu or another Linux desktop, or on Windows 10 or 11,
can't install it. The UI is already a web page any browser opens. What ties the console to macOS is the daemon and its
CLI: the installer, launchd, the Keychain handover, the `open`, `osascript` and `security` commands, the zsh default and
the macOS folder layout.

## Behavior

1. `curl -fsSL <install url> | sh` installs on Linux x64 and arm64 (glibc) the same way it does on macOS: the tarball
   for that OS and CPU, checked against `checksums.txt`, unpacked to `~/.ops-console/versions/<version>`, with
   `current` and the `~/.local/bin/ops-console` link. Any other OS or CPU is refused by name.
2. `irm <install url>/install.ps1 | iex` installs on Windows x64. It checks the zip against `checksums.txt`, unpacks it
   to `%LOCALAPPDATA%\ops-console\versions\<version>`, points the `current` junction at it, and adds
   `%LOCALAPPDATA%\ops-console\bin` (holding `ops-console.cmd`) to the user's PATH. The install itself needs no
   administrator; an interactive first install then turns on Administrator access (`administrator-access`).
3. Every CLI command (`start`, `stop`, `status`, `open`, `logs`, `update`, `uninstall`, `--version`) works on all
   three OSes and prints the same lines.
4. On Linux, `start` writes a systemd user unit (`ops-console.service`, `Restart=always`, `WantedBy=default.target`),
   enables it and starts it, so the daemon starts at login and again if it stops. `stop` stops and disables it.
5. On Linux with no systemd user manager (a container, WSL without systemd), `start` runs the daemon as a detached
   process and says it will not start at login. `stop` ends that process.
6. On Windows, `start` registers a Task Scheduler task `ops-console` that runs at logon, restarts on failure and has no
   window, then runs it. `stop` asks the daemon to stop itself through `POST /daemon/stop`, which leaves `stop-requested`
   in the data folder so the task's wrapper does not start it again, and disables the task. The next `start` deletes the
   file.
7. The daemon keeps its data and logs in each OS's own place. macOS: `~/Library/Application Support/ops-console` and
   `~/Library/Logs/ops-console`. Linux: `$XDG_DATA_HOME/ops-console` (default `~/.local/share/ops-console`) and
   `$XDG_STATE_HOME/ops-console` (default `~/.local/state/ops-console`). Windows: `%LOCALAPPDATA%\ops-console\data`
   and `%LOCALAPPDATA%\ops-console\logs`. `OPS_CONSOLE_DATA_DIR` still wins.
8. Secrets live in the OS secret store: the login Keychain on macOS, the Secret Service (GNOME Keyring or KWallet) on
   Linux, Credential Manager on Windows. Every secret is masked as before.
9. On Windows, a value too long for one Credential Manager item is split across `<key>`, `<key>#1`, `<key>#2` and so on,
   and read back whole. Deleting the key deletes every part.
10. On Linux with no Secret Service running, saving a secret fails with `keychain_unavailable` and a message naming
    GNOME Keyring or KWallet. Nothing is written in plain text.
11. The Keychain handover between versions runs only on macOS. On Linux and Windows the items belong to the user, and a
    new version reads them with no handover.
12. A link, a sign-in page or a file opens with the OS's own opener: `open` on macOS, `xdg-open` on Linux, the URL
    handler on Windows. A failure to open shows the link to copy, as today.
13. Choose folder opens the OS's folder dialog: `osascript` on macOS, `zenity` or `kdialog` on Linux, the PowerShell
    folder dialog on Windows. A Linux desktop with neither one, or a headless machine, says to type the path.
14. Terminals open the operator's shell: `$SHELL` on macOS and Linux (zsh on macOS and bash on Linux when it is unset);
    on Windows `pwsh` when it is installed, else Windows PowerShell. The login environment read runs only where there
    is a POSIX shell.
15. The relay and the Signed-in check read Claude Code's sign-in where Claude Code keeps it on that OS: the Keychain item
    on macOS, `<config dir>/.credentials.json` on Linux and Windows. A missing file reads as no sign-in.
16. The Codex driver finds the pinned Codex binary for Linux and Windows (`codex.exe`) as well as macOS.
17. Accounts & Privacy shows Start at login on all three OSes, read from the systemd unit or the scheduled task.
    Full Disk Access shows only on macOS.
18. Local tools look in each OS's usual places: Homebrew folders on macOS, `/usr/bin` and `/usr/local/bin` on Linux,
    `%ProgramFiles%` and the PATH on Windows. nginx logs come from `/var/log/nginx` on Linux.
19. The agent imports another app's saved passwords from the OS secret store on every OS (`linux-windows-parity`).
20. Releases build and publish `ops-console-darwin-arm64.tar.gz`, `ops-console-darwin-x64.tar.gz`,
    `ops-console-linux-x64.tar.gz`, `ops-console-linux-arm64.tar.gz` and `ops-console-win32-x64.zip`, all in one
    `checksums.txt`. Each is installed and started on its own OS's runner before the release is published.
21. Nothing changes for a Mac: same files, same launchd job, same handover, same Homebrew tap.

## Settled

- **UI**: stays the React web app in the operator's browser on every OS. No native UI toolkit.
- **Linux target**: glibc x64 and arm64, Ubuntu 22.04 and later as the reference. musl (Alpine) is not built.
- **Windows target**: x64, Windows 10 1809 and later. arm64 waits for demand.
- **Service manager**: launchd on macOS, the systemd user manager on Linux, Task Scheduler on Windows. One CLI seam
  picks it from the OS.
- **Install folder**: `~/.ops-console` on macOS and Linux; `%LOCALAPPDATA%\ops-console` on Windows, where `current` is a
  directory junction, since a symlink needs Developer Mode.
- **Secret store**: `@napi-rs/keyring` on every OS. The term Keychain in the console means the OS secret store.
- **Windows split size**: 1,000 UTF-16 characters a part, under Credential Manager's 2,560-byte cap.
- **Opener on Windows**: `rundll32 url.dll,FileProtocolHandler <url>`. It takes the URL as one argument and runs no
  shell.
- **Homebrew**: macOS and Linux; Windows has a Scoop bucket (`linux-windows-parity`).
- **Detached daemon's pid file** (Linux with no systemd): `stop` ends the pid in `daemon.pid` only when that process
  runs the daemon's own script. After a reboot the pid may belong to another of the operator's programs, and `stop` must
  not end it.
- **Windows window**: the task runs the daemon through a small VBScript wrapper so no console window shows. The wrapper
  starts the daemon again when it stops, unless `stop-requested` is in the data folder. Windows still ships VBScript;
  moving off it is later work.
- **Windows `.cmd` programs**: `npx`, `az` and other programs that exist only as `.cmd` run through `cmd.exe /d /s /c`
  with each argument escaped, so an argument's metacharacters stay literal. A program with an `.exe` runs directly.
- **MCP helpers on Windows**: registered as the bundled `node.exe` on the helper's script, since Claude Code and Codex
  can't start a `.cmd`. A server run with `npx` is registered as `cmd /c npx …`, as Claude Code's docs advise.
- **Update**: the in-app Update runs `install.ps1` on Windows and `install.sh` elsewhere, and restarts through the Service
  manager, including the detached daemon on Linux.
- **Openers under systemd**: a browser, editor or file manager the daemon opens on Linux under systemd starts through
  `systemd-run --user --scope`, so `stop` and Update leave it running. The daemon's own children still end with it.
- **Unit folder**: always `~/.config/systemd/user`, whatever the shell's `XDG_CONFIG_HOME`, since the systemd user manager
  and the daemon don't see the shell's value.
- **Linux build host**: Ubuntu 22.04, so the native modules need no newer glibc than the reference release has.
- **DevTools frontend**: built once on Linux in the release and shared with every OS's package, since it is static files.

## Not required

- **A plain-file secret fallback on Linux** when no Secret Service runs. Saving fails, and the operator starts
  GNOME Keyring or KWallet.
- **Windows arm64 and Linux musl builds**: the installer refuses them by name.
- **Mobile**: a phone can't run the daemon. A remote client needs its own decision against ADR 0003.
- **Start at login with no systemd** (item 5): the daemon runs until logout.
- **Loader variables cleared for the MCP helpers on Windows**: a helper registered as `node.exe` runs with the
  environment Claude Code or Codex gives it, `NODE_OPTIONS` included. Any program of the user can read Credential
  Manager on Windows, so clearing them would protect nothing there.

## Safety

Runs run as the operator on every OS, and stored secrets are masked wherever they show. Administrator access, on by
default, widens this (`administrator-access`, ADR 0015).

## API

### `GET /terminals/start-at-login`

Unchanged shape. `on` is read from the systemd unit's enabled state on Linux and from the task's enabled state on
Windows. It is `null` where neither exists yet.

### Errors

| Status | Error code             | When                                                   |
| ------ | ---------------------- | ------------------------------------------------------ |
| 503    | `keychain_unavailable` | Linux with no Secret Service, when a secret is read or written |

## UI

Accounts & Privacy hides the Full Disk Access row off macOS. The message for a failed folder dialog names the OS's tool.
Text that says "this Mac" in the daemon's messages says "this machine".

## Rejected

- **Rebuild the UI on NSH (longbridge/nsh)**: a native UI framework for eight platforms. Our UI already runs in every
  desktop browser, so a rewrite of `frontend/` would gain nothing on Linux or Windows. NSH doesn't touch the daemon,
  where the macOS ties are.
- **Electron or Tauri shell**: a second app to sign and update, for a page the browser already shows.
- **A Windows service**: runs outside the user's session, so it can't reach the user's Credential Manager, git
  credentials or browser.
- **WSL as the Windows answer**: the operator's repos, browser and credentials live on the Windows side.
- **Plain files for secrets where no secret store runs**: any process of the user reads them, and they end up in
  backups (ADR 0004).

## Glossary

- **Keychain**: the OS secret store the console keeps secrets in: the login Keychain on macOS, the Secret Service on
  Linux, Credential Manager on Windows.
- **Service manager**: what keeps the daemon running and starts it at login: launchd on macOS, the systemd user manager
  on Linux, Task Scheduler on Windows.

## ADR

- **ADR 0004, Secrets in the OS secret store**: rewritten in place. Secrets live in each OS's own store through one
  adapter. The handover and `codesign` checks are macOS only. On Windows a long value is split across items. No
  plain-file fallback.
- **ADR 0008**: notes that the Homebrew tap is macOS only. Linux and Windows install through their scripts.

## Seams

- **CLI against fake service managers** (`launchctl`, `systemctl`, `schtasks` fakes on PATH): 3, 4, 5, 6.
- **Windows command escaping, unit**: the `.cmd` and MCP helper rows of Settled.
- **Installer scripts against a local release folder**: 1, 2.
- **Path resolution, unit**: 7.
- **Keychain adapter with a fake entry**: 8, 9, 10, 11.
- **Platform helpers, unit, with the OS passed in**: 12, 13, 14, 16, 18, 19.
- **Claude credentials from a file, unit**: 15.
- **Backend + SQLite**: 17.
- **Release workflow on each OS's runner**: 20, 21.

## Out of scope

- A mobile client, which needs remote access past ADR 0003. It gets its own spec.
- A winget manifest of the console itself.
- Code signing for Windows (Authenticode) and Linux packages (`.deb`, `.rpm`).
- A Windows no-window launcher that does not use VBScript.
