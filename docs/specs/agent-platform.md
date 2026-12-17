# Agent platform

**Status:** shipped
**Design:** Settings › Accounts and the sidebar's usage card in `design/ops-console-sidebar.html`, renamed Agent accounts
and grouped by agent; the design shows Claude only, and this spec adds a Codex group of the same rows.

## Problem

Ops Console is built around one agent. Every run is Claude Code, every account is a Claude account, and the screens say
Claude where they mean the agent. The operator also pays for ChatGPT plans that include Codex and wants Sessions to run
on Codex the way they run on Claude: picked by model, on the operator's own accounts, with the same switching, usage,
Approvals, integrations and pull requests. Each agent should run through its own SDK or CLI, so it behaves as its maker
ships it, and the console should be able to add a third agent later without another rewrite.

## Behavior

Phase 1 (P1) is the agent interface with Claude behind it and the screens made agent-neutral; nothing changes for a
Claude run. Phase 2 (P2) adds Codex.

1. (P1) A run goes through the Agent driver of its Session's agent. The Claude driver is today's Claude Agent SDK code;
   every Claude behaviour (Approvals, Action Log, subagents, warm start, edit with file rewind, resume, retries, the
   watchdog, the Console relay, CLIProxy) works as before.
2. (P1) Settings › Accounts is Agent accounts: one group per agent (Claude, then Codex), each with its accounts, its Add
   buttons and its own Use, Auto-switch, threshold and Smart usage. The CLIProxy rows sit in the Claude group, since
   CLIProxy serves Claude runs only. An agent with no account shows its empty state and its Add button.
3. (P1) The sidebar's usage card is Agent accounts: its popover lists each agent that has an account, with that
   agent's active account first and its 5-hour and weekly bars, and Refresh all. The card's line names the active
   account of the open Session's agent.
4. (P1) Product text names an agent only where the text is about that agent; elsewhere it says "the agent". "Claude
   account hub", "Claude Code accounts", "Every Claude account uses this sign-in" and the like become agent-neutral or
   move into the Claude group.
5. (P1) The model picker groups models by agent and lists an agent's models only once one of its accounts is signed
   in; Claude's are listed as today.
6. (P1) A Session's agent is fixed once it has run: its model picker then lists only that agent's models. Before its
   first run any model may be picked. Another agent means a new Session.
7. (P2) The Codex card in Add an account signs a ChatGPT account in with the console's own sign-in
   (`docs/specs/provider-sign-ins.md`): in this browser, or with a device code from any device. Its tokens stay in the
   Keychain.
8. (P2) A Codex run is the Codex CLI's app-server, started by the console and signed in with the account's tokens, with
   one thread per Session.
   Text streams as it is written, each command, file change and tool call is a step, and Stop interrupts the turn.
9. (P2) Access modes map onto Codex: Supervised asks before every command and file change; Accept edits asks before
   commands only; Auto asks only for what leaves the sandbox; Full asks nothing and runs without the sandbox. Each ask is
   an Approval, as for Claude, and the Action Log records each command, file change and tool call.
10. (P2) Every MCP server a Claude run of the same kind would get is handed to the Codex app-server for the run, so a
    Codex run reaches the same integrations. Servers the console signs in to itself (Hosted bridge, Google bridge) work
    at once; a server that signs in through the agent's own OAuth does not yet (Not required).
11. (P2) The console's own tools (open_pull_request, spawn_sessions, run_integration, the browser and process tools, the
    Setup tools and the pull request Round tools) reach a Codex run through the Console tools bridge, a stdio MCP server
    the daemon serves for that run only.
12. (P2) Skills, the console's lines and a Trigger skill reach a Codex run as Codex reads them: skill folders on the
    run's skill path and the console's lines as developer instructions. A Trigger run sees only its skills, as on
    Claude.
13. (P2) A Codex account's 5-hour and weekly usage comes from the Codex CLI (its rate limits per account), read on the
    same timer as Claude's and updated by each run. Switching rules work per agent: a limit moves a Codex run to the
    next ChatGPT account with room, and with none it waits for the earliest reset (Resume at reset).
14. (P2) A Codex Session's page reads its thread from the Codex CLI: messages, reasoning summaries, steps. Resume and
    the restart carry-on continue the same thread. A Session whose run moves to another ChatGPT account continues its
    thread there.
15. (P2) Codex Sessions offer neither edit nor delete of a sent message, nor the warm start: the composer and message
    menus leave them out for a Codex Session.
16. (P2) Usage counts a Codex run's tokens for its ChatGPT account under Codex on the Usage page and in Insights, with
    estimated cost "—".
17. (P1, P2) Nothing changes for an operator with Claude accounts only, apart from wording: runs, Approvals, usage and
    pull requests read as before.

## Settled

- **Agent**: Claude Code or Codex. A Session's model names its agent; each agent has an Agent driver.
- **Agent driver**: the one seam between the console and an agent. It starts and resumes a run, streams Agent events
  (session, text, message, tool start and end, approval asked, subagent, retry, limit, background tasks, result), takes
  Stop, Approval answers and the operator's answers, reads and cuts the transcript, reads an account's usage, signs an
  account in, and hands the agent the run's MCP servers. It declares what it supports (warm start, file rewind,
  resume at an entry, subagents, in-process tools, skill plugins, per-run MCP scope); the console offers a feature only
  where the Session's driver supports it.
- **Claude driver**: the current runtime code behind the interface: `buildOptions`, the hooks, `canUseTool`, the SDK
  message mapping. The Console relay and CLIProxy stay Claude's.
- **Codex driver**: `codex app-server` over stdio, JSON-RPC, one process per running Session, with `CODEX_HOME` set to
  the account's folder. The Codex CLI is a pinned dependency of the daemon (`@openai/codex`), so nothing is installed
  separately. Its protocol is marked experimental: the driver pins the CLI version and a test drives the real protocol
  shapes from the generated bindings.
- **Access modes on Codex**: Supervised: approval policy `untrusted`, sandbox `workspace-write`. Accept edits: file
  changes accepted at once, commands asked. Auto: `on-request`, `workspace-write`. Full: `never`,
  `danger-full-access`.
- **Console tools bridge**: a stdio MCP server the daemon launches per run (as the Hosted bridge is launched), proving
  itself with a per-run key; the Claude driver keeps its in-process server.
- **Agent fixed per Session**: set at the first run, stored on the Session.
- **Sign-in**: Claude Code's own CLI for Claude accounts; the console's own sign-in for ChatGPT accounts, ported from
  CLIProxy (`docs/specs/provider-sign-ins.md`). The Codex driver hands the tokens to the app-server
  (`account/login/start` with ChatGPT tokens) and answers its refresh requests from the Keychain.
- **Usage read**: Codex's `account/rateLimits/read`, primary window as 5-hour, secondary as weekly; updated from
  `account/rateLimits/updated` during a run.
- **Codex home**: one shared Codex folder (`codex-home`) holds every Codex thread; the account only lends its tokens,
  so a thread carries on whichever ChatGPT account runs it, and the app-server keeps no credentials on disk.
- **Models**: from the Codex CLI's own model list for the account's plan (`model/list`), falling back to its bundled
  catalog.
- **Data**: the accounts table gains an `agent` column (`claude` or `codex`); the API's account type is Agent account.
  The table keeps its name.
- **Phasing**: P1 lands first and alone; P2 builds on it. The uncommitted `chatgpt-accounts` work is kept on its branch
  and reused in P2 for per-agent accounts, switching, the models endpoint and the Codex group's screens. Its relay
  translation, the CLIProxy-ported sign-in and ADR 0011's draft are dropped.

## Settled later

- **One active account across agents**: one account is ACTIVE at a time, whatever its agent; the others read Signed
  in. A new Session starts on the active account's agent, with that agent's default model. Auto-switch and Smart usage
  pick the next active account among every enabled, signed-in account of an agent with a driver, so the next new
  Session may start on another agent. A running Session moves only between its own agent's accounts at a limit, since
  a conversation cannot carry to another agent. Use makes any such account the active one.
- **Integrations for every agent**: an integration signed in once serves every agent. The console's own tools reach
  agents without in-process tools through the Console tools bridge, and an MCP server that signs in through Claude
  Code's own OAuth is reached by other agents through the console's own sign-in for it (the Hosted bridge) wherever the
  server lets the console register.
- **Harness agents** ([ADR 0012](../adr/0012-harness-agents-through-the-relay.md)): an agent with no CLI the console can
  drive runs on Claude Code: Google Gemini, Grok, DeepSeek and Antigravity, each through its own route.
  - *How it runs*: each attempt is a Claude Code run as the Claude driver starts it, in the Claude Code home, with the
    Session's model as its model and Claude Code's Opus, Sonnet, Haiku and small-model aliases set to the agent's
    models. Its relay key is bound to the Session's agent and the account the run starts on, so the Console relay sends
    every request to the agent's provider, translated from Anthropic's Messages API (CLIProxyAPI's translator, ported),
    and the answer streams back as Anthropic's. No request goes to Anthropic, whatever hub Claude runs use.
  - *Accounts*: the request goes on the account the run started on. A 429 marks that account limited until its
    Retry-After (a minute without one): the request moves to the agent's next account with room, switching skips the
    limited one until then, and Auto-switch moves the active account off it. A refused key or sign-in (401, 403, and
    DeepSeek's 402) is skipped as a refused Claude account is; a Google 401 first refreshes the sign-in once and tries
    the account again. With no account left the relay answers as Anthropic does for a used-up or refused account,
    and the run ends as a usage limit or a failed sign-in. The run's usage counts for the account that served most of
    its requests.
  - *Supports*: every integration, the console's own in-process tools, skills, Approvals, the Action Log, subagents,
    transcripts, resume, edit and delete with file rewind, and the Claude Code title. Its runs are counted in tokens at
    no cost; a cost that names one reads "—".
  - *Models*: from the provider's own list for the agent's run account (`GET /models` at DeepSeek and at xAI, Code
    Assist's `retrieveUserQuota` for Gemini, Cloud Code's `fetchAvailableModels` for Antigravity), kept ten minutes,
    with the console's list when that fails. DeepSeek's models take low, medium and high; the effort sets
    nothing on DeepSeek, whose Reasoner always reasons and Chat never does.
  - *Grok*: a Grok account's xAI sign-in (OAuth, refreshed as every console sign-in is) goes where CLIProxy sends a
    signed-in Grok account: the Grok CLI's chat proxy (`cli-chat-proxy.grok.com/v1`), `POST /responses` with the Grok
    CLI's identity headers, OpenAI's Responses API streamed and nothing stored. Claude's thinking budget or effort
    becomes the model's nearest reasoning effort (Grok 4.7 and 4.6 take low to extra high; Grok Build takes none).
    Thinking streams back as thinking blocks; earlier turns' thinking is not sent back. A 429 limits the account until
    its Retry-After, or a day when xAI says its included free usage is spent; a 401 or 403 is a refused sign-in. The
    chat proxy's `/models` lists the models, image and video models left out. xAI names no usage window.
  - *Gemini*: a Gemini account's Google sign-in goes where Gemini CLI sends it: Code Assist
    (`cloudcode-pa.googleapis.com`), `POST v1internal:streamGenerateContent?alt=sse` with Gemini CLI's User-Agent and
    `{ model, project, user_prompt_id, request }`. The project is the one `loadCodeAssist` names for the account; an
    account with no tier is onboarded to its default tier first, as Gemini CLI's set-up does, and the project is kept an
    hour. The request is Google's generateContent (CLIProxy's Gemini translator, ported): tool calls and results as
    function calls and responses, each replayed call with the thought signature Google's validator accepts, and Claude's
    thinking as the model's thinking level (Gemini 3) or budget (Gemini 2.5). Models are those the account's quota
    names, image, embedding and live models left out.
  - *Antigravity*: an Antigravity account's Google sign-in, with the project its sign-in found, goes where CLIProxy
    sends one: Cloud Code's daily endpoint (`daily-cloudcode-pa.googleapis.com`), the same streamed call with
    Antigravity's User-Agent and envelope (`{ project, requestId, request, model, userAgent, requestType }`). The
    console names each Antigravity model with `antigravity-` before Google's id (`antigravity-claude-opus-5-5-high`),
    so no id is both Antigravity's and another agent's and its Claude models are never priced as Anthropic's; the
    prefix comes off before the call. A tool named as one of Antigravity's own (`read_file`, `write_file`,
    `execute_code`) goes as `external_<name>` and comes back under its own name.
  - *Google limits and sign-ins*: a 429 or `RESOURCE_EXHAUSTED` limits the account until the longest wait Google names
    (its RetryInfo delay, its quota reset, a wait in the message, or Retry-After); a 401 refreshes the token once, and a
    second 401 or a 403 is a refused sign-in. Cloud Code names no usage window.
  - *Adding one*: a route (`HarnessRoute`: `messages`, `countTokens`, `models`, `smallModel`) in `HarnessRoutes` and the
    agent in `HARNESS_AGENTS`; the driver, models endpoint, relay path and switching come with them.

## Not required

- **File rewind on Codex**: edit and delete of a sent message are not offered for Codex Sessions.
- **Warm start on Codex**: a Codex run starts its app-server when the message is sent.
- **Moving a Session between agents**: a Session keeps its agent.
- **Cost for Codex runs**: tokens only. A cost that names its run, model or account reads "—" for Codex; totals
  that carry no model (Insights cost per run, the Usage day totals) add Codex runs in at nothing.
- **Warm start for harness agents**: a harness run starts Claude Code when the message is sent.
- **Images and files on DeepSeek**: DeepSeek reads text only; an image or file reaches it as a note saying it was left
  out.
- **Usage bars and Resume at reset for harness agents**: DeepSeek, xAI and Cloud Code name no usage window, so their
  accounts show none, and a run that every account's limit stopped ends there.
- **Grok's web search, image models and reasoning replay**: a Grok run gets functions only (Claude Code's server tools
  stay behind), image and video models are not offered, and encrypted reasoning is not replayed between turns.
- **Google's search grounding, image models and thought replay**: a Gemini or Antigravity run gets functions only,
  image models are not offered, and earlier turns' thinking is not sent back; a replayed call carries the signature
  Google's validator accepts in place of the one Google gave.
- **Gemini on an individual Google account**: Google no longer serves Gemini CLI's client to individual Code Assist
  accounts (it answers 403 and points to Antigravity); such a Gemini run ends at once with Google's words. A Workspace
  or paid Code Assist account is not affected.
- **Harness runs without the Console relay**: a harness run fails at once when the relay is not listening.
- **CLIProxy for Codex**: CLIProxy serves Claude runs only.
- **Unmasked secrets in console tool answers on Codex**: a Codex run reaches the console's own tools through the Console
  tools bridge, whose answers pass the daemon's secret masking; a stored secret in a tool's answer reads masked there,
  where a Claude run's in-process tool sees it.
- **MCP servers only Claude Code can sign in to**: a server that signs in only through Claude Code's own OAuth, with no
  sign-in of the console's, stays Claude Code's.
- **Moving a Codex run to another ChatGPT account at a limit, and a timed usage read**: a Codex run that meets a usage
  limit or a refused sign-in ends there; the account's usage bars update from each run's rate limits.
- **"Sign in for Codex" on MCP server rows**: a server that signs in through the agent's own OAuth works for Claude Code
  only until that row lands.
- **A Trigger run on Codex sees only its skills**: Codex reads every skill on its path.

## Safety

P1: no change. P2: a Codex run has the reach a Claude run has in the same Access mode: same integrations and Approvals,
and none of the console's own tools until the Console tools bridge lands; Full runs without Codex's sandbox, as Full runs Claude without asking. ChatGPT tokens
live in the Keychain and reach only the app-server, in memory; MCP header secrets reach it through its environment,
never its arguments.

## Database

```sql
-- P1
ALTER TABLE `claude_accounts` ADD `agent` text DEFAULT 'claude' NOT NULL
  CONSTRAINT "claude_accounts_agent" CHECK("agent" IN ('claude', 'codex'));
CREATE INDEX `claude_accounts_agent_idx` ON `claude_accounts` (`agent`, `position`);
ALTER TABLE `removed_claude_accounts` ADD `agent` text DEFAULT 'claude' NOT NULL;
-- The agent a Session runs on, fixed at its first run; null before it.
ALTER TABLE `sessions` ADD `agent` text;
```

Existing accounts are Claude's. Existing Sessions that have run get `claude`. Settings keys `codex_accounts` and
`codex_account_hold` (P2) mirror `agent_accounts` and `agent_account_hold`.

## API

### Common

The account object is Agent account: today's fields plus `agent: "claude" | "codex"` and `sign_in_code: string | null`
(a device code waiting). The list's `meta` gains `active_by_agent` and `smart_pick_by_agent`, keyed by agent.

### `POST /agent-accounts`

Body `{ "agent": "claude" | "codex" }`, `claude` when absent.

### `GET /agent-accounts/models`

`{ "data": [{ "id", "agent", "name", "efforts" }] }`: each agent's models, for agents with a signed-in account.

### `GET /sessions/:id`

Gains `agent` (null before the first run) and `supports: { edit: boolean, warm: boolean }`.

## UI

Settings › Accounts becomes Agent accounts, grouped by agent with the same row as today. It opens with Add an account: a
grid with one card per agent the console runs (its mark, its name, and its sign-in methods, such as "Browser sign-in ·
Sign-in link" for Claude Code), as CLIProxy's sign-in page lays out providers. Clicking a card opens its sign-in options
(for Claude Code: Sign in in this browser, Get a sign-in link), and picking one starts that sign-in; the card reads
"Awaiting authorization" while it waits. The two Add buttons of the account list go. The sidebar usage card's popover
lists each agent's signed-in accounts under the agent's name. CLIProxy sits at the top of the Accounts tab; one Account
switching section follows the groups; every agent's row has Sign in again, Sign out, Use, Refresh, the enable switch and
Remove. Session defaults read Agent, Model, Effort, Access. Display, Notifications and On this machine live in a General
tab. The composer's model picker has a rail of the agents that can run Sessions, the chosen agent's models with search,
and only the efforts the chosen model takes; for a Session that has run it lists only its agent's models. Codex Session
messages have no Edit or Delete. Every screen loses Claude-only wording outside the Claude group.

## Rejected

- **Translating Claude Code's requests to ChatGPT's Codex backend in the relay**: one agent, lossy, and it posed as the
  Codex CLI against a backend that is not a public API.
- **The Codex TypeScript SDK**: one `codex exec` per turn with no Approvals, no streamed text and no usage limits.
- **app-server dynamic tools for the console's tools**: Codex-only and experimental; the bridge serves any agent.
- **Switching a Session to another agent**: transcripts do not carry between agents.
- **Console-side file snapshots for rewind**: more work and disk for one feature.

## Glossary

- **Agent**: Claude Code or Codex; a Session's model names it. Replaces the use of "Claude" for the agent.
- **Agent driver**: what runs one agent for the console (Settled).
- **Agent account**: an account an agent runs on: a Claude account for Claude Code, a ChatGPT account for Codex.
- **ChatGPT account**: an Agent account for Codex, signed in by the Codex CLI in its own folder.
- **Console tools bridge**: the stdio MCP server that carries the console's own tools to an agent without in-process
  tools.
- **Claude account hub**: retired as a heading; CLIProxy is part of the Claude group.
- **Harness agent**: an agent run on Claude Code with the Console relay sending its requests to the agent's provider
  (Settled later).

## ADR

- **0005, rewritten**: each agent is reached through its own SDK or CLI behind an Agent driver; Claude Code stays the
  integration layer for Claude runs, and MCP servers are registered in every agent's folders. "Claude Code is the only
  agent" joins Considered Options with why it lost.
- **0011, new: Codex through its app-server**: the experimental app-server over the stable SDK, for Approvals, streaming
  and usage, at the cost of a protocol that may change between Codex releases, held down by a pinned CLI.

## Seams

- **Agent driver contract** (unit, one suite run against the Claude driver over the fake SDK and against the Codex
  driver over a fake app-server speaking the generated protocol): 1, 8, 9, 14, 15.
- **Backend + SQLite over HTTP** (fake SDK, fake app-server, fake `codex` CLI for sign-in): 6, 7, 10, 11, 12, 13, 16,
  17.
- **Browser** (Playwright, answered by the test): 2, 3, 4, 5, 15, UI.
- **Live check** with a real ChatGPT account and the real Codex CLI, by the operator: 7, 8, 9, 13.

## Out of scope

- Gemini CLI as a host: Gemini runs on the Claude Code harness (ADR 0012).
- File rewind and warm start for Codex.
- Prices for GPT models.
