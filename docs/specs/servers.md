# Servers

**Status:** current
**Screens:** Servers, one Server's view, the sidebar's Servers badge

A Server is a machine the console reaches over SSH: a box at home, a cloud VM, one behind a proxy. The operator adds it
in a form or through the agent, and the console shows whether it answers, how it did over time, what needs a look, what
the machine is made of, what runs on it and its databases, opens terminals on it, restarts it and installs its updates.
The agent can do the same and run commands there, as an administrator too, up to the Server's Access Level. Why the
console runs the machine's own `ssh` is in [ADR 0035](../adr/0035-servers-through-the-machines-own-ssh.md).

## Behavior

### Adding a Server

1. A Server has a name, an address (a host, an IP or a `Host` alias from `~/.ssh/config`), an optional user and port, a
   Server sign-in and an Access Level. The operator fills them in on the Servers page, or gives them to the agent in a
   Session. Both store the same thing. A name is unique and at most 60 characters: letters, digits, spaces, dots, dashes
   and underscores. A key path is absolute or starts with `~/`.
2. A Server sign-in is one of four: `agent` (what `ssh` does by itself: the SSH config, the SSH agent, the default
   keys), `key_file` (a path to a private key), `key` (a private key pasted in) and `password`. The two key kinds take
   an optional passphrase.
3. The password, pasted key, passphrase and administrator password (39) go to the Keychain. No API answer returns one; a
   Server says only which are stored. A Secret reference (`op://…`) works in their place.
4. The first contact reads the machine's host key and shows its fingerprint. The operator presses Trust, which stores
   the key. Until then nothing signs in to that Server, and its status is `auth` with `Trust its fingerprint first`.
   `ssh` itself reads the key, without signing in, so a machine behind a proxy or a jump host shows its own.
5. If the machine later shows another key, every use of the Server is refused with both fingerprints until the operator
   trusts the new one. Nothing is retried and no password is sent.
6. When the agent adds a Server it gets the fingerprint back and shows it to the operator. It trusts it with a second
   call that repeats that fingerprint; a fingerprint that is not the one the machine shows is refused.
7. Editing the address or port of a Server clears its trust, its last overview and its trends. Editing the sign-in keeps
   them, and picking another kind of sign-in drops the secrets stored for the last one. Either edit ends its terminals
   and checks it again; a new name or Access Level does neither. Deleting a Server removes its Keychain items, files,
   open terminals, trends and check history. A Server that a Connection goes through is not deleted: the refusal names
   those Connections.
8. Jump hosts, proxy commands, certificates, hardware keys and agent forwarding come from `~/.ssh/config`, which every
   call reads after the Server's own settings.

### Failures

9. Every failure has one kind, and the operator reads what happened and what to do, not a raw `ssh` line: `unreachable`
   (no such host, no route), `refused`, `timeout`, `auth`, `key` (missing, unreadable, or a wrong passphrase),
   `untrusted`, `changed`, `proxy` (the proxy command or jump host failed), `dropped`, `no_ssh` (no `ssh` program here).
   A command that ran and exited with another code is an answer. When the container engine refuses, its own words show,
   or its exit code when it said nothing.
10. Retries are off unless the kind is one that clears by itself. A call that failed before it connected (`unreachable`,
    `refused`, `timeout`) is tried three times, 3 then 6 seconds apart. A read is also tried again after `dropped`. A
    command or a container action that was cut off is never run again, since it may have done its work. The last error
    says how many attempts were made. A sign-in, fingerprint or key failure is never retried, and a check of a Server
    that did not answer last time tries once.
11. Every call has a time limit, after which it is stopped and reads `timeout`: 20 seconds to connect, 45 for an
    overview, 90 for the workloads, 60 for a command unless the caller gives up to 600. The command itself must start
    within 25 seconds, proxies and sign-in included. A command stopped at its limit keeps what it wrote, and may still
    run on the Server.

### Overview and Specification

12. A check signs in once and reads: platform, system name and version, uptime, CPU count and use, load, memory, swap,
    network traffic, each disk, the busiest programs, how many package updates wait and whether a restart is needed, the
    `systemd` services that failed, the containers with their Compose project, and the machine's Specification. It
    stores what it read and when. A Server that answers is `ok`, one refused or untrusted is `auth`, anything else is
    `fail`.
13. The Servers page opens with four numbers over all Servers: online, how many need a look, containers running, updates
    waiting, with how many Servers need a restart. A Server needs a look when it is not answering or refused, or when 18
    lists something other than waiting updates or its container engine. Under them is a card per Server, A to Z: name,
    address, status (Online, Needs you for `auth`, Offline, Checking or Not checked), CPU, memory, the fullest disk,
    what needs a look, containers running, updates and uptime. An offline Server keeps its last numbers, dimmed, with
    their time.
14. An open Server checks itself every 30 seconds while the page is visible. Two checks of one Server at once share one
    call. A check that was under way when the Server was edited, trusted or deleted stores nothing. Updates are counted
    at most once an hour, since the count makes the package manager work; `updates_at` says when. The Updates tab, which
    lists them, stores its count too.
15. Linux and macOS give all of it, each value `null` where the machine does not say. A machine whose shell is not a
    POSIX one is asked through PowerShell, and the next check asks it that way at once. Windows gives no load,
    temperatures, failed services, containers, Specification or Workloads. A machine with neither shell is online with
    no numbers, and its terminal and commands still work.
16. Overview is what the Server does: CPU, memory, the fullest disk and network traffic, then what needs attention, the
    trends, the busiest programs by CPU or memory, and the busiest containers with a way to the rest.
17. Specification is what the machine is, and its state. It opens with its condition (`Good`, how many problems the
    machine has, or `Offline`), the processor's temperature, uptime and waiting updates, then lists what needs attention
    on the machine itself. Under them:
    - Machine: maker and model, kind (desktop, laptop, server, board, virtual machine or container), graphics, firmware.
    - System: name and version, kernel, host name, when it was read and how long that took.
    - Processor: model, cores, threads and top speed. Memory: the modules, free slots (not on a virtual machine),
      what the system can use, swap.
    - Storage: each drive with its kind, size and temperature, each file system, and what of a lone drive is
      outside them.
    - Network: each card, wired or Wi-Fi, with its speed and address, and whether it is connected.

    A fact the machine does not give is left out or says so, and a placeholder its maker left in reads as not given.
    Serial numbers are not read. A Mac gives no temperatures, memory modules, graphics or firmware. Linux names its
    memory modules from `systemd` 248 on, and its graphics and network cards where `lspci` is installed.
18. Needs attention lists what the last check says to look at, worst first, each with Ask the agent and, where a tab
    shows it, Show, which for updates and a restart is Updates: a disk 80% full (90% is worse), memory 90% used, a
    five-minute load over the number of threads, a processor or drive at the temperature its maker calls high,
    containers that are unhealthy, restarting or stopped with an error, failed services, a restart that is needed,
    waiting updates, and a container engine that is stopped or refuses the user. Exit codes 137 and 143 are how Stop
    ends a container, so they are no error. When there is nothing it says so.
19. Trends draw CPU, memory, load, the fullest disk and network in and out over the last hour, 24 hours, 7 days or 30
    days. Every check that read the machine keeps one reading a minute at most, for 30 days. A range is read as averages
    of 1 minute, 15 minutes, 1 hour or 6 hours. A measure the machine never gave has no chart, and a stretch with no
    readings is a gap in the line: past three averages, and past two and a half times what Health watch waits between
    checks. A reading alone is a dot. The pointer, or the arrow keys, read one moment across all charts.

### Workloads

20. Workloads lists everything found running on the Server, and only the kinds that are there: containers, Kubernetes,
    Terraform, PM2 apps, `systemd` services, listening ports, and the programs of note that are installed. A picker
    keeps one kind. Containers come with the check of 12; the rest is read when the tab opens and once a minute while it
    shows, as long as the Server is online.
21. Containers are what Docker, or else Podman, has, grouped by Compose project and A to Z: name, image, state, ports,
    CPU and memory. A stopped engine and one this user may not use each say so, with what to do. No engine says so only
    when nothing else was found.
22. The other kinds:
    - Kubernetes, through the Server's own `kubectl`, k3s or MicroK8s: nodes, deployments, stateful sets, daemon sets
      and pods, 500 of each at most. A cluster that does not answer shows `kubectl`'s own words.
    - Terraform and OpenTofu: the folders that hold a configuration, up to 50, six levels under the home folders,
      `/root`, `/opt`, `/srv`, `/etc` and `/var/www`, each with where its state is kept, how many resources a local
      state holds, its workspaces and when it changed. The state is counted on the Server and never sent, since it
      holds secrets.
    - Services: those that run, failed or start at boot, and every one set up on the machine by hand; the failed ones
      first, then those set up by hand, marked Yours, then the system's. The first 12 show, with Show all under them.
    - PM2 apps, when PM2 runs under that user. Ports: each with its container or program, and whether the network
      reaches it.
23. Each row has its actions as icons, with their names as tips. A running, paused or restarting container, a running
    service and an online PM2 app have Restart and Stop, any other has Start; a Kubernetes workload has Restart, which
    is a rolling one. Stop and Restart ask first on the page. After one the list is read again, and a refusal shows the
    program's own words. A service takes an administrator (39). Actions and logs are off while the Server is offline.
24. Logs of a container, a pod or a service opens its last 300 lines and follows it, with Find and Clear. It takes no
    input, and the read on the Server ends when its last viewer closes it. A viewer that loses the console opens the
    log anew by itself.

### Terminal

25. A Server's Terminal tab opens shells on it, or in one of its running containers. Workloads opens one in a container,
    in a pod or in a Terraform folder. Several can be open. Leaving the page keeps them; coming back shows the last 256
    KB of output. A terminal ends when it is closed, the shell exits, the Server is deleted or its address or sign-in
    changes, or the daemon stops.
26. It has what a Session's terminals have, with the same shortcuts: split right and down, a list of the open ones from
    the second on, Find, Clear, Maximize, the right-click menu with Copy, Paste, Select all, Find, Clear and Jump to
    latest, and Ask the agent about the selected lines. Closing a running one asks first, unless Settings says not to.
27. While a shell signs in the terminal says so. One whose shell ended keeps its output, says whether it exited or the
    connection to the Server was lost, and offers a new one in its place with Open again. When the page loses the
    console it says so and attaches again by itself, with the output so far: after 0.5, 2 and 5 seconds, then every 10,
    or at once with Try now.

### Databases

28. A container whose image is one the Connection type catalog knows shows in Databases. Connect saves it as a
    Connection through the Server. User, database and password are read from the container's own settings where it has
    them; the password goes straight to the Keychain, and the page says only that one was found. The operator can type
    them instead, and can add a database that is on the Server but in no container. The form starts at the type's first
    Access Level above `none`. The tab also lists the other Connections that go through the Server. Each Connection in
    it shows the status of its last check, with the reason when that failed, and has Reconnect and Edit (50, 51). A
    container removed since the last check is left out. The agent's `save_connection` and `test_connection` take a
    Server and a container too: they read the same settings, and the agent is not shown the password. A container named
    without a Server is refused.
29. A Connection through a Server opens a Server door when its MCP Server starts: a port the OS picks on `127.0.0.1`,
    whose traffic goes over SSH to the database. The door closes with that MCP Server. SSH connects only when the
    first program uses the door.
30. A container's address is looked up each time the door connects, so a container that restarted with a new address
    still answers. A port it publishes on the Server is used first.
31. The save is checked with one real read first, as for any Connection, and a failed check stores nothing. When SSH was
    the problem the check says so, in the words of 9.
32. Types whose address is not a host and port (MongoDB, whose address is in its secret, and the cloud and file types)
    cannot go through a Server. Neither can a type no MCP Server reaches, nor `tls: verify-full`, since the certificate
    names another host. Each is refused with its reason.

### Agent

33. The operator's chat gets Server tools: list, save, update, delete, trust and check a Server, read its workloads, run
    a command on one, restart it, list and install its updates, and read logs of (the last 200 lines, or up to 5,000
    when asked), start, stop or restart a container. They sit with the Setup tools and reach the same Sessions.
34. A new Server's Access Level is write. At `write` the agent may run any command, with `sudo` too, every container
    action, a restart and the updates. At `read` it may check the Server, trust its fingerprint, and read its workloads,
    container logs and waiting updates. Saving, testing or moving
    a Connection through the Server needs `write`. At `none` it reaches nothing, and sees the Server without its
    overview. Each refusal names the level. Nothing asks first, and the agent can change the level itself when the
    operator asks.
35. A command the agent runs is in the Action Log before it runs. The answer holds the exit code and the last 64 KB of
    each stream. A command that exits with an error is an answer, not a tool failure.
36. Ask the agent, on a Server, starts a Session with the question filled in and the Server named.

### Watching

37. Servers are the third area of the Health checks, every 30 minutes by default, with the same Off, retries, history,
    sleep handling and Desktop alerts as Connections ([diagnostics and health](diagnostics-and-health.md)). A Server
    that never answered raises no alert, and the sidebar's Servers badge counts those failing their check. Checks the
    open page makes do not add to the history unless the status changed.
38. Settings that name no Servers interval read as every 30 minutes.

### Administrator

39. What takes an administrator runs as root where the user is root, else through `sudo`. When `sudo` asks for a
    password the console answers with the Server's administrator password, or, when none is saved, with the password the
    user signs in with. This holds for the console's own actions (a service, a restart, an update) and for each `sudo`
    in a command the agent runs. A terminal asks as it always did.
40. Administrator rights, in the Settings tab, tries it when asked and changes nothing on the machine. It says whether
    the user is an administrator, `sudo` takes no password, `sudo` takes the one the console has, or why it does not
    work. The agent gets the same answer when it saves an administrator password.
41. When `sudo` has no password or refuses the one it got, the refusal says so and where to save it. On Windows the user
    has to be an administrator, which OpenSSH then makes the whole session.

### Restart

42. Restart, in the Server's header and the Updates tab, asks first and then restarts the whole machine. A machine that
    refuses says why in its own words.
43. The Server then reads Restarting. The console checks it every 5 seconds until it answers after it was away, or has
    been up for less than the time since; meanwhile no Desktop alert is raised about it. One that is not back after 10
    minutes shows as what its last check found. A daemon that stops forgets that it waited.
44. The agent's restart waits up to 5 minutes and says whether the machine is back.

### Updates

45. The Updates tab lists what waits, read when it opens: name, kind (Kernel, System or Package), installed and new
    version, the kernel and system first. It says when a restart is needed. Linux is read through apt, dnf, yum, zypper,
    pacman or apk, macOS through Software Update and Homebrew, Windows through Windows Update. A machine with none of
    these says so.
46. Check for updates has the package manager read its sources again. Install asks first and then installs everything
    that waits, as an administrator. It keeps a config file the operator changed, and never restarts the machine.
    Homebrew runs as the user who owns it.
47. An install runs on the Server by itself, so closing the page, losing the line or stopping the console does not cut
    it. One runs at a time; a second start shows the one under way. Its state and log stay on the Server, in
    `/var/log/ops-console` or `%ProgramData%\ops-console`.
48. Last run shows the action, its state (Running, Done, Failed with its exit code, or Interrupted when the machine went
    down during it) and the end of its log, which follows while it runs.
49. The agent's install waits up to 9 minutes. One that takes longer goes on, and `server_updates` says how it ended.

### A connected database

50. Reconnect starts the Connection's MCP Server afresh, and with it the Server door, then checks the Connection.
51. Edit changes the Connection's name, config, secret and Access Level. An empty secret keeps the stored one, and for a
    container the address is not asked. A change that could stop it answering is checked with one real read first; a
    failed check stores nothing, shows why and offers Save anyway.

## Settled

- **Transport**: the machine's own `ssh` program, so everything `~/.ssh/config` can do works and nothing new is
  installed.
- **One signed-in connection is reused** for 60 seconds between calls (not on Windows, whose `ssh` cannot).
- **A check takes no root**: `sudo` that is refused writes an incident on the Server, and checks run every 30 seconds.
  What only root can read is left out.
- **Our settings come first**, then `~/.ssh/config`: `ssh` takes the first value it reads.
- **The database is the source of truth**: each Server's `ssh` files are written again from it at start and on each
  change.
- **Error model**: from Pantheon's Terminus, retries are denied unless allowed, attempts are counted, a final error
  carries the output and exit code, and every process has a limit. Its switched-off host key check is not taken.
- **Trust once, then refuse a changed fingerprint**: the operator chose it over accepting any key.
- **Write by default**: the operator chose that the agent can do anything on a new Server; the Access Level lowers it.

## Not required

- **Two operators' actions in order**: two container actions at once both go to the engine, which answers each.
- **Terminals across a daemon restart**: they end with it.
- **The next release of a distribution, or a new major macOS**: Updates stays within the one that is installed.
- **`doas` and `su`**: an administrator is root or `sudo`.
- **Picking single updates to install**: the agent or the Terminal can.
- **Specification and Workloads of a Windows Server**.
- File transfer, port forwards the operator opens by hand, snippets, tags and groups.
- **Changing Terraform or Kubernetes settings from the page**: plan, apply, scale and edit are for the Terminal and the
  agent.
- **Alerts on the numbers**: what needs attention shows on the page; only a Server that stops answering raises one.

## Safety

The agent gains a shell on every Server at `write`, which is the default the operator chose, with no Approval ([ADR
0006](../adr/0006-agent-runs-are-not-sandboxed.md)). A run steered by text it read in that Session could use it too. The
Access Level is a setting the same agent can raise, as it is for a Connection ([connections](connections.md)). Jobs, PR
Session Rounds and Reply in thread get none of these tools, and reach a Server's databases only as Connections at their
own Access Level. A password or passphrase reaches `ssh` through an askpass helper's environment, never a command line.
A password prompt that names another machine, such as a jump host's, gets no answer, so one Server's password is not
sent to another. The administrator password goes to the Server on the script's input. `sudo` reads it from a file in a
folder only that user may read, which is removed when the command ends, so it is never among a program's arguments. A
command the agent runs could read that file while it runs; at `write` it is root there either way. A pasted key is
written to a private file while `ssh` runs and removed after. A Server door listens on `127.0.0.1` and carries no
credential: a program on this machine that uses it still needs the database's own password.

## Database

```sql
CREATE TABLE servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL,        -- host, IP or Host alias
  port INTEGER,                 -- null: what ssh picks
  user TEXT,                    -- null: what ssh picks
  auth TEXT NOT NULL,           -- agent | key_file | key | password
  key_path TEXT,                -- key_file only
  access TEXT NOT NULL,         -- none | read | write
  host_key TEXT,                -- trusted "type base64"; null: not trusted yet
  seen_host_key TEXT,           -- what the machine last showed, when it is not host_key
  status TEXT NOT NULL,         -- HealthStatus
  status_detail TEXT,
  latency_ms INTEGER,
  last_checked_at TEXT,
  overview TEXT,                -- JSON of the last overview read
  overview_at TEXT,
  created_at TEXT NOT NULL
);
ALTER TABLE connections ADD COLUMN server_id TEXT REFERENCES servers(id);
ALTER TABLE connections ADD COLUMN container TEXT; -- the database's container on that Server
```

```sql
CREATE TABLE server_samples (
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  at TEXT NOT NULL,             -- the minute it was read
  cpu_percent REAL, memory_percent REAL, disk_percent REAL, load REAL, received REAL, sent REAL,
  PRIMARY KEY (server_id, at)
);
```

A Connection with no `server_id` is reached from this machine. The Keychain holds `server:<id>` (the password or pasted
key), `server-passphrase:<id>` and `server-sudo:<id>` (the administrator password). `<data>/servers/<id>` holds the
Server's `ssh` files, with no secret in them.

## API

### Common

`Server`: `{ id, name, address, port, user, auth, key_path, access, status, status_detail, latency_ms, last_checked_at,
secret_stored, passphrase_stored, admin_password_stored, restarting_since, fingerprint, seen_fingerprint, overview,
overview_at, created_at }`. `fingerprint` is the trusted one, `seen_fingerprint` one that waits for Trust.
`restarting_since` is set from a restart until the machine is back.

`ServerOverview`: `{ platform: 'linux' | 'mac' | 'windows' | 'other' | null, system, uptime_s, cpus, cpu_percent, load,
memory: { total, used } | null, swap: { total, used } | null, network: { received, sent } | null, programs: [{ name,
processes, cpu_percent, memory }], disks: [{ mount, total, used }], updates, updates_at, restart_needed,
failed_services, engine: 'docker' | 'podman' | 'none' | 'denied' | 'stopped', containers: [{ id, name, image, state,
status, ports, cpu_percent, memory, database, project }], specification: ServerSpecification | null }`. `cpus` counts
threads. `database` is a Connection type or null. Sizes are bytes, traffic is bytes a second.

`ServerSpecification`: `{ host, kernel, architecture, model, kind: 'desktop' | 'laptop' | 'server' | 'board' | 'virtual' |
'container' | null, firmware, processor: { model, sockets, cores, max_mhz } | null, heat, memory_slots, memory_modules:
[{ size, type, speed }], graphics: string[], drives: [{ name, model, size, kind: 'nvme' | 'ssd' | 'hdd' | 'card' |
'virtual', heat }], cards: [{ name, model, wireless, up, speed_mbps, address }] }`. `heat` is `{ celsius, high } | null`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | a field is wrong, or a type cannot go through a Server |
| 403 | `server_access` | the agent's Access Level on the Server does not allow it |
| 404 | `not_found` | no such Server, container or terminal |
| 409 | `duplicate` | the name is taken |
| 409 | `server_in_use` | Connections go through the Server being deleted |
| 409 | `host_key_untrusted`, `host_key_changed` | the fingerprint waits for Trust |
| 502 | `server_unreachable` | `unreachable`, `refused`, `timeout`, `proxy`, `dropped`, `no_ssh` |
| 502 | `server_auth_failed` | `auth`, `key` |
| 502 | `command_failed` | the engine, `systemctl`, `kubectl`, PM2, `sudo` or the machine refused an action |

### `GET /servers`

`{ data: Server[] }`, A to Z.

### `POST /servers`

`{ name, address, port?, user?, auth, key_path?, secret?, passphrase?, admin_password?, access? }` → 201 `Server`, after
reading the host key. A machine that does not answer is stored too, with its failure as the status.

### `PATCH /servers/:id`, `DELETE /servers/:id`

Any field of the create, where a null `admin_password` forgets the saved one; 204 for a delete.

### `POST /servers/:id/trust`

`{ fingerprint }` → `Server`, checked. 409 `host_key_changed` when the machine shows another.

### `POST /servers/:id/checks`

→ `Server` with a fresh overview. A failure is in its status, not an HTTP error.

### `GET /servers/:id/admin`

`{ kind: 'root' | 'sudo' | 'password' | 'none', detail }`, tried now. `detail` says why it is `none`.

### `POST /servers/:id/restart`

→ `Server`, with `restarting_since`.

### `GET /servers/:id/updates`, `GET /servers/:id/updates/run`, `POST /servers/:id/updates`

`ServerUpdates`: `{ manager, packages: [{ name, current, version, kind: 'kernel' | 'system' | 'package' }] | null,
restart_needed, run }`. `packages` is null when the package manager could not list them. `run`, which the second route
reads alone, is `{ action, state: 'running' | 'done' | 'failed' | 'interrupted', exit_code, started_at, ended_at, log }`
or null. The start takes `{ action: 'refresh' | 'install' }` and answers the run.

### `POST /servers/:id/containers/:name/actions`

`{ action: 'start' | 'stop' | 'restart' }` → `Server`.

### `GET /servers/:id/history?range=1h|24h|7d|30d`

`{ data: ServerSample[] }`, oldest first: `{ at, cpu_percent, memory_percent, disk_percent, load, received, sent }`. 24h
unless named.

### `GET /servers/:id/workloads`

`{ kubernetes, terraform, services, pm2, ports, tools }`, read now. A part the Server does not have is null.

### `POST /servers/:id/workloads/actions`

`{ kind: 'service', name, action }`, `{ kind: 'pm2', id, action }` or `{ kind: 'deployment' | 'statefulset' |
'daemonset', namespace, name }`, which restarts it → 204.

### `GET /servers/:id/databases`

`{ data: ServerDatabase[] }`: `{ container, type, image, running, port, user, database, password_found, connection }`.
`connection` names the Connection that already reaches it.

### `POST /servers/:id/connections`

`{ type, name, container?, config, secret?, access? }` → 201 `Connection`. 502 `upstream_failed` when its check failed.

### `GET /servers/:id/terminals`, `POST /servers/:id/terminals`, `DELETE /server-terminals/:id`

`ServerTerminal`: `{ id, server_id, kind: 'shell' | 'logs', target, running, exit_code, created_at }`. The create takes
`{ kind, target? }`. A target is `{ kind: 'container', name }`, `{ kind: 'pod', namespace, name }`, `{ kind: 'service',
name }` (logs only) or `{ kind: 'folder', path }` (a shell only); without one a shell is on the Server itself.

### WebSocket

- `/server-terminals/:id`: a stream with the Session process protocol.
- `server.checked` (server to client) `{ id, status, detail, latency_ms }`: a check ended.
- `server.changed` `{ id }` and `server.removed` `{ id }`: a Server was saved, trusted or deleted.
- `server.terminals_changed` `{ server_id }`: a terminal opened, ended or closed.

## UI

- **Servers**: the Health bar, Add server, the summary and the cards. Loading, empty (what a Server is, with Add server
  and "or ask the agent in a Session") and error states.
- **Add server**: a dialog with the fields of 1 and 2; the secret fields follow the sign-in picked. After saving it
  shows the fingerprint with Trust and Not now.
- **One Server**: name, address and status, Check now, Restart, Ask the agent; tabs Overview, Specification, Workloads,
  Databases, Updates, Terminal and Settings. A banner with the fingerprint and Trust while one waits; a changed one is a
  warning that names both.
- **Settings tab**: the same fields as rows under Connection, Sign-in, Administrator and Agent, with Save and Discard
  once something changed; the trusted fingerprint; Delete.

## Tests

- `backend/test/servers.test.ts`: 3, 5, 7 to 12, 14, 15, 17, 19, 20, 22, 23, 25, 28, 30 to 32, 39 to 43, 45 to 48, with
  a fake `ssh`.
- `backend/test/servers-over-ssh.test.ts`: 1 to 7, 12, 21, 23 to 25, 27 to 32, against an `sshd` on a loopback port;
  skipped where the machine has none.
- `backend/test/setup-tools.test.ts`: 6, 11, 15, 28, 33 to 35, 39, 40, 44, 49. `backend/test/health-watch.test.ts`: 37,
  38.
- `backend/test/mcp-exec.test.ts`: 29. `backend/test/connection-catalog.test.ts`: 32.
- `frontend/e2e/servers.spec.ts`: 1, 4, 5, 13, 14, 16 to 21, 23 to 28, 36, 40, 42, 43, 45, 46, 48, 50, 51.
  `frontend/e2e/server-insights.spec.ts`: 17 to
  19. `frontend/e2e/dev-proxy.spec.ts`: the development server passes on every WebSocket path the daemon has.
