# Codex through its app-server, its model requests through the Console relay

A Session on the Codex harness runs on the Codex CLI's own app-server (`codex app-server`, JSON-RPC over stdio), not
the Codex TypeScript SDK. The console pins `@openai/codex` and ships it with the daemon. Each run starts the
app-server with one shared Codex home and the Console relay as its model provider: `POST /v1/responses` on the relay,
with the run's relay key in the environment. The app-server holds no account token and makes no sign-in. The relay
sends each request on the account it picks for that request: to ChatGPT's Codex backend for a ChatGPT account, as the
Codex CLI would, and translated to the agent's own API for any other account
([ADR 0012](0012-harness-agents-through-the-relay.md)). The Session's thread is resumed on each message. The
app-server's approval requests become the console's Approvals in the Session's Access mode, its streamed items become
steps and text, and ChatGPT's window headers become the account's usage.

## Consequences

Codex Sessions get Approvals, streamed text, Stop mid-turn, usage limits and the account's own model list, which the
SDK lacks. The relay refreshes every token, one refresh per account at a time, and moves a request a usage limit
refused to the next account with room inside the turn, so the turn is not cut and nothing is sent twice. The same
Codex run can carry a Claude, Gemini, Grok, DeepSeek or Antigravity model on that agent's account.

The app-server's protocol is marked experimental: the pinned CLI version holds it still, and the driver's tests drive
a fake that speaks the same messages and sends its model requests to the provider the console configures. The relay
sends ChatGPT's backend the requests the Codex CLI sends, stripped of the fields the backend refuses as CLIProxy's
Codex executor strips them; a backend change may need the relay changed. Moving to a newer Codex means checking the
protocol again.

The model list and the usage bars of a ChatGPT account are still read by a short-lived app-server signed in with the
account's token in memory; neither sends a model request.

A Codex Session offers edit, delete and Edit from here like any other: the conversation rewinds with the app-server's
`thread/revert`, before the turn holding the prompt, and the files go back from the console's own Turn checkpoints
(ADR 0017), not from Codex. There is no warm start. MCP servers reach Codex through the run's config, header secrets
through the process environment.

An account with a Custom endpoint is one more destination at the same door: its Codex runs' requests go to that endpoint
with its key from the Keychain, in the header the account names, and stay on that account
([ADR 0005](0005-claude-code-is-the-integration-layer.md)).

## Considered Options

- **No edit or delete on Codex**: the earlier design, from when only Claude Code's own file rewind put files back.
  T3 Code rewinds Codex threads with `thread/revert` and restores files from its git checkpoints, so Codex Sessions
  lost nothing a Claude Session has.
- **A separate relay path for Custom endpoints (`/openai/v1`)**: endpoint accounts reached the relay apart from the
  rest while other Codex runs held their own ChatGPT tokens. Once every Codex run goes through the Responses door, one
  path with the endpoint as that account's destination is simpler and leaves nothing outside the relay.

- **The Codex TypeScript SDK**: stable and simple, but one `codex exec` per turn with no Approvals, no streamed text and
  no usage limits.
- **The Codex CLI's own `codex login` per account folder**: Codex would keep the tokens, but each account needs its own
  folder, threads do not move between accounts, and the operator wanted the same sign-in for every agent.
- **Handing the app-server a ChatGPT account's tokens (`account/login/start`) and answering its refresh requests**: the
  earlier design. It lost because the console could not move a limited request to another account inside the turn:
  a limit ended the turn, and the next account re-read the whole thread. It also put a token in a process the console
  does not own, and served only ChatGPT accounts.
