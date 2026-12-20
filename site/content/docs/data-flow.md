# Data flow

See what moves between your machine, the agent's provider and each service you connect. None of it goes to a server the project runs. The [privacy policy](PRIVACY.md) has the short version.

## Who calls what

| Caller | Example | Where the result goes |
| ------ | ------- | --------------------- |
| The console itself | A Scan, a health check, listing pull requests | Stays on your machine |
| The agent's tools | An MCP Server tool, a `run_integration` command, a file it reads | To the agent, then its provider |
| The agent's commands | A build, a test, `curl` | Straight to the host named, then to the agent and its provider |
| The Browser panel and Terminals | A page's requests, a shell | As from your own browser and shell; no model is involved |

Log Samples and Reports reach the provider only when a Verification or a Fix puts them in a prompt.

## By route

| Route | Connectors | Who calls the service | Where the result goes |
| ----- | ---------- | --------------------- | --------------------- |
| CLI the daemon calls | Datadog (`pup`), GitHub (`gh`), GitLab (`glab`), Bitbucket (`bkt`), slashdocs | The daemon, for the console's own reads. For the agent, the daemon runs any command it asks for through `run_integration`, at once. | A console read stays on your machine. A command the agent asked for returns its output to the agent, so it goes to the agent's provider. |
| Hosted MCP server | Loki logs, New Relic logs | The daemon, for Scans of Loki on the Grafana Cloud route and of New Relic, with no model turn. It calls Grafana Cloud's tools with a token it holds in your Keychain, which it got by signing in itself. It calls New Relic's tools with the sign-in Claude Code stored for that server, which it reads at the moment of the call and never writes or refreshes. For the agent, Claude Code calls the same servers, registered by Connect, with its own sign-in. When you choose the User API key route for New Relic, the daemon calls New Relic's own API (NerdGraph) with your key, which sits in your Keychain, and the agent asks the console to run its NRQL queries, so the agent never holds the key. | A console read stays on your machine. What a server returns to the agent goes to the agent's provider. Loki lines and New Relic events reach the agent's provider only as Samples in a prompt or as the agent's tool output. |
| Loki's own address | Loki logs on a self-hosted Grafana or a Direct Loki | The daemon, for Scans, with no model turn. It calls the Grafana or Loki URL you entered, which may be on your machine or elsewhere, with the token you gave, which sits in your Keychain. The agent gets no MCP server for it and works from the Samples in its brief. | A console read stays on your machine. Lines reach the agent's provider only as Samples in a prompt. |
| MCP Server Claude Code calls | Jira, Slack, Sentry, GitHub, Datadog, Figma, Notion, Shortcut, Vercel, Cloudflare, Stripe, and Bitbucket through Atlassian | Claude Code, from your machine. A hosted server that lets the console register gets the console's own sign-in, kept in your Keychain, through the Hosted bridge the console registers in its place, which asks the daemon for each access token. Any other server keeps Claude Code's own sign-in. | The agent, then its provider |
| Local MCP server with no sign-in | Shopify | Claude Code starts Shopify's Dev MCP server with `npx` on your machine. It reads Shopify's public docs and API schemas, and no account. | The agent, then its provider |
| AWS's proxy | AWS | Claude Code starts AWS's proxy with `uvx` on your machine. It signs each request to AWS's hosted MCP server with your AWS profile, and that server calls the AWS APIs, or runs a script in AWS's sandbox. | The agent, then its provider. The console holds no AWS key. |
| MCP Server with a key | Render, Terraform, Jenkins | Claude Code starts the server through `npx mcp-remote` on your machine. The key or token comes from your Keychain when the server starts and reaches that process only. The server calls Render, HCP Terraform or your own Jenkins with it. | The agent, then its provider. The agent never sees the key. |
| Microsoft's Azure DevOps server | Azure DevOps | Claude Code starts Microsoft's server with `npx` on your machine. With Microsoft sign-in, the server signs in itself in your browser on the first call, and the console holds nothing. With a personal access token, the token comes from your Keychain when the server starts and reaches that process only. | The agent, then its provider. The agent never sees the token. |
| Softeria's Microsoft 365 server | Outlook, Teams | The daemon runs the server's own device code sign-in with `npx` on your machine, once for each Connector; you enter the code at Microsoft. The server keeps each Connector's tokens in its own encrypted file in the server's folder, with the file's key in your login Keychain, or in a file beside the tokens when it cannot reach the Keychain. Claude Code starts the server for the agent, and it calls Microsoft Graph as you. The console holds nothing. | The agent, then its provider. The agent never sees a token. |
| Program on your machine | Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az, nginx | The agent, when it runs the command in your Session, as you would in a terminal. The console's own check of which programs exist runs each program's version command, and reads no config file or credential. | A command the agent ran returns its output to the agent, so it goes to the agent's provider. The console's own check stays on your machine. |
| Log folder | OpenTelemetry logs | The daemon, which reads the folder on your machine as you, read only. No service is called. | A console read stays on your machine. The records reach the agent's provider only as Samples in a prompt. The agent never reads the folder. |
| AWS CLI and MCP Server | CloudWatch logs | The daemon, which calls the AWS CLI as you with your profile, for the console's own reads. CloudWatch logs has no MCP server: for the agent, Claude Code starts the AWS Connector's proxy on your machine when you connected it, and it calls AWS from there with that Connector's profile. Otherwise the agent runs the AWS CLI in its own shell. | A console read stays on your machine. What the AWS server or CLI returns goes to the agent, then its provider. Events reach the agent's provider only as Samples in a prompt or as the agent's tool output. |
| Google bridge | Google Docs, Google Sheets, Google Drive, Gmail | The bridge the console ships, which calls the product's REST API when the agent calls a Google tool. Gmail's tools only read. | The agent, then its provider. The agent never sees the refresh token, which stays in your Keychain. |

Where a row says Claude Code starts or calls a server, a Codex or Cursor run has its own CLI do it, with the same servers.

## The agent's provider

The agent's prompts, the files it reads and every tool result go to the provider of the Session's agent, under your account there:

| Agent | Provider |
| ----- | -------- |
| Antigravity | Google's Cloud Code |
| Claude Code | Anthropic's API |
| Codex | OpenAI |
| Cursor | Cursor |
| DeepSeek | DeepSeek's API |
| Google Gemini | Google's Code Assist |
| Grok | xAI |

While CLIProxy is on, requests go to a CLIProxy server on your machine instead, which sends them to the providers you set up. Rows the agent reads from a production database go too.

## The project's servers

The only requests tied to the project go to GitHub: the update check and the update download. The app never calls opsconsole.org.

See [Safety](/docs/safety/) for what keeps the server local, and [Privacy and cleanup](/docs/privacy-and-cleanup/) for what your machine keeps.
