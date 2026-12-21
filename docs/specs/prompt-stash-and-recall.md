# Prompt stash and recall

**Status:** shipped
**Design:** none. The stash badge sits on the composer's top edge, and its menu opens inside the message box.

## Problem

A prompt half written for later had nowhere to go but the Session's draft, which the next message overwrites, or
another app. A prompt sent a minute ago had to be typed again or copied out of the conversation. t3code has both: a
prompt stash on `mod+s` and ArrowUp recall of sent prompts (t3code `docs/user/composer.md`, Prompt stash and Recall a
sent prompt; `apps/web/src/promptStashStore.ts`, `components/chat/useComposerStash.ts`, `ComposerStashMenu.tsx`,
`ComposerStashBadge.tsx`, `components/chat/composerPromptHistory.ts`).

## Behavior

1. `mod+s` (Cmd+S on macOS, Ctrl+S elsewhere) in a Session's composer stashes the draft: its words, skills, carried
   elements, attached files and picked elements, newest first. The box empties and the stash badge pulses. The key is
   always the console's, so the browser's Save never opens; typed in another field, it does nothing.
2. `mod+s` in an empty box restores the stash's only entry, or opens the stash menu when it holds none or several.
3. The stash holds up to 100 prompts in this browser, shared by every Session and tab, and never deletes one on its
   own. At 100 the box stays as it was and a note says: "Stash is full. The stash holds 100 prompts. Restore or delete
   one to make room."
4. A draft whose files are still uploading, or whose upload failed, is not stashed; a note says to wait, or to retry or
   remove the file.
5. Storage that refuses the write keeps nothing and leaves the box as it was, with a note. With no browser storage
   at all the stash lives in memory for the page, and a note says it will not survive a reload.
6. Files and picked elements live in the Session's folder, so an entry holding any restores only in that Session.
   Elsewhere a note says: "Stashed files belong to another Session. Restore this prompt in the Session that received
   its files." The entry stays in the stash.
7. Restore puts the words after anything already in the box, separated by a blank line, and brings the skills,
   carried elements, files and picked elements back. A file no longer in the Session's folder is left out, and a note
   names it. The entry leaves the stash. The cursor goes to the end.
8. **Badge**: "Stash" and the count on the composer's top edge while the stash holds any; it opens and closes the menu.
9. **Menu**: inside the message box, headed "Stash" with the count. Each row shows the prompt's first line (up to 90
   characters; "(2 files)" or "(empty)" when it has no words), its file count, how long ago, and × to delete. Up and
   Down move the highlight, Enter restores it, `mod+Backspace` deletes it, Escape or a click outside closes the menu.
   With nothing stashed it says "Nothing stashed yet. Press ⌘S with a prompt in the composer to stash it."
10. Deleting the last entry closes the menu. A delete storage refused says the entry could come back after a reload.
11. `mod+s` while a queued message is being edited moves that message to the stash: the edit goes in, the message
    leaves the queue, and the edit closes. If the queue refuses, the entry comes back out and a note says the message
    is still queued.
12. **Recall**: ArrowUp in an empty box, with the cursor on its first line, brings back the Session's last sent prompt;
    ArrowUp again goes further back. ArrowDown, with the cursor on the last line, goes forward, and past the newest
    empties the box. Recall brings back the words with their skill and mention chips, without the file list the
    console appended and without file chips. Two equal prompts in a row are one step. Editing a recalled prompt makes it
    an ordinary draft: the next ArrowUp moves the cursor. A box holding files, picked or carried elements, a queued
    message being edited, or an open question keeps its arrows.
13. `composer.stash` is a keybinding command (`keybinding-registry`), so the shortcut can be changed.

## Settled

- **Uploads restore only in their Session.** t3code ties a stash's uploads to the environment that received them;
  Ops Console keeps a message's files in its Session's folder, so the Session is that boundary.
- **No re-encoding of images.** t3code compresses images into the stash because they live in browser storage. Ops
  Console's files are already in the Session's folder; the entry keeps their paths only.
- **Uploads never expire here.** A file stays in the Session's folder until the Session is deleted; a missing file is
  reported at restore, as t3code reports an expired one.
- **Notes, not toasts.** The console has no toasts; the composer's note line under the box says what happened, as the
  steer fallback note does.

## Not required

- **A question that owns the composer**: in t3code `mod+s` opens the menu while the agent's question takes the box.
  Ops Console answers questions in their own panel, so the composer stashes as usual.
- **"Older prompts load as you reach them"**: Ops Console reads a Session's whole conversation, so every prompt is
  there.
- **Mobile offline drafts**: no mobile app (operator decision 4).

## Safety

No change. The stash holds what the draft held, in the same browser storage.

## Database

None. The stash is the browser's `ops-console:prompt-stash` key.

## API

None.

## UI

- The stash badge and menu on the composer (Behavior 8, 9).
- The composer's note line for stash and restore notes.

## Rejected

- **Dropping the oldest entry when full**: t3code never discards a stashed prompt; the operator decides.

## Glossary

- **Prompt stash**: new.
- **Prompt recall**: new.

## ADR

None.

## Seams

- **Frontend (Playwright `composer-keys.spec.ts`)**: 1, 2, 8, 9 (restore, delete), 12.
- Recall's steps are a pure function (`prompt-recall.ts`, t3code `stepComposerPromptHistory`), driven by the same spec.

## Out of scope

- None.
