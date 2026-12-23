# Trigger runs start only the MCP servers their job needs

A Verification, a Fix and a PR action run start without the Connectors' MCP servers (`agent/mcp-scope.ts`). A Verification keeps its Alert's log source server; a Fix and Reply in thread also keep `github` and `atlassian`. Connections reach every run, and a Session message starts every server.

## Consequences

A Verification starts in about 1.2 seconds where it took about 7 with every server. A Trigger skill cannot reach a Connector the scope leaves out, and widening a job's reach is a code change in `mcp-scope.ts`.

## Considered Options

- **Every server in every run**: simplest, and a skill could use any Connector. It lost on start-up time, since each server starts and lists its tools before the first turn.
