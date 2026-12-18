# CLIProxy for every agent

**Status:** shipped
**Design:** Settings › Accounts in `design/ops-console-sidebar.html`, with every agent's group paused as Claude Code's is.

## Problem

While Use CLIProxy is on, only Claude Code's runs go through CLIProxy. Codex, Gemini, Grok and Antigravity still run on
the console's own accounts, so the page pauses one agent while the others go on spending accounts CLIProxy also holds.
The operator wants CLIProxy to be the one place that picks the account for every agent while it is on.

## Behavior

1. (P1) While Use CLIProxy is on, every agent's card in Add an account and every agent's group of accounts is greyed and
   out of reach, as Claude Code's is today. The banner says CLIProxy manages every agent's accounts.
2. (P1) A Claude Code run goes through CLIProxy as today.
3. (P1) A Gemini, Grok or Antigravity run is Claude Code pointed at CLIProxy's Messages API with CLIProxy's key, its
   model named as CLIProxy names it: the console's `antigravity-` drops off an Antigravity id.
4. (P1) A Codex run is the Codex app-server with CLIProxy as its model provider (`/v1` on CLIProxy's address, Responses
   API), CLIProxy's key passed in the environment, and no ChatGPT sign-in. The Session's model is used as it is.
5. (P1) A DeepSeek run is refused with 409 `invalid_state`: CLIProxy has no DeepSeek sign-in.
6. (P1) The model picker lists the models CLIProxy's accounts serve (`GET /v1/models`), each under the agent whose ids
   it has; Antigravity's by CLIProxy's `owned_by`. An id no agent names, and DeepSeek's, are left out.
7. (P1) The console moves no run between accounts or agents while CLIProxy is on: before a run, on a limit, or on a
   refused key. CLIProxy does that.
8. (P1) Runs keep their conversations in a Claude account's folder, as Claude Code's do through CLIProxy today.

## Not required

- **Usage per agent account through CLIProxy**: runs count under CLIProxy, as Claude Code's do today.
- **DeepSeek through CLIProxy's OpenAI-compatibility providers**: CLIProxy names no provider for it by default.

## API

- `GET /agent-accounts/models` answers CLIProxy's models while CLIProxy is on.
