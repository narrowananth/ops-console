# Loopback by default, remote access by pairing

The daemon listens on `127.0.0.1`, and every API request and socket there carries a credential: the session token issued
at startup, a Sign-in or a Script token. `ops-console open` never puts the session token on a command line. It asks the
daemon for a one-use, 60-second Sign-in code and opens the page with it in the fragment; the page swaps it for a Sign-in
token that survives a restart, ends after 30 days unused, and is listed under Browsers on this machine with Sign out.
The terminal is a real shell on the operator's machine, and the agent holds connections to production data, so reaching
the server is the same as reaching the machine.

Other machines reach it only after the operator turns Remote access on from this machine. The daemon then opens a
second listener, the Remote port: on every interface for `lan`, or on loopback behind `tailscale serve` for `tailscale`.
The Remote port never accepts the session token. Trust follows the listener a request reached, never its address or a
header, since Tailscale Serve's proxy connects from loopback. Each other machine pairs once with a one-time code a
Loopback client made. The code is a row, valid 10 minutes, listed with Cancel until it is used, and its link uses the
Pairing address the operator picked. It turns into a Device token, which the daemon keeps as a hash. The token is
limited to the Scopes picked, expires after 30 days unused, and Revoke ends it at once; Sign out all other devices ends
every Device token and Sign-in but the caller's. Sockets open with 30-second one-use Socket tickets, so no token rides
in a handshake. Only a Loopback client changes Remote access, makes codes and Script tokens and revokes other devices.
A client never falls back to loopback.

Where the browser has WebCrypto (HTTPS through Tailscale, or a page on this machine), it makes a Device key, a
non-extractable P-256 key pair, when it pairs or signs in. The daemon binds the Device token or Sign-in token to the
key's thumbprint, and each request must carry a DPoP proof signed by it, for that method and path, made within 5
minutes and never seen before. A copied token alone gets 401. A page over plain-HTTP `lan` has no WebCrypto, so its
token stays a plain bearer.

A Script token is a scoped bearer token for a script, made on this machine with a name, Scopes and a lifetime of 1 to 365
days. It works on both ports, holds only its Scopes and opens no socket. A `<video>` or `<audio>` element can't send a
header, so the page asks for a Media ticket, which answers GETs of one path for 5 minutes as the client that asked.

With Require approval for new devices on (off by default, as in t3code), a code alone is not enough. The device that
pairs is a Pending device: it shows a Verification code made from its token, and may only read whether it got in or
cancel. Every other route answers 403 `approval_pending`, and it gets no Socket ticket. Someone at the console's machine
approves it on the Remote access tab, from the card any local page shows, or with `ops-console devices approve <code>`,
after checking both screens show the same code. A wait not approved in 10 minutes ends, and the device must pair again.
Only a Loopback client approves or denies.

Agents outside the console reach its Sessions through the MCP endpoint, `/mcp`, on both listeners. On the daemon's own
port it takes an MCP client's OAuth access token or a Client token in place of the session token; such a client acts as
a Loopback client limited to the endpoint's six tools. The daemon is its own OAuth authorization server there, and a
client signs in only after the operator clicks Allow on the approval page on this machine. On the Remote port `/mcp`
takes a Device token and nothing else, with its Scopes, and the OAuth routes answer 403 `loopback_only`, so the Remote
port still trusts only Device tokens and Socket tickets. The daemon keeps only hashes of these tokens; an access token
lasts an hour, a refresh token 30 days unused, and Revoke ends either at once. A Managed policy can close the endpoint.

A Loopback client may also link other consoles, each a Linked environment, and the browser then shows one of them per
tab. None of the three ways opens a port. Over SSH the console runs the operator's own `ssh`, starts the console there
and forwards a free loopback port here to that console's loopback port; in WSL 2 the distribution's loopback is
reachable as it is. Either way the link reaches that console as a Loopback client with its session token, read anew at
each launch and held in memory only. A Console link pairs with the other console's Pairing code as any Paired device
does, holds the Scopes the code gave, and keeps its Device token, the Link token, in the Keychain. The browser never
holds a link's credential: this console forwards calls through `/api/environments/<id>/proxy` and sockets through
`/environments/<id>/socket`, both Loopback only, and adds the credential itself. A Paired device can't reach those
routes, so pairing with one console reaches no other.

A Guest link shows one Session to someone who has not paired. Its Guest token is the share id signed with a key made
once per data folder and never stored, so a copy of the database names no working link. It lives 24 hours, and End link
revokes it at once. The daemon accepts it as `Authorization: Guest <token>` on `/api/guest` only, on either port, and
every other route refuses it. A guest reads that Session's title, state and turns with secrets masked, and proposes
messages that wait until the operator sends or dismisses each one. Making a Guest link needs Remote access on, since the
guest reaches the console through the Remote port.

Sharing the console with a team still means a separate deployment with real sign-in. Remote access serves one operator's
own devices and machines; a Guest link lets someone else watch one Session for a day, not act in it.

The Claude account hub's CLIProxy address must be a loopback address, since every prompt and file the agent reads goes
there. The Console relay listens on `127.0.0.1` on a port of its own, and answers only a key made for a run that is still
going, since it sends each request to Anthropic signed in as one of the operator's Claude accounts
([ADR 0005](0005-claude-code-is-the-integration-layer.md)). Neither is reachable through the Remote port, and neither
are the routes the Hosted bridge and the Console tools bridge call.

## Consequences

Replay markers for DPoP proofs live in memory for 10 minutes, so a proof captured just before a restart could be replayed
once after it; the attacker would also need the token. Script tokens on `lan` cross the network in plain text, as a
Device token does there. Routes that read a file a client names, and the agent's `read_local_file`, refuse
Server-internal files (`runtime.json`, `service.env`, the database files, `/dev/fd`), so no client reads a token through
them.

With Remote access `off`, nothing changes from a local-only server: no second listener, no tunnel, no `0.0.0.0`, no
CORS beyond the frontend's own origin. A review flags any change that widens what the Remote port accepts, or that lets
the daemon's own port listen beyond loopback. Every route names the Scope a Paired device needs, or Loopback only; a
test fails on a route that names neither.

Scopes narrow the routes a Paired device calls, not the agent: a device that may start Sessions can have the agent run
any command as the operator. On `lan` the Device token crosses the network unencrypted, so a Masked field typed on a
Paired device is refused there; Tailscale is the recommended route.

The token sits in `runtime.json`, mode 600, which the operator's own processes read. An agent run's commands and file
tools run as the operator and can read it too, then call the console's API as the operator, turning Remote access on or
making a Pairing code included; nothing asks first ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). Each such change
writes an Action Log row and alerts every local browser.
The CLI reaches the daemon the same way. `ops-console admin`, `remote`, `pair`, `devices`, `tokens` and `uninstall` call the API on
`127.0.0.1` with the token from `runtime.json`, and on Windows so do `stop` and `update`: `POST /api/daemon/stop` has
the daemon stop itself, which needs no UAC prompt when it runs elevated
([ADR 0015](0015-administrator-access-by-default.md)). The route sits behind the token like every other and is Loopback
only, so a run that reads the token can stop the daemon too, and a Paired device can't.
A run's relay key reaches its environment, so its commands can read it; the key reaches only the relay and dies with the
run.

An MCP client starts and messages Sessions as the operator, so allowing one is the same as handing it the agent. Its
token sits wherever the client keeps it, outside the console's control; Settings › MCP clients shows when each was last
used.

An SSH or WSL link holds every Scope on the other console, as the operator does there. An agent here reaches it through
the Environment tools, a Delegated task or a Machine handoff, each at no more than the calling Session's Access mode and
each written to the Action Log first. A Console link below every Scope reaches only the Sessions it started there.
Anyone holding a Guest link reads that Session until the link ends or expires.

## Considered Options

- **The session token in the URL `ops-console open` launches**: the previous design. Any process listing argv read it,
  and every tab signed out when the daemon restarted. A Sign-in code is useless a minute later and once used.
- **A 1-hour access token with a refresh token**: the Device key already makes a copied token useless, and a refresh
  round trip on every wake is a second failure path.
- **DPoP over plain-HTTP `lan`**: browsers keep WebCrypto from insecure pages.
- **Local only, no remote access**: the previous design. The backend listened on `127.0.0.1` only, with no tunnel and
  no `0.0.0.0`, and sharing meant a separate deployment. It lost because the operator runs the daemon on one machine and
  wants to follow and answer runs from their other devices. Pairing, Scopes and an opt-in setting keep the default as
  closed as before.
- **One listener on every interface**: Tailscale Serve's proxy connects from loopback, so trust by address breaks.
- **Trust by `X-Forwarded-For` or Tailscale's identity headers**: any local process can send those headers.
- **The session token for remote clients**: it changes at every start, grants everything and lives in a file other
  machines can't read.
- **A relay of the console's own**: an account service and a hosted tunnel to run. Tailscale gives an HTTPS route
  without one.
- **Self-signed HTTPS on the LAN**: every browser warns until a certificate authority is installed.
- **Pairing from any device with a management Scope**, as t3code allows: only someone at the machine hands out access.
- **Linked environments through each console's Remote port**: a devbox behind SSH has no route in, nothing starts its
  console, and both machines would need Remote access on. SSH and WSL reach loopback without opening a port.
- **Storing SSH passwords**: the operator's keys and SSH agent are the lasting credential; a password asked for is used
  once and never written down.
- **A guest as a Paired device with only `read`**: it needs a pairing on the console's machine and sees every Session.
- **Guest links through a hosted tunnel**: an account service to run, as with a relay of the console's own.
- **Approving a Pending device from another paired device**, as t3code allows: the same reason. Approval is one more
  check by the person at the machine, and a paired device that could approve could let in anyone who saw a code.
- **OAuth sign-in on the Remote port**: a Paired device already has a Device token with Scopes; a second credential
  there would widen what the Remote port accepts.
- **The session token for MCP clients**: it changes at every start and grants every route, not just the six tools.
