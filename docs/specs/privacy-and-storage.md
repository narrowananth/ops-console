# Privacy and storage

**Status:** current
**Screens:** Settings › Storage & privacy (What this machine keeps, Sessions, Files and logs, Worktrees, Cleanup rules,
Database)

The data folder grows with Session worktrees, agent transcripts, attached files, browser data and the database. This
area shows the operator what the console keeps on this machine, deletes Sessions with everything saved for them, clears
folders no Session owns, trims the Monitor's saved log lines, removes old logs, browser data and worktrees nothing
needs, and gives the database file's free space back to the disk. Every automatic cleanup is off until the operator
turns it on.

## Behavior

### What this machine keeps

1. `GET /privacy/storage` reports the bytes of nine kinds, measured live when asked: Session worktrees, Subagent
   worktrees (those in Repo folders, [worktree-cleanup](worktree-cleanup.md) 2), Agent transcripts (each Claude
   account's `projects` folder, and the `sessions` folder of the Codex home and of each Codex account's folder),
   Attached files, Sessions without a Repo, Files the agent made, the Database (file, log and shared memory), Browser
   data and MCP packages. Folders are measured with `du -sk` (60 second cap; a failure reads 0), and on Windows by
   adding up file sizes without following links.
2. For Attached files, Sessions without a Repo and Files the agent made, which are kept in one folder per Session id
   (`attachments/`, `anonymous/`, `outputs/`), it also reports `leftover_bytes`: what sits in folders whose name is a
   Session id no Session has. The other kinds report null. What a Server keeps in the data folder is in no kind; it goes
   when the Server is deleted ([servers](servers.md) 7).
3. It also reports how many Sessions there are and how many have a run going, and how many resolved Alerts still hold
   sample lines and their bytes.
4. The section lists the kinds with a bar as long as each one's share of the largest, its size, and "N belong to no
   Session" where there are leftovers, with Measure again. It notes that Usage history stays for good and run details
   go after 90 days.

### Deleting Sessions

5. `POST /privacy/sessions/delete` `{ scope: 'ended' | 'all' }`. `ended` deletes every Session with no run going. `all`
   first stops each run going and waits up to 10 seconds for it to end; a run that will not end leaves its Session in
   place, counted as `skipped`. A Session whose removal throws is skipped too and logged.
6. A deleted Session takes its row, its side chats, its worktree (through the Repo Session's removal hook), its
   conversation in the Claude Code home and every account folder, its Codex threads and those of its conversations
   closed by `/clear` in the Codex home and every Codex account's folder, its Cursor conversation in the Cursor
   account's folder, its attached files, the files the agent made, its Browser tabs, profile folders and processes, and,
   for a Session with no Repo, its working folder. A thread goes whichever agent ran on Codex. Codex deletes it first
   (`thread/delete` on a short-lived app-server), with its subagents' threads and its rows in Codex's databases, since
   it deletes no thread whose file is gone. After 30 seconds, or when Codex fails, the files go all the same and the
   daemon log says that the title and first message may stay in Codex's database. Cursor keeps its commands' output and
   its subagents' conversations in the account's folder until the account is removed, which the delete dialogs say. What
   no Session holds goes in the daily sweep ([usage.md](usage.md) 15). Its runs' steps, subagents, usage and Run
   outcomes stay for their 90 days, and Usage history stays. The notes Claude Code may keep for each Repo
   (`projects/<folder>/memory` in the Claude Code home) stay too, also when the Repo or a Claude account goes; an
   account's own folder is deleted with the account, notes included. The answer is `{ deleted, skipped, freed_bytes }`,
   the bytes the Session's own folders held.
7. Deleting one Session from Sessions (`DELETE /sessions/:id[?worktree=remove|keep]`) does the same for it and its side
   chats, attached files and agent files included. A Session or side chat with a run going is 409 `session_busy`.

### Leftovers

8. `POST /privacy/leftovers/clean` deletes the folders under `attachments/`, `anonymous/` and `outputs/` whose name is a
   Session id no Session has. It never deletes a name that is not a Session id, a file or a link (a link is skipped, never
   followed), and never a worktree. It answers `{ folders, freed_bytes }`.

### The Monitor's saved log lines

9. `POST /privacy/monitor/compact` `{ older_than_days }`, 0 to 365, clears the log line and Samples of resolved
   Alerts last seen more than that many days ago, 200 Alerts per statement with a 25 ms pause between. When any were
   cleared it empties the write-ahead log, runs `VACUUM`, and empties the log again. The Alert, its title, its counts
   and its history stay; without its log line it reads by its title, and Suspicious goes by the route path alone. Open
   Alerts keep both, which Verify reads. 0 is every resolved Alert. It answers `{ alerts, freed_bytes }`.
10. The rebuild holds the daemon's main thread while it runs.

### Cleaning up by itself

11. The `privacy` setting holds `delete_ended_sessions_after_days` and `clear_resolved_alert_samples_after_days`, each
    null (off) or 1 to 365, both off at first. The daily job `privacy-cleanup` deletes ended Sessions last active before
    the cutoff, as `ended` does, and compacts resolved Alerts as Behavior 9 does. With both off it does nothing.
12. The `storage_cleanup` setting holds `logs_after_days` and `browser_after_days`, each null (off) or 1 to 3650, and
    the worktree rules ([worktree-cleanup](worktree-cleanup.md) 15), all off at first. Its sweep runs once at start
    (through the start-up queue), whenever the setting changes, and every hour (job `storage-cleanup`). One sweep runs
    at a time; requests made while one runs collapse into one more.
13. With `logs_after_days` set, the sweep walks `traces/` and `logs/` in the data folder and deletes rotated files
    (`*.log.<n>`, `*.ndjson.<n>`) last written before the cutoff. It skips links, and stops if the retention is turned
    off mid-walk.
14. With `browser_after_days` set, the sweep deletes each folder under `browser/` whose own time and newest top-level
    entry are older than the cutoff, so its tabs next open signed out. A folder holding Chromium's `SingletonLock` is
    open and stays. Named cookie profiles (`browser-profiles/`) are not touched.
15. Besides worktrees, Storage cleanup touches nothing else: Sessions, leftovers and the Monitor's lines go only through
    Behaviors 5 to 11.

### Reclaim

16. `GET /maintenance` reports `database: { bytes, reclaimable_bytes, offered, reclaiming, last }`. Reclaimable is the
    file's free pages times the page size; `offered` is true from 1 GiB (`RECLAIM_OFFER_BYTES`).
17. `POST /maintenance/reclaims` answers 202 and starts a reclaim. It is 409 `invalid_state` while one runs, below the
    offer, or when the disk lacks the space `VACUUM` needs for its copy and the log (the message names the folder and the
    bytes).
18. A reclaim holds new runs ("The database is being reclaimed; try again when it is done"), pauses the runs going and
    waits up to 30 seconds for them to wind down, empties the log, runs `VACUUM` with its copy in a temporary file, and
    empties the log again. Then it lets runs start and plays the paused ones again. `last` records when it finished, the
    bytes before and after, and any error. Each change sends `maintenance.changed`.
19. Dismiss hides the offer in this browser, keeping the reclaimable bytes it was dismissed at, until reclaimable space
    reaches that figure plus 1 GiB; the row then says the offer was dismissed.

### The tab

20. Settings › Storage & privacy has, top to bottom: What this machine keeps; Sessions (Ended Sessions, Delete ended
    Sessions by itself, Delete every Session); Files and logs (Clear what no Session holds, Shrink the Monitor's saved
    log lines, Clear resolved Alerts' log lines by itself); Worktrees (Remove worktrees nothing needs, and the kept
    ones); Cleanup rules (Delete old rotated logs, Delete old browser data, and the four worktree rules,
    [worktree-cleanup](worktree-cleanup.md) 21 and 22); Database (the file's size, what is reclaimable, Reclaim and
    Dismiss, the last reclaim).
21. Every Clear and Delete asks first. Clear what no Session holds names the size and is disabled with nothing left.
    Shrink offers older than 7, 30 or 90 days, or every resolved Alert. Delete every Session says how many runs it stops
    and needs the word DELETE typed.
22. Delete ended Sessions by itself offers Off or after 7, 30, 90 or 180 days; Clear resolved Alerts' log lines by
    itself offers Off or 7, 30 or 90 days.
23. Delete old rotated logs, Delete old browser data and Remove idle worktrees are switches with a day count: turning
    one on opens a draft at 8 days, saved on Enter or when the field loses focus, clamped to 1 to 3650.
24. After a cleanup the tab says what it did and freed. A failure shows the daemon's message.

## Settled

- **One removal path**: bulk delete calls the same `SessionsService.remove` and kind hooks as deleting one Session, so
  worktree, conversation, browser and processes go the same way.
- **Leftovers are named, not guessed**: only the three folders kept by Session id are cleared. Worktrees and transcripts
  are not, because their names do not say whether something else owns them.
- **No cap on what Claude keeps**: the console does not change an account's Claude settings; a conversation goes with
  its Session.
- **Off until turned on**: an automatic delete of the operator's work is never the default.
- **Two settings, two jobs**: `privacy` (daily, Sessions and Alert lines) and `storage_cleanup` (hourly, rotated logs,
  browser data and worktrees). A managed policy can lock `storage_cleanup`.
- **Reclaim pauses runs instead of stopping the daemon**: `ops-console doctor` stops the daemon for it instead.
- **Dismiss is per browser**: a hidden offer elsewhere does not hide it here.

- **Kept for a set time, with no setting**: a Server's readings go after 30 days ([servers](servers.md)), and the copy
  of the database from before an update that changed the tables after 3 days ([app-and-install](app-and-install.md) 65).
  The copy is not in the Database figure (1).

## Not required

- Deleting a Session's pull request, branch or commits: the Git host and the Repo are not touched.
- Pruning the Action Log or the Monitor's Scans, which age out after 30 days.
- Deleting usage or run history with a Session (Usage history is kept forever, run details 90 days).
- A size limit for the data folder, a warning when it grows, or undo.
- Deleting MCP packages from this tab.
- Sweeping the installed console's `daemon.log` rotations, which live in the platform logs folder.

## Safety

Only paths built from a Session id inside the data folder are deleted: the id is checked against the Session table, and
a folder name counts as a Session's only when it is a Session id. A Codex thread's file is found by the thread id in its
own name, which must have the exact form Codex gives it, and only in the console's own Codex home and Codex account
folders. A Cursor conversation is the folder named by its session id, deleted only when exactly one Cursor account's
folder holds it. No link is followed, and nothing in the operator's own `~/.codex`, `~/.cursor` and `~/.config/cursor`
is deleted. Storage cleanup deletes only rotated log files under `traces/` and `logs/`, folders under `browser/`, and
worktrees as [worktree-cleanup](worktree-cleanup.md) allows. No path these cleanups delete is built from a request body,
which is `ended` or `all`, a whole number of days, or nothing. Delete every Session needs the word typed. The agent has
no tool for any of it.

## Database

None of its own. `privacy` and `storage_cleanup` are keys of the settings table with defaults
(`shared/src/privacy.ts`, `shared/src/storage-cleanup.ts`). Compaction sets `alert_samples.samples` to `[]`
and `alerts.log_line` to empty; `resolved_with_samples` counts the resolved Alerts that hold either.

## API

All routes sit under `/api` behind the session token.

- `GET /privacy/storage` → `{ items: [{ id, label, bytes, leftover_bytes }], total_bytes, sessions: { total, running },
  alerts: { resolved_with_samples, resolved_sample_bytes } }`.
- `POST /privacy/sessions/delete` `{ scope }` → `{ deleted, skipped, freed_bytes }`.
- `POST /privacy/leftovers/clean` → `{ folders, freed_bytes }`.
- `POST /privacy/monitor/compact` `{ older_than_days }` → `{ alerts, freed_bytes }`; 400 `validation_failed` out of range.
- `PATCH /settings` `{ privacy }` or `{ storage_cleanup }`.
- `DELETE /sessions/:id?worktree=remove|keep` 204; 409 `session_busy`.
- `GET /maintenance`; `POST /maintenance/reclaims` 202, 409 `invalid_state`. WebSocket `maintenance.changed`.

## UI

Settings › Storage & privacy as in Behavior 20. Loading shows `–` for sizes. A failed read shows "Could not read the
database:" with the error; a failed reclaim shows its message under the row.

## Tests

- `backend/test/privacy.test.ts` (real folders, a held-open run): 1 to 3, 5, 6, 8, 9, 11, Safety.
- `backend/test/anonymous-session-folder.test.ts`: 6, 7.
- `backend/test/storage-cleanup.test.ts`: 12 to 15. The worktree rules' tests are in
  [worktree-cleanup](worktree-cleanup.md).
- `backend/test/maintenance.test.ts`: 16 to 18.
- `frontend/e2e/privacy.spec.ts` (API mocked): 4, 6, 20 to 22, 24. `frontend/e2e/workspace.spec.ts`: 6 (what stays).
- `frontend/e2e/storage-and-background.spec.ts`: 23. `frontend/e2e/maintenance.spec.ts`: 19, 20.
