# Privacy: what the console keeps on this Mac, and deleting it

**Status:** shipped
**Design:** a third tab, Privacy, on Accounts & Privacy (`frontend/src/privacy/privacy-pane.tsx`), after Accounts and Usage.
**Open:** nothing was run against a long-lived install: the cleanups ran on test data and a copy of a real database, not on the operator's own data folder. Unverified: how long `du` takes on a data folder with far more files than the one measured (3.3 GB of worktrees took 1.7 s), and how long the database rebuild holds the daemon for a database over 200 MB.

## Problem

The data folder grows without a way to see or trim it. On one install it held 6 GB: 3.3 GB of Session worktrees, 1.5 GB of Claude's own transcripts, 388 MB of attached files, 180 MB of database. The operator wanted a place to see that, delete Sessions with everything saved for them, and have the console clean up on its own, because a big folder slows the Mac.

Reading that install turned up two leaks, not only age:

- Deleting a Session never deleted its attached files: 62 of 67 attachment folders belonged to no Session, 339 MB of 388 MB.
- Deleting a Session with no Repo never deleted its working folder: 21 of 22 such folders belonged to no Session.

And the database is smaller than it looks: 123 of its 180 MB is the Monitor's Alerts, which hold up to 9 KB of sample log lines each, and only 34 of it is chat Sessions. The conversation is not in the database: Claude Code keeps it in the account's own folder.

## Behavior

### Storage

1. `GET /privacy/storage` reports the bytes of eight kinds: Session worktrees, Claude transcripts (each account's `projects` folder), attached files, Sessions without a Repo, files the agent made, the database (file, log and shared memory), browser data and MCP packages. Folders are measured with `du`, live, when asked.
2. For attached files, Sessions without a Repo and files the agent made, which are kept in one folder per Session id, it also reports `leftover_bytes`: what sits in folders whose id no Session has. The other kinds report null: a worktree is not kept apart from a live Session's by its name, and transcripts are Claude's.
3. It also reports how many Sessions there are and how many have a run going, and how many resolved Alerts still hold sample lines and how many bytes those lines are.

### Deleting Sessions

4. `POST /privacy/sessions/delete` takes `{ scope: 'ended' | 'all' }`. `ended` deletes every Session with no run going. `all` first stops each run that is going and waits up to 10 seconds for it to end, then deletes every Session. A run that will not end leaves its Session in place, counted as `skipped`.
5. A deleted Session takes with it everything saved for it: its row, its worktree (the Repo Session's removal hook runs `git worktree remove`), its conversation in every account folder (not the copy in the Claude Code home, which neither this delete nor the daily sweep reads), its attached files, the files the agent made, its Browser tabs and processes, and, for a Session with no Repo, its working folder. Its runs' steps, subagents, usage and Run outcomes stay for their 90 days, and the Usage history stays for good. The answer is `{ deleted, skipped, freed_bytes }`, the bytes the Session's own folders held.
6. Deleting one Session from Sessions now also deletes its attached files and its working folder. Both were left behind before.

### Leftovers

7. `POST /privacy/leftovers/clean` deletes the folders of the three per-Session kinds whose name is a Session id and which no Session has. It never deletes a name that is not a Session id, a file, or a link: a link to a folder is skipped, never followed. It never deletes a worktree folder: one may belong to work that is not a Session. It answers `{ folders, freed_bytes }`.

### The Monitor's Alerts

8. `POST /privacy/monitor/compact` takes `{ older_than_days }`, 0 to 365. It clears the sample log lines of resolved Alerts last seen more than that many days ago, 200 Alerts per statement with a pause between, then empties the database's write-ahead log, rebuilds the file and empties the log again. The Alert, its counts and its history stay. Open Alerts keep their samples, however old: Verify reads them. 0 is every resolved Alert. It answers `{ alerts, freed_bytes }`.
9. The rebuild holds the daemon while it runs: about a second for 180 MB, measured on a copy. `VACUUM` writes the new file through the log, so the second emptying matters: without it the log is as large as the database.

### Cleaning up by itself

10. The `privacy` setting holds two choices, each off (null) or 1 to 365 days, and both start off: `delete_ended_sessions_after_days` and `clear_resolved_alert_samples_after_days`. A daily job deletes ended Sessions last used more than that long ago, as `ended` does (a Session with a run going is never touched), and compacts the Monitor's resolved Alerts, as 8 does. With both off it does nothing.

### Tab

11. Privacy lists the eight kinds with a bar as long as its share of the largest, its size, and "N belong to no Session" where there are leftovers, with Measure again.
12. Under Clean up now, four rows, each asking first: Clear what no Session holds (the button names the size, and is off with nothing left); Shrink the Monitor's saved log lines (older than 7, 30 or 90 days, or every resolved Alert); Delete Sessions that have ended; Delete every Session, which says how many runs it stops and asks for the word DELETE to be typed.
13. Under Clean up by itself, one dropdown for each choice in 10: Off, or after 7, 30, 90 or 180 days (the Alert choice stops at 90).
14. After a cleanup the tab says what it did and freed. A failure shows the daemon's message.

## Settled

- **Reuse the Session's own removal path.** Deleting a Session in bulk calls the same `SessionsService.remove` and hooks as deleting one, so the worktree, conversation, browser and processes go as they do today; only what that path left behind was added to it.
- **Leftovers are named, not guessed.** Only the three folders kept per Session id are cleared by name. Worktrees and transcripts are not, because their names do not say whether something else owns them.
- **No cap on what Claude keeps.** Claude Code has its own setting for how long it keeps conversations; the console does not change an account's Claude settings. A Session's conversation goes when the Session does.
- **Off until turned on.** An automatic delete of a person's work is never the default.

## Not required

- Deleting a Session's pull request, branch or commits: the Git host and the Repo are not touched.
- Pruning the Action Log, which records what the agent did, or the Monitor's Scans, which already age out after 30 days.
- Deleting usage or run history with a Session: the Usage history is kept forever and the run detail for 90 days (`analytics-kept-forever`).
- A size limit for the data folder, or a warning when it grows.
- Undo.
- MCP packages and browser data have no delete here.

## Safety

Only paths built from a Session id inside the data folder are deleted: the id is checked against the Session table, and a folder name is read as a Session id only when it is one. Nothing is built from a request body, which is `ended` or `all`, a whole number of days, or nothing. The Privacy tab's delete-everything needs the word typed. The agent has no tool for any of it.

## Database

None. The `privacy` setting is a key of the settings table with a default.

## API

`GET /privacy/storage`, `POST /privacy/sessions/delete`, `POST /privacy/leftovers/clean`, `POST /privacy/monitor/compact`, and `PATCH /settings` with `{ privacy }`. `shared/src/privacy.ts` holds the shapes.

## Seams

- **Storage, deleting, leftovers, Monitor and the daily pass** (backend over HTTP, real folders and a real held-open run, `backend/test/privacy.test.ts`): 1 to 10.
- **A Session with no Repo takes its folder** (`backend/test/anonymous-session-folder.test.ts`): 5, 6.
- **Tab** (frontend e2e, API mocked, `frontend/e2e/privacy.spec.ts`): 11 to 14.
- **A real data folder** (by hand): 1, 4, 8.

## Glossary

- **Leftover**: a folder in the data folder that was kept for a Session and belongs to none now.
