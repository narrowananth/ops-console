# Service health and doctor

**Status:** shipped
**Design:** none. The resource notice sits in the Sidebar above the Running tray. Keep awake, Background activity and Reclaim database
space sit in the Maintenance section of Settings › Storage & privacy. `design/ops-console-sidebar.html` has neither.

## Problem

The operator learns about trouble with the machine under the console only once something breaks. A daemon the Service
manager stopped, a data folder on a full disk, a damaged `state.db` or a port another program took all look the same
from the browser: the console does not answer. No command checks these things and says what to do. Scripts that watch
the console get only the exit code of `ops-console status`.

While agents work, the machine can be short on memory, full of disk, short of CPU, or stuck waiting on the disk. The
agents slow down or fail, and nothing on screen says why. A laptop can also go to sleep in the middle of a long run, and
the run dies with it.

The database file keeps every page a delete freed until something rebuilds it. Retention rebuilds it after its own daily
prune, but only when no run is going, and a large file can hold gigabytes of free pages for weeks.

t3code has all of this: `t3 doctor` with `--dry-run` and `--fix` (`docs/user/background-service.md`), resource notices
with hide choices per device, keep awake while agents work (`apps/server/src/background/KeepAwake.ts`), and Reclaim
database space in Settings once 1 GiB is reclaimable (`apps/server/src/persistence/DatabaseMaintenance.ts`). It also
manages its background service with `t3 service install|status|restart|uninstall`, guards it from the Linux OOM killer
with `t3 service protect`, reads `service.env`, opens it to the network with `t3 up --lan`, paces and pauses background
work with Background activity profiles (`docs/user/diagnostics.md`), and summarizes its trace files with
`t3 trace summary`. This change brings all of them to Ops Console.

## Behavior

### `ops-console doctor`

1. `ops-console doctor` runs five checks and prints one line for each: the Service manager, the data folder, the
   database, the free disk and the daemon's port. Each line reads `ok`, `warn` or `fail`, with what it found and, for a
   problem, what to do.
2. **Service.** On macOS the launchd job: no plist reads `not-installed`, a job launchd has not loaded reads
   `service-stopped`, and a plist that differs from what `ops-console start` would write now reads `restart-pending`.
   On Linux the systemd user unit: no user manager reads `user-manager-unavailable`, no unit file `not-installed`, a unit
   that is not enabled `service-disabled`, one that is not active `service-stopped`, and a unit file that differs from
   the current one `restart-pending`. Lingering off reads `linger-disabled`, with the fix
   `sudo loginctl enable-linger "$(id -un)"`, and an unreadable linger state reads `linger-unavailable`. On Windows the
   scheduled task: none reads `not-installed`, a wrapper script that differs reads `restart-pending`, and a daemon that
   does not answer reads `service-stopped`.
3. **Data folder.** A missing data folder is `warn` (`ops-console start` makes it). One that is not a folder, or that
   this user cannot write, is `fail`.
4. **Database.** `state.db` opens read-only and runs `PRAGMA quick_check`. Anything but `ok` is `fail`, with the first
   problem SQLite names. The line gives the file's size and how much of it is reclaimable (free pages times page size).
   A missing `state.db` is `warn`.
5. **Disk.** The free space on the data folder's volume. Below the lower of 5 GiB and 5% of the volume it is `fail`.
   Below the lower of 20 GiB and 15% it is `warn`. These are the resource notice's disk levels (14). When a reclaim is
   on offer, the line also checks the reclaim's space (10), and a shortfall is `fail` with what is needed and what is
   free.
6. **Port.** The daemon's port (`OPS_CONSOLE_PORT`, else 4545). A daemon answering health on it is `ok`, with its
   version and pid. With no daemon answering, the doctor tries to listen on the port: taken is `fail` ("port 4545 is in
   use by another program, so ops-console start will fail"), free is `ok`.
7. After the checks the doctor lists the repairs on offer, each marked `(recommended)` or not:
   - **Reclaim database space**: offered when anything is reclaimable, recommended at 1 GiB or more.
   - **Start the service again**: offered for `not-installed`, `service-disabled`, `service-stopped` and
     `restart-pending`, recommended only for `restart-pending`. A service the operator stopped stays stopped unless they
     choose this.
   With no repair on offer it prints `Nothing to repair.`
8. `--dry-run` prints the checks and repairs and changes nothing, `--fix` included. `--fix` runs the recommended
   repairs without asking. With neither flag, in a terminal, it asks yes or no for each repair, defaulting to the
   recommendation. With neither flag and no terminal it prints
   `Run in a terminal to choose repairs, or pass --fix for the recommended ones.`
9. The doctor exits 0 when no check is `fail` once the repairs have run, else 1. A bad flag exits 2 with the usage.

### Reclaim, from the doctor

10. Before stopping anything the reclaim checks free space. `VACUUM` copies the live pages, the file's size less its
    reclaimable bytes, to a temporary file, then writes them through the write-ahead log. It needs 1.1 times the live
    bytes free beside the database, twice that when SQLite's temporary folder is on the same volume, and 1.1 times in
    the temporary folder when that is on another volume. The temporary folder is the first of `SQLITE_TMPDIR`,
    `TMPDIR`, `/var/tmp`, `/usr/tmp` and `/tmp` that is a folder this user can write to (the OS temporary folder on
    Windows), as SQLite picks it. A shortfall stops the repair with
    `Reclaiming needs 2.31 GiB of free disk space in /path. 1.02 GiB is free.`
11. A daemon the Service manager runs is stopped for the reclaim and started again after it, whether or not the reclaim
    worked. A daemon the Service manager did not start (one run by hand, or `pnpm dev`) holds `daemon.lock` with a live
    pid. The doctor then stops with
    `Stop Ops Console process <pid>, which the service manager did not start, before repairing the database.`
12. The reclaim opens the database read-write, never creating it. It takes an exclusive lock with no wait, which
    SQLite refuses while any other connection has the file open, and stops with "Another program has the database open"
    if it is refused. If the file is not the same file it inspected (another device or inode), it stops with
    `The database changed. Check storage and try again.` Then it runs `VACUUM` with SQLite's temporary files on disk and
    empties the write-ahead log. Each step prints as it starts, with the time since the reclaim began
    (`[0:03] Rewriting the database file`), and the end prints `Done in 0:41: 2.40 GiB -> 812.0 MiB.`

### `ops-console status --json`

13. `ops-console status --json` prints one JSON object and keeps the exit codes of `status`: 0 running, 3 stopped. The
    object holds `running`, `pid`, `version`, `port` and `health` (null when stopped), `data_dir`, `log_file`, `service`
    (the Service line of 2: `manager` and `state`) and `resources` (the running daemon's resource levels of 14, or null).
    Without `--json` the text output is unchanged.

### Resource notices

14. The daemon reads the machine's resources every 5 seconds and grades four kinds as `none`, `elevated` or `severe`:
    - **memory**. Linux: pressure stall information (PSI) for memory, `some` at 10% elevated, `full` at 2% elevated and
      10% severe, over 10 seconds. It counts only while less than 10% of memory is available. macOS: the kernel's
      memory pressure level, warning elevated and critical severe. Windows reads nothing.
    - **cpu**. Linux: CPU PSI `some` over 60 seconds, 25% elevated and 60% severe. Elsewhere the 1-minute load average
      per CPU, 1.5 elevated and 3 severe. Either one counts only while under 10% of CPU time is idle.
    - **io**. Linux only: IO PSI `full` over 60 seconds, 10% elevated and 30% severe.
    - **disk**. The data folder's volume: severe below the lower of 5 GiB and 5% of the volume, elevated below the lower
      of 20 GiB and 15%.
    A level is left only well below where it was entered: 40% of the threshold for PSI and load, 25% more free space for
    disk, and idle back above 25%. A kind that cannot be read this time keeps its level.
15. A kind at `severe` is a warning. The daemon records when each warning began (`severe_since`). A kind that drops
    below severe loses it. A gap of more than 30 seconds between readings, as after sleep, starts a new episode.
16. Each warning shows in the Sidebar as a resource notice, most actionable first (memory, disk, cpu, io):
    - **Low on memory**: "Agents keep waiting while the system frees up memory, so they may stop responding. Stopping
      a run helps the rest."
    - **Almost out of disk space**: "4.2 GiB left where Ops Console keeps its data and Session worktrees. Agents fail
      once it is full. Remove worktrees you no longer need."
    - **Machine overloaded**: "Some tasks are waiting for a free CPU."
    - **Disk I/O waits**: "Some tasks are waiting for disk reads or writes."
    A busy machine (`elevated`) shows nothing. The collapsed Sidebar shows a warning icon whose title names the
    problems.
17. The notice's Hide menu offers **Until it clears**, **For an hour** and **Until tomorrow** (9:00 the next local day).
    Hiding covers the kinds the notice showed at that moment and lasts only in this browser. A different kind always
    shows. A notice hidden until it clears shows again when the problem comes back as a new episode. An hour or
    tomorrow hides it until then, whatever the episodes do. Hides that have run out are dropped the next time the
    operator hides one.
18. Paired devices see the same notice, since it is the daemon's machine. Each browser keeps its own hides.

### Keep awake while agents work

19. With `keep_awake_while_agents_work` on (the default), the daemon stops the machine sleeping while an agent is
    working: from the start of the first run until 60 seconds after the last one ends, so back-to-back runs share one
    hold. A run waiting on the operator (an Approval or an Agent question) does not count. Turning the setting off
    releases the hold at once.
20. The hold is a child process that keeps its sleep inhibitor until it ends, and ends on its own if the daemon dies:
    macOS `caffeinate -i -w <daemon pid>`, Linux `systemd-inhibit --what=sleep --who="Ops Console"
    --why="Agents are working" --mode=block` around a loop that checks the daemon is still alive, Windows PowerShell
    calling `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` and then waiting on the daemon's pid. Under WSL
    it is Windows PowerShell, which ends when its stdin closes.
21. An inhibitor that exits while it is still wanted starts again after 5 seconds, doubling up to 10 minutes, so a
    machine with no `systemd-inhibit` or no logind does not retry and warn without end.
22. Settings › Storage & privacy › Maintenance shows the toggle and whether the console is keeping the machine awake now.

### Reclaim database space, from Settings

23. Settings › Storage & privacy › Maintenance shows the database's size and its reclaimable space. With 1 GiB or more
    reclaimable it offers **Reclaim**. Below that it says nothing needs reclaiming.
24. Reclaim checks free space as 10 does, and refuses with the same message when there is not enough. It then holds new
    runs: a message, Play or a job starting a run gets 409 `invalid_state` "The database is being reclaimed; try again
    when it is done". It pauses every run that is going, as Pause does, and waits up to 30 seconds for them to end. Then
    it rebuilds the file with `VACUUM`, its temporary files on disk, and empties the write-ahead log.
25. When the rebuild ends, worked or failed, runs are allowed again, and each run it paused starts again as Play starts
    a paused run. Maintenance shows the last reclaim: the bytes before and after, or the error.
26. While the rebuild runs, the daemon answers nothing (the database driver is synchronous). The page shows
    **Reclaiming…** from the event sent before it starts, and the new size once the socket comes back.
27. A second Reclaim while one runs, or one with less than 1 GiB reclaimable, gets 409 `invalid_state`.

### `ops-console service`

28. `ops-console service install` registers the daemon with the Service manager and starts it, as `start` does, then
    prints `Service installed · ops-console@<version>`, the log's path and a hint to run `ops-console up --lan` for other
    devices. A service that is already current and running prints
    `Ops Console service is already installed with ops-console@<version> (<service file>)` and changes nothing.
29. `ops-console service status` prints `Ops Console service`, then `Status:` (`installed · ops-console@<version>`,
    `needs an update or repair`, `not installed` or `unavailable on this machine`), `Unit:` and `Logs:`. On Linux it adds
    `Memory protection:` (`on` when `service protect` wrote its drop-in, else `off` with the command to run) and
    `OOM score:`, the daemon's `oom_score_adj`. A problem adds `[<state>] <detail>` with the states of 2 and a `Next:`
    line with t3code's fix (`linger-disabled`: `sudo loginctl enable-linger "$(id -un)"`; `restart-pending`:
    `ops-console service restart`; `service-stopped` and `service-disabled`: the log and `ops-console service install`).
    It exits 0 when the service is fine, else 1.
30. `ops-console service restart` starts the daemon again on the installed version and prints
    `Restarted the Ops Console service on ops-console@<version>.` With no service it says so and exits 1.
    `ops-console service uninstall` stops the daemon and removes the registration, printing
    `Removed the Ops Console service.` Data, logs and `service.env` stay.

### `ops-console service protect`

31. On Linux, `ops-console service protect` keeps the console answering when memory runs out. It refuses as root and on
    other systems. It writes these drop-ins, named `90-ops-console-protect.conf`:
    - as root, through one `sudo` call: `user.slice` and `user-<uid>.slice` `MemoryLow=2G`, and `user@<uid>.service`
      `MemoryLow=2G` with `OOMScoreAdjust=-900`;
    - as the operator: `systemd/user.conf.d` `DefaultOOMScoreAdjust=200`, `app.slice` `MemoryLow=1536M`, `init.scope`
      `MemoryLow=256M`, and the `ops-console.service` unit `OOMScoreAdjust=-900`.
    It first asks whether to protect `tailscaled` and SSH too (default no; `--yes` answers yes to every question). Yes
    adds `system.slice` `MemoryLow=512M` and, for each of those units that exists, `MemoryLow=256M` with
    `OOMScoreAdjust=-900`. It prints every file and setting, warns when the cgroup memory controller is missing, and
    asks `Apply these settings?`. The root script reloads systemd and sets the running units' score at once. If `sudo`
    fails, the operator's own drop-ins are taken back. The daemon takes its `-900` at `ops-console service restart`.
32. `ops-console service protect --undo` lists the drop-ins it would remove, marking a shared one
    `(kept while another user is protected)`, and on yes removes them. A shared drop-in goes only when no other user's
    `user@*.service` drop-in remains.
33. On Linux the daemon raises every process it starts, and everything under them, to `oom_score_adj` 300 when it is
    lower, as the resource readings first see each one. The kernel then ends an agent, an MCP server or a terminal before
    the daemon.

### `service.env`

34. `service.env` in the data folder holds `KEY=VALUE` lines the daemon adds to its environment at each start, over the
    environment it inherited. Values are literal: quotes keep spaces and `#`, nothing expands, `#` starts a comment and
    `export ` is allowed. It cannot set `PATH`, `OPS_CONSOLE_DATA_DIR`, `NODE_COMPILE_CACHE` or `UV_THREADPOOL_SIZE`; the
    daemon logs the names it ignored, and the doctor warns about them. The file survives installs, updates and
    `uninstall`. The CLI reads `OPS_CONSOLE_PORT` from it before the shell's. A change takes effect at
    `ops-console service restart`.

### `ops-console up`

35. `ops-console up` starts the service when the daemon is not running, then prints how other devices reach it (the
    Remote access view) and suggests `ops-console pair`.
36. `ops-console up --lan` writes `OPS_CONSOLE_LAN=true` to `service.env` and turns Remote access to `lan`.
    `--no-lan` writes `OPS_CONSOLE_LAN=false` and turns a `lan` console `off`; Tailscale stays as it is. A refused change
    puts `service.env` back as it was.
37. At start, `OPS_CONSOLE_LAN=true` opens Remote access as `lan` and `false` closes a `lan` one. When the operator
    changes Remote access in Settings or with `ops-console remote`, the daemon rewrites an `OPS_CONSOLE_LAN` line already
    in `service.env` to match, so a restart keeps the choice.

### Background activity

38. Settings › Storage & privacy › Maintenance offers Background activity: **Balanced** (the default), **Performance** or
    **Battery saver**. Each sets t3code's values:

    | | Performance | Balanced | Battery saver |
    |---|---|---|---|
    | Git fetch interval | 15 s | 30 s | off |
    | Provider check interval | 1 min | 5 min | 15 min |
    | Pause when this machine is locked | on | on | on |
    | Pause in Low Power Mode | off | on | on |
    | Pause on battery | off | off | on |
    | Reading the machine (in use, locked) | 30 s, 2 min | 30 s, 5 min | 1 min, 10 min |

39. **Advanced** changes any of the first five. A value that differs from the profile's makes it Custom, shown with
    Reset to the profile; a value equal to the profile's is not kept.
40. The daemon reads the machine itself: on macOS the lock from `ioreg`, the battery and Low Power Mode from `pmset`; on
    Linux the lock from logind's `LockedHint`, the battery from `/sys/class/power_supply`, low power from the ACPI
    platform profile or `powerprofilesctl`; on Windows the battery only. A switch the OS cannot read is disabled with
    "This OS doesn't report it", and a reading that fails never pauses anything.
41. While a pause applies, the daemon fetches no Repo and skips the scheduled provider check. The status line says
    paused and why (Locked, Low power, On battery), or how many Repos it fetches.
42. **Git fetch**: a browser tab renews a lease every 75 seconds, for 120 seconds, naming the Repos of the Sessions it
    shows, and releases it when hidden. Every Repo under a live lease with an `origin` is fetched
    (`git fetch --quiet --no-tags --no-write-fetch-head origin`) every Git fetch interval. Outside Performance the
    lease must come from a tab in front: focused or used in the last minute. A failed fetch waits 30 seconds doubling
    to 15 minutes, never less than the interval; a fetch that moved no ref waits the interval doubling to 5 minutes. A
    fetch that moved a ref sends `repo.branches_changed`. A lease names at most 16 Repos, lasts 45 seconds by default
    and 120 at most.
43. **Provider checks** are the reads of the agents' sign-ins and usage. They run every Provider check interval while
    not paused, whether or not a browser is open, since account switching uses them.

### Trace files

44. The daemon also writes every Trace span to rotating trace files, which `ops-console trace summary` reads
    ([diagnostics-page](diagnostics-page.md)).

## Settled

- **Doctor runs offline, Settings runs in the daemon**: the doctor stops the Service manager's daemon and rebuilds the
  file alone, as t3code's doctor does. Settings has no other process to do the work, so the daemon holds runs and
  rebuilds in place, which is t3code's "pauses the server/agents during repair".
- **Pausing is Pause**: the reclaim pauses runs the way the Running tray's Pause does and resumes them the way Play
  does, so a paused run carries on from its conversation.
- **Background profiles are t3code's**, values and all; Battery saver turns the Git fetch off.
- **The daemon reads the machine itself**: t3code reads lock and battery through its Electron app; the daemon here runs
  without one, so it asks the OS.
- **`service.env` lives in the data folder** and the daemon loads it, so the Service manager's registration does not
  change when the file does.
- **Thresholds are t3code's**: the 1 GiB offer, the 1.1 times copy factor, the pressure grades, the 40% exit ratio, the
  5-second reading, the 30-second episode gap, the 60-second keep-awake grace and the 5-second to 10-minute backoff.
- **One machine**: the console has one daemon, so a hide names its kind only. t3code's per-environment summary ("3
  machines are low on memory") does not apply.
- **Reading always**: the daemon reads every 5 seconds whether or not a browser is open. The cost is a `statfs` and a
  few `/proc` reads on Linux, and one `sysctl` on macOS.
- **Auto-vacuum stays off**: Retention already rebuilds the file after a prune. The reclaim does not switch the file to
  incremental auto-vacuum the way t3code's does.
- **`doctor` and `status --json` reuse the Service manager**: each manager gains a `diagnose` step next to `load`,
  `unload` and `remove`.

## Not required

- **Naming the heaviest agents, and stopping one from the notice**: t3code measures each agent's memory and CPU on Linux.
  Here the notice names the problem only, and the operator stops a run from the Running tray.
- **macOS memory measured per agent**: t3code warns on macOS when its own agents pass 8 GiB. Here macOS warns at the
  kernel's critical level only.
- **Keep awake through Windows FFI**: t3code calls `SetThreadExecutionState` through `ffi-rs` first. Here PowerShell
  does it, with no native module added.
- **Thermal pause**: t3code also pauses on a serious thermal state, which its Electron app reports. The daemon has no
  way to read it without native code.
- **A browser in low-power mode**: browsers do not report it, as in t3code's web client.
- **Pausing Connection and MCP health checks**: they keep their own intervals.
- **Provider checks waiting for a lease**: t3code checks providers only while a client watches. Here account switching
  reads usage with no browser open, so only the pause applies.
- **Lock and Low Power Mode on Windows**: the daemon reads the battery only.
- **`OPS_CONSOLE_HOST`**: t3code lets `T3CODE_HOST` override `--lan`. The console's own port stays on loopback (ADR
  0003); Remote access is the only listener on the network.
- **Repairing a damaged database**: `quick_check` reports damage. Restoring from a snapshot belongs to `release-channels`.

## Safety

No change to the agent's reach. The doctor runs as the operator and touches only the Service manager entry,
`state.db` and the data folder. The reclaim touches only `state.db`. The keep-awake process holds a sleep inhibitor and
nothing else.

## API

### Common

```json
// Maintenance
{
  "resources": {
    "memory": "none",          // "none" | "elevated" | "severe"
    "cpu": "none",
    "io": "none",
    "disk": "severe",
    "disk_free_bytes": 4509715660,  // the data folder's volume, rounded up to an eighth; null when unreadable
    "severe_since": { "disk": 1766300000000 }  // epoch ms each warning began; a kind is absent when not severe
  },
  "keep_awake": {
    "on": true,                // the keep_awake_while_agents_work setting
    "supported": true,         // this OS has an inhibitor command
    "holding": false           // the inhibitor holds now
  },
  "database": {
    "bytes": 2576980378,
    "reclaimable_bytes": 1717986918,
    "offered": true,           // reclaimable_bytes >= 1 GiB
    "reclaiming": false,
    "last": null               // or { "finished_at", "before_bytes", "after_bytes", "error": string | null }
  }
}
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `invalid_state` | a reclaim is running, less than 1 GiB is reclaimable, or not enough disk is free (the message names how much) |

### `GET /maintenance`

Scope `read`. Answers `{ data: Maintenance }`.

### `POST /maintenance/reclaims`

Scope `settings`. Starts a reclaim and answers 202 with `{ data: Maintenance }`, `reclaiming` true. Errors: Common.

### `PATCH /settings`

Takes `keep_awake_while_agents_work`, a boolean, default `true`.

### `GET /background-activity`

Scope `read`. Answers `{ data: BackgroundActivity }`:

```json
{
  "setting": { "profile": "balanced", "overrides": { "git_fetch_interval_seconds": 60 } },
  "knobs": {
    "pause_when_locked": true,
    "pause_on_low_power": true,
    "pause_on_battery": false,
    "git_fetch_interval_seconds": 60,   // 0 is off
    "provider_check_minutes": 5
  },
  "custom": true,
  "power": { "locked": false, "low_power": null, "on_battery": false, "read_at": "…" }, // null: not read
  "detects": { "locked": true, "low_power": true, "on_battery": true },
  "paused": [],                        // "locked" | "low_power" | "on_battery"
  "fetching_repo_ids": ["r_1"]
}
```

### `PUT /background-activity/leases/:client_id`

Scope `read`. Body `{ "repo_ids": string[] (at most 16), "foreground": boolean, "ttl_ms"?: 1000–120000 }`. Answers
204. Empty `repo_ids` releases the lease.

### `PATCH /settings`, `background_activity`

`{ "profile": "performance" | "balanced" | "battery_saver", "overrides": { … } }`, stored without overrides equal to the
profile's.

### WebSocket `background_activity.changed`

Server to client. Payload: `BackgroundActivity`. Fires when the setting, the machine's state or the fetched Repos
change.

### WebSocket `maintenance.changed`

Server to client. Payload: `Maintenance`. Fires when a resource level or `severe_since` changes, when the inhibitor
takes or releases its hold, and when a reclaim starts or ends.

## UI

- **Sidebar resource notice**: a card above the Running tray. It shows the title, the explanation and a Hide menu for
  each warning not hidden in this browser. The collapsed Sidebar shows one warning icon whose title lists them. With no
  warning, or every warning hidden, nothing shows. Hides live in this browser's storage. Loading or an error shows
  nothing, since the notice is extra information.
- **Settings › Storage & privacy › Maintenance** (`#maintenance`): a Keep awake toggle with "Keeping this machine awake now" or
  "Not holding the machine awake", or "This OS has no way to hold sleep off" when unsupported. Below it the Database
  row: size, reclaimable space, and Reclaim when offered (with a spinner and "Reclaiming…" while it runs), then the
  last reclaim's result or error. Loading shows the rows with dashes; an error shows the error line. Then Background
  activity: the three profiles, the status line, and Advanced with the three pause switches, Git fetch interval (Off,
  15 s, 30 s, 1 min, 5 min) and Provider check interval (1, 5, 15 min). Storage cleanup's Delete now and log retention
  follow ([worktree-cleanup](worktree-cleanup.md)).

## Rejected

- **Restart the daemon to reclaim from Settings** (t3code reclaims on exit): Ops Console's daemon has no supervisor
  hook for it, and holding runs then pausing them gets the same result without a restart.
- **Event-sourced keep awake** (t3code reads its event store): runs live in the daemon's memory, so it reads the run
  registry each time an event changes it.
- **Sampling only while a browser listens** (t3code): one daemon and cheap reads do not need the bookkeeping, and the
  CLI's `status --json` wants a current reading.

## Glossary

- **Resource notice**: the Sidebar card that says the daemon's machine is in trouble: Low on memory, Almost out of disk
  space, Machine overloaded or Disk I/O waits. It shows only `severe` levels, and each browser can hide it until it
  clears, for an hour, or until tomorrow.
- **Keep awake**: the daemon holding the machine's sleep off while an agent works, and for 60 seconds after.
- **Reclaim**: rebuilding `state.db` with `VACUUM` so its free pages go back to the disk. From Settings it holds and
  pauses runs while it rebuilds; from `ops-console doctor` it stops the daemon.
- **Doctor**: `ops-console doctor`, which checks the Service manager, the data folder, the database, the disk and the
  port, and offers repairs.
- **Service environment**: `service.env` in the data folder, `KEY=VALUE` lines the daemon adds to its environment at
  each start.
- **Memory protection**: the systemd drop-ins `ops-console service protect` writes so the Linux OOM killer ends agents
  before the daemon.
- **Background activity**: the profile (Balanced, Performance, Battery saver, or Custom) that sets how often the daemon
  fetches Repos and checks providers, and when it pauses them: locked, Low Power Mode, on battery.
- **Visibility lease**: a browser tab's renewed claim that it shows some Repos, which the background Git fetch follows.

## Seams

- **Pressure grading (unit, `shared`)**: 14, 15 and the disk levels of 5.
- **Hides (unit, `shared`)**: 17.
- **Daemon + SQLite (`startAgentDaemon` with fake resource readings and a fake inhibitor)**: 14 to 16 through
  `GET /maintenance` and `maintenance.changed`, 19 and 21 through the fake inhibitor, 23 to 27 through
  `POST /maintenance/reclaims` with a lowered offer threshold.
- **CLI doctor (unit, real SQLite in a temp folder, fake Service manager)**: 1 to 12.
- **CLI on an installed machine (fake `launchctl`)**: 13 and the doctor's text on a real install.
- **Browser (Playwright, `/maintenance` answered by the spec)**: 16 to 18, 22, 23 and 26.
- **CLI (unit, plans and fakes)**: 28 to 32 (the protect plan, its script, undo and rollback, without real `sudo`), 34
  to 36.
- **Daemon + SQLite (`startTestDaemon` with a fake power probe and fetcher, a real git origin)**: 33 (a fake `/proc`),
  37 to 43.
- **Browser (Playwright, `/background-activity` answered by the spec)**: 38, 39, 41 and the lease of 42.

## Out of scope

- The Diagnostics page with logs, traces and child processes: `diagnostics-page`.
- Database snapshots and rollback on update: `release-channels`.
