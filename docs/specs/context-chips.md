# Context chips and Cite

**Status:** shipped
**Design:** none. The chips follow the composer's existing file and skill chips; Cite sits in the selection toolbar beside Ask in side chat.

## Problem

The operator could point the agent at a file, a skill or another Repo, but not at another Session, a pull request, a
folder or a model. To quote a reply back to the agent they copied it by hand and lost where it came from.

## Behavior

### `@` and `#`

1. `@` opens the Mentions menu. It lists Sessions first: the ones linked to this Session (the Session it was spawned by
   or asks beside, its side chats, the Sessions it spawned), then the rest, newest first, each narrowed by its title.
   The Session itself and archived Sessions are not listed. A side chat row says so.
2. After the Sessions come imported Repos as folders, A to Z, narrowed by name, each with its path; then, once a letter
   is typed, models narrowed by name, id or agent; then the files of the Session's Repo as before. Each kind lists six
   rows at most, files thirty.
3. Picking a Session writes `[@title](session:<id>)`; a folder writes its path with a closing `/` after `@`; a model
   writes `@model:<id>`. Each shows as a chip with its kind's icon. A Session chip opens that Session, a pull request
   chip opens its page on the Git host.
4. `#` opens the Pull requests menu for the Session's Repo: the pull requests the Session opened first, then the Repo's
   open ones, then its merged ones. Digits match the number from its start; a word matches the title, branch or author.
   Picking one writes `[#12 title](url)`. A Session with no Repo says it has no pull requests to mention, and a `#word`
   left as typed stays plain text.
5. The agent is told what each chip means: read a Session with `read_session`, read a pull request with `gh`, `glab` or
   `bkt`, a folder it may read without changing its working folder, and a model to hand that part of the work to,
   by a subagent or a Session it spawns on that model, without changing this Session's model.
6. A Session link copied with Copy link and pasted into the composer becomes that Session's chip when the console knows
   the Session. A Session dragged from the Sessions list onto the composer becomes its chip. Neither adds the Session
   to itself.
7. Files dragged from the computer onto a Session's row in the Sessions list open that Session, upload, and go at the
   end of its draft as chips (pasted text stays a card).

### Cite

8. Selecting text inside one agent reply shows a toolbar with Cite (and Ask in side chat where side chats exist).
   `chat.citeSelection`, unassigned by default, does the same from the keyboard while the toolbar shows.
9. Cite adds the passage as a chip in a row above the message box. The chip names the passage's first words and shows
   all of it in its tip. Clicking it scrolls the conversation to the reply and marks it for a moment.
10. The pencil on the chip opens a comment box under the row: Enter or Save keeps the comment, Escape or Cancel leaves
    it as it was. The chip shows the comment after the passage. × removes the cite.
11. Cites go with the next message, Steer or Queue included, before the operator's words: each passage as `> ` lines,
    its comment under it. A message with only cites can be sent. A send the daemon refuses puts them back.
12. Cites stay with the Session's draft through page switches and reloads. `mod+s` stashes them with the draft and a
    restore puts them back; a stash entry holding only cites names how many.
13. Editing a queued message neither shows nor sends the Session's cites; they wait for the next new message.

## Settled

- **Plain text is the record**: every chip is text the agent reads; the console only draws it.
- **Cites outside the text**: a cite is a row above the box, as review comments are, not a token in the words, so it
  carries its comment and its source.

## Not required

- **Cites through copy and paste**: copying the box's words carries no cites; the stash is how a draft with cites moves.
- **Sessions on other machines**: `@` lists this console's Sessions only.

## Safety

No change. A Session chip lets the agent read that Session's conversation with `read_session`, which it could already.

## UI

The composer's `@` and `#` menus, its chips, the Cited passages row with its comment box, the selection toolbar, and
the Sessions list rows as drop targets. States: Reading files…, no Repo for `#`, no match.

## Rejected

- **Cite as quoted text in the box**: it would lose the link back to the reply and the separate comment.

## Glossary

- **Context chip**: a mention pointing the agent at a Session, a pull request, a folder or a model.
- **Cite**: a passage from a reply set in the composer with an optional comment.

## Seams

- **Browser** (`context-chips.spec.ts`): 1 to 4, 6 to 12.
- **Browser** (`session-connection-mentions.spec.ts`): 4 (a `#word` with no Repo stays text).
- **Browser** (`skill-kinds.spec.ts`): 2 (files still listed and picked).
- **Backend + SQLite** (`session-spawn.test.ts`): 5 (a spawned Session takes the named model).
