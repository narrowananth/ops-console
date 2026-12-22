# Remote access and devices

Reach the console from your laptop, tablet or another computer while it runs on one machine. Remote access is off until you turn it on, and each other device gets in only after you pair it.

## How it works

The console listens on `127.0.0.1`, so only this machine reaches it. Turn Remote access on, and it opens a second port, the Remote port, by default the console's port plus one. The Remote port never takes the console's own sign-in: every device there pairs once, with a code you make on this machine, and holds only the Scopes you picked for it.

Only someone at this machine turns Remote access on, makes Pairing codes, approves devices and revokes them. A paired device can't do any of that, whatever its Scopes.

<div class="callout warn">

A device that may start Sessions can have the agent run any command on this machine as you. Give the Sessions Scope only to devices you trust as much as this one.

</div>

## Pick a route

Settings › Remote access › Who can reach the console has three choices:

| Choice | Who reaches it | How |
| ------ | -------------- | --- |
| Off | This machine only | The default |
| This network | Anyone on the same network | Plain HTTP on every interface. Codes and tokens cross the network unencrypted |
| Tailscale | Devices on your tailnet | HTTPS through Tailscale Serve, with a certificate from Tailscale |

Tailscale is the safer route. On This network, the console refuses a Masked field typed on another device, since the password would cross the network in the clear.

The tab lists the addresses other devices use, and lets you change the Remote port.

### Tailscale

Tailscale joins this machine and your other devices in one private network, your tailnet. When you pick Tailscale and it is not ready, the tab shows what to do next:

- **Not installed**: Install Tailscale installs it with Homebrew, winget or your package manager where it can, or says where to get it.
- **Not running, or signed out**: the command to start it and sign in.

Check again turns Remote access on through Tailscale once it runs. Install Tailscale on each other device too, signed in to the same tailnet.

## Pair a device

1. On this machine, open Settings › Remote access › Pair a device.
2. Tick the Scopes the device gets, and give it a name if you like.
3. Press Make code. You get a QR code, a link and a 10-character code. Each works once, for 10 minutes.
4. On the other device, scan the QR code or open the link. Or open the address the tab lists and type the code on the Pair page.

On a machine with the desktop app, the desktop link pairs it in the app.

From a terminal: `ops-console pair --scope sessions --name "Laptop"` prints the same QR code, link and code.

## Scopes

| Scope | What the device may do |
| ----- | ---------------------- |
| `read` | See everything the console shows, with stored secrets masked. Always on |
| `sessions` | Start, message and stop Sessions, answer Approvals, commit, push and open pull requests |
| `connections` | Add, edit, check, sign in and delete Connections and MCP Servers |
| `terminal` | The Terminals dock, Session processes, the Browser panel and Inspector |
| `settings` | Settings, agent accounts, updates and deletes from Storage & privacy |

Scopes limit what the device calls, not what the agent does in a run the device starts. To change a device's Scopes, pair it again.

## Require approval for new devices

With Require approval for new devices on, a code alone is not enough. The device that pairs waits, and shows an 8-character Verification code such as `K7QF-M2XP`. This machine shows a card, A device wants to connect, with the same code. Approve only when the two match.

Approve or deny from the card, from Waiting for approval on the Remote access tab, or with `ops-console devices approve K7QF-M2XP`. A wait not approved in 10 minutes ends, and the device has to pair again.

Turn it on in the tab, or with `ops-console remote approval on`. It is off by default.

## Paired devices

The tab lists each device with its Scopes, its route, its Verification code and when it was last seen. Rename it, Revoke it to end it at once, or Remove one that has ended. A device unused for 30 days expires by itself.

On a paired device, the Remote access tab shows the mode and addresses, its own Scopes, and Forget this console.

## From the command line

| Command | Does |
| ------- | ---- |
| `ops-console remote` | Print the mode, port, addresses and devices |
| `ops-console remote off`, `lan` or `tailscale` | Set the route. `--port <n>` sets the Remote port |
| `ops-console remote approval on` or `off` | Require approval for new devices, or stop |
| `ops-console pair [--scope <scope>]… [--name <label>]` | Make a Pairing code |
| `ops-console devices` | List Paired devices with their Verification codes |
| `ops-console devices approve`, `deny` or `revoke <code-or-id>` | Let a waiting device in, turn it away, or end a device |
| `ops-console up --lan` | Start the console if it is not running and open it to this network; `--no-lan` closes it again |

See [CLI and files](/docs/cli/) for every command.

## What stays local

Some parts never answer on the Remote port: the Console relay, the CLIProxy address, and the routes the console's own tools call. A paired device can't stop the console, turn on Administrator access or change Remote access. Each change to Remote access writes an entry to the Action Log and shows on every browser on this machine.

Remote access serves your own devices. To share the console with a team, run a deployment of its own with real sign-in.
