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
tools run as the operator and can read it too; a command that names the file or calls the API with the token asks the
operator as a Crucial operation ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)).
A run's relay key reaches its environment, so its commands can read it; the key reaches only the relay and dies with the
run.
