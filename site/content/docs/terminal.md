# Terminals

Run shells and long-running processes under a Session, in its worktree, as you.

## Open the Terminals dock

Press Terminals in the Session panel, or `mod+j`. The dock sits under the conversation and lists the Session's processes on its right, each with a dot for its state.

| Button | Does |
| ------ | ---- |
| New terminal | Opens a shell. `mod+n` while a terminal has the focus |
| Scripts and folder | Runs a package script or an Action, or picks the folder new terminals start in |
| Split terminal | Opens a shell beside the current one. `mod+d` splits right, `mod+shift+d` down |
| Restart | Runs the same command again |
| Open preview | Opens the process's page in the Browser panel |
| Delete terminal | Stops and removes the process. `mod+w` |
| Maximize terminals | Gives the dock the whole Session |
| Hide terminals | Hides the dock. Processes keep running |

In a terminal, `mod+f` finds text and `cmd+k` clears it on a Mac. Drag the dock's top edge to resize it; double-click it to reset.

## Scripts and Actions

The script menu lists the Repo's Actions first, then the scripts in its `package.json`. An Action is a named command from the Repo card or from `ops-console.json`; see [Project file and Actions](/docs/project-file/).

## The agent's processes

The agent starts dev servers and watchers as Session processes too, so they show in the dock beside yours. You can stop, restart or delete one the agent started. A process that listens on a port shows under Local servers in the [Browser panel](/docs/browser/), and its page opens there.

## What stays hidden

Stored secrets in a process's output read `[redacted]`. The console never blocks a command; see [Safety](/docs/safety/).

A process runs until you delete it, the Session is deleted, or the console stops. Settling a Session stops the processes its Actions marked `stopOnSettle`.
