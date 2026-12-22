# Server runtime: what was left

**Status:** shipped
**Design:** Settings › Diagnostics, Settings › Secrets, Settings › Remote access, the command palette, the composer

## Problem

The daemon had gaps an operator runs into on a bad day. A crash left a lock that blocked the next start. A corrupt
database failed with a raw SQLite error. One stray promise rejection ended every Session's run. The service log grew
forever. A timed-out command left its children running. There was no way to run the console without a service manager.
Diagnostics could not reach the log level, heap snapshots or metrics the daemon already had. A secret had to be pasted
into the Keychain even when it lived in 1Password. Reporting a problem with the console meant writing the issue by hand.
Attached files were stored once per upload, typed by their names, unbounded in size, lost when a fork's source was
deleted, and could not be handed to a Session the agent spawned.

## Behavior

### Daemon start and life

1. The daemon lock holds the pid and that process's start time. A live pid that started at another time is a different
   process, and the lock is taken over.
2. A `state.db` that is corrupt or not a database stops start with one line: the file, how to start over, where the
   pre-update copy is, and `ops-console doctor`. `ops-console start` prints it.
3. An unhandled rejection is logged once by its text and the daemon keeps running. An uncaught exception is logged
   before Node stops.
4. The service log named by `OPS_CONSOLE_LOG_FILE` rotates past 10 MB, keeping three copies, by copy and truncate.
5. A command run with a timeout or an abort runs in a process group of its own; the group gets SIGTERM, then SIGKILL two
   seconds later, on macOS and Linux as on Windows.
6. `ops-console serve [--port <n>]` runs the installed daemon in the terminal with the service's environment, forwards
   Ctrl-C and SIGTERM, exits with the daemon's code, and refuses while a daemon already holds the data folder.

### Diagnostics

7. Logging sets the lowest level the daemon writes and turns a line per pushed WebSocket event on or off; both last
   across restarts.
8. Resources writes a heap snapshot to the data folder's logs and says where; SIGUSR2 does the same.
9. Trace spans show each name's average heap growth, and browser spans from the web client's requests and page views.
10. OTLP export has a Metrics URL beside Traces and Logs: memory, CPU, event loop delay and utilization, requests by
    method and status class, runs by outcome, process groups and failed exports. Labels hold no routes, names or ids.
    Nothing is sent until a URL is saved here or set in the environment.

### Secrets

11. Any stored secret, or a string inside a stored JSON secret, may be an `op://vault/item/field` Secret reference. The
    Keychain keeps the reference; every reader gets the secret through the 1Password CLI, held in memory five minutes
    and masked from then on. Settings › Secrets shows whether `op` is installed and signed in, sets the account, checks
    a reference without showing it, and lists the items holding references.

### Terminals, Remote access, replies

12. A terminal names the program its shell runs in its tab, the dock header and its delete prompt.
13. Remote access warns when the tailnet uses an exit node (LAN addresses may stop answering) and when Tailscale SSH is
    on (the tailnet policy decides who gets a shell).
14. A reply that names an image by a path in the Session's folder draws it inline; an image in a tool result is kept
    once by its bytes and shown as a thumbnail in the work log.

### Feedback and triage

15. A Session's agent has `send_feedback` when the Feedback mode allows it: never with `off`, only after the operator
    asked with `on_request` (the default), whenever it hits a problem with the console's own tools or pages with `on`.
16. A Feedback report keeps what it is about, what happened, what was expected and the workaround, scrubbed of
    secrets, file paths, email addresses, user names in URLs and long random runs, plus the version, OS and which tools the Session's last turns called (never their
    input or output). At most three per Session and ten in all per hour.
17. Settings › Diagnostics › Feedback sets the mode, writes a report, lists the kept reports newest first with an Open
    GitHub issue link filled in with the report, and deletes one after a confirm.
18. `ops-console feedback [--kind …] [--about …] [--expected …] [--workaround …] <what happened>` keeps a report and
    prints the issue link; `feedback list [--json]` prints the kept reports. Nothing is ever sent.
19. Triage an issue, from the palette, Diagnostics or `ops-console triage [<what went wrong>]`, starts a Triage
    Session: its first message is the triage playbook, this install's facts with secrets masked, and what went wrong
    or a request to ask first. The palette and Diagnostics open the Session; the CLI prints its address.

### Attached files

20. An attached file is saved under the SHA-256 of its bytes with the operator's extension, so the same file attached
    twice to one Session is one file. Each message still names it by the operator's file name.
21. An image's type, served and told to the agent, comes from its first bytes: a JPEG named `.png` is served as JPEG, a
    page named `.png` as bytes. A pasted screenshot with no extension is told as an image.
22. A file over 200 MB is refused with 413, before upload when the composer knows its size and by its Content-Length or
    as the bytes pass 200 MB otherwise. An upload that would leave under 512 MB free is refused with 507. Nothing is
    left behind; uploads a stopped daemon left half-written are cleared at the next start.
23. A fork gets a copy of the source's attached files, and its transcript names the copies, so they open and the agent
    reads them after the source is deleted.
24. `spawn_sessions` takes `files` per entry: absolute paths of files attached to the calling Session or in its output
    folder. Each is copied into the new Session's folder and listed in its first message. Any other path refuses the
    whole call before a Session starts.

## Settled

- **Feedback report storage**: SQLite rows; the newest 200 are kept, older ones go as new ones come.
- **Triage Session**: an Anonymous Session started by `POST /triage`; its playbook is the console's own text, not a
  skill.
- **Attached file name**: the SHA-256 of the bytes; files saved before under a uuid still open.
- **Attachment limits**: 200 MB per file (`ATTACHMENT_MAX_BYTES`, shared with the composer); 512 MB free disk kept.
- **Files a spawned Session gets**: only from the caller's attached files and output folder. The agent copies any other
  file to its output folder first, where the operator sees it.

## Not required

- **Sidecar metadata per attached file**: the message names the file, its type and size; nothing else needs a record.
- **Signed upload URLs**: uploads use the console's credential like every other route.
- **Sending a report anywhere**: the operator files the GitHub issue, or not.
- **Offline `ops-console feedback`**: it needs the daemon running, as `remote` and `pair` do.

## Safety

The agent gains `send_feedback`, which only keeps a scrubbed report on this machine and is rate-limited, and `files` on
`spawn_sessions`, which copies files the operator attached or the agent wrote to its output folder. A Triage Session is
an Anonymous Session with the operator's Access mode; it changes nothing without the operator's go-ahead and files
nothing.

## API

- `GET /feedback` → `{ data: FeedbackReport[] }`; `POST /feedback` `{ kind, subject, expected, actual, workaround,
  source?, session_id?, turns? }` → `{ data: FeedbackReport }`; `DELETE /feedback/:id` → 204.
- `GET /feedback/setting`, `PUT /feedback/setting` `{ mode }`.
- `POST /triage` `{ description? }` → `{ data: { session_id, title } }`; `GET /triage/facts` → `{ data: { text } }`.
- `POST /sessions/:id/attachments?name=` → 201 `{ data: Attachment }`, 413 over the limit, 507 short of disk.

## Database

- `feedback_reports`: id, created_at, source, session_id, kind, subject, expected, actual, workaround, version,
  platform, trace (JSON).
