# Secrets in the OS secret store

The console keeps a password or credential in the Keychain. Its API never returns a secret field, it puts no secret on a
command line, and the agent that sets up a Connection or a server works with Secret placeholders. What a run, a process
or a service prints is shown, kept and posted as it is, and the console does not look for secrets in it. So a stored
secret that a command prints shows in plain text in the Session, the Terminals dock, the Action Log and the daemon log,
and in a commit message, a pull request or a comment the console sends to a Git host. A trace export URL set in the
daemon's environment is not a stored secret, so Diagnostics shows it as it is set, a login in it included.

The console keeps secrets in the OS's own secret store, through one adapter on `@napi-rs/keyring`, and calls it the
Keychain on every OS: the login Keychain on macOS, the Secret Service (GNOME Keyring or KWallet) on Linux and Credential
Manager on Windows. Credential Manager holds at most 2,560 bytes an item, so on Windows a longer value is split across
`<key>`, `<key>#1`, `<key>#2` and on, read back whole and deleted together. A Linux machine with no Secret Service running
refuses to store a secret with `keychain_unavailable`; the console writes no plain-file copy in its place.

Connection passwords, tokens and service-account keys live in the Keychain under the service
`ops-console`, keyed `connection:<id>`; an MCP Server's env vars are keyed `mcp:<name>`, and beside them `mcp-argv:<name>` holds the exact command the console
registered for that server, the only one the launcher hands the values to, the GitHub
Connector's `gh` token, the Render and Terraform Connectors' API keys, the Jenkins Connector's `Authorization` header with its API token, the Azure DevOps Connector's personal access token on its token route, and each Google Connector's client and refresh token included; the Loki logs Connector's own Grafana sign-in, the client the console registered and its tokens, is one item keyed
`connection:loki_logs_oauth`; the Daemon sign-in of a hosted MCP server, the client the console registered and its tokens, is
`mcp-sign-in:<name>`, and the launcher's `mcp:<name>` item of its Hosted bridge holds the key the bridge proves itself to the
daemon with and the address of the daemon's runtime file, never a token ([ADR 0005](0005-claude-code-is-the-integration-layer.md)); the token of a Loki read at its own address is one item for each setup, `connection:loki_logs_token_local` and `connection:loki_logs_token_prod`; the New Relic User API key, when New Relic logs are read through its API, is
`connection:new_relic_logs` ([ADR 0005](0005-claude-code-is-the-integration-layer.md)); the CLIProxy API key is `cliproxy:api-key`; an Agent account's
tokens or API key are `agent:<agent>:<id>`, an OAuth client secret its sign-in takes is `oauth-client:<agent>`, its Custom endpoint's key is
`account-endpoint:<id>` and a secret variable of it is `account-variable:<id>:<name>`; a Server's password or pasted key is
`server:<id>`, its key's passphrase `server-passphrase:<id>` and its administrator password `server-sudo:<id>` ([ADR 0035](0035-servers-through-the-machines-own-ssh.md)); and while Administrator access is on, on Linux and macOS, the operator's
sudo password is `admin:sudo-password`, which the daemon checks with `sudo` before it stores it, and which only the askpass
helper of the console's `sudo` reads, to hand to `sudo` ([ADR 0015](0015-administrator-access-by-default.md)). It is a
stored secret like the rest. `state.db` holds only the Connection's non-secret fields. Secrets are read at the moment of
use, and the console itself writes none to the database, the logs, WebSocket payloads or the browser.

Any of these items, or any string inside an item that holds JSON, may be a Secret reference instead of the secret:
`op://<vault>/<item>/<field>` for 1Password. The item keeps the reference. Every reader of the Keychain (the daemon,
the MCP launcher and the askpass helper) gets the secret, read through 1Password's `op` CLI at that moment: `op read`
for one reference, `op inject` for several, so a Connection with three references asks the operator once. A read
secret is kept in the daemon's memory for five minutes and never written to disk. 1Password decides who may read; it may
ask for Touch ID or the operator's password. `op` reads from 1Password's default account.

The handover below is macOS only. On Linux and Windows an item belongs to the user, not to an app, so a new version
reads it with no handover and no prompt.

Each ad hoc release is a new app, and macOS asks for the login password once per Keychain item an app did not
create. The previous version's app hands its items over when a new version first starts, and the daemon's reads wait
for that; `keychain-owner.json` in the data folder names the app that holds them. The daemon checks that app before it
runs it: a real path inside another version folder, a bundle that passes `codesign --verify --strict`, and the same
bundle identifier as its own. Releases are ad hoc signed, so these three checks are all that run. Once releases carry a
Developer ID, the previous app must also be signed by the same team as this app, an ad hoc previous app still passing so
the first signed release can take its items from the last ad hoc one, and a previous app of the same team needs no
handover, since macOS trusts both apps for the same items. That team check is not built yet
(`backend/src/keychain/handover.ts`) and must land with the first signed release. A failed check refuses the handover and the
items stay where they are. The check keeps a planted or damaged bundle from handing the new app items of its own
choosing. It does not stop someone who can already replace the installed app. It pins the team and never a `cdhash`,
which changes with every Node. The previous app's version is its folder's name, as trustworthy as whoever can write
there.

The Console relay reads each Claude account's own item, `Claude Code-credentials-<first 8 hex of the SHA-256 of the
account's folder>`, for the Claude sign-in (`claudeAiOauth`) it sends that account's requests with. It holds the access
token in memory, never writes the item, and has Claude Code refresh a token near its end by reading the account's usage
under the account's folder. The relay keys it hands runs are made per run, kept in memory only, and refused once the run
ends; they reach nothing but the relay.

On Linux and Windows Claude Code keeps these sign-ins in `.credentials.json` in its config folder (`~/.claude`, or the
account's folder) rather than in a store item, and the console reads that file the same way: read only, held in memory
for the call, never refreshed.

The daemon reads items it did not create: Claude Code's own, `Claude Code-credentials`, or through the Console relay the
Claude Code home's (named the same way from the home's folder), for the access token Claude Code stored for New Relic's
MCP server, and each Claude account's or the home's, `Claude Code-credentials-<first 8 hex of the SHA-256 of the folder>`,
for the Signed-in check of a server Claude Code signs in to. The token is held in memory for the call. The console never writes it to the
database, a log, a response or the browser, and never refreshes it, so Claude Code stays the only one that does. On
macOS, the Mac asks for its login password the first time for each item; a refusal reads needs auth for New Relic and sign-in not
checked for the Signed-in check.

The exception is the headers of an http or sse MCP Server. Claude Code sends them itself, so it
keeps them in its own config file in plain text. The console cannot hold them while Claude Code
sends them; the add form says so and suggests OAuth instead.

A server that reads its key only from a file path, as Firebase's does with a service-account key,
gets a copy for as long as it runs. The launcher reads the key from the Keychain when the server
starts, writes it to a new private folder (mode 700, the file 600) under `mcp-files` in the data folder, and removes the
folder when the server exits. The Keychain stays the only lasting copy; a launcher killed before it can clean up leaves
the folder in `mcp-files`. The data folder is readable to a run's commands ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)),
so a run can read the copy while the server runs.

A server that signs in by itself keeps its own sign-in, and the console stores nothing for it. Softeria's Microsoft 365
server, which the Outlook and Teams Connectors each register, runs its own device code sign-in and keeps the tokens in an
encrypted file (AES-256-GCM). Each Connector has its own file, in `ms-365-mcp-server/ops-console-outlook/` under the OS's app settings folder (`~/Library/Application Support` on macOS,
`$XDG_CONFIG_HOME` on Linux, `%APPDATA%` on Windows)
or `ops-console-teams/`, named to the server by `MS365_MCP_TOKEN_CACHE_PATH` and `MS365_MCP_SELECTED_ACCOUNT_PATH` in its
env, so signing one out leaves the other signed in. Only the file's 32-byte key sits in the OS secret store, in an item
the server owns and both share. `keytar` is optional for the server: when it does
not load, the key sits in a `.cache-key` file beside the tokens, and anything that reads that folder reads both. The
console accepts this and adds no guard for it. Microsoft hands out a new refresh token at each refresh and the server writes it to its
file, so that file is the one copy that stays current. A run's commands can read the file and the key as the operator
([ADR 0006](0006-agent-runs-are-not-sandboxed.md)).

## Considered Options

- **Masking**: the previous design. Every stored secret read `[redacted]` on the pages, in the transcript, tool output,
  the Action Log, Terminals and logs, and in the text the console posted, and a Sample's secret-looking and body values
  read the same. It lost because the operator wants text shown and sent as it is. It also missed secrets:
  a value under 6 characters, one in an encoding it did not know, or one the run's own `curl` sent went out anyway, and
  an ordinary word that was also a stored secret was hidden wherever it stood.
- **A command that prints a Keychain password asks first**, or is blocked: part of the Crucial operation check, which
  asked in every Access mode before a `security` command that printed a password or a call that used the session token.
  It lost because the operator wants runs never blocked and never stopped on the console's account.
- **Files in `~/.ops-console/secrets` with mode 600**, as the design shows: simple, but any process
  running as the operator can read them, and they end up in backups.
- **Encrypted column in `state.db`**: puts the key next to the data it protects.
- **The Outlook and Teams servers' tokens copied into the console's Keychain**, as every other Connector's credential is:
  one store for every secret. It lost because the server reads only its own store, and two copies of a refresh token
  Microsoft replaces at each refresh drift apart at the first one, leaving the console's copy dead.
- **Keeping file-only servers out of the console**: no key ever on disk, but Firebase could only be
  reached through servers set up by hand outside the console.
- **Refusing secret headers on MCP Servers**: keeps every secret in the Keychain, but blocks servers
  that only take an API key header.
- **A handover check with no team**, bundle identifier and `codesign --verify --strict` only: it fit an ad hoc app,
  which has no authority to name. Once builds carry a Developer ID, any validly signed bundle with the same
  identifier could hand over items, so the team rule replaced it.
- **Re-entering every secret at the first signed release**: no handover code to change, but a worse upgrade than a
  handover that already works.
- **A typed secret for Loki and New Relic**, a Loki bearer token or password and a New Relic User API key, kept as
  `connection:loki_logs` and `connection:new_relic_logs` for the `logcli` and `newrelic` CLIs: the operator had to create a
  key on each service and paste it in, and the CLIs had to be installed. The hosted servers' browser sign-ins replaced it.
  The New Relic key returned for an organization whose administrator turned off New Relic's MCP server, read by the daemon
  through New Relic's API with no CLI.
- **A New Relic token of the console's own**: New Relic's server takes a client registered for known MCP hosts, so the
  console could not sign in itself. It reads the one Claude Code stored.
- **A plain file of secrets where no Secret Service runs on Linux**: lets the console run on a headless machine, but any
  process of the user reads the file and backups carry it, the same reason files lost above. The operator starts GNOME
  Keyring or KWallet instead.
- **Copying a 1Password secret into the Keychain when it is saved**: no `op` at each use, but the copy goes stale
  when the secret rotates in 1Password, and the secret then lives in two stores. Reading at each use keeps 1Password
  the one copy.
- **One secret store of the console's own on every OS**, such as an encrypted file with a master password: the same
  code everywhere, but a password to type at every start, and a key the console would have to keep somewhere safe anyway.
