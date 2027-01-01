# Troubleshooting

Find the message you see, then follow the fix. Run `ops-console doctor` first: it names what is wrong and offers a repair.

## Install fails

| Message | Fix |
| ------- | --- |
| `unsupported platform <os> <cpu>` | Musl Linux is not built. Use a [supported OS](/docs/install/#requirements) |
| `needs macOS 13.5 or later` | Update macOS, then install again |
| `could not download <url>` | Check the network, and that `OPS_CONSOLE_VERSION` names a real release |
| `checksum mismatch` | Nothing was installed. Run the installer again |
| `this Homebrew is the Intel one` | Install the native Homebrew in `/opt/homebrew` |
| `cannot be replaced while it runs` (Windows) | Run `ops-console stop`, install again, then `ops-console start` |
| `Apple could not verify "Ops Console" is free of malware` (macOS) | Follow [The first open on macOS](/docs/install/#the-first-open-on-macos) |
| `isn't commonly downloaded` (Edge on Windows) | Follow [The download warning on Windows](/docs/install/#the-download-warning-on-windows) |
| `running scripts is disabled on this system` (Windows) | Use the one-line `irm` install |

### The command is not found

Open a new terminal first: the installer's change to PATH does not reach the one it ran in. On macOS and Linux, if that does not help, `~/.local/bin` is not on your PATH. Add this line to `~/.zshrc` or `~/.bashrc`, then open another terminal:

```
export PATH="$HOME/.local/bin:$PATH"
```

## The console won't start

| Message | Fix |
| ------- | --- |
| `did not answer within 15 seconds` | Read the log lines it prints. On a slow machine run `OPS_CONSOLE_START_TIMEOUT_MS=60000 ops-console start` |
| `port <n> is already in use` | Run `OPS_CONSOLE_PORT=4546 ops-console start` |
| `another daemon (pid <n>) is already running` | Stop the other console, then start again |
| `launchctl could not load` (macOS) | Run `ops-console stop`, then `ops-console start` |
| `systemctl --user could not start` (Linux) | Check `journalctl --user -u ops-console`, fix the cause, start again |
| `schtasks could not register` (Windows) | Run `ops-console stop`, then `ops-console start` |
| `No systemd user manager runs here` (Linux) | It runs until logout; see [Platform notes](/docs/install/#platform-notes) |
| `linger-disabled` from `ops-console doctor` (Linux) | Run `sudo loginctl enable-linger "$(id -un)"` so the console keeps running after logout |
| An update fails | Run `ops-console update` in a terminal to see the whole message |

## Secrets can't be saved or read

| Message | Fix |
| ------- | --- |
| `keychain_unavailable` (Linux) | Start GNOME Keyring or KWallet, then save again |
| `Keychain is waiting for its password prompt` (macOS) | Answer the password prompt on the Mac, then retry |
| `Handover refused: previous app failed its check` (macOS) | Delete the broken folder under `~/.ops-console/versions`, then stop and start the console |

## Administrator access won't turn on

| Message | Fix |
| ------- | --- |
| `sudo did not accept that password` | Type your own login password; your user must be allowed to use `sudo` |
| `No terminal to ask for the password` | Run `ops-console admin on` in a terminal, or use Turn on in Settings › General |
| `sudo no longer accepts the stored password` | Your password changed. Turn it on again with the new one |
| `UAC refused` (Windows) | Run `ops-console admin on` again and choose Yes. Your account must be an administrator |

## The agent can't read a folder (macOS)

Full Disk Access is off. In Settings › General under On this machine, press Open System Settings, drag Ops Console into the list and switch it on. Then run `ops-console stop` and `ops-console start`.

## A Connector won't connect

| Message | Fix |
| ------- | --- |
| `<tool> is not installed` | Install it with the command the message gives, then Connect again |
| `Homebrew is missing` (macOS) | Install Homebrew from brew.sh |
| `Turn Administrator access on to install it with <apt-get, dnf or pacman>` (Linux) | Turn on Administrator access, or run the command on the tool's tile in a terminal |
| `install failed: <reason>` | Run the same install in a terminal to see the whole error |
| `AWS CLI <version> is too old for aws login` | Run `brew upgrade awscli`, or update the AWS CLI your way |
| `This Jenkins has no MCP Server plugin` | Install the plugin; it needs Jenkins 2.541.3 or later |
| `no signed-in Claude account` | Press Reconnect on the Connector or MCP Server |
| `<name> needs signing in again` | Press Connect again |
| Google blocks the app on a work account | Ask your Workspace admin to allow the client ID the sign-in shows |
| `Google sign-in is not set up in this build` | Use a release build. A build from source needs its own Google client |

## A Server won't connect

Try `ssh` to the same address in a terminal on this machine first. If that works, My SSH setup in the Server's Settings tab works too.

| Message | Fix |
| ------- | --- |
| `No machine answers at this address` | Check the address, and that this machine is online |
| `nothing accepts SSH on this port` | Check the port, and that SSH is running on the Server |
| `The machine did not answer in time` | Check that it is on and awake, and that a firewall lets you in |
| `The machine refused the sign-in` | Check the user, and the key or password, in the Server's Settings tab |
| `The private key cannot be used` | Check the key file's path and the passphrase |
| `Trust its fingerprint first` | Open the Server, compare the fingerprint and press Trust |
| `The fingerprint is not the one you trusted` | Find out why first. If you set the machine up again, press Trust the new one |
| `The proxy this address goes through failed` | Check `ProxyJump` or `ProxyCommand` in `~/.ssh/config`, and the proxy's own sign-in |
| `This machine has no ssh program` | Install OpenSSH, then check again |
| `This user may not use Docker` | On the Server, run `sudo usermod -aG docker <user>`, then check again |
| `Docker is installed on this Server and is not running` | Start Docker there, then check again |
| `sudo asks for a password there` | Save it under Administrator in the Server's Settings tab, or run the command in the Terminal tab |
| `sudo did not take the password the console has` | Enter the administrator password again in the Server's Settings tab |

## Report a problem

Open an issue on the [issue tracker](https://github.com/narrowananth/ops-console/issues) with the output of `ops-console doctor --dry-run`, `ops-console status` and `ops-console --version`, and the last lines of `ops-console logs`. Remove secrets and customer data first: the repository is public.

## FAQ

### What does it cost?

The console is free and open source under the MIT License. The agent's work is billed by its provider, under your own plan or API key. The Usage page shows what each account spent.

### Does my code go to the project?

No. Nothing goes to a server the project runs. The agent's prompts and the files it reads go to that agent's provider, as when you use the agent on its own. See [What stays on your machine](/docs/settings-and-privacy/#what-stays-on-your-machine).

### Can I use it from my phone or another computer?

No. The console listens on `127.0.0.1` only. There is no mobile app.

### Can my team share one console?

No. Each person runs their own console on their own machine.

### Does the agent ask before it runs a command?

Not in Full access, the default. Supervised, Auto-accept edits and Auto ask before the steps that mode covers. A Fix starts only after you confirm its Report, and you merge every pull request yourself.

### Do I need the desktop app?

No. `ops-console open` opens the console in your browser. The desktop app gives it a window of its own.
