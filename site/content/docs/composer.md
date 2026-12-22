# Messages and context

Write a message, give it the context it needs, and decide what happens when you send while the agent is still working.

## What you can type

| Type | To |
| ---- | -- |
| `$` | Run a skill for this message. See [Skills and Triggers](/docs/skills-and-triggers/) |
| `@` | Mention a Session, an imported Repo's folder, a model, or a file |
| `#` | Mention a pull request of the Session's Repo |
| `/` | Run a command, such as `/goal`, `/compact`, `/clear` or `/restart` |
| `&` | Bring another imported Repo into the Session |

Each mention becomes a chip. The agent reads a mentioned Session with `read_session` and a pull request with `gh`, `glab` or `bkt`. A mentioned model is handed that part of the work by a subagent or a spawned Session; the Session keeps its own model.

Paste a Session link, or drag a Session from the list onto the box, to mention it.

## Attach files

Press Attach files, or drop or paste files on the message box. Drop files on a Session's row in the list to attach them to that Session's draft.

## Cite part of a reply

1. Select text inside one of the agent's replies.
2. Press Cite.
3. The passage waits above the message box as a chip. Press its pencil to add a comment.

Cites go out with your next message, each as a quote before your words.

## Send while the agent works

Settings › Chat sets Follow-up behaviour.

- Steer puts your message into the running turn. The agent reads it at its next step.
- Queue holds the message until the turn ends.

Enter does the one you chose; `mod+Enter` does the other. Commands always wait in the queue.

Each queued message has Move up, Move down, Send now, Edit and Remove. When you stop the run or it fails, the queue is held; Resume releases it. `Ctrl+Enter` sends the oldest queued message now, and `Alt+Up` edits the newest.

## Stash a draft

`mod+s` stashes the draft, with its files and chips, and empties the box. Press `mod+s` in an empty box, or the Stash badge, to restore one. The stash holds 100 prompts in this browser, shared by every Session.

## Recall a prompt

In an empty box, ArrowUp brings back the Session's last sent prompt. Press it again to go further back, and ArrowDown to come forward.

## Send to several models

In a new Session that has not run yet, Shift-click models in the model picker. Send runs the first model in this Session and starts one more Session per other model, each in its own worktree with the same message.

## Other send shortcuts

| Shortcut | Does |
| -------- | ---- |
| `mod+alt+Enter` | Send and start a new Session |
| `mod+Enter` with no run going | Send and go to the next Session |
| `mod+shift+m` | Pick the model |
| `mod+shift+e` | Pick the effort |
| `mod+shift+a` | Pick the Access mode |

See [Keyboard shortcuts](/docs/keyboard-shortcuts/) for the rest.
