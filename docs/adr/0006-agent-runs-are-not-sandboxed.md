# Agent runs are not sandboxed

An agent run's shell commands run as the operator, as they would in the operator's own terminal. The console gives the
Claude Agent SDK no `sandbox` option and adds no operating-system limit of its own, in any Access mode. Commands and the
agent's file tools read and write whatever the operator can, the login Keychain folder, `~/.ops-console`, the data
folder's `runtime.json` and git control files included. Commands reach any host and `localhost`, start servers and use
any Unix socket (Docker's, a database's). A build, a test run or a Testcontainers suite needs no switch and no list, and
a CLI that keeps its sign-in in the Keychain, such as `pup` or `gh`, works in a run's shell. Nothing in a run depends on
a macOS sandbox, which leaves the way open to Linux and Windows. Restrictions may come back later as a decision of their
own.

The console's own rules hold a run back, in every Access mode:

- no Session can merge ([ADR 0002](0002-operator-approves-agent-never-merges.md));
- the console pushes and opens every pull request, in the daemon, as the operator;
- a PR action Session and a Verification have no Git host write tools of their own: `git push`, the host CLIs' comment,
  review and `api` commands and the host MCP write tools are denied;
- a Crucial operation asks (below), and so does a PROD write;
- a read-only run, such as a review of pull request text, has no file-editing tools.

The Access mode decides which other edits and commands ask the operator. `WebFetch` and `WebSearch` are open.

The setup tools of an Anonymous Session run in the daemon. They save Connections, register MCP Servers and Connectors,
read the operator's Keychain, and read a local file or folder or a web page. Each that writes or reads a secret raises
an Approval in every Access mode but full. The file and folder reads refuse the Keychain folder and `~/.ops-console`,
compared after links are resolved, and what they return has its secrets swapped for placeholders. A Session process
(the Terminals dock) and the Session's browser page run as the operator too, outside any agent run
([ADR 0007](0007-session-pages-and-processes-run-as-the-operator.md)).

A Session in a Repo works in its own git worktree under the data folder, so Sessions on different branches never share a
checkout and the operator's folder is never checked out. Its commits, branches and index live in the Repo's git folder,
outside the worktree. The operator opens other imported Repos to a Session from the composer's Repos icon; a run the
operator started then works in those checkouts and runs `git` there. A run can write the hooks and config of each of
these git folders, so the daemon turns off hooks and `core.fsmonitor` on every `git` call it makes, and checks a scratch
copy is still its own worktree before it commits or pushes there. The agent is told never to push.

The integration CLIs (`pup`, `gh`, `glab`, `bkt`, `slashdocs`) work in a run's shell with the operator's sign-in. A run
also gets `GH_TOKEN` from the GitHub Connector, so `gh` works where the operator never signed it in. The `run_integration`
tool has the daemon run one as the operator, in the Session's output folder, and records it. The agent gives the CLI and
an argument list; no shell runs. The console classifies the command by its words, default deny: a read runs at once, a
write (a comment, a create, an update, a mute) raises an Approval in every Access mode but full unless the operator chose
"Don't ask again this Session" for that CLI (kept on the Session until it is deleted, one CLI at a time), and a run that
is not a chat writes nothing. A PR action Session's Git host CLIs read only. Sign-in, tokens, config, extensions,
aliases, a flag that passes a secret or another server, a merge by any spelling, and every command no list names are
refused; a sign-in or sign-out asks as a Crucial operation instead (below). The CLI gets its home folder and PATH and
nothing of the daemon's environment; its output is redacted and cut at 100,000 characters; each call is an Action Log
row. The tool exists only in a run that has an output folder.

The daemon bounds every Keychain call at 60 seconds and the wait for the version handover at 90, and shows a call
pending past 10 seconds on every page. The native call cannot be cancelled, so an answer that comes late is dropped.

A Crucial operation asks the operator at that moment, in every Access mode, `full` and `auto` included, and runs only
after a yes: signing in or out of Claude or an integration, changing a credential, deleting the console's data or a whole
repo, writing the console's database, or using the session token. The check comes first in the `PreToolUse` hook, for
the agent and its subagents, and for the commands the console's `start_process` and `run_integration` run for it. It
reads a command part by part, through `sudo`, `env`, `sh -c`, `xargs`, `npx` and `$(…)`, and asks about `claude`
sign-in, sign-out and `mcp` changes, the sign-in commands of `gh`, `glab`, `bkt`, `pup`, `slashdocs`, `aws`, `gcloud`,
`az`, `docker` and `npm`, git credential writes, `security` commands that change the Keychain or print a password, a
delete, move, copy, link or redirect onto a sign-in file (an account folder's, Claude's, the Keychain folder,
`~/.ops-console`, the cloud and Git host CLIs'), a delete of the data folder, `state.db`, `attachments`, `outputs`,
`session-worktrees` or `accounts` or of one Session's or account's folder in them, a `sqlite3` write to `state.db`,
`git clean -x`, `rm -r` of a repo root or the home folder, a read of `runtime.json`, and a call to the console's `/api`
with a sign-in header or a delete. It asks about an MCP tool whose name signs out, disconnects or revokes, and a file
tool edit of a sign-in file or `state.db`. Text a program only reads, such as a commit message, an `echo` or a heredoc
body, passes. The Approval's card is red, says what the call does in plain words, shows the exact command, names the
tool result the run read just before when there was one, and puts the focus on Deny. "Don't ask again" never covers it.
A no tells the agent never to retry; the Action Log keeps every decision. An Approval nobody answers waits until the run
is stopped or the daemon restarts, which expires it as a no. A `run_integration` sign-in the operator approves runs,
though its lists refuse it otherwise. A deny list cannot catch every way a shell can spell a command, and a script in
another language (`python -c`, `node -e`) is not read; the system prompt is the other layer.

Commit hooks run as the operator, in any language. The agent is told never to skip a hook, and its `PreToolUse` hook
refuses `--no-verify`, `git commit -n`, `HUSKY=0`, `SKIP=`, `LEFTHOOK=0` and a `core.hooksPath` pointed at nothing.

## Considered Options

- **The Run sandbox, Seatbelt through the SDK's `sandbox` option**: the previous design. A run's commands could not read
  the login Keychain folder, `~/.ops-console` or `runtime.json`, or write the git control files or a read-only run's
  working folder; permission rules held the file tools to the same paths, and a run failed when the sandbox was
  unavailable. It lost because it tied the console to macOS: on Linux the SDK sandboxes with bubblewrap, which behaves
  differently, and it has none for Windows. Operators also want the reach other agent platforms give, where
  the agent's commands run as the user with every CLI's sign-in, `pup`'s Keychain-held one included. Tight rules may
  return as their own decision.
- **The Run sandbox as a Setting, off by default**: a run would be sandboxed only when the operator turned it on. The
  operator chose removal, which leaves one path to build and test.
- **Writes only in the working folder, a Network allowlist and a Loopback switch**: an earlier sandbox. It guarded the
  operator's credentials, the data folder and every host a run could send data to. It lost to constant rework: Gradle
  could not bind its lock socket, Testcontainers could not reach Docker's Unix socket, a test needed a host nobody had
  listed, a hook wrote to a cache nobody had opened, and each fix was a new list, switch or Approval.
- **Docker or a micro-VM**: strong isolation, but the installer is `curl | sh`, and a run in a container cannot reach
  the host's Keychain-backed CLIs, `pup`, `gh` or the operator's checkout.
- **A hand-written Seatbelt profile**: macOS only, as the SDK's is, and a `(deny default)` profile also blocks what
  `node`, `git` and `pnpm` read to start.
- **A free-form command the daemon runs after an Approval, in place of `run_integration`'s lists**: any command could
  ask, and the operator would read shell to judge it. It lost to a list the console classifies, where a read never asks
  and a write names what it changes.
- **Letting a Fix push and open its pull request from the run**: the first design. The console pushes and opens it in
  the daemon instead, so it records what was pushed, never forces and rebases a branch that moved (Pull request opening,
  [ADR 0002](0002-operator-approves-agent-never-merges.md)).
- **Refusing sign-in and sign-out outright, whoever asks**: the earlier design for Crucial operations. It lost because the
  operator sometimes needs the agent to sign out or prune data; an Approval that always asks keeps the operator in charge
  and still stops a request that came from text the run read.

## Consequences

A run steered by text it read can do what the operator can do in a terminal. It can read the secrets the operator can
read, such as `~/.ssh`, the cloud credentials and a CLI's Keychain-held sign-in through that CLI, and send them, the
checkout, attached files and `GH_TOKEN` to any host. It can run the installed app's bundled `node`, which macOS may trust
with the console's own Keychain items without a prompt. It can read the session token in `runtime.json` and call the
console's API as the operator, Approvals included. A command that names that file, a call to the console's `/api` with a
sign-in header and a `security` command that prints a password each ask as a Crucial operation, but the deny list cannot
catch every spelling, a script in another language is not read, and the check does not cover the agent's `Read` tool.
It can write the hooks and config of its worktree's Repo and of opened Repos, so a hook it writes runs at the operator's
next commit there; the daemon's own `git` runs none. It can reach a database tunnel to PROD on `localhost` with a
credential it can read, start a server others on the network may reach, and write into the package caches, so it could
poison a cached package for a later build. A read-only run, such as the answer to a reply in a pull request thread,
has no file-editing tools, but its shell commands can still change the checkout it runs in, which for a reply is the
Repo's own folder. The setup tools' file reads still refuse the Keychain folder and `~/.ops-console`, which a run's own
commands can read.

The guards that stay are the merge denials, the console's pushing and opening of pull requests, the Git host write
denials in a PR action Session and a Verification, the Crucial operation and PROD write Approvals, the `run_integration`
lists and the safety lines of the system prompt.

A chat run steered by text it read can run any listed read through `run_integration`, as the operator, and see the output:
logs, pull requests, documents. It can ask for a write, and the operator reads the exact command. A listed read that a
CLI later turns into a write, or a new CLI verb that does one, is a gap the lists must catch: unknown `pup` and `slashdocs`
verbs ask, and a `gh`, `glab` or `bkt` command off the list is refused. The same CLIs run in the run's own shell, where no
list applies and the Access mode decides what asks.

Nothing stops a chat run's own `git push`: a run reads `~/.ssh`, reaches any host and has `GH_TOKEN`. The agent is told
never to push, and `git push` is denied in a PR action Session and a Verification. A Linux or Windows port needs no
sandbox design. A late `set` may still reach the Keychain after its timeout. The Keychain reads of `mcp-exec` and the
setup tools of an Anonymous Session have their own waits and are not shown.
