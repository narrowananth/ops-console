# Agents without a host protocol run on the Claude Code harness

An agent whose maker ships a CLI with a protocol a host can drive runs through it: Claude Code through the Claude Agent
SDK, Codex through its app-server ([ADR 0011](0011-codex-through-its-app-server.md)). Grok, DeepSeek, Google Gemini
and Antigravity are reached through Claude Code instead: the run is Claude Code in the Claude Code home, and the
Console relay sends that run's requests to the agent's provider with the account's own sign-in, translated from
Anthropic's Messages API as CLIProxyAPI (MIT) translates them: OpenAI-compatible chat for DeepSeek, OpenAI's Responses
API on the Grok CLI's chat proxy for Grok, Google's Cloud Code API for Gemini and Antigravity. The relay knows the run's agent and account from the run's key, not from the
model's name. While Use CLIProxy is on, the same Claude Code run sends its requests to CLIProxy instead, which picks the
agent's account by the model's name and translates the same way; DeepSeek, which CLIProxy has no sign-in for, pauses
(`docs/specs/cliproxy-every-agent.md`).

## Consequences

These agents get every integration, the console's own tools, skills, Approvals, transcripts and run recovery from the
one harness, and one integration sign-in serves them all. Their tokens stay in the Keychain and the daemon's memory.
Auto-switch counts their accounts with every other agent's.

The translation loses detail where the providers differ (thinking blocks, tool-name lengths, cache hints), and Claude
Code's prompts are written for Claude models, so these models may follow them less closely than their own CLIs would.
Usage limits read from what each provider answers; a provider that names no window shows none.

## Considered Options

- **Gemini CLI through its Agent Client Protocol**: native for Gemini, but it reads its sign-in from a file in its
  home, so the console would write Google tokens to disk, and it would be a third host protocol to maintain. Kept as a
  later option.
- **No runs for agents without a CLI**: sign-in only, as before; the operator wants every signed-in agent to run.
