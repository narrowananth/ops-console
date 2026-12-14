# Jenkins Connector

**Status:** shipped
**Open:** no real Jenkins ran. Read from the plugin's page on plugins.jenkins.io on 2026-12-11 and not checked against a running Jenkins: that the jenkinsci MCP Server plugin (0.237.x, pre-1.0, MCP Java SDK 0.17.2) serves streamable HTTP at `<jenkins-url>/mcp-server/mcp`, needs Jenkins 2.541.3 or later, takes `Authorization: Basic base64(user:token)`, answers `/mcp-health` with no sign-in (200, or 503 while shutting down), and the tool names below. The plugin's source on GitHub agrees on the paths, the health answers and the tools' input names. Run against a stand-in server on `127.0.0.1` with `mcp-remote` 0.18.1, not a Jenkins: the command sends the `Basic` header to `/mcp-server/mcp` over plain `http`, asks for no SSE or OAuth discovery, and a 401 ends the start with an error that names it. Not run: `--allow-http` to a host other than this Mac, and whether Claude Code passes that error on as the server's failure, which is what turns the status `auth`. Unknown: the wording of the plugin's refusals, and whether a Jenkins behind a reverse proxy with a short read timeout cuts long tool calls.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): Render's pane with its key field is the model, with two more fields above the key.

## Problem

The operator builds and deploys with Jenkins, on this Mac or on a server, and wants a Session to read it: jobs, builds, build logs, test results, the SCM a build came from, the queue. A Session may also act on it: start a build, stop one, rebuild or replay it, create a pipeline. Jenkins has an MCP server as a plugin, but it signs in with a username and an API token, and the console must not write those into a config file (ADR 0004), so it has no Connector today.

## Behavior

### Connector

1. Integrations lists Jenkins as a Connector under Run & ship, with status `off`.
2. Jenkins's pane has one step with three fields, Jenkins URL, username and API token, and Connect. The operator creates the token on their Jenkins user's Security page and pastes it. Connect takes `{ url, username, api_key }`, the key field Render and Terraform use. The URL must be `http` or `https`, with no user, password, query or fragment, and may carry a path for a Jenkins served under one (`https://ci.example.com/jenkins`). A trailing slash is dropped. The token must be 8 to 200 characters. The URL and the username are kept in the Connector's config; the token is stored in the Keychain under the server's name as the whole header value, `Basic base64(username:token)`. The token never appears in a response, event, log, config file or the agent's prompt.
3. Before it registers anything, Connect reads `<url>/mcp-health` from the daemon, with no sign-in. A 404 stops Connect with `fail`: "This Jenkins has no MCP Server plugin. Install it from Manage Jenkins › Plugins; it needs Jenkins 2.541.3 or later." No answer stops it with `fail` and the reason (refused, timed out, an untrusted certificate). A 503 reads `fail`, "Jenkins is shutting down; try again".
4. Connect then registers the `jenkins` MCP Server in the Claude Code home and every Claude account, started through the launcher as a stdio command that reaches `<url>/mcp-server/mcp` with the header `Authorization: Basic …`. The header reaches only that server's process, from the Keychain, at start. The status follows the server's.
5. A token or username Jenkins refuses leaves the status `auth` with its reason, and the pane offers Reconnect with a new token. A server turned off in Integrations reads `fail`, "jenkins is turned off in MCP servers", and Connect turns it back on.
6. Reconnect with the token field empty keeps the token held, and a changed URL or username registers the server again. A changed username with no new token is refused with `validation_failed`, since the held header names the old user.
7. Disconnect removes the server, the stored header and the URL and username, and revokes nothing at Jenkins. The pane says to revoke the token on the Jenkins user's Security page.
8. Every Session's runs, a PR Session's Rounds included, can call every tool of the Jenkins server, and any tool a later plugin version adds. A Verification, a Fix and a Reply in thread do not start it.
9. On this Mac's Used by Connectors section lists Jenkins under `npx`.

### Calls

10. A Jenkins call follows the Session's Access mode as any MCP tool's does. The console refuses no Jenkins tool and asks nothing of its own.
11. Each Jenkins call writes an Action Log row before it runs, with the tool and its main inputs: the job's full name, the build number, the names of build parameters without their values, the search pattern of `searchBuildLog`, and the SCM URL of `findJobsWithScmUrl`. A `createPipeline` row shows the job name and never the pipeline script; a `replayBuild` row shows the job and build and never the replayed script. Capped in length and redacted. A call to the plugin's server under another name (a plugin, a hand-added server, in any case) is logged the same way.
12. The pane tells the operator what the token can do: whatever the Jenkins user can. A call the user has no permission for, a job that does not exist, or a pipeline Jenkins refuses ends with Jenkins's own message, which the agent receives as a tool error. The Connector's status does not change.
13. A Jenkins that stops answering while connected turns the status `fail` at the next Health check, which reads `/mcp-health` with no sign-in, and back to connected once it answers.
14. A plain `http://` Jenkins that is not on this Mac sends the header in the clear. The pane says so under the URL field when the URL is `http://` and its host is not `localhost` or `127.0.0.1`. Connect does not refuse it.
15. What must not regress: the other Connectors, the MCP servers page, Sessions while Jenkins is not connected (no server starts, nothing about Jenkins in the prompt), and the launcher's secret handling for GitHub, Render, Terraform and the Connections.

## Settled

- **Group: Run & ship.** Jenkins builds and deploys, beside Render and Terraform. Code & tickets holds the Git hosts and trackers, where a Session reads code and pull requests; Jenkins is where that code runs.
- **Any Jenkins, one per Connector.** Local or remote, open source Jenkins with the jenkinsci plugin. Not CloudBees CI.
- **Stdio through `mcp-remote`, as Render and Terraform.** The launcher starts `npx -y mcp-remote <url>/mcp-server/mcp --transport http-only --no-oauth --header Authorization:${JENKINS_AUTH}`, adding `--allow-http` when the URL is `http://`, with `JENKINS_AUTH=Basic <base64>` in its environment. The URL is not a secret and sits in the registered command.
- **Basic auth with an API token, not the password.** The plugin documents the token. The console never asks for the Jenkins password.
- **`--no-oauth`.** Jenkins offers no OAuth, so a refused token should end the start rather than wait for a browser. This is the first Connector to pass it; Render and Terraform keep their commands.
- **Health check reads `/mcp-health`** with no credential. Whether the token still works shows in the server's own status.
- **Write tools**: `triggerBuild`, `cancelBuild`, `rebuildBuild`, `replayBuild`, `updateBuild` and `createPipeline` change Jenkins. `getSystemLog` and `getLogRecorders` need Overall/SystemRead, which most users lack.
- **Server name**: `jenkins`. A call to the plugin's server under another name, in any case, is logged as one to the console's is.
- **Connect path shared with Render and Terraform**, plus the URL and username fields and the health read before registering.
- **Migration**: one, `0066_connector_jenkins`.

## Not required

- **Several Jenkins controllers.** One URL per Connector; a second needs a later change.
- **An untrusted certificate.** Connect fails with the reason.
- **Checking the user's permissions.** `whoAmI` is a tool the agent can call, and a refused call says what is missing.
- **The SSE and stateless endpoints.**
- **Installing or updating the plugin.** The pane says where.

## Safety

The agent gains Jenkins's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is the operator's API token and has the Jenkins user's permissions: a build it may start, it can start; what the user cannot do fails. A call runs as the Access mode allows, with no ask of the console's own. In Full access, the default, text from a build log, a job description or a pull request can steer a build, a replay with a changed script, or a new pipeline. Every call has an Action Log row before it runs, with parameter names and never their values or a script. The header is in the Keychain and in the one server process's environment while it runs. Over plain `http://` to another host it crosses the network in the clear (14). `mcp-remote` is a community package; it runs as the operator like any other server.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('jenkins', 'off', '{"url":"","username":""}') ON CONFLICT DO NOTHING;
-- config.url: the Jenkins root URL, with its context path if any; not a secret
-- config.username: the Jenkins user the token belongs to; not a secret
```

Migration of existing rows: none.

## API

### `GET /connectors`

Returns Jenkins in the fixed order, after Stripe. Its `via` reads "Jenkins MCP plugin". Its config is `{ url, username }`, and a `PATCH` with any field answers `validation_failed`: the URL and username change through Connect. The token is never in a response.

### `POST /connectors/jenkins/connect`

```json
{ "url": "https://ci.example.com", "username": "ops", "api_key": "<token>" }
```

- `url`: `http` or `https`, no user, password, query or fragment; a path is allowed.
- `username`: 1 to 200 characters, with no `:`, which Basic auth cannot carry in a user name.
- `api_key`: the API token, 8 to 200 characters, the field Render and Terraform use. Left out while the Connector is not off and the username is unchanged, the held one is used.

Answers 202.

| Status | Error code          | When                                                                    |
| ------ | ------------------- | ----------------------------------------------------------------------- |
| 400    | `validation_failed` | A URL, username or token of the wrong shape                             |
| 400    | `validation_failed` | No token sent while none is held, the Connector is off, or the username changed |

A Jenkins with no plugin, one that does not answer, or one shutting down is not an error of the request: Connect answers 202 and the status reads `fail` with the reason (3).

### `DELETE /connectors/jenkins/sign-in`, `DELETE /connectors/jenkins/credentials`

Cancel and Disconnect, as for every Connector. Disconnect removes the stored header and clears the config.

## UI

- **Connector pane**: Jenkins's brand icon, then three fields: "Jenkins URL" (mono, placeholder `https://ci.example.com`), "Username", and a masked "API token" with a line saying where to create one (your user › Security › API Token). A note: "Needs the MCP Server plugin on Jenkins 2.541.3 or later. Sessions can read your jobs, builds, logs and tests, and start, stop, rebuild and replay builds and create pipelines, as far as this user may." Under the URL, for a plain `http://` URL to another host: "This sends your token unencrypted." After Connect the token field is empty and the pane shows Reconnect and Disconnect, with the URL and username filled.
- **States**: off, connected, `auth` with the reason (a token or user Jenkins refused), `fail` with the reason (no plugin, Jenkins not answering, shutting down, the server turned off).

## Rejected

- **Claude Code's http transport with the header registered.** The header would sit in Claude Code's config file in the clear (ADR 0004).
- **The header in the agent's environment for a header expansion.** Every command the agent runs would see it.
- **The Jenkins password.** The plugin documents the API token, and a password reaches every Jenkins page.
- **A community Jenkins MCP server run on this Mac.** The plugin is jenkinsci's own and needs nothing installed here but `npx`.
- **Tool classes**, where a build or a replay asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: Jenkins joins the list.

## ADR

- **Secrets in Keychain** (0004): no change. The header is held as Render's key is; the list of held items in the ADR gains Jenkins.

## Seams

- **Action Log summary** (unit): 11.
- **Launcher command** (unit): the `--allow-http` rule and the header variable for 4 and 14.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 8, 10, 11.
- **Connect, health read, token handling and Disconnect** (backend + SQLite, over HTTP, fake launcher and Keychain, a stand-in Jenkins answering `/mcp-health` with 200, 404 and 503): 1 to 7, 9, 13, 15.
- **Pane** (frontend e2e, API mocked): 2, 5, 12, 14, UI states.
- **A real Jenkins** (by hand, one on `localhost` over `http` and one remote over `https`): 3, 4, 5, 12, and the header reaching the plugin.

## Out of scope

- Several Jenkins controllers, CloudBees CI, client certificates, installing the plugin.
