# System

**Status:** current
**Screens:** none

Ops Console is a local daemon and web UI on top of coding agents. The daemon runs on the operator's machine, listens on
loopback only, keeps its state in one SQLite file and its secrets in the OS secret store, and drives the agents, git and
the integration CLIs as the operator. This spec holds what spans every area: the parts, the stack, where each module's
behavior is specified, and what the console stores. Each area's behavior lives in its own spec in this folder.

## Behavior

### Parts

1. `backend/` is the daemon: a NestJS app that serves the built UI, the REST API under `/api`, the `/ws` event hub and
   the `/browser`, `/processes` and `/server-terminals` streams on `127.0.0.1` ([ADR
   0003](../adr/0003-local-only-server.md)). The installed app listens on port 4545; `pnpm dev` runs the backend on 4556
   and Vite on 4555.
2. `frontend/` is the web UI (React 18, Vite). It talks to the daemon only through REST, `/ws` and the
   streams above, with the session token.
3. `shared/` holds the types and Zod schemas both sides import: every REST body and WebSocket event.
4. `cli/` is the `ops-console` command (start, stop, status, open, logs, update, uninstall and the rest). `desktop/` is
   the Electron shell beside the web UI ([ADR 0016](../adr/0016-a-desktop-shell-beside-the-web-ui.md)).
5. `site/` is opsconsole.org ([website](website.md)). `install.sh` and `install.ps1` install release tarballs; `Formula/`,
   `Casks/` and `bucket/` hold the Homebrew formula and cask and the Scoop manifests
   ([app and install](app-and-install.md)).

### Stack

6. Frontend: React 18, TypeScript, Vite, Tailwind CSS, TanStack Query for server state, Zustand for UI state, React
   Router, Zod, xterm.js.
7. Backend: NestJS on Node 24, the Claude Agent SDK, the Codex app-server and `cursor-agent acp` over stdio JSON-RPC, the
   MCP TypeScript SDK, `ws`, node-pty, `playwright-core` driving the operator's Chrome, and the `claude` CLI.
8. Database: SQLite through `better-sqlite3`, Drizzle ORM and Drizzle Kit migrations
   ([ADR 0001](../adr/0001-sqlite-for-console-state.md)). Jobs run in an in-process scheduler with no queue.
9. Secrets: the OS secret store through `@napi-rs/keyring` (Keychain, Secret Service, Credential Manager); what a
   run or a service prints is shown as it is ([ADR 0004](../adr/0004-secrets-in-keychain.md)).
10. Tooling: pnpm workspaces, Biome, Vitest, Supertest, Playwright, esbuild for the daemon and CLI bundles.

### Where each module is specified

11. Every outside system is an MCP server or a CLI registered with Claude Code; the console reads with the CLIs itself
    only where no model turn is needed ([ADR 0005](../adr/0005-claude-code-is-the-integration-layer.md)). Servers are
    reached with the machine's own `ssh` ([ADR 0035](../adr/0035-servers-through-the-machines-own-ssh.md)).
12. Backend modules and their specs:
    - `common`, `auth`, `db`, `settings`, `scheduler`, `updates`, `desktop-app`, `welcome`, `policy`: [app and install](app-and-install.md), [settings and appearance](settings-and-appearance.md).
    - `keychain`, `secrets`, `machine`: [app and install](app-and-install.md).
    - `agent`, `action-log`, `triggers`, `skills`, `accounts`, `drafts`: [agent runs](agent-runs.md), [agents and accounts](agents-and-accounts.md), [skills and triggers](skills-and-triggers.md), [usage](usage.md), [sessions](sessions.md), [composer and conversation](composer-and-conversation.md).
    - `workspace`, `repos`: [repos and worktrees](repos-and-worktrees.md), [git and diffs](git-and-diffs.md), [pull requests](pull-requests.md), [worktree cleanup](worktree-cleanup.md).
    - `monitor`: [monitor and fixes](monitor-and-fixes.md), [log sources](log-sources.md).
    - `connections`, `setup-tools`: [connections](connections.md), [browser and dev tools](browser-and-dev-tools.md) (saving, checks, Results, import).
    - `servers`: [servers](servers.md).
    - `connectors`, `claude-cli`: [connectors](connectors.md).
    - `mcp`: [MCP servers](mcp-servers.md).
    - `browser`, `processes`, `devtools`: [browser and dev tools](browser-and-dev-tools.md).
    - `health-watch`, `diagnostics`, `feedback`: [diagnostics and health](diagnostics-and-health.md).
    - `reads`: the read thread, item 17 below.
    - `privacy`, `maintenance`: [privacy and storage](privacy-and-storage.md).
    - `keybindings`, `themes`: [settings and appearance](settings-and-appearance.md).
13. Frontend folders follow the same areas: `workspace` (Sessions and Pull requests pages), `monitor`, `integrations`,
    `servers`, `repos`, `skills`, `activity` and `agent-runs`, `usage`, `settings`, `privacy`, `browser`,
    `notifications` ([notifications](notifications.md)), `keybindings`, `palette`, `appearance`, `i18n`,
    `welcome`, `agents` (accounts and the conversation's parts), `health`, `mcp`, `triggers`, `devtools`, `app` (shell,
    sidebar, routes), `lib` (API client, queries, `/ws` events),
    `styles` (theme tokens) and `components/ui` (the shared controls).

### What the console stores

14. `state.db` holds what the console owns: settings the operator changed, Agent accounts, Sessions, Connections and
    Servers without secrets, Repos, Services, Routes, Scans, Alerts, Reports and Fixes, the Action Log and Approvals,
    run steps, usage and outcomes, the Usage history, health checks, Custom Skills and installed Skill packs,
    Session processes, Drafts and queued messages. `backend/src/db/schema.ts` is the full list.
15. Pull requests stay on the Git host. Conversations stay in each agent's own store: Claude Code's transcript, the Codex
    thread and Cursor's session, with the console's copy of Cursor turns in `cursor_turns`.
16. Secrets stay in the OS secret store and in daemon memory only.
17. The Services list, the Alerts list, its overview and Insights are read on a second thread, through one read-only
    connection, so other requests, runs and terminals go on. Each read sees everything saved before it began and nothing
    of a change made while it runs. Reads wait for each other. A thread that dies fails the reads it held with
    `internal`, and the next read starts a new one. Stopping the console ends it before the database closes.
18. A list reads each table once for the whole list, however many rows it answers.

## Settled

- **One process, one file**: the daemon, its jobs and its state live in one process and one SQLite file, so install and
  backup are a folder and nothing else runs beside it.
- **Own column or JSON**: a value a query filters, sorts, joins or adds up has its own column. A small group read only
  with its row is one JSON text column with a `json_valid` check. A list that is searched or grows is a table.
- **JSON text over JSONB**: any SQLite tool shows it, and the values are too small to gain.
- **TypeScript for the daemon's reads**: the time went into reading per row. Rust would need its own build for each
  package.
- **`shared/` is the contract**: a REST or WebSocket shape changes in `shared/` and both packages type-check against it.
- **Area specs lead the screens**: each area spec says what its screens hold and do. Navigation is a left sidebar, there
  is no Connections page (the agent saves Connections from a Session), and Merge is the operator's button only.

## Not required

- **Diagrams**: the docs hold no diagrams or flowcharts. Behavior is stated as numbered invariants in the area specs.
