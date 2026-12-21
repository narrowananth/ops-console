# Cursor through its Agent Client Protocol server

A Session on a Cursor model runs on Cursor's CLI, `cursor-agent`, through its Agent Client Protocol server
(`cursor-agent acp`, JSON-RPC 2.0 over stdio). The console does not ship the CLI: it runs the account's Program, or the one on the operator's
login PATH. On macOS it installs it with Homebrew (`cursor-cli` cask) only when the operator clicks Install; on Linux and
Windows no package manager carries it, so the row says to install it from Cursor's site. Each Cursor account
has its own folder as the CLI's home, with the CLI keeping its sign-in in a file there (`AGENT_CLI_CREDENTIAL_STORE=file`),
so accounts never share a sign-in and none reaches the OS secret store. Each run loads the Session's Cursor session, or
starts one, with the run's folder and MCP servers in the request; permission requests become the console's Approvals in
the Session's Access mode, and streamed updates become steps and text. Cursor replays a session with no times, so the
console keeps each Cursor turn itself as the run ends.

## Consequences

Cursor Sessions get Approvals, streamed text, Stop mid-turn, integrations and the console's own tools from one host
protocol that other agents' CLIs also speak. The protocol is young and Cursor's CLI is unpinned, so a newer CLI may
change it; the driver's tests drive a fake that speaks the same messages, and nothing has run against the real CLI on
this project's machines yet.

Cursor reports no usage windows, so its rows show none, and a usage limit is read from its error's words. Cursor cannot
put the agent's file changes back: no edit or delete of a sent message, and no warm start. Cursor is now sold as Grok
Build, whose `grok` CLI may replace `cursor-agent`.

## Considered Options

- **`cursor-agent -p --output-format stream-json`**: one process per turn with no permission requests, and an event
  format the CLI no longer documents.
- **The `grok` CLI (Grok Build)**: Cursor's successor, with different flags and sign-in; the operator chose the CLI
  that runs Cursor subscriptions as they are.
- **Reading a session back with `session/load` to show its turns**: the replay has no times, so turns could not be placed
  among other agents' in a Session that moved.
