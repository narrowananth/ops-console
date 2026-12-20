# Steer follow-ups

**Status:** ready
**Design:** Sessions page, the composer and the Queued card on its top edge

## Problem

While the agent works, the operator can queue one message and nothing else. A correction that should reach the agent
now, like "skip the migration" or "the bug is in the other file", waits until the turn ends. The only way to get it in
sooner is Send now, which stops the run and throws away the work in flight. Typing a second thought means waiting for
the first to go out. Neither the queued message nor a second one can be edited in place.

t3code has both. Its follow-up behaviour is Steer (into the running turn) or Queue (for the next turn). Its queue holds
any number of messages, and each one can be sent now, edited or removed. It also has shortcuts for all of this
(t3code `docs/user/composer.md`, Follow-up behavior and Queued messages; `QueuedRunsControl.tsx`, `useQueuedRunEdit.ts`,
`ClaudeAdapter.ts`, `CodexAdapter.ts`).

## Behavior

1. Settings › General › Chat has **Follow-up behaviour**: Steer or Queue. The default is Steer, and the browser keeps
   the choice.
2. With a run going, Enter in the composer does the follow-up behaviour. `mod+Enter` (Cmd on macOS, Ctrl elsewhere)
   does the other one. The send button is labelled with the action Enter takes (Steer or Queue), and its tip names the
   other.
3. **Steer** puts the message into the turn that is running:
   - Claude Code and the harness agents (all run on Claude Code): the message goes into the run's input as a user
     message with priority `next`. Claude Code reads it at its next step.
   - Codex: `turn/steer` on the running turn, naming it in `expectedTurnId`.
   - Cursor: the run stops and starts again with the message. The message goes first in the queue, and the run is
     stopped the way Send now stops it.

   A steered message shows in the turn's stream as the operator's words, marked Steered.
4. A steer falls back to the queue, and the composer shows a note saying why, when:
   - the message is a command (it opens with `/` or `$`). Commands wait for the turn to end, as in t3code;
   - an Approval waits on the operator;
   - the run is between attempts (a retry, an account move) and has no turn to take it;
   - the agent refused it because the turn was ending (Codex returned an error, or Claude Code's input had closed).
5. **Queue** adds the message at the end of the Session's queue. There is no cap. The daemon keeps the queue, so it
   survives a reload, and every view shows the same queue.
6. When a run ends done, the oldest queued message starts the next run. The rest wait behind it, in order.
7. When the operator stops or pauses the run, or the run fails, the whole queue is **held**, in order. A held queue
   shows "On hold" and a **Resume** button. Resume, or sending a new message, releases it:
   - Resume starts the oldest queued message;
   - a new message joins the end of the queue and the oldest starts.
8. A daemon restart keeps the queue. A run the restart cut off carries on by itself (Restart carry-on), and the queue
   goes on when that run ends done. A Session that does not carry on keeps its queue held until Resume.
9. Each queued message has three actions:
   - **Send now**: with a run going, steers that message into the turn (Behavior 3). If the steer falls back (Behavior
     4), it stays where it is and the note says why. With no run going, it starts that message, and the rest follow.
   - **Edit**: opens the message in place, in a message box with its files, its picked elements and its own draft. The
     composer's draft stays as it was. Save keeps the message in its place in the queue, and Cancel closes the edit. If
     the message left the queue during the edit (it was sent), Save puts the edited text into the composer and says
     so. The edit is kept through a reload.
   - **Remove**: takes the message out of the queue. It is not sent. Nothing comes back into the box.
10. Shortcuts:
    - `Ctrl+Enter` sends the oldest queued message now (Send now). On macOS it works while typing in the composer. On
      Windows and Linux, where `Ctrl+Enter` is the opposite action, it does this only when the composer is empty.
      `mod+Shift+Enter` sends it now from anywhere outside the terminal, including while typing.
    - `Alt+Up` (Option+Up on macOS) with the caret at the start of the composer edits the latest queued message.
11. A steer that Claude Code had not read when the turn ended or was stopped goes back to the front of the queue, in
    order. It is not lost, and it is not sent twice.
12. The Running tray, the Agent runs page and its detail show how many messages are queued, and each one has Send
    now and Remove.
13. Sessions that take no messages (pull request thread answers, reviews) have no queue and no steer, as before.

## Settled

- **Follow-up behaviour**: per browser, like the theme. Steer is the default, as in t3code.
- **Queue order**: by position. Queue adds at the end. An unread steer and a Cursor steer go in at the front.
- **Held**: a Session's queue is held when it has messages and no run is going. The daemon releases the oldest only
  when a run ends done, when Send now or Resume is pressed, or when a new message is sent. No column holds the state.
- **Steer support** per agent: Claude and the harness agents `native`, Codex `native`, Cursor `restart`. The Session
  view carries it as `supports.steer`.
- **Claude Code input**: every Claude Code run takes its prompt as streaming input, with a uuid. Input closes once a
  `result` arrives and every steer has been echoed (`user_message_uuids`). A steer still unread when a result with
  echoes arrives keeps the input open, because Claude Code answers it as the next turn. A result with no echoes closes
  the input, and the unread steers go back to the queue (t3code's `heldResult` rule).
- **Codex steer**: `turn/steer` with `threadId`, `expectedTurnId` and `input`. An error means the turn did not take
  it, and the message falls back to the queue.
- **Turn display**: a steer adds a `steer` part to the run's streaming message. After the run, the conversation reads
  the steer from the agent's own transcript. A Claude Code `queued_command` attachment reads as an operator message.

## Not required

- **Moving queued messages up and down**: t3code can reorder the queue. Here the order is the order they were queued
  in.
- **Steer with attachments on Codex**: the files a message lists go as the text list the console already writes.
- **Exact place of a steered message after reload**: the conversation shows it where the agent's transcript put it.
- **A steer after the input closed but before the run ends**: it goes to the queue with the note (Behavior 4).

## Safety

No change. A steered or queued message runs under the Session's Access mode, as a sent one does.

## Database

```sql
CREATE TABLE queued_messages (
  id text PRIMARY KEY NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE cascade,
  -- The message as the console sends it: the operator's words, then the file list and element blocks it appends.
  text text NOT NULL,
  -- Order in the Session's queue, lowest first; the front takes one below the lowest.
  position integer NOT NULL,
  created_at text NOT NULL
);
CREATE INDEX queued_messages_session_idx ON queued_messages (session_id, position);
ALTER TABLE sessions DROP COLUMN queued_text;
```

Migration: each Session's `queued_text` becomes its one `queued_messages` row, at position 0, before the column goes.

## API

### Common

`QueuedMessage`:

```json
{ "id": "uuid", "text": "the message as sent", "created_at": "ISO" }
```

`FollowUp` result:

```json
{
  "steered": true,          // the message went into the running turn (or, for Cursor, restarted it)
  "queued": false,          // the message waits in the queue
  "id": "uuid | null",      // the queued message's id when queued
  "note": "string | null"   // why a steer fell back to the queue
}
```

| Status | Error code      | When                                         |
| ------ | --------------- | -------------------------------------------- |
| 404    | `not_found`     | no such Session, or no such queued message   |
| 409    | `invalid_state` | the Session takes no messages                |
| 400    | `validation_failed` | empty text                               |

### `GET /sessions/:id` and `GET /sessions`

`queued_message` is replaced by `queued_messages: QueuedMessage[]`, oldest first. `supports` gains
`steer: "native" | "restart"`.

### `POST /sessions/:id/queue`

Body `{ "text": string }`. Adds the message at the end of the queue. With no run going, the oldest queued message
starts at once, which is this one when the queue was empty. Answers `{ data: FollowUp }`.

### `POST /sessions/:id/steer`

Body `{ "text": string }`. Steers the message into the running turn (Behavior 3), or queues it with a note (Behavior
4). With no run going, it acts as `POST /queue`. Answers `{ data: FollowUp }`.

### `PATCH /sessions/:id/queue/:messageId`

Body `{ "text": string }`. Changes the message's text and keeps its place. Answers `{ data: QueuedMessage }`. 404 once
the message has left the queue.

### `DELETE /sessions/:id/queue/:messageId`

Removes it. 204. A message no longer queued is not an error.

### `POST /sessions/:id/queue/:messageId/send`

Send now (Behavior 9). Answers `{ data: FollowUp }`. 404 once the message has left the queue.

### `POST /sessions/:id/queue/resume`

Starts the oldest queued message when no run is going. 204. With a run going, or nothing queued, it does nothing.

The old `PUT /sessions/:id/queue`, `DELETE /sessions/:id/queue` and `POST /sessions/:id/queue/send` are gone.

### WebSocket `session.updated`

Fires on every change to the queue, as for any change to the Session row. The client reads the Session again.

## UI

- **Composer**: the send button reads Steer or Queue while a run goes. The placeholder names what Enter does. A
  fallback note shows under the box until the next send.
- **Queued card** on the composer's top edge: a header with Queued and the count, or On hold with Resume. The first
  three messages show, and the rest sit under "Show all N queued". Each row has the message in two lines with its
  chips (as today), and Send now, Edit and Remove as icons. An Edit row turns into a message box with Cancel and Save.
- **Settings › General › Chat**: Follow-up behaviour, a Steer and Queue switch, with one line on each.
- **Running tray, Agent runs page and detail**: "N queued", with each message listed with Send now and Remove.
- **Transcript**: a steer part is the operator's words in a small box inside the agent's turn, marked Steered.

## Rejected

- **A cap of 10**: t3code has none. The queue is rows in SQLite, and the card folds after three rows.
- **Steer falls back to the queue on Cursor**: t3code steers Cursor by stopping and restarting the run, and so does
  this change.
- **Stop sends the queue**: Stop holds the whole queue, as t3code does, so Stop means stop.
- **A failed run sends the next message**: t3code holds the queue on a provider failure. The operator decides what
  goes next.
- **Confirm before Remove**: t3code removes at once. A removed message was the operator's own words.

## Glossary

- **Queued message**: replaced. A message the operator queued while the Session's run was going. The queue holds any
  number, in order. The oldest goes out when a run ends done, and the whole queue is On hold after a Stop, a pause, a
  failure or a restart that did not carry on, until Resume or a new message. Each has Send now, Edit and Remove.
- **Steer**: a message the operator sends into the turn the agent is running, which reads it at its next step. Claude
  Code and Codex take it in the turn, and Cursor's run restarts with it. A command, an Approval waiting, or a turn that
  is ending sends it to the queue instead.
- **Follow-up behaviour**: what Enter does while the agent works: Steer (the default) or Queue. `mod+Enter` does the
  other. Kept per browser.

## ADR

None. Steer is a per-driver capability under ADR 0005's driver model, and the queue stays in SQLite rows (ADR 0001).

## Seams

- **Backend + SQLite (`agent-sessions.test.ts`, daemon with the fake SDK)**: 5, 6, 7, 8, 9 (Send now, Remove, edit
  through the API), 11, 13; Claude steer through streaming input (3, 4 command and Approval cases).
- **Codex driver test (fake app-server)**: 3 Codex `turn/steer`, 4 refused steer.
- **Cursor driver test**: 3 restart.
- **Transcript unit (`parts`)**: `queued_command` attachment reads as an operator message.
- **Frontend (Playwright `workspace.spec.ts`)**: 1, 2, 9 (Edit, Remove), 10, 12.

## Out of scope

- Reordering the queue (t3code drag and `queuedRunMoves`). A later change.
- The keybinding registry (`keybinding-registry`, B1) makes these shortcuts remappable. They are fixed here.
