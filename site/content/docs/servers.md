# Servers

A Server is a machine you reach over SSH, such as a box at home or a cloud VM. See how it does and what runs on it, open terminals there, restart it, install its updates, and let the agent work on it.

The console runs your own `ssh` and reads `~/.ssh/config`, so a machine that opens in your terminal opens here too. Nothing is installed on the Server.

## Add a Server

1. Open Servers and click Add server.
2. Type a name and the address: a host name, an IP address or a Host from `~/.ssh/config`. Leave the port and user empty to use what `ssh` would.
3. Pick a sign-in and an [Access Level](#what-the-agent-may-do), then press Add.
4. Compare the fingerprint, then press Trust.

You can also ask the agent in a Session: "add my server web-1.example.com, user deploy".

| Sign-in | Use it when |
| ------- | ----------- |
| My SSH setup | `ssh` already signs in from your terminal, with your SSH config, SSH agent or default keys |
| Key file | The private key is a file on this machine. Type its path |
| Pasted key | You have the key as text. Paste the whole of it, first and last line included |
| Password | The machine takes a password |

The console keeps a pasted key, a passphrase or a password in the [Keychain](/docs/connections-and-integrations/#secrets-in-the-keychain) and never shows it again.

### Trust the fingerprint

The fingerprint tells you that you reached your own machine. To compare it, run this on the machine itself, with the key type the console names:

```
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

The console does not sign in until you press Trust. If the machine later shows another fingerprint, the console refuses to connect. Press Trust the new one only when you know why it changed, for example after you set the machine up again.

## Overview and trends

Click a Server to open it. The page checks the machine every 30 seconds while it is open, and Check now does it at once.

- **Needs attention** lists what to look at, such as a disk over 80% full, a container that keeps restarting, a failed service or a waiting restart. Show opens the tab that has it. Ask the agent opens a new Session with the question filled in; press Start to send it.
- **Trends** draws CPU, memory, load, the fullest disk and network over 1 hour, 24 hours, 7 days or 30 days. A gap means the console was not checking then.
- **Busiest programs** and **Busiest containers** show what uses the CPU and memory.

The Specification tab lists the machine itself: system, processor, memory, storage and network, with temperatures and waiting updates where the machine tells.

The numbers come from Linux, macOS and Windows. A Mac gives no temperatures. A Windows machine gives CPU, memory, disks, network, programs and updates, but no specification or workloads.

## Workloads, logs and Restart

The Workloads tab lists what runs on the machine. Pick a kind at the top to see only that.

| Kind | You can |
| ---- | ------- |
| Containers (Docker or Podman) | Read logs, open a shell, Start, Stop, Restart |
| Kubernetes | Restart a workload; read a pod's logs and open a shell in it |
| Terraform | Open a terminal in the folder |
| PM2 | Start, Stop, Restart |
| Services (`systemd`) | Read logs, Start, Stop, Restart |
| Ports | See which are open to the network and which are local |

Logs opens the last 300 lines and follows new ones. Stop and Restart ask first.

Starting or stopping a service needs an administrator. See [Administrator password](#administrator-password).

## Administrator password

Restarts, updates, services and the agent's `sudo` commands need an administrator.

- On Linux and macOS, sign in as root or as a user who may use `sudo`. When `sudo` asks for a password, the console answers with the one you save under Settings › Administrator. Leave it empty to use the password the Server signs in with.
- On Windows, sign in as a user who is an administrator.

Press Check next to Administrator rights to see whether it works. It changes nothing on the machine. The password is kept in the Keychain.

## Restart the machine

Press Restart at the top of the Server's page and confirm. The page shows Restarting and follows the machine until it answers again. Programs that do not start by themselves stay down.

## Updates

The Updates tab lists the package, system and kernel updates that wait, and says when a restart is needed.

| System | Updates come from |
| ------ | ----------------- |
| Linux | apt, dnf, yum, zypper, pacman or apk |
| macOS | Software Update and Homebrew |
| Windows | Windows Update |

1. Press Check for updates to have the machine look again.
2. Press Install and confirm. Everything in the list is installed.
3. Press Restart if the tab says one is needed. An install never restarts the machine.

The install runs on the machine itself, so you can close the page. Last run shows its log and how it ended. Moving to a new release, such as the next Ubuntu or macOS, is not part of this.

## Terminals

Open the Terminal tab and press Open a terminal. You can open more, split them side by side, and open a shell in a running container. To ask about something on screen, select it, right-click and pick Ask the agent about this.

Terminals stay open when you leave the page. They end when you close them, when the console stops, or when you delete the Server or change its address or sign-in.

## Databases

The Databases tab lists the databases it finds in the Server's containers.

1. Press Connect next to one. For a database that is not in the list, press Add another database.
2. Check the fields. Leave the password empty to use the one in the container's settings.
3. Pick an Access Level and save.

The console reads the database once and saves the [Connection](/docs/connections-and-integrations/#databases) only if that works. Every query then goes through SSH, so the database's port can stay closed to the network.

Reconnect starts a saved Connection again and checks it. Edit changes its name, settings, password or Access Level, and saves only when the database answers. If it does not, you see why and can press Save anyway.

MongoDB, cloud databases and database files cannot be reached this way.

## What the agent may do

Pick the Access Level when you add the Server, or later in its Settings tab. You can also ask the agent to change it.

| Access Level | The agent may |
| ------------ | ------------- |
| Full access | Run any command there, with `sudo` too, start and stop workloads, restart the machine, install updates, and save its databases as Connections, without asking |
| Read only | Check the Server, list its workloads and waiting updates, and read container logs |
| No access | Not use it. Only you can |

<div class="callout warn">

A new Server gets Full access unless you pick another level. For a production machine, pick Read only or No access. What the agent reads on a Server goes to the agent's provider.

</div>

The level limits the console's own Server tools. A Session in Full access can still run `ssh` with your keys, as you can in a terminal. Pick another [Access mode](/docs/sessions/#access-modes) to approve its commands.

## Health and notifications

The console checks every Server every 30 minutes, with no browser open. Change that next to Auto-check on the Servers page, from every 30 minutes to every 24 hours, or turn it off. The sidebar counts the Servers that fail.

For a desktop alert when a Server fails or recovers, turn on Alert when a connection, integration or server breaks in Settings › Notifications. A Server that has never answered sends none.

## Change or delete a Server

The Server's Settings tab changes its name, address, sign-in, administrator password and Access Level. A new address or port asks you to trust the fingerprint again and clears the trends.

Delete server makes the console forget the Server with its stored sign-in, history and terminals. The machine is not touched. If Connections go through the Server, delete those first.

Something failed? See [A Server won't connect](/docs/troubleshooting/#a-server-won-t-connect).
