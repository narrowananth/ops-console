# Provider sign-ins

**Status:** shipped
**Design:** Settings › Accounts, Add an account (see `docs/specs/agent-platform.md`), laid out as CLIProxy's sign-in
page: one card per agent, each opening its sign-in options.

## Problem

The operator wants every agent account they hold signed in from the console the way CLIProxy signs them in: Claude
Code, Codex, Google Gemini, Grok, DeepSeek and Antigravity, each in this Mac's browser or by a link opened on any
device, with a screen that shows which are signed in and which are waiting.

## Behavior

1. Add an account shows one card per agent: Claude Code, Codex, Google Gemini, Grok, DeepSeek, Antigravity, each with
   its mark, its name and its sign-in methods. Clicking a card opens its options; picking one starts that sign-in.
2. Browser mode opens the provider's sign-in page in a new tab of this browser; the page comes back to a loopback page
   on this Mac that takes one callback and closes, and the account is signed in with the email and plan the provider
   names.
3. Link mode shows a dialog with the page to open on any device and, by provider, a code to enter there (Codex, Grok)
   or a field to paste the code or the address the page ended on (Claude Code, Google Gemini, Antigravity). The account
   signs in once the provider answers.
4. DeepSeek has no sign-in: its card asks for an API key, which the console checks with one read-only request before it
   keeps it. A refused key is refused with "DeepSeek refused the API key".
5. While a sign-in waits, its card reads "Awaiting authorization" and the dialog offers Cancel. Cancel, an expired code
   or a page that never comes back removes an account that never signed in. An email already added for the same agent
   is signed in once only.
6. A busy loopback port (another sign-in waiting there) fails the browser mode with a message that offers link mode.
7. Each agent's accounts are listed in its group with email, plan, and Sign out, Disable and Remove. Claude Code's keep
   their usage bars, switching and CLIProxy as today. An agent the console could not run Sessions on would read
   "Signed in. Sessions on <agent> arrive with its agent driver."; each of the six has its driver.
8. Tokens and keys live in the Keychain only (ADR 0004) and are masked wherever they would be shown. The daemon refreshes
   a token near its end, one refresh at a time, writing the new tokens before it uses them; a refresh the provider
   refuses signs the account out.
9. Nothing changes for Claude Code accounts: they still sign in through `claude auth login`, browser or sign-in link.

## Settled

- **Sources**: Codex, Grok and Antigravity are ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at `be4991ff`);
  Google Gemini from Gemini CLI's own Google sign-in (Apache-2.0, `@google/gemini-cli-core` 0.74.0), since CLIProxy's
  only Google flow needs the operator's own OAuth client. DeepSeek has no OAuth anywhere: API key.
- **Claude Code**: its own CLI sign-in, which already has both modes and keeps the tokens where Claude Code runs with
  them; the console never writes Claude Code's Keychain items (ADR 0004).
- **Codex**: the console's port replaces "the Codex CLI's own login" in `agent-platform` Phase 2; the Codex driver
  hands the tokens to the Codex app-server (`account/login/start` with ChatGPT tokens).
- **Modes**: Codex browser (loopback :1455) and device code; Grok device flow, browser mode opening its complete
  verification address here; Gemini loopback and `codeassist.google.com/authcode` paste; Antigravity loopback (:51121)
  and pasted address; DeepSeek API key.
- **Agents**: the `Agent` list grows to the six, and each has its driver (`docs/specs/agent-platform.md`): Claude Code
  and Codex their own, the other four the Claude Code harness.
- **Data**: accounts keep one table; the agent's value is checked where requests come in, not by a database list, so a
  new agent needs no migration. Keychain items `agent:<agent>:<account id>`.
- **Client secrets**: Google's clients for Gemini and Antigravity carry an OAuth client secret, and this public repo
  holds none. The first sign-in answers 409 `client_secret_missing` and removes the new account it was for; the
  sign-in dialog asks for the secret once, with where it is published, then adds the account and signs it in, and the
  daemon keeps the secret as `oauth-client:<agent>` once an account signs in with it.
- **Leaving a sign-in**: closing a sign-in dialog, or a click outside it, keeps the sign-in waiting in its account's
  row, whose Show link (Claude Code) or Show sign-in opens it again. Delete sign-in, in the dialog or the row, stops it
  and the daemon removes an account that never signed in; one left waiting is removed once its page or link runs out.
- **No link for Google**: Google Gemini and Antigravity sign in in this browser only: Google's sign-in comes back to a
  page on this Mac.
- **Terms**: these sign-ins use each provider's public client of its own CLI or app, as CLIProxy does; `TERMS.md` says
  providers may treat that as against their terms.

## Not required

- **Runs on Gemini, Grok, DeepSeek and Antigravity**: this spec signs their accounts in; their runs are the Claude Code
  harness's (`docs/specs/agent-platform.md`, ADR 0012).
- **Usage bars for the new agents**: they show "No usage yet".
- **Kimi, Copilot, Meta, Devin, Google AI Ultra**: CLIProxy has them; not asked for.

## Safety

No change to what runs can do. The daemon holds the new tokens in the Keychain and memory only; none reaches a run, a
log, a response or the browser. Loopback pages listen on `127.0.0.1`, take one callback with the right `state` and
close (ADR 0003).

## API

`POST /agent-accounts` takes `{ "agent" }` for any of the six. `POST /agent-accounts/:id/logins` takes
`{ "via": "browser" | "link" }`, or `{ "via": "api_key", "api_key" }` for DeepSeek, and answers the account with
`sign_in_link` (`url`, `expires_at`), `sign_in_code` and `sign_in_paste`. `POST /agent-accounts/:id/logins/code` takes
the pasted code or address for link modes that need one, as for Claude Code. Error `port_busy` (409) for a busy
loopback port.

## Seams

- **Unit, per provider, against fake providers**: 2, 3, 4, 6, 8.
- **Backend + SQLite over HTTP with fake providers**: 1, 3, 5, 7, 8, 9.
- **Browser** (Playwright): 1, 3, 4, 5, 7.

## Out of scope

- Agent drivers for Gemini, Grok, DeepSeek and Antigravity: `docs/specs/agent-platform.md` has them.
