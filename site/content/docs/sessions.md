# Sessions and Access modes

A Session is one conversation between you and the agent. It is named for its first task and runs in one Repo on one branch, or in no Repo.

## Which agent runs it

A new Session starts on the agent of the active account, with that agent's default model: Antigravity, Claude Code, Codex, Cursor, DeepSeek, Google Gemini or Grok. A Session does not keep its agent. The model picker has a rail of the agents you have signed in, in every Session, and picking another agent's model moves the Session there from its next run. When the agent's accounts are all used up, the Session moves to another agent with room by itself while Auto-switch or Smart usage is on. Claude Code and the harness agents pick up the same conversation; a move to or from Codex or Cursor starts with a handoff of the turns the new agent has not seen. See [Agent accounts](/docs/claude-accounts/#moving-between-agents).

## Where a Session runs

Each Session works in its own git worktree under the data folder, so Sessions on different branches never share a checkout, and your own folder is never switched. When you start one, pick a Repo and a branch, or No Repo. A Session with no Repo is an Anonymous Session. It works in a folder of its own, and the agent can clone a repository into it. When you name an imported Repo, the agent joins it, and the Session becomes a Session in that Repo, on a worktree of its own. A Dev tools Session from an earlier version stays and works as it did, but a new one cannot be made.

The Sessions page lists your Sessions as Needs you, Running and Idle. The Pull requests page lists the pull requests, grouped by what you do next: Changes requested, Checks failing, To review, Waiting on review, Ready to merge, and Merged or closed. Each page has the Session or the pull request open beside its list.

A pull request has one Session of its own, the PR Session. Review PR, Check replies and Address comments each start a Round in it, and the conversation so far stays, so the agent keeps what it learned in an earlier round. An Alert has one Session for its Verification and Fix. The agent may start Spawned Sessions from a Session, and the Running tray shows what is running.

## Access modes

The Access mode is what the agent may do in a Session without asking. There are four, and each maps to a Claude Code permission mode. A new Session starts in Full access unless you pick another mode in its composer or change Default access in Settings › Accounts.

| Mode | Claude Code mode | What it means |
| ---- | ---------------- | ------------- |
| Full access | bypassPermissions | The default. Nothing asks: edits, commands and tools all run |
| Supervised | default | The agent asks before the edits and commands that need a yes |
| Auto-accept edits | acceptEdits | File edits go through without asking |
| Auto | auto | Claude Code decides what needs a yes |

In Supervised, Auto-accept edits and Auto, Claude Code's own edit and command prompts reach you as Approvals to accept or refuse. Codex and Cursor ask through the same four modes: on Codex, Supervised asks before every command and file change, Auto-accept edits before commands only, Auto only for what leaves its sandbox, and Full asks nothing and runs without the sandbox. Cursor's permission requests become Approvals as Codex's do, and Full allows them at once. The console adds no question of its own in any mode. Its own tools (`run_integration`, `join_repo`, `save_file`, `spawn_sessions`, `start_process`, `browser_evaluate` and the [setup tools](#connections)) run at once, and a write to a Connection runs when its Access Level allows it. The agent's questions wait for you in every mode. Choose the mode to suit the data and services the Session can reach. What the console still holds to is on the [Safety](/docs/safety/) page.

## What a Session can use

- **The Browser panel** shows pages from the Session's Chrome beside the conversation, one tab each. You and the agent drive the same tabs, and the panel lists the outside hosts a page called. The agent drives only pages on `localhost`; the address field takes any page. Pick mode sends an element to the composer, with a crop and its role and name. Inspect shows Chrome's own DevTools for the tab under the page, or beside it or in a window of their own: Elements, Console, Sources, Network, Application and Memory. Device emulation, Performance recording and Lighthouse do not work there.
- **The Terminals dock** runs shells and Session processes as you, with the environment your login shell builds. A bar of icons starts a new terminal, runs a package script, splits the view, restarts, stops, maximizes or hides the dock, and a list on the right switches between processes. A process you start opens its page in the Browser panel when it begins listening. A server the agent starts opens none by itself: the agent opens the page it wants you to see. Local servers lists the servers that the Session's processes or folders started, and a click on a row opens one.
- **Output files** are files the agent writes for you, kept in a folder per Session and listed in the Session panel. A click opens a viewer that draws Markdown, HTML, JSON, JSONL, CSV, TSV, Mermaid, Graphviz, SVG, PDF, images, video, audio and plain text, with a Source toggle for the text formats, Copy and Download. Markdown is drawn as GitHub draws it, HTML in it included. To put a file in another folder, such as Downloads, the agent calls `save_file`, and the console copies it there at once.
- **Pull requests** open through the console. You press the button, or the agent calls `open_pull_request`, and the console pushes the branch with your git access and never forces it.
- Repos you tag with `&name` become part of the Session from its next run. Type `&` for a menu of your other Repos. The agent writes in them as it does in its own folder, and `open_pull_request` opens a pull request for the Session's own branch only. The Session panel lists the open Repos, and each has a button that closes it.
- Every Session reaches every Connection whose Access Level is not none: there is nothing to tick or name. Ask in plain words and the agent picks the Connection your question needs.
- **Mentions** work anywhere in a message. Type `$` for a skill, `@` for a file, `/` for a command or `&` for a Repo, and the menu opens for that word. A skill, file or Repo you pick shows as a chip with its name; the agent reads `$name`, the file's path or `&name`.
- **Attached files** can be pictures, video, audio, PDFs, Office files, text, archives or anything else. Attach them, drop them on the message box or paste them. Each shows as a chip above the text. The agent reads them from the Session's attachments folder, and is told each file's type and size.

## Connections

There is no Connections page. To add a database, change one or remove it, ask the agent in any Session other than a PR Session, in your own words: "add the orders Postgres on localhost:5432, read only", "the orders password changed", "let it write to orders", "remove orders". The agent:

- lists your Connections first. When one already reaches the same database or has the name you used, it changes that one, so you get no duplicate. For a change or a removal it picks the Connection by the name, host or database you gave, and asks only when two match.
- asks for a password in a masked field in the Session. What you type goes to the Keychain and never to the agent, which gets a placeholder. It can also take a login from a file, such as `~/.pgpass` or a project's `.env`, or from another app's Keychain item, and gets a placeholder for that too.
- checks the login with one real read before it saves, and saves nothing when the check fails. It tells you why.
- finds the databases already running on your Mac, in Docker or installed, and sets one up when you ask.

A Connection the agent saved is in reach from your next message. Ask which Connections you have for a list with each one's type, Access Level and status. The same Session can add an MCP Server by its URL or connect a Connector; you finish any sign-in in your browser.

When a call to a Connection fails, the console checks the Connection again. A Session whose runs used a Connection that now fails shows a notice with its name and the reason, and goes on as usual: ask the agent to fix it, or tell it what changed.

These setup tools come with the messages you send in any Session other than a PR Session. Each runs at once with no Approval, in every Access mode, and writes an Action Log row. A Verification, a Fix and anything in a PR Session do not get them.

## When a run is cut off

A run that a passing failure cuts off carries on by itself. An overloaded or failing API, a broken connection or a Claude Code process that died gets an automatic retry of the same conversation after 5 seconds, 30 seconds, then 2 minutes, with its cut subagents named; after three it ends failed. A turn that heard nothing from Claude Code for 10 minutes, while no tool call is open and nothing waits on you, is cut and retried the same way.

While Auto-switch or Smart usage is on, a run that a console restart cut off carries on once the daemon is up, at most 3 times in 5 minutes per Session, and the run's first step reads "Resumed after the console restarted". A Claude Code run that stopped because every account of every agent was used up starts again a minute after the first account resets, never through CLIProxy, and not once 24 hours have passed since that reset. A new message, a dismiss or Don't resume drops it. A subagent still working when its run ended is resumed by its id on Play, Retry or the resume after a limit, and the Running tray has a Resume for one the agent left.

## Pull request review

On any open pull request, yours or a teammate's, you can start an Agent Review with Review PR, and add a note that tells the agent where to look. The pull request gets one PR Session, a Session in a worktree at the pull request's head commit. The first press of Review PR, Check replies or Address comments makes it, and every later press starts a new Round in the same Session. Once the agent has reviewed the head commit, Review PR reads Reviewed at this commit until a new commit arrives. Check replies shows only when a thread has a reply, and Address comments only while threads are open. Before a Round starts, the console fetches the branch and moves the worktree to the pull request's current head commit. While the Session is working, the three buttons are off. Deleting the PR Session removes its worktree, and the next press makes a fresh one.

In an Agent Review, the agent reads the pull request, compares it with the target branch and may run the tests. You can talk to it while it works. When it is done, the console posts the findings and one summary comment. Check replies works the same way: the agent checks each replied thread against the code, and the console posts its verdicts and resolves the fixed threads. A thread has its own Check reply and Address comment buttons, which start a Round for that thread alone.

Address comments opens a Round where the agent changes code for the review comments you ticked, and you can steer it in the chat. When it reports each thread done or declined, the console commits and pushes that one branch, never with force, posts the replies and resolves the done threads. The pull request page lists Checks, Merge readiness, People, Threads and Sessions. On a teammate's pull request you can also Approve or Request changes. Merge stays off until a reviewer approved and while the branch conflicts with its base, and asks you to confirm. Merge is your button.

A PR Session reaches every Connection whose Access Level is not none, as any other Session does.
