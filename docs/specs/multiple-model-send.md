# Multiple-model send

**Status:** shipped
**Design:** none. The model picker in the composer's settings pill takes Shift-clicks; nothing else is redrawn.

## Problem

To compare how two models handle the same task, the operator had to start a Session per model, set each one's model
and paste the same prompt into each. t3code sends one prompt to several models from a new thread.

## Behavior

1. In a new Repo Session that has not run yet, Shift-click on a model in the picker adds it to the picked models, or
   takes it out. The Session's own model starts picked. The picker says "Shift-click to send the first message to
   several models, each in a Session and worktree of its own." and marks each picked row.
2. With two or more picked, the pill names the first two and counts the rest (`Opus 5.5, Sonnet 5.5, 1 more`). Taking
   models out until one is left makes that one the Session's model. A plain click on a model drops the selection and
   picks that model.
3. Send with two or more picked runs the first model in this Session and starts one new Session per other model, with
   the same Repo, branch, effort, Access mode and group, each in a worktree of its own. Every one gets the same words,
   skill and files; each new Session gets its own copy of the files. The note under the box says how many Sessions
   started in the background.
4. A model that could not start is named in the note with why. Its words come back into the box, and with two or more
   failed they stay picked. When none started, the whole message comes back.
5. A Session that has run, a pull request Session, and any Session kind other than Repo take one model: Shift-click is a
   plain pick there, and the daemon refuses a send to several models with `invalid_state`. A model named twice is
   refused.
6. A message over 120,000 characters is refused, here as for every send.

## Settled

- **First model stays here**: the Session the operator typed in runs the first picked model, so the page they are on
  shows a run.
- **Selection per Session**: the picked models are kept in this browser per Session until a send spends them.

## Not required

- **Several models after the first message**: t3code offers it only on a new thread; so does the console.

## Safety

No change. Each new Session runs with the Access mode of the one it came from.

## API

### `POST /sessions/:id/fan-out`

Body as `POST /sessions/:id/messages`, plus `models`: two or more model ids, no repeats.

```json
{ "data": { "started": [{ "model": "claude-opus-5-5", "session_id": "s1", "error": null }] } }
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | fewer than two models, a model named twice, text over 120,000 characters |
| 409 | `invalid_state` | the Session has run, has no Repo, or is a pull request Session |

## UI

The composer's settings pill and its model list. States: one model, several picked, a send that partly failed.

## Glossary

- **Multiple-model send**: one first message sent to several models, each in a Session and worktree of its own.

## Seams

- **Backend + SQLite** (`multiple-model-send.test.ts`): 3, 5, 6.
- **Browser** (`multiple-model-send.spec.ts`): 1 to 5.
