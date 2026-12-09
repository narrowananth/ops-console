# Troubleshooting guide

**Status:** shipped
**Design:** none: a docs page in the site's current layout.

## Problem

An operator whose install, start or first run fails sees a message in a terminal, a banner or Accounts & Privacy, and has nowhere to look it up. A user in any timezone should get from install to a first verified Alert without asking anyone. The messages and the fixes exist in the product, and no page ties them together.

## Behavior

1. `/docs/troubleshooting/` exists. The docs sidebar lists it under Help, after "Safety" and before "Run from source", the docs index shows its card, and "Install and update" links to it once.
2. The page has these sections, in this order: Install, Start and stop, Keychain, Permissions, Integrations, and When it is not here.
3. Install covers: an unsupported platform or CPU, a macOS older than 13.5, a failed download, a checksum mismatch (nothing is installed), `ops-console: command not found` because `~/.local/bin` is not on the PATH, and the Intel Homebrew on an Apple silicon Mac.
4. Start and stop covers: `ops-console start` not answering within 15 seconds (read the log tail it prints, and raise the wait with `OPS_CONSOLE_START_TIMEOUT_MS`), a port already in use (start again with `OPS_CONSOLE_PORT`), another daemon already running on the data folder, launchd refusing to load the job with `Bootstrap failed: 5: Input/output error` (run `ops-console stop`, then `ops-console start`), and an update that fails (run `ops-console update`).
5. Keychain covers: the banner that shows after a Keychain wait of 10 seconds (answer the Mac's password prompt), a run or step that fails after 60 seconds with `keychain_timeout` (answer the prompt, then retry the run or step), the same failure after 90 seconds during an update (the Keychain handover keeps running, so wait and retry), and a Handover refusal on Accounts & Privacy (the Mac may ask for the login password once per item until the previous version's folder is fixed or removed and the console restarts).
6. Permissions covers Full Disk Access off: the agent cannot read protected folders until the operator opens System Settings from Accounts & Privacy, switches Ops Console on under Full Disk Access, and runs `ops-console stop` and `ops-console start`.
7. Integrations covers: Connect saying a program is not installed, with or without Homebrew (install it, then Connect again), Install on a program row failing (run the `brew install` command in a terminal for the whole message), and an integration that reads `no signed-in Claude account` (Reconnect on the Connector or the MCP Server registers it in the Claude Code folder runs use).
8. Each entry is a `###` heading with the symptom, then the message the product shows in a code span, the cause in one sentence, and the fix as a command or numbered steps. No tables.
9. A message is quoted only when the product shows it. The page makes no claim about a stale version after `brew upgrade` or a missing `claude` binary.
10. When it is not here: run `ops-console status`, copy the last lines of `~/Library/Logs/ops-console/daemon.log`, note the version, and open an issue on the issue tracker. It says to remove secrets and customer data first, since the repo is public.
11. The site build still passes: every page builds, every internal link has a page, and no page loads anything from a third party.

## Settled

- **Areas**: install, start and stop, Keychain, Permissions, Integrations. Claude account sign-in stays on the Claude accounts page.
- **Terms**: Keychain wait, Keychain handover, Handover refusal and Connector program as the glossary defines them.
- **Glossary**: no new term.
- **Source of messages**: the product's own text at the time of writing. The page quotes the short, stable ones.

## Not required

- **Links from the app.** Accounts & Privacy and the Keychain banner do not link to the guide.
- **A test that keeps the quoted messages true.** The site test pins the page, its place and its links. Review compares the text with the product.

## Safety

No change.

## Rejected

- **Tables of symptom, cause, fix**: a row cannot hold a command or steps, and has no anchor to link.
- **One page per area**: five short pages scatter a search, and the sidebar grows by five.
- **Linking the guide from the app now**: a frontend change that needs its own states and tests.
- **A drift test on quoted messages**: the messages live in several packages, and the test would break on a rewording with no operator effect.

## Seams

- **Node test** (site build test, existing): 1, 2 and 11. It builds the site and checks the page's place in the docs order, that "Install and update" links it, that the six section headings exist in order, and the existing link and third-party checks.
- **Read in review**: 3 to 10. The reviewer compares each entry with the message and fix in the product.

## Out of scope

- Links from Accounts & Privacy and the Keychain banner to this guide.
- A sample repo and a video walkthrough.
- Google OAuth verification and release signing.
