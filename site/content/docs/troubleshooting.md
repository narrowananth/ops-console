# Troubleshooting

Fixes for the failures people hit between install and a first run. Each entry gives the message you see, what causes it and what to do. If yours is not here, the last section says what to send.

## Install

### The installer says the platform is unsupported

`ops-console install: unsupported platform <os> <cpu>`

Ops Console runs on macOS (Apple silicon or Intel), Linux with glibc on x64 or arm64, and Windows on x64. Alpine and other musl Linux, and Windows on Arm, are not built.

### The installer says the Mac is too old

`ops-console install: ops-console needs macOS 13.5 or later; this Mac runs <version>`

The bundled Node and its native modules need macOS 13.5 or later. Update macOS, then run the installer again.

### The download fails

`ops-console install: could not download <url>`

`curl` could not fetch the file. Check the network and, if you set `OPS_CONSOLE_VERSION`, that the version exists in the [release notes](/releases/), then run the installer again.

### The checksum does not match

`ops-console install: checksum mismatch for <file>; nothing was installed`

The downloaded file did not match its published checksum. Nothing was installed. Run the installer again.

### `ops-console: command not found`

`<home>/.local/bin is not on your PATH. Add this line to your shell profile:`

The installer links the command into `~/.local/bin`, which your shell does not search. Add this line to `~/.zshrc`, then open a new terminal:

```
export PATH="$HOME/.local/bin:$PATH"
```

### Homebrew says it is the Intel one

`ops-console: this Homebrew is the Intel one; install the native Homebrew in /opt/homebrew and run brew install again`

An Intel Homebrew is running on an Apple silicon Mac. Install the native Homebrew in `/opt/homebrew`, then run `brew install ops-console` again.

## Start and stop

### `ops-console start` does not answer

`The daemon did not answer within 15 seconds. Last lines of <home>/Library/Logs/ops-console/daemon.log:`

The command prints the end of the log under that line, and the daemon is stopped again. Read the last lines for the cause. If the Mac is only slow, raise the wait and start again:

```
OPS_CONSOLE_START_TIMEOUT_MS=60000 ops-console start
```

### The port is in use

`failed to start: port <n> is already in use`

It shows in the log tail that `start` prints. Another program holds the port. Start on a free one:

```
OPS_CONSOLE_PORT=4546 ops-console start
```

### Another daemon is running

`failed to start: another daemon (pid <n>) is already running on <data folder>`

A second console is using the same data folder. Stop that one, then run `ops-console start`.

### launchd refuses to load the job

`launchctl could not load <home>/Library/LaunchAgents/dev.ops-console.plist: ...`

The output often ends in `Bootstrap failed: 5: Input/output error`, which means launchd has not finished unloading the previous run. Run `ops-console stop`, then `ops-console start`.

### An update fails

The console shows the last line the installer printed, or `install.sh exited <code>`. Run `ops-console update` in a terminal to see the whole message, and look it up under [Install](#install).

## Keychain

### A banner says the Keychain is waiting

`Keychain is waiting for the Mac's password prompt`

macOS is asking for your login password and has not been answered for 10 seconds. Answer the prompt on the Mac. The banner clears when the waiting calls end.

### A run or step fails with `keychain_timeout`

`Keychain is waiting for the Mac's password prompt`

The call waited 60 seconds for the Keychain and gave up. An answer that comes late is discarded. Answer the prompt, then retry the run or step. While a wait is showing, new Keychain calls fail at once.

### The same failure during an update

`keychain_timeout`

The call waited 90 seconds for the Keychain handover to move its item. The handover keeps running in the background. Wait for it, then retry.

### Settings says the handover was refused

`Handover refused: previous app failed its check`

The On this machine section of Settings › General gives a reason, such as `it is not an app bundle` or `its bundle fails codesign --verify --strict`. The items stay with the previous version's app, so macOS may ask for the login password once per item. Fix or delete the previous version's folder under `~/.ops-console/versions`, then run `ops-console stop` and `ops-console start`. The check runs again on the start.

## Permissions

### Full Disk Access is off

`The agent cannot read protected folders until you turn this on in System Settings.`

In Settings › General, under On this machine, choose Open System Settings. Drag Ops Console from the Finder window into the Full Disk Access list and switch it on. Then run `ops-console stop` and `ops-console start`.

## Integrations

### Connect says a program is not installed

`<tool> is not installed: install <how>, then Connect again`

Connect needs a program that is not on your login PATH, such as `aws`, `uvx` or `npx`. Install it with the command the message gives, then press Connect again. `bkt` and `slashdocs` name where to get them instead. Integrations lists the programs Connectors use under Used by Connectors, with Not installed on each missing one.

`<tool> is not installed and Homebrew is missing: install Homebrew from brew.sh, then Connect again`

The console installs a CLI with Homebrew and Homebrew is not there. Install it from brew.sh, then press Connect again.

### Install on a program row fails

`Homebrew is missing: install it from brew.sh, then try again`

The Install button runs Homebrew, and Homebrew is not installed. Install it from brew.sh and press Install again.

`install failed: <reason>`

Homebrew's last `Error:` line shows on the row until you try again or press Sync. Run the `brew install` command in a terminal to see the whole message. `pup`, `bkt`, `slashdocs`, `npx` and `brew` have no Install button. The row says where to get them.

### CloudWatch logs says the AWS CLI is too old

```
AWS CLI <version> is too old for `aws login`: it needs 2.32.0. Update it with `brew upgrade awscli`, then Connect again.
```

`aws login` arrived in AWS CLI 2.32.0. Run `brew upgrade awscli`, or update the CLI the way you installed it, then press Connect again. If you sign in through IAM Identity Center, add an Identity Center profile instead; see [CloudWatch logs](/docs/connectors/#cloudwatch-logs).

### Jenkins says it has no MCP Server plugin

`This Jenkins has no MCP Server plugin. Install it from Manage Jenkins › Plugins; it needs Jenkins 2.541.3 or later.`

Install the MCP Server plugin on Jenkins, upgrading Jenkins first if it is older, then press Connect again.

### An integration reads `no signed-in Claude account`

The Claude Code folder your Claude Code and harness agent runs use does not register that MCP Server. Press Reconnect on the Connector, or on the MCP Server, to add it at once. The console also adds every missing server to each folder when it starts and whenever CLIProxy turns on or off. An integration Claude Code signs in to, such as Figma or Slack, then asks for one sign-in in that folder.

## When it is not here

Run `ops-console status`, copy the last lines of `~/Library/Logs/ops-console/daemon.log`, and note the version from `ops-console --version`. Open an issue on the [issue tracker](https://github.com/narrowananth/ops-console/issues) with them. The repo is public, so remove secrets, connection strings and customer data from the log first.

### Linux says no secret store is running

`keychain_unavailable`

Ops Console keeps passwords in the Secret Service, which GNOME Keyring or KWallet provide. A desktop session runs one; a server or a container usually doesn't. Install and start one (on Ubuntu, `gnome-keyring`), then save the password again. The console never writes a password to a plain file instead.
