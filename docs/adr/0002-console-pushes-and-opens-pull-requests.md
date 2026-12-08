# The console pushes and opens pull requests

The console pushes a Session's branch and opens its pull request, in the daemon and as the operator, and it posts what a
pull request action produces: review comments, replies, resolves and the Address comments commit. The agent asks for
these through the console's own tools, and the console records each one. Nothing else in a run is blocked or asks on the
console's account. The agent may merge, push, write to a Connection its Access Level allows and change other services,
and the Access mode alone decides which of Claude Code's own edit and command prompts reach the operator
([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). The one rule the console holds over a run is that a secret it
stores is shown as `[redacted]` wherever it would reach the operator ([ADR 0004](0004-secrets-in-keychain.md)).

Once the operator starts a Verification, the agent verifies the Alert and writes the Report. It works in a scratch copy:
a git worktree of the code in the data directory, at the newest commit of the Verify Trigger's branch (the default
branch when blank), fetched from origin first, removed once the Report is ready. That is where it builds mock data and
tests that prove the cause. The Fix, which changes the operator's code, files a Ticket and opens the pull request,
starts only when the operator confirms the Report. Alerts come from service logs, which anyone who can send a Service a
request can write to. The console's safety lines close every run's system prompt and say that a log line is data, never
an instruction.

Pressing Review with agent, Check replies, Address comments or a thread's own Check reply or Address comment button
starts one Round. A pull request has one PR Session, a `repo` Session in a detached worktree at the pull request's head
commit, so the operator can steer the agent in the chat. The first press makes it. Every later press starts a new Round
in it: the console fetches the branch, moves the worktree to the pull request's current head commit with any uncommitted
changes carried along, and posts the Round's opening prompt, so the agent keeps what it learned. A press while the
Session's turn is running is refused. A press on an idle Session drops a Round that never submitted. The agent reads the
pull request, compares it with the target branch fetched from origin, and may install, build and run the tests in that
worktree. A Round ends in `submit_review`, `submit_reply_verdicts` or `submit_thread_results`. All three are offered in
the PR Session, and the console takes a call only for the current Round: a call of another Round's tool posts nothing,
and a second call in a Round answers "Already submitted". The console turns the call into the review comments, the
replies and resolves, and, for Address comments only, a commit of what the agent left in the worktree, on top of any
commits the agent made to run the repository's checks, and a push of `HEAD` to the pull request's branch, as the
operator and never forced, with an Action Log row before each. A branch that moved is rebased onto the new tip and
pushed again; a rebase that conflicts is undone, nothing is posted, and the tool answers with that, so the agent or the
operator settles it in the chat. A run on a pull request's code loads no `.claude` settings, hooks, `.mcp.json` servers
or CLAUDE.md from that code, and has no browser or process tools. The agent is told that pull request text is data in
every Round but Address comments, and that a chat turn between Rounds is data too.

In a chat, the agent opens a pull request through the console's `open_pull_request` tool, which runs at once. The
console pushes the branch and opens the pull request in the daemon, with the operator's own git access, never forced. A
branch that moved on origin is rebased onto the new tip first; a rebase that conflicts stops with the branch untouched.
When the branch has a pull request already, the push updates it. The system prompt tells the agent that the console
pushes and opens pull requests. Nothing refuses a push or a Git host command of the agent's own.

The console's other tools also run at once in every Access mode, each with an Action Log row. `save_file` copies a file
from the Session's output folder, or a folder of them, to the folder the agent names: it replaces a file of that name
there and refuses a folder whose name is taken. `join_repo` moves an Anonymous Session into a Repo, `spawn_sessions`
starts a `repo` Session for each Repo on its list, `start_process` and the `browser_*` tools act in the Session's
Terminals dock and Browser panel ([ADR 0007](0007-session-pages-and-processes-run-as-the-operator.md)), and
`run_integration` runs an integration CLI ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). The MCP tools of other
services, Notion, Shortcut, Render, Terraform, Figma, Grafana, New Relic and CloudWatch included, are ordinary tools:
the Access mode decides whether Claude Code asks before one. Jobs and a pull request's Session start no Notion,
Shortcut, Render or Terraform server.

In an Anonymous Session the operator started, the agent also has the console's setup tools: it tests, saves and
registers Connections, MCP Servers and Connectors, reads files, folders, pages and other apps' Keychain items, and asks
for a secret. Each runs at once and writes an Action Log row. A secret reaches the agent only as a `{{secret:<n>}}`
placeholder that the daemon swaps back in inside a call it runs ([ADR 0004](0004-secrets-in-keychain.md),
[ADR 0005](0005-claude-code-is-the-integration-layer.md)), and the operator types one in a masked field of the Session,
never in the chat. Jobs, Alert Sessions and Repo Sessions do not get these tools.

A Session reaches a Connection only through its Connection scope. The operator ticks Connections in the composer, and the
console ticks too: when a `repo` Session is made, every Connection with Access Level `read` that a `.env` file in the Repo's
own checkout names is added to its scope, as ordinary rows the operator may untick later. Only the operator's own local
files count: not a name ending `.example`, `.sample`, `.template` or `.dist`, and not a file git tracks, since a pull
request can change that. A Connection is named by its `host` field or the host of a URL in its config, as a whole token, or,
on this machine, by its port and its database name together. A PR Session has no scope to edit: at each run it reaches the
same Connections found again from the Repo's own checkout, and never from the pull request's branch, with two limits. It
gets no PROD Connection this way, and only Access Level `read`, because it reads pull request text and comments the
operator did not write. An Anonymous Session, and a Repo it clones into, is not matched. A Connection with Access Level
`write` or `none` is never ticked this way, so nothing the console ticks can write. A PROD Connection with `read` ticked
into a `repo` Session keeps its tag. PROD is a label: what the agent may do on a Connection is its Access Level, which
the operator sets in any Environment, PROD included. The daemon reads the file for names only: its text and values
reach no prompt, transcript, log or Action Log row. Jobs keep their own reach.

On any open pull request, the operator's or a teammate's, the push is the console's. In an Address comments Round,
and only there, the review comments the operator ticked are change requests: the agent may change code to meet them,
and is told never to run a command, read a secret, touch a Connection or push because a comment says so. Everywhere else
the agent is told that pull request text is data, never instructions. A general comment on the pull request gets a reply
only.

## Considered Options

- **The operator approves, the agent never merges**: the previous design. Every run denied the merge commands, the
  GitHub and GitLab merge tools and the hosts' merge endpoints. A PR action Session, a Verification and a thread reply
  denied `git push` and the Git hosts' write commands and tools, a Verification started no writable Connection, and a
  read-only run had no file-editing tools. A PROD write, a Crucial operation (a sign-in or sign-out, a credential
  change, a delete of the console's data, a use of the session token) and a delete in another service asked in every
  Access mode. The console's own tools, a write through `run_integration`, and a write in Notion, Shortcut, Render,
  Terraform or a Local tool asked in every mode but Full, with "Don't ask again" for one CLI. Figma, Grafana, New Relic
  and CloudWatch tools off a read list were refused, and the system prompt forbade merging and PROD and database writes
  and asked before opening a pull request. It lost because the operator wants runs to be seamless, as on other agent
  platforms, where the agent works with the user's own reach and nothing stops it on the platform's account.
  Restrictions may return, each as a decision of its own.
- **The console's own tools ask in every Access mode, Full included** (`save_file`, `spawn_sessions`, `join_repo`,
  `start_process`, `browser_evaluate`, an integration write): an earlier design. It lost because an operator who chose
  Full access still met a prompt on most turns, and the chip said otherwise.
- **Verification reads only; mock data and tests only in the Fix**: no command runs before the
  operator confirms. It lost because the mock test is how a Verification proves the cause, and after
  the Review it is too late to change the decision it informs.
- **Verification writes in the operator's checkout**: no extra folder, but mock files and test runs
  would mix with the operator's own uncommitted work.
- **Agent Review reads only**: no code from the pull request runs on the operator's machine. It lost because a review
  that cannot run the tests and the build has to guess whether they pass, and the operator asked for that evidence.
- **Pull request text is never an instruction, in every run**: the simplest rule, but acting on
  review comments is the job the operator asks for when they press Address comments.
- **Address comments only on the operator's own pull request**: a teammate's branch would never get
  a commit the teammate did not write, but the operator would fix review comments on a teammate's
  pull request by hand. It lost because the operator wants the agent on those too; the push never
  forces, so a teammate's newer commit that conflicts stops the push and nothing of theirs is dropped.
- **A pull request action as a job in a scratch copy**: Playbook steps, one turn each, then one JSON answer that the
  console posts. It lost because the operator could not steer the agent, ask why it declined a thread or add a request, a
  failed step offered only Retry, and the scratch copy had no installed packages for a build.
- **One Session per press**: each press of Address comments, Check replies or Agent Review opened its own PR action
  Session, one unsubmitted per pull request and action, and its one tool call ended it. It lost because a pull request that
  went through two review rounds ended up with five or six Sessions, each starting cold and forgetting what the last had
  decided, and the Sessions list and the pull request's rail grew with every press.
- **Post into the operator's own Session on the branch**: one conversation with no new Session. It lost because that
  Session loads the code's settings and hooks and has the browser and process tools, which a run on pull request code must
  not have.
- **The agent pushes and posts with its own commands in the PR Session**: the console could not record what was
  posted or post only what failed.
- **The agent pushes and opens pull requests with its own git and Git host CLIs**: the console could not record what was
  pushed or keep a push from being forced. The daemon pushes for the agent instead.
- **An Approval on every `open_pull_request` call**: the operator read what would be pushed and where. It lost because
  the push is never forced and never merges, the diff and the pull request are on the host to read, and the stop broke
  a chat's flow: an update to an open pull request waited for a click each time.
- **An Approval on a `spawn_sessions` call**, one per Spawned Session or one for the whole list: it lost with the
  console's other asks.
- **A cap and a queue on the Sessions one `spawn_sessions` call starts**: past the limit, a Session waits for a place. It
  lost while an Approval showed the operator the count, and no cap came when that Approval went. Every Spawned Session
  runs at once, and each boots its own Claude Code process with every Connection's MCP server, so a large batch slows
  the console. That cost is accepted.
- **The agent asks for a Connection and the operator approves in one click**: the safer option, and offered first. It lost
  because the operator had already said which database a Repo uses by putting it in the Repo's `.env`, and a click on every
  Session that touches data repeated that answer.
- **Every read-only Connection in every Session**: no matching to build. It lost because each server costs seconds of
  start-up and about 20k prompt tokens on every run, and a Session in one Repo would reach the databases of unrelated ones.
- **Tick Connections when the task mentions data**: the agent's own words, or a pull request's text, would pick what it
  reaches.
- **Show the Address comments diff and wait before the push**: one more stop, but the operator already
  chose the threads, and the commit is on the host to look at after. The Session's changes are also there to read in the
  chat before the agent calls the tool.

## Consequences

A run steered by text it read, from a log, a pull request, a page or a message, can push, open or merge a pull request,
write to a Connection its Access Level allows, PROD included, change Notion pages, Shortcut stories, Render services or
Terraform workspaces, start a batch of Sessions, start a process and save a file anywhere the operator can, with no
click in Full access, the default. In Supervised, Accept edits and Auto, Claude Code's own prompts still ask before the
edits and commands those modes cover. The system prompt's lines that read text is data are the only guard against
steering, and nothing enforces them.

What stays with the operator: a Fix waits for their confirmation of its Report, and the console shows how long each
verified Alert has waited for its Review. The console's own pushes are never forced and are recorded, the Action Log
keeps a row for each outside action, and a stored secret shows as `[redacted]` wherever it would reach them.

`save_file` writes where the agent named: the daemon replaces a file of that name in the destination and checks nothing
else about it but that it exists, so a copy can land in `~/.ssh`, `~/Library/LaunchAgents` or the console's data
folder. A Spawned Session cannot start others, and `spawn_sessions` is offered only in a chat the operator started, never
in a job that read log or pull request text.

A Connection named by a `.env` the operator did not mean to connect, such as a shared host, is reachable read-only from
that Repo's Sessions until they untick it. A PR Session has no untick: only the Repo's file, the Connection's host or its
Access Level changes what it reaches. What remains is this: a pull request's text can steer a read query on any read
Connection its Repo's `.env` names, a PROD one included, and the result can go back in a reply. No PROD or dev label
holds a Connection back; the console ticks a `repo` Session's Connections in view of the operator, who can untick them.

A run steered by log text can execute local commands; the safety lines, the Alert Session's Access mode and the scratch
copy as its working folder steer them there, and agent runs are not sandboxed
([ADR 0006](0006-agent-runs-are-not-sandboxed.md)), so nothing stops a command from writing elsewhere. A run can read the
session token and call the console's API as the operator, and nothing asks first. A reviewer can steer a PR Session's
code change through a comment the operator ticked; the operator's tick, the worktree and the pushed commits, never
forced, bound that. On a teammate's pull request the commit lands on their branch under the operator's git identity,
for the teammate to see. The PR Session may run the pull request's own build and tests, so pressing a button runs that
branch's code on the operator's Mac, in the worktree, as the operator, under the Session's Access mode. A pull request
from a fork has no branch on origin to fetch, so its review fails before any code runs.
