# Administrator access

Let the agent run commands as your machine's administrator, such as installing a system package or editing `/etc`. It is on by default on every OS. Until you give your sudo password (macOS, Linux) or approve one UAC prompt (Windows), it waits and asks.

## What it does

| OS | How |
| -- | --- |
| macOS and Linux | Your sudo password sits in your OS secret store. Everything the console starts finds a `sudo` that asks nothing. The agent runs root commands as `sudo -A <command>`. Your other programs still ask |
| Windows | The console's task runs with highest privileges, so the console and everything it starts run as administrator |

<div class="callout warn">

Nothing asks before an admin command. A mistaken run, or one steered by text it read, can change system files, install or remove packages and read other users' files. Turn it off if the agent should never change the operating system.

</div>

## Check it

In Settings › General under On this machine, the Administrator access row reads on, off or not working. Or run `ops-console admin status`.

## Turn it on

<div class="os-tabs">
<div data-os="macOS and Linux">

1. Run `ops-console admin on`.
2. Type your sudo password. Nothing echoes.
3. The console checks it with `sudo` and keeps it.

Or type the password in the Administrator access row in Settings › General and press Turn on. To pipe it in from a script, use `ops-console admin on --password-stdin`.

</div>
<div data-os="Windows">

1. Run `ops-console admin on`, or press Turn on in Settings › General.
2. Choose Yes at the UAC prompt.
3. The console restarts elevated.

</div>
</div>

## Turn it off

Run `ops-console admin off`, or press Turn off in Settings › General. On macOS and Linux this deletes the stored password; on Windows it takes one UAC prompt. `ops-console uninstall` turns it off too.

## If your password changes

`sudo` stops accepting the stored password and the row reads not working. Type the new password and press Turn on, or run `ops-console admin on`.
