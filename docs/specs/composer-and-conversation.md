# Composer and conversation

**Status:** current
**Screens:** the Session view: header, conversation, composer with its menus, Question panel, queue card, goal row, todo
list, the Right panel (Session panel, side chats, Files and File tabs), the Viewer

The operator talks to the agent through the Session composer: words, chips for skills, files, Repos, Sessions, pull
requests and models, attached files and cited passages. While the agent works the operator can steer it or queue more.
The conversation shows what the agent said and did, with its questions, plans, files and subagents, and lets the
operator rewind any prompt, with the files, from Turn checkpoints.

## Behavior

### Composer layout

1. The composer holds Attach on the left, and on the right the settings pill, Play (only while a paused or stopped run
   can carry on), Stop while a run goes, and Send. The send button reads Steer or Queue while a run goes, Resume on a held
   queue with an empty box, and Update while a queued message is edited, when Cancel stands in Stop's place.
2. The placeholder names what Enter does: "Ask anything. @ files, $ skills, / commands, & repos" when idle; a steer,
   queue or held-queue line naming the send key while the agent works; "Answer the question above. A message typed here
   waits in the queue." while an Agent question is open; "Ask a side question. The Session keeps working." in a side chat.
3. The settings pill reads the model's short name and effort, with the agent's mark and a Plan pill while the
   Interaction mode is plan and the agent has plan mode. It opens one popover: a search over the models (Enter picks the
   first match), Reasoning (the efforts the model takes), and a footer chip for the Access mode with Supervised,
   Auto-accept edits, Auto and Full access in order of trust. A mode above the Managed policy's Access ceiling, or turned
   off by the agent's own settings, is shown and not pickable, with the reason. A pick saves at once and applies from the
   next run.
   The popover opens above the box. When a tall draft leaves too little room there, it opens at the pill, over the box,
   and scrolls inside: its search and first model are always on screen.
4. Picking another agent's model moves the Session to that agent from its next run (ADR 0014); while a run goes that is
   refused with `session_busy`.
5. In a new `repo` Session that never ran, Shift-click in the model list adds or removes models for a Multiple-model send;
   the pill names two and counts the rest ("Opus 5.5, Sonnet 5.5, 1 more"). A plain click drops the selection. The pick is
   kept per Session in this browser until a send spends it.
6. The first key typed in an idle box warms an agent process for the next message where the agent supports it. Claude
   keeps at most two such processes, each closed after 60 seconds unused.
7. A message holds at most 120,000 characters; one larger than the model can take with room to work is refused with
   422 `message_too_large`.

### Menus and chips

8. A word starting with `$` opens the skills menu, `/` the commands menu, `@` the mentions menu, `#` the pull requests
   menu and `&` the Repos menu, wherever the word starts. A pick replaces that word only. Arrows move, Enter or Tab picks,
   Escape closes until the word changes; with no row Enter sends. Each menu is a listbox the box names with
   `aria-activedescendant`. Menus show only in `repo` and `anonymous` Sessions and draw whole over the conversation,
   above the box when there is room, at most 288 px tall.
9. The `/` menu lists `stop` (working), `restart` (idle, a Session with a folder), `diff` (a Session with a folder), `pr`
   (a pull request can open), `side` and `btw` (a `repo` or `anonymous` Session that is not a PR Session), `goal` and
   `compact` (where the agent has them), `clear`, `skills` and `files`; with Settings › Chat › Skills in the / menu on,
   skills follow. A command picked runs and leaves no chip. A typed `$name` or `/name` opening the message that names a
   skill runs it; text naming nothing sends as typed.
10. The `@` menu lists, six rows each: Sessions (those linked to this one first: the Session it was spawned by or asks
    beside, its side chats, the Sessions it spawned; then the rest newest first; not itself, not archived), imported
    Repos as folders A to Z, and once a letter is typed models by name, id or agent; then up to 30 files. A `repo`
    Session lists its worktree's files (tracked and untracked, ignore rules applied, kept 5 seconds per folder); an
    Anonymous Session lists every imported Repo's files tagged with the Repo. Names that start with the letters come
    first, then names that hold them, then paths.
11. Picks write plain text: `$name`, `@path` (relative in a Repo Session, absolute in an Anonymous one, quoted with a
    space), `[@title](session:<id>)`, `@path/` for a folder, `@model:<id>`, `[#12 title](url)`, `&name`. The composer and
    the conversation draw each as a chip: a skill in words with a cube, a file by name with an extension badge and its
    path in the tip, a Session, folder, model or pull request with its kind's icon. A chip is one unit for Backspace,
    Delete, arrows, selection and undo.
12. The agent is told what each chip means: a Session to read with `read_session`, a pull request to read with `gh`,
    `glab` or `bkt`, a folder to read without changing its working folder, a model to hand part of the work to.
13. `#` lists the Session's own pull requests first, then the Repo's open ones, then its merged ones; digits match the
    number from its start, a word the title, branch or author. A Session with no Repo has none, and `#word` stays text.
14. A Session link pasted into the box, or a Session row dragged onto it, becomes that Session's chip.
15. A typed `&name` naming an imported Repo other than the Session's own opens it to the Session from that message on
    (an Opened Repo). A name inside a chip, a cited passage or a picked element opens none, and a pull request's Session
    takes none.

### Rich text, keys and paste

16. Rich text composer (Settings › Chat, on by default) styles Markdown as typed; the message is the text as typed. A
    message over 30,000 characters is left unstyled. Off, the box is plain text with chips.
17. In a ``` or ~~~ fence Enter adds a line keeping its indent, an opening fence nothing closes gets its closing fence,
    Tab adds two spaces and Shift+Tab takes up to two out. A Code chip under the box names the block's language and picks
    another from a searchable list.
18. Shift+Enter (or Enter, when Enter adds a line) continues a list or quote with the next marker; in an empty item it
    lifts a level or leaves the list. Tab and Shift+Tab move list items. mod+B, mod+I, mod+E and mod+Shift+X wrap or
    unwrap a selection in `**`, `_`, `` ` `` and `~~`.
19. `$…$` on one line (no space inside either `$`, no digit after the closing one) and `$$…$$` style as math; a `$` word
    inside math is no skill.
20. The box, its placeholder and every message read in their own direction (`dir="auto"`).
21. Undo and redo step through the composer's own history: a word and its space, a pause of a second, a paste, a chip or
    a list or code edit are each one step. A send empties it.
22. Send shortcut (Settings › Chat): Enter, mod+Enter once the message has a line break, or mod+Enter always. Hints and
    placeholders name the key. The repeats of a held key send nothing.
23. Type-to-focus: a character typed or a paste made with the focus on nothing that takes text goes into the composer;
    keys a Keybinding claims, and keys in a terminal, panel, list, menu or dialog, stay. A side chat's composer leaves
    stray keys alone, and takes its shortcuts only while focused.
24. A pasted private key, cloud key, Git host token, chat token, payment key, API key, JWT or connection-string password
    goes to `POST /sessions/:id/pasted-secrets`; the message carries its Secret placeholder as a chip naming the kind. Its
    dialog shows the kind and length and offers Remove from message, Keep masked, and Paste as is while the page still
    holds the value. If the daemon cannot keep it, nothing is pasted and the box says why.
25. A copy from the box, or a sent message's Copy, carries its files, skill and picked elements beside the words in this
    browser. Pasting exactly those words into any Session's box brings them back, each file fetched and attached there
    (renamed when the name is taken); a file that cannot be fetched is left out and named above the box.

### Attached files and the Draft

26. Attach, a drop on the box and a paste take any file: each is a chip in a row above the text, in order, with a
    thumbnail or icon, name, size and ×. A file over 200 MB (413) or one that would leave the disk nearly full (507) is
    refused; an empty file is refused in its chip; a failed upload says why and the others stay.
27. A file is kept in the Session's folder under the hash of its bytes; an image is served by the type its bytes show.
    An Office, OpenDocument, RTF, EPUB or notebook file also gets its text read out beside it, cut at 2,000,000
    characters, unless the file is over 50 MB (a notebook 16 MB) or unpacks to more than 128 MB in all. The console
    keeps answering while it reads.
28. A PNG, JPEG or WebP over 2000 px on its long edge is scaled down before upload unless Settings › Chat › Resize image
    attachments is off. An attached image opened from its chip offers Annotate (a pen in three colours, Undo, Clear,
    Save), which uploads the drawing in place.
29. The agent gets each sent file as a line under "Attached files" with its path, type and size, in a folder its run may
    read; the conversation shows the files as chips under the text.
30. The Draft keeps its words, files, skill, Cites and picked elements per Session through page switches, reloads and
    closing the app, and shows the same in every window: the desktop app, a browser and each of its tabs. The page writes
    it as the operator types and sends it to the daemon (`PUT /drafts`); the newer change wins, and one made while the
    daemon was away goes out when it is back. The same holds for the edit of a sent prompt or a queued message, answers
    to an Agent question, the commit message, the Open pull request fields, line, Cite and pull request comments and an
    edited plan. The text of a file open to edit and of a pasted text is kept in this browser
    only, and a draft holding a stored secret stays in the window it was typed in: the daemon keeps it as cleared. A file
    stays until its × or a send: a chip cut out of the text leaves its file in the row, and Undo or pasting the words
    puts it back. Words pasted with a file the box already places bring a copy under a new name (`shot (2).png`). A file
    removed mid-upload stays removed; one still uploading when the page reloads is lost.
31. Deleting a Session, its Repo with its Sessions, or Sessions from Privacy leaves nothing of them in this browser or the
    daemon's drafts.

### Cite

32. Text selected inside one agent reply shows a toolbar with Cite and, where side chats exist, Ask in side chat.
    `chat.citeSelection`, unbound by default, cites from the keyboard.
33. A Cite is a chip above the box naming the passage's first words, the whole passage in its tip; clicking it scrolls to
    the reply. Its pencil adds a comment (Enter or Save keeps, Escape or Cancel leaves). Cites go with the next message,
    Steer and Queue included, as `> ` lines before the operator's words with the comment under each; a message of cites
    alone sends. A comment still open goes with its Cite. A refused send puts them back. Editing a queued
    message neither shows nor sends them.
34. Add to chat on a terminal selection makes a Cite naming the terminal and its line numbers.

### Prompt stash and recall

35. `composer.stash` (mod+s) stashes the draft (words, skills, carried and picked elements, files, Cites), newest first,
    and empties the box; in an empty box it restores the only entry or opens the stash menu. The browser's Save never
    opens.
36. The stash holds 100 entries per browser (`ops-console:prompt-stash`) and deletes none on its own. At 100, or with a
    file still uploading or failed, nothing is stashed and a note says why. Storage that refuses keeps nothing; with no
    storage it lives in memory with a note.
37. An entry with files or picked elements restores only in its Session. Restore appends to the box after a blank line,
    leaves out a file no longer there (named in a note), and takes the entry out. The badge on the composer's top edge
    counts entries and opens the menu: first line, file count, age, ×; Up, Down, Enter, mod+Backspace, Escape.
38. mod+s while a queued message is edited moves it to the stash and out of the queue. Words the page would replace go
    to the stash too, with a note: the Draft when Edit from here brings a prompt back, a changed queued edit when its
    message leaves the queue and the Draft holds text or another queued message is edited, and the edit of a prompt that
    is no longer the last. With the stash full, or a file of the Draft still uploading or failed, the
    Draft stays above the prompt Edit from here brings back, and a queued edit stays open when another is asked for.
39. Prompt recall: ArrowUp in an empty box on its first line brings back the Session's earlier prompts, newest first,
    with skill and mention chips and without files; ArrowDown goes forward and past the newest empties the box. Equal
    prompts in a row are one step. A box holding files, elements, a queued edit or an open question keeps its arrows.

### Sending, Steer and the queue

40. With no run going a message starts a run (202). A message to a Session whose kind takes none is `invalid_state`; to
    an archived Session `invalid_state`; while a run goes `POST /messages` is `session_busy`.
41. Follow-up behaviour (Settings › Chat, per browser): Steer (default) or Queue for Enter while the agent works;
    `composer.sendAlternate` (mod+Enter) does the other.
42. Steer puts the message into the running turn: Claude Code and the harness agents as streaming input read at the next
    step, Codex with `turn/steer`, Cursor by stopping the run and starting the next with the message first in the queue.
    It shows in the turn as the operator's words, marked Steered. A steer falls back to the queue, with a note under the
    box, for a command ("Commands wait for the turn to end, so this one is queued."), an Approval or question waiting,
    a run between attempts, or a turn that would not take it. A steer Claude Code had not read when the turn ended goes
    back to the front of the queue.
43. Queue adds to the end of the Session's queue in SQLite, with no cap. When a run ends done the oldest starts. After a
    Stop, a pause, a failure or a restart that did not carry on, the queue is On hold until Resume, Enter in the empty
    box, or a new message (which joins the end and starts the oldest). A queued message the agent refuses to start fails
    the Session with the reason instead of waiting again.
44. The queued card on the composer's top edge shows Queued or On hold, "N queued", Resume when held, and up to three
    rows (else two and "Show all N queued"). Each row has Move up, Move down, Send now (steer it in, or start it with no
    run), Edit (in the composer, the Draft set aside; Enter saves in place; off while an Agent question waits) and Remove
    (at once). `session.steerQueuedMessage` sends the first now; `session.editQueuedMessage` edits the last.
45. Rewinding a prompt clears the queue.

### Conversation commands

46. The console reads the commands below, and an Alert's confirm words (`monitor-and-fixes.md` 42), only in a message
    the operator sends. A task, a reply or a report that an agent or the console writes goes to the agent as it is.
    `/side <question>` or `/btw <question>` starts a side chat and sends it the question; the Session gets no message
    and its run goes on. A bare one starts an empty side chat.
47. `/goal <criteria>` sets the goal; `/goal` or `/goal edit` shows it; `/goal clear` removes it. On Claude Code (and the
    harness agents) the command is the prompt and the console follows Claude Code's replies ("Goal set", "Goal active",
    "Goal cleared", Stop hook checks); `/goal pause` and `/goal resume` are `invalid_state`. On Codex the console drives
    `thread/goal/set`, `/clear`, `/get` and follows the turns Codex starts toward it; an objective over 4,000 characters
    is refused, Codex with goals off fails with how to turn them on, and Stop pauses an active goal. In plan mode a set
    or resume on Codex is refused, since the turns Codex starts toward a goal work outside plan mode. Cursor refuses
    `/goal`. While a turn runs, a set or resume stops it and goes first in the queue ("The goal stops the current turn
    and starts next.").
48. The goal row above the composer shows the state (Goal set, Pursuing goal, Goal paused, Goal blocked, Goal hit a usage
    limit, Goal reached its token budget, Goal complete), its usage (tokens and budget, time, checks), the objective and
    what the last check found missing, with Clear and, on an agent that pauses goals, Resume.
49. `/compact` goes to Claude Code as the prompt and shows "Compacted the conversation"; on Codex it calls
    `thread/compact/start`; Cursor refuses it. The messages before a compaction, typed or Claude Code's own, stay in the
    conversation; one the compaction kept shows once, where it was said. A Session in plan mode is still in it during
    and after a compaction, on both agents.
50. `/clear` with no run going starts a fresh agent conversation in the same Session with no handoff; the goal goes, and
    what was said stays above a New session line. While a run goes it waits in the queue.
51. Restart agent session (`/restart`, `session.restartAgent`) closes the spare agent process so the next message reads
    skills, plugins and MCP servers again; `session_busy` while a run goes.
52. The commands themselves do not show as a message when sent.

### Interaction mode and the Plan card

53. A Session's Interaction mode is `default` or `plan`, set by `PATCH interaction_mode`, applied from the next run of an
    operator's message; Triggers, Verifications, Fixes and Rounds always run in default. Plan mode exists where the
    driver supports it (Claude models on Claude Code, any agent on the Codex harness); elsewhere a run works in default
    and the reason reads "Cursor runs through ACP, which has no plan mode." or "<agent> runs on Claude Code through the
    Console relay, which offers no plan mode for it." A Session set to plan on such an agent has no Plan pill; its
    settings pill's tip and popover give the reason. A run in plan mode moves only between accounts of its own agent:
    with none left it ends at its limit, or does not start, and the operator can Retry.
54. On Claude Code a plan run uses the `plan` permission mode and every edit or command reaches the operator as an
    Approval, Full access included. One exception: Claude Code may save its own notes for the Repo with no Approval, in
    plan mode and in Supervised, unless the run keeps no notes (`agent-runs.md` 7). `ExitPlanMode` is refused with
    t3code's message, the plan becomes a Plan card and the run ends. On Codex every turn names its `collaborationMode`,
    a plan turn asks before a command or an edit as in Supervised, and a completed `plan` item becomes the card. Both
    agents ask before a console tool that does more than read (`agent-runs.md` 22).
55. The Plan card shows the title from the plan's first heading ("Proposed plan" without one), the plan folded past 20
    lines or 900 characters to its first 10, Expand plan and Collapse plan, and Approve, Edit, Copy and Save. Approve sets
    default mode and sends `PLEASE IMPLEMENT THIS PLAN:` and the plan as the card holds it. Save writes it to the output
    folder as a slug of its title (`plan.md` with none), replacing a file of that name, never through a symlink. A blank
    plan disables them. A card where no Session can act shows no buttons.

### Agent questions

56. An Agent question (Claude Code's `AskUserQuestion`, Codex's `requestUserInput`) holds the run in every Access mode;
    the Session reads `waiting_input`, `question.asked` goes out and the Question panel opens above the box.
57. The panel shows one question at a time: header, text, options with descriptions, a field to type an answer (a Masked
    field for a Codex `isSecret` question), "n / m", Back, Next, Send and × to dismiss. A single choice moves on by
    itself; digits 1 to 9 pick an option unless the operator types. Typed text wins over picks; picking an option moves
    a typed answer to the message box with Put back. Answers may carry attached files, except a secret's.
58. Send posts one answer per question id. The daemon refuses a missing, blank or extra answer, or more than one for a
    single choice, with `validation_failed`, and trims and dedups values. A secret is kept by the daemon and the agent
    gets its Secret placeholder. Dismiss tells the agent no answer came, and it carries on.
59. Stop, pause, the silence watchdog and a shutdown end every open question without an answer; an answer after that,
    or a second answer, is `not_found`. Picks and typed answers survive a reload; a secret does not.

### Rewind and Turn checkpoints

60. After every turn of a Session that takes messages, in its own folder, the console saves a Turn checkpoint under
    `refs/ops-console/checkpoints/<session>/<n>` (ADR 0017); 0 is the folder before the first turn. A folder that is not
    the top of a git repository, or a refused save, leaves the checkpoint `missing`. The next turn waits for the last
    checkpoint. Each Opened Repo gets one at the same number in its own repository.
61. A checkpoint lists its turn's own files with lines added and removed, leaving out what a pull, merge or rebase
    brought in; HEAD's reflog is read while the turn made at most 200 commits. A turn's patch is cut at 1 MB.
62. Edit from here on any sent prompt, while no run goes, rewinds the conversation to just before it and puts its words,
    files, skill and elements back in the composer. Revert and keep changes leaves the files; Revert files too puts the
    folder back from the checkpoint before the prompt, and each Opened Repo from its own; the note names Repos left.
63. The last prompt also has Edit (the composer's own box in place of the prompt, kept per Session and message across
    page switches and reloads, until Cancel or a rerun) and Delete ("Delete this prompt?", with Revert files too ticked
    when it can). Revert and rerun shows the edited prompt at once, for up to 20 seconds until the transcript has it; a
    refused rerun reopens the box with the reason. Edit and Delete refuse any prompt but the last (`invalid_state`).
64. Rewinds are refused, nothing changed, in this order: a run going (`session_busy`); a Session with more than one
    conversation store (`invalid_state`); an unknown prompt (`not_found`); Revert files too with no checkpoint before
    the prompt, or with another Session working in the folder ("File restore needs a folder only this Session works
    in…"), both `invalid_state`. The conversation rewinds before the files; an agent that refuses fails the request
    with 502 `upstream_failed` and the files untouched.
65. Claude Code and the harness agents cut the transcript before the prompt; Codex calls `thread/revert`; Cursor drops the
    recorded turns from the prompt on and its session, the next turn handing over the kept ones.
66. A rewind or delete drops the rewound run: its failure (a failed Session reads idle), tray entry, resume at the reset,
    cut subagents and queue; its history and usage stay. Later checkpoints and their refs go.

### The conversation

67. The header holds the Repo (or "No Repo"), the title (ellipsis, full in its tip), Context from for a side chat, the
    state pill (pulsing while a run goes, red when failed), Open in a window, and the Session button with a dot while a
    subagent works.
68. An empty conversation says what to ask. The view opens at the newest message and follows new output while at the
    end; scrolled up it stays and shows Scroll to end. A map on the left edge marks each message. A Visit marker, "New
    since your last visit", sits above the first agent message newer than the last one seen in this browser. The daemon
    reads a transcript 4 MB at a time and answers other requests in between. It keeps the lines messages come from, up
    to 100 million characters over all Sessions and always those of the one read last, and reads only what was added
    since. Requests for one conversation read it one after the other, so its transcript is parsed once.
69. Each run of tool steps folds to one line with the count and latest step; open, one short line per step. A written or
    edited file is a File change row: type, name, Wrote or Edited, `+N −M`, its diff drawn only when opened.
70. Each sent message has Copy and Copy prompt link (a link that opens the Session with that message in view). Copy
    response takes the reply's words, plans, code and questions. It and a selection across the conversation leave out
    tool steps and file changes; a selection inside one step copies that step.
71. Every preformatted block is a Code block with a copy icon in its corner, on hover, focus or touch: a fenced block,
    an Approval's command, a raw error, a step's output, a request, a text file. A click copies the whole text as drawn
    and shows a check for 1.5 seconds, or a cross with how to copy by hand. A terminal has none.
72. A fenced block in `json`, `jsonl`, `csv`, `tsv`, `markdown`, `md`, `mermaid`, `dot`, `html`, `svg` or `ops-result`
    also has Expand, which opens it in the Viewer.
73. A `path:line` in a reply that points inside the Session's folder is a link: a click opens the editor at that line,
    Cmd or Ctrl-click a File tab, a right click the other editors, Reveal and Copy path.
74. Claude Code's TodoWrite and Codex's plan updates become a Todo list part; the latest stays above the composer,
    folded to the step in progress, toggled by `todos.toggle`. A background shell shows its output while it runs,
    and holds back an end that could start a stored secret until more prints or the shell ends.
75. A failed turn's alert offers Retry, which sends the last message again with its skill.
76. A move between agents shows a step "Moved from <agent> to <agent>"; its tip says how many items the Handoff left out.
    The page shows the operator's own words, never the Handoff.
77. A version notice above every page names the page's and the daemon's versions when they differ.
78. A message from another Session reads From Session with a link, and shows its whole text also when that holds the tag
    that marks such a message. A `spawn_sessions` call draws a Batch card: each
    Spawned Session with role, state, branch, pull request, result and whether its starter read it, open buttons, and
    Stop per run and for all.

### Subagents and the Session panel

79. While subagents work, a row above the composer reads "Waiting on N subagents" with their descriptions and Stop, which
    stops the run and interrupts them. A subagent's Approval adds "Subagent needs approval" with Open approval.
80. A turn that started subagents ends with a row: avatars, count, states and time, opening to each subagent; each has a
    Transcript button reading its own transcript, read again every 2 seconds while it works. A hover card shows title,
    model, state, time and branch. The Session keeps only its latest run's subagents.
81. A run is told to start one subagent per independent part and to give one merged answer.
82. The Session panel, open by default, holds: Open in VS Code and Show the folder; Open a surface (Browser with a `:port`
    badge when a server listens, Terminals with the running count, Diff with `+N −M`); the branch picker and the
    Session's pull requests (three, then "Show N more"); Commit, push & PR (Commit while files are uncommitted, then
    Create PR, else Push); Servers; Actions; Repos opened to the Session, each with its git state and × to close it from
    the next run; Output files (five newest, then "Show N more"); the Alert link and Followed skill; Lineage
    ("Lineage · N running": the starter, the Sessions it started, the subagents); and Delete, off with the reason while
    the Session works.

### Right panel, side chats and files

83. The Right panel is a strip of tabs: Session, Diff, Browser, Files, Terminals, one per side chat and one per File tab.
    × or a middle click closes one; a right click offers Close others; + opens a surface it lacks. Its tabs, the one on
    show and the newest 20 closed ones are kept per Session in this browser; `view.reopenClosed` brings the newest back.
    Under a 980 px window it slides over the conversation; `rightPanel.toggleMaximized` widens it.
84. A turn that changed at least 3 files or 50 lines opens the Diff panel on it when Settings › Diffs says so, unless the
    operator moved the panel during the turn.
85. A side chat starts with the Session's Claude Code conversation up to its last finished reply (none when the Session
    ran on Codex or Cursor or said nothing), in the Session's folder, model, effort, Access mode, plan mode, harness and
    Opened Repos. Every run is told which Session it asks beside, to change files only when asked, and to read the rest
    with `read_session`. It is named "Side chat" until its first message names it.
86. A side chat opens as a Right panel tab (or the main view, per Settings › Chat › Open side chats in, Cmd or Ctrl-click)
    with Context from, Add to chat (after its first message: a Session chip in the Session's next message), Open in main
    view, Delete side chat (asks first, off while it works) and Close side chat (which deletes one never used). Ask in
    side chat starts one with the passage quoted, unsent.
87. Side chats are `repo` or `anonymous` Sessions of a non-PR Session and may have their own. Deleting the Session deletes
    them; archiving archives them.
88. The Files tab lists the Session folder's files, narrowed by name; a click opens a File tab. A File tab numbers and
    highlights lines, marks a linked line, and has Edit and Save (`PUT /sessions/:id/file` with the version it read; a
    file changed on disk since answers `file_changed` and offers Overwrite or Reload) and Preview. A link that leads out
    of the folder is refused on a read and on a save, also when its target does not exist yet.

### The Viewer

89. The Viewer opens an attached file, an Output file, a File tab's Preview or a code block over the page, rendered by
    type with a Source toggle, Copy, Download and Close: Markdown, JSON and JSONL as a tree (an `ops-result` as a Result
    table), CSV and TSV as a sortable table of the first 1,000 rows, Mermaid and Graphviz drawn as images, HTML and SVG
    in a frame that runs no script of the file and reaches no network, images, PDF, video, audio, text, Jupyter
    notebooks, fonts, Word, Excel, PowerPoint and OpenDocument files as text and tables, EPUB by chapter, archives;
    anything else as Download.
90. A file over 2 MB shows its first 256 KB as source with a note. A parse error shows the message with the source. The
    diagram code loads only when a diagram is first opened.
91. A trackpad pinch over an image, SVG, diagram or video zooms around the cursor, 10% to 800%; a wheel or drag pans; a
    double click toggles Fit and 100%; `+`, `-`, `0`, `1` with the view focused. Text views zoom 50% to 300% by
    reflowing. HTML and PDF scale their frame from the zoom bar; a pinch inside an HTML page reaches the console through
    one hashed forwarder script. A pinch never zooms the console page. Diagrams also have Copy as SVG, Copy as PNG and
    Full screen. A file opens at Fit each time.

### Output files

92. Each Session has an output folder; the agent is told its path, to write files for the operator there, the types the
    Viewer draws, and never to run `open`, `xdg-open` or `start`.
93. A file the agent writes there shows as a chip on the message of the turn that wrote it, once the turn ends; a file
    rewritten later shows on the later turn only. Subfolders get no chip. The list survives a reload; deleting the Session
    deletes the folder.
94. `save_file` copies a bare-named file or folder from the output folder to an existing destination folder (absolute or
    under `~/`), at once in every Access mode, with an Action Log row. A file of the same name is replaced; a folder of
    that name is refused; a missing or relative destination, a symlink at the name, a dot name, a path, or a folder
    holding a link, a hard-linked file or no file is refused, and a part-done folder copy is removed. Jobs and thread
    answers have no output folder and no `save_file`.

### Handoff and `read_session`

95. A run whose Session moved to a Harness whose store has not seen its turns opens with a Handoff: items (operator
    messages, agent text, plans and code blocks, questions, step lines, changed files) picked in order: newest
    instruction, newest agent text, first instruction, newest step, newest file change, the rest of the messages and
    texts newest first, then everything else; an item that does not fit is skipped. They are written in time order with
    their ids, after a lead naming the move, the count left out, up to 20 left-out ids and how to read them.
96. The budget is the smaller of Handoff size (Settings › Chat, 1,024 to 64,000, 16,000) and window − already used −
    message bytes − attachments (8,192 per image, 4,096 per other file) − reserve (16,000 when the store's use is known,
    else a quarter of the window, at least 16,000, at most half). Tokens are UTF-8 bytes / 4; a model's window is the
    last one a run reported, else 128,000. A move that keeps the Harness hands nothing over.
97. `read_session` reads this Session's conversation, or another's by `session_id`, every store in time order as the page
    shows it: `item_id`, `after`, `limit` (1 to 100, 20), `max_chars` (up to 20,000, 4,000), `text_offset`. An
    unknown Session answers "Could not read that Session: …" as a tool error.

## Settled

- **Plain text is the record**: every chip is text the agent reads; the console only draws it.
- **Editor model**: the composer is a contenteditable with chips; styling is painted with CSS highlights.
- **Pasted secret values** live only in the page's memory, never in the Draft, undo history or storage.
- **Typing guard**: an Approval first seen while the operator types in the composer is held until a 1.5 s pause, a send
  or the focus leaving; digits typed there never pick a Question panel option.
- **Steer per driver**: `native` for Claude Code, the harness agents and Codex; `restart` for Cursor.
- **Held queue**: a Session's queue is held whenever it has messages and no run; no column holds the state.
- **Every Agent question can be dismissed**: both SDKs take a reply with no answer.
- **Question state in memory** on the run; a restart ends it with the run.
- **Edit and Delete on the last prompt only**; Edit from here on any.
- **The console owns file rewind** with Turn checkpoints (ADR 0017), the same for every agent.
- **Copy, not move**, for `save_file`, so the chip and history keep the file.
- **One Viewer** for attachments, Output files, File tabs and code blocks.
- **Handoff estimated from bytes**, with no tokenizer and no model call (ADR 0014).

## Not required

- **A block-document editor**; **entropy-based secret detection**; **a visit marker across browsers**.
- **Uploads across a reload**: a file still uploading is lost.
- **Questions surviving a daemon restart**.
- **Per-subagent Stop**; **subagents of older runs**.
- **Snapshots of Opened Repos taken before they were opened**: a Repo opened later starts from the turn before its first.
- **Interactive HTML, editing in the Viewer, a remembered zoom**.
- **Live Output file chips** while a turn runs; **chips for subfolders**.

## Safety

The agent's reach does not change here. A pasted secret or a secret answer reaches the agent only as a Secret
placeholder (ADR 0004). Plan mode narrows what Claude Code and Codex do without asking. Rewind writes only the Session's
own folder and its hidden refs, never moves a branch or pushes. `save_file` writes anywhere the operator can, by copy,
with an Action Log row. The Viewer never runs a file's script: the HTML frame is `sandbox="allow-scripts"` without
`allow-same-origin`, with a CSP admitting only the forwarder's hash and blocking every request, and the page's own
refresh to another page is taken out. No address the console makes from a file of a Repo or an attached file runs the
file's script when opened on its own: a picture in XML has a `data:` address, and Download has the type
`application/octet-stream`. A page the agent shows with `html_render` or tries with `html_preview` runs its scripts and
may load public `https` addresses. The daemon opens it in a headless Chrome of its own, in Chrome's sandbox except for a
daemon that runs as root on Linux. That Chrome connects only through a proxy in the daemon, which looks up each name and
connects to the address it checked, and it does not use the system's own proxy. No request, WebSocket or WebRTC call
there reaches a local or private address, also when a redirect leads to it, the name changes its address or it is an
IPv4 address written as IPv6. The page cannot leave for another one. An MCP app's request to call a tool or send a
message waits in a dialog for the operator, and the dialog says when the console would read the message as a command or
as an Alert's confirmation. The tool call has an Action Log row (`agent-runs.md` 25).

## Database

See `backend/src/db/schema.ts`:

- `drafts`: `key`, `session_id` (its rows go with the Session), `value` (JSON, null once sent or cleared),
  `changed_at`.
- `queued_messages`: `session_id`, `text` (as sent, files and element blocks appended), `position` (lowest first).
- `sessions.interaction_mode` (`default`, `plan`), `sessions.goal` (JSON SessionGoal), `sessions.context_tokens` (JSON
  tokens per store at the last request), `sessions.last_run_agent`, `last_run_harness`, `codex_thread_id`,
  `cursor_session_id`, `model_options`.
- `cleared_conversations`: the messages a `/clear` closed and the transcript ids deleted with the Session.
- `session_checkpoints`: `repo_id` (the Opened Repo, null for the Session's own folder), `ordinal`, `message_id`,
  `status` (`ready`, `missing`), `commit_sha`, `files` (JSON, the turn's own).
- `message_skills`: the typed text and skill of a message the agent got as a skill prompt.
- `approvals.subagent_id`: the subagent that asked.
- Settings keys `handoff_tokens` (1,024 to 64,000) and `model_windows`.

## API

Errors: 400 `validation_failed`, 404 `not_found`, 409 `invalid_state`, 409 `session_busy`, 409 `file_changed`, 422
`message_too_large`, 502 `upstream_failed`, 413 and 507 on attachments.

- `POST /sessions/:id/messages` `{ text, skill?, command_id? }`: 202 `{ message_id, side_chat_id? }`.
- `POST /sessions/:id/queue`, `/steer` `{ text }`: 200 `{ data: FollowUp }` (`steered`, `queued`, `id`, `note`).
  `PATCH /queue/:mid` `{ text }`, `DELETE /queue/:mid` (204), `POST /queue/:mid/move` `{ before_id }` (204),
  `POST /queue/:mid/send` (FollowUp), `POST /queue/resume` (204).
- `GET /drafts`: every draft, one sent or cleared with a null `value`. `PUT /drafts` `{ key, value, changed_at }`:
  `{ saved }`, false when a newer change is kept or the Session is gone; 400 for a key that is no draft's. WebSocket
  `draft.changed` carries the same body.
- `POST /sessions/:id/side-chats` `{ text? }`: 201 Session.
- `POST /sessions/:id/agent/restart` (204), `POST /sessions/:id/warm` (204).
- `POST /sessions/:id/plan/approve` `{ markdown }` (202), `/plan/save` (201 OutputFile).
- `GET /sessions/:id/questions`; `POST /sessions/:id/questions/:rid` `{ answers, attachments? }` (204);
  `DELETE` the same (204). Events `question.asked`, `question.settled`.
- `POST /sessions/:id/messages/:mid/edit` `{ text, skill?, restore_files? }` (202
  `{ message_id, reverted, unrestored }`); `DELETE /sessions/:id/messages/:mid?restore_files=` (200
  `{ reverted, unrestored }`); `POST /sessions/:id/messages/:mid/rewind` `{ restore_files }` (200).
- `GET /sessions/:id/checkpoints` (`{ data, meta: { files_restore_refused } }`),
  `GET /sessions/:id/checkpoints/:n/diff` (`{ ordinal, patch, truncated }`).
- `GET /sessions/:id/messages`, `GET /sessions/:id/subagents/:agent_id/messages`.
- `POST /sessions/:id/attachments?name=` (201 Attachment), `GET /sessions/:id/attachments/:file`,
  `GET /sessions/:id/outputs`, `GET /sessions/:id/outputs/:file`.
- `POST /sessions/:id/pasted-secrets` `{ value }` (1 to 16,384 characters): `{ placeholder }`.
- `GET /file-menu?session_id=&q=&own=`: `{ items: [{ path, name, dir, repo }] }`.
- `GET /sessions/:id/file`, `GET /sessions/:id/file/raw`, `PUT /sessions/:id/file`
  `{ path, repo_id?, text, base_version, force }`.
- `GET /sessions/:id/media?path=&repo_id=`: a PNG, JPEG, GIF or WebP up to 20 MB in the Session's folder or an
  Opened Repo's, for a reply that shows it inline.
  `GET /sessions/:id/tool-images/:file`: an image a tool returned.
- `POST /media-tickets` `{ path }`: a ticket that loads that one path for 5 minutes, any number of times, for a `<video>`
  or `<audio>` element, which sends no header. Kept in memory.
- `GET /editors`: `{ editors: [{ id, label }], file_manager }`, looked up at most once in 30 seconds.
- `GET /sessions/:id/html-renders`, `/html-renders/:call_id`, `/html-renders/:call_id/document`: the pages the agent
  showed. `GET /sessions/:id/mcp-apps`, `/mcp-apps/:call_id/document`; `POST /mcp-apps/:call_id/tool-info`,
  `/tools/call`, `/resources/read`; `PUT /mcp-apps/:call_id/model-context`: an MCP app's page and its requests.
- `GET /sessions/:id/secret-requests`, `POST /sessions/:id/secret-requests/:request_id`: the Masked field of
  `request_secret` and its answer.
- `GET /access-ceiling`: `{ max_access_mode, message }`.
- Console tools `save_file` `{ name, folder }` and `read_session`.
- WebSocket `session.output` patches the streaming message; `session.updated` follows the queue.

## UI

Every panel above has loading, empty and error states: "Reading the Session…", "Syncing messages…" while messages load
after a switch, the menus' "no match", the Question panel's error under its field, the Viewer's Opening, Drawing, Could
not draw and Could not open.

## Tests

- `backend/test/agent-sessions.test.ts`: 40, 42 to 45, 63, 66. `backend/test/agent-guards.test.ts`: 56 to 59.
- `backend/test/drafts.test.ts`, `frontend/e2e/drafts.spec.ts`: 30, 31. `backend/test/document-text.test.ts`: the text
  of 27.
- `backend/test/goals-and-compact.test.ts`: 47, 49 to 51. `transcripts-compaction.test.ts`: 49.
  `transcripts-large.test.ts`: the reading of 68. `backend/test/turn-checkpoints.test.ts`,
  `checkpoint-git.test.ts`: 60 to 65. `backend/test/side-chats.test.ts`: 46, 85 to 87, 97.
- `backend/test/claude-tasks.test.ts`: 74's background shell. `backend/test/skill-kinds.test.ts`: 9, 63 (skill).
  `backend/test/workspace.test.ts`: 10. `codex-driver` and `cursor-driver` tests: 42, 47, 54, 65.
- `frontend/e2e/composer-keys.spec.ts`: 1, 22, 35 to 39, 41 to 44. `composer-rich.spec.ts`: 16 to 24.
  `context-chips.spec.ts`: 10 to 14, 32, 33. `skill-kinds.spec.ts`: 8, 9, 11. `question-panel.spec.ts`: 57 to 59.
  `plan-mode.spec.ts`: 3, 53, 55. `goals-and-compact.spec.ts`: 48, 50 to 52. `side-chats.spec.ts`: 85, 86.
  `output-viewer.spec.ts`, `code-blocks-and-outputs.spec.ts`, `viewer-parsers.spec.ts`: 71, 72, 82, 89 to 93.
  `workspace.spec.ts`: 1, 3, 26, 30, 63, 68 to 70. `workspace-wiring.spec.ts`: 73, 83, 88.
  `session-subagents.spec.ts`: 79, 80. `secret-request.spec.ts`: 58. `transcript-timeline.spec.ts`: 69, 70.
- `backend/test/browser-html-preview.test.ts` (real Chrome), `agent-pages.test.ts`,
  `frontend/e2e/html-renders-and-mcp-apps.spec.ts`: the pages of `html_render` and `html_preview`, and MCP apps, under
  Safety.

## Rejected

- **A ProseMirror or Tiptap editor**: a second document model beside the chips, stash, recall and copies.
- **One message answers every question**: a side note answered by accident.
- **Claude Code's own file rewind**: misses shell writes and other agents (ADR 0017).
- **Plan as a fourth Access mode**: an approved plan would have to guess which mode to go back to.
- **A cap on the queue**: the card folds after three rows.
- **`open` on an Output file in the daemon**: a `.command` or `.app` is code.
- **`allow-same-origin` or `unsafe-inline` in the Viewer's frame**: lets the file reach the console.
- **A model-written Handoff summary**: spends tokens on every move (ADR 0014).
