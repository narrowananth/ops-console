# Agent runs are sandboxed by the OS, for the Keychain

Every agent run's shell commands run in the Run sandbox: the Claude Agent SDK's own `sandbox` option, which on macOS
is Seatbelt. The sandbox guards the Keychain and what reaches it, and nothing else. Commands write anywhere, reach any
host and `localhost`, start servers and use any Unix socket (Docker's, a database's), as in the operator's own terminal.
A build, a test run or a Testcontainers suite needs no switch and no list. Closed to a run's commands:

- the login Keychain folder (`~/Library/Keychains`);
- the installed app, `~/.ops-console`: macOS may trust its bundled `node` with Keychain items without a prompt;
- the data folder's `runtime.json`, whose session token calls the console's API as the operator, Approvals included;
- the git control files the daemon's own `git` reads outside the sandbox (below), since a `credential.helper` or hook
  written there would run with the Keychain;
- a read-only run's working folder and, for a Session's worktree, the Repo's git folder.

The console sets the rules and leaves the profile to the SDK. It fails a run when the sandbox is unavailable, never runs
a command the agent wrote outside it, and has no Setting to turn it off. Two doors lead out, both console tools that run in
the daemon: `run_integration` (below), and the setup tools of an Anonymous Session. Those save Connections, register MCP
Servers and Connectors, read the operator's Keychain, and read a local file or folder or a web page. Each that writes or
reads a secret raises an Approval in every Access mode but full. The file and folder reads hold the same closed paths as
commands (the Keychain folder and `~/.ops-console`, compared after links are resolved), and what they return has its
secrets swapped for placeholders. A Session process (the Terminals dock) is no agent run
and is not sandboxed; neither is the Session's browser page ([ADR 0007](0007-session-pages-and-processes-leave-the-sandbox.md)).

The rest of the data folder, `~/.ssh`, `~/.aws` and `~/.config/gcloud` are readable to a run. `runtime.json` is closed
to its commands and its file tools, so a steered run cannot take the session token to the API and approve its own
request. Nothing a run needs reads it: the console's own tools reach the daemon in process, and an MCP Server's launcher
runs outside the sandbox.

A Session in a Repo works in its own git worktree under the data folder, so Sessions on different branches never share a
checkout and the operator's folder is never checked out. Its commits, branches and index live in the Repo's git folder,
outside the worktree. The folder's `hooks`, `config`, `config.worktree`, `commondir` and `gitdir`, and the `gitdir`,
`commondir` and `config.worktree` of the worktree's own folder in it, stay closed to writes, as does the `.git` file of a
worktree. The daemon runs `git` in those folders outside the sandbox, so it turns off hooks and `core.fsmonitor` on every
call, and checks a scratch copy is still its own worktree before it commits or pushes there. The operator opens other
imported Repos to a Session from the composer's Repos icon; a run the operator started then works in those checkouts and
runs `git` there, with their git control files closed the same way. The agent never pushes.

The sandbox filters a run's commands, not the agent's file tools, which run in Claude Code's own process. The console
holds those to the same limits with permission rules in `disallowedTools`: no reading the Keychain folder or the
installed app, and no editing the git control files. The file tools write anywhere, as commands do. `WebFetch` and
`WebSearch` are open. No Access mode changes any of this; the Access mode decides which commands ask the operator.

The integration CLIs (`pup`, `gh`, `glab`, `bkt`, `slashdocs`) keep their sign-in where the sandbox hides it, so a run
cannot use them itself. Its `run_integration` tool has the daemon run one outside the sandbox, as the operator, in the
Session's output folder. The agent gives the CLI and an argument list; no shell runs. The console classifies the command
by its words, default deny: a read runs at once, a write (a comment, a create, an update, a mute) raises an Approval in
every Access mode but full unless the operator chose "Don't ask again this Session" for that CLI (kept on the Session until it is deleted, one CLI at a time), and a run that is not a chat writes nothing. A PR action Session's Git host CLIs read only. Sign-in, tokens, config, extensions,
aliases, a flag that passes a secret or another server, a merge by any spelling, and every command no list names are
refused; a sign-in or sign-out asks as a Crucial operation instead (below). An argument that names a file outside the run's own folders (its working folder, output folder, opened Repos,
its Claude config folder, which is the Claude Code home through the Console relay, temp and tool caches) is refused too, since the CLI runs with the operator's sign-in. The CLI gets its home folder and
PATH and nothing of the daemon's environment; its output is redacted and cut at 100,000 characters; each call is an
Action Log row. The tool exists only in a run that has an output folder.

The daemon bounds every Keychain call at 60 seconds and the wait for the version handover at 90, and shows a call
pending past 10 seconds on every page. The native call cannot be cancelled, so an answer that comes late is dropped.

A Crucial operation asks the operator at that moment, in every Access mode, `full` and `auto` included, and runs only
after a yes: signing in or out of Claude or an integration, changing a credential, deleting the console's data or a whole
repo, writing the console's database, or using the session token. The sandbox does not stop these, since `claude logout`
and `security` reach the Keychain through macOS's own service and the data folder is writable, so the check comes first
in the `PreToolUse` hook, for the agent and its subagents, and for the commands the console's `start_process` and
`run_integration` run for it. It reads a command part by part, through `sudo`, `env`, `sh -c`, `xargs`, `npx` and
`$(…)`, and asks about `claude` sign-in, sign-out and `mcp` changes, the sign-in commands of `gh`, `glab`, `bkt`, `pup`,
`slashdocs`, `aws`, `gcloud`, `az`, `docker` and `npm`, git credential writes, `security` commands that change the
Keychain or print a password, a delete, move, copy, link or redirect onto a sign-in file (an account folder's, Claude's,
the Keychain folder, `~/.ops-console`, the cloud and Git host CLIs'), a delete of the data folder, `state.db`,
`attachments`, `outputs`, `session-worktrees` or `accounts` or of one Session's or account's folder in them, a `sqlite3`
write to `state.db`, `git clean -x`, `rm -r` of a repo root or the home folder, a read of `runtime.json`, and a call to
the console's `/api` with a sign-in header or a delete. It asks about an MCP tool whose name signs out, disconnects or
revokes, and a file tool edit of a sign-in file or `state.db`. Text a program only reads, such as a commit message, an
`echo` or a heredoc body, passes. The Approval's card is red, says what the call does in plain words, shows the exact
command, names the tool result the run read just before when there was one, and puts the focus on Deny. "Don't ask
again" never covers it. A no tells the agent never to retry; the Action Log keeps every decision. An Approval nobody
answers waits until the run is stopped or the daemon restarts, which expires it as a no. A `run_integration` sign-in the
operator approves runs, though its lists refuse it otherwise. A deny list cannot catch every way a shell can spell a
command, and a script in another language (`python -c`, `node -e`) is not read; the system prompt is the other layer.

Commit hooks run in the sandbox too, in any language. The agent is told never to skip a hook, and its `PreToolUse` hook
refuses `--no-verify`, `git commit -n`, `HUSKY=0`, `SKIP=`, `LEFTHOOK=0` and a `core.hooksPath` pointed at nothing.

## Considered Options

- **Writes only in the working folder, a Network allowlist and a Loopback switch**: the first design. It guarded the
  operator's credentials, the data folder and every host a run could send data to. It lost to constant rework: Gradle
  could not bind its lock socket, Testcontainers could not reach Docker's Unix socket, a test needed a host nobody had
  listed, a hook wrote to a cache nobody had opened, and each fix was a new list, switch or Approval. A steered run can
  still send out what it reads, but so can any process the operator runs in their own terminal. What cannot be undone is
  the Keychain, so the sandbox keeps only that. Tight rules return as a switch if a real incident asks for them.

- **Docker or a micro-VM**: strong isolation, but the installer is `curl | sh`, and a run in a container cannot reach
  the host's Keychain-backed CLIs, `pup`, `gh` or the operator's checkout.
- **A hand-written Seatbelt profile**: a `(deny default)` profile also blocks what `node`, `git` and `pnpm` read to
  start, and the SDK already ships a maintained base profile.
- **Commits in the daemon, outside the sandbox**: every hook would work, but a steered run could edit a hook and then
  ask for the commit, which runs the edited hook with the operator's full access.
- **A Setting or an unsandboxed retry**: the escape hatch is what the sandbox removes. `run_integration` is no retry:
  the agent cannot choose a command's sandbox, only ask the console to run a command from a fixed list.
- **A free-form command outside the sandbox with an Approval**: any command could ask, and the operator would read shell
  to judge it. It lost to a list the console classifies, where a read never asks and a write names what it changes.
- **The Keychain token handed to the run, as `GH_TOKEN` is**: `pup` has no token export, and its token writes monitors,
  dashboards and incidents.
- **Letting a Fix push and open its pull request from the run**: the first design. The GitLab and Bitbucket CLIs keep
  short-lived tokens in the Keychain, so a run could not open a pull request there. The console pushes and opens it in
  the daemon instead (Pull request opening).
- **A Git host token handed to the run, as `GH_TOKEN` is**: `bkt` has no token export and refreshes its own OAuth token.
- **Closing the whole data folder, so a run cannot read the session token**: it kept Approvals honest, but it blocks
  work a run does there, such as its own worktree and output folder. Closing `runtime.json` alone keeps them honest too.
- **Leaving `runtime.json` readable**: the earlier design, for a sandbox that never gets in the way. It lost once the
  agent could be steered by Slack messages: a run could read the token and approve its own Approvals, Crucial ones
  included, through the API.
- **Refusing sign-in and sign-out outright, whoever asks**: the earlier design for Crucial operations. It lost because the
  operator sometimes needs the agent to sign out or prune data; an Approval that always asks keeps the operator in charge
  and still stops a request that came from text the run read.

## Consequences

A run steered by text it read can do what the operator can do in a terminal, short of the Keychain: send the checkout,
attached files and `GH_TOKEN` to any host, read `~/.ssh` and the cloud credentials, reach a database tunnel to PROD on
`localhost` with a credential it can read, and start a server others on the network may reach. It cannot read the
session token, so it cannot approve its own Approvals. The PROD write rule, the merge denials, the Crucial operation
Approvals, the console's pushing and the `run_integration` list are the guards that stay. A run can still write into the package caches, so it
could poison a cached package for a later build; the console does not guard that.

A chat run steered by text it read can run any listed read through `run_integration`, as the operator, and see the output:
logs, pull requests, documents. It can ask for a write, and the operator reads the exact command. A listed read that a
CLI later turns into a write, or a new CLI verb that does one, is a gap the lists must catch: unknown `pup` and `slashdocs`
verbs ask, and a `gh`, `glab` or `bkt` command off the list is refused.

The sandbox blocks the login Keychain, so `gh` signs in through that token in place of its Keychain item, and
`enableWeakerNetworkIsolation` lets Go programs check certificates through macOS's trust service. `pup` keeps its
Datadog sign-in in the Keychain and does not work inside a run's shell; the Datadog MCP Server and `run_integration`, both
outside the sandbox, are how the Playbooks and chats reach Datadog, and the run's system prompt says so. The console pushes and opens every
pull request in the daemon, outside the sandbox, as the operator. The sandbox does not stop a run's own `git push`: a
run reads `~/.ssh`, reaches any host and has `GH_TOKEN`. The agent is told never to push, and `git push` is denied in a
PR action Session and a Verification. A late `set` may still reach the Keychain after its timeout. The Keychain reads of
`mcp-exec` and the setup tools of an Anonymous Session have their own waits and are not shown.
