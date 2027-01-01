# Sessions

A Session is one conversation with the agent, in its own worktree. This page covers starting one, writing to the agent, what it asks you, and the panels around the conversation.

## Start a Session

1. Open Sessions and press + New, or press `mod+n`.
2. Pick a Repo and a branch. A new branch name makes the branch from the Repo's default branch.
3. Or pick No Repo for a Session in a folder of its own.
4. Write the task and send it.

`mod` is Cmd on macOS and Ctrl elsewhere. The list groups Sessions under Needs you, Running and Idle.

## Access modes

Pick the mode in the composer. New Sessions use Default access from Settings › Accounts.

| Mode | Claude Code mode | What it means |
| ---- | ---------------- | ------------- |
| Full access | bypassPermissions | The default. Nothing asks: edits, commands and tools all run |
| Supervised | default | The agent asks before the edits and commands that need a yes |
| Auto-accept edits | acceptEdits | File edits go through without asking |
| Auto | auto | Claude Code decides what needs a yes |

Codex and Cursor follow the same four modes. A run's commands run as you and can reach what you can in a terminal, so pick the mode for what the Session can reach.

## Write a message

| Type | To |
| ---- | -- |
| `$` | Run a skill for this message |
| `@` | Mention a file, a Session, a Repo's folder or a model |
| `#` | Mention a pull request of the Session's Repo |
| `/` | Run a command, such as `/goal`, `/compact`, `/clear` or `/diff` |
| `&` | Bring another imported Repo into the Session |

- Attach files with Attach files, or drop or paste them on the message box.
- Select text in a reply and press Cite to quote it in your next message.
- `mod+s` stashes the draft; press it in an empty box to get it back.
- In an empty box, ArrowUp brings back your last prompt.

While the agent works, Enter either steers the running turn or queues your message, as Settings › Chat › Follow-up behaviour says. `mod+Enter` does the other one. A queued message has Send now, Edit and Remove.

## Approvals and questions

When the agent needs you, the Session moves to Needs you and the request opens above the message box.

- An Approval asks before an edit or a command, outside Full access. Approve runs it once, Deny refuses and the agent carries on, Stop turn refuses and ends the turn.
- A question with options waits in every mode. Keys 1 to 9 pick an option. Dismiss ends it without an answer.
- A Masked field asks for a password or key. The value goes to the console, never to the agent or the transcript.

## Plan mode and goals

In plan mode the agent reads and thinks, and asks before any edit or command, or any console tool that does more than read. The composer shows a Plan pill while a Session is in plan mode and has no switch for it: the mode is set through the local API, with `interaction_mode` set to `plan` in `PATCH /api/sessions/:id`. Claude Code may save its own notes for the Repo without asking; a Verification, an Agent Review reply and a Session on a pull request's code keep no notes. Its plan shows as a Plan card with Edit, Approve, Copy and Save. Approve turns plan mode off and sends the plan as your next message. Claude Code and Codex have plan mode.

`/goal <criteria>` sets a goal the agent works toward over as many turns as it takes. `/goal clear` removes it.

`/compact` shrinks a long conversation. `/clear` starts a fresh agent conversation in the same Session.

## Edit, rewind and fork

After every turn the console saves the Session's files as a Turn checkpoint, a git commit under `refs/ops-console/checkpoints/` that is never pushed.

- Hover a prompt and press Edit from here. The conversation goes back to just before it. Pick Revert files too to put the files back as well.
- Delete on your last prompt rewinds the same way.
- Fork on a finished reply opens a new Session with the conversation up to there, in its own worktree.

These are refused while a run is going. A Session that has run on Codex cannot fork.

## Subagents and spawned Sessions

Give the agent one task and it does it itself. Give it a whole goal and it plans the parts, hands them to subagents for research, building, tests and review, and plans again until the goal is met. Every agent works this way, and follows the Repo's own code standards with the console's rules added to them. A row above the composer shows how many are working, with Stop. Ask the agent to do a task in several Repos and it starts one Spawned Session per Repo, each with its own worktree, branch and pull request. The starting Session shows a card for each.

## Move to another agent

Pick another agent's model in the model picker. The Session moves from its next run and keeps its conversation. With Auto-switch or Smart usage on, it moves by itself when its agent has no account with room. See [Agent accounts](/docs/connections-and-integrations/#agent-accounts).

## Terminals

Press Terminals in the Session panel, or `mod+j`. Each terminal runs in the Session's worktree, as you. The script menu runs the Repo's Actions and `package.json` scripts. The agent's dev servers show here too, and you can stop or restart them. A process runs until you delete it, the Session is deleted, or the console stops.

## Browser panel

`mod+shift+j` opens the Session's own Chrome tabs, which you and the agent share. The agent opens pages only on `localhost`; you can type any address.

- Device sets the page size, such as iPhone SE or Desktop 1440×900.
- Pick an element, then click one on the page, to put it in your message with its selector and styles.
- Inspect opens Chrome's DevTools.
- Local servers lists the servers the Session started.

## Files and the Viewer

Files the agent writes for you show as chips on the turn that wrote them, and in the Session panel. Click one to open it in the Viewer, which draws Markdown, HTML, CSV, JSON, PDF, images and video. Ask the agent to save a copy elsewhere, such as "save the report to ~/Downloads". A Session's files are deleted with the Session.

## Skills

Type `$` to run a skill. Skills › Discover installs the console's Skill packs. Skills › Yours › + New Skill writes your own: a name, a description of when to use it, and instructions in Markdown.

## The Sessions list

- Pin keeps a Session at the top (`mod+shift+p`).
- Settle marks it done (`mod+shift+s`). A new message reopens it.
- Archive takes it out of the list and stops its run. Settings › Archive brings it back.

Every 5 minutes the console settles a Session left alone for 7 days, or whose pull request merged or closed. Settings › Sessions changes the days or turns it off.

## When a run is cut off

A run cut off by a passing failure retries the same conversation after 5 seconds, 30 seconds, then 2 minutes, and ends failed after three tries. A run cut off by a console restart carries on once the console is back. A run stopped because every account was used up starts again a minute after the first account resets.

The Running tray in the sidebar lists runs going and unfinished, with Pause, Stop and Retry.
