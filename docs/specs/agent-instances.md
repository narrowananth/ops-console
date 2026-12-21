# Account settings for each Agent account

**Status:** shipped
**Design:** Settings › Accounts in `design/settings-hub.html`. The design has no settings panel on an account row; this
spec adds one, opened from the row's menu.

## Problem

The operator runs several accounts of one agent and wants each set up its own way, as t3code does with its provider
instances. They want to tell two Claude accounts apart at a glance, run a Cursor or Claude Code build that is not the
one the console ships, pass a flag to an agent's CLI, give an account an API key or a company proxy in its
environment, point an account at a company gateway or a local model server, use a model id the console does not list
yet, and wait longer for an agent whose sign-in check is slow on their Mac. Before this change an Agent account was a
sign-in and nothing else.

t3code calls these "instances": several per provider, each with a display name, an accent colour, a binary path, launch
arguments, environment variables (some marked sensitive), custom models and a probe timeout. Ops Console already has
several Agent accounts per agent, each with its own folder and sign-in, and one account active across the agents. This
spec keeps that model and gives each account the settings a t3code instance has. It adds no second kind of account, and
the switching rules stay as they are.

## Behavior

1. Each Agent account's row menu has Settings. It opens the account's Account settings: Name and colour, Custom
   endpoint (for the agents in 16), Program, Launch arguments, Check timeout, Custom models and Environment. Every field
   starts empty, and an empty field keeps the agent's default behaviour for that account.
2. **Display name** (up to 60 characters) replaces the email as the name the account shows by on its card, the Usage
   page and the sidebar's usage card. The email still shows beside it.
3. **Accent colour** is `#RRGGBB`, picked from nine swatches or typed, kept in lower case. Anything else answers 400
   `validation_failed`. The account's badge, its two initials, is drawn on that colour in black or white text,
   whichever reads better (WCAG luminance), and Usage paints the account's bars in it. Without a colour the badge is
   neutral and Usage keeps its palette.
4. Initials come from the display name or email: `Work Claude` is WC, `ops@example.com` is OE, one word its first two
   letters. Two accounts of one agent whose initials match drop the words they share, so `Job Claude · Owen` and
   `Job Claude · Angel` read OW and AN.
5. **Program** is offered for every agent. It takes an absolute path to an executable file; Save checks that the file
   exists and runs, and answers 422 `invalid_program` when it does not. Each run of the account then starts that
   program: the Claude Code a Claude or harness run uses (the SDK's `pathToClaudeCodeExecutable`), the `codex` a Codex
   run starts as `codex app-server`, the `cursor-agent` of a Cursor run and its sign-in and checks. A Program later
   missing fails the account's next run, naming the path.
6. **Launch arguments** (up to 4,000 characters) are added to the agent's CLI at every run, split as a shell splits them
   without running one. Claude Code gets them as flags (`--name value`, `--name=value`, bare `--name`); a bare word
   with no flag is left out. Codex gets them after `app-server`, Cursor before `acp`. A flag the console sets itself for
   the agent is refused with 422 `validation_failed`, naming it: for Claude Code and the harness agents the model,
   permission, tool, MCP, settings, session, output and prompt flags and `--add-dir` and `--plugin-dir`; for Codex `-c`,
   `--config`, `--cd`, `--sandbox`, `--ask-for-approval`, `--model` and `--profile`; for Cursor `--model`,
   `--output-format`, `--print`, `--resume`, `--force` and `--api-key`.
7. **Environment** is a list of variables, each a name, a value and a Secret switch. A name must match
   `[A-Za-z_][A-Za-z0-9_]*` and be at most 128 characters long, and a name appears once per account. A secret value
   goes to the Keychain and never comes back: the page shows it masked, with Replace and Delete. A plain value is kept
   in `state.db` and shown as typed.
8. The variables reach every process the console starts for that account: the Claude Code process of a Claude or
   harness run, the Codex app-server, `cursor-agent`, and its sign-ins and checks. A secret is read from the Keychain
   when the process starts and passed in its environment, never in its arguments.
9. Names the console sets itself are refused with 422 `reserved_variable`, naming the variable: `HOME`, `PATH` and
   `OPS_CONSOLE_*` for every agent; for Claude Code and harness agents `CLAUDE_CONFIG_DIR`, `ANTHROPIC_BASE_URL`,
   `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`,
   `CLAUDE_CODE_MCP_STARTUP_WAIT_MS`, the default-model variables, `GH_TOKEN` and `BROWSER`; `CODEX_HOME` for Codex;
   `AGENT_CLI_CREDENTIAL_STORE` and `NO_OPEN_BROWSER` for Cursor. An endpoint goes through 16, not a variable.
10. Masking covers every secret value saved here: one the agent prints in a step, the transcript, a terminal or the
    Action Log reads masked.
11. **Custom models** is a list of model ids, each with an optional name and the efforts it takes (default: the
    agent's). After a save, the ids show in the model picker under the account's agent, tagged Custom, with the
    accounts that list it. An id the agent already lists is refused with 409 `model_exists`, and one shaped like
    another agent's with 422. The console sends the id without its own prefix (`cursor-` for Cursor).
12. A Session on a Custom model runs only on accounts that list that id: switching, Auto-switch, Smart usage, the
    relay and the retry after a limit pick among them. With none able to take the run, it moves to another agent as
    any run does (`docs/specs/cross-agent-sessions.md`). An agent that refuses the id ends the run failed with its own
    words.
13. **Check timeout** is a whole number of seconds from 5 to 300, empty for each check's own wait. It bounds that
    account's usage read, sign-in status check and model list. A check past it fails with "did not answer within N s"
    and the account keeps its last known state.
14. Removing an account deletes its Account settings, and its secret values and endpoint key leave the Keychain with
    it. Signing out keeps them.
15. Settings are read when a run, sign-in or check starts; a process already running keeps what it started with.
16. **Custom endpoint** is offered for Claude Code (an API that speaks Anthropic's Messages API, base before
    `/v1/messages`), Codex (OpenAI's Responses API, base before `/responses`) and DeepSeek (OpenAI-compatible chat
    completions, base before `/chat/completions`). It takes a base URL (http or https, no user name, password, query or
    fragment; a trailing slash is dropped), how the endpoint takes its key (`x-api-key` header or `Authorization:
    Bearer`), and a key, which is optional for a local server. The key goes to the Keychain as
    `account-endpoint:<id>` and never comes back. Saving a new base with no new key deletes the old key: a key goes only
    to the base it was saved for. Other agents answer 422: their providers have no API such an endpoint could stand in
    for.
17. An account with a Custom endpoint is signed in by it: its plan reads Custom endpoint, its row shows a CUSTOM
    ENDPOINT chip, and no usage is read for it. Remove clears the endpoint and its key, and the account's own sign-in,
    if any, is read again.
18. Every run on such an account goes through the Console relay (ADR 0005), whatever the hub. The run's relay key is
    bound to the account: a Claude run's requests go to the endpoint as Claude Code sent them, with the endpoint's key
    in place of the run's key; a Codex run starts with the relay as its model provider (`/v1/responses`, the Responses door every Codex run uses),
    the key in an environment variable the relay checks; a DeepSeek run's route sends to the endpoint's address with
    its key, or with the account's DeepSeek key when the endpoint has none. Nothing moves to another account.
19. Runs on other accounts never land on an endpoint account: the relay's rotation skips it. A key bound to an
    endpoint account takes only its agent's calls (Claude Code's on the Messages path, Codex's on `/v1/responses`), and it
    dies with its run.
20. With the relay not listening, a run on an endpoint account does not start, and the run says "sends to a Custom
    endpoint through the Console relay, which is not listening". Nothing bypasses the relay.
21. Must not regress: an account with empty settings runs, signs in and checks exactly as before. The one active account
    across agents, Auto-switch, Smart usage, the Held account and Resume at reset are unchanged.

## Settled

- **Agent account is the instance**: t3code's provider instance maps onto the Agent account. No new noun.
- **Program for every agent**, as t3code takes a binary path for each provider. The drivers are tested against the
  shipped Claude Code and the pinned Codex; another binary is the operator's choice and the run says when it fails.
- **Endpoints through the relay** (operator decision, 2026-12-22): t3code reaches a custom endpoint by setting the
  provider's base URL in the instance environment. Here the relay sends to it, so keys stay in one place and an ended
  run's key is refused. ADR 0005 records it.
- **Launch-argument flags the console sets are refused**, not silently dropped as t3code drops Claude's permission
  flags: the operator hears why at save.
- **Reserved variables refused, not dropped**, for the same reason.
- **Default check timeout**: each check's own (20 s for a usage read). Range 5 to 300 s.
- **Secret values and endpoint keys in the Keychain** ([ADR 0004](../adr/0004-secrets-in-keychain.md)).
- **Guards from t3code**: the colour pattern, a key only to the base it was saved for, base URL shape, shell-style
  splitting with nothing expanded.

## Not required

- **A Codex home or shadow home per account** (t3code's `homePath`, `shadowHomePath`): every Codex run shares one
  Codex home on purpose, so a thread resumes on any ChatGPT account (ADR 0011).
- **A Claude config folder per account** (t3code's `homePath` for Claude): the Console relay runs every account in one
  Claude Code home (ADR 0005); each account's own folder stays for its sign-in.
- **Auto-compact window and idle compaction per account**: the console has no compaction feature for them to tune.
- **A Custom endpoint for Gemini, Grok, Antigravity or Cursor**: their providers speak no API an operator's endpoint
  could stand in for through the relay's routes; Cursor's CLI talks to Cursor's own service only.

## Safety

No change to what a run may do. A variable or launch argument the operator sets reaches the agent's process, and the
agent's shell commands inherit the environment, as they can read any of the operator's files
([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)). A Program runs as the operator. An endpoint key reaches only
the relay's outgoing request; the run holds only its relay key. A plain-HTTP endpoint other than loopback shows a note
that its key crosses the network unencrypted.

## Database

Migration 0083 (Program, Check timeout, Environment, Custom models) and 0087:

```sql
ALTER TABLE `claude_accounts` ADD `display_name` text;
ALTER TABLE `claude_accounts` ADD `accent_color` text;
ALTER TABLE `claude_accounts` ADD `launch_args` text;
ALTER TABLE `claude_accounts` ADD `endpoint_base_url` text;
ALTER TABLE `claude_accounts` ADD `endpoint_auth` text;              -- x-api-key | bearer
ALTER TABLE `claude_accounts` ADD `endpoint_has_key` integer DEFAULT false NOT NULL;
```

Existing accounts get nulls and behave as before.

## API

The Agent account object's `settings`:

```json
{
  "display_name": "string | null",
  "accent_color": "#rrggbb | null",
  "program": "string | null",
  "launch_args": "string | null",
  "endpoint": { "base_url": "string", "auth": "x-api-key | bearer", "has_key": true },
  "check_timeout_s": "number | null",
  "variables": [{ "name": "string", "secret": "boolean", "value": "string | null" }],
  "models": [{ "id": "string", "name": "string | null", "efforts": ["low"] }]
}
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | no account with that id, or no endpoint to remove |
| 409 | `model_exists` | the id is already one of the agent's models |
| 422 | `invalid_program` | Program is not an absolute path to a file that runs |
| 422 | `reserved_variable` | the name is one the console sets for this agent |
| 422 | `validation_failed` | a flag the console sets; an endpoint for an agent that takes none |
| 400 | `validation_failed` | a bad body: colour, name, timeout, URL |

- `PATCH /agent-accounts/:id`: any of `enabled`, `display_name`, `accent_color`, `launch_args`, `program`,
  `check_timeout_s`; null clears one.
- `PUT /agent-accounts/:id/endpoint`: `{ base_url, auth?, api_key? }`; answers the account, signed in by it.
- `DELETE /agent-accounts/:id/endpoint`: answers the account.
- `PUT` / `DELETE /agent-accounts/:id/variables/:name`, `PUT /agent-accounts/:id/models`, and
  `GET /agent-accounts/models` with `custom` and `account_ids`, as before.
- Console relay (loopback): `POST /v1/responses` and `GET /v1/models` for a Codex run's key, sent on to the endpoint
  for an endpoint account (`relay-shared-accounts`).

## UI

- **Account row**: the badge, the display name with the email beside it, the agent chip, CUSTOM ENDPOINT when set; the
  menu's Settings opens the panel.
- **Account settings panel** (a side sheet): Name and colour (badge preview, name field, nine swatches, a `#RRGGBB`
  field, Save, Reset), Custom endpoint (base URL, key style, key as a masked field showing "saved in the Keychain",
  Save, Remove), Program (what it replaces for this agent), Launch arguments (Save, Clear), Check timeout, Custom models,
  Environment. Each section saves on its own and shows its error beside it.
- **Usage page and sidebar usage card**: the badge and the display name; Usage bars in the accent colour.
- **Model picker**: a Custom model is tagged Custom, with the accounts that list it.

## Rejected

- **A provider-instance object beside Agent accounts**: a second list to keep in step with the accounts.
- **Environment per agent**: two accounts of one agent could not carry two API keys.
- **An endpoint as a variable (`ANTHROPIC_BASE_URL`)**, as t3code does: it bypasses the relay (ADR 0005).
- **Secret values in `state.db`, encrypted**: ADR 0004 keeps every secret in the Keychain.

## Glossary

Account settings, Display name, Accent colour, Launch arguments, Custom endpoint, Custom model, Check timeout: in
`GLOSSARY.md`.

## ADR

- **0005**: a Custom endpoint goes through the Console relay; bypassing it moves to Considered Options.
- **0013, amended**: Cursor runs the account's Program, or the one on the login PATH.

## Seams

- **Daemon + SQLite over HTTP** (`agent-instances.test.ts`): 2, 3, 5, 6, 7, 9, 11, 13, 14.
- **Drivers** (fake SDK, fake app-server, fake `cursor-agent`): 5, 6, 8, 12, 18, 20 (`agent-instances.test.ts`,
  `codex-driver.test.ts`, `cursor-driver.test.ts`).
- **Console relay** (`console-relay.test.ts`, stand-in endpoint): 16, 17, 18, 19.
- **Browser** (`account-settings.spec.ts`): 1, 2, 3, 6, 16, 17 and the picker's Custom tag.

## Out of scope

- **Agents set up from a Repo's checked-in file**: `repo-project-file`.
- **Per-Repo overrides of Account settings**: `settings-scopes`.
