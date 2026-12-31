# Connections and integrations

Give the agent your services and databases, and the accounts it runs on. Every secret goes to your OS secret store. Type one in the masked field and the agent gets a placeholder in its place.

## Connectors

A Connector is a service you sign in to once in Integrations. Every agent and account can then use it.

| Group | Connectors |
| ----- | ---------- |
| Code & tickets | GitHub, GitLab, Bitbucket, Azure DevOps, Jira, Shortcut |
| Logs & monitoring | Datadog, Sentry, New Relic logs, Loki logs, CloudWatch logs, OpenTelemetry logs |
| Docs & design | Figma, Notion, slashdocs, Google Docs, Google Sheets, Google Drive |
| Run & ship | Render, Terraform, Jenkins, AWS, Vercel, Cloudflare, Stripe, Shopify |
| Chat | Slack, Teams, Outlook, Gmail |

1. Open Integrations and click the Connector.
2. Fill in what the pane asks for, if anything.
3. Press Connect and finish the sign-in in your browser.

If Connect needs a program you lack, such as `aws` or `npx`, it names the command that installs it. What the agent can change is what your sign-in or key allows. The log sources are on [Monitor and Fix](/docs/monitor/).

| Connector | Note |
| --------- | ---- |
| AWS | Pick a profile and regions. Needs `aws` and `uvx`. Turn off Let Sessions change AWS to make the tools read only |
| Google Docs, Sheets, Drive, Gmail | One Google sign-in each. Drive and Gmail are read only. If Google says it hasn't verified the app, click Advanced, then Go to Ops Console |
| Outlook, Teams | Enter the device code at Microsoft |
| Render | A read-only key lets the agent read; a read and write key lets it deploy |
| Terraform | HCP Terraform, US only. A run the agent starts can change real infrastructure |
| Jenkins | Needs the MCP Server plugin and Jenkins 2.541.3 or later |
| Stripe | The sign-in lasts 14 days, then press Reconnect |

Integrations › On this machine also lists programs you already have, such as Docker, kubectl, Terraform, gcloud and az. A missing program that a Connector needs has an Install button.

### Checks, Disconnect and Delete

The console checks every Connector every hour, and every Connection every two hours, with no browser open. A failing one shows why, and the sidebar shows a count. Turn on Alert when a connection, integration or server breaks in Settings › Notifications for a desktop alert.

- **Disconnect** stops the console using the Connector, deletes its token and takes access back at the service where it can.
- **Delete** also resets everything kept for it. Use it to start fresh with another account.

## MCP Servers

An MCP Server gives the agent more tools. Each Connector registers its own; others show under Other MCP servers in Integrations. To add one, ask the agent in a Session:

> Add the MCP server at https://mcp.example.com/mcp and sign me in.

The console registers it for every agent account and starts its sign-in. Servers you add with `claude mcp add`, or list in a Repo's `.mcp.json`, show too. Click a server to Authenticate, Reconnect, Disable or Remove it.

## Databases

A Connection is a database the agent may query. There is no Connections page: in any Session other than a PR Session, give the agent a database and it saves the Connection for you.

> Add the orders Postgres at postgres://reader@db.example.com:5432/orders, read only.

The agent works out the type, host and user, checks the login with one read, and saves it only if the check passes. When it needs a password, the Session shows a Masked field. It also finds databases on its own, in Docker, in your projects' `.env` and `docker-compose.yml` files, and in apps such as DBeaver. Ask "which Connections do I have?" for a list, and change or remove one in plain words.

| Access Level | The agent may |
| ------------ | ------------- |
| none | Not use it |
| read | Read only; writes are refused |
| read and write | Read and write, without asking |

A new Connection gets read where the type offers it, and none where it doesn't. Read is offered only where the database server enforces it.

<div class="callout warn">

Rows the agent reads go to the agent's provider. Give a production database read or none unless you want the agent to write there.

</div>

The types: Postgres, MySQL, MariaDB, SQL Server, CockroachDB, TiDB, OceanBase, PGlite, Oracle, SAP HANA, Dameng DM8, KingbaseES, libSQL, SQLite, DuckDB, Firebase, Spanner, MotherDuck, Turso, Cloudflare D1, ClickHouse, StarRocks, Redshift, Databend, BigQuery, Snowflake, InfluxDB 3, Trino, Presto, Teradata, Cloudflare R2 SQL, MongoDB, Redis, DynamoDB and Kafka.

## Servers

A Server is a machine you reach over SSH: a box at home, a cloud VM or one behind a proxy. The console runs your own `ssh` and reads `~/.ssh/config`, so a machine that opens in your terminal opens here too, and nothing is installed on it.

1. Open Servers and click Add server, or ask the agent in a Session: "Add the server web-1 at web-1.example.com, user deploy".
2. Pick how it signs in: what `ssh` does by itself, a key file, a pasted key or a password.
3. Compare the fingerprint with the machine's own and press Trust. If the machine later shows another one, the console refuses to connect until you trust that.

| Tab | Shows |
| --- | ----- |
| Overview | CPU, memory, disks, what needs attention, trends up to 30 days and the busiest programs |
| Workloads | What runs there: Docker or Podman containers, Kubernetes, Terraform folders, PM2 apps, `systemd` services and open ports, with logs, Start, Stop and Restart |
| Databases | The databases in those containers. Connect saves one as a Connection through SSH |
| Terminal | Shells on the machine or in a container, side by side |

The numbers come from Linux and macOS machines. A Windows machine shows as online, and its Terminal works.

<div class="callout warn">

A new Server gets read and write: the agent may run any command there without asking. Set its Access Level to read, for checks, workloads and logs only, or none in the Server's Settings tab.

</div>

The console checks each Server every 30 minutes, and the sidebar counts the ones that fail.

## Secrets in the Keychain

The console keeps every password, key and token in your OS secret store under the service `ops-console`: the login Keychain on macOS, the Secret Service on Linux and Credential Manager on Windows. The docs call it the Keychain on every OS. No secret goes to the database, a log file or the browser.

- **Masked field**: when the agent needs a password, you type it in a Masked field. The value goes to the console, never to the agent.
- **Placeholders**: the agent gets a placeholder such as `{{secret:1}}` in place of a secret. The console swaps the value back in only inside a call it makes itself, such as saving a Connection.
- **Output**: what a command or a service prints is shown as it is. A secret in it shows in plain text in the Session, Terminals and logs, and in a commit or a pull request that holds it.

A run's commands run as you, so a run can read a credential file of its own and send it on. Removing a Connection, an MCP Server, an account or a Connector deletes its secrets.

On macOS the Keychain may ask for your login password before the console reads a secret. Answer it on the Mac, or runs that need it fail after 60 seconds.

## Agent accounts

| Agent | Signs in with |
| ----- | ------------- |
| Antigravity | A Google account |
| Claude Code | A Claude account |
| Codex | A ChatGPT account |
| Cursor | A Cursor account; needs `cursor-agent` |
| DeepSeek | An API key |
| Google Gemini | A Google Workspace or paid Code Assist account |
| Grok | An xAI account |

Add one in Settings › Accounts › Add an account. Add as many as you like for each agent. One account is active at a time, and new Sessions start on its agent.

| Setting | Does |
| ------- | ---- |
| Auto-switch | Moves to another account when the active one reaches the Threshold |
| Smart usage | Uses first the account with the most weekly quota left per day |
| Threshold | The share of the 5-hour window, 1 to 100%, at which both move on |

Runs of Claude Code, Antigravity, DeepSeek, Google Gemini and Grok reach the Console relay on `127.0.0.1`, which sends each request on the account the switching rules pick. Turn on Use CLIProxy to let a CLIProxy server on this machine pick accounts instead.

An account's Settings, in its row menu, sets a display name and colour, a custom endpoint, the agent's program, launch arguments, environment variables and custom models.

### Usage

The card at the foot of the sidebar shows the active account's 5-hour and weekly use. The Usage page (`mod+u`) shows tokens, estimated cost and runs per account and per day. Cost is an estimate at API prices, not your bill. Activity shows what each run is doing, what runs cost, and why one failed.
