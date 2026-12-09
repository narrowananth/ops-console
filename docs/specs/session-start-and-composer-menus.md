# Session start on any branch, and composer menus

**Status:** shipped
**Design:** none. The New Session card keeps its layout. The composer's toolbar holds one settings pill; the design's Workspace screen is not redrawn.

## Problem

Starting a Session on a branch the Repo's own folder had checked out failed with "is checked out in the Repo's own folder.
Switch that folder to another branch, then try again". The operator had to leave the console to start work. A branch that
only origin has needed a pull request first, and a new branch could only be made after the Session started. The red error
also stayed after the operator picked another branch.

In the composer, files could not be mentioned from the keyboard, and the placeholder gave no hint of the menus.

## Behavior

1. The branch list of a new Session shows the Repo's local branches, then the branches only origin has, tagged `on origin`.
   The list fetches origin first; with no reachable origin it shows what was last fetched.
2. A branch the Repo's own folder holds starts a Session on a detached HEAD at that branch's commit, moved forward to
   origin when behind. The Session keeps the branch's name. The folder keeps its branch and its changes.
3. A branch only origin has is fetched and made a local branch tracking it, then the Session starts on it.
4. A name typed into the branch list that no branch has offers "Create <name>". Start makes the branch at the newest commit
   of the Repo's default branch, fetched from origin, and the Session starts on it.
5. Switching an idle or failed Session to a branch the Repo's own folder holds detaches its worktree at that
   branch's commit the same way.
6. An error from Start clears when the operator picks or creates another branch.
7. The composer placeholder reads `Ask anything. @ files, $ skills, / commands, & repos`, except while the agent works.
8. A word that starts with `$` opens the skills menu, wherever the word starts: the start of the
   message, after a space, after a line break, in front of text already there. The menu is for the word before the cursor.
   A pick replaces that word and nothing else, puts the cursor after it and keeps the rest of the message. A typed `$name`
   or `/name` at the start of the message that matches a skill runs it.
9. A word that starts with `/` opens a commands menu: `stop` while the agent works, `diff` when the Session has changes, `pr`
   when a pull request can be opened, `skills` and `files`, which open those menus at the cursor. Picking a command removes
   the word, leaves the rest of the message and runs the command. Text that matches no command, such as an old
   `/skill-name`, sends as typed.
10. A word that starts with `@` opens a files menu narrowed by the letters after it. Names that start with the letters come
    first, then names that hold them, then paths that do; shorter paths first. Files git ignores are not listed.
11. A Repo Session lists the files of its own worktree, each with its name and folder. An Anonymous Session lists the files
    of every imported Repo, each tagged with its Repo's name.
12. Picking a file writes its path after the `@`: relative to the worktree in a Repo Session, absolute in an Anonymous one,
    in quotes when it holds a space.
13. Arrows move, Enter or Tab picks, Escape closes until the word changes, in every menu. With no row, Enter sends.
    The menu is a listbox and the message box names the row that is picked with `aria-activedescendant`.
14. The menus show only in a Repo Session and an Anonymous Session. A `pr_review` or dev-tools Session shows none.
15. The composer's toolbar holds Attach on the left, and on the right one settings pill, then Play
    (only while a paused or stopped run can carry on), Stop and Send (Queue while the agent works). A second row under the message box does not exist.
16. The pill reads the model's short name and the effort, such as `Sonnet 5.5 High`, with the Claude mark. It opens one
    popover over the message box, no wider than the box except in a very narrow Session column, which it still fits.
17. The popover has a search box (focused on open) over the model list, the effort list under `Reasoning`, and a footer chip
    that names the Session's Access mode. The chip opens four icon buttons in order of trust: lock for Supervised, pencil for
    Auto-accept edits, sparkle for Auto, shield-off for Full access. The picked mode's name and description show under them,
    worded as the terminal's Access dropdown words them.
18. A pick saves at once and applies from the Session's next run. The popover stays open for the next pick.
19. Typing narrows the models; Enter picks the first match. Down arrow leaves the search box for the list, arrows walk a
    list, Escape or a click outside closes the popover and returns the focus to the pill.
20. Other Repos open to the Session by a typed `&name` ([open-other-repos-to-session](open-other-repos-to-session.md)); the
    composer has no Repos icon.
21. The pill shows no context-used chip: the console holds no per-Session context usage.
22. Skill and file picks are chips in the message, drawn in line with the text: a skill as its name in words (`code-review`
    as `Code Review`, `caveman:cavecrew` as `Caveman Cavecrew`) with a cube, a file as its own name with a badge for its
    extension and its path in the tip. Text goes before, between and after chips. Mentions of both kinds mix in any order.
23. A chip is one unit: Backspace and Delete remove it whole, the arrow keys step over it, a selection that holds it copies it,
    and undo and redo step over it. A copy from the message box, or of a sent message with its Copy button, pastes back as chips; text from anywhere else pastes as text.
24. What is sent is the plain text: `$code-review`, `@src/app.ts`, and in an Anonymous Session the absolute path. A chip only
    changes how the console draws it. A skill runs as a skill only when its mention opens the message; elsewhere it is text
    the agent reads. A message restored from a draft, taken back from the queue or sent shows its `$name` and `@path` words as
    chips again, the same chip in the conversation. `/command` leaves no chip: it runs when picked.
25. Attach, drag and drop onto the message box, and paste take any file: pictures, video, audio, PDFs and Office files, text,
    archives, anything else. Each is a chip in a row above the text, in the order added: a picture or a video's first frame
    (an icon when the browser cannot read the video), else an icon for its kind, with the name, the size and an `x`. Several
    files go at once. A file that fails to upload says why in its chip and the others stay; an empty file is refused in its
    chip. A chip in the text has an `x` too. A file stays through a reload, a page switch and an upload that ends while
    another page is open, until its `x` removes it or the message is sent; a chip taken out of the text leaves its file in
    the row ([edit-and-draft-files](edit-and-draft-files.md)).
26. The agent gets each sent file as a line `- <name>: <path> (<type>, <size>)` under "Attached files", saved in the Session's
    `attachments/` folder that a run may read. Pictures are read from that path like every other file. The conversation shows
    the sent files as chips with their size under the text.
27. A message copied with its Copy button, or text copied from the message box, carries more than its words: this browser
    keeps beside it the files, the skill and the picked elements. The words copy as written, each file as its
    `[📎 name]` where it sat, with no list of paths. Pasted into any Session's box, the same words bring all of it back: each
    file is fetched from where it sat and attached to this Session, so it outlives the Session it came from (under another
    name if this box already holds that name, and the words follow; a file the box holds whose chip is not in the text goes
    back in as the same file); the skill is picked again; the elements are carried.
    A file that cannot be fetched is left out of the words, and a line above the box names it. The same holds for a paste
    of words that name `[📎 name]` files nothing carried, which are left out and named. Only the last copy is kept, and only
    for a paste of exactly its words.

## Settled

- **Detached, not refused**: git allows one checkout per branch. The Session detaches at the branch's commit, as it already
  does for the default branch, and the agent makes a branch for its fix.
- **A new branch is explicit**: the request says `new_branch`; a name no branch has and no flag still fails validation.
- **File list**: read with `git ls-files` (tracked plus untracked, ignore rules applied), kept five seconds per folder, 30
  rows at most.

## Not required

- **Fresh remote branches without a network**: the list shows the last fetch.
- **Commits on a detached branch Session reach the branch**: they do not; the agent switches to a branch of its own first.

## Safety

No change. Creating a branch and fetching run in the daemon, logged in the Action Log as git actions.

## API

### `GET /repos/:id/branches`

Each branch gains `remote`: true when only origin has it. Local branches come first.

### `POST /sessions`

A `repo` Session takes `new_branch`: true to make `branch` at the newest default branch, and `from_origin`: true for a
branch only origin has, which is fetched and made a local branch tracking it.

### `GET /file-menu?session_id=&q=`

`{ data: { items: [{ path, name, dir, repo }] } }`. `repo` is null in a Repo Session. 404 for an unknown Session; an empty
list for a Session kind with no menu.

## UI

The New Session card's branch list, the composer's three menus and its settings popover. States: reading, error, no match.

## Rejected

- **A commands list in the daemon**: the commands are actions of the page the Session is on, so they live in the page.
- **Refusing a branch the folder holds, with advice**: the operator's goal is a Session, not a lesson in worktrees.
- **A provider rail in the popover**: Claude is the only provider, so a rail would hold one icon that does nothing.
- **Model, Effort and Access as separate chips with a second row under the box**: three menus and two rows of chrome for
  settings the operator changes a few times a day.

## Seams

- **Backend + SQLite** (`workspace.test.ts`): 1 to 5, 10 to 12.
- **Backend + SQLite** (`skill-kinds.test.ts`): 8.
- **Browser** (`workspace.spec.ts`): 15 to 20, 25, 26.
- **Browser** (`skill-kinds.spec.ts`): 8 to 10, 13, 22 to 24.
- **Backend + SQLite** (`agent-sessions.test.ts`): 25, 26 (the saved type and size, the empty file).
- **Browser** (`session-card.spec.ts`): 16, at a wide and a narrow window.
