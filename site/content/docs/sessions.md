# Sessions

A Session is one conversation with the agent: start one, choose what the agent may do without asking, and give it files and other Repos.

## Start a Session

1. Open Sessions and press + New.
2. Pick a Repo and a branch. A new branch name makes the branch from the Repo's default branch.
3. Or pick No Repo for an Anonymous Session in a folder of its own.
4. Write the task and send it.

Each Session in a Repo works in its own git worktree, so your checkout never changes branch. The Sessions page lists them under Needs you, Running and Idle.

## Access modes

Pick the mode in the composer. New Sessions use Default access from Settings › Accounts.

| Mode | Claude Code mode | What it means |
| ---- | ---------------- | ------------- |
| Full access | bypassPermissions | The default. Nothing asks: edits, commands and tools all run |
| Supervised | default | The agent asks before the edits and commands that need a yes |
| Auto-accept edits | acceptEdits | File edits go through without asking |
| Auto | auto | Claude Code decides what needs a yes |

Outside Full access, the agent's questions reach you as Approvals under Needs you. Codex and Cursor follow the same four modes. The console's own tools, and writes a Connection's Access Level allows, never ask; see [Safety](/docs/safety/).

## Write a message

| Type | To |
| ---- | -- |
| `$` | Run a skill for this message |
| `@` | Mention a file |
| `/` | Run a command |
| `&` | Bring another imported Repo into the Session |

- Attach files with Attach files, or drop or paste them on the message box.
- A message sent while a run is going waits as Queued. Send now stops the run and sends it.
- Edit or Delete your last prompt to change or undo it. Fork from this response starts a new Session from any finished reply.

## Output files

Files the agent writes for you show in the Session panel. Click one to open it in the Viewer, which draws Markdown, HTML, CSV, JSON, Mermaid, PDF, images, video and more. Ask the agent to save a copy elsewhere, such as Downloads.

## Spawned Sessions

Ask the agent to work across several Repos and it can start one Spawned Session in each, with its own worktree, branch and pull request. The starting Session shows a card for each.

## Move a Session to another agent

1. Open the model picker in the composer.
2. Pick a model of another agent from the rail.
3. The Session moves there from its next run.

It also moves by itself when its agent has no account with room and Auto-switch or Smart usage is on. See [Agent accounts](/docs/claude-accounts/#moving-between-agents).

## When a run is cut off

A run cut off by a passing failure retries the same conversation after 5 seconds, 30 seconds, then 2 minutes, and ends failed after three tries. A run cut off by a console restart carries on once the console is back. A run stopped because every account was used up starts again a minute after the first account resets.

The Running tray in the sidebar lists runs going and unfinished, with Pause, Stop, Play and Retry. See [Insights and Agent runs](/docs/agent-runs/).

## Pull request review

Review PR, Check replies and Address comments run in a pull request's own Session. See [Pull requests](/docs/pull-requests/).
