# Sessions and Access modes

A Session is one conversation between you and the agent. It is named for its first task and runs in one Repo on one branch, or in no Repo.

## Where a Session runs

Each Session works in its own git worktree under the data folder, so Sessions on different branches never share a checkout, and your own folder is never switched. When you start one, pick a Repo and a branch, or No Repo. A Session with no Repo is an Anonymous Session. It works in a folder of its own, and the agent can clone a repository into it. When you name an imported Repo, the agent asks to join it. If you say yes, the Session becomes a Session in that Repo, on a worktree of its own. An Anonymous Session can also test and save a Connection, connect a Connector, add an MCP Server and ask for a secret in a masked field that goes to the Keychain and never to the agent. Each of those asks you first. A Dev tools Session from an earlier version stays and works as it did, but a new one cannot be made.

The Sessions page lists your Sessions as Needs you, Running and Idle. The Pull requests page lists the pull requests, grouped by what you do next. Each page has the Session or the pull request open beside its list.

A pull request has one Session of its own, the PR Session. Agent Review, Check replies and Address comments each start a Round in it, and the conversation so far stays, so the agent keeps what it learned in an earlier round. An Alert has one Session for its Verification and Fix. The agent may start Spawned Sessions from a Session, and the Running tray shows what is running.

## Access modes

The Access mode is what the agent may do in a Session without asking. There are four, and each maps to a Claude Code permission mode.

| Mode | Claude Code mode | What it means |
| ---- | ---------------- | ------------- |
| Supervised | default | The agent asks before the edits and commands that need a yes |
| Accept edits | acceptEdits | File edits go through without asking |
| Auto | auto | Claude Code decides what needs a yes |
| Full | bypassPermissions | The agent asks only about what always asks, listed below |

A write to a PROD Connection asks in every mode. So does a change to a PROD Kubernetes context, a delete in Docker, kubectl, Helm or Terraform, and a delete or an unlisted tool of Notion, Shortcut, Render or Terraform. See [Connectors](/docs/connectors/). When the agent asks, you get an Approval to accept or refuse. Choose the mode to suit the data the Session can reach. In full, the console's own tools (integration writes, `join_repo`, `save_file`, `spawn_sessions`, `start_process` and `browser_evaluate`) run at once, and the agent can edit the Google Docs and Sheets you connected without asking. The rules that hold in every mode are on the [Safety](/docs/safety/) page.

## What a Session can use

- **The Browser panel** shows pages from the Session's Chrome beside the conversation, one tab each. You and the agent drive the same tabs, and the panel lists the outside hosts a page called. The agent drives only pages on `localhost`; the address field takes any page. Pick mode sends an element to the composer, with a crop and its role and name. Inspect shows Chrome's own DevTools for the tab under the page, or beside it or in a window of their own: Elements, Console, Sources, Network, Application and Memory. Device emulation, Performance recording and Lighthouse do not work there.
- **The Terminals dock** runs shells and Session processes as you, outside the agent's sandbox, with the environment your login shell builds. A bar of icons starts a new terminal, runs a package script, splits the view, restarts, stops, maximizes or hides the dock, and a list on the right switches between processes. A process you start opens its page in the Browser panel when it begins listening. A server the agent starts opens none by itself: the agent opens the page it wants you to see. Local servers lists the servers that the Session's processes or folders started, and a click on a row opens one.
- **Output files** are files the agent writes for you, kept in a folder per Session and listed in the Session panel. A click opens a viewer that draws Markdown, JSON, CSV, Mermaid and Graphviz files, with a Source toggle, Copy and Download. To put a file in another folder, such as Downloads, the agent calls `save_file`, and you approve the destination.
- **Pull requests** open through the console, never through the agent. You press the button, or the agent asks the console to open one, and the console pushes the branch with your git access and never forces it.
- Repos you tag with `&name` become part of the Session from its next run. Type `&` for a menu of your other Repos. The agent writes in them as it does in its own folder, and still never pushes. The Session panel lists the open Repos, and each has a button that closes it.
- Connections you tag with `#name` become reachable in the Session. Type `#` for a menu of the Connections with access. A Session reaches none until you tag one, and the Session panel lists the ones it has, each with a button that takes it off. A new Session in a Repo also takes each Connection with Access Level read that the Repo's untracked `.env` file names by its host. You can take it off again. A PROD Connection with Access Level read is ticked in that case too and keeps its PROD tag.
- **Mentions** work anywhere in a message. Type `$` for a skill, `@` for a file, `/` for a command, `#` for a Connection or `&` for a Repo, and the menu opens for that word. A skill, file, Connection or Repo you pick shows as a chip with its name; the agent reads `$name`, the file's path, `#name` or `&name`.
- **Attached files** can be pictures, video, audio, PDFs, Office files, text, archives or anything else. Attach them, drop them on the message box or paste them. Each shows as a chip above the text. The agent reads them from the Session's attachments folder, and is told each file's type and size.

## When a run is cut off

A run that a passing failure cuts off carries on by itself. An overloaded or failing API, a broken connection or a Claude Code process that died gets an automatic retry of the same conversation after 5 seconds, 30 seconds, then 2 minutes, with its cut subagents named; after three it ends failed. A turn that heard nothing from Claude Code for 10 minutes, while no tool call is open and nothing waits on you, is cut and retried the same way.

While Auto-switch or Smart usage is on, a run that a console restart cut off carries on once the daemon is up, at most 3 times in 5 minutes per Session, and its message opens with "Resumed after the console restarted". A run that stopped because every Claude account was used up starts again a minute after the first account resets. A new message, a dismiss or Don't resume drops it. A subagent still working when its run ended is resumed by its id on Play, Retry or the resume after a limit, and the Running tray has a Resume for one the agent left.

## Pull request review

On any open pull request, yours or a teammate's, you can start a review with Agent Review. The pull request gets one PR Session, a Session in a worktree at the pull request's head commit. The first press of Agent Review, Check replies or Address comments makes it, and every later press starts a new Round in the same Session. Before a Round starts, the console fetches the branch and moves the worktree to the pull request's current head commit. While the Session is working, the three buttons are off. Deleting the PR Session removes its worktree, and the next press makes a fresh one.

In an Agent Review the agent reads the pull request, compares it with the target branch and may run the tests. You can talk to it while it works. When it is done, the console posts the findings and one summary comment, and the agent never posts. Check replies works the same way: the agent checks each replied thread against the code, and the console posts its verdicts and resolves the fixed threads. A thread has its own Check reply and Address comment buttons, which start a Round for that thread alone.

Address comments opens a Round where the agent changes code for the review comments you ticked, and you can steer it in the chat. When it reports each thread done or declined, the console commits and pushes that one branch, never with force, posts the replies and resolves the done threads. The pull request page lists Merge readiness. Merge stays off until a reviewer approved and while the branch conflicts with its base. Merging is always your button.

A PR Session reaches the Connections with Access Level read that its Repo's untracked `.env` file names, found each run from the Repo's own checkout. It never reaches a PROD Connection, because it reads comment text you did not write.
