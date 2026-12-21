# Platforms

Ops Console does the same work on macOS, Linux and Windows. This page shows what differs: how it starts at login, where it keeps secrets, and how it installs missing programs.

## What differs

| | macOS | Linux | Windows |
| - | ----- | ----- | ------- |
| Supported | 13.5 or later, Apple silicon or Intel | glibc, x64 or arm64 | 10 1809 or later, x64 |
| Install | `install.sh` or Homebrew | `install.sh` or Homebrew | `install.ps1` or Scoop |
| Service manager | launchd | systemd user unit `ops-console.service` | Task Scheduler task `ops-console` |
| Secret store | Login Keychain | Secret Service (GNOME Keyring or KWallet) | Credential Manager |
| Administrator access | `sudo` with no prompt, for what the console starts | `sudo` with no prompt, for what the console starts | The console runs elevated |
| Installs missing programs with | Homebrew | Homebrew, else `apt-get` or `dnf`, else the program's release | winget, else the program's release |
| Terminals shell | Your login shell | Your login shell | PowerShell 7, else Windows PowerShell |
| Choose folder dialog | Finder | `zenity` or `kdialog`, else type the path | Windows folder dialog |
| Browser panel | Google Chrome | Google Chrome or Chromium | Google Chrome |
| Full Disk Access row | Yes | No | No |
| [Desktop app](/docs/desktop/) | dmg, or the Homebrew cask | AppImage | Installer, or Scoop |
| Default browser | The desktop app can be one | No | No |
| Add to PATH writes | `.zshrc` (or `config.fish`) | `.zshrc`, `.bashrc` or `config.fish` | Your user PATH |

Folders for each OS: [CLI and files](/docs/cli/#files-and-folders).

## Start at login

`ops-console start` registers the console with your Service manager, which starts it at every login and again if it stops. `ops-console stop` stops it until the next `start`. While it is stopped, no scheduled Scan runs.

<div class="os-tabs">
<div data-os="macOS">

1. Open Settings › General and find Start at login under On this machine.
2. Press Open Login Items.
3. Switch Ops Console on or off under App Background Activity.
4. If you switched it on, run `ops-console start`.

</div>
<div data-os="Linux">

In Settings › General under On this machine, press Turn on or Turn off in the Start at login row.

With no systemd user manager, as in a container or WSL without systemd, the console runs only until you log out. In WSL, set `systemd=true` under `[boot]` in `/etc/wsl.conf` and restart WSL.

</div>
<div data-os="Windows">

In Settings › General under On this machine, press Turn on or Turn off in the Start at login row.

</div>
</div>

## Secrets and the Keychain

The console keeps every password, key and token in your OS secret store, under the service `ops-console`, and never in a plain file.

<div class="os-tabs">
<div data-os="macOS">

Secrets go to your login Keychain. macOS may ask for your login password before the console reads one; answer it on the Mac, or runs that need the secret fail after 60 seconds. A banner shows while macOS is waiting.

</div>
<div data-os="Linux">

Secrets go to the Secret Service, which GNOME Keyring or KWallet provides. A desktop session runs one; a server or container usually does not. Start one before you save a password, or the save fails with `keychain_unavailable`.

</div>
<div data-os="Windows">

Secrets go to Credential Manager. A secret longer than 2,560 bytes is split across several items.

</div>
</div>

Wherever a stored secret would show, it reads `[redacted]`; see [Safety](/docs/safety/#secrets).

## Install a missing program

Integrations › On this machine lists Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az and nginx. Used by Connectors lists the programs Connectors need. A missing one has an Install button where your OS has a route, and Install N missing installs them all.

| OS | Route |
| -- | ----- |
| macOS | Homebrew |
| Linux | Homebrew when installed; else `apt-get` or `dnf` while Administrator access is on; else the program's own release into `~/.local/bin` |
| Windows | winget, for your user; else the program's own release |

A program with no route shows where to get it instead. Docker on Linux and Windows, and `slashdocs` everywhere, are installed by hand. Sync looks for programs again.

## Not built

Alpine and other musl Linux, and Windows on Arm. The installer refuses them by name.
