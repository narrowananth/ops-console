# Agents and accounts

**Status:** current
**Screens:** Settings › Accounts (CLIProxy, Agent accounts, Add an account, Account switching, defaults), the Account settings panel, the Sign in by link dialog, the composer's model picker, the sidebar's account card and its popover

The console runs Sessions on seven agents, each through its own program, on accounts the operator signs in once. Claude
Code and Codex are driven directly; Cursor through its own CLI; Google Gemini, Grok, DeepSeek and Antigravity run on a
Harness. One account is active at a time across the agents, and the switching rules move runs between accounts and
agents when one runs low. Every model request of Claude Code and Codex goes through the Console relay, which holds the
sign-ins, so an integration signed in once serves every account.

## Behavior

### Agents and drivers

1. The agents are Claude Code, Codex, Google Gemini, Grok, DeepSeek, Antigravity and Cursor (`Agent` in
   `shared/src/agents.ts`), listed A to Z by name. A Session's model names its agent; Cursor's ids carry `cursor-` and
   Antigravity's `antigravity-`, which come off before the program sees the id (`MODEL_PREFIX`).
2. Each run goes through the Agent driver of its Session's Harness and agent (`agent/drivers/agent-drivers.ts`). The
   driver runs each attempt, turns the program's events into steps, parts, Approvals and usage, and declares what it
   supports (`SUPPORTS` in `agent-driver.ts`): edit, warm start, Steer (`native` or `restart`), plan mode, goals and
   compact. The console offers a feature only where the Session's driver supports it; a request for one it lacks is
   409 `invalid_state` ("this Session's agent does not support …").
3. Supports by harness (`supportsOf`): Claude Code with a Claude model has everything; Claude Code with a harness agent's
   model has edit, native Steer, goals and compact, and no warm start or plan mode; Codex has edit, native Steer, plan,
   goal controls and compact; Cursor has edit and a Steer that restarts the turn, and no warm start, plan, goals or
   compact.
4. Claude Code runs through the Claude Agent SDK (`claude-driver.ts`). Codex runs on the pinned `@openai/codex`
   app-server over stdio JSON-RPC, one shared Codex home for every thread (ADR 0011). Cursor runs `cursor-agent acp`
   (ADR 0013). A harness agent's run is a Claude Code run, or a Codex run, whose model requests the Console relay sends
   to the agent's provider, translated (ADR 0012).
5. The console's own tools reach Claude Code in process, and reach Codex and Cursor through the Console tools bridge, a
   stdio MCP server the daemon serves for that run only, proving itself with a per-run key.
6. Every MCP server a Claude run of the same kind would get is handed to Codex in the `config` of `thread/start` or
   `thread/resume`, and to Cursor in `session/new` or `session/load`. Both requests go over stdin, so a server's
   variables, headers and URL are never among the agent program's arguments.

### Harness

7. A Session has a Harness: Claude Code, Codex or Cursor (`sessions.harness`, null before the first run). The first run
   takes the one set with `PATCH /sessions/:id` `{ harness }`, else the agent's own: Codex for Codex, Cursor for Cursor,
   Claude Code for the rest. No screen sets it.
8. Claude Code and Codex carry every agent but Cursor; Cursor carries only itself. A kept harness carries another agent
   only while CLIProxy is on (DeepSeek excepted) or the relay listens, and Claude on Codex also needs the relay's
   Anthropic upstream. When the kept harness cannot carry the agent now, the run goes on the agent's own harness.
9. A Session that moves to another agent keeps its harness when it can carry the new agent, so the next run resumes the
   same conversation with no handoff; the step reads `Moved from Codex to Claude Code (on Codex)`. A move the harness
   cannot carry, or a harness the operator changed, opens the next run with a Handoff (ADR 0014).
10. `PATCH /sessions/:id { harness }` applies from the next run: 409 `session_busy` while a run goes, 422
    `validation_failed` when the harness cannot carry the Session's agent now. A model of another agent keeps the stored
    harness when it carries the new agent, else the harness goes back to that agent's own.

### Models

11. `GET /agent-accounts/models` lists the models of each agent with a signed-in account, in agent order: Claude Code's
    from Claude Code's own list beside the console's, Codex's from the app-server's `model/list` for the active ChatGPT
    account's plan, a harness agent's from its provider's list (kept ten minutes, the console's list when the read
    fails). Each model names the efforts it takes (`AGENT_EFFORTS`) and its Model options.
12. While CLIProxy is on, the list is the models CLIProxy's accounts serve (`GET /v1/models` there), each under the agent
    whose ids it has; DeepSeek's and unknown ids are left out.
13. A Custom model an account lists shows under its agent, tagged Custom with the accounts that list it. A Session on
    one runs only on accounts that list it: switching, the relay and the retry after a limit pick among them.
14. A new Session's default model is Claude Sonnet 5.6 (`claude-sonnet-5-6`), high effort, Full access
    (`SESSION_DEFAULTS`); the operator changes them in Settings › Accounts › Defaults for new sessions (Default agent,
    Default model, Default effort, Default access). Model, effort and access are stored in `session_defaults`. Default
    agent is the active account's agent: picking another makes its Smart pick active, else its first signed-in,
    enabled account, and sets that agent's first model, keeping the effort when the model has it, else
    taking the model's last one. An agent with no signed-in account cannot be picked.

### Accounts

15. An Agent account is a row of `provider_accounts` with an `agent`. `POST /agent-accounts { agent, display_name? }`
    adds one labelled `New account`; it takes the email its sign-in reports. An email already added for the same agent
    is signed in once only: the duplicate is signed out with `invalid_state`, and a new row is deleted.
16. A Claude account has its own folder, `<data>/accounts/<id>`, as `CLAUDE_CONFIG_DIR` for its sign-in and usage. The
    console never uses the operator's own `~/.claude`. Its runs work in the Claude Code home (`<data>/claude-home`)
    while the relay serves (Behavior 33).
17. A shell's `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_BASE_URL` never
    reaches an account's CLI or a run; only the relay's and CLIProxy's own values do.
18. Exactly one account is active at a time, across every agent with a driver (`agent_accounts.active_account_id`). The
    first account to sign in becomes active with no `account.switched`. An active account that checks as signed out
    hands over to another enabled, signed-in account, or leaves none. New Sessions start on the active account's agent.
19. A message sent while no account is signed in, or while every signed-in account is disabled, is refused with 409
    `invalid_state`.
20. Use (`POST /agent-accounts/:id/activate`) makes an account active, reason `manual`, or `smart` when it is the Smart
    pick. A disabled or signed-out account is refused with `invalid_state`. A run in progress finishes on its own
    account. Use of an account that is not the Smart pick makes it the Held account (`agent_account_hold`).
21. `PATCH /agent-accounts/:id` takes `enabled`, `read_usage`, `display_name`, `accent_color`, `launch_args`,
    `program` and `check_timeout_s`, null clearing one. A Disabled account stays signed in and keeps its bars, but no
    run starts or moves onto it: Use, the Smart pick, Auto-switch and the retry after a limit skip it. Disabling the
    active account hands the role to the account Auto-switch would pick, else any enabled signed-in one, reason
    `disabled`; the page asks first and names it. Enabling an account while none is active makes it active. With
    `read_usage` off the console never reads that account's usage from its provider; runs still report theirs.
22. Signing out (`POST /:id/logout`) runs the agent's sign-out and checks the account; a run going on it refuses with
    `invalid_state`. Removing (`DELETE /:id`) signs out, deletes the row, its folder, its Account settings and their
    Keychain items, keeps its email in `removed_provider_accounts` for Usage, and sends `account.removed`; with a run
    going it is `invalid_state`. For every agent but Claude Code the row goes last, so an account whose Keychain item or
    folder could not be deleted stays in the list to remove again. Removing the active account hands over as in 18.
23. `POST /agent-accounts/:id/checks` reads one account's sign-in status, `POST /agent-accounts/checks` every signed-in
    account's (Check all); both forget the cached model lists.

### Sign-ins

24. Add an account shows one card per agent with its sign-in methods (`AGENT_SIGN_INS`): Claude Code, Codex, Grok and
    Cursor by browser or link; Google Gemini and Antigravity by browser only, since Google's sign-in comes back to a page
    on this machine; DeepSeek by API key. While a sign-in waits the card reads "Awaiting authorization".
25. Claude Code signs in with `claude auth login` under the account's folder. In this browser the CLI opens Anthropic's
    page and the daemon waits up to 5 minutes. By link the CLI runs with `BROWSER=true`, the account carries the link in
    `sign_in_link`, and the daemon waits up to 15 minutes; Anthropic shows a one-time code, which
    `POST /:id/logins/code` writes to the CLI (a pasted address of that page is turned into the code). A code the CLI
    turns down answers `validation_failed` with the CLI's reason and a new link. The console never reads, stores or
    passes a Claude token through a sign-in.
26. Codex, Grok, Gemini and Antigravity sign in with the console's own flows (`accounts/sign-in/`, ported from
    CLIProxyAPI; Gemini from Gemini CLI): Codex by loopback browser page or device code, Grok by device flow (browser
    mode opens its verification page here), Gemini and Antigravity by loopback page. A loopback page listens on
    `127.0.0.1`, takes one callback with the right `state` and closes; a busy port answers 409 `port_busy` and offers
    link mode.
27. DeepSeek takes an API key, checked with one read-only request before it is kept; a refused key reads "DeepSeek
    refused the API key".
28. Gemini's and Antigravity's clients take an OAuth client secret this public repo does not hold. The first sign-in
    answers 409 `client_secret_missing` and removes the new account; the dialog asks for the secret once, and the daemon
    keeps it as `oauth-client:<agent>` once an account signs in with it.
29. Cursor runs the account's Program or `cursor-agent` from the login PATH, with the account's folder as `HOME` and
    `AGENT_CLI_CREDENTIAL_STORE=file`, so no sign-in reaches the Keychain. Browser sign-in is `cursor-agent login`, link
    sign-in the same with `NO_OPEN_BROWSER=1`; `cursor-agent status` names the email, `cursor-agent logout` signs out. A
    missing CLI answers 409 `tool_missing`; on macOS the dialog's Install runs Homebrew's `cursor-cli` cask, nothing
    installs without that click, and elsewhere it says to install from Cursor's site. A run also gets
    `CURSOR_CONFIG_DIR`, the `.cursor` folder in the account's folder, so its conversation lies there
    (`acp-sessions/<session id>`). Each run starts from a fresh copy of the operator's `cli-config.json`,
    `permissions.json` and `acp-config.json`, taken from the folder Cursor would have used: `CURSOR_CONFIG_DIR` of the
    account's Environment or the daemon's, else `cursor` in `XDG_CONFIG_HOME` (`~/.config`). The console writes nothing
    there.
30. Tokens and keys of the console's own sign-ins live in the Keychain as `agent:<agent>:<account id>` (ADR 0004). The
    daemon refreshes a token within 10 minutes of its end, one refresh per account at a time, writing the new tokens
    before it uses them; a refresh the provider refuses signs the account out. A sign-out while tokens are being saved
    wins: they are deleted.
31. Delete sign-in (`DELETE /:id/logins`) stops a sign-in and deletes an account that never signed in, unless `?keep=true`
    (Skip for now). Closing the dialog keeps the sign-in waiting; the row's Show link or Show sign-in opens it again. An
    expired code or a page that never comes back also removes a never-signed-in account.

### Console relay

32. The relay listens on `127.0.0.1` from the daemon's start, on any free port, and listens again on the same port if
    its listener closes. It takes `POST /v1/messages`, `POST /v1/messages/count_tokens`, `GET /v1/models` and
    `POST /v1/responses`, refuses every other path, any unknown key and a body over 64 MB, and compares keys in constant
    time.
33. Each run gets a relay key in its environment, bound to its Session, agent and the account it started on; the key
    lives in memory and is refused once the run ends. Claude Code reaches the Messages door, Codex the Responses door.
    While the relay serves, every Claude Code run works in the Claude Code home; the MCP servers, their sign-ins and the
    transcripts live there once.
34. For a Claude account the relay sends each request to Anthropic with the OAuth token of the account the switching
    rules pick at that moment, read from that account's own Claude Code Keychain item, held in memory and never written.
    A token within 5 minutes of its end is refreshed by Claude Code itself through a usage read under the account's
    folder; a 401 gets one refresh and one more try. A request that moves no byte for 5 minutes is given up.
35. A 429 for a usage limit marks the account limited and sends the same request on the next account with room, inside
    the turn, so nothing is sent twice. Anthropic's unified rate-limit headers, and ChatGPT's `x-codex-primary-*` and
    `x-codex-secondary-*` headers, update the account's bars as answers arrive.
36. When the provider refuses an account through the relay (401 or 403 after a fresh token, a 400 about auth, OAuth, a
    token, a credential or a beta) or its sign-in cannot be read, the relay skips it for an hour, or until Try relay
    again (`POST /relay/retry`), and sends the request on the next enabled, signed-in account. The active account does
    not change. Skips live in memory, so a restart tries every account again.
37. A refresh that fails because the provider cannot be reached does not skip the account: the relay uses the token it
    holds while it has not ended, else answers 503, which Claude Code and Codex retry. A Claude Code request that cannot
    reach Anthropic itself gets a 502.
38. Only when every enabled, signed-in account is refused does the relay stop serving: the run that met it starts again
    in its account's own folder and the Session says so once, and runs use their accounts' folders until Try relay
    again or the first skip ends. With the relay unable to start, runs work in their accounts' folders too. No setting
    picks this.
39. A Codex request for a ChatGPT account goes to ChatGPT's Codex backend as the Codex CLI sends it
    (`chatgpt-account-id`, `originator: codex_cli_rs`, `store: false`), stripped of `max_output_tokens`,
    `previous_response_id`, `prompt_cache_retention` and `safety_identifier`. A Codex request for any other agent
    becomes a Messages request at the door, goes on that agent's route, and its answer becomes Responses events. A
    Claude Code request for a ChatGPT account is translated to the Responses API and back. On a Custom endpoint either
    request goes to that endpoint with its own key, or with none when none is saved; the ChatGPT sign-in is sent only
    to ChatGPT. The relay follows no redirect, so the key reaches that address alone. A request sent on untranslated
    gets the endpoint's redirect back as it came; a translated one gets a 502 that names the endpoint and its status.
40. A harness agent's request goes to the agent's route (`accounts/harness/`): DeepSeek's OpenAI-compatible chat, Grok
    CLI's chat proxy (Responses API), Google Code Assist for Gemini, Cloud Code's daily endpoint for Antigravity. A 429
    limits the account until the wait the provider names (a minute without one; a day when xAI says its free usage is
    spent) and the request moves to the agent's next account; a 401 refreshes a Google token once; 401, 403 and
    DeepSeek's 402 are refusals. With no account left the relay answers as Anthropic would for a used-up or refused
    account.
41. A Claude Code run on a harness agent sets Claude Code's model aliases to the agent's models. The relay drops
    thinking a harness agent wrote before a request reaches Anthropic, since it carries no Anthropic signature.
42. A run counts for the account that served most of its requests. The relay counts no tokens.
43. A Codex app-server that reads a ChatGPT account's model list or usage bars is short-lived and signed in with the
    account's token in memory; neither sends a model request.

### CLIProxy

44. The `cliproxy` setting holds `enabled` and `address` (`http://127.0.0.1:8317` by default). An address off this
    machine (`127.0.0.1`, `localhost` or `[::1]`, any port) is refused with `validation_failed` (ADR 0003), and
    `localhost` is read as `127.0.0.1`.
    `PUT /cliproxy/key` keeps CLIProxy's API key as `cliproxy:api-key`; no answer carries it. `DELETE /cliproxy/key`
    removes it and turns CLIProxy off. `POST /cliproxy/checks` asks `<address>/v1/models`, following no redirect, and
    keeps `connected` (200 with a model list), `refused` (401, 403) or `unreachable` (anything else);
    `GET /cliproxy` reads `no_key` with no key and `unchecked` before the first check of that address. A key save checks
    too. The daemon checks at start and on a setting change only while CLIProxy is on.
45. Use CLIProxy turns on only once the last check is `connected`; turning it off never waits.
    The key goes to no program of another user of this machine: the check is then `unreachable` and says so, and a run
    fails with the same reason. macOS names the listener's user through `netstat` and `ps`, Linux in `/proc/net/tcp`;
    root counts as the operator, since Docker's proxy runs as root. Where the OS does not say, as on Windows, the key is
    sent.
46. While it is on, every agent's runs send CLIProxy's key to it: Claude Code and the harness agents at its Messages API
    (Antigravity's prefix dropped), Codex with CLIProxy as its model provider (`/v1`, Responses API). DeepSeek, which
    CLIProxy has no sign-in for, does not run, and Cursor is paused. The console moves no run between accounts or agents
    and arms no Resume at reset; a limit or a refused key neither switches nor signs out. Runs keep their conversations
    in a Claude account's folder and count under the CLIProxy bucket (`cliproxy`).
47. While it is on, every agent's card and group on Settings › Accounts is greyed and out of reach, keyboard included,
    the Enable switches answer `invalid_state`, and the sidebar card shows CLIProxy's state.

### Account settings

48. Each account's row has a Settings button, opening the Account settings panel: Name and colour, Custom endpoint,
    Program, Launch arguments, Check timeout, Custom models and Environment. Each section saves on its own and shows its
    error beside it. Empty fields keep the agent's defaults. `DELETE /agent-accounts/:id/settings` resets them all.
49. Display name is up to 60 characters and shows in place of the email, which stays beside it. Accent colour is
    `#RRGGBB`, from nine swatches or typed, kept in lower case; it paints the badge of two initials (black or white text
    by WCAG luminance) and the account's colour on Usage. Initials come from the display name or email; two accounts of
    one agent with the same initials drop the words they share.
50. Program is an absolute path to a file that runs, checked on save (422 `invalid_program`). Each run of the account
    starts it: the Claude Code of a Claude or harness run, the `codex` of a Codex run, the `cursor-agent` of a Cursor run
    and its sign-ins and checks. A Program gone missing fails the next run, naming the path.
51. Launch arguments (up to 4,000 characters) are split as a shell splits them, nothing expanded. Claude Code takes them
    as flags (a bare word is left out), Codex after `app-server`, Cursor before `acp`. A flag the console sets for that
    agent is refused with 422 `validation_failed`, naming it.
52. Environment is a list of variables (`[A-Za-z_][A-Za-z0-9_]*`, up to 128 characters, once per account), each plain
    or secret. A secret goes to the Keychain and never comes back; a plain value is kept in `state.db`. They reach every
    process the console starts for the account, a secret through the environment only. Names the console sets are
    refused with 422 `reserved_variable`: `HOME`, `PATH` and `OPS_CONSOLE_*` for all; for Claude Code and harness agents
    `CLAUDE_CONFIG_DIR`, the Anthropic credential and address variables, `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`,
    `CLAUDE_CODE_MCP_STARTUP_WAIT_MS`, the default-model variables, `GH_TOKEN` and `BROWSER`; `CODEX_HOME` for Codex;
    `AGENT_CLI_CREDENTIAL_STORE` and `NO_OPEN_BROWSER` for Cursor. Every run reaches this machine past an
    outbound proxy, one that only Claude Code's own settings name too: the console adds `localhost`, `127.0.0.1` and
    `::1` to `NO_PROXY` and `no_proxy` and keeps the hosts set there.
53. Custom models (`PUT /:id/models`, up to 100) each have an id, an optional name and the efforts it takes. An id the
    agent already lists is 409 `model_exists`; one shaped like another agent's is 422. The id is sent without the
    console's prefix.
54. Check timeout is 5 to 300 seconds, empty for each check's own wait. It bounds the account's usage read, sign-in
    check and model list; a check past it fails with "did not answer within N s" and keeps the last known state.
55. Custom endpoint (`PUT /:id/endpoint { base_url, auth, api_key? }`, `DELETE /:id/endpoint`) is offered for Claude
    Code (Anthropic Messages API), Codex (OpenAI Responses API) and DeepSeek (chat completions); other agents answer 422.
    The base is http or https with no user, password, query or fragment, trailing slash dropped; `auth` is `x-api-key`
    or bearer. The key goes to the Keychain as `account-endpoint:<id>`; a new base with no new key deletes the old key.
    A plain-HTTP endpoint off loopback shows a note that its key crosses the network unencrypted.
56. An account with a Custom endpoint counts as signed in by it: its plan reads Custom endpoint, its row shows a CUSTOM
    ENDPOINT chip, and no usage is read for it. Every run on it goes through the relay whatever the hub, which sends to
    the endpoint with its key and moves none of its requests to another account; runs on other accounts never land on
    it. Once the endpoint or its account is removed, the run's requests are refused. The key goes to no other address: a
    request the endpoint's API cannot take is refused. A run on it that hits a limit or has its key refused ends there:
    it moves to no other account or agent and is not armed to resume, and the account stays signed in and active. Every
    automatic pick leaves the account out: the Smart pick, Auto-switch, the move after a limit or a refused sign-in,
    and the hand-over from an account that signs out, is disabled or is removed. It becomes active by Use. An agent
    whose only usable account it is still runs on it. With the relay not listening such a run does not start: "sends to
    a Custom endpoint through the Console relay, which is not listening".
57. Settings are read when a run, sign-in or check starts; a process already running keeps what it started with.

### Switching

58. `agent_accounts` holds the active account and what Settings › Accounts › Account switching sets: Auto-switch
    accounts (on), the Threshold (95) and Smart usage (on). A threshold that is not a whole number from 1 to 100 is
    refused with `validation_failed` naming it; the input takes digits only and clamps on blur or Enter.
59. Smart rank: candidates are enabled, signed in, with known usage, 5-hour usage under the threshold and weekly under
    100%; score is weekly percent left ÷ days to the weekly reset, highest first. With Smart usage on, the list's `meta`
    carries `smart_pick` and each row a `smart_note`, and the daemon makes the Smart pick active by itself whenever usage
    is stored, an account signs in or Smart usage turns on (rate-limit events at most every 10 seconds), reason `smart`.
60. With Smart usage off and Auto-switch on, when the active account's 5-hour usage reaches the threshold, the enabled,
    signed-in account with the lowest 5-hour usage under it becomes active, reason `auto`. Past the threshold on every
    account the Second pass spends each to 100%: the active account stays until spent, then the one with most room.
61. The Held account stays active until it is used up or a run on it hits a limit. Use of the Smart pick, or a change
    to Smart usage, Auto-switch or the threshold, ends the hold.
62. A run moves between accounts and agents on limits as `agent-runs.md` describes. A run that fails to authenticate
    marks its account signed out and moves on with reason `sign_in_failed`. A run on a Custom endpoint does neither (56).
63. Settings › Accounts › Models, stored in `model_preferences` (`favorites`, `hidden` and `order`, each a list of
    model ids), arranges the model pickers: starred models come first, then the operator's order, then the rest. A
    hidden model leaves the pickers, except in a Session already on it, and stays listed in Models to be shown again.

## Settled

- **One active account across agents**: switching ranks every agent's accounts together, so the next new Session may
  start on another agent; a running Session moves to another agent only once its own has no account with room.
- **No hub setting**: runs go through the relay, or CLIProxy while Use CLIProxy is on; an account's own folder is only
  the fallback when every account is refused. `GET /relay` reports `mode` (`relay`, `cliproxy`, `folders`) and
  `serving`.
- **Relay keys name the agent**, not the program: the door a request comes through says which API to speak back.
- **Network or refusal**: an error thrown before the provider answers is the network and never skips an account; an
  answer the provider gave (401, 403, a refused refresh token) is a refusal.
- **Endpoints through the relay**: keys stay in one place and an ended run's key is refused (ADR 0005).
- **Refused, not dropped**: a reserved variable or a flag the console sets is refused at save, so the operator hears
  why.
- **Account settings are the instance**: t3code's provider instance maps onto the Agent account; no second noun.
- **Claude tokens**: the console reads each Claude account's OAuth token only to send relay requests, never writes
  Claude Code's items, and keeps no copy.
- **Terms risk**: the relay intermediates Claude.ai credentials on the operator's machine, as CLIProxy does, and
  switching may be read as working around limits. The operator accepted both; `TERMS.md` tells users. Whoever signs in
  through a link adds their own account, and the dialog says so.

## Not required

- **Usage windows for DeepSeek, Grok and Cloud Code**: their providers name none, so their rows show no bars.
- **Images and files on DeepSeek**: they reach it as a note that they were left out.
- **Provider extras on harness agents**: Grok's web search, image models and reasoning replay; Google's grounding,
  image models and thought replay. A replayed Gemini call carries the signature Google's validator accepts.
- **Gemini on an individual Google account**: Google answers 403; the run ends with Google's words.
- **One Google sign-in for Gemini and Antigravity**: each product has its own client and quota.
- **Cursor through the relay**: its CLI reaches only Cursor's backend; a move to or from Cursor hands over.
- **A Custom endpoint for Gemini, Grok, Antigravity or Cursor**: no API the relay could stand in for.
- **Quota through CLIProxy**: the console shows none; Open CLIProxy opens CLIProxy's own panel.
- **The Held account in the UI**: not marked.

## Safety

- Account tokens and keys stay in the Keychain and the daemon's memory; no run's program receives one. A run holds
  only its relay key, which reaches only the loopback relay and dies with the run. Its commands can read that key.
- The relay and every loopback sign-in page listen on `127.0.0.1` only (ADR 0003). CLIProxy's address must be local.
- An Environment variable or launch argument reaches the agent's process, and its shell commands inherit the
  environment (ADR 0006). A Program runs as the operator.

## Database

See `backend/src/db/schema.ts`. Not obvious from it:

- `provider_accounts` holds every agent's accounts; `agent` is checked where requests come in, so a new agent needs no
  migration. `config_dir` is set on every Claude row. A value a query filters, sorts or joins on is a column. The rest
  is JSON the code reads whole: `setup` holds the Account settings that differ from their default, Custom models
  included, and `usage` the last usage read, one entry per window its provider reports. A provider with another setting
  or window adds a key.
- `provider_variables`: the Environment, one row per variable; a secret's value is in the Keychain.
- `removed_provider_accounts`: id, email, label and `removed_at` of a removed account, so Usage still names its runs.
- `sessions.agent` (fixed at a run, null before), `sessions.harness` and `sessions.last_run_harness` (the program of the
  last run, so a run on another program hands over), `sessions.codex_thread_id`, `sessions.cursor_session_id`, and
  `cursor_turns` (the turns the console kept of each Cursor run, since Cursor replays with no times).
- Settings keys: `agent_accounts`, `agent_account_hold`, `cliproxy`, `session_defaults`, `model_preferences`.

## API

Account object (`claudeAccountSchema`): `id`, `agent`, `label`, `position`, `signed_in`, `signing_in`, `enabled`,
`read_usage`, `email`, `plan`, the 5-hour and weekly percents and resets, `usage_seen_at`, `usage_error`,
`reset_credits`, `last_checked_at`, `is_active`, `smart_note`, `sign_in_link { url, expires_at }`, `sign_in_code`,
`sign_in_paste`, `settings`.

| Method and path | Body | Returns |
| --- | --- | --- |
| `GET /agent-accounts` | | accounts; `meta`: `active_account_id`, `smart_pick`, `active_by_agent`, `smart_pick_by_agent`, `removed` |
| `GET /agent-accounts/models` | | `AgentModel[]` with `efforts`, `custom`, `account_ids` |
| `POST /agent-accounts` | `{ agent?, display_name? }` | 201 `{ account, sign_in_command }` |
| `PATCH /agent-accounts/:id` | Behavior 21 | account; `invalid_state` while CLIProxy is on |
| `POST /agent-accounts/:id/logins` | `{ via: browser \| link \| api_key, api_key?, client_secret? }` | account; 409 `port_busy`, `client_secret_missing`, `tool_missing`; 422 for a method the agent lacks |
| `POST /agent-accounts/:id/logins/code` | `{ code }` | account; `validation_failed`, `invalid_state` |
| `DELETE /agent-accounts/:id/logins?keep=` | | 204 |
| `POST /agent-accounts/:id/checks`, `POST /agent-accounts/checks` | | account, or accounts |
| `POST /agent-accounts/:id/logout` | | account; `invalid_state` |
| `POST /agent-accounts/:id/activate` | | account; `invalid_state` |
| `DELETE /agent-accounts/:id` | | 204; `invalid_state` |
| `PUT`, `DELETE /agent-accounts/:id/variables/:name` | `{ value, secret }` | account; 422 `reserved_variable` |
| `PUT`, `DELETE /agent-accounts/:id/endpoint` | `{ base_url, auth?, api_key? }` | account |
| `PUT /agent-accounts/:id/models` | `{ models }` | account; 409 `model_exists` |
| `DELETE /agent-accounts/:id/settings` | | account |
| `GET /relay`, `POST /relay/retry` | | `{ mode, serving, check { status, detail, at }, fallbacks [{ account_id, label, reason, until }] }` |
| `GET /cliproxy`, `PUT`, `DELETE /cliproxy/key`, `POST /cliproxy/checks` | | `{ enabled, address, has_key, status, status_detail, checked_at }` |

Usage reads and reset credits are in `usage.md`.

Relay (loopback, relay key): the four paths of Behavior 32. Responses-door errors come back as OpenAI's
`{ error: { type, message } }`; a usage limit as 429 `usage_limit_reached` with `resets_in_seconds`.

WebSocket: `account.updated` (`account_id`, `signed_in`, `enabled`, percents, `usage_seen_at`; also on a failed read),
`account.switched` (`from`, `to`, `reason`: `manual | auto | smart | rate_limited | sign_in_failed | disabled`,
`five_hour_pct`), `account.removed` (`account_id`).

## UI

- **Settings › Accounts**: the CLIProxy section first (Use CLIProxy, Address, API key, status with Check, Open CLIProxy,
  the "brew install cliproxyapi" hint while it cannot turn on, a relay skip notice per refused account and an alert when
  every account is refused, each with Try relay again). Then Agent accounts: Check all, Add an account (a card per
  agent), Claude Code's group always and every other agent's once it has an account. Then, once an account is signed
  in, Account switching (Auto-switch, threshold, Smart usage and the Smart banner), Defaults for new sessions and Models.
  States: "Loading agents…", "Could not load the agent accounts." with Retry, "Sign in to an agent account", every
  account disabled.
- **Account row**: badge, display name with email, agent chip, plan, bars, ACTIVE, SMART PICK, DISABLED or CUSTOM
  ENDPOINT, smart note and "usage seen" age. Upper line: Sign in, or Sign in again and Sign out when signed in. While a
  sign-in waits: Show link (Claude by link), Sign in again (Claude in the browser) or Show sign-in (the other agents),
  Skip for now on an account that never signed in, and Delete sign-in. Lower line, hidden while a sign-in waits: Use,
  Refresh, Settings, the Enable switch, Remove (asks first). A signed-out row's switch is dimmed "Sign in first"; under
  CLIProxy every switch reads "CLIProxy picks the account".
- **Sign in by link dialog**: says the agent then runs on that person's plan; the link with Copy and Open, a code box,
  a countdown, Delete sign-in; a turned-down code shows the reason and the new link.
- **Composer**: the model picker's rail of agents that can run Sessions, each agent's models with search, the efforts
  the model takes, Custom tags; a Session that has run lists only models its harness carries.

## Tests

- `backend/test/agent-accounts.test.ts`, `one-active-account.test.ts`, `account-depth.test.ts`: 15 to 23, 58 to 62.
- `agent-sign-ins.test.ts`, `sign-in-codex.test.ts`, `sign-in-google.test.ts`, `sign-in-xai-deepseek.test.ts`: 22, 24
  to 31.
- `agent-instances.test.ts`: 48 to 57. `codex-driver.test.ts`, `cursor-driver.test.ts`: 4 to 6, 22, 29, 50, 51.
- `console-relay.test.ts`, `relay-shared-accounts.test.ts`: 7 to 10, 32 to 43, 55, 56.
- `harness-deepseek.test.ts`, `harness-grok.test.ts`, `harness-gemini.test.ts`, `harness-antigravity.test.ts`: 40, 41.
- `cliproxy.test.ts`: 12, 44 to 47. `smart-rank.test.ts`: 59.
- `frontend/e2e/accounts.spec.ts`, `agent-accounts.spec.ts`, `accounts-depth.spec.ts`, `account-settings.spec.ts`,
  `console-relay.spec.ts`: UI.

## Rejected

- **Claude Code as the only agent, others translated through it**: one agent, lossy, and posing as the Codex CLI.
- **The Codex TypeScript SDK**: one `codex exec` per turn, no Approvals, streaming or usage limits.
- **Handing the app-server a ChatGPT token**: a limit ended the turn, and the token reached a process the console does
  not own.
- **A hub choice with Per-account folders**: folders undo what the relay is for (ADR 0005).
- **Copying MCP sign-ins between Claude Code's items**: the console never writes them, and rotating tokens break copies.
- **An endpoint as `ANTHROPIC_BASE_URL` in the environment**: bypasses the relay.
- **Environment per agent**: two accounts of one agent could not carry two keys.
- **A label the operator types**: the provider reports the email.
- **Reading usage from `api/oauth/usage` directly**: rate limited for other clients and needs the token outside the relay.
