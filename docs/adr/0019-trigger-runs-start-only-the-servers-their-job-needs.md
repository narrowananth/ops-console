# Trigger runs start only the MCP servers their job needs

A Verification, a Fix and Reply in thread start without the Connectors' MCP servers their work does not need (`agent/mcp-scope.ts`). A Verification keeps its Alert's log source server (the AWS Connector's for a CloudWatch Alert), Reply in thread keeps `github` and `atlassian`, and a Fix keeps all of these. Connections reach every run. A Session message starts every server, and so does a PR Session's Round, which runs as a chat ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)).

## Consequences

A Verification starts in about 1.2 seconds where it took about 7 with every server. A Trigger skill cannot reach a Connector the scope leaves out, and widening a job's reach is a code change in `mcp-scope.ts`.

## Considered Options

- **Every server in every run**: simplest, and a skill could use any Connector. It lost on start-up time, since each server starts and lists its tools before the first turn.
