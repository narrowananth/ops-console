# Accounts refresh and sidebar usage

**Status:** shipped
**Design:** The Accounts & Privacy screen and the sidebar in `design/ops-console.html` and `design/ops-console-sidebar.html`. Both departures are drawn there: Refresh all and the two-line account card, and the Claude accounts button, its collapsed gauge and the popover.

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

12. The open sidebar shows one card in the footer, styled like the agent runs card. It shows the active account's initial in a circle and its short name (the email before the `@`, or the whole email when two accounts share it), counts the accounts ("4 accounts"), and draws its 5-hour and weekly windows as two labelled bars with their percent ("5-hour 76%", "Weekly 58%"). A window at 90% (5-hour) or 80% (weekly) turns its bar and percent to the accent, and the initial with it. A dot takes the accent colour from 90% of the 5-hour window. With no active account it reads "No active account". With no account at all the button is absent.
13. Clicking the button opens a popover beside the sidebar, like the agent runs one: it starts 8px past the sidebar's edge and never overlaps it. The header is one row: "Claude accounts" with the count, then Refresh all (spinner while it reads) and an icon link to Accounts & Privacy. A slim line under it says "Reading…", "Read 2m ago", the error, or, before any read, "Usage seen 2m ago". Escape, a click outside and moving to another page close the popover, and Escape returns focus to the button. A confirm question inside takes the Escape first.
14. The popover lists every account, however many, in a list that scrolls under the fixed header: the active account first, then the Smart pick, then the rest A to Z. A row shows the label, the plan, ACTIVE, PICK or DISABLED, the 5-hour and weekly bars with percent and reset, the smart note and when usage was seen, and why the last read failed, as the card does. Its icon buttons are Refresh (this account), Use (not for the active account, disabled for a disabled one) and the Enable switch, which asks first when it would disable the active account. A signed-out account says "Not signed in" with a Sign in link to Accounts & Privacy; an account signing in says so, with a link to Open Accounts.
15. With the sidebar collapsed the button is a gauge icon, an arc with a needle drawn like the other rail icons, with a dot at its corner. The dot takes the bars' colours: dark, and the accent once the active account's 5-hour window is at 90% or its weekly window at 80%. The tooltip gives the active account's numbers and resets and the count. A click opens the same popover beside the rail.
16. With CLIProxy on, the open card reads "CLIProxy" with its status in place of the count, and "Picks the account" in place of the bars, and the collapsed dot shows the status, accent when CLIProxy does not answer. The popover's status line says CLIProxy picks the account and tracks the quota; Refresh all, Use, Refresh and every switch are dimmed with "CLIProxy picks the account".

Auto-switch threshold

17. The threshold is a whole number from 1 to 100. The input takes digits only: no minus sign, decimal point or exponent, typed or pasted. While the number is outside 1 to 100 the input shows "The threshold must be a whole number from 1 to 100." Blur or Enter clamps it into range and saves it; an empty box goes back to the saved value and sends nothing. The hover hint says "1 to 100".
18. `PATCH /settings` refuses any other threshold, such as 0, 101, 95.5 or a string, with `validation_failed` and a message that names the setting and the threshold. The saved value stays.

## Settled

- **Window**: 30 seconds per account, counted from the last time the account was asked about, by any read. Only the read after a sign-in ignores it: the credential is new.
- **Order**: reads run one at a time, in the order asked. The timer's read and the one after a sign-in are dropped when a read is going, as before.
- **Held read**: not an error. The answer says it was held, and carries the time of the read it returns.
- **Failure text**: the console cannot see why Claude Code failed beyond its text. A text naming a 401, "unauthorized", "not logged in", a `/login` hint, or a token, session or credential as expired, revoked or invalid reads as an expired sign-in. A bare "expired" does not: a TLS failure says "certificate has expired". Anything else reads as a failed read.
- **Memory**: the failure and the read times are kept in memory. Nothing is stored; no migration.
- **Short name**: the email before the `@`; the full email when two accounts share it.
- **Colour**: the sidebar uses the Accounts page's marks (90% and 80%), not the Auto-switch threshold. The rail dot uses the bars' colours too.
- **Threshold**: 1 to 100, whole numbers.
- **Popover**: shared with the agent runs tray, which it makes start 8px past the sidebar's edge as well; before, the tray began 6px inside it.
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
- **Sidebar**: the Claude accounts button, a pill open and a gauge collapsed, and its popover.
- **Popover**: the header is one row with the title, the count, Refresh all and the link out, and a status line under it; the list holds a row per account, in the card's states: signing in, signed out, signed in, disabled, a failed read, CLIProxy. Loading and error follow the account list's own.

## Rejected

- **A faster timer**: Anthropic answers 429 to a client that asks often, and Claude Code then holds off for minutes. The operator's click is the extra read.
- **An error for a click inside the window**: pressing Refresh twice would look like a failure. It returns the last read instead.
- **A list in the open sidebar**: ten accounts do not fit beside the nav; a popover has the room and is how the agent runs tray already works.
- **Micro-bars in the collapsed rail**: they did not read; one gauge icon opens the full list.
- **One account at a time in the sidebar, with a "see all" link**: it does not answer how to track every account.
- **Hover cards on a row**: the popover shows what the hover hint did, in the row.

## Glossary

- **Usage read**: asking Anthropic, through Claude Code under an account's folder, for the account's current 5-hour and weekly usage. The console does it on a timer, after a sign-in and on the operator's Refresh.

## Seams

- **Daemon** (`backend/test/agent-accounts.test.ts`, `backend/test/usage-failure.test.ts`): 1 to 7, 18, 8 (the failure is on the listed account). Behavior 5's run going is pinned by the existing test "leaves an account alone while its run goes".
- **Browser** (`frontend/e2e/accounts.spec.ts`, `frontend/e2e/sidebar-usage.spec.ts`): 1, 6, 7, 9 to 17.

## Out of scope

- Quota percent over time, and a per-account spend limit, stay with the Account switch and usage spec.
