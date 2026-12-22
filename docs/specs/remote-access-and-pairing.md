# Remote access and pairing

**Status:** shipped
**Design:** none. A new Remote access tab on Settings, laid out like the other tabs, and a Pair page served to other machines. The design has neither.

## Problem

The console answers only on `127.0.0.1` ([ADR 0003](../adr/0003-local-only-server.md)). The operator can watch a run, answer an Approval or read an Alert only from a browser on the machine the daemon runs on. When the daemon runs on a desktop at home or a box under the desk, they cannot follow it from a laptop on the same network or on their tailnet.

The session token today is new at every daemon start and sits in the runtime file. That fits a browser on the same machine, which `ops-console open` signs in again after a restart. It does not fit a laptop elsewhere: that laptop can't read the runtime file. And the token grants everything, the terminal included, so the operator can't hand out a narrower one.

The operator approved rewriting ADR 0003 (2026-12-21). Loopback stays the default. Remote access is opt-in, and every other machine pairs once with a one-time code and gets a token limited to the Scopes picked for it.

## Behavior

Turning it on

1. Remote access is `off` on every install and after this update. The daemon then listens only on `127.0.0.1` at its port, as today. No new port opens, and nothing reads or writes the tailnet. SSH hosts ([ssh-remote-hosts](ssh-remote-hosts.md)) build on this and add their own exception.
2. A Loopback client, and nothing else, sets Remote access, on the Remote access tab or with `ops-console remote off|lan|tailscale`. The setting survives restarts and updates.
3. `lan` opens a second listener, the Remote port (by default the daemon's port plus one, so 4546), on every interface. Plain HTTP. The Remote access tab and the CLI show each address it answers on: LAN addresses and the Tailscale `100.x` address when Tailscale runs. Pairing codes and Device tokens cross the network unencrypted, and the tab says so in one line beside the choice.
4. `tailscale` opens the Remote port on `127.0.0.1` only and runs `tailscale serve --bg --https=443 http://127.0.0.1:<remote port>`. The tab and the CLI show the HTTPS address, `https://<machine>.<tailnet>.ts.net`. Only devices on the operator's tailnet reach it, and the certificate is Tailscale's.
5. `tailscale` with Tailscale not installed, stopped or signed out, or a tailnet without HTTPS certificates fails at once with the reason and how to fix it ("Tailscale Serve needs HTTPS enabled on the tailnet. Enable HTTPS certificates in the Tailscale admin console's DNS page."). The mode stays as it was.
5a. The daemon finds the `tailscale` CLI on the login PATH, else in Tailscale's usual places: on macOS Homebrew's `/opt/homebrew/bin` and `/usr/local/bin`, and the app's own binary, `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (or under `~/Applications`), which works as the CLI for the standalone and App Store builds; on Linux `/usr/bin`, `/usr/local/bin` and `/snap/bin`; on Windows `Tailscale\tailscale.exe` under Program Files. It looks again at each use, so installing Tailscale needs no restart.
5b. Tailscale is a program the console installs, listed under On this machine with the Connector programs: on macOS Homebrew's `tailscale-app` cask, on Windows winget's `Tailscale.Tailscale`, on Fedora and Arch the distribution's `tailscale` package through the console's `sudo` while Administrator access is on. Elsewhere on Linux the tile shows `curl -fsSL https://tailscale.com/install.sh | sh` to run by hand.
5c. When `tailscale` fails because Tailscale is missing, stopped or signed out, the tab shows a Tailscale card in place of the error line. The card says what Tailscale is for here, then the next step:
    - Missing: Install Tailscale, the installer's last line while it runs, and on failure the reason, its last lines and the command to run by hand. Once installed, the card reads Tailscale's state again.
    - Stopped or signed out: on macOS, Open Tailscale (the app, where the operator allows the network extension, signs in and connects); on Linux `sudo systemctl enable --now tailscaled` and `sudo tailscale up`; on Windows the Start menu or `tailscale up`.
    - Check again reads the state. Once Tailscale runs and is signed in, it turns Remote access on through Tailscale; a remaining failure (HTTPS off, port 443 taken) shows as the error line with Try again.
6. On a start in `tailscale` mode the daemon checks that the Serve route still points at its Remote port and sets it again when it does not. A failure there leaves the Remote port listening on loopback with nothing forwarding to it. The tab shows the failure with Try again.
7. `off` closes the Remote port, closes every remote socket, and in `tailscale` mode removes the Serve route this console added. A route on 443 that points elsewhere is left alone. Paired devices stay paired and work again when Remote access comes back, unless revoked or expired.
8. A Remote port taken by another process fails the change with "port <n> is in use". The operator sets another port on the tab or with `ops-console remote lan --port <n>`.

The Remote port is never loopback-trusted

9. The daemon's own port keeps its rules: it listens on `127.0.0.1` and takes the session token, as today. The Remote port never accepts the session token, whatever address a request comes from. On the Remote port, `tailscale serve` traffic arrives from `127.0.0.1`, so the daemon decides trust by which listener a request reached, never by its address or a forwarded header.
10. On the Remote port every `/api` request needs a Device token, and every socket needs a Socket ticket. A missing, wrong, revoked or expired one gets 401 `unauthorized`. The Remote port serves the built UI and the Pair page to anyone, as the daemon's port does today. A request with neither credential reads nothing else.
11. The Remote port answers no route the Hosted bridge, `mcp-exec`, the Console relay or the Console tools bridge use. Those stay on loopback and on their own credentials. The Console relay and CLIProxy stay on `127.0.0.1`.

Pairing

12. A Loopback client makes a Pairing code on the tab (Pair a device) or with `ops-console pair [--scope <scope>]… [--name <label>]`. The operator picks Scopes: `read` is always on, and the others start off. The code is valid for 10 minutes and works once. The tab shows it as a QR code, a pairing link `<remote address>/pair#code=<secret>` with Copy, and a 10-character code to type. The CLI prints the same three, the QR as terminal blocks. Making a code with Remote access `off` is refused: "Turn on Remote access first". SSH hosts ([ssh-remote-hosts](ssh-remote-hosts.md)) add `ops-console pair --ssh` on top of this.
13. The pairing link carries a 32-byte secret in the URL fragment, so it never reaches a server log or a proxy. The typed code is 10 characters from a 32-letter alphabet without look-alikes. Either one pairs.
14. Opening the pairing link, or the Remote port's address with no Device token, shows the Pair page: the machine's name (from the address the browser reached: `devbox` for `devbox.example-tailnet.ts.net`, the IP address on `lan`, so the page needs no call to name it), a code field (filled from the link), a device name (filled from the browser and OS, editable) and Pair. Pair swaps the code for a Device token, stores it in that browser, removes the fragment from the address bar and opens the console.
15. A wrong, used or expired code gets 401 `pairing_code_invalid`, with nothing about which of the three. After 10 wrong codes in a minute on the Remote port, every pairing attempt gets 429 `rate_limited` for the rest of that minute. Codes still waiting are not used up by wrong guesses.
16. Pairing writes a Paired device: its name, Scopes, the route it paired through (`lan` or `tailscale`), when, its address and browser. Every Loopback client gets a Desktop alert "<name> paired with Remote access" (when Session notifications include notifications), and the tab's list gains the row at once.
17. Pairing codes live in daemon memory. A restart voids every code not yet used. A code made on the tab is shown once and never listed again.

Approval for new devices (t3code's Require approval for new devices)

17a. Require approval for new devices is off by default. A Loopback client turns it on or off with the switch on the Remote access tab or `ops-console remote approval on|off` (`PATCH /remote-access`). Devices already in stay in, and devices waiting keep waiting, whichever way it changes.
17b. With it on, a device that pairs is a Pending device. Pairing still answers its Device token, but its device is `pending` with a Verification code (8 characters, `K7QF-M2XP`, made from the token's hash) and the time its wait ends. The device shows "Waiting for approval on <machine>", the code, the time left and Cancel. It asks every 2 seconds whether it got in.
17c. A Pending device may call only `GET /remote-access`, `GET /health` and `DELETE /paired-devices/<its id>` (Cancel). Every other route answers 403 `approval_pending`, and `POST /socket-tickets` too, so it opens no socket.
17d. Each Loopback client gets a card at the bottom right of any page, "A device wants to connect", with the device's name, Scopes, the code, the time left, Approve, Deny and Review (opens the Remote access tab), and a Desktop alert when Session notifications include notifications. The tab lists it under Waiting for approval with the same code and buttons. The sidebar chip counts it: "Remote access on · 1 device · 1 waiting".
17e. Approve (`POST /paired-devices/:id/approve`, Loopback only, or `ops-console devices approve <code-or-id>`) lets the device in: it opens the console within 2 seconds. Approving a device that is not waiting answers 409 `invalid_state`; a wait that already ended answers 404.
17f. Deny (`DELETE /paired-devices/:id` on a Pending device, or `ops-console devices deny <code-or-id>`) removes it. Cancel on the device does the same. A wait not approved within 10 minutes ends the same way. The device's next request gets 401, and its page goes back to the Pair page with "<machine> did not let this device in, or the 10 minutes ran out. Make a new code there."
17g. The CLI takes a Verification code in any case, with or without the dash, or a device id. A code two waiting devices show approves or denies neither, and says so.
17h. Every request, approval and denial writes an Action Log row. `paired_device.changed` carries what happened: `paired`, `requested`, `approved`, `denied`, `renamed`, `revoked` or `removed`.
17i. With approval off, a device that pairs is active at once, as before, and every Loopback client gets the Desktop alert "<name> paired with Remote access".

Paired devices

18. A Paired device sends its Device token as `Authorization: Bearer` on every `/api` request. To open `/ws`, `/browser/:tabId`, `/processes/:id`, `/terminals` or the Inspector's socket, it first asks `POST /api/socket-tickets` and opens the socket with the ticket as the second subprotocol, where a Loopback client puts its session token. A ticket lasts 30 seconds, opens one socket, and the socket it opens dies with the Device token.
19. Each route and socket names the Scope it needs (Settled, Scopes). A request from a Paired device without that Scope gets 403 `scope_missing`, with the Scope's name. A route that names no Scope refuses every Paired device. Loopback clients hold every Scope.
20. The page on a Paired device shows only what its Scopes allow: no composer without `sessions`, no Terminals dock or Browser panel input without `terminal`, no Connection or Integration actions without `connections`, read-only Settings without `settings`. Hidden controls are a convenience. The daemon's 403 is the rule.
21. A Device token unused for 30 days expires. Any request with it extends that, written at most once a minute. An expired device shows as Expired on the tab until removed. Its browser gets the Pair page.
22. Revoke on the tab, or `ops-console devices revoke <id>`, ends a Paired device at once: its next request gets 401, its open sockets close within a second, and its browser shows the Pair page. A revoked device can pair again only with a new code.
23. A Paired device can sign itself out (Forget this console, in the sidebar's account card). That revokes its own Device token. It cannot list, rename or revoke other devices, make a Pairing code or change Remote access.
24. The tab lists every Paired device: name, Scopes, route, Verification code, created, approved (when later than created), last seen, last address, and state (Active, Expired, Revoked). Pending devices list apart, above it. Each row offers Rename, Revoke and, for Expired or Revoked rows, Remove. Changing a device's Scopes needs a new pairing: Revoke, then pair again.
25. `ops-console devices` prints the same list, a Pending device with the time its wait has left. `ops-console remote` prints the mode, the Remote port, its addresses, how many devices are active and waiting, and whether approval is required.

What a Paired device sees and does

26. Masking holds for every client. Each `/api` response and WebSocket event a Paired device gets passes through the same masking as a Loopback client's. A Masked field typed on a Paired device sends the value to the daemon. Over `lan`, which is plain HTTP, a Masked field refuses on a Paired device with 403 `secret_needs_https` and reads "Type this secret on <machine>, or reach the console through Tailscale". A route marks the body fields that hold a Masked field's value, so a body without one (renaming a Connection) goes through. The agent's request stays open for a Loopback client.
27. Sign-ins that return to a loopback address (Codex, Gemini, Grok and Antigravity accounts, the Google Connectors, a hosted MCP server's Daemon sign-in) finish only in a browser on the console's machine. On a Paired device the button reads "Sign in on <machine>". Sign-in by link and device-code sign-ins (Claude accounts, Outlook, Teams) work from any device.
28. Actions that open something on the machine (the Finder folder dialog on Repos, Open folder, Open in browser app, an Output file's Reveal) run on the console's machine and say so in their Tip when clicked from a Paired device. A Paired device imports a Repo by path or Git address.
29. A Paired device's Desktop alerts and sounds work as in a local browser, set per browser.
30. A client never falls back to loopback. A Paired device that cannot reach its console shows "Can't reach <machine>" with Retry, and never tries `127.0.0.1`, which names its own machine. A Device token is sent only to the address it paired with. A device paired over HTTPS never sends it over plain HTTP.

What must not regress

31. With Remote access `off`, the console behaves as today: one loopback listener, the session token, `ops-console open`, the Inspector, the CLI, the Hosted bridge and every helper unchanged.
32. Two clients at once, one local and one remote, see the same Sessions, runs and events live. A message sent from either shows in both.
33. A reload on a Paired device mid-stream keeps its Device token and picks the stream up as a local reload does.

## Settled

- **Remote port**: a second listener, never the daemon's own port. Trust follows the listener, so the proxy of `tailscale serve` (which connects from `127.0.0.1`) can't pass as a Loopback client. Default port: the daemon's plus one. Setting `remote_access.port` changes it.
- **Scopes**: `read`, always held: everything the UI shows, masked. `sessions`: start, message, stop, retry and delete Sessions, answer Approvals and questions, git, PR actions, Monitor actions (Verify, Review, Fix, Scan). `connections`: Connections, Connectors and MCP Servers, add, edit, check, sign in, disconnect, delete; a Session's Setup tools work from any device with `sessions`, since the agent runs them. `terminal`: the Terminals dock, Session processes, Browser panel input and the Inspector. `settings`: Settings, Agent accounts, Usage, Privacy deletes, updates, Remote access excluded.
- **Loopback only**: setting Remote access, making Pairing codes, listing, renaming and revoking other devices, and `POST /daemon/stop`, which only the CLI calls. Only someone at the machine hands out access.
- **Administrator access** (`/machine/admin`, [ADR 0015](../adr/0015-administrator-access-by-default.md)) needs `settings`, and its password is a Masked field.
- **Machine name**: a Paired device names the console's machine by the address it reached (the Host it sent), not the machine's hostname. A Loopback client sees the hostname.
- **Device token**: 32 random bytes, base64url, shown once to the browser that paired. The daemon keeps only its SHA-256.
- **Socket ticket**: 32 random bytes, held in memory, 30 seconds, one socket.
- **Pairing code**: 10 minutes, one use, in memory. A link secret and a typed code, both made for each pairing.
- **Idle expiry**: 30 days since last use. No hard lifetime.
- **Rate limit**: 10 wrong codes a minute for the whole Remote port. A per-address limit would let `tailscale serve`, where every request comes from loopback, through.
- **Device names**: from the browser's user agent, edited on the Pair page and by Rename. Not part of authorization.
- **Masked field over `lan`**: refused on a Paired device with 403 `secret_needs_https`.
- **Tailscale port**: 443. `--https-port` for a tailnet where 443 is taken is Out of scope.
- **Migration**: one new table and one settings key. Migration 0085 adds `approved_at`; rows paired before it count as approved when they were made.
- **Approval** (from t3code): off by default; 10-minute wait; a code shown on both screens; only a Loopback client approves or denies (t3code also lets another paired device approve; see Rejected). The guards are t3code's: a pending device reaches nothing but its own status and Cancel, and a wait that ends voids the pairing.
- **Verification code**: 8 characters of Crockford's base32 from the first bytes of the token's SHA-256. It names a device to the operator, not a credential.

## Not required

- **Exact last-seen**: written at most once a minute. The tab may show a time up to a minute old.
- **A code across a restart**: an unused Pairing code dies with the daemon. The operator makes another.
- **Socket ticket replay across a restart**: tickets are in memory, so a restart voids them and the client mints a new one.
- **Choosing the fastest route**: a Paired device keeps the address it paired with. Learning several routes per machine, as t3code does, is not done.
- **Remote access while the machine sleeps**: a sleeping machine answers nothing. Keep-awake is in [service-health-and-doctor](service-health-and-doctor.md).

## Safety

Reaching the console is reaching the machine. The terminal is a shell as the operator. The agent runs commands as the operator with no sandbox ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)), with administrator access where the operator granted it ([ADR 0015](../adr/0015-administrator-access-by-default.md), PR #201). It holds every Connection whose Access Level is not none. Remote access lets other machines in, so each case below is settled here rather than left to review.

- **Who can reach it.** `off`: nobody but processes on this machine, as today. `tailscale`: devices on the operator's tailnet, over HTTPS, and only once paired. `lan`: anyone on the same network can reach the Remote port. Without a Device token they get the static UI, the Pair page and nothing else.
- **What pairing guards.** A Pairing code is the one way in, made only by a Loopback client, valid 10 minutes, once. The link secret has 256 bits. The typed code has 50 bits, behind a limit of 10 guesses a minute for the whole port, so guessing a live code before it expires is out of reach.
- **What a Scope narrows, and what it doesn't.** Scopes narrow the routes a Paired device may call. They do not narrow the agent. A device with `sessions` can start a Session in Full access and ask the agent to run any shell command, read any file, change a Connection's data within its Access Level or use administrator access. So `sessions` without `terminal` keeps the operator's own terminal out of reach, and nothing more. The Remote access tab says this beside the `sessions` box: "The agent can run commands on <machine> for this device."
- **`read` shows what the operator sees.** Transcripts, the Action Log, Reports, Samples, diffs, file contents the agent read, Output files and Browser panel frames. Masking covers stored secrets in text. Browser panel frames, screenshots and binary Output files are not masked ([ADR 0004](../adr/0004-secrets-in-keychain.md)), so a `read` device can see a secret shown in a page.
- **Secrets never leave by a new path.** The Keychain is read only by the daemon. No route sends a stored secret to any client. A Masked field over plain HTTP is refused on a Paired device.
- **Plain HTTP on `lan`.** Anyone who can watch the network can take a Device token in flight and use it until revoked or idle for 30 days. The tab says so and recommends Tailscale. A device paired over HTTPS never sends its token over HTTP.
- **Who hands out access.** Only a Loopback client or the CLI makes codes, changes Remote access and revokes others. A Paired device can only end itself. Every pairing raises a Desktop alert in each local browser.
- **The agent and remote access.** A run's commands can read the runtime file and call the loopback API as the operator (ADR 0003, ADR 0006), so a steered run could turn Remote access on and make a Pairing code. The console doesn't stop that, as it stops no other command. Each change of Remote access and each pairing writes an Action Log row and raises the Desktop alert, so the operator sees it happen. The console's own tools (Setup tools, Session tools) get no remote access or pairing tool.
- **PROD Connections.** No change. A Connection's Access Level governs every run the same way, whichever device started it. The rule that a command writing to production is the operator's to run holds for remote operators too.
- **Revoke is immediate.** Revoking closes the device's sockets and refuses its next request. Turning Remote access `off` closes every remote socket and the port.
- **No loopback fallback.** A client never sends a Device token anywhere but the address it paired with, and never retries on `127.0.0.1`.
- **Logs.** No Pairing code, link secret, Device token or Socket ticket reaches the daemon log, the Action Log or a WebSocket payload. Log lines name devices by id and name.

## Database

```sql
CREATE TABLE paired_devices (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,   -- SHA-256 of the Device token, hex; the token itself is never stored
  scopes text NOT NULL,              -- JSON array of Scope names; always holds "read"
  route text NOT NULL,               -- 'lan' or 'tailscale': how it reached the Remote port when it paired
  user_agent text,
  last_address text,                 -- the address its last request came from; loopback for tailscale
  created_at text NOT NULL,
  last_seen_at text NOT NULL,
  revoked_at text,                   -- set by Revoke or Forget this console; expiry is read from last_seen_at
  approved_at text                   -- null while the device waits for approval (migration 0085)
);
CREATE INDEX paired_devices_seen_idx ON paired_devices (last_seen_at);
```

Settings key `remote_access`: `{ "mode": "off" | "lan" | "tailscale", "port": number | null, "require_approval": boolean }`, default `{ "mode": "off", "port": null, "require_approval": false }` (null: the daemon's port plus one).

## API

### Common

A route marked Loopback only refuses a Paired device with 403 `loopback_only`.

`PairedDevice`:

```json
{
  "id": "dev_…",
  "name": "MacBook Air · Safari",
  "scopes": ["read", "sessions"],
  "route": "tailscale",
  "state": "active",            // pending, active, expired or revoked
  "verification_code": "K7QF-M2XP",
  "approval_expires_at": null,  // when a pending device's wait ends
  "approved_at": "…",
  "created_at": "…",
  "last_seen_at": "…",
  "last_address": "192.0.2.10",
  "current": false              // true for the device asking
}
```

`RemoteAccess`:

```json
{
  "mode": "tailscale",
  "port": 4546,
  "addresses": ["https://devbox.example-tailnet.ts.net"],
  "error": null,                // why the last change or start check failed, else null
  "active_devices": 2,          // null for a Paired device
  "pending_devices": 0,         // null for a Paired device
  "require_approval": false,
  "machine": "devbox",          // the console's machine: its hostname for a Loopback client, from the Host it reached for a Paired device
  "device": null                // the Paired device asking (PairedDevice, current true), null for a Loopback client
}
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 401 | `unauthorized` | No credential, wrong one, revoked or expired Device token, used or old Socket ticket |
| 401 | `pairing_code_invalid` | Wrong, used or expired Pairing code |
| 403 | `scope_missing` | The Paired device lacks the route's Scope; `message` names it |
| 403 | `loopback_only` | A Paired device called a Loopback-only route, or a route that names no Scope |
| 403 | `approval_pending` | A Pending device called anything but its status or Cancel |
| 403 | `secret_needs_https` | A Paired device sent a Masked field's value over `lan` |
| 409 | `remote_access_off` | Pairing code asked for while Remote access is `off` |
| 409 | `port_in_use` | The Remote port is taken |
| 424 | `tailscale_unavailable` | Tailscale not installed, stopped or signed out, or HTTPS off on the tailnet; `message` says which, and `GET /remote-access/tailscale` gives the state |
| 429 | `rate_limited` | Ten wrong codes in the last minute |

### `GET /remote-access`

Any client with `read`. `{ data: RemoteAccess }`. A Paired device gets `active_devices` null and its own row in `device`.

### `PUT /remote-access` (Loopback only)

Body `{ "mode": "off" | "lan" | "tailscale", "port"?: number }`. Applies the mode, then answers `{ data: RemoteAccess }`. Errors: `port_in_use`, `tailscale_unavailable`, 400 `validation_failed`.

### `GET /remote-access/tailscale` (Loopback only)

Reads Tailscale's state now, for the Tailscale card. Answers `{ data: { "state": "missing" | "stopped" | "signed_out" | "running", "detail": string | null, "platform": "darwin" | "linux" | "win32" } }`. `detail` holds the CLI's failure when it gave no clearer state. A CLI that is there but cannot answer, as the macOS app before its first start, reads as `stopped`.

### `POST /remote-access/tailscale/open` (Loopback only)

Opens Tailscale's app on macOS (`open -a Tailscale`). 204. 424 `tailscale_unavailable` on another OS or with Tailscale not installed.

### `PATCH /remote-access` (Loopback only)

Body `{ "require_approval": boolean }`. Answers `{ data: RemoteAccess }`.

### `POST /pairing-codes` (Loopback only)

Body `{ "scopes": ["sessions", "terminal"], "label"?: "Laptop" }`. `read` is added. Answers 201:

```json
{ "data": { "code": "K7QF-M2XP-9H", "link": "https://devbox.example-tailnet.ts.net/pair#code=…", "expires_at": "…", "scopes": ["read", "sessions", "terminal"] } }
```

### `POST /pairings`

On the Remote port only, no credential. Body `{ "code": "…", "name": "MacBook Air · Safari" }`. Answers 201 `{ data: { "token": "…", "device": PairedDevice } }`. The token appears in this answer and nowhere else. Errors: `pairing_code_invalid`, `rate_limited`.

### `POST /socket-tickets`

A Paired device, any Scope. A Loopback client gets 409 `invalid_state`: it opens sockets with its session token. Answers 201 `{ data: { "ticket": "…", "expires_at": "…" } }`. The socket it opens checks its route's Scope at the upgrade.

### `GET /paired-devices` (Loopback only)

`{ data: PairedDevice[] }`, newest first.

### `PATCH /paired-devices/:id` (Loopback only)

Body `{ "name": "…" }`. Answers `{ data: PairedDevice }`.

### `POST /paired-devices/:id/approve` (Loopback only)

Lets a Pending device in. Answers `{ data: PairedDevice }`. 409 `invalid_state` when it is not waiting, 404 when its wait ended.

### `DELETE /paired-devices/:id`

Loopback only, except a Paired device deleting itself (`current`). Revokes an active device, denies a pending one (or cancels, from the device itself), removes an expired or revoked one. 204.

### WebSocket `remote_access.changed`

Server to client, to every client, when the mode, port, addresses or error change: `RemoteAccess` without `active_devices` for Paired devices.

### WebSocket `paired_device.changed`

Server to client, to Loopback clients only: `{ "id", "state", "change", "name" }` when a device pairs, asks for approval, is approved, denied, renamed, revoked, removed or expires.

## UI

- **Settings, Remote access tab** (Loopback client): the mode as three choices (Off, This network, Tailscale), each with one line on who can reach it. Below it the addresses with Copy, the Tailscale card (5c) or the error with Try again, Pair a device, and the Paired devices list. Pair a device opens a panel with Scope checkboxes and their one-line meanings, the `sessions` warning, then the QR, link and code with a 10-minute countdown. Empty list: "No devices paired." Loading and error states as on other tabs.
- **Same tab on a Paired device**: the mode and address, read-only, this device's own Scopes, and Forget this console.
- **Sidebar**: on a Loopback client with Remote access on, a chip in the footer, "Remote access on · 2 devices", opening the tab. On a Paired device the footer names the machine with a Remote chip.
- **Pair page**: the machine's name, the code field, the device name, Pair. Errors under the field. On `lan` it notes the connection isn't encrypted. After a denial or an ended wait it says so above the field.
- **Waiting for approval** (on a Pending device): the machine, the Verification code, the time left and Cancel.
- **Approval**: the Require approval switch on the tab; Waiting for approval rows with Approve and Deny; the request card on every local page; the waiting count in the sidebar chip.
- **Disconnected**: on a Paired device, a banner "Can't reach <machine>" with Retry, in place of the restart panel.
- Controls a device's Scopes don't cover are hidden. Sign-in buttons that need the machine's own browser read "Sign in on <machine>".

## Rejected

- **Bind the daemon's own port to every interface**: one listener, but `tailscale serve` connects from loopback, so loopback could no longer mean "this machine", and every request would have to be judged by address.
- **Judge trust by `X-Forwarded-For` or Tailscale's identity headers**: any local process can send those headers to the daemon's port.
- **The session token for remote clients**: it changes at every start, grants everything and lives in a file other machines can't read.
- **A relay of the console's own, as T3 Connect**: needs an account service, a tunnel and a hosted relay. Tailscale gives the route without one.
- **Self-signed HTTPS on `lan`**: every browser warns until the operator installs a certificate authority. Tailscale already gives a trusted certificate.
- **DPoP-bound tokens**: binds the token to a key the browser holds, so a stolen token alone fails. More than this change needs while Tailscale gives HTTPS. Left for later (Out of scope).
- **Pairing and revoking from any device with a management Scope**: t3code allows it. Here only someone at the machine hands out access.
- **Approving a Pending device from another paired device**: t3code allows it. Same reason: approval is the person at the machine checking the code.
- **Homebrew's `tailscale` formula on macOS**: it installs the CLI and `tailscaled` without a password, but `tailscaled` must run as root, so the operator would still need `sudo brew services start tailscale`, and there is no app to sign in from. The `tailscale-app` cask brings the app, its network extension and its sign-in window. Its installer asks for an administrator password once, which the console's `sudo` answers while Administrator access is on; with it off, the install fails with sudo's reason and the card shows the command to run in a terminal.
- **Running `tailscale.com/install.sh` from the console**: it would run a downloaded script as root. The console installs only through fixed routes, so the script is shown to copy.
- **Cookies for the Device token**: they ride with every request the browser makes, so a page on another site could use them. A header sent by the console's own code doesn't.

## Glossary

- **Remote access**: the setting that lets machines other than the console's own reach it: `off` (the default, loopback only), `lan` (the Remote port on every interface, plain HTTP) or `tailscale` (the Remote port behind Tailscale Serve, HTTPS on the operator's tailnet).
- **Tailscale card**: what the Remote access tab shows when Tailscale is not installed, not running or signed out: what Tailscale is for, the next step, and Check again.
- **Remote port**: the second listener Remote access opens. It never accepts the session token. Every request there needs a Device token or a Socket ticket.
- **Loopback client**: a browser or the CLI on the console's own machine, signed in with the session token from the runtime file. It holds every Scope and alone changes Remote access and hands out or revokes access.
- **Paired device**: a browser on another machine that swapped a Pairing code for a Device token. It has a name, Scopes and a route. It expires after 30 days unused, and Revoke ends it at once.
- **Pairing code**: the one-time credential a Loopback client makes for one Paired device: a link with a secret in its fragment, a QR of the link and a 10-character code. Valid 10 minutes.
- **Device token**: the long-lived credential of a Paired device. The daemon keeps only its hash.
- **Scope**: what a Paired device may do: `read`, `sessions`, `connections`, `terminal`, `settings`. Scopes limit the routes a device calls, not what the agent does in a run it starts.
- **Require approval for new devices**: the Remote access setting, off by default, under which a device that pairs waits as a Pending device until someone at the console's machine approves it.
- **Pending device**: a Paired device waiting for approval; it may only read whether it got in, or cancel.
- **Verification code**: the 8-character code both the Pending device and the console's machine show.
- **Socket ticket**: a 30-second, one-use credential a Paired device swaps its Device token for to open one socket.
- **Session token**: (changed) the per-start credential in the runtime file. Accepted only on the daemon's own port.

## ADR

- **Loopback by default, remote access by pairing** rewrites [ADR 0003](../adr/0003-local-only-server.md) in place,
  keeping its file name so links to it hold. Local only moves to Considered Options, with why it lost. The CLI and
  `POST /daemon/stop` paragraph that [ADR 0015](../adr/0015-administrator-access-by-default.md) relies on stays, and
  names the route Loopback only.

## Seams

- **Daemon over HTTP and sockets with a temporary data folder, a fake `tailscale` CLI and a real second listener** (backend + SQLite): 1 to 11, 15 to 19, 21 to 23, 26, 30, 31. Cases: the session token on the Remote port refused from `127.0.0.1`; a Device token on the daemon's port refused; each Scope against one route of its kind; a route with no Scope refusing a Paired device; Socket ticket reuse and expiry; revoke closing an open `/ws`; 10 wrong codes then 429; `off` removing only its own Serve route.
- **Route table check** (unit): 19. Every registered route and socket path names a Scope or Loopback only; the test fails on a new route that names neither.
- **Masking for Paired devices** (backend): 26. A stored secret in a WebSocket event and a REST response reaches a Paired device as `[redacted]`. The Masked field over `lan` is refused.
- **CLI against a test daemon** (cli): 2, 8, 12, 17a, 17e to 17g, 22, 25.
- **Approval** (backend, `remote-access.test.ts`): 17a to 17c, 17e, 17f, 17h. Browser (`remote-access.spec.ts`): 17b, 17d to 17f.
- **Browser, two origins** (Playwright, one page on the daemon's port and one on the Remote port): 12 to 14, 16, 20, 24, 27 to 29, 32, 33.
- **Tailscale setup**: 5a and 5b in `install-routes.test.ts` (the CLI found inside the app and in Program Files, each OS's route) and `local-tools.test.ts`; the states in `remote-access.test.ts` with the fake CLI; 5c in `remote-access.spec.ts` with the API mocked: install, its failure, sign in, Check again.
- **Manual on a tailnet**: 4 to 6 with a real Tailscale, pairing a second machine by QR.

## Out of scope

- **SSH hosts**: [ssh-remote-hosts](ssh-remote-hosts.md).
- **Linked daemons**: [linked-machines](linked-machines.md).
- **Guest links**: [guest-links](guest-links.md).
- **An Access mode ceiling and allowed clients**: [managed-policy](managed-policy.md).
- **The desktop app as a client of a remote daemon**: [electron-desktop-app](electron-desktop-app.md).
- **The inbound MCP endpoint for outside agents**: its own spec, using these Scopes.
- **Mobile apps, a hosted relay, Tailscale Funnel to the open internet, DPoP, several routes per machine.**
