# SQLite file for console state

The console runs as a daemon on one machine: macOS, Linux or Windows. It keeps the state only it knows in one SQLite file,
`state.db`, in its data folder. Everything that already has an owner stays there: messages in the
Claude Code transcript, pull requests on the Git host, MCP servers in the `claude` CLI.

## Consequences

There is no offline pull request list, and no message history apart from Claude Code's. Only the
daemon opens `state.db`. Small records sit beside it as files: `runtime.json` (what the CLI reads to reach the
daemon, with the session token), `update.json` and `daemon.lock` while a daemon runs. On macOS there are also
`keychain-owner.json`, `keychain-manifest.json` (the names of the Keychain items, never their values) and
`keychain-handover.pending` while a start takes the Keychain items over. On Windows `stop-requested` tells the task's
wrapper that the daemon was asked to stop, until the next `start` deletes it.

The run detail (each run's steps, subagents, cost and outcome) is kept 90 days. The clean-up rebuilds the file once 5% of it
or 20 MB is free and no run is going, whatever freed it. The Usage history, a few rows per day, is kept as long as the console runs on the
machine: no delete, clean-up or retention removes it, because the Usage page and Insights read it.

`better-sqlite3` answers on the thread that asks, so a long read stops every request, run and terminal. The heaviest lists
are read on a second thread through a read-only connection; every write stays on the main one.

The file grows with the Monitor: a resolved Alert keeps up to 25 sample log lines with all their attributes, request
bodies included and with no size limit. At 9 KB an Alert, without bodies, they were most of one install's 180 MB. Settings ›
Storage & privacy shows the file's size, clears those lines for resolved Alerts and rebuilds the file; open Alerts keep
theirs, because Verify reads them.
