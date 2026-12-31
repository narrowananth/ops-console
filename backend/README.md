# backend

The daemon: NestJS on Node 24. Installed, it listens on `127.0.0.1:4545` and serves the built UI,
`/api`, `/ws` and the `/browser`, `/processes` and `/server-terminals` streams. In development (`pnpm dev`) it listens on `127.0.0.1:4556` behind Vite and keeps its
data in `.data/`. Modules and their specs in [../docs/specs/system.md](../docs/specs/system.md).

```
src/
├── main.ts             # reads env, starts the daemon, stops it on SIGTERM
├── daemon.ts           # start-up order: lock, migrate, recover, listen, schedule
├── app.module.ts
├── askpass.ts          # hands `sudo` the stored password (Administrator access)
├── mcp-exec.ts google-mcp.ts hosted-mcp.ts console-mcp.ts   # the launcher and the Google, Hosted and Console tools bridges, each its own bundle
├── common/             # logger, errors, paging, session token, recovery, /ws hub, data folder
├── db/                 # schema, migrations runner, Store.write
├── auth/               # session token guard
├── settings/           # registry and /api/settings
├── scheduler/          # in-process jobs
├── keychain/           # OS secret store adapter, handover between app versions
├── secrets/            # Secret references, read through 1Password's op
├── claude-cli/         # claude mcp add/remove/list/get/login
├── mcp/                # MCP Servers, Probe, the mcp-exec launcher, Daemon sign-ins, the Hosted and Google bridges
├── connectors/         # the Connectors: sign-in, MCP Server, checks, Disconnect and Delete
├── connections/        # Connections, Access Levels, checks
├── servers/            # Servers over ssh: sign-in, metrics, Workloads, terminals, the Server door
├── repos/              # Repos, local git reads
├── agent/              # Sessions, runs, the Agent drivers, hooks, transcripts, the console's own tools
├── triggers/           # the five Trigger skills and the console's lines for each Trigger
├── skills/             # Custom Skills, Skill packs, Default skills
├── drafts/             # each Session's Draft
├── accounts/           # Agent accounts, usage, Auto-switch, Smart usage, Console relay, CLIProxy
├── action-log/         # Action Log, Approvals
├── workspace/          # pull requests, PR Sessions, Agent Reviews, Pull request opening
├── monitor/            # Services, Scans, Alerts, Verification, Fix
├── browser/            # a Session's Browser panel: headless Chrome, the agent's browser tools, the Inspector relay
├── processes/          # Session processes, Local servers, the login environment
├── devtools/           # earlier devtools Sessions
├── setup-tools/        # the Setup tools of a Session's chat: Connections, Connectors, MCP Servers, Servers, Secret placeholders
├── health-watch/       # scheduled checks of Connections, Connectors and MCP Servers
├── diagnostics/        # Diagnostics page, trace files, OTLP export
├── feedback/           # Feedback reports, Triage Sessions
├── reads/              # the read thread
├── privacy/            # what the machine keeps, and deleting it
├── maintenance/        # Reclaim, Keep awake, Background activity, repo fetches
├── policy/             # the Managed policy
├── keybindings/ themes/   # the Keybindings, the Published and Environment themes
├── desktop-app/ welcome/  # finding and installing the Desktop app, first-run set-up
├── machine/            # Full Disk Access and Start at login gates, Local tools, Found databases
└── updates/            # newest GitHub release, install, auto-update
drizzle/                # Drizzle Kit output, never edited once applied
test/                   # daemon on a temporary data folder; fakes for claude, MCP and Keychain
```

| Env | Default |
|---|---|
| `OPS_CONSOLE_DATA_DIR` | macOS `~/Library/Application Support/ops-console`, Linux `~/.local/share/ops-console` (under `XDG_DATA_HOME` when set), Windows `%LOCALAPPDATA%\ops-console\data` |
| `OPS_CONSOLE_PORT` | `4545` |
| `OPS_CONSOLE_APP_DIR` | folder of `main.js`; holds `drizzle/` and `public/` |
| `OPS_CONSOLE_KEYCHAIN_SERVICE` | Keychain service name; `ops-console` unless set (dev uses `ops-console-dev`) |
| `OPS_CONSOLE_LAUNCHER` | `bin/ops-console` of the install that `mcp-exec` runs through |
| `OPS_CONSOLE_GOOGLE_CLIENT_ID`, `OPS_CONSOLE_GOOGLE_CLIENT_SECRET` | the Google client the Google Connectors sign in with; unset, the one in the install |
| `OPS_CONSOLE_LOG_FILE` | none; the file the daemon's output goes to, whose size it watches |
| `OPS_CONSOLE_POLICY_FILE` | the OS's Managed policy; names another file, for tests |
| `OPS_CONSOLE_OTLP_TRACES_URL`, `_LOGS_URL`, `_METRICS_URL`, `_HEADERS` | the `OTEL_*` variables, then the URLs saved in Settings |
| `OPS_CONSOLE_TRACE_FILE`, `_TRACE_MAX_BYTES`, `_TRACE_MAX_FILES` | the trace file in the data folder, its size and how many are kept |
| `OPS_CONSOLE_CHROME_PATH` | the Chrome a Session's Browser panel runs; unless set, Google Chrome where the OS keeps it, or Chromium on Linux; on macOS run from the console's own copy |

`pnpm build` bundles `dist/main.js` with esbuild. Classes inject with explicit `@Inject(...)`:
esbuild does not emit decorator metadata.
