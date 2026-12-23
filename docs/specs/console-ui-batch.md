# Console UI batch

**Status:** shipped
**Design:** Sessions list, Session view, Pull requests page, sidebar, Accounts & Privacy in `design/`.

## Problem

The operator reported a set of faults and gaps in daily use:

- A Session whose composer holds unsent text looks the same as an empty one in the Sessions list, and coming back to it shows no caret.
- The Sessions list is plain where T3 Code is informative: a pull request badge with no hover, no card on hover, no waiting state.
- The Pull requests page filters the activity with the operating system's dropdown, its scrollbar sits on the comments, the filter opens on All activity, and deleting a comment goes through a popover listing every comment of the operator's.
- Small controls are too small to click, the sidebar order is not the order the operator works in, a prompt cannot be linked to, and the Setup agent is a second place to run Claude.

## Behavior

### Sidebar and controls

1. The Operate group lists Sessions, Pull requests and Monitor, in that order.
2. The collapse button in the header of the Sessions list and of the Pull requests list is a 32 px square with an 18 px icon. On the folded rail it is 40 px.
3. The Connect group has no Setup entry, and no screen, button or link in the console names a Setup agent. `/setup` opens Welcome and `/permissions` the Sessions page.

### Sessions list

4. A Session other than the open one whose composer holds text that was not sent shows a Draft badge on its row. The badge appears when the operator leaves the Session with text in the composer, and goes when the text is sent or cleared. It survives a reload, as the draft does.
5. Opening a Session puts the caret at the end of its draft in the composer, or in the empty composer, unless the focus is in another field. Coming back to a Session by switching Session or by switching browser tab shows the caret.
6. The pull request badge on a row is its own hover target, coloured by the newest pull request's state. With one pull request it reads its number, and hovering shows one line: status icon, number, title. With more than one it reads `+N`, and hovering lists each pull request (status icon, number, title). While the pointer is on the badge the row's card stays closed.
7. Hovering the rest of the row opens the card: the title, the Repo and its Git host (or "No Repo: a folder of its own"), the Repo's folder, the branch, a warning line when the Repo's checkout is on another branch than the Session's, the state, the model, effort and Access mode, when it started and was last active, then the pull request list.
8. A row whose agent is working shows a blue spinner and `Working` with the seconds under a minute and minutes after. A row whose agent waits on subagents shows a grey spinner and `Waiting` with the same time. An idle row shows the bare age (`19h`, `2d`).

### Session view

9. A user message has a Copy prompt link button beside Copy. It copies a link to that message in its Session; opening the link shows the Session with that message in view. The link carries no `#`.
10. A Scroll to end button shows when the view is scrolled up.
11. The subagent row under a turn, the subagent card, Lineage, the waiting line with `Subagent needs approval`, and `Syncing messages…` are in [session-panel-and-subagents](session-panel-and-subagents.md) 11 to 14.

### Pull requests page

12. The Activity filter is the console's own dropdown (the one the Session composer menus use), never the operating system's control. It opens on Open threads, and the default is marked as such in the list. The choice is not kept across pages.
13. The page's scrollbar never draws over the comment box, the filter or a comment: the Overview panel keeps room on its right edge.
14. Each comment of the operator's own has a three-dot button. Its menu has Delete; choosing it asks to confirm, then deletes that comment. A comment that is not the operator's has no button. A thread has no menu of its own, on Overview and in diff threads alike.

### Session browser

15. Keys, clipboard, paste, drops and their limits in the Session browser are in [session-browser](session-browser.md) 57 to 61.

### No Setup page

16. The console has no Setup page, Setup terminal or Setup agent. What the Setup agent did is done by the Setup tools, which a Session message gets in any Session but a PR Session, each running at once with no Approval ([sessions-set-up-connections](sessions-set-up-connections.md)). A Masked field shows in the Session where a question would, and the agent gets a Secret placeholder.
17. Full Disk Access, Start at login and the Keychain show on Accounts & Privacy, in the On this machine section after Display and Notifications. A refused Keychain handover shows there too.
18. When macOS refuses a read for lack of permission, `read_local_file` and `list_local_folder` tell the operator to turn on Full Disk Access under Accounts & Privacy, On this machine.

## Settled

- **Draft**: the draft is the text already kept per Session; the list reads it and listens for changes. No new store.
- **Caret**: focus moves on opening a Session, not on every render.
- **Merging**: a pull request's merged state shows in the badge colour and the status word. T3 Code has no further merge indication to copy.
- **On this machine**: the Accounts & Privacy section holding the Mac's permissions. Start at login is included where the daemon can read it.
- **Setup tools**: the services the Setup agent called (Connections, Connectors, MCP Servers, masking, the local reads) serve the Setup tools. The daemon has no terminal gateway and no `mcp-setup` entry.

## Safety

The Setup tools write the console's own records and read local files; [sessions-set-up-connections](sessions-set-up-connections.md) states their reach. A secret typed in a Masked field never reaches the agent or the transcript, and the console masks what it reads.

## API

### Common

No new error codes.

### `GET /terminals/keychain-wait`, `GET /terminals/keychain-handover`

Served by the `keychain` controller.

### `GET /terminals/disk-access`, `GET /terminals/start-at-login`

Read for Accounts & Privacy. `POST /terminals/disk-access/settings` and `POST /terminals/start-at-login/settings` open System Settings.

### No terminal routes

The daemon has no `POST /terminals`, `GET /terminals`, `DELETE /terminals/:id`, `POST /terminals/:id/secrets` or `POST /terminals/:id/tools/:tool`, and no `/terminals/:id` WebSocket.

### Subagent in the Session payload

`subagents[]` has `model` (string or null). An Approval has `subagent_id` (string or null).

### `GET /sessions/:id/secret-requests`

The masked fields this Session's agent waits on, for a page that opens after one was asked: `{ data: [{ request_id, label }] }`. The label says what the secret is, never its value.

### `POST /sessions/:id/secret-requests/:request_id`

Body `{ value }` (a non-empty string): the operator's answer. 204 with no body. `404 not_found` when no such request waits for this Session. The value stays in the daemon; nothing returns or logs it.

### WebSocket `/ws` events

`secret.requested` (`{ session_id, request_id, label }`) when the agent asks for a masked field, and `secret.settled` (`{ session_id, request_id }`) when the operator answered or a Stop or the Session's end took it away.

## Database

The Approval's `subagent_id` is a nullable column.

```sql
ALTER TABLE approvals ADD COLUMN subagent_id TEXT;
```

Rows from before it stay null.

## UI

- **Sessions list**: Draft badge, PR badge hover, row card, status chips.
- **Session view**: Copy prompt link, Scroll to end.
- **Pull requests page**: dropdown, spacing, comment menu.
- **Accounts & Privacy**: the `On this machine` section after Notifications.
- **Sidebar**: order, no Setup entry, larger toggles.

## Rejected

- **A new draft store**: the text is already kept per Session.
- **A separate Setup page that is only a status card**: the operator asked for the module to go.
- **The operating system's `<select>`**: draws an unthemed popup the app cannot style.

## Glossary

- **Handover refusal**: shows on Accounts & Privacy.
- **Draft**: text in a Session's composer that was not sent.

## Seams

- **Sidebar and shell** (frontend e2e, `shell.spec.ts`): 1, 3, 17. **Sessions list** (`sessions-list.spec.ts`): 2, 4 to 9.
- **Transcript** (frontend e2e): 10.
- **Pull requests page** (frontend e2e, `pr-scroll.spec.ts`, `pr-thread-actions.spec.ts`): 12, 13, 14.
- **Masked field** (frontend e2e, `secret-request.spec.ts`): 16. The Setup tools are pinned in [sessions-set-up-connections](sessions-set-up-connections.md).
- **Local reads** (`local-sources.test.ts`): 18.

## Out of scope

- Per-subagent Stop, opening a subagent as a Session, subagent transcripts.
- Autofill and native popups in the Session browser.
