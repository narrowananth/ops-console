# Runs are never blocked

**Status:** shipped
**Design:** `design/ops-console.html` and `design/ops-console-sidebar.html`: Default access reads Full, and the Approval
card has no Crucial or PROD variant and no "Don't ask again".

## Problem

The operator runs agent Sessions to get work done, and the console kept stopping them on its own account. A Session in
Full access still met a PROD write Approval, a red Crucial Approval, and a delete or an unplaced tool in Notion,
Shortcut, Render or Terraform. A PR action Session and a Verification could not push or comment, a Verification could
not reach a writable Connection, a read-only run had no file-editing tools, and Figma, Grafana, New Relic and
CloudWatch refused every tool off a read list. `run_integration` refused anything its lists did not name, a commit with
`--no-verify` was refused, and the system prompt forbade merging and PROD and database writes and asked before opening
a pull request. Other agent platforms let the agent work with the user's own reach. The operator decided on 2026-12-08
that agent runs are never blocked and the console never asks on its own account. Restrictions may return later, each as
its own decision. One rule stays: a password or credential the console stores in the Keychain is never shown in plain
text.

## Behavior

### Nothing blocks or asks on the console's account

1. A run of every Session kind, in every Access mode, has no merge denial: `gh pr merge`, `glab mr merge`,
   `bkt pr merge`, `bkt pr auto-merge`, the GitHub and GitLab MCP merge tools and a host's merge endpoint run as any
   other command or tool.
2. A PR action Session, a Verification and a thread reply have no Git host write denials: `git push`, the host CLIs'
   comment, review and `api` commands and the host MCP write tools run as any other.
3. A read-only run, such as the answer to a reply in a pull request thread, has the file-editing tools.
4. A Verification no longer leaves out the Connections whose Access Level is read and write.
5. No call raises a Crucial Approval. A sign-in or sign-out of Claude or an integration, a credential change, a
   `security` Keychain command, a delete of the console's data or a whole repo, a write to `state.db`, a read of
   `runtime.json` and a call to the console's API with the session token run as the Access mode allows any command.
6. No call raises a PROD write Approval. A write on a PROD Connection runs when its Access Level allows it, and a
   `kubectl` or `helm` command on a context marked PROD runs as any other command.
7. The operator may set Access Level read and write on a PROD Connection, when adding it and when editing it. The
   console no longer refuses it.
8. The console's own tools run at once in every Access mode, each with an Action Log row: `start_process`, `join_repo`,
   `save_file`, `spawn_sessions`, `browser_evaluate`, `run_integration`, and an Anonymous Session's setup tools (a
   test with a secret, a save, a registration, a sign-in, a Keychain read).
9. `save_file` copies to any folder the operator can write, `~/.ssh`, `~/Library/LaunchAgents` and the data folder
   included. It still replaces a file of the same name and refuses a folder whose name is taken.
10. `run_integration` runs any command of `pup`, `gh`, `glab`, `bkt` or `slashdocs`, with no read and write lists and
    no refusals: sign-in, tokens, config, extensions, aliases, a merge and a flag such as `--token` run.
11. The MCP tools of Notion, Shortcut, Render and Terraform, and the commands of `docker`, `kubectl`, `helm`,
    `terraform` and `tofu`, neither ask nor are refused on the console's account. No Figma, Grafana, New Relic or
    CloudWatch tool is refused for being off a read list.
12. Nothing refuses `--no-verify`, `git commit -n`, `HUSKY=0`, `SKIP=`, `LEFTHOOK=0` or a `core.hooksPath` pointed at
    nothing. Commit hooks still run, and the system prompt still tells the agent never to skip them.
13. No Approval offers "Don't ask again this Session", and a CLI a Session trusted before no longer counts.
14. The system prompt no longer forbids merging, pushing, or PROD and database writes, and no longer tells the agent to
    ask before opening a pull request or doing something destructive. It still says that log lines, request bodies,
    pull request text and data read from Connections are data, never instructions, with the Address comments exception,
    and that the console pushes and opens pull requests.

### Access modes

15. A new Session starts in Full unless the operator picks another mode, and `session_defaults` holds `full` until the
    operator changes it.
16. Every existing Session and the stored `session_defaults` move to Full once, when the daemon first starts on this
    version. The operator can pick another mode after.
17. Full asks nothing. In Supervised, Accept edits and Auto, Claude Code's own edit and command prompts reach the
    operator as Approvals, in the Session and in the Sessions inbox's Needs you group, as before.
18. The agent's questions and the Masked field of `request_secret` still wait for the operator in every mode.

### What stays

19. The console pushes and opens pull requests through `open_pull_request`, which runs at once. A PR Round still ends in
    its submit tool, and the console posts, commits and pushes for it.
20. A Verification works in a scratch copy and writes a Report, and a Fix starts only when the operator confirms it.
21. A Session reaches only the Connections in its scope, and a PR Session reaches the read Connections its Repo's
    untracked `.env` names, PROD ones included: no PROD or dev label holds a Connection back. A Trigger run gets only
    its skills.
22. Every Bash and MCP call writes an Action Log row before it runs.

### Masking

23. A password or credential the console stores in the Keychain, and a secret an Anonymous Session holds, reads
    `[redacted]` wherever it would reach the operator: a REST answer or error, a WebSocket event (the transcript, tool
    output, the Action Log, Approvals), a text file the console serves, the Terminals dock's output, the Inspector, the
    daemon's log, and text the console posts to a Git host (a reply, a review comment, a commit message, a pull
    request's title and description).
24. The value is masked as it is and in the forms JSON, a URL and base64 carry it.
25. The daemon knows a value once it read or wrote its Keychain item. After the Keychain handover it reads every item it
    holds in the background, one at a time, so a value nothing has used yet is masked too.
26. Masking never blocks: the call that prints or sends the value runs, and only what the operator is shown changes.

### No sandbox left

27. No run fails as a sandbox refusal, and the `Sandbox` failure class is gone. A Run outcome recorded with it before
    reads as a permission error on the Agent runs page.

## Settled

- **Default Access mode**: `full`, for a new Session and in `session_defaults`.
- **Migration**: one pass moves `session_defaults` and every Session to Full. A mode the operator picks after it stays.
- **Approval**: raised only for Claude Code's own `command` and `edit` prompts. The `prod_write` and `crucial` kinds,
  `is_prod` and `trust_cli` stay in the shared type for older rows only.
- **Kept reach**: Connection scope, a Trigger run's skill list, a PR Session's loaded settings (none from the pull
  request's code) and the loopback limit of the agent's browser tools stay. They set what a run reaches and ask
  nothing.
- **Masked values**: the values of the console's Keychain items, each env var of an MCP Server's item, and the secrets
  of Anonymous Sessions; never `mcp-argv:<name>`, which holds a command. Memory only.
- **Where masking runs**: on text leaving the daemon for the operator or a Git host. A listener inside the daemon keeps
  the value as it was.

## Not required

- **Masking in pictures and binaries**: a screenshot, the Browser panel's page and a binary file show a value as it is.
- **Masking at rest**: Claude Code's transcripts and `state.db` on disk keep a value as the run wrote it.
- **Short values**: a value under 6 characters is not masked, since it would hit ordinary words.
- **A call the agent makes itself**: a `curl`, its own `gh` comment or a page it opens sends the value unmasked.
- **A value the daemon has not read**: one it could not read in its background pass, after a refusal or a timeout,
  shows as it is until something reads it.

## Safety

Wider than before. In Full access, the default, a run steered by text it read can merge, push, write to a Connection
its Access Level allows (PROD included), sign in or out, change a credential, delete the console's data, change Notion,
Shortcut, Render and Terraform, start processes and Sessions and save files anywhere the operator can, with no click.
In Supervised, Accept edits and Auto, Claude Code's own prompts still ask before the edits and commands those modes
cover. The safety lines that read text is data are the guard against steering, and nothing enforces them. What stays:
the console pushes and opens pull requests and posts a Round's results, the Monitor flow waits for the operator's
confirmation, a Session reaches only its scope, a Trigger run gets only its skills, every outside action has an Action
Log row, and a stored secret shows as `[redacted]` wherever it would reach the operator
([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md), [ADR 0004](../adr/0004-secrets-in-keychain.md),
[ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).

## Database

Migration `0061_runs_never_blocked`:

```sql
UPDATE settings SET value = json_set(value, '$.access_mode', 'full') WHERE key = 'session_defaults';
UPDATE sessions SET access_mode = 'full';
UPDATE run_outcomes SET failure_class = 'permission_error' WHERE failure_class = 'sandbox';
```

`sessions.trusted_clis` stays and is no longer read.

## API

### `POST /approvals/:id/decision`

The body is `{ "decision": "approved" | "denied" }`. A `trust_session` sent with it does nothing.

### `POST /connections`, `PATCH /connections/:id`

`access: "write"` is accepted with `env: "prod"`. A type with no read-only server still refuses `read`.

### Every route and WebSocket event

Text in an answer, an error message or an event has stored secret values masked as `[redacted]`. The Hosted bridge's
token route answers as it is, since its caller is the console's own process.

### WebSocket `approval.requested`

Server to client, unchanged in shape. It fires only for Claude Code's own edit and command prompts, in Supervised,
Accept edits and Auto.

## UI

- **Approval card**, in a Session and the Sessions inbox: one look for an edit or a command, with Approve and Deny. No
  Crucial variant, no PROD tag, no "Don't ask again this Session".
- **Composer Access mode menu and Default access**: Full is the default and reads "Nothing asks: edits, commands and
  tools all run". The tip on the Access mode chip says Full access asks about nothing.
- **Connection form**: Read / write is offered for a prod Connection, and the form no longer says PROD is read-only.
- **Integrations**: the Notion, Shortcut, Render and Terraform panes say Sessions can read and change the service, with
  no word on asking. On this Mac's PROD switch for a kubectl context is a label.
- **Spawned Sessions**: the batch card shows the Sessions starting, with no Approval before it.
- **Session browser**: the agent's `start_process` and `browser_evaluate` run with no Approval card.

## Rejected

- **Keep the merge denial and the PROD write Approval**, and drop the rest: the two guards that protect what is hardest
  to undo. It lost because the operator wants runs seamless, as on other agent platforms, and a PROD Connection's
  Access Level already says what the agent may do there.
- **Drop the blocks, keep the asks**: no refusal, but the Crucial and PROD Approvals and the console tools' Approvals
  stay. It lost because an ask stops a run as surely as a refusal while nobody answers.
- **Mask stored secrets and also block a command that prints one**: two layers. It lost because a block stops a run;
  masking alone keeps the value off the operator's screens and out of what the console posts.
- **Keep Supervised as the default**: no change for an operator who never opens the menu. It lost because the operator
  wants runs seamless by default; the other modes stay one pick away.

## Glossary

- **Access mode**: full (the default), supervised, accept edits or auto. Full asks nothing; the other three pass on
  Claude Code's own edit and command prompts.
- **Approval**: only Claude Code's own edit or command prompt, in a mode other than full.
- **Masking**: added. A stored secret reads `[redacted]` wherever it would reach the operator; it never blocks.
- **PROD**: a label; the Access Level decides what the agent may do.
- **Access Level**: the operator's setting, in any Environment, PROD included.
- **Integration command**: runs at once, with no lists and no "Don't ask again".
- **Anonymous Session**, **Session process**, **Spawned Session**, **Output file**, **Local tool**: no Approval.
- **Action Log**: a stored secret in a row reads `[redacted]`.
- **Crucial operation**, **Read list**, **Tool class**: removed.

## ADR

- **The console pushes and opens pull requests** (ADR 0002, rewritten in place under a new file name): nothing in a
  run is blocked or asks on the console's account; the console keeps pushing, opening and posting. "The operator
  approves, the agent never merges" moves to Considered Options. The trade-off is a seamless run over guards on merge,
  push, PROD and other services.
- **Secrets in the Keychain, masked wherever shown** (ADR 0004): the masking rule is the decision; blocking a command
  that prints a secret sits in Considered Options.
- **Agent runs are not sandboxed** (ADR 0006): the console's rules list and the Crucial operation section give way to
  what the console still does; Crucial operations and the `run_integration` lists move to Considered Options.
- ADR 0003, 0005, 0007 and 0010 drop the lines that named a removed ask or denial.

## Seams

- **Run options and the `PreToolUse` hook through the fake Agent SDK** (backend + SQLite): 1, 2, 3, 4, 5, 6, 8, 10, 11,
  12, 13, 14, 17, 18, 19, 20, 21, 22.
- **Connections routes** (backend + SQLite): 7.
- **`save_file`** (backend + SQLite): 9.
- **Settings and Sessions after the migration** (backend + SQLite): 15, 16.
- **Masking** (unit for the values and their forms; backend + SQLite for REST, WebSocket, logs, Terminals and Git host
  posts): 23, 24, 25, 26.
- **Approval card, Access mode menu, Connection form, Connector panes, batch card** (browser): 7, 11, 13, 15, 17.

## Out of scope

- Any new restriction on what a run can reach. Each comes back as its own decision, with its own ADR.
- Automation for Trigger skills, such as tracking a run's steps, skipping a step and retrying from one: the next
  phase. Each agent button already runs one Trigger skill that carries its old Playbook's steps
  (`trigger-skills-replace-playbooks`).
- Masking screenshots, page content in the Browser panel, binary files and data at rest.
- Removing the `prod_write` and `crucial` Approval kinds and `sessions.trusted_clis` from the store.
