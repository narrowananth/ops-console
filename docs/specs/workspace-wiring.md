# Right panel tabs, file links and the Terminals dock, wired

**Status:** shipped
**Design:** Sessions page in `design/ops-console-sidebar.html`: the right panel and the Terminals dock under the
conversation. The tab strip and the File tab have no screen there; they follow the panel's header style.

## Problem

Much of a Session's workspace was built and never reached. The right panel showed one surface at a time, so the operator
could not keep the Diff panel, a file and a side chat open together, and a panel closed by mistake was gone after a
reload. A `path:line` in an agent reply stayed plain text. The Terminals dock had links, Find and a selection API
underneath, but no link opened, Find and Clear had keys bound to nothing, and terminal lines could not go to the agent.
A file could be read in the console but not fixed there, and a notebook, a font or a Word file showed as bytes. A long
diff opened slowly because every file drew at once.

## Behavior

### Right panel

1. A Session's right panel is a strip of tabs: Session, Diff, Browser, Files, Terminals, one per side chat and one per
   File tab. A click shows a tab; its × or a middle click closes it; a right click offers Close others and Close to the
   right; + opens a surface the strip does not hold yet.
2. The strip, the tab on show and the closed tabs are a Remembered view, kept per Session in this browser. A Session
   with none yet opens on the surface the operator last left open in any Session.
3. Reopen closed view (`view.reopenClosed`) brings back the newest closed tab, or a closed Browser panel tab by its
   address. The newest 20 are kept.
4. Under a window 980px wide the panel slides over the conversation as a sheet; wider, it sits beside it.

### Files and File tabs

5. The Files tab lists the Session folder's files; typing narrows them by name. A click opens the file in a File tab; a
   right click opens it in an editor, reveals it or copies its path.
6. A File tab shows the file's lines numbered and highlighted. A link that named a line marks it and scrolls to it.
   Opening the same file at another line reuses its tab.
7. Edit turns the File tab into a text box; Save writes the file. When the file changed on disk since it opened, Save
   says so and offers Overwrite and Reload; neither loses the operator's text without their pick. The tab reads the file
   again as the agent edits it.
8. Preview opens the Viewer on the file's own bytes: a Jupyter notebook's cells and outputs, a font in its face, a Word,
   Excel, PowerPoint or OpenDocument file as text and tables, an EPUB by chapter, Markdown and images.

### Links in replies and terminals

9. A `path:line` or `path:line:column` in an agent reply that points inside the Session's folder is a link: a click
   opens it in the editor at that line, Cmd-click (Ctrl-click off a Mac) opens it in a File tab, and a right click offers
   the other editors, Reveal and Copy path. A path outside the folder stays text.
10. In a terminal, Cmd-click (Ctrl-click off a Mac) on an address opens it in the Browser panel, and on a file position
    opens it in the editor. File positions are found by one generic matcher over the shapes tools print (`path:line:col`,
    `path(line,col)`, `path line N`, quoted and escaped paths), not a rule per tool.
11. On Linux a terminal's `$BROWSER` opens a page in the Session's Browser panel.

### Terminals dock

12. New terminal, Split right (`terminal.split`) and Split down (`terminal.splitVertical`) open shells; split groups,
    their direction and the process in focus are kept per Session.
13. A right click on a terminal offers Add to chat, Copy, Paste, Select all, Find, Clear and Jump to latest. Add to chat
    puts the selected lines in the composer as a Cite naming the terminal and its line numbers.
14. Find (`terminal.find`) opens a bar over the terminal that counts matches and steps through them; Escape closes it.
    Clear (`terminal.clear`) clears the terminal in focus.
15. The dock moves into the right panel as the Terminals tab and back.
16. Terminals draw in Settings › Appearance › Fonts › Terminal and, under a theme, the theme's terminal colours
    (docs/specs/themes-appearance.md), kept per browser. Open terminals redraw when either changes.

### Diff panel

17. The first 8 files of a diff draw as the panel opens; the rest hold a box of about their height and draw as a scroll
    brings them near.
18. With Wrap on, a line over 100,000 characters is hidden from screen readers and its line number says so and to turn
    wrapping off. Unwrapped, it reads like any line.

## Settled

- **Tabs per Session, in the browser**: the right panel's tabs live in browser storage like other Remembered views;
  nothing is stored in SQLite.
- **One of each surface**: the strip holds at most one Session, Diff, Browser, Files and Terminals tab; files and side
  chats have one tab each.
- **Save names its version**: a save sends the hash of the bytes it started from, and the daemon refuses it with
  `file_changed` when the file on disk has another, unless forced. The agent's edits are never overwritten silently.
- **`$BROWSER` on Linux only**: on macOS tools such as Vite pass `$BROWSER` to `open -a` as an app name; on Windows a
  `.cmd` script reads an address's `&` as a new command.
- **Terminal appearance per browser**: as the light/dark choice and the operator's themes are.

## Not required

- **Ghostty renderer**: terminals stay on xterm.
- **Lazy diff data**: the daemon still sends every file's lines; only drawing waits for the scroll.

## Safety

The operator's Save writes only inside the Session's folder or an Opened Repo, refusing a path that leads out by a link,
as reads do. The agent's reach is the same as before.

## API

### `PUT /sessions/:id/file`

```json
{ "path": "src/app.ts", "repo_id": "r1", "text": "…", "base_version": "sha256 of the bytes read, or null", "force": false }
```

Answers `{ data: SessionFile }` with the new `version`. `SessionFile` gains `version`: the working tree's file by its
bytes' hash, null for a commit's or a turn's version and for a missing file.

| Status | Error code     | When                                                      |
| ------ | -------------- | --------------------------------------------------------- |
| 409    | `file_changed` | `base_version` differs from the file on disk, not forced  |

### `GET /sessions/:id/file/raw`

Query `path`, optional `repo_id`. Streams the file's bytes with its content type and range support, refusing links out of
the folder. The File tab's Preview reads it.

## UI

- Session view: the tab strip heads the right panel; the sheet under 980px.
- Files tab and File tab: loading, empty folder, a file too big or binary (Preview only), the changed-on-disk notice.
- Terminals dock: the bar gains Split down, the move button and a busy label; the Find bar; the right-click menu.

## Glossary

- **Right panel**: new.
- **Files tab**, **File tab**: new.
- **Terminals dock**, **Split**, **Cite**: updated for Split down, the menu, Add to chat and the panel tab.

## Seams

- **Unit** (`terminal-links`): 10.
- **Backend + SQLite** (`turn-checkpoints` test): 7, 8's raw bytes.
- **Browser, routes answered in the page** (`diff-panel.spec.ts`): 17, 18.
- **Browser, real daemon** (`workspace-wiring.spec.ts`): 1–9, 12–15.
- **Browser** (`session-browser.spec.ts`): the dock's existing behaviour, 12.

## Out of scope

- Side chats gain nothing new here (operator, 2026-12-22).
- Right-click on Session rows: the cli-and-keys slice.
