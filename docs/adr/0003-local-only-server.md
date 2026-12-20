# Local-only server

The backend listens on `127.0.0.1` only and every API request and WebSocket carries a session token
issued at startup. The terminal is a real shell on the operator's machine, and the agent holds
connections to production data, so reaching the server is the same as reaching the machine. Sharing
the console with a team means a separate deployment with real sign-in, not opening this port.

The Claude account hub's CLIProxy address must be a loopback address too, since every prompt and file the agent
reads goes there. The Console relay listens on `127.0.0.1` as well, on a port of its own, and answers only a key made for
a run that is still going, since it sends each request to Anthropic signed in as one of the operator's Claude accounts
([ADR 0005](0005-claude-code-is-the-integration-layer.md)).

## Consequences

No tunnel, no `0.0.0.0`, no CORS beyond the frontend's own origin. A review flags any change that
widens this.

The token sits in `runtime.json`, mode 600, which the operator's own processes read. An agent run's commands and file
tools run as the operator and can read it too, then call the console's API as the operator; nothing asks first
([ADR 0006](0006-agent-runs-are-not-sandboxed.md)).
The CLI reaches the daemon the same way. `ops-console admin` and `uninstall` call the API on `127.0.0.1` with the token
from `runtime.json`, and on Windows so do `stop` and `update`: `POST /api/daemon/stop` has the daemon stop itself, which
needs no UAC prompt when it runs elevated ([ADR 0015](0015-administrator-access-by-default.md)). The route sits behind the token like every other, so a run that
reads the token can stop the daemon too.
A run's relay key reaches its environment, so its commands can read it; the key reaches only the relay and dies with the
run.
