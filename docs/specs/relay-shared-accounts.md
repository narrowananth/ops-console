# One sign-in serves every agent through the Console relay

**Status:** shipped
**Design:** the composer's settings popover in `design/ops-console-sidebar.html` gains a Runs on row under the agent
rail. No new screen.

## Problem

The operator pays for several subscriptions (Claude, ChatGPT, Google, xAI, a DeepSeek key) and wants to use any agent
on any of them, switch accounts and agents in the middle of a Session, and keep the work going with its context and
without spending tokens twice. Today each sign-in serves one program, and a move between programs starts over from a
summary:

1. **Codex runs bypass the Console relay.** The Codex app-server gets a ChatGPT account's tokens and asks the daemon to
   refresh them. A usage limit ends the Codex turn; the run then starts a new turn on the next ChatGPT account, which
   reads the whole thread again.
2. **A sign-in serves one program.** A Claude account serves Claude Code only, a ChatGPT account serves Codex only, and
   the Google, xAI and DeepSeek accounts serve Claude Code only (ADR 0012). The operator cannot run Codex on a Claude
   subscription, or Claude Code on a ChatGPT one, without signing in again somewhere else.
3. **A move between Claude Code and Codex always hands over text.** The handoff keeps the newest 60,000 characters,
   so the first request goes first, and the new agent re-reads the work instead of resuming it
   (`handoff-token-budget` fixes the handoff itself).
4. **A refresh that fails on the network looks like a refused sign-in.** The relay skips the account for an hour, as
   if the provider had refused it.
5. **The relay listens only when Anthropic's upstream is configured**, although harness and Codex runs need it whatever
   the Claude hub is, and nothing brings its listener back if it closes while the daemon runs.

## Behavior

Every agent program the console can point at another endpoint (Claude Code and Codex) gets its model requests through
the Console relay. The relay holds every sign-in, refreshes it, picks the account per request and translates between
the program's API and the provider's.

1. A Codex run is the Codex app-server with the relay as its model provider: `POST /v1/responses` on the relay, with the
   run's relay key in the environment. The app-server is handed no account token and makes no sign-in.
2. On a ChatGPT account the relay forwards the request to ChatGPT's Codex backend as the Codex CLI sends it, with the
   account's token and ChatGPT account id, and streams the answer back unchanged. Before the request the token is
   refreshed when it ends within ten minutes; a 401 refreshes it once and sends the request again.
3. A 429 from ChatGPT marks the account limited until the reset it names and sends the same request on the next ChatGPT
   account with room. The turn goes on. A refused sign-in (401 or 403 after a fresh token) skips the account for the
   cool-off, as a refused Claude account is skipped. With no account left the relay answers with the last limit or
   refusal, so Codex ends the turn as a usage limit or a failed sign-in, and the runtime moves the run as it does today.
4. ChatGPT's `x-codex-primary-*` and `x-codex-secondary-*` headers update the account's 5-hour and weekly bars as each
   answer arrives.
5. One sign-in serves both programs:
   - Claude Code runs a Codex model on a ChatGPT account: the relay's ChatGPT route translates Claude Code's Messages
     request to the Responses API and the answer back (ADR 0012's translator, as for Grok).
   - Codex runs a Claude, Google Gemini, Grok, DeepSeek or Antigravity model on that agent's account: the relay
     translates Codex's Responses request to Anthropic's Messages API, sends it on the agent's route (Anthropic for a
     Claude account, the harness route for the others), and translates the answer back to Responses events.
   Neither program signs in, and no account signs in a second time.
6. A Session has a **Harness**: Claude Code, Codex or Cursor. Its first run takes the harness the operator picked in the
   composer, else its agent's own (Claude Code for Claude Code and the harness agents, Codex for Codex, Cursor for
   Cursor).
7. When a Session moves to another agent (the operator picks that agent's model, or switching moves it at a limit, a
   refused sign-in or before a run), it keeps its harness whenever the relay can carry the new agent on it. The
   conversation stays in the same store: the next run resumes it with no handoff, and the step reads
   `Moved from Codex to Claude Code (on Codex)`. Only a move the harness cannot carry changes the harness and hands
   over.
8. Claude Code and Codex carry every agent but Cursor. Cursor carries Cursor only. With CLIProxy on, both carry the
   agents CLIProxy serves (DeepSeek is refused, as before). With the relay not listening, a harness carries only its own
   agent, and Codex carries a Claude account only while the relay has Anthropic's upstream or the account has a Custom
   endpoint. A run starts on the agent's own harness whenever the kept one cannot carry it now.
8a. An account with a Custom endpoint (`agent-instances`) is that account's destination at either door: its Codex runs'
   requests go to the endpoint's Responses API, its Claude Code runs' to the endpoint's Messages API, and a Codex run of
   a Claude account on an endpoint to its Messages API, translated; each with the endpoint's key from the Keychain in
   the header the account names. Such an account serves only the runs started on it, and the relay moves none of its
   requests to another account. Its key is refused once the endpoint is removed.
9. The composer's settings popover shows Runs on with the harnesses that can carry the Session's agent (Claude Code and
   Codex, or Cursor alone for Cursor). Picking another applies from the next run, refused with 409 `session_busy`
   while a run goes; a harness that cannot carry the agent is refused with 422 `validation_failed`. Changing harness on a Session that has run changes store, so the
   next run opens with a handoff.
10. What a Session offers follows its harness: edit, delete and Edit from here on Claude Code and Codex; the warm start
    for Claude Code with a Claude model; Plan on Codex for every agent, on Claude Code for Claude only; a Steer joins
    the turn on Claude Code and Codex and restarts it on Cursor.
11. A move between accounts in the middle of a turn, on either program, happens inside the relay: the request goes on
    the next account and the turn is not cut, so nothing is sent twice. A move the relay cannot make inside a turn
    (every account of the agent used up) carries on as before, on the same conversation when the harness carries the
    next agent.
12. Usage is counted once. The program reports the run's tokens to the console, which counts them for the account that
    served most of the run's requests. The relay counts no tokens; it records which account served each request and
    the accounts' windows.
13. Reconnect:
    - A token near its end, or refused once, is refreshed by the relay before the request goes, for every account the
      relay serves.
    - A refresh that fails because the provider cannot be reached does not skip the account: the relay uses the token
      it holds while it has not ended, and otherwise answers 503, which Claude Code and Codex retry on their own.
    - A request that cannot reach the provider, the relay or CLIProxy (network down, CLIProxy restarting) fails the
      attempt as a transport error. The runtime retries it on the same conversation after 5 s, 30 s and 2 min, and the
      run carries on once the far end answers.
    - A Codex app-server that exits mid-turn is retried the same way, on the same thread.
14. The relay listens on loopback from the daemon's start, with or without Anthropic's upstream. If its listener closes
    while the daemon runs, it listens again on the same port, so the keys of runs going keep working.
15. Must not regress: a Claude run through the relay, through CLIProxy, and in its account's folder after every account
    was refused; a harness agent's run; a Cursor run; a Codex Session's thread, edit and Steer; a Session that never
    moves.

## Settled

- **Harness**: the agent program a Session's runs go through: Claude Code, Codex or Cursor. Kept on the Session, set at
  its first run. A Session's agent still comes from its model.
- **Carry, then hand over**: a move keeps the harness when the relay can carry the new agent there, since the native
  conversation holds every tool result and thought; a handoff only when it cannot.
- **Relay doors**: the Messages door (`/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`) for Claude Code, and the
  Responses door (`/v1/responses`, `/v1/models`) for Codex. Anthropic's Messages API is the relay's own shape: a Codex
  request for a non-ChatGPT account becomes a Messages request, goes on the same route a Claude Code request would, and
  its answer becomes Responses events.
- **ChatGPT route**: `POST {codex backend}/responses` with `authorization`, `chatgpt-account-id`, `OpenAI-Beta:
  responses=experimental` and `originator: codex_cli_rs`; `store: false`, `stream: true`. The Responses door strips
  the fields the backend refuses (`max_output_tokens`, `previous_response_id`, `prompt_cache_retention`,
  `safety_identifier`), as CLIProxy's Codex executor does.
- **The relay key names the agent**, not the program. A Claude Code run on a ChatGPT account and a Codex run on one hold
  the same kind of key; the door the request comes through says which API to speak back.
- **Network or refusal**: an error thrown before the provider answers (a refused connection, a reset, a timeout) is the
  network; an answer the provider gave (401, 403, a refused refresh token) is a refusal.
- **Same port**: the relay's port stays the one it took at start until the daemon stops.
- **One Codex path**: every Codex run reaches the relay at `/v1/responses`. The separate `/openai/v1` path the Custom
  endpoints first had is gone; the endpoint is that account's destination at the same door.
- **Reads that are not model requests**: the model picker's Codex list and a ChatGPT account's usage bars are still read
  by a short-lived app-server signed in with the account's token in memory. Neither sends a model request.
- **Model and effort on another program**: a Codex run on another agent's model sends the Session's model as it is,
  its effort as Codex's nearest reasoning effort, which the relay turns into a thinking budget; the Codex plan's catalog
  is read only for a Codex model on a ChatGPT account.
- **Guards**: those this feature already has and t3code's provider layer also keeps: the relay key per run, refused
  once the run ends; constant-time key compare; loopback only; 64 MB per request; one refresh per account at a time.
  No new guard.

## Not required

- **Cursor through the relay**: Cursor's CLI talks only to Cursor's backend and keeps its sign-in in its own folder; it
  takes no model endpoint. A move to or from Cursor hands over (`handoff-token-budget`).
- **One Google sign-in for both Gemini and Antigravity**: each product serves its own OAuth client's sign-in and quota,
  so a Google account is added once per product. Each such sign-in then serves Claude Code and Codex alike.
- **Codex's own tools on other providers' models**: Codex's freeform `apply_patch` and web search reach a non-OpenAI model
  as ordinary functions; a model may call them less well than GPT does.
- **Carrying on runs after a daemon restart for every Session**: the relay restarts with the daemon. Runs the restart
  cut carry on as `resume-after-restart` says.
- **Usage bars for an agent on another program**: a Claude account's bars update the same way on either program; a
  provider that names no window shows none, as before.
- **A move of the harness mid-turn**: a harness changes between runs only.

## Safety

No change to what the agent may do. Account tokens stay in the Keychain and the daemon's memory: no run's program
receives one, Codex included, where before the app-server held a ChatGPT token in memory. The short-lived app-server
that reads a ChatGPT account's model list and usage still holds its token in memory for that read. The relay key reaches the run's
environment as before; it reaches only the relay on loopback and is refused once the run ends.

## Database

```sql
-- The agent program a Session's runs go through: 'claude', 'codex' or 'cursor'; null before its first run.
ALTER TABLE `sessions` ADD `harness` text;
-- The program of the Session's last run, so a run on another program hands over what its store has not seen.
ALTER TABLE `sessions` ADD `last_run_harness` text;
```

Existing Sessions that have run get the harness their agent runs on, and their last run's: `codex` for Codex, `cursor`
for Cursor, `claude` for the rest.

## API

### `GET /sessions/:id`

Gains `harness` (the harness of the next run: the stored one while it can carry the agent, else the agent's own) and
`harnesses` (the harnesses that can carry the Session's agent: Claude Code and Codex, or Cursor for Cursor).
`supports` follows the harness.

### `PATCH /sessions/:id`

Takes `harness: "claude" | "codex" | "cursor"`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `session_busy` | a run is going |
| 422 | `validation_failed` | the harness cannot carry the Session's agent now |

A model of another agent keeps the stored harness when it can carry the new agent; otherwise the harness goes back to
that agent's own.

### Console relay `POST /v1/responses`

OpenAI's Responses API, streamed, for a run's Codex app-server. Same key, size cap and refusals as the Messages door.
Errors come back as OpenAI's `{ "error": { "type", "message" } }` with the status the provider gave; a usage limit as
429 with `type: "usage_limit_reached"` and `resets_in_seconds`.

### `GET /relay`

Unchanged shape. `fallbacks` lists refused accounts of every agent.

## UI

- **Composer settings popover**: under the agent rail, Runs on: a segmented choice of Claude Code, Codex and Cursor,
  with those that cannot carry the agent left out. One harness: the row reads its name. A run going: disabled with
  "Applies after this run". The tip names what changes: "Moving between programs hands the conversation over; staying
  keeps it whole."
- **Session page**: the move step names the harness when it is not the agent's own: `Moved from Codex to Claude Code
  (on Codex)`.
- **Settings › Accounts**: the agent groups' note reads "Each sign-in serves every agent program through the Console
  relay." No other change.

## Rejected

- **Each agent on its own program only (the earlier design)**: every move between Claude Code and Codex re-reads a summary, and a
  sign-in serves one program.
- **Handing the app-server a ChatGPT token, refreshed on request (the earlier design)**: the relay cannot move a limited request to
  another account inside the turn, and the token reaches a process the console does not own.
- **Writing one program's conversation into the other's store**: no shared format; each program owns its own.
- **A per-agent setting for the program**: the Session is where the work and its store live; one choice there covers
  every move.

## Glossary

- **Harness**: added (Settled).
- **Console relay**: every agent program the console can point elsewhere goes through it, Codex included; it speaks
  Anthropic's Messages API to Claude Code and OpenAI's Responses API to Codex, and serves every Agent account to both.
- **Harness agent**: an agent with no program of its own, which runs on the Claude Code or Codex harness.
- **ChatGPT account**: its tokens stay in the daemon; the relay sends a Codex run's requests with them.

## ADR

- **0011, rewritten**: Codex still runs through its app-server, but its model requests go through the Console relay as
  a custom model provider; handing the app-server ChatGPT tokens joins Considered Options.
- **0012, rewritten**: harness agents and every other Agent account run on the Claude Code or Codex harness through the
  relay; the relay's two doors and the Messages API as its own shape are the decision.
- **0014**: a move keeps the conversation when the harness carries the new agent; the handoff is for the rest
  (`handoff-token-budget` rewrites its handoff part).

## Seams

- **Unit, translators** (Responses request to Messages, Messages events to Responses events, Messages to the ChatGPT
  route and back): 5.
- **Relay over HTTP** (fake ChatGPT backend, fake Anthropic, a stub Custom endpoint, the fake Keychain; requests sent
  as Claude Code and Codex send them): 1 to 5, 8a, 11, 13, 14.
- **Daemon + SQLite** (fake SDK, fake app-server that calls the relay, a Session moved across agents and harnesses,
  CLIProxy and the relay restarted): 6 to 12, 13, 15.
- **Browser** (Playwright): the Runs on row.

## Out of scope

- Carrying on every cut run after a restart: `resume-after-restart`.
- Custom model endpoints per account: decision pending with the operator (status report, decision 1).
