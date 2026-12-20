# Linux and Windows parity

**Status:** shipped
**Design:** none. Accounts & Privacy and Integrations keep their rows; the words name each OS's tool.

## Problem

After `linux-and-windows`, the console installs and runs on Linux and Windows, but several features still work only on a
Mac. Installing a Local tool or a Connector's program is refused, the Browser panel finds no Local servers on Windows,
the agent can't import another app's saved password, and Start at login can only be changed on macOS. An operator on
Linux or Windows should find every feature a Mac operator has, apart from the ones that exist only because of macOS.

## Behavior

1. Install on a Local tool or Connector program installs it with the OS's package manager: Homebrew on macOS, Homebrew on
   Linux when it is installed, and winget on Windows. Lines stream to the row as they do today, and a failure shows its
   last line with Try again.
2. A program the package manager doesn't carry is installed from its own release (a GitHub release binary into the user's
   bin folder, or `npm install -g`), checked against the release's checksum where one is published. A program with no
   route on that OS shows how to install it by hand, and no Install button.
3. Linux with no Homebrew: Install says to install Homebrew on Linux from brew.sh, or shows the program's own route from
   item 2. With Administrator access on, the system package manager is used too (`administrator-access`).
4. The Browser panel lists Local servers on every OS: on Linux from `ss -ltnp`, else `lsof`, else the kernel's
   `/proc/net/tcp` tables, with each process's working folder from `/proc/<pid>/cwd`; on Windows from `Get-NetTCPConnection` with the owning process, and
   the Session's own servers found through the process tree.
5. Local databases found on this machine include listeners on Linux and Windows, read the same way as item 4.
6. The Terminals process tree, used to stop a process with its children and to name what runs, works on Windows through
   the CIM process table.
7. The agent's `list_keychain_items` and `read_keychain_secret` work on Linux through the Secret Service and on Windows
   through Credential Manager, returning names without secrets and a Secret placeholder for a read, as on macOS.
8. Accounts & Privacy turns Start at login on and off on Linux (enables or disables the systemd unit) and Windows (enables
   or disables the task). macOS keeps its Open Login Items button.
9. The daemon's stall warning ignores a window in which the machine slept on every OS, by comparing the wall clock with
   the monotonic clock.
10. Under systemd, `ops-console start` imports the desktop session's `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY` and
    `DBUS_SESSION_BUS_ADDRESS` into the user manager before it starts the unit, so the folder dialog, the opener and the
    Secret Service reach the desktop.
11. `brew install ops-console` works on Linux: the formula carries the Linux tarballs. Windows has a Scoop bucket in this
    repository (`scoop bucket add ops-console <repo url>`, `scoop install ops-console`), rendered by the release.
12. Every `powershell.exe` the console or CLI starts gets no `PSModulePath`, and `install.ps1` hashes with .NET, so
    Windows PowerShell 5.1 started from pwsh still works.
13. CI runs the whole backend suite and the CLI suite on Linux and Windows, as well as on macOS.

## Settled

- **Not ported, because the feature exists only for macOS**: Full Disk Access, the Keychain handover and the Keychain
  wait for the login password. Each row shows only on macOS.
- **Package manager on Windows**: winget, user scope where the package allows it.
- **Package manager on Linux**: Homebrew on Linux; with Administrator access on, `apt-get` or `dnf` as well (`administrator-access`).
- **Keychain import on Linux**: the Secret Service's `SearchItems` over D-Bus through `gdbus`, no extra package.
- **Keychain import on Windows**: `CredEnumerate` and `CredRead` through PowerShell, with no secret printed outside the
  daemon's read.

## Not required

- **Local servers' working folder on Windows**: Windows doesn't expose another process's working folder without a native
  module. The panel matches servers to the Session through the process tree instead.
- **apt and dnf without Administrator access**: they need sudo.

## Safety

No change to what a run may do. The Keychain import keeps the macOS rules: names without secrets, a read returns a
placeholder, and the value never reaches the transcript.

## Seams

- **Package manager per OS, unit with a fake runner**: 1, 2, 3.
- **Listener readers per OS, unit with captured output**: 4, 5.
- **Process table per OS, unit**: 6.
- **Keychain import per OS, unit with captured `gdbus` and PowerShell output**: 7.
- **Backend + SQLite, Start at login route**: 8.
- **Unit**: 9, 12.
- **CLI against a fake `systemctl`**: 10.
- **Release workflow and formula/bucket render, unit**: 11. **CI matrix**: 13.

## Out of scope

- winget and `.deb` packages of the console itself.
