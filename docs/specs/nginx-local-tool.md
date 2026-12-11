# nginx as a Local tool

**Status:** shipped
**Open:** nothing ran against a real nginx: the build Mac (Apple silicon, `brew --prefix` is `/opt/homebrew`) has no nginx and neither log folder. Checked in Homebrew's `nginx` formula: it builds with `--http-log-path` and `--error-log-path` under `var/log/nginx` in the Homebrew prefix, so the two folders hold; its caveat sets port 8080 "so that nginx can run without sudo"; its install step makes `var/run/nginx` but not `var/log/nginx`, so a fresh install may show no log folder until something makes it. Unverified: that `nginx -v` prints `nginx version: nginx/<version>` on stderr and exits 0, which the probe's version reading takes from either stream; whether `var/log/nginx` exists after `brew install nginx`; that `nginx -t` and `nginx -T` run as the operator without `sudo`. The Nginx UI advisories in Rejected (CVE-2026-84317, GHSA-h6c2-x2m2-mwhf) come from the operator's research and were not read again for this spec.
**Design:** the On this Mac section of Integrations, as [local-tools-on-this-mac](local-tools-on-this-mac.md) shipped it: one more tile.

## Problem

The operator's services sit behind nginx, on this Mac and on servers. When a route fails, a Session should test the config, print it and read the access and error logs, as the operator does in a terminal. A Session can run `nginx` already, but it is not told nginx is here or where its logs are, and On this Mac neither shows nginx nor installs it.

## Behavior

1. The Local tools scan looks for `nginx` on the operator's login PATH, with the rules of the other Local tools: found or not found, never an error; an 8-second limit; kept in memory, never in the database.
2. A found nginx reads its version from `nginx -v`, and one fact: its log folder, the first of `/opt/homebrew/var/log/nginx` and `/usr/local/var/log/nginx` that exists, shown as a chip. Neither existing shows no chip.
3. On this Mac shows nginx as the ninth Local tool tile, after `az`: name, version and the log folder. Not installed shows "Not installed" and Install. "Install N missing" counts it.
4. Install runs `brew install nginx`, fixed, through the Local tools' install queue. The operator's click starts it; the agent has no tool to start it. Installing does not start nginx.
5. `GET /machine/local-tools` returns nginx with `kind: 'tool'` and `id: 'nginx'`. `POST /machine/local-tools/install` accepts `nginx`.
6. A Session's runs that get the Local tools note get nginx in it when found: its version, and that the agent can run `nginx -t` to test the config, `nginx -T` to test and print it, and read `access.log` and `error.log` in the log folder found. A nginx with no log folder found gets the version and the two commands.
7. An `nginx` command is a Bash command like any other (ADR 0006): the console neither sorts it nor asks about it, and it writes an Action Log row before it runs. `nginx -s reload`, `brew services start nginx` and editing the config run as any command does.
8. A nginx on a server is reached by the agent over `ssh` as any command, with the operator's own SSH config and keys. The console adds nothing for it.
9. What must not regress: the eight Local tools and their tiles, the Connector programs section, the install queue, and the note for runs on a Mac with no nginx (nothing about nginx in it).

## Settled

- **A Local tool, not a Connector.** There is nothing to sign in to and no MCP Server.
- **Homebrew's paths only** for the log folder. A nginx built elsewhere, or one whose config moves its logs, still shows its version; `nginx -T` tells the agent where its logs are.
- **The note names commands; it reads no file.** The daemon checks that a folder exists and never opens a log or the config.
- **Tile order**: after `az`, the last of the Local tools.

## Not required

- **Reading `nginx -V` or the config** to find a custom log path.
- **Starting, stopping or reloading nginx** from the tile.
- **Remote nginx in On this Mac.** The agent's `ssh` reaches it (8).
- **A nginx running in Docker.** Docker's tile and the agent's `docker exec` reach it.

## Safety

No new credential and no new tool. The agent runs `nginx` and reads its logs as the operator's terminal would (ADR 0006). `nginx -T` prints the whole config, which may hold an upstream's credentials or an `Authorization` header; it reaches the transcript as any command's output does, and only secrets the console stores are masked (ADR 0004). Access logs hold client IPs and request paths.

## Database

None.

## API

### `GET /machine/local-tools`, `POST /machine/local-tools/refresh`

The list gains an entry:

```json
{ "id": "nginx", "name": "nginx", "found": true, "version": "1.27.3", "detail": null, "installing": false,
  "items": [ { "name": "/opt/homebrew/var/log/nginx", "note": "logs" } ],
  "kind": "tool", "used_by": [], "installable": true, "hint": null }
```

`items` holds the log folder when one exists.

### `POST /machine/local-tools/install`

`ids` may hold `nginx`. Errors as before.

## UI

- **On this Mac**: a ninth tile, nginx's brand icon and name; installed shows the version and the log folder chip; not installed shows "Not installed" and Install. The side tab's On this Mac count reads nine.
- **States**: as the other tiles: reading, listed, installing, install failed, check failed.

## Rejected

- **Nginx UI's MCP server**: a community project, with a config-injection remote code execution (CVE-2026-84317) and an unauthenticated `/mcp_message` endpoint (GHSA-h6c2-x2m2-mwhf).
- **F5's NGINX Declarative API MCP server**: needs NGINX Plus with NGINX Instance Manager or NGINX One Console.
- **A Connector for nginx**: nothing to sign in to.
- **An `ssh` setting per server in the console**: the agent's `ssh` already uses the operator's config.

## Glossary

- **Local tool**: the examples stay as they are; nginx is one of the nine the console looks for.

## ADR

None.

## Seams

- **Detection and the log folder** (backend, fake binaries on PATH and a temporary folder standing in for Homebrew's, the Local tools test): 1, 2, 5, 9.
- **Install** (backend, fake Homebrew): 4, 5.
- **Prompt note** (backend, fake agent runtime): 6, 9.
- **Tile** (frontend e2e, API mocked, the Local tools spec): 3, UI states.
- **A real Homebrew nginx** (by hand, on Apple silicon): 2, 4, 6, 7, and `nginx -t` without `sudo`.

## Out of scope

- Custom log paths from the config, remote nginx in On this Mac, starting or reloading nginx from the tile.
