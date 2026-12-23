# A launcher hands stdio MCP servers their secrets

Every stdio MCP Server the console registers starts through its own launcher, `mcp-exec`. Claude Code's config names the launcher and the server's name, nothing secret. At start the launcher reads the server's `mcp:<name>` item from the Keychain and hands the values only to the exact command saved under `mcp-argv:<name>`; a command that differs gets nothing. The API keys of Render, Terraform, Jenkins and Azure DevOps, the `gh` token and the Google refresh tokens all go this way. This extends [ADR 0004](0004-secrets-in-keychain.md) to the servers Claude Code starts.

## Consequences

No secret is written into `.claude.json` or any other file Claude Code reads. A server whose command line changes outside the console stops getting its secrets until it is saved again. Hosted servers that take a header depend on `mcp-remote` expanding it from the environment the launcher sets.

## Considered Options

- **`claude mcp add -e`**: Claude Code stores the values in its config in plain text. It lost because a stored secret must stay in the Keychain.
- **The secret in the agent's environment**: every command the agent runs could read it. It lost for the same reason.
