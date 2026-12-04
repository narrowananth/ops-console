# Accounts refresh and sidebar usage

**Status:** shipped
**Design:** The Accounts & Privacy screen and the sidebar in `design/ops-console.html` and `design/ops-console-sidebar.html`. Both departures are drawn there: Refresh all and the two-line account card, and the Claude usage panel and its collapsed rail.

## Problem

The operator has several Claude accounts. Their usage is read on a timer, and nothing lets them ask for a fresh number: each account would need its own button, and there is no global one. When a read fails, the card shows nothing, so an expired sign-in only shows when a run fails. The card's four buttons and a switch sit in a column that reads as a pile. In the sidebar only the active account's usage shows, and with the sidebar collapsed no usage shows at all, so the operator opens the Accounts page each time to see where every account stands.

## Behavior

Usage read

1. Refresh all, in the header of the Claude Code accounts list, reads the usage of every signed-in account. An account's Refresh icon reads that account. The button shows a spinner while the read goes, and the header then says "Read just now", and later "Read 3m ago".
2. The timer and Refresh ask about an account at most once in 30 seconds, counting every read of it, a sign-in's too. A Refresh inside that window asks nothing and answers with the numbers kept and when they were read.
3. A Refresh while another read is going waits for it and then runs. It is not dropped.
4. Refresh does not wait out the pause the timer keeps after a failed read. A good read ends that pause, and so does signing in again.
5. An account with a run going is not read: its run reports usage itself. Refresh leaves it as it is. A signed-out account is not read.
6. The last failed read stays on the account with its reason and time, until a good read, a new sign-in or a restart. A sign-in, Re-login included, reads the account's usage at once, after a read going, and ignores the 30 seconds. The card says "Couldn't read usage: <reason> · 2m ago" and keeps the last numbers. The reason is the first line of the failure, 200 characters at most.
7. When the failure says the saved sign-in no longer works, the card says "Sign-in expired. Re-login to read usage again · 2m ago", and Re-login is the card's main button.
8. A failed read shows in every open tab through `account.updated`.

Account card

9. The card has two lines of buttons. The upper line holds text buttons: Sign in for a signed-out account; Show link or Re-login, and Cancel, while a sign-in waits; Re-login and Log out for a signed-in account. The lower line holds icon buttons with a hover hint and a name: Use, only for a signed-in account that is not active; Refresh, for a signed-in account; the Enable switch; Remove. While a sign-in waits the lower line is hidden.
10. Use is disabled with "Enable this account first" for a disabled account. The switch is dimmed with "Sign in first" for a signed-out account, and with "CLIProxy picks the account" under CLIProxy. A disabled account still dims its bars and shows DISABLED.
11. Remove asks first, naming the account.

Sidebar

12. The open sidebar shows a Claude usage panel in place of the active-account card. It lists every signed-in account, A to Z: a short name (the email before the `@`, or the whole email when two accounts share it), a 5-hour and a weekly bar with their percent, ACTIVE on the active account, PICK on the Smart pick while Smart usage is on and more than one account is signed in, and a "!" when the last read failed. A disabled account is dimmed. A bar takes the accent colour from 90% for the 5-hour window and from 80% for the weekly one, as on the Accounts page.
13. Hovering a row shows its email and plan, each window's percent and when it resets, the smart note or "Disabled: skipped by Use, Smart pick and failover", why the last read failed, and when usage was last seen.
14. The panel title opens Accounts & Privacy. The list stops growing at 172 px and scrolls. With no signed-in account the panel is absent. With CLIProxy on, the CLIProxy status stands in, as before, and the collapsed rail shows nothing.
15. The collapsed rail shows each signed-in account as a pair of micro-bars, 5-hour above weekly, the active account ringed and a disabled one dimmed. It holds five accounts, the active one always among them, then "+N". A click opens the list of Behavior 12 and 13 beside the rail. Escape, a click elsewhere or moving to another page closes it; the title opens Accounts & Privacy.

## Settled

- **Window**: 30 seconds per account, counted from the last time the account was asked about, by any read. Only the read after a sign-in ignores it: the credential is new.
- **Order**: reads run one at a time, in the order asked. The timer's read and the one after a sign-in are dropped when a read is going, as before.
- **Held read**: not an error. The answer says it was held, and carries the time of the read it returns.
- **Failure text**: the console cannot see why Claude Code failed beyond its text. A text naming a 401, "unauthorized", "not logged in", a `/login` hint, or a token, session or credential as expired, revoked or invalid reads as an expired sign-in. A bare "expired" does not: a TLS failure says "certificate has expired". Anything else reads as a failed read.
- **Memory**: the failure and the read times are kept in memory. Nothing is stored; no migration.
- **Short name**: the email before the `@`; the full email when two signed-in accounts share it.
- **Colour**: the sidebar uses the Accounts page's thresholds, not the Auto-switch threshold.
- **Remove**: asks first. It did not before.

## Not required

- **Failure history**: only the last failure is kept, and a restart clears it. The next read tells again.
- **Quota percent over time**: still not kept. The bars show the current percent only.
- **A reason for a failure Claude Code words differently**: it reads as "Couldn't read usage" with Claude Code's own text, even when a new sign-in would fix it.

## Safety

No change. A read starts Claude Code under the account's folder with a prompt that never arrives, so nothing reaches the model and no quota is spent. The console never touches the account's token.

## API

### Common

`UsageRead` is `{ accounts: ClaudeAccount[], read_at: string | null, throttled: boolean }`. `read_at` is when the newest of the accounts was last asked about, `null` before any read. `throttled` is true when every account asked about was inside the 30-second window, so the accounts are the numbers already kept.

`ClaudeAccount` carries `usage_error`: `{ message, reason, at } | null`. `reason` is `auth` or `other`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | no such Claude account |

### `POST /agent-accounts/usage-reads`

No body. Reads every signed-in account, waiting behind a read going. Returns `{ data: UsageRead }` with every account.

### `POST /agent-accounts/:id/usage-reads`

No body. Reads one account. Returns `{ data: UsageRead }` with that account.

### WebSocket `account.updated`

Unchanged payload. It also fires when a read fails, so each tab reads the account again and shows the failure.

## UI

- **Accounts & Privacy, Claude Code accounts**: the header holds Refresh all (with "Read just now" beside it), then the two add buttons. The card follows Behavior 9 to 11. Loading, empty and error states are the page's own.
- **Sidebar**: Claude usage panel when open, usage rail and popover when collapsed.

## Rejected

- **A faster timer**: Anthropic answers 429 to a client that asks often, and Claude Code then holds off for minutes. The operator's click is the extra read.
- **An error for a click inside the window**: pressing Refresh twice would look like a failure. It returns the last read instead.
- **Rings in the rail**: two bars read the same as the open panel's, so one picture serves both.
- **One account at a time in the sidebar, with a "see all" link**: it does not answer how to track every account.
- **A hover card of its own**: the browser's hover hint carries the same lines for far less code.

## Glossary

- **Usage read**: asking Anthropic, through Claude Code under an account's folder, for the account's current 5-hour and weekly usage. The console does it on a timer, after a sign-in and on the operator's Refresh.

## Seams

- **Daemon** (`backend/test/agent-accounts.test.ts`, `backend/test/usage-failure.test.ts`): 1 to 7, 8 (the failure is on the listed account). Behavior 5's run going is pinned by the existing test "leaves an account alone while its run goes".
- **Browser** (`frontend/e2e/accounts.spec.ts`, `frontend/e2e/sidebar-usage.spec.ts`): 1, 6, 7, 9 to 15.

## Out of scope

- Quota percent over time, and a per-account spend limit, stay with the Account switch and usage spec.
