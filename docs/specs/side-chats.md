# Side chats

**Status:** shipped
**Design:** none. The side chat opens as a tab of the right panel, laid out like the Session panel, and its list sits in
the Session panel.

## Problem

An operator who wants a quick answer about a Session's work (what a function does, why a test failed) has to ask in
the Session itself. The question and its answer then sit in the Session's history, the agent may change course, and
while the Session works the question waits in the queue. t3code has side chats for this (`docs/user/thread-sidebar.md`
"Side chats", `apps/web/src/components/chat/useSideChat.ts`, `SideThreadPane.tsx`): a second conversation that starts
with the thread's context and runs beside it.

## Behavior

1. `/side <question>` or `/btw <question>` in a Session's composer starts a side chat and sends it the question. The
   Session gets no message, and its run, if one is going, goes on. A bare `/side` or `/btw` starts an empty side chat.
   Both work while the agent works: they never steer or queue.
2. The Session panel lists the Session's side chats under **Side chats**, oldest first, each with its state or "not
   used yet", and **New side chat** starts an empty one.
3. A side chat starts with the Session's conversation up to its last finished reply, and works in the Session's folder,
   with its model, effort, Access mode, harness and other Repos. A Session that has run on Codex or Cursor, or has said
   nothing yet, has no Claude Code conversation to copy: its side chat is told to read the Session with `read_session`.
4. Every run of a side chat is told, in its system prompt, which Session it asks beside, that the Session may be working
   in the same folder, to change files only when asked, and to read what it has not seen of the Session with
   `read_session` and that Session's id.
5. A side chat is named by its first message, as a new Session is: by the text generator when one is chosen, else by
   its first sentence. Until then it is "Side chat". The name Claude Code gives the copied conversation is not used.
6. Text selected in one agent reply shows a toolbar with **Ask in side chat**. It starts an empty side chat and leaves
   the passage quoted (`> ` before each line) in its composer, unsent. The Session's own draft stays as it was.
7. A side chat opens as a tab of the right panel beside its Session, which stays in view, with its title, **Context
   from** the Session (a link), **Add to chat**, **Open in main view**, **Delete side chat** and **Close side chat**,
   then its conversation and its own composer.
8. Cmd-click or Ctrl-click (or a middle click) on a side chat in the Session panel opens it in the main view.
   Settings › General › Chat › **Open side chats in** (Right panel or Main view, per browser) sets where one opens
   otherwise. A side chat in the main view shows **Context from** beside its title.
9. **Add to chat** puts the side chat into the Session's next message as a Session chip, after what is typed there.
   It is off until the side chat has had a message. The agent reads the side chat on demand with `read_session`. Typing
   `@` and the side chat's title in the Session's composer adds the same chip (`context-chips`).
10. **Close side chat** on a side chat that has had no message deletes it. One that has had a message stays, listed
    under Side chats.
11. **Delete side chat** asks first, then deletes it with its conversation; it is off while the side chat works.
12. Deleting a Session deletes its side chats, with their outputs and attachments; it is refused with `session_busy`
    while one of them works. Archiving a Session archives its side chats, stopping any that work; unarchiving it
    unarchives those archived with it.
13. Side chats are left out of the inbox, its search, the Recent-Session switcher, `session.next` and `.previous`, and
    the count of Sessions waiting on the operator. The Running tray still shows a side chat's run.
14. Deleting a side chat leaves its Session's folder alone.
15. Each composer takes its shortcuts only while the focus is in it; the Session's composer takes them while no other
    composer has the focus. A side chat's composer has no send-and-go-to-next or send-and-new.
16. `read_session` takes an optional `session_id` and reads that Session's conversation, masked, as it reads the run's
    own. An unknown id answers "Could not read that Session" as a tool error.

## Settled

- **Side chat**: a Session whose row names the Session it asks beside (`side_chat_of`). It is a Session in every other
  way: its own runs, queue, Approvals and composer.
- **Kinds**: a `repo` or `anonymous` Session that is not a PR Session can have side chats; a side chat can have its own.
- **Folder**: the Session kinds' folder, preparation, code refresh and after-run read the Session's row for a side chat,
  so it never makes a worktree of its own.
- **Copy**: `Transcripts.fork` at the last agent reply before the Session's newest prompt while it runs, or its last
  agent reply when it does not. The copy is made in the background after the side chat answers 201; the question is
  sent once it is made.
- **Order of a side chat in the list**: by creation.

## Not required

- **t3code's resend of an unconfirmed side chat after a reload** (`unconfirmedSideChatForks`): the daemon makes the side
  chat in one request, so there is nothing half-made for the browser to resend.
- **Moving a side chat to another project**: t3code refuses it too, and offers Fork from this response, which the
  console has.
- **Side chats on a linked machine, and OpenCode's limit on mentions**: the console has neither.
- **Confirm before delete as a setting**: the console always asks before deleting a side chat.
- **A message sent to a side chat in the instant before its conversation is copied** starts without the copy; the side
  chat is told to read the Session instead.

## Safety

No change to what the agent may do. A side chat runs with its Session's Access mode in its Session's folder, as the
Session's own runs do. `read_session` with `session_id` reads any Session on the console, masked, as the Session page
shows it to the operator.

## Database

```sql
ALTER TABLE sessions ADD side_chat_of TEXT REFERENCES sessions(id) ON DELETE CASCADE; -- the Session a side chat asks beside
CREATE INDEX sessions_side_chat_idx ON sessions (side_chat_of);
```

Migration `0091_side_chats`. Existing rows are not side chats.

## API

### Common

`Session` gains:

```json
{
  "side_chat_of": { "id": "s1", "title": "Fix the checkout 500s" },
  "side_chats": [{ "id": "c1", "title": "How often does it retry", "state": "idle", "used": true }]
}
```

- `side_chat_of`: null for any other Session.
- `side_chats`: oldest first; `used` once it has had a message.

### `POST /sessions/:id/side-chats`

Scope `sessions`. Body `{ text? }`. 201 with `{ data: Session }`, the side chat; `text` is sent to it once its
conversation is copied. 409 `invalid_state` for a Session that cannot have side chats, or an archived one; 404 for an
unknown Session.

### `POST /sessions/:id/messages`

`/side <question>` and `/btw <question>` answer 202 with `{ data: { message_id, side_chat_id } }`, start no run in the
Session, and start the side chat.

### `DELETE /sessions/:id`

Deletes the Session's side chats first. 409 `session_busy` while one of them works.

## UI

- **Right panel**: the side chat's tab (Behavior 7), resizable, wider than the Session panel. Loading, empty ("Ask a
  side question…") and error states as the conversation's.
- **Session panel**: Side chats (Behavior 2), with the start error under New side chat.
- **Selection toolbar**: Ask in side chat (Behavior 6), beside Cite (`context-chips`).
- **`/` menu**: `side` and `btw` put `/side ` or `/btw ` in the box.
- **Settings › General › Chat**: Open side chats in.

## Rejected

- **A side chat as a Fork from this response with a worktree of its own**: t3code's side chat shares the thread's
  folder, so it can read uncommitted work; a fork's fresh worktree cannot.
- **Hiding side chats from `GET /sessions`**: every page that opens a Session by id reads the list, so the inbox leaves
  them out instead.

## Glossary

- **Side chat**: a Session that asks a quick question beside another, with its conversation, folder, model and Access
  mode, while it keeps working. It is listed under the Session, deleted and archived with it, and brought back with Add
  to chat or an `@` mention.
- **Context from**: the link from a side chat to the Session it asks beside.

## Seams

- **Daemon HTTP + SQLite with the fake SDK and a Repo kind of per-Session folders** (`backend/test/side-chats.test.ts`):
  1, 3, 4, 5, 10, 12, 13 (inbox data), 14, 16.
- **Browser** (`frontend/e2e/side-chats.spec.ts`): 1, 2, 6, 7, 8, 9, 10, 13.

## Out of scope

- Side chats of a PR Session or a pull request review.
