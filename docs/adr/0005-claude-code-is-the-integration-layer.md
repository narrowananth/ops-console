# Each agent runs through its own driver; integrations are MCP servers and CLIs

The console runs each agent through that agent's own SDK or CLI, behind an Agent driver: Claude Code through the Claude
Agent SDK today, with room for more. The driver turns the agent's events into the console's steps, parts, Approvals and
usage, and says which console features the agent supports; the rest of the console speaks to drivers only. Each driver hands its agent the MCP servers a run of its kind gets: the Claude driver through the servers registered in each Claude Code folder, the Codex driver through the app-server's config for the run ([ADR 0011](0011-codex-through-its-app-server.md)). Everything
below that names Claude Code is how the Claude driver does it.

Every outside system the console reaches is an MCP server or a CLI registered with Claude Code, except New Relic's own
API when the operator chooses it, the Text generators the operator adds, Git host accounts with a pasted token
and the Issues page's trackers (all below). To
connect one, the console hands off to the provider's own browser sign-in: Claude Code's MCP OAuth,
or the CLI's login (`pup`, `gh`, `glab`, `bkt`, `slashdocs`, `aws`), or the browser sign-in an MCP server runs itself on its first call, as Microsoft's Azure DevOps server does, or the device code sign-in a server's own command runs, as the daemon runs Softeria's Microsoft 365 server with `--login` for Outlook and Teams. The operator types no token and fills no form before
Connect, the way claude.ai and ChatGPT connect, unless the provider ships no OAuth client a public repo can
bundle, or the operator picks an OAuth app of their own, as Slack's pane allows by its client ID. The Connector pane offers Connect, Reconnect, Disconnect and Delete,
and Cancel while a sign-in waits; config the console needs keeps its defaults. A secret the console must hold, such as an MCP server's env var, goes to
the Keychain. The console registers servers with `claude mcp add`. Fixed reads, such as a pull
request list or a health check, call the same servers and CLIs directly, with no model turn.
When a server lets any client register, the console holds an MCP sign-in of its own, made with the MCP SDK's OAuth
client and kept in the Keychain ([ADR 0004](0004-secrets-in-keychain.md)): Grafana Cloud's for Scans, and that of every
hosted MCP server the operator connects or signs in to. Its browser comes back to a loopback page that lives for one
callback, so [ADR 0003](0003-local-only-server.md) holds. Claude Code keeps its own MCP sign-ins per Claude Code folder,
so for the agent the console registers the Hosted bridge in every account and the Claude Code home in place of such a server: a small stdio server
that relays the hosted server's tools, resources and prompts, and asks the daemon for an access token at start and when
the server refuses one. The daemon is the only one that refreshes, one refresh at a time, so a refresh token the server
rotates is spent once. One sign-in then serves every Claude account, one added later and CLIProxy. A server that will
not register the console, or that pins its own client as Slack's does, keeps Claude Code's sign-in in each account. When a server will not
register the console, as New Relic's will not, the console may read the sign-in Claude Code stored for it, and never
refreshes it; the Signed-in check reads it the same way from each Claude account's own item. Both let a Scan call the hosted server's tools with no model turn. Connect also registers the server with
Claude Code, so the agent reaches the same logs through the same MCP server. The second path depends on Claude Code's
private storage and, on macOS, a Keychain prompt; the alternative, a model turn for each Scan, costs tokens and varies.
New Relic logs have a second route, for an organization whose administrator turned off New Relic's MCP server, a switch in
New Relic's Feature Control Manager that the console cannot change. The operator may give the console a User API key
(`NRAK-...`), and the daemon calls New Relic's regular API (NerdGraph) itself, over HTTPS to New Relic's documented host for
the chosen Region and nowhere else. The key
lives in the Keychain ([ADR 0004](0004-secrets-in-keychain.md)). Only one route is active at a time: connecting by one
replaces the other. The agent never sees the key: a run reaches New Relic through a read-only NRQL tool of the console's
own `ops-console` MCP server, which the daemon runs with the key. Scans read through the same queries on either route.
Text generators are the second exception, taken from t3code. Short background text, a new Session's title, the name of
a branch a commit lands on, a commit message the operator left blank and the title and description Create PR offers, may
come from a Text generator: a model API (OpenAI, Anthropic, OpenRouter, or any OpenAI-compatible server such as Ollama or
LM Studio) that the daemon calls itself over HTTP, with an API key the operator types into Settings › Text generation.
The key lives in the Keychain as `text-generator:<id>` ([ADR 0004](0004-secrets-in-keychain.md)), goes only to the
base URL it was saved for, and never follows a redirect. With Default chosen, or when the chosen generator is off or
fails, the console writes that text as it did before: the first sentence and Claude Code's name for a title, the file
names for a commit, the commits for a pull request.
Git host accounts are the third exception, taken from t3code. Pull requests are read and written through each host
CLI's own sign-in (`gh`, `glab`, `az`, `bkt`), and Settings › Git hosts may add accounts beside it: the host CLI's
browser sign-in again, for a second account or a self-hosted server, or a token the operator pastes, for a host with no
CLI the console drives (Forgejo and Gitea), a self-hosted server whose CLI sign-in the operator cannot run, or a second
account on one host. The daemon checks a pasted token with one identity call to the server it was given for and keeps it
only when the server says who it is. The token lives in the Keychain as `git-host-token:<id>`
([ADR 0004](0004-secrets-in-keychain.md)), goes only to that server over HTTPS, and is never shown again. Each Repo picks
an account or the default sign-in; the adapters read the account's token at each call, so a replaced or removed account
takes effect at once. A run in that Repo gets the account's token in the variables its host CLI reads (`GH_TOKEN`,
`GH_ENTERPRISE_TOKEN`, `GITLAB_TOKEN`), so the agent works as the same account.

Issue trackers are the fourth exception. The Issues page reads and writes a Repo's issues itself, with no model turn:
GitHub's and GitLab's through `gh` and `glab`, and Azure Boards, Forgejo, Jira, Linear and Shortcut over their own
APIs with a token the operator pastes into Settings › Issue trackers, one per Tracker account. The token lives in the
Keychain as `issue-tracker:<kind>:<account>` ([ADR 0004](0004-secrets-in-keychain.md)), goes only to that tracker's
address and never reaches a run. With no token kept, Jira and Shortcut go through their Connector's hosted server on
the console's Daemon sign-in, or the sign-in Claude Code holds for it, as Scans do.
Judgment work runs as agent sessions. The agent writes a pull request's text; the console pushes the branch and opens
the pull request through the Git host's CLI, as the operator ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)).
A run uses those CLIs in its own shell with the operator's sign-in, or asks the console to run one through its `run_integration` tool, which the daemon runs as the operator and records ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)).

Claude Code keeps an MCP server's OAuth sign-in in the Keychain item of the Claude Code folder it runs with, and each
Claude account has a folder of its own. So every run works in one shared folder, the Claude Code home, and signs in to
Claude through the Console relay: a daemon endpoint on `127.0.0.1` that runs reach as their Anthropic API
with a key made per run. The relay sends each request to Anthropic with the OAuth token of the Claude account the
switching rules pick for it, read from that account's own Claude Code item and never written, and moves a request a usage
limit refused to the next account with room, as CLIProxy does. An integration signed in once in the home, Slack and New
Relic included, serves every account, one added later and an account switch mid-run alike. No setting picks how runs
sign in: while Use CLIProxy is on, runs go through CLIProxy, and the relay again once it is off. The home and every
account's folder hold the same MCP servers: the console registers and removes each in all of them, and copies one a
folder lacks at start, when CLIProxy turns on or off and on Connect or Reconnect, so every integration is registered
where runs now work.
Only the sign-ins Claude Code makes stay in the folder they were made in.

An Agent account may name a Custom endpoint: an API of the operator's that stands in for the agent's own service (an
Anthropic Messages API for Claude Code, an OpenAI Responses API for Codex, an OpenAI-compatible chat completions API for
DeepSeek). Its runs go through the Console relay all the same. The run gets a relay key bound to that account; the relay
sends each of its requests to the endpoint with the key from the Keychain (`account-endpoint:<id>`) and moves none of
them to another account, and runs on other accounts never land on it. Codex reaches the relay at its Responses door
(`/v1/responses`), the one path every Codex run takes, and the endpoint is that account's destination there
([ADR 0011](0011-codex-through-its-app-server.md)). With the relay not listening, such a run does not start: nothing
goes around the relay.

## Consequences

The relay key reaches the run's environment, so a run's commands can read it. It reaches only the relay on this machine and
is refused once the run ends; the accounts' tokens never reach a run. The relay takes `/v1/messages`,
`/v1/messages/count_tokens` and `/v1/models` alone, caps a request at 64 MB and compares keys in constant time. It depends
on Anthropic accepting an account's OAuth token with Claude Code's own requests, as CLIProxy does. When Anthropic refuses
an account through the relay, or its sign-in cannot be read, the relay skips that account for an hour and sends the
request on the next account, so the run keeps the home and its integration sign-ins, as with CLIProxy; the Accounts page
offers Try relay again. Only with every account refused, or the relay unable to start, do runs work in their accounts'
own folders, where an integration Claude Code signs in to needs its own sign-in, and the run says so. That is a fallback
the console takes on its own, never a choice it offers. The home holds every run's transcripts and MCP sign-ins; its settings load into every run, so a hook found
there is removed before each run. A run's commands can read and change the home's sign-in and settings files, as
they can any file of the operator's ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)).

The Hosted bridge puts the daemon in the path of each access token: with the daemon stopped, a bridge cannot start.
The bridge proves itself with a key the launcher reads from the Keychain, so a run that reads the session token still
cannot fetch a token. The console checks a sign-in with one read-only identity call: its own with the Daemon sign-in's token, one
Claude Code keeps per account with the token read from that account's item, held in memory for the call and never
refreshed or written. On macOS, reading those items costs a Keychain prompt per account the first time; a refused prompt leaves the
check at reachable.

The key route makes the console depend on NerdGraph's schema as well, and it gives the operator a secret to create and
paste in, which the one-click sign-ins avoid. A User key reaches every account its user can open, and the daemon queries only
the one the operator picked; the docs advise a user with a read-only role. The console never reads the MCP route and the key
route at once.

A pasted Git host token is a secret the operator creates with whatever reach they give it, and the console holds it
where it held none before. A run in a Repo that uses it can read it from its environment, as it can read the CLI's own
sign-in today. In return a Forgejo server, a self-hosted server and a second account on one host all work, which the CLI
sign-ins alone could not give.

A Text generator gives the operator a key to create and paste in, and sends a new Session's first message and a
branch's patch to the API they chose. In return a title, a commit message or a pull request's text arrives in seconds,
for a fraction of an agent run's cost, and from any agent's Session, where only Claude Code named a conversation before.

A tracker token is one more secret to create and paste in, and the console depends on each tracker's API. In return the
Issues page reads Linear, Azure Boards and Forgejo, which offer no server the console can sign in to on its own, and
lists issues in a second with no tokens spent.

The console depends on each MCP server's tools and on the `claude` CLI's output format. A server
Claude Code cannot run is a server the console cannot use.

Google Docs, Sheets, Drive and Gmail are reached through a small MCP server the console ships and registers with Claude Code in
every Claude account: its tools call the products' REST APIs. The console runs Google's sign-in with a client the build ships,
through a loopback page on this machine that lives for one callback ([ADR 0003](0003-local-only-server.md)), and keeps the
refresh token in the Keychain; the server mints each call's access token from it. So one Google sign-in serves
every Claude account and CLIProxy, and no Claude config holds a Google token. The cost is a client the project owns, which runs
unverified, with Google's warning screen and a 100-user cap, and tools the console writes and maintains.

Gmail asks only for `gmail.readonly`, and its tools only read: search, a message, a thread and the labels. Nothing sends,
drafts, labels or deletes. `gmail.readonly` is a restricted scope, so until Google verifies the shipped client, the
sign-in shows Google's unverified-app warning and works only for the test users of the client's Cloud project.

CloudWatch logs are read through the `aws` CLI's own sign-in (`aws login` or `aws sso login`), by the daemon for Scans,
and the CloudWatch logs Connector registers no MCP server. The AWS Connector rides the same sign-in: its own profile signs
AWS's proxy to AWS's hosted MCP server, and the profile and regions sit in the registered command. That server covers
CloudWatch Logs and Metrics for Sessions within the profile's IAM rights, and starts for a Verification and a Fix of a
CloudWatch Alert; without it, such a run reads logs with the `aws` CLI in its own shell. The console holds no AWS secret.

A service with no browser sign-in that gives the console a token of its own is reached through
Claude Code only. Bitbucket has two: Atlassian's MCP server for the agent, and `bkt` for the
console's own calls, such as the pull request list and the operator's merge. The console holds no Bitbucket token; `bkt` keeps its own in
the Keychain, and on macOS the Mac asks once before the daemon may read it. GitHub's OAuth needs a registered app and its secret, which a public repo
cannot ship, so GitHub uses `gh`'s device sign-in and the operator enters a one-time code the
console shows.

## Considered Options

- **Each host CLI's sign-in only, for Git hosts**: the console held no Git host secret, and every pull request went
  through `gh`, `glab` or `bkt` as the operator. It lost because Forgejo and Gitea ship no CLI the console drives, a
  self-hosted server often cannot run the CLI's browser sign-in, and the operator wanted a second account per host for
  some Repos.

- **Claude Code as the only agent, other providers through it**: the console once planned to reach ChatGPT accounts by
  translating Claude Code's requests to ChatGPT's Codex backend in the Console relay. It lost because it kept one
  agent, the translation lost detail, and it posed as the Codex CLI against a backend that is not a public API. Each
  agent's own SDK or CLI runs it as its maker ships it.
- **Per-service API clients**: each would duplicate the auth and config Claude Code already holds.
- **No typed keys at all, and background text from the agent or the console's own rules**: titles came from Claude Code's
  name for the conversation after a whole run, and commit messages, branch names and pull request text from file names
  and commits. It kept every integration a one-click sign-in. It lost to t3code's Text generators: a model API needs a
  key, and the operator wanted faster, cheaper and better-worded background text from any agent.
- **AWS Labs' CloudWatch MCP server, registered by CloudWatch logs** through `uvx` with the profile and region: a narrow
  set of CloudWatch tools for the agent. It lost once the AWS Connector's hosted server covered CloudWatch for Sessions:
  two AWS servers meant a second registration in every Claude account, a `uvx` install for a log source, and two sets
  of tools in a run for the same logs. The daemon removes the `cloudwatch` server earlier releases registered.
- **Token and config forms before Connect**: the operator had to create a token on each service and
  paste it in. It lost to the redirect sign-in, which needs nothing typed.
- **The agent runs everything**: every refresh would cost tokens and seconds, and results could vary
  between runs.
- **`gws`, Google's Workspace CLI, for Docs, Sheets and Drive**: one CLI and one sign-in for all three. The operator would
  still bring a Cloud project and `gcloud`, the console would need a `run_integration` entry, and the three could not be
  connected apart.
- **The operator brings their own Google OAuth client for Docs, Sheets and Drive**: a Cloud project, two APIs and a form
  before the first Connect.
- **Gmail through Google's hosted Gmail MCP server, with the operator's own Google OAuth client**: Google keeps the tools,
  send, reply and forward among them, and the console writes none. The operator created a Web application client in
  their own Cloud project and pasted its ID and secret; the console handed the secret to `claude mcp add-json
  --client-secret` once per folder, and Claude Code signed in per folder. It lost to the bridge with the shipped client:
  the operator wants Gmail's one-click sign-in to match Google Docs', and read-only access. It gives up the send tools,
  and the shipped client carries a restricted scope Google has not verified.
- **claude.ai's Google connectors**: no client for the project to own, but each belongs to one Claude account, so Auto-switch to
  another account loses the tools, and Claude Code turns them off whenever CLIProxy sends a token.
- **Claude Code's own OAuth for Google's servers, with the shipped client**: the sign-in is kept per Claude account, so each
  account signs in again.
- **Google's remote MCP servers for Docs, Sheets and Drive, behind the console's bridge**: Google maintains the tools, but the
  servers are in Developer Preview and Google asks a billing account on the Cloud project before the API can be enabled, which
  an open-source project cannot ask of everyone who runs it.
- **A typed URL and key for Loki and New Relic, read with `logcli` and `newrelic`**: each needed an install and a key the
  operator had to create and paste in. The hosted servers' browser sign-ins replaced them, and the two CLIs left the
  `run_integration` allowlist.
- **MCP servers and CLIs only, with no direct API client**: kept every integration behind Claude Code, and left New Relic
  unreachable for an organization whose administrator turned off its MCP server. The key route is the one exception because
  New Relic's own API is the only way in there.
- **Issues through each tracker's MCP server only**: no token to paste, but Linear, Azure Boards and Forgejo have no
  server the console can sign in to by itself, and reading a list through a model turn costs tokens and varies.
- **A Custom endpoint that bypasses the relay**, as t3code sets `ANTHROPIC_BASE_URL` in an instance's environment:
  the run would reach the endpoint with its key in its own environment. It lost because the operator wants every run
  through the relay, the one place that adds keys, counts what each account served and refuses an ended run's key.
- **Each account's own folder as a choice beside the relay and CLIProxy**: the Accounts page once offered Console relay,
  CLIProxy and Per-account folders. It lost because folders undo what the relay is for: an integration signed in once
  had to be signed in again in every account, and the choice was one more thing to explain for a mode no one needs once
  the relay works. The folders stay only as the fallback for an every-account refusal.
- **CLIProxy as the only way to share one folder**: it works, but it is another program to install and keep running,
  and it hides which account served a run from the console's usage and switching.
- **Copying `mcpOAuth` between Claude Code's Keychain items**, so each Claude account holds the same MCP sign-ins: the
  console must never write those items ([ADR 0004](0004-secrets-in-keychain.md)), and a server that rotates its refresh
  token breaks every copy at the first refresh.
- **One shared Claude config folder, with a token per Claude account from `claude setup-token`**: the sign-ins would
  live in one item, but setup tokens are for inference only and the usage bars need more; not verified further.
- **The Hosted bridge holding the refresh token, as the Google bridge holds Google's**: two runs refreshing a rotating
  token at once sign each other out.
- **A model turn for each Scan of a hosted server**: the console could use Claude Code's sign-in with no stored copy, but
  every Scan would spend tokens and read the logs differently each time.
