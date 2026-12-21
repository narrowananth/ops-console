# Agent runs are not sandboxed

An agent run's shell commands run as the operator, as they would in the operator's own terminal. The console gives the
Claude Agent SDK no `sandbox` option and adds no operating-system limit of its own, in any Access mode. Commands and the
agent's file tools read and write whatever the operator can, the login Keychain folder, `~/.ops-console`, the data
folder's `runtime.json` and git control files included. Commands reach any host and `localhost`, start servers and use
any Unix socket (Docker's, a database's). A build, a test run or a Testcontainers suite needs no switch and no list, and
a CLI that keeps its sign-in in the Keychain, such as `pup` or `gh`, works in a run's shell. Nothing in a run depends on
a macOS sandbox, so runs work the same way on Linux and Windows. Restrictions may come back later as a decision of their
own.

Runs also have administrator access by default ([ADR 0015](0015-administrator-access-by-default.md)). With
Administrator access on, a run's commands find a `sudo` that asks nothing on Linux and macOS, and are told to run root
commands as `sudo -A <command>`; on Windows the daemon runs elevated, and so does every command a run executes. A run
can then do what the machine's administrator can.

Nothing in a run is blocked or asks on the console's account, in any Access mode. The agent may merge, push, sign in or
out, change a credential, delete what the operator can and write to a Connection its Access Level allows
([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)). Full, the default Access mode, asks nothing. In Supervised,
Auto-accept edits and Auto, Claude Code's own edit and command prompts reach the operator as Approvals.

Plan mode is the one exception to Full asking nothing. While a Session's Interaction mode is plan, Claude Code runs with
its `plan` permission mode in place of the Access mode's, and every edit or command it asks about reaches the operator
as an Approval, in Full access too. The agent's own prompts are the only ones: the console still raises none on its
account. Claude Code's `ExitPlanMode` call is refused with the message t3code sends ("The client captured your
proposed plan…"), so the run stops and the plan shows as a Plan card. Codex gets plan mode as its own
`collaborationMode` on each turn; whatever it asks about in plan mode reaches the operator the same way. An Agent question
and the masked field for a secret wait for the operator in every mode; the operator may answer an Agent question or
dismiss it. `WebFetch` and `WebSearch` are open.

What the console still does in a run, in every Access mode:

- it pushes and opens pull requests, in the daemon, as the operator, when the agent calls its tool
  ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md));
- a Session reaches only the Connections whose Access Level is not none, and a Trigger run gets only its skills
  ([ADR 0010](0010-a-trigger-runs-one-skill.md));
- every Bash and MCP call writes an Action Log row before it runs;
- a password or credential the console stores in the Keychain is shown as `[redacted]` wherever it would reach the
  operator, and the call that holds it still runs ([ADR 0004](0004-secrets-in-keychain.md)).

The Setup tools of a Session message, in any Session but a PR Session, run in the daemon. They add, edit and delete Connections,
register MCP Servers and Connectors, read the operator's Keychain, and read a local file or folder or a web page, each at
once. The file and folder reads open any path the operator can, the Keychain folder and `~/.ops-console` included, and
what they return has its secrets swapped for placeholders. A Session process (the Terminals dock) and the Session's
browser page run as the operator too, outside any agent run
([ADR 0007](0007-session-pages-and-processes-run-as-the-operator.md)).

A Session in a Repo works in its own git worktree under the data folder, so Sessions on different branches never share a
checkout and the operator's folder is never checked out. Its commits, branches and index live in the Repo's git folder,
outside the worktree. The operator opens other imported Repos to a Session by tagging them `&name` in a message; a run
the operator started then works in those checkouts and runs `git` there. A run can write the hooks and config of each of
these git folders, so the daemon turns off hooks and `core.fsmonitor` on every `git` call it makes, and checks a scratch
copy is still its own worktree before it commits or pushes there.

The integration CLIs (`pup`, `gh`, `glab`, `bkt`, `slashdocs`) work in a run's shell with the operator's sign-in. A run
also gets `GH_TOKEN` from the GitHub Connector, so `gh` works where the operator never signed it in. The `run_integration`
tool has the daemon run one as the operator, at once, in the Session's output folder, and records it. The agent gives the
CLI and an argument list; no shell runs. The CLI gets its home folder, PATH and, while Administrator access is on,
`SUDO_ASKPASS`, and nothing else of the daemon's environment;
its output has stored secrets masked and is cut at 100,000 characters; each call is an Action Log row. The tool exists
only in a run that has an output folder.

The daemon bounds every Keychain call at 60 seconds and the wait for the version handover at 90, and shows a call
pending past 10 seconds on every page. The native call cannot be cancelled, so an answer that comes late is dropped.

Commit hooks run as the operator, in any language. The agent is told never to skip a hook; nothing refuses
`--no-verify` or another way to skip one.

## Considered Options

- **Plan mode follows the Access mode**: Full access would still ask nothing in plan mode, and Claude Code's `plan`
  permission mode would get `bypassPermissions` beside it. It lost to t3code's approach, which routes every write Claude
  Code asks about in plan mode to the operator whatever the Access mode, so a plan run never changes a file the operator
  has not seen first.
- **Crucial operations ask in every Access mode**: the previous design. A sign-in or sign-out of Claude or an
  integration, a credential change, a delete of the console's data or a whole repo, a write to `state.db` and a use of
  the session token raised a red Approval in every mode, Full included, found by reading each command part by part in the
  `PreToolUse` hook, with Deny focused and no "Don't ask again". The other refusals went with it: the merge denials, the
  Git host write denials in a PR action Session, a Verification and a thread reply, the `--no-verify` refusal, and no
  file-editing tools in a read-only run. It lost because the operator wants runs to be seamless, as on other agent
  platforms, with nothing stopped on the console's account. Restrictions may return as their own decision.
- **Refusing sign-in and sign-out outright, whoever asks**: an earlier design. It lost because the operator sometimes
  needs the agent to sign out or prune data.
- **`run_integration` lists, default deny**: the console classified each command by its words. A read ran at once, a
  write asked in every Access mode but Full unless the operator chose "Don't ask again this Session" for that CLI, a run
  that was not a chat wrote nothing, and sign-in, tokens, config, extensions, aliases, a flag that passed a secret or
  another server, a merge and every command no list named were refused. It lost with the other asks, and a run's own
  shell already ran the same CLIs with no list.
- **A free-form command the daemon runs after an Approval, in place of `run_integration`**: any command could ask, and
  the operator would read shell to judge it. It lost to a tool that takes one of the five CLIs and an argument list.
- **The Run sandbox, Seatbelt through the SDK's `sandbox` option**: an earlier design. A run's commands could not read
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
- **Letting a Fix push and open its pull request from the run**: the first design. The console pushes and opens it in
  the daemon instead, so it records what was pushed, never forces and rebases a branch that moved (Pull request opening,
  [ADR 0002](0002-console-pushes-and-opens-pull-requests.md)).

## Consequences

A run steered by text it read can do what the operator can do in a terminal, and with Administrator access on what
the machine's administrator can, and nothing on the console's account stops it or asks first. It can install system packages, change system files and services, and read other users' data. It can read the secrets
the operator can read, such as `~/.ssh`, the cloud credentials and a CLI's
Keychain-held sign-in through that CLI, and send them, the checkout, attached files and `GH_TOKEN` to any host. It can run
the installed app's bundled `node`, which macOS may trust with the console's own Keychain items without a prompt. It can
read the session token in `runtime.json` and call the console's API as the operator, Approvals included. It can sign in
or out of Claude or an integration, change a credential, delete the console's data, write `state.db`, merge a pull
request and push any branch. It can write the hooks and config of its worktree's Repo and of opened Repos, so a hook it
writes runs at the operator's next commit there; the daemon's own `git` runs none. It can reach a database tunnel to PROD
on `localhost` with a credential it can read, start a server others on the network may reach, and write into the package
caches, so it could poison a cached package for a later build.

A stored secret a run prints reads `[redacted]` in the transcript, in tool output, in the Action Log, in the Terminals
dock, in the logs and in what the console posts to a Git host. The run still holds the value: a call it makes itself,
such as a `curl` or its own `gh` comment, sends the value as it is. A screenshot, a page in the Browser panel, a binary
file, and Claude Code's transcripts and `state.db` on disk keep it unmasked ([ADR 0004](0004-secrets-in-keychain.md)).

The safety lines of the system prompt are the one guard against steering, and nothing enforces them. A chat run can run
any command of the integration CLIs through `run_integration`, as the operator, and see the output; the same CLIs run in
its own shell, where the Access mode decides what asks. Linux and Windows need no sandbox design of their own. A late `set` may
still reach the Keychain after its timeout. The Keychain reads of `mcp-exec` and the Setup tools have their own waits
and are not shown.
