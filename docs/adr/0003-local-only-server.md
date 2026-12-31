# Local-only server

The daemon listens on `127.0.0.1` only, and every API request and socket carries the session token issued at startup.
The terminal is a real shell on the operator's machine, and the agent holds connections to production data, so reaching
the server is the same as reaching the machine. No other machine reaches the console. Sharing it with a team means a
separate deployment with real sign-in, not opening this port.

`ops-console open` opens the page with the session token in the URL fragment, which never reaches the server; the page
keeps it in local storage and takes it out of the address bar. Every user of the computer can read a command line, so
the browser `open` starts is given a file: a small page in the data folder that only the operator can read, which
sends the browser on to that address and is deleted a minute later. Where the browser can't read it, as a snap or a
Flatpak can't, `open` prints the link in the terminal. A `<video>` or `<audio>` element can't send a header, so the page
asks for a Media ticket, which answers GETs of one path for 5 minutes.

The Claude account hub's CLIProxy address must be a loopback address too, since every prompt and file the agent reads
goes there. The Console relay listens on `127.0.0.1` as well, on a port of its own, and answers only a key made for a
run that is still going, since it sends each request to the provider of the run's agent, signed in as one of the
operator's Agent accounts ([ADR 0005](0005-claude-code-is-the-integration-layer.md),
[ADR 0012](0012-harness-agents-through-the-relay.md)).

A Connection through a Server needs an address its MCP Server can connect to, and no such server speaks SSH. So the
console opens a Server door for it: a listener on `127.0.0.1`, on a port the OS picks, that carries what it is sent over
SSH to that one database ([ADR 0035](0035-servers-through-the-machines-own-ssh.md)). The door is open while the MCP Server
or its check runs, and it holds no credential.

## Consequences

Beside the relay, the Server door is the only listener the console adds, and both stay on loopback. No tunnel into the
console, no `0.0.0.0`, no CORS beyond the frontend's own origin. A request whose `Host` or
`Origin` does not name this machine is refused, so a page whose domain now resolves to `127.0.0.1` gets nothing. A
browser request another site started is refused too, except one that opens the home page: `open`'s page is a file, which
a browser counts as another site. The home page holds no data, and in a signed-in console a link whose token the daemon
refuses changes nothing. A review flags any change that widens this.

The token sits in `runtime.json`, mode 600, in a data folder of mode 700, which the operator's own processes read. An
agent run's commands and file tools run as the operator and can read it too, then call the console's API as the
operator; nothing asks first ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). Routes that read a file a client names,
and the agent's `read_local_file`, refuse Server-internal files (`runtime.json`, `service.env`, the database files and
the copy an update keeps of them, the pages `open` writes, `/dev/fd`).

A daemon that crashes leaves `runtime.json` behind and its port free for any program, another user's included, and the
next daemon deletes the file before it listens. The CLI and the Desktop app therefore send the token only while the
process the file names is the one that holds `daemon.lock`. The Hosted bridge and the Console tools bridge have the
daemon prove itself: they send a random challenge without the token, and the refusal carries a hash of the challenge
keyed with the token, which only the daemon that issued it can compute.

The CLI reaches the daemon the same way: `ops-console admin`, `session`, `repo` and the other work commands call the API
on `127.0.0.1` with the token from `runtime.json`, and on Windows so do `stop` and `update`: `POST /api/daemon/stop` has
the daemon stop itself, which needs no UAC prompt when it runs elevated
([ADR 0015](0015-administrator-access-by-default.md)). The route sits behind the token like every other, so a run that
reads the token can stop the daemon too.

A run's relay key reaches its environment, so its commands can read it; the key reaches only the relay and dies with the
run.

Any program on this machine, another user's included, can connect to a Server door while it is open. It then stands where
a program on the Server stands: the database still asks for its own password, and one that asks for none lets it in.

## Considered Options

- **No listener but the daemon's own port and the relay**: nothing else to connect to on this machine. It kept every
  database that only its own Server can reach out of the console, unless the operator published its port on a network or
  ran a tunnel by hand, and that tunnel is a loopback listener too, one that stays open.
- **Remote access by pairing**: a second listener, the Remote port, on the network or behind Tailscale Serve; devices
  paired with a one-time code into a Device token limited to Scopes; Sign-in codes, Script tokens, Device keys with DPoP
  proofs, approval of new devices, Linked environments over SSH, WSL or another console, and Guest links to one Session.
  It was built and taken out: it is deferred to a later version, to keep the console simple. It brought a second
  credential for every kind of client, a Scope on every route, and a review burden on anything the Remote port accepts,
  for one operator who mostly sits at the machine the daemon runs on.
- **A one-use Sign-in code in place of the token in the link `ops-console open` opens**: it keeps the token off the
  command line, where other users could read it. The page `open` writes does that with no second credential to issue,
  store and expire.
- **An MCP endpoint for agents outside the console** (`/mcp`, with its own OAuth sign-in and Client tokens), as t3code
  serves: each signed-in client starts and messages Sessions as the operator from a token kept outside the console's
  control, and it adds an OAuth server and a second credential to a console meant to stay simple.
