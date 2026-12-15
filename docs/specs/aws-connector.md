# AWS Connector

**Status:** shipped
**Open:** no real AWS account ran. Read from AWS's user guide for the AWS MCP Server and the `mcp-proxy-for-aws` README on 2026-12-11 and not checked against the running service: the eight endpoint regions and the address `https://aws-mcp.<region>.api.aws/mcp`; that `uvx mcp-proxy-for-aws-cli@latest <url> --profile <p> --metadata AWS_REGION=<r>` signs each request with the profile's SigV4 credentials; that `--read-only` "disables tools which may require write permissions" by their `readOnlyHint`; the tool names (`aws___run_script`, `aws___get_presigned_url`, `aws___get_tasks`, and the knowledge tools `aws___search_documentation`, `aws___read_documentation`, `aws___retrieve_skill`, `aws___list_regions`, `aws___get_regional_availability`). Unknown: which of these tools carry `readOnlyHint`, so which `--read-only` hides; in particular whether `aws___run_script` stays, and if it stays whether it refuses a write or only the profile's IAM rights do. Unknown: whether the service bills for calls, and the wording of its refusals. Unknown: whether the server still offers a tool that takes a whole AWS CLI command (a `cli_command` input, as AWS's older servers had); its Action Log row would show only the main inputs the console knows, so the command would not show.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): CloudWatch logs' pane, with its profile and region pickers, is the model; a switch for writes replaces the log group picker.

## Problem

The operator runs infrastructure on AWS and wants a Session to look at it: list resources, read their settings, check a queue or a bucket, search AWS's documentation. Sometimes the operator wants a Session to change something too. The CloudWatch logs Connector reads CloudWatch for Scans with the `aws` CLI and has no MCP server. AWS runs a hosted MCP server that calls any AWS API with the caller's IAM rights, signed with SigV4 from a local AWS profile, and the console has no Connector for it.

## Behavior

### Connector

1. Integrations lists AWS as a Connector under Run & ship, with status `off`.
2. AWS's pane has the CloudWatch logs pane's AWS profile picker (the profiles on this Mac, `default` first) and two region pickers: "AWS MCP Server region", one of `us-east-1`, `us-west-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `eu-central-1`, `eu-west-1` and `eu-west-2`, and "Default region for AWS calls", any AWS region. The default region takes the profile's own region when it has one. The server region takes the default region when it is one of the eight, and `us-east-1` otherwise.
3. The pane has a switch, "Let Sessions change AWS", on by default, so a Session can do whatever the profile's IAM rights allow. Off starts the proxy with `--read-only`. On starts it without.
4. Connect takes `{ profile, server_region, region, allow_writes }` and keeps them in the Connector's config. The console stores no AWS key; the credentials stay where the AWS CLI keeps them.
5. Connect needs `aws` and `uvx` on the login PATH. When either is missing, Connect stops with `tool_missing`, and the pane names the missing tool and the command that installs it (`brew install awscli`, `brew install uv`).
6. Connect signs the profile in as CloudWatch logs does: a profile `aws sts get-caller-identity` accepts connects at once; any other runs `aws sso login` for an Identity Center profile and `aws login` for the rest (AWS CLI 2.32.0 or later). While the sign-in waits the pane offers Cancel. An older CLI stops Connect, and the pane names its version and the update command.
6a. Below the profile picker, "Add an IAM Identity Center profile…" opens a form for an operator whose browser signs in to AWS through an access portal, which `aws login` answers with Bad Request. It asks for the access portal URL, the portal region, a profile name (`sso` at first), the account ID, the role and the profile's default region. Add profile appends an `sso-session` and a profile of that name to the AWS config (`AWS_CONFIG_FILE`, else `~/.aws/config`) and changes nothing else there; the picker then chooses the new profile, and Connect signs it in with `aws sso login`. A profile or sso-session of that name already there stops it with `duplicate`. The CloudWatch logs pane has the same form.
7. Connect registers the `aws` MCP Server in the Claude Code home and every Claude account: a stdio command `uvx mcp-proxy-for-aws-cli@latest https://aws-mcp.<server_region>.api.aws/mcp --profile <profile> --metadata AWS_REGION=<region>`, with `--read-only` while writes are off. A Reconnect with a changed profile, region or switch registers it again. An MCP server the operator registered as `aws` with another command is left as it is, and Connect stops with `duplicate`.
8. The Health check runs `aws sts get-caller-identity` for the profile. An answer reads connected and shows the account and the role or user; an Identity Center role (`AWSReservedSSO_<permission set>_<hash>`) is named by its permission set. A non-zero exit reads `auth`, "The AWS profile <name> is signed out", and Reconnect signs in again. A missing `aws` reads `fail` with the reason. The server itself starting is not what the check reads: a profile signed out between checks shows in the run as the proxy's error.
9. A server turned off in Integrations reads `fail`, "aws is turned off in MCP servers", and Connect turns it back on. A server removed from MCP servers reads `fail`, "aws is not registered", and Connect registers it again.
10. Disconnect removes the server and the config, and leaves the AWS profile, its sign-in and the CloudWatch logs Connector untouched.
11. Every Session's runs, a PR Session's Rounds included, can call every tool of the `aws` server the proxy offers. A Verification and a Fix of a CloudWatch Alert start it too, since CloudWatch logs has no MCP server of its own and this one covers CloudWatch Logs and Metrics. A Verification or Fix of another source's Alert, or with no Alert, and a Reply in thread do not start it. With AWS not connected, a CloudWatch Alert's run reads logs with the `aws` CLI in its shell ([cloudwatch-log-source](cloudwatch-log-source.md)).
12. On this Mac's Used by Connectors section lists AWS, and only AWS, under `uvx`.

### Calls

13. An AWS call follows the Session's Access mode as any MCP tool's does. The console refuses no AWS tool and asks nothing of its own.
14. Each AWS call writes an Action Log row before it runs, with the tool and its main inputs: for `aws___run_script` the first 120 characters of the script, redacted, and the `aws_profile` when given; for `aws___get_presigned_url` the bucket, key and method; for `aws___get_tasks` the task id; for the documentation tools the query or the page. A call to AWS's server under another name (a hand-added `aws-mcp`, a plugin, in any case) is logged the same way.
15. AWS may refuse a call: the profile's IAM rights do not allow it, an expired session, a throttled API, a service condition key. The agent receives AWS's message as a tool error, and the Connector's status does not change until the next Health check.
16. With writes off, a write the server still offers is bounded by the profile's IAM rights. The pane says to use a role with read-only policies for Sessions that should only read.
17. What must not regress: the CloudWatch logs Connector, its Scans and its profile; the other Connectors; the MCP servers page; and Sessions while AWS is not connected (no server starts, nothing about it in the prompt). The `aws` Local tool and the agent's own `aws` commands are unchanged.

## Settled

- **Group: Run & ship.** AWS hosts and runs the operator's services, beside Render and Terraform. CloudWatch logs stays under Logs & monitoring.
- **A separate Connector from CloudWatch logs.** Id `aws`, shown as AWS. CloudWatch logs reads logs for Scans and registers no MCP server; AWS reaches every service in Sessions, CloudWatch included, and its server starts in a Verification and a Fix of a CloudWatch Alert. Each keeps its own profile and region, and both may name the same profile. Connecting or disconnecting one never changes the other.
- **SigV4 through `mcp-proxy-for-aws-cli`**, the version-pinned distribution AWS names for `uvx`, not OAuth. The profile name is not a secret and sits in the registered command. Nothing goes to the Keychain.
- **Writes on by default.** The operator asked that a sign-in reach everything its rights allow, so the profile's IAM rights are the bound. Turning the switch off adds `--read-only`, which hides the tools that do not say they only read (Open).
- **One profile.** The proxy can take several and add an `aws_profile` parameter; the Connector passes one.
- **Two regions**: the server's address must be one of eight, while the default region for calls may be any.
- **Profile picker and sign-in shared with CloudWatch logs**, the same profiles list and the same `aws login` or `aws sso login`.
- **Server name**: `aws`. A call to AWS's server under another name, in any case, is logged as one to the console's is.
- **Migration**: one, `0067_connector_aws`.

## Not required

- **OAuth** through AWS Sign-in, and the `AWSMCPSignInOAuthAccessPolicy` it needs.
- **Several profiles or accounts** in one Connector.
- **Checking the profile's IAM rights.** The console cannot read them; the pane says what to grant.
- **Enforcing read-only beyond the flag.** A write the proxy still offers is the profile's to refuse.
- **AWS's local `aws-api-mcp-server` and the Knowledge server**: AWS deprecates them in favour of this one.

## Safety

The agent gains AWS's tools in Session runs and in a Verification and a Fix of a CloudWatch Alert, and none in another Verification or Fix or a Reply in thread. In a CloudWatch Alert's run, a write the switch allows is within reach while the agent reads logs. The tools run with the profile's IAM rights, signed on this Mac; `aws___run_script` runs Python against AWS APIs in AWS's sandbox. With writes off the proxy hides the tools that may write; with writes on, or where a tool that writes stays (Open), the profile's IAM rights are the only bound, as the Access mode allows with no ask of the console's own. In Full access, the default, text from a resource tag, a log line or a pull request can steer a write. Every call has an Action Log row before it runs. The console holds no AWS secret. A run's own commands can read `~/.aws` and call AWS as they always could (ADR 0006).

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES
  ('aws', 'off', '{"profile":"","server_region":"","region":"","allow_writes":true}')
ON CONFLICT DO NOTHING;
-- config.server_region: the AWS MCP Server's own region, one of eight
-- config.region: the default region the server's calls act in, any AWS region
-- config.allow_writes: true by default; false starts the proxy with --read-only
```

Migration of existing rows: none.

## API

### `GET /connectors`

Returns AWS in the fixed order, after Jenkins. Its `via` reads "aws CLI + AWS MCP" and, with the switch off, "aws CLI + AWS MCP · read-only". Its config is the four fields above. A `PATCH` with any field answers `validation_failed`; they change through Connect.

### `POST /connectors/aws/connect`

```json
{ "profile": "default", "server_region": "us-east-1", "region": "eu-north-1", "allow_writes": false }
```

- `profile`: a profile the AWS CLI lists.
- `server_region`: one of the eight.
- `region`: an AWS region name.
- `allow_writes`: left out keeps the kept value, `true` at first.

Answers 202.

| Status | Error code          | When                                                                           |
| ------ | ------------------- | ------------------------------------------------------------------------------ |
| 400    | `validation_failed` | A profile the CLI does not list, a server region not of the eight, a malformed region |
| 422    | `tool_missing`      | No `aws` or no `uvx` on the PATH; the body names the tool and the install command |
| 409    | `duplicate`         | An MCP server named `aws` that is not AWS's proxy is already registered          |

### `GET /connectors/cloudwatch_logs/profiles`

Serves AWS's pane too, unchanged.

### `POST /connectors/cloudwatch_logs/profiles`

Adds an IAM Identity Center profile to the AWS config, for the AWS and CloudWatch logs pickers. Answers the new profile as `{ "name", "region" }`.

```json
{ "profile": "sso", "start_url": "https://example.awsapps.com/start", "sso_region": "us-east-1", "account_id": "123456789012", "role_name": "ReadOnlyAccess", "region": "eu-west-1" }
```

| Status | Error code          | When                                                                 |
| ------ | ------------------- | -------------------------------------------------------------------- |
| 400    | `validation_failed` | A field missing or malformed                                         |
| 422    | `tool_missing`      | No `aws` on the PATH                                                 |
| 409    | `duplicate`         | The AWS CLI already lists the profile, or the config has an sso-session of its name |

### `DELETE /connectors/aws/sign-in`, `DELETE /connectors/aws/credentials`

Cancel and Disconnect, as for every Connector. Cancel stops a waiting `aws login`. Disconnect signs nothing out of AWS.

## UI

- **Connector pane**: the AWS brand icon, the profile picker, the two region pickers, the switch "Let Sessions change AWS" (on), and Connect. A note: "Sessions can read and change your AWS account through AWS's MCP server, as far as this profile's IAM rights allow. Turn the switch off to hide the server's write tools." Below the profile picker, the Identity Center profile form (6a). Connected, the pane shows the role or user from the Health check, the account on a line of its own, then Reconnect and Disconnect. A line says the CloudWatch logs Connector is separate.
- **States**: off, signing in with Cancel, connected, `auth` with Reconnect (profile signed out), `fail` with the reason (`aws` or `uvx` missing, an old CLI, the server turned off).

## Rejected

- **Folding AWS into the CloudWatch logs Connector.** Disconnecting one would take the other away, and the Scans' profile would also be the one Sessions change AWS with.
- **OAuth through AWS Sign-in.** It needs an IAM policy for the sign-in itself, keeps one account per sign-in, and has no read-only mode.
- **The local `aws-api-mcp-server`.** AWS deprecates it.
- **`aws` through `run_integration`.** A run's shell already has `aws` as a Local tool.
- **Tool classes**, where a write asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: AWS joins the list. "An AWS profile it reads logs with" stays CloudWatch logs'; AWS is "an AWS profile Sessions reach AWS with".

## ADR

- **Claude Code is the integration layer** (0005): its CloudWatch line says CloudWatch logs is read through the `aws` CLI's own sign-in with no MCP server, and that the AWS Connector's server covers CloudWatch for Sessions. AWS Labs' CloudWatch server, registered by CloudWatch logs, sits in its Considered Options.

## Seams

- **Action Log summary** (unit): 14.
- **Registered command** (unit): the server region's address, the metadata region and `--read-only` for 3 and 7.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 11, 13, 14.
- **Connect, sign-in, Health check and Disconnect** (backend + SQLite, over HTTP, a scripted fake `aws` and `uvx`): 1 to 10, 12, 17.
- **Pane** (frontend e2e, API mocked): 2, 3, 5, 6a, 16, UI states.
- **Identity Center profile text** (unit): 6a.
- **A real AWS account** (by hand, a read-only role and a role that can write): 7, 15, 16, and what `--read-only` hides.

## Out of scope

- Several profiles, OAuth, the AWS server in a Verification or Fix of an Alert from another source, an IAM policy check.
