# Privacy and cleanup

See how much the console keeps on your machine, delete Sessions, and turn on cleanup by itself. Everything here is in Settings › Storage & privacy.

## See what it keeps

The tab lists the size of each kind of data: Session worktrees, Claude transcripts, attached files, Sessions without a Repo, files the agent made, the database, browser data and MCP packages. Press Measure again to refresh.

## Clean up now

Each asks first:

| Button | Removes |
| ------ | ------- |
| Clear what no Session holds | Files left behind by deleted Sessions |
| Shrink the Monitor's saved log lines | Sample log lines of resolved Alerts older than 7, 30 or 90 days |
| Delete Sessions that have ended | Every Session with no run going |
| Delete every Session | Every Session, after stopping its runs. Type DELETE to confirm |

<div class="callout warn">

A deleted Session takes its worktree, conversation, files and browser tabs, and cannot be brought back. Your Git host and branches are not touched.

</div>

## Clean up by itself

Under Clean up by itself, choose when to delete ended Sessions (after 7, 30, 90 or 180 days) and clear resolved Alerts' log lines (after 7, 30 or 90 days). Both are off until you turn them on.

## What the console trims on its own

- Monitor history after 30 days.
- Run details and health checks after 90 days.
- Transcripts no Session holds after 14 days.

The Action Log, the record of what the agent did outside its own process, is never trimmed. Where the data folder is: [CLI and files](/docs/cli/#files-and-folders).
