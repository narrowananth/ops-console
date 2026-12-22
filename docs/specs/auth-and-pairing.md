# Sign-ins, finer Scopes and pairing you can manage

**Status:** shipped
**Design:** Settings › Remote access (`design/ops-console-sidebar.html`), no new screen

## Problem

`ops-console open` hands the browser the session token on the command line, where other accounts on the machine can
read it, and every tab signs out when the daemon restarts. A Paired device holds a plain bearer token that works from
anywhere once copied. Scopes are coarse: a device that may update the console may also change agent accounts. A
Pairing code lives only in memory, so the operator can't see or cancel codes still out there, and a restart drops them.
There is no way to sign every other device out at once, no scoped token for a script, and the QR always uses the first
address. A browser on another device can't stream a video from the console, a Session's file view can read the
daemon's own database, the Desktop app can't be updated from another device, and the daemon's own HTTPS calls ignore a
company root certificate the operator installed in the OS.

## Behavior

1. `ops-console open` asks the daemon for a Sign-in code (one use, 60 seconds) and opens
   `http://127.0.0.1:<port>/#signin=<code>`. The page swaps the code for a Sign-in token and keeps it. The session
   token never reaches a command line.
2. A Sign-in survives a daemon restart: the tab stays signed in. It ends after 30 days unused, or when the operator
   signs it out from Settings › Remote access › Browsers on this machine. Each row names the browser and OS
   ("Chrome on macOS") and marks This browser.
3. A page opened with `#token=` (the Desktop app, `pnpm dev:open` before this change, tests) keeps working as before.
4. Where the browser has WebCrypto (HTTPS, or a page on this machine), it makes a Device key, a non-extractable P-256
   key pair, when it pairs or signs in. The daemon binds the Device token or Sign-in token to the key's thumbprint, and
   every later request must carry a fresh DPoP proof signed by it: method and path as sent, made within 5 minutes,
   never seen before, and naming the token's hash. A copied token alone gets 401. A page over plain-HTTP `lan` has no
   WebCrypto, so its token stays a plain bearer, as before.
5. Scopes are `read`, `sessions`, `terminal`, `browser`, `connections`, `settings`, `accounts`, `updates` and
   `diagnostics`. Three Scope bundles fill the boxes: Read only (`read`), Standard (`read`, `sessions`, `terminal`,
   `browser`) and Everything. A device paired before this change keeps what it had: `settings` gains `accounts`,
   `updates` and `diagnostics`; `terminal` gains `browser`.
6. Sign out all other devices revokes every active Paired device and every Sign-in except the caller's. It asks first.
   `ops-console devices revoke --all` does the same from the terminal.
7. Pairing codes are rows. Settings › Remote access lists the unused ones (label, Scopes, address, time left) with
   Cancel; `ops-console pair list` and `ops-console pair cancel <id>` do the same. A code survives a restart; a used,
   cancelled or expired code is gone.
8. The operator picks the Pairing address, the address the link and QR use, from the addresses Remote access shows.
   It is kept; when it is no longer one of them, the first address is used. `ops-console pair --address <url>` picks
   one for a single code.
9. A Script token is a scoped bearer token for a script, made on this machine with a name, Scopes and a lifetime of 1
   to 365 days. It works on the daemon's own port and on the Remote port, holds only its Scopes, and is listed with
   Revoke. It opens no socket. `ops-console tokens issue|list|revoke` manages them.
10. A Media ticket lets an `<video>` or `<audio>` element stream a Session's attachment or output file, which can't
    send a header: the page asks for a ticket for one path, the element loads `?media_ticket=`, and the ticket answers
    GETs of that path only, for 5 minutes, as the client that asked.
11. A route that reads a file a client names (a Session's file view, the `@` menu, project search, Browse folders) and
    the agent's `read_local_file` refuse Server-internal files: `runtime.json`, `service.env`, the database files in
    the data folder, and `/dev/fd`.
12. The Desktop app reports its update state to the daemon. A client with the `updates` Scope sees it under
    Settings › About › Desktop app on <machine> and can Check, Download or Restart to update. The app picks the
    request up within 5 seconds.
13. At start the daemon adds the OS's unexpired root certificates (Keychain, Windows store, the system bundle) to the
    ones Node trusts, for its own fetches, direct or through a proxy.

## Settled

- **Sign-in**: the Loopback client credential a browser on this machine holds after `ops-console open`. It is a
  Loopback client: every Scope.
- **Socket on this machine**: a page holding a Sign-in token opens sockets with a Socket ticket, as a Paired device
  does; the session token still opens one directly.
- **Replay markers**: kept in memory for 10 minutes; a restart forgets them (see Not required).
- **Pairing from a paired device and approving from one**: still refused (ADR 0003). Only someone at the machine hands
  out access.
- **Script tokens on `lan`**: cross the network in plain text, as a Device token does there.

## Not required

- **Replay after a restart**: a DPoP proof captured in the 5 minutes before a restart could be replayed once after it.
  The attacker would also need the token.
- **Sign-in codes across a restart**: a 60-second code made just before a restart fails; run `ops-console open` again.

## Safety

No change to what the agent may do. `read_local_file` refuses Server-internal files.

## Database

```sql
CREATE TABLE sign_ins (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  dpop_jkt TEXT,              -- Device key thumbprint; null for a plain bearer
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE pairing_codes (
  id TEXT PRIMARY KEY NOT NULL,
  secret_hash TEXT NOT NULL UNIQUE,
  typed_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,        -- JSON array
  label TEXT,
  address TEXT NOT NULL,       -- the Pairing address its link uses
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE script_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
ALTER TABLE paired_devices ADD dpop_jkt TEXT;
```

Existing `paired_devices.scopes` gain the split Scopes as Behavior 5 says.

## API

### `POST /sign-in-codes` (Loopback only)

`{ data: { code, expires_at } }`.

### `POST /sign-ins` (no credential, daemon's own port only)

Body `{ code }`, optional `DPoP` header. `{ data: { token, sign_in } }`. A wrong, used or old code: 401
`sign_in_code_invalid`.

### `GET /sign-ins`, `DELETE /sign-ins/:id` (Loopback only)

`sign_in`: `{ id, label, created_at, last_seen_at, current, bound }`.

### `POST /sign-outs` (Loopback only)

Signs out every other device. `{ data: { devices, sign_ins } }`, the counts ended.

### `GET /pairing-codes`, `DELETE /pairing-codes/:id` (Loopback only)

`{ id, label, scopes, address, created_at, expires_at }`. `POST /pairing-codes` takes `address` (optional, one of the
addresses shown) and answers `id` and `address` too.

### `PATCH /remote-access`

Takes `pairing_address` (string or null) beside `require_approval`; both optional. The view gains `pairing_address`.

### `GET|POST /script-tokens`, `DELETE /script-tokens/:id` (Loopback only)

`POST` body `{ name, scopes, ttl_days }`, answers `{ token, script_token }` once.

### `POST /media-tickets` (`read`)

Body `{ path }`, a GET path under `/api`. `{ data: { ticket, expires_at } }`.

### `GET /desktop-app` (`read`), `POST /desktop-app/requests` (`updates`), `PUT /desktop-app` (Loopback only)

The Desktop app `PUT`s its update state every 5 seconds and on each change; the answer carries the actions asked since
(`check`, `download`, `install`). `GET` answers `{ state, seen_at }` or `null` data when no app reported in the last
15 seconds.

### WebSocket `pairing_code.changed`, `sign_in.changed`, `desktop_app.changed`

Server to Loopback clients for the first two, to every client for the third; fired on each change.

## UI

Settings › Remote access: Scope bundles above the Scope boxes, the Pairing address picker and the Unused codes list in
Pair a device; Browsers on this machine and Script tokens sections; Sign out all other devices under Paired devices.
Settings › About: Desktop app on <machine>, outside the Desktop app.

## Rejected

- **A 1-hour access token with a refresh token**: the Device key already makes a copied token useless, and a refresh
  round trip on every wake is a second failure path.
- **Keep sending the session token by URL from `open`**: any process listing argv reads it.
- **DPoP over plain-HTTP `lan`**: browsers keep WebCrypto from insecure pages.

## Glossary

- **Sign-in**, **Sign-in code**, **Device key**, **Scope bundle**, **Pairing address**, **Script token**, **Media
  ticket**, **Server-internal file**; **Scope** and **Pairing code** change.

## ADR

ADR 0003 rewritten in place: Sign-ins on loopback, Device keys, persisted Pairing codes, Script tokens on both ports.
