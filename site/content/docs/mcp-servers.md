# MCP Servers

An MCP Server gives the agent more tools. The console registers each one for every agent account, signs it in once, and keeps its secrets in your OS secret store.

## Where they show

Integrations in the sidebar lists Connectors and MCP Servers as cards. Programs › Other MCP servers holds the servers no [Connector](/docs/connectors/) stands for. Each shows its transport, command or address, scope, status and tool count. A server a Connection uses for itself is left out; ask the agent to list your Connections instead.

| Status | Means |
| ------ | ----- |
| ok | The server answered and listed its tools |
| auth | It needs you to sign in |
| fail | It did not start or answer. The detail says why |
| off | You disabled it |

## Add a server

Ask the agent in any Session:

> Add the MCP server at https://mcp.example.com/mcp and sign me in.

It adds a remote (http or sse) server for every account and starts its sign-in at once. A header that holds a secret goes in as a Secret placeholder, so the agent never sees the value.

A server you add in a terminal with `claude mcp add` shows on the next list, and the console copies it to every account. Servers in a Repo's `.mcp.json` show with that Repo; Claude Code may ask you to approve them first.

A local (stdio) server with variables starts through `ops-console mcp-exec`, which reads the variables from your OS secret store as the server starts. They reach that process only.

## Act on a server

| Button | Does |
| ------ | ---- |
| Authenticate | Opens the server's sign-in in your browser |
| Reconnect | Starts that one server again and reloads its tools |
| Disable, Enable | Keeps it out of every run, or lets it back. Its settings and sign-in stay |
| Remove | Signs it out and removes it from every account |

## npm packages

A server that starts with `npx <package>` runs from a copy the console installs in the data folder's `mcp-packages`, so it starts without the network. Once a day the console looks for a newer version in the background. When npm is missing or the registry is unreachable, the server's own `npx` command runs.

## Checks

The console checks every enabled server on a schedule and retries one that fails. See [Automatic checks](/docs/health-checks/).
