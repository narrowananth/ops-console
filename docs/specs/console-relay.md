# Console relay

**Status:** shipped
**Design:** the Claude account hub section of the Accounts page in `design/ops-console.html`, with a three-way choice in
place of the CLIProxy switch, and the relay's status and fallback notice under it.

## Problem

With CLIProxy the operator runs five or more Claude accounts and integrations never sign out. With the console's own
accounts they do: each run worked in its account's own Claude Code folder, and Claude Code keeps every MCP sign-in in the
Keychain item of that folder, so switching account, or adding one, meant signing in to Slack, Notion and the rest again.
CLIProxy avoids it by lending one folder to every run and picking the account per request. The operator wants that
natively, with no extra program, and runs must never fail because of it.

## Behavior

1. The Claude account hub offers three choices on the Accounts page: Console relay (the default), CLIProxy, and
   Per-account folders. With CLIProxy, runs go through a CLIProxy server on this Mac. With Per-account folders, each run
   works in its Claude account's own folder.
2. With the Console relay every run works in one Claude Code home in the data folder, as with CLIProxy. MCP Servers
   register, read and sign in there, so an integration signed in once, Slack and New Relic included, serves every Claude
   account, one added later and a switch mid-run alike, and stays signed in until the operator disconnects it. Sign in
   for the other accounts does not show in this mode.
3. The home holds every MCP server whichever hub is picked: adding, replacing or removing a server under CLIProxy or
   Per-account folders does the same in the home. At start, on a change of hub, when an account is ready, and on a
   Connector's Connect or a server's Reconnect, the home and every account get each server another of them registers under
   a name they lack, nothing overwritten. A server the operator removed is not copied, nor one run through the launcher
   whose Keychain item went with it; a removed server only the home still holds leaves it. A server some folders reach
   through its Hosted bridge and others directly at the same address gets the bridge everywhere while the console holds
   its sign-in, and its address otherwise. A change of hub reads the folder runs now use at once and checks its sign-ins
   again. The first time the relay is used, the home also gets every account's transcripts. No Keychain item is copied:
   each integration signs in once in the home.
4. Each run reaches the relay, on `127.0.0.1`, as its Anthropic API, with a key made for its Session. The key lives in
   memory and is refused once the run ends. The relay takes `/v1/messages`, `/v1/messages/count_tokens` and `/v1/models` and refuses every other path,
   any other key, and a request over 64 MB.
5. The relay sends each request to Anthropic with the OAuth token of the Claude account the switching rules hold at that
   moment (held pick, Auto-switch, Smart usage, threshold), read from that account's own Claude Code item and held in
   memory. A token near its end is refreshed by Claude Code itself, through a usage read under the account's folder; a 401
   gets one such refresh and one more try. Answers stream back as they come.
6. A 429 that says the account's usage limit is reached marks the account limited and sends the same request on the
   next account with room, each account tried once. Anthropic's unified rate-limit headers update each account's usage
   live. A run counts for the account that served most of its requests.
7. When Anthropic refuses an account through the relay (a 401 or 403 after a fresh token, or a 400 about
   authentication, OAuth or a beta), or the account's Claude sign-in cannot be read, the relay skips that account for an
   hour, or until Try relay again, and sends the same request on the next signed-in, enabled account, best ranked first.
   The run stays in the home, so its integrations stay signed in. The active account does not change and is not signed
   out. The daemon log records it with no token.
7a. Only when Anthropic refuses every signed-in, enabled account does the relay stop serving: the run that met it starts
   again in its account's own folder and the Session says once: "No Claude account works through the Console relay now
   (last: <account>: <reason>). Using that account's own folder until the relay is tried again; integrations there need
   their own sign-in." Runs use their accounts' folders until Try relay again or the first skip ends.
8. A conversation moves to the folder its run works in from its newest copy, in the home, the account's folder or the
   folder of the account the Session last ran on, so resume and fork find it in either mode.
9. At start, with the relay chosen and an account active, the relay lists Anthropic's models once through its own path,
   which spends no quota. The Accounts page reads "Relay: working", or "Relay: skipping an account (reason)" with the
   skip of Behavior 7. Each skipped account shows a notice, "Console relay skips <account> until <time>: <reason>. Its
   requests go to your other accounts, and integrations stay signed in.", with Try relay again, which clears every skip
   and checks again. With every account refused (Behavior 7a), one alert says so instead.
10. Through the relay, the New Relic logs Connector reads its sign-in from the home's item.

## Settled

- **Default**: Console relay. It needs the daemon's relay configuration; without it, runs use each account's folder.
- **Terms risk**: the relay reads each account's Claude sign-in and sends requests with it, which Anthropic's Claude Code legal page says developers may not do ("may not collect, store, or intermediate Claude.ai credentials"). The operator chose the relay as the default, the way CLIProxy works, and accepts that risk. `TERMS.md` tells users; Per-account folders avoid it.
- **Cool-off**: a refused account is skipped for one hour, or until Try relay again; in memory, so a restart tries it
  again.
- **Refused account**: skipped, as CLIProxy skips an account it cannot use, so the run keeps the home and its
  integrations; the account's own folder is the last resort, with every account refused.
- **Attribution**: per run, to the account that served most of its requests.
- **Self-check**: a model list, once at start and on Try relay again.

## Not required

- **Per-request usage split**: a run whose requests went to two accounts counts for one.
- **Carrying MCP sign-ins over**: the home's integrations are signed in once there; the accounts' own folders keep
  theirs for Per-account folders.
- **A fallback that lasts across restarts**: the relay is tried again after one.

## Safety

The relay changes nothing in the agent's tools or Access modes. The relay key reaches the run's environment, so a run's
commands can read it; it reaches only the relay on this Mac and is refused once the run ends. No account's OAuth token
reaches a run, a log, a response or the browser: the relay reads it from the account's own Claude Code item when it
sends a request, holds it in memory, and never writes the item. The relay listens on `127.0.0.1` only, compares keys in
constant time, caps a request at 64 MB and forwards three paths alone.

## Database

```sql
-- No table changes. One settings key, `account_hub`: { "mode": "relay" | "folders" }.
```

## API

### `GET /relay`

`{ "data": { "mode": "relay" | "cliproxy" | "folders", "check": { "status": "working" | "fell_back" | "unchecked",
"detail": string | null, "at": string | null }, "fallbacks": [{ "account_id", "label", "reason", "until" }] } }`

### `POST /relay/retry`

Try relay again: clears every fallback, runs the self-check, and answers as `GET /relay`.

## UI

Accounts page, Claude account hub: the choice "How runs sign in" (Console relay, CLIProxy, Per-account folders), the
relay's status line, one notice per skipped account with Try relay again, and one alert when every account is refused.
The CLIProxy rows stay as they were.

## Rejected

- **CLIProxy as the only way to share a folder**: another program to install and keep running, and it hides which
  account served a run from the console's usage and switching.
- **Copying MCP sign-ins between Claude Code's items**: the console never writes those items (ADR 0004), and rotating
  refresh tokens break copies.
- **Failing the run when the relay is refused**: the relay is new and unverified against Anthropic; a run must still
  work.
- **Moving a run to its account's own folder when that one account is refused**: the run lost the home's integration
  sign-ins while other accounts could serve it; CLIProxy moves on to the next account instead.

## Glossary

- **Console relay**, **Claude Code home**: added. **Claude account hub**: now three choices.

## ADR

- **0005**: the Console relay and the home; CLIProxy as the only way joins Considered Options.
- **0004**: the relay reads each account's own item for its Claude sign-in, and its keys live in memory only.

## Seams

- **Backend + SQLite, over HTTP, with a fake Anthropic and the fake SDK calling the relay** (`console-relay`): 2 to 10.
- **Browser** (Playwright, answered by the test): 1, 9, UI.

## Out of scope

- A per-request split of a run's usage between accounts.
