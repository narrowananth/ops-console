# Import Connections from the machine and from URLs

**Status:** shipped
**Design:** none. The agent in a Session does the import with the Setup tools.

## Problem

Operators already have their databases set up somewhere: a desktop client such as TablePro, TablePlus or DBeaver,
a `~/.pgpass`, the `.env` and `docker-compose.yml` files in their projects, or a config file their team shares at
a URL. Typing each one in means typing twenty lines to move twenty connections. Which clients an operator has differs
from one machine to the next, so the console cannot assume any one of them.

## Behavior

1. In any Session but a PR Session, the operator asks the agent to import ("bring in my local databases", "import from
   `~/work/api/.env`", "add the connections at https://example.com/team.yml"). The agent finds the sources, lists what
   it found, asks which to bring in, then saves each Connection with the Setup tools
   ([sessions-set-up-connections](sessions-set-up-connections.md)).
2. `read_local_file` reads any text file on the machine, up to 512 KB, and `list_local_folder` lists any folder.
   Neither asks the operator first. A binary file is refused, and a missing path returns `not_found`. A path macOS
   keeps from the daemon is refused with `no permission` in the message, which tells the operator to turn on Full Disk
   Access under Accounts & Privacy, On this machine. A folder lists at most 500 entries, A to Z. With `pick`, a list of
   keys, `read_local_file` parses a JSON file of up to 32 MB and returns only the part those keys lead to,
   pretty-printed: `["mcpServers"]` from a `~/.claude.json` too big to read whole. A key the file lacks returns
   `not_found`, and a file that is not JSON is refused.
3. `fetch_url` reads an http or https page as text, up to 1 MB, in 15 seconds at most, following redirects. Other
   schemes are refused, and so is a body that is not text. A host that does not answer is `upstream_failed`.
4. Before Claude sees what a file or page holds, the daemon swaps its secrets for `{{secret:<n>}}`. That covers the
   value of any field whose name contains password, pass, pwd, secret, token, API key, private key, credential,
   authorization or cookie (in .env, JSON, YAML, TOML, INI and XML shapes), the password of a URI, the password on each
   `.pgpass` line, and a private key block. A field whose name ends in a setting word (mode, type, kind, method,
   source, provider, file, path, name, url, length, expiry, expires), such as `credentialModeJson` or `passwordFile`,
   keeps its value, and so does a value of `true`, `false`, `null`, `none`, `yes` or `no`. The tools resolve the
   placeholders inside the daemon; the secret never reaches Claude's transcript.
5. `list_keychain_items` finds items in the operator's macOS login Keychain whose service, account or label holds a
   given text, and returns names only, at most 200. `read_keychain_secret` returns one item's secret as a
   placeholder, after macOS asks the operator to allow it; it waits up to 2 minutes for the answer. An item that is
   not there returns `not_found`, and one the operator denies is refused with "denied".
6. `list_connections` returns the Connections the console has: name, type, Access Level, non-secret config and the
   status of the last check. `list_mcp_servers` returns the MCP Servers the accounts and Repos register: name, scope,
   transport and URL, read from the config files without a health check, headers left out. The agent skips a source
   whose name the console already uses.
7. A pasted database URL (`postgres://`, `mongodb+srv://`, `redis://`) gives the type, host, port, database and
   user. Its password becomes a placeholder.
8. `add_mcp_server` registers a remote MCP Server by its URL (`http` or `sse`, user scope), with optional headers
   whose values may hold placeholders. It runs at once. The agent then starts the sign-in with
   `authenticate_mcp_server`.
9. A source's name becomes the Connection's name, with each character other than a letter, digit, dot, dash or
   underscore made a dash.
10. When neither the source nor the Keychain holds a password, the agent asks for it in the Masked field, once for
    Connections that share a user and host, and the label names where it looked, such as "not in TablePro's file or
    the Keychain".

## Settled

- **Where the agent looks unprompted** on macOS: TablePro (`~/Library/Application Support/TablePro/connections.json`),
  TablePlus, DBeaver (`~/Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json`), DataGrip, pgAdmin,
  MongoDB Compass, RedisInsight, `~/.pgpass`, `~/.my.cnf`, and `.env` or `docker-compose.yml` files in the
  operator's projects. For MCP Servers, `~/.claude.json`, read with `pick`. The list lives in the Setup tools'
  instructions; none is required.
- **Reach**: any path, no approval. The agent sees only masked text from these tools.

## Not required

- Decoding a client's encrypted password store, such as DBeaver's `credentials-config.json`. The agent asks for
  that password in the Masked field.
- Keychain items in the data protection keychain, which `security` cannot read. TablePro keeps its passwords
  there.
- Approving each read or fetch.

## Safety

- A secret in a shape Behavior 4 does not know reaches Claude, and so does one under a name ending in a setting
  word, such as `apiKeyName` holding the key itself. Masking a setting would cost more: the agent took TablePro's
  masked `credentialModeJson` for the password.
- `fetch_url` runs from the daemon, so it can reach hosts on the operator's network.

## API

Setup tools of the console's in-process MCP server `ops-console` ([sessions-set-up-connections](sessions-set-up-connections.md)):

| Tool                   | Takes                                             | Returns                                               |
| ---------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| `list_connections`     | nothing                                           | `[{ name, type, access, config, status, status_detail, last_checked_at }]` |
| `list_mcp_servers`     | nothing                                           | `[{ name, scope, transport, url }]`; `url` null for stdio |
| `read_local_file`      | `{ path, pick? }`                                 | `{ path, size, truncated, text }`                     |
| `list_local_folder`    | `{ path }`                                        | `{ path, entries: [{ name, kind, size }], truncated }` |
| `fetch_url`            | `{ url }`                                         | `{ url, status, content_type, truncated, text }`      |
| `list_keychain_items`  | `{ filter }`                                      | `[{ kind, service, account, label }]`                 |
| `read_keychain_secret` | `{ kind?, service, account? }`                    | `{ placeholder }`                                     |
| `add_mcp_server`       | `{ name, url, transport?, headers? }`             | `{ added }`                                           |

A path is absolute, or starts at the home folder (`~/.pgpass`, `Library/…`).

## Seams

- **Backend + SQLite, through the console's MCP server** (a fake Keychain, a local HTTP server, files in a temporary
  folder): 2 to 6, 8.
- **Unit**: the masking in 4.
- **Setup tools' instructions**: 1, 7, 9 and 10 are instructions to the agent; no test pins them.
