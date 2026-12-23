# Every account serves Claude Code and Codex through the Console relay

An agent whose maker ships a CLI with a protocol a host can drive runs through it: Claude Code through the Claude Agent
SDK, Codex through its app-server ([ADR 0011](0011-codex-through-its-app-server.md)). Grok, DeepSeek, Google Gemini
and Antigravity have no such CLI and run on a harness: Claude Code or Codex, the two programs the console can point at
another endpoint. Each Session has a Harness, the program its runs go through, and any Agent account serves either
one: the run's model requests go to the Console relay, which sends each on an account of the Session's agent, with
that account's own sign-in, and translates between the program's API and the provider's.

The relay has two doors. Claude Code reaches the Messages door (`/v1/messages`, Anthropic's Messages API); Codex
reaches the Responses door (`/v1/responses`, OpenAI's Responses API). Anthropic's Messages API is the relay's own
shape: each route takes a Messages request and gives Anthropic's streamed events, translated as CLIProxyAPI (MIT)
translates them: OpenAI-compatible chat for DeepSeek, OpenAI's Responses API on the Grok CLI's chat proxy for Grok and
on ChatGPT's Codex backend for a ChatGPT account, Google's Cloud Code API for Gemini and Antigravity, and Anthropic
itself for a Claude account. A Codex request for any account but a ChatGPT one becomes a Messages request at the door,
goes on the same route, and its answer becomes Responses events; a Codex request for a ChatGPT account goes to the
backend unchanged. The relay knows the run's agent and account from the run's key, not from the model's name.

A Session keeps its harness when it moves to another agent whenever the relay can carry the new agent there, so the
conversation stays in one store and nothing is handed over ([ADR 0014](0014-sessions-move-between-agents.md)). Cursor's
CLI reaches only Cursor's backend, so the Cursor harness carries Cursor alone.

While Use CLIProxy is on, the same runs send their requests to CLIProxy instead, which picks the agent's account by the
model's name and translates the same way; DeepSeek, which CLIProxy has no sign-in for, pauses
([agents and accounts](../specs/agents-and-accounts.md)).

## Consequences

One sign-in serves every program: a Claude subscription runs Codex, a ChatGPT one runs Claude Code, and the Google, xAI
and DeepSeek accounts run both, with no second sign-in. Their tokens stay in the Keychain and the daemon's memory; no
program receives one. Runs on either harness get every integration, the console's own tools, skills, Approvals,
transcripts and run recovery, and one integration sign-in serves them all. Auto-switch counts every account together.

The translation loses detail where the providers differ (thinking blocks, tool-name lengths, cache hints, Codex's
freeform `apply_patch` reaching another model as an ordinary function), and each program's prompts are written for its
maker's models, so another model may follow them less closely than its own CLI would. Usage limits read from what each
provider answers; a provider that names no window shows none. The relay is in the path of every model request: it
listens from the daemon's start, and listens again on the same port if its listener closes.

## Considered Options

- **Gemini CLI through its Agent Client Protocol**: native for Gemini, but it reads its sign-in from a file in its
  home, so the console would write Google tokens to disk, and it would be a third host protocol to maintain. Kept as a
  later option.
- **No runs for agents without a CLI**: sign-in only, as before; the operator wants every signed-in agent to run.
- **Claude Code as the only harness, each agent with an own program on that one only**: the earlier design. A ChatGPT
  account served Codex alone and a Claude account Claude Code alone, so a move between the two always handed the
  conversation over as text. It lost to the operator's goal of any agent on any account with the work carried whole.
- **A translator per pair of program and provider**: one per door and provider would multiply the code; one shape in
  the middle keeps it to a door translator each.
