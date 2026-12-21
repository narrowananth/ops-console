# Agent questions in a panel: one answer per question, or dismiss

**Status:** shipped
**Design:** none. The question panel sits above the Session composer, where the panel of `07-workspace` already sits.

## Problem

An agent stops to ask the operator something. Claude Code does it with `AskUserQuestion`, Codex with
`item/tool/requestUserInput`. Until now the Session went `waiting_input` and the operator's next message answered.
That one message became the answer to every open question at once: Claude got the same text for each question, and so
did Codex. The panel tried to help by gluing the answers into one message, which the agent then had to pull apart.
A message the operator meant as a side note ("also check the logs") answered the question by accident. A question had
no way out short of Stop, and a Codex question asking for a key put the key in plain text into the transcript.

t3code shows these questions in a panel over its composer (`ComposerPendingUserInputPanel`). Each question gets its own
answer, keyed by question id (`pendingUserInput.ts`, `buildPendingUserInputAnswers`). A question can be dismissed, and
the Claude adapter's `canUseTool` takes questions in every permission mode.

## Behavior

1. When the agent asks, its run waits on an **Agent question**. The Session is `waiting_input`, the questions show in the
   transcript as `question` parts as before, and the **Question panel** opens above the message box.
   `question.asked` goes out.
2. An Agent question waits for the operator in every Access mode, Full access included. It is never an Approval.
3. The panel shows one question at a time, with its header, its text, its options (with descriptions) and a field to
   type an answer, and "n / m" when there are several. A single choice moves on to the next question by itself; 1-9
   picks an option unless the operator is typing.
4. Each question keeps its own answer. Typed text wins over the options picked. A multi-select question takes any
   number of picks, and picking none answers "none of these". A single-choice question needs one pick or typed text.
4a. Picking an option replaces a typed answer, and the typed text is the operator's own: it goes to the end of the
   Session's message box, after a blank line, instead of vanishing (t3code's displaced custom answer). The panel says
   "Your typed answer moved to the message box" with Put back, which makes the text that question's answer again and
   takes that copy, and only that copy, back out of the message box. A secret is never moved.
5. Send, on the last question, is enabled only when every question has an answer. It posts one answer per question id.
   The agent gets them as its own SDK expects them: Claude one string per question, keyed by the question's text, with
   several picks joined by ", "; Codex `{ answers: [...] }` per question id. The Session goes back to `working` and
   `question.settled` goes out.
6. The daemon checks the answers: every question has one, no answer is blank, and a single-choice question has exactly
   one. A missing, blank or extra answer is refused with `validation_failed` and the question stays open. Values are
   trimmed and duplicates dropped, except for a secret.
7. A Codex question marked `isSecret` is asked in a **Masked field**. The daemon keeps the value for the Session and
   Codex gets its **Secret placeholder**, as with `request_secret`. The value is never written to the transcript, the
   browser's storage or a log, and Masking covers it from then on.
8. Dismiss (× on the panel) ends the Agent question without an answer. Claude's `AskUserQuestion` is denied with a
   message saying the operator dismissed it; Codex gets an empty answer map. The agent carries on and the Session goes
   back to `working`.
9. A message typed while an Agent question is open no longer answers it. The composer queues it like any message sent
   while the run goes, and `POST /sessions/:id/messages` is refused with `session_busy`.
10. Stop, a pause, the silence watchdog and a daemon shutdown end every open Agent question of the run without an
    answer. Claude's call is denied and the run ends as before. An answer posted after that finds nothing (404).
11. A reload of the page keeps the panel: `GET /sessions/:id/questions` lists the open Agent questions, and the picks,
    the typed answers and the question the operator was on are kept in the browser per question. A secret typed
    into a Masked field is kept only in the page's memory.
12. An answered or dismissed Agent question is answered once: a second answer or dismiss finds nothing (404).

## Settled

- **Agent question**: the request id is Claude's tool use id or Codex's item id. A question's id is Codex's own, or for
  Claude the question's text, which is how Claude Code keys `answers` (t3code does the same).
- **Dismissible**: every Agent question. t3code offers dismiss only for questions that no longer hold a live provider
  request (message-mode questions). For a live one it says "Answer it or stop the turn". In Ops Console every Agent
  question holds its run, so taking t3code's rule as written would mean no dismiss at all. Both SDKs take a reply with no
  answer, so a live question is dismissed the way t3code dismisses a message-mode one: the agent hears that the
  operator did not answer, and carries on.
- **State**: in daemon memory on the run, like Approvals waiting on `canUseTool` and Masked fields. Open questions are
  listed from it; no table.
- **Order**: the panel shows the oldest open Agent question first.
- **Guards** (t3code's): a question asked on a run already stopping ends at once with no answer; the answer must cover
  every question; an answered question cannot be answered twice. No others.

## Not required

- **Questions surviving a daemon restart**: a restart ends the run as before (`02-settings-agents` Behavior 18). The open
  question goes with it and the Session reads interrupted.
- **Questions asked after the turn ends** (t3code's message-mode questions, from Codex's async agent messages): Ops
  Console takes only the questions that hold the run.
- **The answer in the transcript**: the question part shows as before. The answer reaches the agent and is not drawn
  under it.

## Safety

No change to what the agent may do. A secret answer follows the Masked field rule: the agent gets a placeholder.

## API

### Common

`AgentQuestion`:

```json
{ "id": "string", "header": "string", "text": "string", "multi_select": false, "secret": false,
  "options": [{ "label": "string", "description": "string" }] }
```

`QuestionRequest`: `{ "request_id": "string", "questions": [AgentQuestion], "asked_at": "ISO time" }`

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | No such Session, or no open Agent question with that id |
| 400 | `validation_failed` | An answer missing, blank, extra, or more than one for a single-choice question |

### `GET /sessions/:id/questions`

`{ data: QuestionRequest[] }`: the Agent questions the Session's run waits on, oldest first; empty with no run.

### `POST /sessions/:id/questions/:request_id`

Body `{ "answers": { "<question id>": ["string"] } }`. 204.

### `DELETE /sessions/:id/questions/:request_id`

Dismisses it. 204.

### `POST /sessions/:id/messages`

`session_busy` while an Agent question is open (Behavior 9).

### WebSocket `question.asked`, `question.settled`

Server to client, `{ "session_id": "string", "request_id": "string" }`: an Agent question opened; it was answered,
dismissed, or its run ended.

## UI

Question panel above the composer: header chip, "The agent asks", n / m, × to dismiss, the question, options as radios
or checkboxes with 1-9, a text field (a password field for a secret, with a line saying the agent never sees it), Back,
Next, and Send answer(s). An error from the daemon shows under the field. The message box says to answer the question
above, and Send there queues. The Sessions list's hint for `waiting_input` says to answer in the panel.

## Rejected

- **One message answers every question**: the old way. A side note answered by accident, and Claude and Codex got
  the same text for each question.
- **The composer as the answer box** (t3code types the custom answer in its composer): the panel here already has its
  own field, and keeping the composer for messages lets the operator queue a follow-up while a question is open.
- **Dismiss only for questions that no longer hold the run** (t3code): see Settled, Dismissible.

## Glossary

- **Agent question**: what one call of the agent asks the operator, one or more questions, which its run waits on
  until the operator answers each in the Question panel or dismisses it. Asked in every Access mode; not an Approval.
- **Question panel**: the panel above a Session's message box that shows the open Agent question one question at a
  time, with its options, a field to type an answer (a Masked field for a secret) and dismiss.

## Seams

- **Backend + SQLite, Claude fake SDK** (`agent-guards`): Behaviors 1, 2, 4, 5, 6, 8, 9, 12.
- **Backend, Codex fake app-server** (`codex-driver`): 5, 7, 8.
- **Existing stop test** (`agent-sessions`): 10.
- **Browser** (`question-panel` e2e): 3, 4, 4a, 5, 7, 8, 9, 11.

## Out of scope

- t3code's message-mode questions and the answered-question history in the timeline.
