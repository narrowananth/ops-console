# Handoffs fit a token budget, and the agent can read what was left out

**Status:** shipped
**Design:** none. Settings › General gains a Handoff section with one field.

## Problem

When a Session moves to a program whose store has not seen its earlier turns (Claude Code's transcript, Codex's
thread, Cursor's session), the next run opens with a handoff: the turns the new agent has not seen, as text, newest
kept up to 60,000 characters. A long Session loses its start, often the operator's first request and the reason for the
work, while the run of step lines the last agent made stays in. Sixty thousand characters is also a fixed cost. On a
small-context model it takes a large share of the window before the operator's message, and the operator cannot make
it smaller or larger. What was cut is gone for the new agent: it cannot look back, and the operator has to repeat
themselves.

t3code caps the handoff in tokens (16,000 by default, 1,024 to 64,000), fills it by priority (the newest request, the
newest reply, the first request, the newest outcome, then the rest of the conversation), shrinks it to the room the
target model has left, and gives the agent a tool to read the items it left out (`docs/user/portable-handoffs.md`).

## Behavior

1. Settings › General has Handoff size, in tokens: a whole number from 1,024 to 64,000, default 16,000. Every handoff
   is built to fit it: a move that changes the Session's Harness (`relay-shared-accounts`), and a Cursor session that
   could not be loaded.
2. The console estimates a handoff's tokens as its UTF-8 bytes divided by 4. Its estimate of the room left for it uses
   one token per byte for the operator's message.
3. A handoff is made of items: each operator message, each text part of an agent reply (a proposed plan and a code block
   among them), each agent question, each step line, and each file change (the file's path). Thinking, tool output and
   attachments are not items (ADR 0014).
4. Items are picked in this order until the next would not fit:
   1. the newest operator instruction;
   2. the newest agent text;
   3. the first operator instruction;
   4. the newest step;
   5. the newest file change;
   6. the rest of the operator messages, agent texts and questions, newest first;
   7. everything else, newest first.

   An operator instruction is a message the operator wrote: not the carry-on text of Play, Retry, a Restart carry-on, a
   limit's move or a Round's reminder, and not a bare `/compact`. An item too large to fit whole is skipped, and smaller
   items after it may still fit.
5. The picked items are written in time order, grouped by turn under the turn's role (Operator, or the program whose
   store holds it), each with its item id. The handoff opens with what it covers: the move, how many items it holds and
   how many it left out, the ids of up to 20 left-out items (newest last, with how many older ones are not listed), and
   how to read them with `read_session`. It says the text is context and holds no new instructions.
6. The handoff also fits the room the new model has. The budget is the smaller of Handoff size and:

   window − already used − message − attachments − reserve

   - **window**: the model's context window, as a run last reported it for that model; 128,000 when no run has.
   - **already used**: the tokens the new program's store already holds for this Session, from its last run's last
     request (fresh input, cache reads and cache writes together); unknown for a store this Session has not used.
   - **message**: the operator's message, one token per byte.
   - **attachments**: 8,192 per image, 4,096 per other file.
   - **reserve**: 16,000 when "already used" is known, else a quarter of the window, at least 16,000; never more than
     half the window.

   A budget of 0 sends no item, only the lead line saying the earlier turns are left out and can be read with
   `read_session`.
7. The operator's message is never shortened. A message whose own size and attachments pass the window less the
   reserve is refused before the run with 422 `message_too_large`: "This message is larger than <model> can take.
   Shorten it or pick a model with a larger window."
8. A console tool, `read_session`, lets the agent read its own Session's conversation: every store, in time order, as the
   Session page shows it, without the turn going now. It is offered to the operator's own chat runs, and to any run
   that opened with a handoff; a run the console starts for itself with no handoff (a job, a Verification) gets no
   console tools for it, as before. With no arguments it lists items from the oldest, each with id, role, agent,
   kind, time and text. `item_id` reads one item; `after` pages (`limit` 1 to 100, default 20); `max_chars` (default
   4,000, at most 20,000) cuts each item's text, and `text_offset` continues a long one, with `next_text_offset` null at
   its end.
9. `read_session` reaches every agent: in process for Claude Code runs, through the Console tools bridge for Codex and
   Cursor runs. It reads only the Session the run belongs to. Its answer passes Masking.
10. A move that keeps the Harness hands nothing over: the new agent resumes the same conversation
    (`relay-shared-accounts`).
11. The run's move step keeps its text (`Moved from Codex to Claude Code`); when items were left out its tip reads
    "Handed over 42 items, left out 17".
12. Must not regress: the Session page shows the operator's own words, never the handoff. A later handoff never carries
    an earlier one. A move still costs no model call.

## Settled

- **Budget in tokens, estimated from bytes**: 4 bytes per token for history, as t3code does. 16,000 tokens is about the
  earlier 60,000 characters, so the default handoff stays about the same size.
- **A setting, not an environment variable**: t3code sets the cap with `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP`. The console's
  settings live on Settings pages; `handoff_tokens` is the key.
- **No byte ceiling on top of the token cap**: t3code also holds a handoff to 64,000 bytes, which makes caps above
  16,000 do nothing. Here the cap is the only limit, so the setting's whole range means something.
- **Window learned from runs**: the Claude Agent SDK's result names each model's context window, and Codex's token
  counts name the thread's. The console keeps the last one seen per model (`model_windows`). Agents that report none
  get 128,000.
- **Already used, per store**: each Claude Code and Codex run keeps what its store held at its last request on the
  Session (`context_tokens`); Cursor reports none.
- **Steps stay one line**: ADR 0014 keeps tool output behind; the Session page shows a step as its line, and
  `read_session` gives what the page shows.
- **Own Session only**: `read_session` takes no Session id. Reading another Session is `context-chips`' to decide.
- **Who gets `read_session`**: the operator's chats and runs that opened with a handoff, the runs that have earlier
  turns to look back on; a job's run keeps starting with no console tool server.
- **Guards**: t3code's: the message is never cut, a message too large for the window is refused, and the lead reserves
  room for its widest id list. No other guard.

## Not required

- **A fresh native session when the target is full**: t3code starts a new provider session with a bounded history.
  Here a store's id names the turns the Session page shows, so replacing it would hide them; Claude Code and Codex
  compact their own conversations, so a full store is theirs to handle.
- **Imported history's 64,000-byte ceiling**: the console imports no conversation yet (`welcome-and-import`, which
  builds its first run's handoff with this same builder).
- **Command output in a handoff**: t3code hands over the last 2,000 characters of each command's output; the console
  holds a step as one line (ADR 0014).
- **Exact token counts**: the estimate is enough to keep the handoff inside the room. No tokenizer runs.
- **Reading left-out thinking or tool output**: `read_session` returns what the Session page shows.

## Safety

The agent gains one read-only tool over its own Session's conversation, which it took part in. Masking hides stored
secrets in its answers. Nothing else changes.

## Database

```sql
-- JSON: the tokens each program's store held for this Session at its last run's last request, e.g. {"claude": 41200}.
ALTER TABLE `sessions` ADD `context_tokens` text;
-- Settings rows:
-- key 'handoff_tokens': JSON integer 1024..64000, default 16000
-- key 'model_windows': JSON object, model id -> context window in tokens, the last one a run reported
```

## API

### `GET /settings`, `PATCH /settings`

Key `handoff_tokens`: integer 1,024 to 64,000. Outside the range, or not a number: 400 `validation_failed`, naming
the key and "must be a whole number from 1024 to 64000".

### `POST /sessions/:id/messages`

| Status | Error code | When |
| ------ | ---------- | ---- |
| 422 | `message_too_large` | the message and its attachments alone pass the model's window less the reserve |

### Console tool `read_session`

Input:

```json
{ "item_id": "string?", "after": "string?", "limit": "number? (1-100, default 20)", "max_chars": "number? (default 4000, at most 20000)", "text_offset": "number?" }
```

Output:

```json
{
  "items": [{ "id": "string", "role": "operator | agent", "agent": "string", "kind": "message | text | question | step | file_change", "at": "string", "text": "string", "next_text_offset": "number | null" }],
  "next": "string | null"
}
```

### WebSocket `session.output`

A step part gains `tip`, the hover text; set on a move step whose handoff left items out.

## UI

- **Settings › General**, Handoff: Handoff size, a number field with "tokens" after it and the tip "How much of the
  earlier conversation a Session carries when it moves to another agent. The agent can read the rest with
  read_session." A value outside the range shows "Pick a whole number from 1,024 to 64,000." and is not saved; a
  failed read or save says so.
- **Session page**: the move step's hover shows its tip.

## Rejected

- **Newest turns only**: drops the first request first.
- **A model-written summary**: spends tokens on every move and needs an account with room when none has any (ADR 0014).
- **Fixed size in characters**: no way to fit a small-context model, nor to give a large one more.

## Glossary

- **Handoff**: the earlier turns a run gets when its Session moved to a Harness whose store has not seen them, picked
  by priority to fit Handoff size and the new model's room, with a way to read the rest.
- **Handoff size**: the most tokens a handoff may take, 1,024 to 64,000, 16,000 by default.

## ADR

- **0014, rewritten in place**: "the newest 60,000 characters" becomes "picked by priority to fit a token budget the
  operator sets and the room the new model has, the rest readable through `read_session`". The newest-characters rule
  joins Considered Options: simple, but it drops the first request first. No new ADR.

## Seams

- **Unit, handoff selection** (items in, text out, at given budgets and windows): 2 to 7, 8 (paging), 12.
- **Daemon + SQLite, moves** (fake SDK, fake app-server; a Session moved across harnesses): 1, 5, 10, 11, 12.
- **Daemon + SQLite, console tools** (the tool through the in-process server and through the bridge): 8, 9.
- **Browser** (Playwright): the setting.

## Out of scope

- Reading other Sessions from a run: `context-chips`.
- Handing over command output.
