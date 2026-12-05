# Edit with the full composer, files that stay in the Draft, and delete the last prompt

**Status:** shipped
**Design:** none. The edit box is the Session composer's message box, drawn in place of the prompt.

## Problem

Screenshots pasted or dropped into a Draft went missing minutes or hours later while the operator moved between
Sessions and pages, though the files were still on disk. A chip cut out of the text, or wiped by select-all and typing,
took its file with it, and Undo brought the chip back without the file. An upload that finished after the operator left
the page was never recorded. Files that came in with a copied message could share one file between two chips, so
deleting one chip did nothing, and chips in the text had no × of their own.

Editing a sent prompt gave a plain text box holding the raw message: `[📎 Screenshot … .png]` tokens and the
"Attached files" list of paths. None of the composer worked there: no files, no paste, no `$` `@` `/` `#` `&` menus.
Typing an edit, going to another page and coming back lost it. After Revert and rerun the box stayed open and the
edited prompt did not show until the daemon answered, and if a run had started meanwhile the button did nothing.

A stopped prompt could not be deleted.

## Behavior

1. A file attached to a Draft stays in it until the operator removes it with its × or sends the message. A chip taken
   out of the text (Backspace, cut, select-all and typing) leaves its file in the row above the box, still attached and
   sent with the message. Undo, or a paste of the cut words, puts the same file back in the text.
2. Every file chip has its own ×, labelled "Remove <name>": the chips in the text and the ones in the row. It removes
   that one file and every chip of it.
3. A file still uploading when the operator goes to another page or Session is in the Draft when they come back, and
   after a reload.
4. A file removed while it uploads stays removed when the upload ends.
5. Words pasted with a file the box already has in its text bring a copy of that file under a new name (`shot (2).png`),
   so no two chips share a file. Words naming a file the box holds but has not placed bring that same file back.
6. Edit from here opens the prompt in the composer's own message box, in place of the prompt: the words with a chip
   where each file sat, every file it listed (loose ones in the row), its skill and its carried elements. The "Attached
   files" list is never shown as text; Revert and rerun builds it again from the files.
7. The edit box has everything the composer has: Attach, drop, paste of files and screenshots, the `$` skills, `@`
   files, `/` commands, `#` Connections and `&` Repos menus, file and mention chips, and the elements picked in the
   Browser panel, which go to the edit box while it is open. The menus of the edit box and of the composer always show
   whole, over the conversation: above the box when there is room, else below it, no taller than the room, scrolling
   inside.
8. An edit is kept apart from the composer's Draft, by Session and message, with its text, files, skill and elements.
   It comes back open after a page switch, a Session switch or a reload. Cancel or a rerun forgets it.
9. Revert and rerun sends the edited text with its files and the picked skill, as a send does. The box closes at the
   click and the edited prompt shows in place of the old one and its reply at once. It holds there until the transcript
   has the new prompt, for 20 seconds at most.
10. A rerun the daemon refuses brings the edit box back with the text, the files and the reason.
11. While a run is going the edit stays open and Revert and rerun is disabled, with the reason in its tip and under the
    box.
12. The last prompt has Delete when no run is going (stopped, failed or ended). It asks "Delete this prompt?": "Deletes
    this prompt and the agent's reply after it. Files the agent edited since are put back." Delete puts the files back as
    an edit does, takes the prompt and the reply out of the conversation and starts no run. The note above the composer
    says what was put back, or why nothing was, and hides after three seconds; its × closes it at once. An edit's note
    does the same.
13. Delete is refused while a run is going, for any prompt but the last, and for one the Session does not have. A
    failed Session reads idle after its last prompt is deleted.
14. After a delete, the next message goes on from the conversation before the deleted prompt. Deleting the only prompt
    starts the conversation anew. A prompt an earlier edit replaced does not come back.
15. The deleted prompt's run goes with it: it leaves the Running tray and the Agent runs page, Play is gone, a resume
    at the reset is cancelled, and the message held after Stop and the subagents the run cut are dropped. The run's
    history and usage stay.
16. Deleting a Session, a Repo with its Sessions, or Sessions from Privacy leaves nothing of them in this browser: no
    Draft, files, picked elements, picks waiting for the box or edits, and an upload still going is not kept. Its
    resume at the reset is cancelled at once. Sessions kept hidden with a removed Repo keep theirs.

## Settled

- **Edit draft is not a Draft**: it marks no row of the Sessions inbox and lives under keys of its own.
- **Edit and Delete only on the last prompt**: as before, so file rewinds stay a single step back.
- **Delete cuts the transcript**: the Session points at a new SDK session id holding the lines before the prompt on its
  chain of parents, as Fork from this response makes one. The old file stays where it is.
- **Copies over shared files**: two chips of one file made removal ambiguous; a copy costs one upload.

## Not required

- **Uploads across a reload**: a file still uploading when the page reloads is lost, as before; its chip shows no file.
- **Old edit drafts**: an edit left open on a prompt that is no longer the last stays in local storage, unseen.

## Safety

No change to what the agent may do. Delete rewinds files with Claude Code's own checkpoints, as an edit does, and is
the operator's action.

## API

### `POST /sessions/:id/messages/:message_id/edit`

Takes the send body: `text` with its files listed in it, and `skill` when one was picked. A picked skill that is gone
answers 404 `skill_not_found` before any file goes back.

### `DELETE /sessions/:id/messages/:message_id`

```json
{ "data": { "reverted": { "files": ["src/a.ts"], "insertions": 2, "deletions": 1 }, "revert_error": null } }
```

- `reverted`: the files put back; null when they could not be.
- `revert_error`: why the files were not put back.

| Status | Error code      | When                                    |
| ------ | --------------- | --------------------------------------- |
| 409    | `session_busy`  | a run is going                          |
| 409    | `invalid_state` | the prompt is not the last one          |
| 404    | `not_found`     | the Session has no such prompt          |

## UI

The Session page: the composer's message box, the edit box in place of the last prompt, Edit and Delete under the last
prompt, the delete question, and the note of what was put back.

## Rejected

- **Dropping the file with its chip**: a cut or an Undo lost files the operator never meant to remove.
- **A separate edit form with fewer features**: the operator expects the box they wrote the prompt in.

## Glossary

- **Draft**: now covers the files and elements as well as the text, and excludes an Edit draft.
- **Edit draft**: the edit of the last prompt, kept by Session and message until Cancel or a rerun.
- **Delete prompt**: the action that removes the last prompt and its reply and puts the files back.

## Seams

- **Backend + SQLite** (`agent-sessions.test.ts`): 9 (files), 12 to 15.
- **Backend + SQLite** (`resume-at-reset.test.ts`): 15 (resume), 16 (resume).
- **Backend + SQLite** (`skill-kinds.test.ts`): 9 (skill).
- **Browser** (`workspace.spec.ts`): 1 to 3, 5 to 9, 12, 15 (Play), 16; 4, 10 and 11 have no test yet.

## Out of scope

- Editing or deleting a prompt before the last one.
