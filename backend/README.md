# backend

The daemon: NestJS on Node 24. Installed, it listens on `127.0.0.1:4545` and serves the built UI,
`/api` and `/ws`. In development (`pnpm dev`) it listens on `127.0.0.1:4556` behind Vite and keeps its
data in `.data/`. Modules and data flow in [../docs/architecture.md](../docs/architecture.md).

```
src/
├── main.ts             # reads env, starts the daemon, stops it on SIGTERM
├── daemon.ts           # start-up order: lock, migrate, recover, listen, schedule
├── app.module.ts
├── mcp-exec.ts google-mcp.ts hosted-mcp.ts console-mcp.ts   # the launcher and the Google, Hosted and Console tools bridges, each its own bundle
├── common/             # logger, errors, paging, session token, recovery, /ws hub, data folder
├── db/                 # schema, migrations runner, Store.write
├── auth/               # session token guard
├── settings/           # registry and /api/settings
├── scheduler/          # in-process jobs
├── keychain/           # login Keychain adapter, handover between app versions
├── secrets/            # Secret references, read through 1Password's op
├── claude-cli/         # claude mcp add/remove/list/get/login
├── mcp/                # MCP Servers, Probe, the mcp-exec launcher, Daemon sign-ins, the Hosted and Google bridges
├── connectors/         # the Connectors: sign-in, MCP Server, checks, Disconnect and Delete
├── connections/        # Connections, Access Levels, checks
├── repos/              # Repos, local git reads
├── agent/              # Sessions, Agent SDK runs, hooks, transcripts, the console's own tools
├── triggers/           # the five Trigger skills and the console's lines for each Trigger
├── skills/             # Custom Skills, Skill packs, Default skills
├── accounts/           # Claude accounts, usage, Auto-switch, Smart usage, Console relay, CLIProxy
├── action-log/         # Action Log, Approvals
├── workspace/          # pull requests, PR Sessions, Agent Reviews, Pull request opening
├── monitor/            # Services, Scans, Alerts, Verification, Fix
├── browser/            # a Session's Browser panel: headless Chrome, the agent's browser tools, the Inspector relay
├── processes/          # Session processes, Local servers, the login environment
├── devtools/           # earlier devtools Sessions
├── setup-tools/        # the Setup tools of a Session's chat: Connections, Connectors, MCP Servers, masked secrets
├── health-watch/       # scheduled checks of Connections, Connectors and MCP Servers
├── privacy/            # what the Mac keeps, and deleting it
├── machine/            # Full Disk Access and Start at login gates, Local tools, Found databases
└── updates/            # newest GitHub release, install, auto-update
drizzle/                # Drizzle Kit output, never edited once applied
test/                   # daemon on a temporary data folder; fakes for claude, MCP and Keychain
```

| Env | Default |
|---|---|
| `OPS_CONSOLE_DATA_DIR` | `~/Library/Application Support/ops-console` |
| `OPS_CONSOLE_PORT` | `4545` |
| `OPS_CONSOLE_APP_DIR` | folder of `main.js`; holds `drizzle/` and `public/` |
| `OPS_CONSOLE_KEYCHAIN_SERVICE` | Keychain service name; `ops-console` unless set (dev uses `ops-console-dev`) |
| `OPS_CONSOLE_LAUNCHER` | `bin/ops-console` of the install that `mcp-exec` runs through |
| `OPS_CONSOLE_CHROME_PATH` | the Chrome a Session's Browser panel runs; unless set, Google Chrome in `/Applications`, on macOS run from the console's own copy |

`pnpm build` bundles `dist/main.js` with esbuild. Classes inject with explicit `@Inject(...)`:
esbuild does not emit decorator metadata.
