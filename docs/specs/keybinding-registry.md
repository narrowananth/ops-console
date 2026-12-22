# Keybinding registry

**Status:** shipped
**Design:** none. Settings › Keybindings keeps its list; the composer, Session header and panels gain shortcuts and tips.

## Problem

Ops Console had eleven shortcuts. t3code has about seventy commands, each with default keys, a `when` clause, a JSON
file the operator can edit, and a Settings page that captures a key and warns about conflicts (t3code
`docs/user/keybindings.md`, `docs/user/keyboard-focus.md`, `packages/shared/src/keybindings.ts`,
`packages/contracts/src/keybindings.ts`, `apps/web/src/shortcuts/dispatcher.ts`). Work in Ops Console still needed the
mouse: moving between Sessions, opening the model picker, sending the queue's oldest message, closing a browser tab.

## Behavior

1. **Commands.** The registry (`shared/src/keybindings.ts`) lists every command Ops Console runs, with its label in
   Settings › Keybindings. t3code's names are kept, with Ops Console's terms: `thread.*` is `session.*`, `chat.new` is
   `session.new`, `chat.newWithoutProject` is `session.newWithoutRepo`, `chat.find` is `session.find`, `preview.*` is
   `browser.*`, `threadPanel.toggle` is `sessionPanel.toggle`, `composer.sendAndNewThread` and `.sendAndNextThread`
   are `composer.sendAndNewSession` and `.sendAndNextSession`.
2. **Defaults.** Each command has t3code's default rules, in t3code's order:

   | Command | Default | When |
   |---|---|---|
   | `sidebar.toggle` | `mod+b` | |
   | `workspace.focusNext` / `.focusPrevious` | `F6`, `mod+F6` / `Shift+F6`, `mod+Shift+F6` | |
   | `navigation.back` / `.forward` | `mod+[` / `mod+]` | `!terminalFocus` |
   | `terminal.toggle` | `mod+j` | |
   | `rightPanel.toggle` | `mod+Alt+b` | |
   | `rightPanel.toggleMaximized` | `mod+Alt+e` | |
   | `sessionPanel.toggle` | `mod+Shift+b` | `!terminalFocus` |
   | `rightPanel.new` | `mod+t` | `rightPanelOpen && !terminalFocus` |
   | `terminal.split` / `terminal.new` / `terminal.close` | `mod+d` / `mod+n` / `mod+w` | `terminalFocus` |
   | `terminal.previous` / `.next` | `Ctrl+Alt+[` / `]` (not macOS), `Cmd+Shift+[` / `]` (macOS) | `terminalFocus` |
   | `rightPanel.close` | `mod+w` | `!terminalFocus` |
   | `view.reopenClosed` | `mod+Shift+t` | |
   | `diff.toggle` | `mod+d` | `!terminalFocus` |
   | `browser.toggle` | `mod+Shift+j` | |
   | `browser.refresh` / `.focusUrl` | `mod+r` / `mod+l` | `previewFocus` |
   | `usage.open` | `mod+u` | `!terminalFocus` |
   | `issues.open` | `mod+Shift+y` | `!terminalFocus` |
   | `appearance.cycle` | `mod+Alt+Shift+a` | `!terminalFocus` |
   | `composer.stash` | `mod+s` | `!terminalFocus` |
   | `session.stop` | `Escape` | `!terminalFocus && !previewFocus && (!editableFocus \|\| (composerFocus && composerEmpty))` |
   | `session.steerQueuedMessage` | `mod+Shift+Enter`; `Ctrl+Enter` | `!terminalFocus`; `!terminalFocus && (!editableFocus \|\| composerFocus) && (isMac \|\| !composerFocus \|\| composerEmpty)` |
   | `session.editQueuedMessage` | `Alt+Up` | `composerFocus` |
   | `composer.sendAlternate` | `mod+Enter` | `composerFocus && turnRunning` |
   | `composer.sendAndNewSession` | `mod+Alt+Enter` | `composerFocus` |
   | `composer.sendAndNextSession` | `mod+Enter` | `composerFocus && !turnRunning` |
   | `session.new` | `mod+n`, `mod+Shift+o` | `!terminalFocus` |
   | `session.newWithoutRepo` | `mod+Alt+n` | `!terminalFocus` |
   | `session.find` | `mod+f` | `!terminalFocus && !previewFocus` |
   | `modelPicker.toggle` | `mod+Shift+m` | `!terminalFocus` |
   | `composer.effort` | `mod+Shift+e` | `!terminalFocus` |
   | `composer.decreaseEffort` / `.increaseEffort` | `Ctrl+Shift+,` / `Ctrl+Shift+.` | `!terminalFocus && !previewFocus && (!editableFocus \|\| composerFocus)` |
   | `composer.mode` | `mod+Shift+a` | `!terminalFocus` |
   | `composer.branch` | `mod+Shift+g` | `!terminalFocus` |
   | `pullRequest.copyNumber` | `mod+Shift+k` | `!terminalFocus` |
   | `modelPicker.previousProvider` / `.nextProvider` | `mod+Shift+Up` / `Down` | `modelPickerOpen` |
   | `editor.openFavorite` | `mod+o` | |
   | `session.previous` / `.next` | `mod+Shift+[` / `]`; `Ctrl+Shift+Tab` / `Ctrl+Tab` | `isDesktop` for the Tab pair |
   | `session.copyReference` | `mod+Shift+c` | `!terminalFocus` |
   | `session.settle` / `session.pin` | `mod+Shift+s` / `mod+Shift+p` | `!terminalFocus` |
   | `session.undo` | `mod+z` | `!terminalFocus && !editableFocus` |
   | `session.jump.1` to `.9` | `mod+1` to `mod+9` | `!modelPickerOpen && isDesktop` |
   | `modelPicker.jump.1` to `.9` | `mod+1` to `mod+9` | `modelPickerOpen && isDesktop` |

   `session.recent.next`, `session.recent.previous`, `session.previousTurn`, `session.nextTurn`, `session.popOut` and `session.regenerateTitle`
   have no default, as in t3code; the operator assigns them.
3. **`when` clauses** use `!`, `&&`, `||` and parentheses over `terminalFocus`, `terminalOpen`, `previewFocus`,
   `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `turnRunning`,
   `composerEmpty`, `editableFocus`, `isMac`, `isWeb`, `isDesktop`, `true` and `false`. A name nothing provides is false.
   A clause deeper than 64 levels does not parse.
4. **Keys** join modifiers and a key with `+`: `mod` (Cmd on macOS, Ctrl elsewhere), `cmd`/`meta`, `ctrl`/`control`,
   `alt`/`option`, `shift`; `mod++` is mod and the plus key. A press matches by the character typed and, when Shift or
   Option changed it, by the key's place.
5. **Dispatch.** One listener per page. For a press it takes the rules last first; a rule counts when its key matches,
   something on the page has a handler for its command, and its clause holds. The newest handler runs; one that returns
   false passes the press to an older handler, then to the next rule, and in the end to the page. A press inside a
   focused confirmation runs no command, and the capture field of Settings › Keybindings gets every key.
6. **`keybindings.json`** in the data folder holds the operator's rules. With no file the defaults are written. New
   defaults are added at start without touching a command the operator set. Invalid entries are ignored and listed in
   Settings; a file that is not a JSON array leaves the defaults in force and is not overwritten. An edit by hand
   applies once saved, and every open browser hears of it. At most 256 rules are kept, the newest.
7. **Precedence.** The last matching rule wins, across commands. A command with any rule of its own drops all its
   defaults.
8. **Settings › Keybindings** lists every command with its label, shortcut and clause, and searches them. A row
   captures a shortcut from a press, takes a clause, notes a conflict with another command that can apply at once and
   any condition nothing provides, and saves. Unassign frees a default; Reset to default brings it back; a rule the
   operator added can be removed.
9. **Special commands**, as t3code:
   - `session.stop` (Escape) stops the run unless a dialog, menu or picker is open to take the key.
   - `sidebar.toggle` leaves Ctrl+B to a focused terminal, so tmux keeps its prefix; Cmd+B still works on macOS.
   - `session.undo` undoes the lifecycle action whose toast shows (unpin, settle, archive) within its 5 seconds.
   - `session.restartAgent`, unbound by default, is Restart agent session; see `goals-and-compact`.
   - `composer.stash` always claims `mod+s`, so the browser's Save never opens; see `prompt-stash-and-recall`.
   - `composer.sendAlternate`, `session.steerQueuedMessage` and `session.editQueuedMessage`: see `steer-follow-ups`.
   - `composer.sendAndNextSession` sends and moves to the next Session in the inbox; `composer.sendAndNewSession`
     sends and opens the New Session form.
   - `session.previous`, `.next` and `session.jump.N` follow the Sessions inbox in its order, sections top to bottom,
     a folded section left out, round the end.
   - `session.recent.next` and `.previous` walk the visit history. With a Ctrl, Cmd or Alt shortcut, holding the
     modifier shows the list, the shortcut or Tab moves (Shift+Tab back), letting go opens the picked Session, and
     Escape cancels. A shortcut with no modifier opens the next one at once.
   - `session.find` opens the find bar over the conversation: it searches every message's text, steers, code,
     questions and plans, shows `n/m`, Enter and Shift+Enter step round the ends, Escape closes.
   - `session.previousTurn` and `.nextTurn` scroll to the previous or next prompt, as the conversation map does.
   - `session.copyReference` copies the open pull request's address, else the Session's link;
     `pullRequest.copyNumber` copies `#n`. The Session header's Copy menu also has Copy link and Copy ID.
   - `session.settle` and `session.pin` toggle; `session.popOut` opens the Session in a window of its own;
     `session.regenerateTitle` writes the open Session's title again (`text-generation-model`).
   - `view.reopenClosed` reopens the last closed right-panel surface or browser tab, newest first, up to 20.
   - `rightPanel.close` closes the active browser tab, else the right panel. A browser keeps `mod+w` and
     `mod+Shift+t` for its own tabs; the desktop app hands them to the page.
   - `modelPicker.toggle`, `composer.effort` and `composer.mode` open the composer's settings popover at its search,
     its Reasoning row or its Access row. `composer.increaseEffort` and `.decreaseEffort` step through the model's
     efforts without opening it. With the popover open, `mod+Shift+Up/Down` change the agent and `mod+1` to `mod+9`
     pick the listed models.
   - `composer.branch` opens the Session panel's branch list; `editor.openFavorite` opens the Session's folder in the
     editor; `usage.open` opens the Usage page; `issues.open` opens the Issues page ([issues](issues.md)).
10. **Tips.** A button whose action has a shortcut names it in its tip, from the rule in force.
11. **Desktop quit.** In the desktop app Cmd+Q (macOS) or Ctrl+Q holds by default: hold 1.2 seconds to quit, and a
    pill over the page says "Hold ⌘Q to quit". Settings › General › Confirmations › Quit shortcut picks Hold, Double
    press (a second press within 500 ms) or Direct. Quit from the application menu always quits at once. The choice is
    kept in the desktop app's `desktop-settings.json`.
12. **Keyboard browsing of the Sessions inbox** (t3code `keyboard-focus.md`): Tab reaches each row and its actions; Up
    and Down move between rows without opening them; Enter opens the focused row; Right and Left unfold and fold a
    section from its header; Shift+F10 or the Context Menu key opens the focused row's menu, and Escape closes it.

## Settled

- **Ops Console terms over t3code's names.** A rule written for t3code reads the same after the rename in Behavior 1.
- **Hold ignores a double press.** t3code's document says Hold also quits on two quick presses; its code
  (`apps/desktop/src/window/QuitHold.ts`) and its test do not. The code is followed.
- **Session navigation follows the Sessions inbox.** Ops Console's sidebar lists pages, not Sessions; the inbox on
  the Sessions page is the list `mod+1` to `mod+9`, `session.next` and `.previous` walk. `session.new` works from any
  page and opens the inbox's form.
- **`draftThreadRoute` and `composer.sendBackground` are left out.** Ops Console makes a Session before its first
  message, so there is no draft route. `composer.sendAndNewSession` is the background send.
- **The reopen stack is per Session view, in memory**, as t3code's per-window stack.

## Not required

- **Commands other changes build**: `commandPalette.toggle` (`command-palette`), `filePicker.toggle` and
  `projectSearch.toggle` (`command-palette`), `theme.select` and `themeEditor.toggle` (`themes-and-appearance`),
  `composer.dictation` (`voice-input-and-read-aloud`), `usage.cost`, `.tokens`, `.limits` and `usage.period.*`
  (`usage-page-v2`), `composer.host` and `composer.cycleHost` (`linked-machines`, `ssh-remote-hosts`),
  `terminal.splitVertical` (`terminal-splits-and-scrollback`), `browser.zoomIn`, `.zoomOut`, `.resetZoom`
  (`browser-profiles-and-picker`), `chat.citeSelection`
  (`context-chips`). Each adds its command and rule to the registry with its feature.
- **`composer.workspace`, `composer.previousWorktree` and `chat.newLocal`**: every Repo Session works in its own
  worktree; there is no local-or-worktree choice to pick.
- **`session.toggleRead`**: Ops Console Sessions have no read state.
- **`browser.find`**: the Browser panel streams a headless Chrome, where t3code has no page find either.
- **`script.{id}.run`**: Ops Console has no project scripts.
- **iPad and Android keyboards**: no mobile app (operator decision 4).

## Safety

No change. A shortcut runs what its button runs.

## Database

None. `keybindings.json` is a file in the data folder.

## API

Unchanged: `GET /keybindings` answers `{ data: { rules, issues, path } }`; `PUT /keybindings` saves a rule (with
`replace`), `DELETE /keybindings` removes one, and the WebSocket event `keybindings.updated` tells every browser.

## UI

- Settings › Keybindings: as before, now listing every command of Behavior 2.
- Composer: the settings pill's tip names `mod+Shift+m`; the queue's Send now and Edit tips name their shortcuts.
- Session header: a Copy menu (Copy link, Copy ID, the pull request's link and number).
- The find bar over the conversation, top right.
- The recent-Session switcher, a list over the page while its modifier is held.
- Desktop app: the quit pill, and Settings › General › Confirmations.

## Rejected

- **`[` for the sidebar**: t3code moved the sidebar to `mod+b`; a bare key is lost to every text field.
- **A plan-mode command**: t3code has none; the plan switch sits in the composer's popover.

## Glossary

- **Keybinding**: new.
- **Recent-Session switcher**: new.

## ADR

None. The registry lives in `shared` beside the daemon's file store, as before.

## Seams

- **Shared unit (`backend/test/keybindings.test.ts`)**: 3, 4, 6, 7.
- **Desktop unit (`desktop/test/quit-hold.test.ts`)**: 11.
- **Frontend (Playwright `keybindings.spec.ts`, `session-keys.spec.ts`, `composer-keys.spec.ts`)**: 5, 8, 9 (session
  navigation, New Session, find, recent switcher, Session panel, model picker, effort), 10, 12.

## Out of scope

- F2 to rename a row: Ops Console Sessions have no rename yet; it comes with the Session lifecycle change that adds it.
