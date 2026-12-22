# Loopback by default, remote access by pairing

The daemon listens on `127.0.0.1`, and every API request and socket there carries the session token issued at startup.
The terminal is a real shell on the operator's machine, and the agent holds connections to production data, so reaching
the server is the same as reaching the machine.

Other machines reach it only after the operator turns Remote access on from this machine. The daemon then opens a
second listener, the Remote port: on every interface for `lan`, or on loopback behind `tailscale serve` for `tailscale`.
The Remote port never accepts the session token. Trust follows the listener a request reached, never its address or a
header, since Tailscale Serve's proxy connects from loopback. Each other machine pairs once with a one-time code a
Loopback client made. The code is valid 10 minutes and turns into a Device token, which the daemon keeps as a hash. The
token is limited to the Scopes picked, expires after 30 days unused, and Revoke ends it at once. Sockets open with
30-second one-use Socket tickets, so the Device token never rides in a handshake. Only a Loopback client changes Remote
access, makes codes and revokes other devices. A client never falls back to loopback.

With Require approval for new devices on (off by default, as in t3code), a code alone is not enough. The device that
pairs is a Pending device: it shows a Verification code made from its token, and may only read whether it got in or
cancel. Every other route answers 403 `approval_pending`, and it gets no Socket ticket. Someone at the console's machine
approves it on the Remote access tab, from the card any local page shows, or with `ops-console devices approve <code>`,
after checking both screens show the same code. A wait not approved in 10 minutes ends, and the device must pair again.
Only a Loopback client approves or denies.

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
The CLI reaches the daemon the same way. `ops-console admin`, `remote`, `pair`, `devices` and `uninstall` call the API on
`127.0.0.1` with the token from `runtime.json`, and on Windows so do `stop` and `update`: `POST /api/daemon/stop` has
the daemon stop itself, which needs no UAC prompt when it runs elevated
([ADR 0015](0015-administrator-access-by-default.md)). The route sits behind the token like every other and is Loopback
only, so a run that reads the token can stop the daemon too, and a Paired device can't.
A run's relay key reaches its environment, so its commands can read it; the key reaches only the relay and dies with the
run.

An SSH or WSL link holds every Scope on the other console, as the operator does there. An agent here reaches it through
the Environment tools, a Delegated task or a Machine handoff, each at no more than the calling Session's Access mode and
each written to the Action Log first. A Console link below every Scope reaches only the Sessions it started there.
Anyone holding a Guest link reads that Session until the link ends or expires.

## Considered Options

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
