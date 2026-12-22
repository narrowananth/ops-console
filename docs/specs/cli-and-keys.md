# CLI commands, Session list actions and the keys with no command

**Status:** shipped
**Design:** the Sessions list of `design/ops-console-sidebar.html` (rows, menus); Settings › Notifications; the Usage
page. The CLI has no screen.

## Problem

Ops Console's CLI starts, stops and pairs the console, but it can't touch the work in it. A script or another agent
can't list Sessions, start one, send it a message, read its reply, add a Repo, or read usage without the browser.
t3code has `thread`, `project`, `usage`, `feedback`, `triage`, `environment` and `browser` commands for this.

In the Sessions list the operator acts on one row at a time, through the row's `⋯` button. There is no right-click
menu, no way to pick several rows and settle or archive them together, and nothing marks a Session whose agent finished
while the operator was looking elsewhere. Holding the shortcut modifier shows nothing, so the operator has to remember
which number jumps to which Session.

Several t3code shortcuts have no command here: New Session in this Repo, Start in background, the previous worktree,
mark read or unread, and the Usage page's views and ranges. Agents can't list Sessions at all, archived ones included.
Notifications can't skip finished turns, and device join requests can't be muted.

## Behavior

CLI: every command below talks to the running daemon on its loopback port with the session token, as `remote` and
`pair` do. With the daemon down it says so and exits 1. `--json` prints the daemon's answer as JSON for scripts.

1. `ops-console session list [--repo <name|id|path>] [--archived] [--limit <n>] [--json]` lists Sessions newest
   first, as the inbox holds them: id, state, unread mark, Repo, branch and title. `--archived` lists archived ones
   only.
2. `ops-console session start <repo|path|none> [--branch <name>] [--new-branch] [--title <title>] [--model <id>]
   [<message>|-] [--wait] [--json]` starts a Session and prints its id. A Repo is named by its name, id or a path
   inside it (`.` is this folder); `none` starts a Session with no Repo. The branch defaults to the Repo's checked-out
   branch. A message, or stdin with `-`, is sent as its first message.
3. `ops-console session send <id> <message|-> [--wait] [--json]` sends a message. A Session that is working gets it
   as a Queued message for its next turn; nothing is interrupted.
4. `--wait` on `start` and `send` waits for the turn to end and prints the agent's reply. It exits 0 when the turn
   ended done, 1 when it failed, and 3 when the agent waits on the operator (an Approval or a question).
5. `ops-console session show <id> [--messages <n>] [--json]` prints the Session's state, Repo, branch, model and its
   last `n` messages (10 by default).
6. `ops-console session configure <id> [--model <id>] [--effort <level>] [--access <mode>] [--title <title>]`
   changes those and prints the Session as it now stands; with no flag it only prints.
7. `ops-console session archive|unarchive|read|unread <id>` runs that action.
8. `ops-console repo list [--json]` lists Repos A→Z with id, branch and path. `repo add <path>` imports a repository.
   `repo rename <repo> <name>`, `repo hide <repo>` and `repo unhide <repo>` change it. `repo remove <repo>
   [--keep-sessions|--delete-sessions]` removes it; a Repo with Sessions needs one of the two flags.
9. `ops-console usage [cost|tokens|limits] [--range today|7d|30d|90d|all] [--json]` prints what the Usage page shows:
   the cost per day and per account, the tokens per day, or each Agent account's 5-hour and weekly limit with its
   reset time. The default is `cost` over `7d`.
10. `ops-console feedback --kind bug|confusing|missing --subject <what> --expected <text> --actual <text>
    [--workaround <text>]` saves the report in the data folder's `feedback/` and prints a GitHub "new issue" link with
    the report filled in. Nothing is sent: the operator opens the link and files it. `feedback list [--json]` lists the
    saved reports, newest first.
11. `ops-console triage [--no-open]` starts a Session with no Repo whose first message asks the agent to look into an
    Ops Console problem and draft an issue, the same prompt as the palette's Triage an issue. It prints the Session's
    link and opens the console on it.
12. `ops-console environment [--json]` shows this console: its name, version, port, data folder, Remote access mode,
    addresses and device counts. `environment name <name>` names it on every device (sidebar, Pair page, Remote
    access); `environment name --reset` goes back to the machine's host name.
13. `ops-console browser setup` checks that a Chrome the Browser panel can run is installed. On Linux, with none, it
    prints the install command for the system's package manager and runs it under sudo with `--yes`. Elsewhere it
    names the Chrome it found or where to get one.
14. `ops-console browser open <url>` run inside a Session's terminal opens the address in that Session's Browser
    panel. Outside one, it opens the address in this machine's browser. A terminal knows its process by
    `OPS_CONSOLE_PROCESS_ID`, on every OS; `$BROWSER` stays Linux only.

Read and unread

15. A Session is **unread** when a turn finished after the operator last looked at it. A turn the operator stopped or
    paused, and a run still going, never make it unread. Sessions that ran before this change start read.
16. Opening a Session marks it read, and a turn that finishes while it is open and the window has focus stays read.
17. Mark unread (row menu, right-click, palette, `session.toggleRead`) makes it unread until it is next opened. A
    Session with no finished turn can't be marked unread: the action is disabled, and the API answers 409
    `invalid_state`.
18. An unread row shows its title in bold with a dot before it. `session.toggleRead` (unassigned by default) toggles
    the open Session, or the selected rows.

Session list

19. Right-clicking a row, or Shift+F10 or the Context Menu key on it, opens the row's menu at the pointer: Pin or Unpin,
    Settle or Reopen, Mark read or unread, Add to or Move to group, Remove from group, Regenerate title, Copy link,
    Copy Session ID, Copy branch, Open in a window, Archive. The `⋯` button lists the same actions.
20. Mod+click (Cmd on macOS, Ctrl elsewhere) adds a row to the selection or takes it out; Shift+click selects the
    rows between the last picked row and this one, in list order. A first Mod+click or Shift+click starts from the
    open Session. A plain click opens the row and clears the selection; Escape clears it too.
21. Selected rows are highlighted, and a bar above the list says how many are selected and offers Settle, Pin, Mark
    read, Mark unread, Add to group and Archive for all of them, plus Clear. Right-clicking a selected row opens the
    same actions for the whole selection. Rows the action refuses (a running Session can't settle) stay as they are;
    one toast says how many changed and offers Undo where the action has one.
22. Holding the shortcut modifier (Cmd on macOS, Ctrl elsewhere) for 300 ms shows each of the first nine rows'
    `session.jump.N` shortcut on the row, and the composer's Send button names the shortcut Mod+Enter runs. The hints
    go when the modifier is released, the window loses focus, or another key is pressed. A jump that has no shortcut
    (the operator unassigned it, or a browser where Mod+1 is the browser's) shows no hint.

Keys with no command before

23. `session.newInRepo` (Mod+Shift+N) opens New Session with the open Session's Repo picked; with no Session open, or
    one in no Repo, it opens New Session as `session.new` does.
24. `composer.sendBackground` (Mod+Enter, Mod+Alt+Enter while the composer of a Session with no turn yet has focus)
    sends the first message and opens New Session in the same Repo, so the operator can start the next one while this
    one runs. On a Session that has run, Mod+Enter keeps sending and going to the next Session.
25. `composer.previousWorktree` (Mod+Shift+L) in New Session picks the branch of the newest Session in the picked
    Repo. With none it says so.
26. `composer.workspace` (Mod+Shift+X) opens the open Session's workspace choice: its Session worktree or the Repo
    folder. Picking the other one asks to confirm, then moves it.
27. The Usage page has three views, Cost, Tokens and Limits. C, T and L pick them (`usage.cost`, `usage.tokens`,
    `usage.limits`), and Mod+Shift+1 to 4 pick Today, 7 days, 30 days and 90 days (`usage.period.*`; Mod+Alt+3 and 4
    for the longer two on macOS). These keys work only on the Usage page, and not while typing in a field. Tokens shows
    the tokens per day; Limits shows each Agent account's 5-hour and weekly limit bars with their reset times.

Agents

28. An agent in the operator's chat has `list_sessions`: Sessions newest first with id, title, Repo, branch, state,
    unread, settled and archived. `archived: true` lists the archived ones, `repo` narrows to a Repo by name, `query`
    matches title or branch, and `limit` caps the list at 100. It is offered with `read_session`, so an agent can find
    an archived Session and then read it.

Notifications

29. Settings › Notifications has **Only when a Session needs you**, off by default. On, a completed turn makes no
    sound, toast or system notification; Approvals, questions, failures and usage limits still do.
30. Settings › Notifications has **Device join requests**, on by default. Off, a device asking to connect raises no
    system notification; the in-app request card still shows. Denying a request, or closing its card with Not now,
    mutes these notifications for 24 hours. The row says until when, and offers to turn the mute off.

## Settled

- **Unread** is the daemon's, kept on the Session row, so every device and window agrees. The browser only asks to
  mark read.
- **Selection** is this window's, kept in memory: it is not saved across reloads.
- **Feedback** never leaves the machine on its own (no telemetry, `PRIVACY.md`); the link is the operator's to open.
- **CLI writes** go through the daemon's REST routes with the session token, as a Loopback client (ADR 0003). There is
  no offline write.
- **Environment name** is a display name only; addresses and pairing don't change.
- **New Session in this Repo** is Ops Console's form of t3code's `chat.newLocal`: a new Session's workspace is picked
  per Repo, so the key picks the Repo and leaves the workspace to the Repo's default.

## Not required

- **Unread across a reload mid-run**: a turn that finishes while the page reloads stays unread until the Session is
  opened again.
- **CLI `--wait` past a daemon restart**: the wait ends with an error, and `session show` reads the outcome later.
- **Feedback upload**: none. The report stays a local file.

## Safety

No change to the agent's reach, except `list_sessions`, which reads Session titles, Repos and states the operator's
chat could already reach through the Sessions it links. `browser setup --yes` runs the package manager under sudo only
when the operator passes `--yes`, and prints the command first.

## Database

```sql
-- When the operator last saw the Session; null is marked unread or never read.
ALTER TABLE sessions ADD read_at text;
UPDATE sessions SET read_at = COALESCE(run_finished_at, created_at);
```

## API

### `POST /sessions/:id/read`

Marks the Session read. Answers `{ data: Session }`.

### `POST /sessions/:id/unread`

Marks the Session unread. Answers `{ data: Session }`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `invalid_state` | the Session has no finished turn that can read as unread |

### `Session`

Gains `unread: boolean`.

### `PATCH /remote-access`

Takes `require_approval` or `machine_name` (a string up to 64 characters, or null for the host name), or both.
`RemoteAccess.machine` is the name.

## UI

- Sessions list: unread rows, right-click menu, multi-select with its action bar, modifier hints. Loading, empty and
  error states as before.
- Composer: the Send button's hint while the modifier is held.
- Usage page: a Cost / Tokens / Limits switch beside the range. Limits has its own empty state ("No Agent account
  reports limits") and shows a read error per account.
- Settings › Notifications: two rows (29, 30).
- Settings › Remote access: a Machine name row (12).
- New Session form: Use previous branch (25).
- Session panel: the workspace choice (26).

## Rejected

- **Unread in the browser only**, as t3code's first version kept it: two windows and a phone would disagree.
- **Feedback posted to a server**: the console sends nothing anywhere unless the operator asks (`PRIVACY.md`).
- **A `thread` command name**: the console's word is Session.

## Glossary

- **Unread**: a Session whose turn finished after the operator last looked at it, or one marked unread.
- **Selection**: the Session rows picked with Mod+click or Shift+click, which list actions apply to together.

## Seams

- **Backend + SQLite** (`backend/test/session-lifecycle.test.ts`, `backend/test/session-tools.test.ts`,
  `backend/test/remote-access.test.ts`): 15, 17, 28, 12.
- **CLI against a daemon double** (`cli/test/work-commands.test.ts`): 1-14.
- **Browser** (`frontend/e2e/session-list-actions.spec.ts`, `frontend/e2e/usage-and-keys.spec.ts`,
  `frontend/e2e/notifications.spec.ts`): 16, 18-27, 29, 30.

## Out of scope

- `composer.host`: waits for SSH and WSL environments (the server runtime slice).
- `preview.zoomIn`, `preview.zoomOut`, `preview.resetZoom`, `preview.find`: the Browser panel tools.
- Theme, terminal and voice keys: their own slices.
- `workflow`: workflows are out of scope.
