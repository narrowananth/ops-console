# Keyboard shortcuts

Every default shortcut, how to change them in Settings or in `keybindings.json`, and how to move around without a mouse.

`mod` is Cmd on macOS and Ctrl on Linux and Windows. A button whose action has a shortcut names it in its tip.

## Sessions and the composer

| Shortcut | Does |
| -------- | ---- |
| `mod+n`, `mod+shift+o` | New Session |
| `mod+alt+n` | New Session without a Repo |
| `mod+shift+[`, `mod+shift+]` | Previous or next Session in the list |
| `mod+1` to `mod+9` | Jump to one of the first nine Sessions (desktop app) |
| `ctrl+tab`, `ctrl+shift+tab` | Next or previous Session (desktop app) |
| `mod+f` | Find in the conversation |
| `escape` | Stop the run, when no field or menu takes the key |
| `mod+enter` | While a run goes: send the other way (Steer or Queue). Otherwise: send and go to the next Session |
| `mod+alt+enter` | Send and open a new Session |
| `mod+shift+enter`, `ctrl+enter` | Steer with the queued message |
| `alt+arrowup` | Edit the queued message |
| `mod+s` | Stash the prompt |
| `mod+shift+m` | Pick the model |
| `mod+shift+e` | Reasoning effort |
| `ctrl+shift+,`, `ctrl+shift+.` | Less or more reasoning effort |
| `mod+shift+a` | Access mode |
| `mod+shift+g` | Branch list |
| `mod+shift+c` | Copy the pull request's address, else the Session's link |
| `mod+shift+k` | Copy the pull request number |
| `mod+shift+s` | Settle or reopen the Session |
| `mod+shift+p` | Pin or unpin the Session |
| `mod+z` | Undo the last unpin, settle or archive while its toast shows |

## Panels

| Shortcut | Does |
| -------- | ---- |
| `mod+b` | Show or hide the sidebar |
| `mod+k` | Command palette |
| `mod+p` | Find a file |
| `mod+shift+f` | Search the Repo |
| `mod+[`, `mod+]` | Back and forward |
| `f6`, `shift+f6` | Move the focus to the next or previous area |
| `mod+shift+b` | Session panel |
| `mod+alt+b` | Right panel |
| `mod+alt+e` | Widen the right panel over the conversation |
| `mod+t` | New tab in the right panel |
| `mod+w` | Close the browser tab or the right panel |
| `mod+shift+t` | Reopen what you closed last |
| `mod+d` | [Diff panel](/docs/diffs/) |
| `mod+shift+j` | [Browser panel](/docs/browser/) |
| `mod+r`, `mod+l` | Reload the page, go to the address field (Browser panel) |
| `mod+j` | [Terminals](/docs/terminal/) |
| `mod+u` | [Usage](/docs/usage/) |
| `mod+o` | Open the Session's folder in your editor |
| `mod+alt+a` | Pick a [theme](/docs/themes/) |
| `mod+alt+shift+a` | Cycle light, dark and system |

## In a terminal

| Shortcut | Does |
| -------- | ---- |
| `mod+n` | New terminal |
| `mod+d`, `mod+shift+d` | Split right, split down |
| `mod+w` | Close the terminal |
| `mod+f` | Find |
| `cmd+k` | Clear (macOS) |
| `cmd+shift+[`, `cmd+shift+]` | Previous or next terminal (macOS) |
| `ctrl+alt+[`, `ctrl+alt+]` | Previous or next terminal (Linux, Windows) |

`mod+b` leaves Ctrl+B to a focused terminal, so tmux keeps its prefix.

## Change a shortcut

Settings › Keybindings lists every command with its shortcut and its when clause. Click a row and press the keys to capture a shortcut. The page warns about a conflict with another command that can apply at the same time. Unassign frees a default, and Reset to default brings it back.

Some commands have no default; give them one here: Restart agent session, Pop out the Session, Regenerate title, previous and next prompt, and recent Sessions.

## keybindings.json

Your rules live in `keybindings.json` in the [data folder](/docs/cli/#files-and-folders), as a JSON array. An edit by hand applies once you save, in every open window.

```json
[
  { "key": "mod+shift+l", "command": "session.settle", "when": "!terminalFocus" }
]
```

- The last rule that matches wins. A command with any rule of its own drops its defaults.
- Keys join `mod`, `cmd`, `ctrl`, `alt` and `shift` with a key, using `+`. `mod++` is mod and the plus key.
- `when` takes `!`, `&&`, `||` and parentheses over `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `turnRunning`, `composerEmpty`, `editableFocus`, `isMac`, `isWeb` and `isDesktop`.
- Invalid entries are skipped and listed in Settings. A file that is not a JSON array leaves the defaults in force.

## Move around by keyboard

In the Sessions list, Tab reaches each row and its actions. Up and Down move between rows, Enter opens one, Right and Left unfold and fold a section, and Shift+F10 opens a row's menu.

In the desktop app, Cmd+Q (Ctrl+Q elsewhere) quits when you hold it for a moment. Settings › General › Confirmations › Quit shortcut picks Hold, Double press or Direct.
