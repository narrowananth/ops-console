# Codex through its app-server

A Session on a GPT model runs on Codex through the Codex CLI's own app-server (`codex app-server`, JSON-RPC over stdio),
not the Codex TypeScript SDK. The console pins `@openai/codex` and ships it with the daemon. Each run starts the
app-server with one shared Codex home, signs it in with the ChatGPT account's tokens from the Keychain
(`account/login/start`), and answers its refresh requests; the app-server keeps no credentials on disk. The Session's
thread is resumed on each message. The app-server's approval requests become the console's Approvals in the Session's
Access mode, its streamed items become steps and text, and its rate-limit updates become the account's usage.

## Consequences

Codex Sessions get Approvals, streamed text, Stop mid-turn, usage limits and the account's own model list, which the
SDK lacks. The app-server's protocol is marked experimental: the pinned CLI version holds it still, and the driver's tests
drive a fake that speaks the same messages. Moving to a newer Codex means checking the protocol again.

Codex cannot put the agent's file changes back, so a Codex Session offers no edit or delete of a sent message, and no
warm start. MCP servers reach Codex through the run's config, header secrets through the process environment.

## Considered Options

- **The Codex TypeScript SDK**: stable and simple, but one `codex exec` per turn with no Approvals, no streamed text and
  no usage limits.
- **The Codex CLI's own `codex login` per account folder**: Codex would keep the tokens, but each account needs its own
  folder, threads do not move between accounts, and the operator wanted the same sign-in for every agent.
