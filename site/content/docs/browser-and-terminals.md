# Browser panel and Terminals

Run your app, look at it with the agent, and debug it with Chrome's DevTools, all inside a Session.

## Use the Browser panel

The Browser panel shows the Session's own Chrome tabs. You and the agent drive the same tabs; the agent only opens pages on `localhost`.

- Type any address in the address field.
- Press Open in a window to move a tab into its own window.
- Press Clear this Session's cookies to start fresh.

It needs Google Chrome (or Chromium on Linux). Set `OPS_CONSOLE_CHROME_PATH` to use another.

## Point the agent at an element

1. Press Pick an element.
2. Click the element on the page.
3. It becomes a chip in your message, carrying its selector, text and styles.

Typed values, passwords and cookies are never taken.

## Open DevTools

Press Inspect for Chrome's DevTools: Elements, Console, Sources, Network, Application and Memory. Dock them under or beside the page, or open them in a window.

## Open a local server

Local servers lists the servers your Session started. Click one to open it in a tab.

## Use the Terminals dock

The dock under the Session runs shells and long-running processes as you, in the Session's worktree.

| Button | Does |
| ------ | ---- |
| New terminal | Opens a shell, or runs a package script |
| Split | Opens a shell beside the current one |
| Restart | Runs the same command again |
| Delete terminal | Stops and removes the process |
| Hide terminals | Hides the dock; processes keep running |

A process you start opens its page in the Browser panel once it listens. Stored secrets in the output read `[redacted]`.
