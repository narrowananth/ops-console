# Sessions

**Status:** current
**Screens:** Sessions page (Sessions inbox, + New, the Session view), Pull requests page as a peer page, Settings › Sessions, Settings › Archive, the Running tray, Welcome and Import history

A Session is one conversation between the operator and the agent, in a Repo on a branch or in a folder of its own. The
operator starts Sessions from the Sessions page, keeps the ones that matter on top, settles finished ones and archives the
rest. The agent can start Sessions too: side chats, Spawned Sessions, a fork, or one per model on a Multiple-model send.
The Running tray in the sidebar follows every run that is going or ended unfinished.

## Behavior

### Kinds and starting a Session

1. `POST /sessions` with no `kind` makes a `repo` Session. A `repo` Session needs a Repo and a branch the Repo has, else
   `validation_failed`; an unknown Repo is `not_found`. `pr_review` is never accepted here.
2. With `from_origin: true` a branch only origin has is fetched and made a local branch tracking it; a branch origin does
   not have is `upstream_failed`. With `new_branch: true` a branch no one has is made at the newest commit of the Repo's
   default branch, fetched from origin first. Each step writes an Action Log row of kind `git` before it runs.
3. A branch the Repo's own folder holds starts the Session on a detached HEAD at that branch's commit, moved forward to
   origin when behind; the Session keeps the branch's name and the folder keeps its branch and changes.
4. `workspace_mode` picks where a `repo` Session works: `worktree` (its own Session worktree, the default) or `folder`
   (the Repo folder, with the branch checked out there). Worktrees themselves are the Session worktree area's.
5. Model, effort and Access mode come from the session defaults, with the Repo's overrides, unless the request sets them.
6. An `anonymous` Session needs no Repo and no branch. It works in `anonymous/<session id>` in the data folder; its
   `branch` is the branch of a clone there, null before one. When the operator names an imported Repo the agent joins it
   with `join_repo` and the Session becomes a `repo` Session.
7. The service enforces the kind rules: a `repo` Session has a Repo and a branch, or as a PR Session a Repo and a pull
   request number; a `pr_review` Session has a Repo and a pull request number; an `anonymous` Session may have a branch;
   other kinds have none of these.
8. A Session is named by its first message's first sentence; until then it reads "New session". `PATCH` may rename it.
9. When a run in a `repo` Session ends, an idle or failed Session follows the branch its worktree is on. A detached HEAD
   leaves the Session on the branch it has. `session.updated` carries the move.
10. Deleting a Session (`DELETE /sessions/:id`, `worktree=remove|keep`) is refused with `session_busy` while its run or
    a side chat's run goes. It deletes its side chats, outputs, attachments, the transcripts and Codex threads `/clear`
    closed, its checkpoint refs and the Remembered views this browser holds for it. Its branch, Agent Reviews and agent
    comments stay. With no `worktree` in the call and the On Session delete rule on, a worktree with uncommitted changes
    stays ([worktree-cleanup.md](worktree-cleanup.md), Behavior 13).

### Sessions inbox

11. The inbox lists `repo`, `anonymous` and `devtools` Sessions, up to 100 of each kind, newest active first. Side chats,
    archived Sessions and Sessions of a removed Repo are left out.
12. It has four sections, top to bottom: Pinned, Active, Working and Settled. A Session is in one: archived in none, then
    settled, then pinned, then `working`, else Active. Settled sits docked at the foot of the list.
13. Pinned is in `pin_order`, lowest first, the newest pin on top. Active and Working sort by `active_order`, highest
    first, falling back to the epoch milliseconds of the last activity. Settled sorts by `settled_at`, newest first.
14. A section's header folds it and keeps its count. Settled starts folded and shows 10 rows, with "Show more (N)" adding
    10; a search, or the open Session, lifts the limit.
15. The tabs All, Needs you (`waiting_input`, `waiting_approval` or `failed`) and Running (`working`), each with its count,
    and the Repo filter ("All Repos", "No Repo" when an anonymous or dev-tools Session exists, then the Repos with
    Sessions, hidden ones left out) narrow every section. The search matches a title, a branch, the Repo's name or
    checked-out branch, and `#<number>` of a Session's pull request. Search, tab and Repo filter are kept in the browser.
16. A row, in the default Session row layout, has three lines: the Repo badge and name ("No Repo"), the run chip, the
    Draft badge, the state word (`approval`, `question`, `failed`) and the age; the state dot, an Unread dot and the
    title (bold while unread); the branch, the pull request mark and the model. The Appearance setting may lay it out
    otherwise.
17. The run chip shows a spinner, "Working" and the time since the run started (`42s`, `36m`, `1h 05m`), or "Waiting"
    while subagents work. Hovering a busy row hides its state and time and shows Stop beside `⋯`,
    where other rows have Settle.
18. The pull request mark is the newest pull request's number, or `+N` for several, coloured by its state; hovering it
    lists each with state, number and title. Hovering the rest of the row opens the Session card: title, Repo and host,
    folder, branch, a warning when the Repo's checkout is on another branch, the state and what it means, model, effort,
    Access mode, start and last activity, and the pull requests.
19. A Draft badge marks a row, other than the open one, whose composer holds unsent text.
20. A Settled row's tip says "Settled automatically: inactive for N days", "Settled automatically: its pull request
    merged" (or closed), or when the operator settled it.
21. Up and Down move between rows, Enter opens one, Right and Left unfold and fold a section from its header.
    `session.next`, `session.previous` and `session.jump.1` to `.9` walk the shown order; holding the modifier shows the
    jump keys on the rows.
22. Mod+click toggles a row into the Selection and Shift+click picks a run of rows. A bar over the list then offers
    Settle, Pin, Mark read, Mark unread, Archive and Clear (Escape). Rows a call refuses stay, and one toast counts the rest.
23. Files dragged from the computer onto a row attach to that Session's Draft and open it. A row dragged onto a composer
    becomes a Session chip there.
24. Loading reads "Reading Sessions…", an error "Could not read Sessions.", an empty inbox "No Sessions yet. Start one
    with + New.", a filter with no match "No Session in this view.", a search with none "No Session matches “q”.". With
    no Repo imported a line reads "Import a Repo in Repos to work on its branches."

### + New

25. + New opens one panel: "Start in" lists No Repo first, then the shown Repos in Repo order, searchable. The Repo a key
    asked for, the Repo filter, or the last pick is chosen.
26. For a Repo: a searchable branch list marking `checked out`, `on origin` and `open PR`, which fetches origin first and
    shows the last fetch offline; a typed name no branch has offers "Create <name>" (a new branch from the default one).
    "Works in" picks Worktree or Repo folder. Use previous branch (`composer.previousWorktree`) takes the branch of the
    newest Session in the Repo. The picked branch is kept per Repo. An error from Start shows under it and clears on the
    next pick.
27. For No Repo: Start alone. A prompt link that opened the panel shows its prompt and model there before Start, then
    puts the prompt in the new Session's Draft and sets its model, with a notice when the model is not available.
    Closing the panel drops both. A prompt link for a Session puts its prompt in that Session's Draft. A link never
    sends. When its prompt holds a chip, or would replace a Draft, a dialog first shows the whole prompt as plain text,
    and nothing changes unless the operator agrees. A prompt with no chip and no Draft to replace asks nothing.
    Characters the message box would draw as nothing are taken out: format and control characters, tag characters and
    variation selectors. Those that draw an emoji, a flag or a joined letter stay. A stretch of blank space with over 80
    characters, or with 3 or more empty lines, becomes one empty line, since it could push words out of the message
    box's view. A prompt is cut at 8,000 characters. The dialog, the panel and a notice say what was taken out or cut,
    and Copy prompt link says when it cut the Draft.

### Lifecycle

28. Pin puts the Session at the top of Pinned, or at `order` for Undo; pinning a settled Session reopens it. Unpin takes it
    out of Pinned.
29. `POST /sessions/:id/order` moves a Session within Pinned or Active, after `after_id` (null is the top) or to `order`.
    A drop takes the midpoint of its neighbours, 1024 past an end. Outside Pinned and Active it is `invalid_state`; an
    `after_id` not in the section is `not_found`.
30. Dragging a row within Pinned or Active places it. Dragging between sections acts: onto Pinned pins, onto Settled
    settles, from Pinned onto Active or Working unpins, from Settled onto them reopens; the drop then places it.
31. Each row that can settle has Settle on hover, Reopen in Settled. A click acts on the row; pressing and dragging down
    or up acts on every row it passes in that section, Escape cancels, and one toast offers Undo for all.
32. Settle moves a Session to Settled and out of Pinned and its Active place. It is refused with `invalid_state` while the
    run goes ("the Session is still running. Stop it before settling."), waits on the operator ("…is waiting on an
    Approval or a question. Answer it before settling."), or holds a Queued message ("…has a queued message. Send it or
    take it back before settling."). Settling a settled Session changes nothing.
33. Reopen moves a settled Session to the top of Active and sets `reopened_at`. Any run start clears `settled_at`,
    `reopened_at` and `active_order`, so a new message from anyone reactivates a Session at the top of Active.
34. Archive stops the run, drops the queue, archives the side chats with it and takes the Session out of the inbox and
    the search. An archived Session refuses messages ("the Session is archived and cannot receive messages. Unarchive it
    first.") and lifecycle changes, with `invalid_state`. Archiving twice, or unarchiving one that is not, is
    `invalid_state`. Unarchive restores it and the side chats archived at the same time.
35. Settings › General has Confirm unpin and Confirm archive, off by default, and Confirm delete, on by default. Each
    makes its action ask first. With Confirm delete off a Session is deleted at once, unless it has a worktree to keep
    or delete.
36. Unpin, Settle and Archive show a toast at the foot of the inbox for 5 seconds with Undo; `session.undo` (mod+z outside
    a text field) runs it. Undo plans its calls from the Session as it was: unarchive; pin back at its order; unsettle,
    then its Active place, then its pin. A newer toast replaces the older.
37. Unread: a Session is unread when a turn finished on its own (not stopped or paused, not still working) after
    `read_at`. Opening a Session marks it read. Mark unread clears `read_at` and is refused (`invalid_state`) while no
    turn has finished; a Session marked unread while open stays unread until it is opened again.
38. Every lifecycle route answers the Session and sends `session.updated`.

### Auto-settle

39. Every 5 minutes, with or without a page open, the daemon settles a Session inactive past the rule's days, or whose
    pull request merged or closed after its last run started.
40. It never settles a Session archived, settled, pinned, reopened since its last message, with its switch at Never,
    holding a Queued message, or working or waiting on the operator.
41. The pull requests are those the console opened for the Session plus a PR Session's or a pull request's Fix session's
    own. While any is open, or the Git host did not answer for one, only inactivity settles it. Otherwise the one that
    finished last decides: closed settles, merged settles while "Settle when the pull request merges" is on.
42. Rules (Settings › Sessions, each a Repo override): Settle after inactivity, 1 to 90 days or off (7), settle on
    merge (on), keep Sessions with a pull request (off; on, such a Session is never settled for inactivity). The
    per-Session switch, Auto-settle On or Never, is in the command palette's Session actions.
43. The settle time is the last activity, so Settled keeps activity order. The rule is checked again against the row it
    writes, so a message or a reopen that landed meanwhile wins. A host that fails leaves the Session for the next pass.

### Settings › Archive

44. Settings › Archive lists archived Sessions, newest archived first, searched by title, branch, Repo name or folder,
    with Unarchive, Delete and Copy branch per row; empty, "No archived Sessions".

### Session copies the agent makes

45. **Fork from this response**: a `repo` or `anonymous` Session with a Claude Code conversation forks at a finished agent
    response into a new Session of the same kind, Repo, branch, model, effort, Access mode and plan mode, titled
    "<title> (fork)", with a fresh folder, the source's Turn checkpoints up to that response and a copy of its attached
    files. A fork of a Fix session, or of its side chat, names the same pull request and follows the same rules
    ([pull-requests](pull-requests.md)). Refused with `invalid_state` for other kinds, a Session with no conversation
    yet, or one that ran on Codex or Cursor; an unknown response is `not_found`.
46. **Side chat**: see composer-and-conversation. It is a Session with `side_chat_of` set, left out of the inbox, its
    search, the Recent-Session switcher, `session.next`/`.previous` and the Needs you count. The Running tray shows its run.
47. **Multiple-model send** (`POST /sessions/:id/fan-out`, 202): a new `repo` Session that has never run, not a PR
    Session, sends its first message to two or more models, no repeats. This Session takes the first; each other model
    gets a new `repo` Session on the same Repo, branch, effort and Access mode, with its own copy of the files, all started
    at once. The answer lists each model's Session id or error. Any other Session is `invalid_state`.
48. **Spawned Sessions** (`spawn_sessions`): offered in an operator's chat in a `repo` or Anonymous Session that no
    Alert made and no Session spawned. A side chat may start Sessions only when its Session may. Each entry names a Repo
    (name, path or Git URL of an imported Repo), a task, and optionally a model, a Spawn role (implementation by
    default) and up to 20 files attached to the Session or in its output folder. The task is plain text: the console
    reads no command in it (`composer-and-conversation.md` 46). The whole call is refused, nothing started, when an
    entry matches no Repo, two Repos, the Session's own Repo, a Repo listed twice, a bad file, or when it would make
    more than 8 of the Session's Spawned Sessions work at once.
49. Each Spawned Session is a `repo` Session on the Repo's default branch, with the starter's effort and Access mode, in
    default Interaction mode. A starter in plan mode asks the operator before the `spawn_sessions` call, with each Repo
    and task on the Approval; once approved, the Spawned Sessions edit files as their Access mode allows. The first
    message is the task plus a note: it is one of a batch, its role's duty (Implementation works on a new branch,
    commits with hooks and calls `open_pull_request`; Research, Review and Test change nothing and report), and that its
    final reply goes back as its result. One that cannot start stays, failed, with the reason. A Spawned Session cannot
    spawn. The call writes an Action Log row; it may wait for results (`wait`, `timeout_seconds`).
50. A Spawned Session's result is its last reply when its run ends, cut at 6,000 characters, delivered once to the
    starter: by `wait_for_sessions`, `session_status`, or else as a message from it (which starts an idle starter's
    turn). `wait_for_sessions` returns when all named finished, one asks or needs the operator, the timeout passes
    (600 s by default, at most 1,800 s) or the run stops; a timeout stops nothing. `cancel_sessions` stops runs and drops
    queues. `answer_session_question` answers a Spawned Session's Agent question, never one asking for a secret.
    `send_to_session` messages any Session whose Access mode allows no more than the sender's (`auto` steers or starts,
    `queue` waits).
51. Stopping, deleting or renaming the starter leaves its Spawned Sessions running; a deleted starter drops their
    `spawned_by` link.

### Imported conversations

52. Welcome, on a fresh console, finds the folders Claude Code and Codex worked in, imports them as Repos and their
    conversations as Sessions that resume where they left off. Import history lists past conversations in git folders,
    filtered by agent and searched by title, folder or branch, and imports the picked ones into their folders' Repos. A
    conversation maps to one Session and cannot be picked twice. The CLIs' files are read, never
    changed.

### Pages and Remembered view

53. Sessions (`/sessions?session=<id>`, `&message=<id>` for a linked prompt) and Pull requests
    (`/pull-requests?pr=<repo id>/<number>`) are two sidebar pages. An old `/workspace` link opens the page its `tab`
    named with the same item. A picked item that is gone drops out of the address and storage with no error. Nothing
    picked reads "Pick a Session, or start one on a branch." or "Pick a pull request."
54. Each page's list pane folds to a strip, kept per page. The sidebar's Sessions item counts Sessions waiting on an
    answer or an Approval.
55. Every page keeps its picked item in the address and its other choices (filters, folds, panels, widths) in local
    storage, parsed by schema; a value that fails to parse reads as the default. Menus, confirm steps,
    dropdowns and "Copied" flashes start closed. Picks do not sync live between tabs; drafts do
    ([composer and conversation](composer-and-conversation.md), 30).
56. A sidebar item opens its page at the address the operator last left; `/`, or an address that is no page, lands on the
    last page visited, `/monitor` the first time.
57. The sign-in token is kept in local storage; a daemon answering `unauthorized` clears it and asks for
    `ops-console open`. A reload, page switch or closed tab never stops a run.

### Running tray

58. The tray, from the sidebar's Activity card, lists runs going now and runs that ended stopped, paused, failed, at a
    limit, signed out or interrupted, until dismissed. A run that ends done leaves by itself; a new run replaces its entry.
59. Tabs All, Going, Needs you and Ended. Sections Needs you, Going (first 3, then "Show all") and "Ended · kept until you
    dismiss". Empty: one line saying what shows there. The header has today's usage, Play all (paused or stopped runs),
    Stop all going (after "Yes, stop"), Dismiss all ended and Open Activity.
60. An entry shows how long its run has gone or took, its outcome chip and failure reason, and opens in place to its
    facts (kind, start or end, Access, model, account, usage), its Queued messages with Send now and Remove, and its
    subagents nested by parent, each interrupted one with Resume.
61. Pause ends the run like Stop and keeps it as paused. Play sends "Carry on from where you stopped."; Retry asks the
    agent to try again; both name the subagents the run cut off. Dismiss takes an ended run out. A run waiting on Resume
    at reset shows when it starts, with Resume now and Don't resume. A pull request review takes no messages, so it has
    Stop and Retry only.
62. The link opens the Session, or the pull request for an answer in one of its threads.

### The agent's Session list

63. A run has the console tool `list_sessions`. It lists Sessions newest first, as the inbox holds them, or the archived
    ones with `archived: true`, narrowed by Repo name or by text in the title or branch, 30 by default and at most 100.
    Each entry gives id, title, Repo, branch, state, unread, settled, archived time and last activity.

### Message search

64. The command palette lists under "In messages" the Sessions whose messages hold the typed words, in any case, from
    three characters on. It reads the 100 most recently active Sessions that are not archived and shows at most 10. In
    each, the operator's newest matching message wins over the agent's. The snippet is 160 characters, starting 40
    before the match. A Session whose transcript cannot be read matches nothing.

## Settled

- **Sections from columns**: `sessionSection` in `shared` works the section out on read; no section column.
- **Order as real numbers**: a drop takes a midpoint, so one row write places a Session.
- **Reopen blocks auto-settle** until the next run start, as T3 Code keeps a thread the operator reopened.
- **Archive stops the run** instead of refusing, as T3 Code does.
- **Spawn limit 8 working at once** per starting Session (t3code's launch limit), not per call.
- **A Spawned Session's result reaches its starter once**, through `spawn_delivered_at`.
- **Address or storage**: the item a page shows goes in the address; everything else in local storage, per browser.
- **Fork needs a Claude Code transcript**: Codex's thread and Cursor's session cannot be copied with it (ADR 0014).

## Not required

- **More than 100 Sessions of one kind in the inbox**: the inbox reads the newest 100 per kind.
- **Live sync of picks between tabs, or between browsers**: the other tab reads them on its next load.
- **Scroll position** after a reload.
- **Offline settle**: a failed call shows its error in the toast.
- **A Spawned Session reading its starter's conversation**: it gets only its task and files.

## Safety

Lifecycle actions write only the console's rows; Archive stops a run as Stop does. Auto-settle reads pull requests on the
Git host as the operator and writes nothing there. `spawn_sessions` runs at once with no Approval outside plan mode,
only in an operator's chat, never in a job, and only for imported Repos; each Spawned Session can push and open a pull
request like any chat (ADR 0002), never force. `send_to_session` cannot reach a Session with a wider Access mode.

## Database

See `backend/src/db/schema.ts`. Columns of `sessions` this area owns:

- `pinned_at`, `pin_order` (real, lowest first), `active_order` (real, highest first; null sorts by last activity).
- `settled_at`, `settled_by` (`operator`, `inactive`, `pull_request`), `reopened_at`, `archived_at`, `read_at`,
  `auto_settle` (false is Never).
- `side_chat_of` (cascade), `spawned_by_session_id` (set null), `workspace_mode`.
- `spawn` (JSON): what the `spawn_sessions` call gave a Spawned Session and got back: `callId`, `role`, `result`,
  `resultAt`, `deliveredAt`. Null on every other Session.
- Settings key `session_lifecycle`: `auto_settle_after_days` (1 to 90 or null, 7), `auto_settle_on_merge` (true),
  `auto_settle_keep_pull_requests` (false).

## API

Errors: 404 `not_found`, 409 `invalid_state`, 409 `session_busy`, 400 `validation_failed`.

- `POST /sessions`: body `{ kind?, repo_id, branch, from_origin?, new_branch?, workspace_mode?, model?, effort?,
  access_mode? }` for `repo`; `{ kind: "anonymous", title? }`. 201 `{ data: Session }`.
- `GET /sessions?kind=&q=&archived=&cursor=&limit=`: `{ data, meta }`; archived ones only with `archived=true`, newest
  archived first. `GET /sessions/:id`.
- `PATCH /sessions/:id`: `title`, `model`, `effort`, `access_mode`, `interaction_mode`, `model_options`, `harness`,
  `extra_repo_ids`, `auto_settle`.
- `DELETE /sessions/:id?worktree=remove|keep`: 204.
- `POST /sessions/:id/pin` `{ order? }`, `/unpin`, `/order` `{ after_id } | { order }`, `/settle`, `/unsettle`,
  `/archive`, `/unarchive`, `/read`, `/unread`: 200 `{ data: Session }`.
- `POST /sessions/:id/messages/:message_id/fork`: 201 `{ data: Session }`.
- `POST /sessions/:id/fan-out`: send body plus `models` (2 or more, distinct). 202
  `{ data: { started: [{ model, session_id, error }] } }`.
- `GET /agent-runs`, `GET /agent-runs/:id`, `GET /agent-runs/usage`, `POST /agent-runs/stop-all`
  (`{ data: { stopped } }`), `DELETE /agent-runs` (`{ data: { dismissed } }`), `DELETE /agent-runs/:id` (204,
  `session_busy` while it runs), `DELETE /agent-runs/:id/resume` (Don't resume).
- `POST /sessions/:id/stop`, `/pause` (204), `/resume` (202, Play or Retry), `/subagents/:taskId/resume` (202).
- `GET /message-search?q=` (3 to 200 characters): `{ matches: [{ session_id, message_id, source, snippet }] }`, `source`
  `user` or `agent`.
- `GET /welcome`, `POST /welcome/complete`, `GET /welcome/past-work`, `POST /welcome/import`,
  `POST /welcome/import-conversations`.
- Console tools: `spawn_sessions`, `session_status`, `wait_for_sessions`, `cancel_sessions`, `answer_session_question`,
  `send_to_session`, `list_sessions`, `read_session` (`composer-and-conversation.md`). A refused `spawn_sessions`
  answers `No Sessions were started: <why>` as an error result.
- WebSocket `session.updated` on every row change, queue change and lifecycle change.
- Every work-starting Session command takes an optional `command_id`; a repeat gets the first answer.

## UI

- **Sessions page**: inbox on the left (Behavior 11 to 24), the Session view on the right (composer-and-conversation).
- **+ New panel** (25 to 27).
- **Selection bar** and the undo toast at the foot of the inbox.
- **Settings › Sessions**: auto-settle rules. **Settings › Archive** (44).
- **Running tray** (58 to 62). **Welcome** and **Import history**.

## Tests

- `backend/test/session-lifecycle.test.ts`: 28 to 34, 37, 39 to 43.
- `backend/test/workspace.test.ts`: 1 to 3, 9, 26 (branch list).
- `backend/test/side-chats.test.ts`: 10, 46. `backend/test/multiple-model-send.test.ts`: 47.
- `backend/test/spawn-parallel-sessions.test.ts`: 48 to 51.
- `backend/test/agent-sessions.test.ts`: 58, 61.
- `frontend/e2e/session-lifecycle.spec.ts`: 14, 30, 31, 35, 36, 42, 44. `frontend/e2e/session-list-actions.spec.ts`,
  `sessions-list.spec.ts`, `session-card.spec.ts`: 16 to 22. `frontend/e2e/workspace.spec.ts`, `shell.spec.ts`: 15, 25
  to 27, 53, 54, 56. `frontend/e2e/prompt-links.spec.ts`: 27 (prompt links).
  `frontend/e2e/multiple-model-send.spec.ts`: 47. `frontend/e2e/spawn-sessions.spec.ts`: 49.
  `frontend/e2e/history-import.spec.ts`, `welcome.spec.ts`: 52. `frontend/e2e/session-links.spec.ts`,
  `monitor-lists.spec.ts`: 59 to 62.

## Rejected

- **A `section` column**: every pin, settle and archive would write it beside the columns it follows from.
- **Keeping picks in SQLite**: every page would wait on a request before drawing.
- **An Approval on `spawn_sessions`**: it lost with the console's other asks (ADR 0002).
- **Spawned Sessions sharing the starter's conversation**: costs tokens in each and drags in text that is not theirs.
- **Groups Needs you, Running and Idle beside the sections**: two groupings of one list; the Needs you tab keeps that view.
