# Cursor as an agent

**Status:** shipped
**Design:** a Cursor card in Add an account and a Cursor group of accounts, as Codex's in
`design/ops-console-sidebar.html`.

## Problem

The operator works in Cursor too and wants its subscription to carry Sessions like the six agents already do, and to
take a Session over when another agent runs out of tokens. Cursor's CLI, `cursor-agent`, runs headless and speaks the
Agent Client Protocol (ACP): JSON-RPC 2.0 over stdio. Cursor is now sold as Grok Build and documents a newer `grok` CLI;
`cursor-agent` still ships and is supported, and the operator chose it.

## Behavior

1. (P1) Cursor is the seventh agent: its card in Add an account signs an account in, its group lists its accounts with
   the same row actions as the others, and its models are in the picker once an account is signed in.
2. (P1) The console runs `cursor-agent` from the login PATH. When it is missing, a sign-in answers 409 `tool_missing`;
   the sign-in dialog offers Install, which runs `brew install --cask cursor-cli`, and starts the sign-in once it is in.
   Nothing installs without that click.
3. (P1) Each Cursor account has its own folder as `HOME`, with `AGENT_CLI_CREDENTIAL_STORE=file`, so accounts do not
   share a sign-in and none is written to the Keychain. Browser sign-in runs `cursor-agent login`; link sign-in runs it
   with `NO_OPEN_BROWSER=1` and shows the address it prints. The account is checked with `cursor-agent status`, which
   names its email. Sign out runs `cursor-agent logout`.
4. (P1) A run is `cursor-agent acp` in the account's `HOME`: `initialize`, then `session/load` for the Session's Cursor
   session or `session/new`, each with the run's working folder and MCP servers (the Console tools bridge and the
   Session's integrations), then `session/prompt`. `session/update` streams text, thinking, tool calls and plans as the
   run's parts and steps.
5. (P1) `session/request_permission` asks as Codex's Approvals do, by Access mode; Full access allows at once. The
   console offers no file system or terminal of its own: Cursor uses its own tools.
6. (P1) A run that Cursor stops for a usage limit ends rate limited, and switching moves it as any agent's (Auto-switch,
   then another agent: `docs/specs/cross-agent-sessions.md`).
7. (P1) A Session keeps its Cursor session in `sessions.cursor_session_id`. Cursor replays a session with no times, so
   the console keeps each Cursor turn as its run ends (`cursor_turns`) and shows them with the other stores' in time
   order. A move to or from Cursor opens the next run with a handoff, as Codex's.
8. (P2) Edit, delete and fork are refused in a Session that has run on Cursor and on another agent, as for Codex.
9. (P1) While Use CLIProxy is on, Cursor is paused like DeepSeek: CLIProxy has no Cursor sign-in.

## Settled

- **Stores**: each agent family keeps its own conversation: Claude Code's transcript (Claude Code and the harness
  agents), Codex's thread and Cursor's session. A move between families hands over the turns the new family has not
  seen.
- **Model ids**: Cursor's ids carry `cursor-` in the console (`cursor-auto`); the run names the id without it.

## Not required

- **Usage windows for Cursor**: the CLI names none; Cursor rows show no usage bars.
- **Warm start and rewind on Cursor**: as Codex.
- **The `grok` CLI**: Cursor's successor; a later agent if the operator wants it.

## Database

- `sessions.cursor_session_id` (text, null).
- `cursor_turns` (id, session_id → sessions on delete cascade, role `user`/`agent`, parts JSON, created_at): the turns
  the console showed of each Cursor run.

## Seams

- `CursorDriver` on a stdio JSON-RPC client shared with Codex's app-server.
- `CURSOR_SIGN_IN` in `AgentSignIns`, given the account's folder.
- `LocalToolsService` installs `cursor-agent` (`cursor-cli` cask).
