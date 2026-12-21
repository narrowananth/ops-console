# Troubleshooting

Find the message you see, then follow the fix. If yours is not here, the last section says what to send.

## Install fails

| Message | Fix |
| ------- | --- |
| `unsupported platform <os> <cpu>` | Musl Linux is not built. Use a [supported OS](/docs/install/#check-your-machine) |
| `needs macOS 13.5 or later` | Update macOS, then install again |
| `could not download <url>` | Check the network, and that `OPS_CONSOLE_VERSION` names a real release |
| `checksum mismatch` | Nothing was installed. Run the installer again |
| `this Homebrew is the Intel one` | Install the native Homebrew in `/opt/homebrew` |
| `cannot be replaced while it runs` (Windows) | Run `ops-console stop`, install again, then `ops-console start` |
| `running scripts is disabled on this system` (Windows) | Use the one-line `irm` install, or `powershell -ExecutionPolicy Bypass -File install.ps1` |

### The command is not found

<div class="os-tabs">
<div data-os="macOS and Linux">

`~/.local/bin` is not on your PATH. Add this line to `~/.zshrc` or `~/.bashrc`, then open a new terminal:

```
export PATH="$HOME/.local/bin:$PATH"
```

</div>
<div data-os="Windows">

The installer added the folder to your PATH, but open terminals still have the old one. Open a new terminal.

</div>
</div>

## The console won't start

| Message | Fix |
| ------- | --- |
| `did not answer within 15 seconds` | Read the log lines it prints. On a slow machine run `OPS_CONSOLE_START_TIMEOUT_MS=60000 ops-console start` |
| `port <n> is already in use` | Run `OPS_CONSOLE_PORT=4546 ops-console start` |
| `another daemon (pid <n>) is already running` | Stop the other console, then start again |
| `launchctl could not load` (macOS) | Run `ops-console stop`, then `ops-console start` |
| `systemctl --user could not start` (Linux) | Check `journalctl --user -u ops-console`, fix the cause, start again |
| `schtasks could not register` (Windows) | Run `ops-console stop`, then `ops-console start` |
| `No systemd user manager runs here` (Linux) | It runs until logout; see [Start at login](/docs/platforms/#start-at-login) |
| An update fails | Run `ops-console update` in a terminal to see the whole message |

Run `ops-console doctor` first: it names what is wrong and offers the fix. What its Service line can say:

| Service line | Fix |
| ------------ | --- |
| `not-installed`, `service-stopped`, `service-disabled` | Run `ops-console start`, or let the doctor start it again |
| `restart-pending` | The registration is from another version. `ops-console doctor --fix` starts it again |
| `user-manager-unavailable` (Linux) | Run `systemctl --user status` in a login session to check systemd user support |
| `linger-disabled` (Linux) | Run `sudo loginctl enable-linger "$(id -un)"` as your normal user, so the console keeps running after logout |
| `linger-unavailable` (Linux) | Check `loginctl show-user "$(id -un)" --property=Linger` and that `systemd-logind` runs |

## Secrets can't be saved or read

| Message | Fix |
| ------- | --- |
| `keychain_unavailable` (Linux) | Start GNOME Keyring or KWallet, then save again |
| `Keychain is waiting for the Mac's password prompt` (macOS) | Answer the password prompt on the Mac, then retry |
| `Handover refused: previous app failed its check` (macOS) | Delete the broken folder under `~/.ops-console/versions`, then stop and start the console |

## Administrator access won't turn on

| Message | Fix |
| ------- | --- |
| `sudo did not accept that password` | Type your own login password; your user must be allowed to use `sudo` |
| `No terminal to ask for the password` | Run `ops-console admin on` in a terminal, or use Turn on in Settings › General |
| `sudo no longer accepts the stored password` | Your password changed. Turn it on again with the new one |
| `UAC refused` (Windows) | Run `ops-console admin on` again and choose Yes. Your account must be an administrator |
| `Administrator access is off` after install | Run `ops-console admin on` |

## The agent can't read a folder (macOS)

Full Disk Access is off. In Settings › General under On this machine, press Open System Settings, drag Ops Console into the list and switch it on. Then run `ops-console stop` and `ops-console start`.

## A Connector won't connect

| Message | Fix |
| ------- | --- |
| `<tool> is not installed` | Install it with the command the message gives, then Connect again |
| `Homebrew is missing` (macOS) | Install Homebrew from brew.sh |
| `Turn Administrator access on to install it with <apt-get, dnf or pacman>` (Linux) | Turn on [Administrator access](/docs/administrator-access/), or copy the command on the tool's tile into a terminal |
| `the signature does not match` or `does not match its checksum` | The download was changed or cut short. Press Try again; if it fails again, run the command on the tool's tile |
| `install failed: <reason>` | Run the same install in a terminal to see the whole error |
| `AWS CLI <version> is too old for aws login` | Run `brew upgrade awscli`, or update the AWS CLI your way |
| `This Jenkins has no MCP Server plugin` | Install the plugin; it needs Jenkins 2.541.3 or later |
| `no signed-in Claude account` | Press Reconnect on the Connector or MCP Server |

## When it is not here

Open an issue on the [issue tracker](https://github.com/narrowananth/ops-console/issues) with the output of `ops-console doctor --dry-run`, `ops-console status`, `ops-console --version` and the last lines of `ops-console logs`. The log folder for each OS is on [CLI and files](/docs/cli/#files-and-folders). Remove secrets and customer data first: the repository is public.
