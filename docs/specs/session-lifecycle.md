# Session lifecycle: pin, settle, snooze, archive

**Status:** ready
**Design:** the Sessions inbox in `design/ops-console-sidebar.html`, with the Settled fold of `design/ops-console-t3-shell.html`. Departure: the inbox is grouped Pinned, Active, Working, Snoozed and Settled, following T3 Code's thread sidebar (`docs/user/thread-sidebar.md`), in place of Needs you, Running and Idle.

## Problem

The Sessions inbox only grows. A Session whose pull request merged a week ago sits beside one the operator is working on now, and the only ways to tidy the list are a search or a Delete, which throws away the conversation. There is no way to keep a Session at the top, put one away until tomorrow, mark one done, or hide one for good without deleting it. T3 Code has all of these: pin, settle, snooze, archive, auto-settle, an undo toast and a Working section.

## Behavior

### Sections

1. The inbox lists Sessions in five sections, top to bottom: Pinned, Active, Working, Snoozed and Settled. A Session is in exactly one. Snoozed comes first when a Session is both snoozed and pinned; then Settled, then Pinned, then Working, then Active.
2. Pinned is in the operator's own order, the newest pin on top. Active is in last-active order, newest on top, except for the Sessions the operator dragged to a place, which keep it. Snoozed is in wake order, soonest first. Settled is in settle order, newest first.
3. With the Working section on (the default, a setting of this browser), an Active Session whose run is going (state `working`) shows under Working instead. When the run ends, fails or waits on the operator, the Session goes back to the top of Active. With the setting off, it stays in Active.
4. The filter tabs (All, Needs you, Running), the Repo picker and the search narrow every section. The search matches settled and snoozed Sessions as well. Archived Sessions are in no section and no search.
5. A section's header folds it and keeps its count, as before. Settled starts folded and lists 10 Sessions at a time: "Show more (N)" adds the next 10. A search, or the open Session, shows past the limit.

### Pin

6. Pin puts the Session at the top of Pinned. Pinning a settled Session reopens it, and pinning a snoozed one wakes it.
7. Unpin moves the Session back to Active, at the place it had there.
8. Dragging a Pinned or Active row onto another row of the same section moves it there. Dragging between sections acts: onto Pinned pins, from Pinned onto Active unpins, onto Settled settles, from Settled onto Active or Pinned reopens, from Snoozed onto Active or Pinned wakes. The drop then places the row where it fell.

### Drag to settle

8a. Each row shows Settle on hover, Reopen in Settled and Wake in Snoozed (t3code's row controls). A click acts on the row. Pressing it and dragging down or up acts on the run of rows it passes in that section, highlighted as it goes; releasing acts on all of them, and one toast offers Undo for every one. Escape cancels the drag. A row that refuses (a run going, a question waiting) stays as it is, and the toast counts the others.

### The Session menu

8b. The row's ⋯ menu, and the same menu in the open Session's header, hold: Pin or Unpin, Settle or Reopen, Snooze or Wake, Add to or Move to group and Remove from group (`session-groups`), **Regenerate title** (`text-generation-model`; it reads Regenerating… while it runs and the toast says Renamed or Kept), **Copy link**, **Copy Session ID**, **Copy branch**, Auto-settle and Archive. Copy reference (the pull request's address, else the Session link) is `mod+shift+c` and the header's Copy menu (`keybinding-registry`).
8c. After a run ended on a usage limit, the menu adds **Resume** (start the run again now), **Snooze until reset** (when the limit's reset time is known and ahead) and **Cancel auto-resume** (while Resume at reset is set for it), as t3code's Limited thread offers.
8d. `session.regenerateTitle` regenerates the open Session's title; it has no key by default, as in t3code, and Settings › Keybindings binds one.

### Settle

9. Settle marks the Session done: it moves to Settled and leaves Pinned, its manual Active place and its snooze. It stays searchable and opens as before.
10. Settle is refused (409 `invalid_state`) while the Session's run is going: "is still running. Stop it before settling." when it works, "is waiting on an Approval or a question. Answer it before settling." when it waits on the operator, and "has a queued message. Send it or take it back before settling." when a Queued message waits. Settling a settled Session changes nothing.
11. Reopen moves a settled Session back to Active, at the top. Any new message reactivates it too, whether the operator, a PR Session's Round or an Alert's Verification or Fix sends it.

### Snooze

12. Snooze hides the Session until a wake time. The menu offers the presets (by default In 1 hour, In 3 hours, This evening at 18:00, Tomorrow at 09:00 and Next week on Monday at 09:00; a preset whose time today has passed is left out, and two that wake in the same minute show once), Custom… with a date and time or an amount of minutes, hours or days, and Indefinitely, which wakes only by hand or early.
13. A wake time that is not in the future is refused (400 `validation_failed`, "is not in the future"). Snooze is refused (409 `invalid_state`) while the Session waits on an Approval, and while a Queued message waits.
14. A snoozed Session keeps working in the background. It wakes early, back to its section, when a new question or Approval reaches the operator, when its run fails, or when a new message starts a run. A question that was already waiting when it was snoozed does not wake it.
15. Wake brings a snoozed Session back at once. A Session whose wake time passes shows in its section again without a reload.
16. Snoozing a settled Session reopens it. Snoozing keeps a pin; pinning clears a snooze.

### Archive

17. Archive takes the Session out of the inbox and the search. Its run stops if one is going, and its Queued message goes. An open archived Session closes.
18. An archived Session refuses new messages (409 `invalid_state`, "is archived and cannot receive messages. Unarchive it first."), from the operator, a Queued message, a PR Session's Round or an Alert's Verification or Fix. Pin, unpin, reorder, settle, reopen, snooze, wake and the auto-settle switch are refused the same way.
19. Settings → Archive lists the archived Sessions, newest archived first, with their Repo, a search on title, branch and Repo, and per row Unarchive and Delete. Unarchive puts the Session back where it was before. Archiving an archived Session, or unarchiving one that is not, is refused (409 `invalid_state`).

### Auto-settle

20. Every 5 minutes, and with the console's UI closed, the daemon settles a Session that has been inactive for 7 days, or whose pull request merged or closed after the Session's last message.
21. A Session is never auto-settled while it is pinned, settled, archived, has a run going or waiting on the operator, holds a Queued message, has its auto-settle switch at Never, or was reopened by the operator and has had no message since.
22. The pull request rule: the Session's pull requests are those the console opened for it and, for a PR Session or a `pr_review` Session, its own pull request. While any is open, or the Git host did not answer for one, only inactivity can settle it. Otherwise the one that finished last decides: a closed one settles it, a merged one settles it while "Settle when the pull request merges" is on.
23. A snoozed Session is not settled for inactivity. The pull request rule still settles it. A Session whose snooze ran out counts its wake as activity.
24. Settings → Sessions holds the rules: days of inactivity (1 to 90, or off), settle when the pull request merges (on by default), and keep Sessions with a pull request (off by default; on, a Session with any pull request is never settled for inactivity). The per-Session switch sits in the row menu: Auto-settle, On or Never.
25. An auto-settled Session reads "Settled automatically: inactive for 7 days" or "Settled automatically: its pull request merged" (or closed) on its row's tip. Its settle time is its last activity, so Settled keeps activity order.
26. The job reads each pull request on its own Git host once per run. A host that rate-limits or fails leaves the Session as it is until the next run.

### Undo

27. Unpin, settle, snooze and archive show a toast at the foot of the inbox for 5 seconds with Undo. `mod+z` (⌘Z on a Mac, Ctrl+Z elsewhere) undoes it while the toast shows, unless the focus is in a text field. A newer action replaces the toast.
28. Undo puts back what the action changed: an unsettle restores the Session's Active place, pin and snooze; an unsnooze restores the earlier snooze, or wakes it if it had none; an unpin restores its pin place and its snooze; an unarchive restores the Session. A snooze whose earlier wake time has passed by the time of Undo is not restored.

### Not changed

29. Delete, rename, Stop and the hover card work in every section as before. The Running tray, the Needs you badge and the PR and Alert pages still list a snoozed or settled Session's runs.

## Settled

- **Sections from columns**: the section is worked out from the Session's columns and the clock, by one function in `shared` that the inbox and the tests share. No section column.
- **Early wake**: a Session's move to `waiting_input`, `waiting_approval` or `failed`, and the start of a run, clear its snooze. An expired wake time is left in place and read as awake, so auto-settle can count it.
- **Indefinitely**: stored as the wake time `9999-12-31T23:59:59.000Z`, as T3 Code does.
- **Order**: `pin_order` ascending and `active_order` descending, both real numbers. A drop takes the midpoint of its neighbours. An Active Session with no `active_order` sorts by the epoch milliseconds of its last activity. A run start clears `active_order`, so a Session back from Working goes to the top.
- **Reopen** sets `reopened_at`; the next run start clears it. Auto-settle skips a Session with it set, which is how T3 Code keeps a thread the operator reopened.
- **Guards (from T3 Code)**: settle refused while a run goes, waits on an Approval or question, or holds a queued message; snooze refused with a past wake time, a waiting Approval or a queued message; lifecycle actions and messages refused on an archived Session; reorder refused outside Pinned and Active; archive and unarchive refused when already so; auto-settle checks the rule again against the row it writes, so a message or a reopen that landed while the job read the Git host wins.
- **closed_at**: each Git host adapter reports when a pull request closed or merged (GitHub `closedAt`, GitLab `closed_at`, Bitbucket `updated_on` once declined).
- **Settings**: `session_lifecycle` holds the auto-settle rules and the snooze presets (up to 8). The Working section switch is per browser.

## Not required

- **Offline queueing** of settle and snooze: the console is local, a failed call shows its error.
- **Closing idle terminals and running scripts on settle**: left for `repo-project-file` and `worktree-cleanup`.
- **A "Woke" marker** on a Session that woke early: it shows in its section and its state word says why.
- **Per-Repo auto-settle rules**: one set for the console.
- **Archive refusing while a Spawned Session runs**: Ops Console's Spawned Sessions do not report back to their parent, so T3 Code's delegated-task guard has nothing to protect.

## Safety

No change to what the agent may do. Archive stops the Session's run as Stop does. The auto-settle job reads pull requests on the Git host as the operator; it writes nothing there.

## Database

```sql
ALTER TABLE sessions ADD pinned_at text;
-- Pinned order, lowest first
ALTER TABLE sessions ADD pin_order real;
-- A place in Active the operator dragged to, highest first; null sorts by last activity
ALTER TABLE sessions ADD active_order real;
ALTER TABLE sessions ADD settled_at text;
-- operator | inactive | pull_request
ALTER TABLE sessions ADD settled_by text CHECK (settled_by IN ('operator', 'inactive', 'pull_request'));
-- The operator reopened it; auto-settle skips it until the next run starts
ALTER TABLE sessions ADD reopened_at text;
ALTER TABLE sessions ADD snoozed_at text;
-- 9999-12-31T23:59:59.000Z means until woken
ALTER TABLE sessions ADD snoozed_until text;
ALTER TABLE sessions ADD archived_at text;
-- 0 is the per-Session Never
ALTER TABLE sessions ADD auto_settle integer NOT NULL DEFAULT 1 CHECK (auto_settle IN (0, 1));
CREATE INDEX sessions_archived_idx ON sessions (archived_at);
```

Existing Sessions start unpinned, unsettled, awake, not archived, with auto-settle on. The first job run settles the ones inactive for 7 days.

## API

### Common

Every lifecycle route answers `{ data: Session }` with the Session as it now stands, and sends `session.updated`.

`Session` gains:

```json
{
  "pinned_at": "ISO time or null",
  "pin_order": "number or null",
  "active_order": "number or null",
  "settled_at": "ISO time or null",
  "settled_by": "operator | inactive | pull_request | null",
  "reopened_at": "ISO time or null",
  "snoozed_at": "ISO time or null",
  "snoozed_until": "ISO time or null; 9999-12-31T23:59:59.000Z for Indefinitely",
  "archived_at": "ISO time or null",
  "auto_settle": "boolean; false is Never"
}
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | no such Session, or `after_id` names none in the section |
| 409 | `invalid_state` | archived; settle or snooze blocked; reorder outside Pinned and Active; archive twice, unarchive when not archived |
| 400 | `validation_failed` | a wake time not in the future; a bad body |

### `POST /sessions/:id/pin`

Body `{ "order": number }` optional: the pin place, for Undo. Without it the Session goes to the top.

### `POST /sessions/:id/unpin`

### `POST /sessions/:id/order`

Body `{ "after_id": string | null }` (null is the top of the section) or `{ "order": number }`. Acts in the section the Session is in: Pinned or Active.

### `POST /sessions/:id/settle`, `POST /sessions/:id/unsettle`

### `POST /sessions/:id/snooze`

Body `{ "until": "ISO time" }`.

### `POST /sessions/:id/wake`

### `POST /sessions/:id/archive`, `POST /sessions/:id/unarchive`

### `PATCH /sessions/:id`

Adds `auto_settle: boolean`.

### `GET /sessions`

Leaves archived Sessions out. `archived=true` lists only them, newest archived first.

### `GET /settings`, `PATCH /settings`

Adds `session_lifecycle`:

```json
{
  "auto_settle_after_days": "1 to 90, or null for off; 7",
  "auto_settle_on_merge": "boolean; true",
  "auto_settle_keep_pull_requests": "boolean; false",
  "snooze_presets": "up to 8 of { kind: after, minutes } or { kind: at, day: today | tomorrow | monday … sunday, time: HH:MM }"
}
```

## UI

- **Sessions inbox**: the five sections. Each row gets a ⋯ menu on hover and focus: Pin or Unpin, Settle or Reopen, Snooze (presets, Custom…, Indefinitely) or Wake, Auto-settle (On, Never), Archive. A snoozed row shows its wake time (`3h`, `2d`, `∞`) where the time since active was. Rows drag as in Behavior 8. The undo toast sits at the foot of the list.
- **Custom snooze**: a small dialog with Date and time or Duration, and Snooze, disabled until the time is in the future.
- **Settings → Sessions**: the auto-settle rules, the snooze presets and the Working section switch. Loading, error and saved states as the other panes.
- **Settings → Archive**: the archived list with its search; loading, empty ("No archived Sessions") and error states.

## Rejected

- **A `section` column**: early wake and a passing wake time would need writes on a timer; working it out on read needs none.
- **Archive refusing while the run goes**: T3 Code stops the work instead; so does this.
- **Keeping Needs you, Running and Idle beside the new sections**: two groupings of one list; the Needs you tab and the state words keep that view.

## Glossary

- **Sessions inbox**: grouped Pinned, Active, Working, Snoozed and Settled.
- **Pinned Session**: a Session the operator keeps at the top of the inbox, in an order of their own.
- **Settle**: marking a Session done; it moves to Settled, stays searchable, and any new message reactivates it.
- **Snooze**: hiding a Session until a wake time or by hand; it wakes early on a new question, Approval, failure or message.
- **Archive**: taking a Session out of the inbox and the search, into Settings → Archive; it refuses messages until unarchived.
- **Auto-settle**: the daemon settling a Session after days of inactivity or when its pull request merges or closes.
- **Working section**: the inbox section for Active Sessions whose run is going.

## ADR

None. The change keeps SQLite rows (ADR 0001) and contradicts no ADR.

## Seams

- **Backend + SQLite** (`backend/test/session-lifecycle.test.ts`, Supertest against the agent daemon): 6, 7, 9, 10, 11, 13, 14, 16, 17, 18, 19, 20, 21, 22, 23, 26, 29 (list and search), and the order routes of 8.
- **Unit** (same file, the `shared` functions): 1, 2, 3, 12, 15, 25, 28 (the undo plan).
- **Frontend** (Playwright, `frontend/e2e/session-lifecycle.spec.ts`): 4, 8 (menu path), 24, 27 and the Archive page of 19; `frontend/e2e/session-groups.spec.ts`: 5 (paging), 8a, 8b (Regenerate title, Copy link), 8c (Snooze until reset).

## Out of scope

- Worktree cleanup on settle: `worktree-cleanup`.
- Settle scripts: `repo-project-file`.
