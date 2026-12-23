# Background work

What the console does on its own: keep your machine awake while agents work, fetch your Repos, warn you when the machine runs short, and keep its database small.

## Keep awake while agents work

On by default, in Settings › General › Background work. While an agent runs, the console stops your machine from sleeping, until 60 seconds after the last run ends. A run waiting on you does not count. The section shows whether it is holding the machine awake now.

Carry on runs after a restart, in the same section, starts again the runs a restart of the console cut off.

## Background activity

Background activity, in the same section, picks how often the console works in the background:

| | Performance | Balanced (default) | Battery saver |
| - | ----------- | ------------------ | ------------- |
| Git fetch | Every 15 s | Every 30 s | Off |
| Agent checks | Every minute | Every 5 minutes | Every 15 minutes |
| Pause in Low Power Mode | Off | On | On |
| Pause on battery | Off | Off | On |

All three pause while the machine is locked. Advanced changes any value; a change makes the profile Custom.

Git fetch covers the Repos of the Sessions an open tab shows, so branch lists and diffs stay current. Agent checks read each agent account's sign-in and usage.

## Resource notices

The sidebar warns when the machine is short of something the agents need:

- **Low on memory**: agents may stop answering. Stopping a run helps the rest.
- **Almost out of disk space**: agents fail once the disk is full. Remove worktrees you no longer need; delete the Sessions that hold them and pick Delete worktree; see [Worktrees](/docs/worktrees/).
- **Machine overloaded**, **Disk I/O waits**: tasks are waiting.

Hide a notice until it clears, for an hour, or until tomorrow.

## Reclaim database space

Settings › Storage & privacy › Database shows how large the database is and how much of it is free space. From 1 GiB of free space it offers Reclaim, which pauses running runs, rebuilds the file and starts them again. The console answers nothing while it rebuilds. `ops-console doctor` offers the same repair.

## The service

The console runs as a background service under launchd, systemd or Task Scheduler. `ops-console service status` shows its state, `restart` starts it again, and `install` repairs it. On Linux, `ops-console service protect` adds systemd settings so the system ends agents before the console when memory runs out.

## service.env

`service.env` in the data folder holds `KEY=VALUE` lines the console reads at each start, such as a proxy or the [OTLP](/docs/diagnostics/#otlp-export) variables. It survives updates and uninstall. It cannot set `PATH` or the console's own folders. Run `ops-console service restart` after editing it.
