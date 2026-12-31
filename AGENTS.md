# AGENTS.md

README.md has project overview, CONTRIBUTING.md setup, checks and releases. Be extremely concise; sacrifice grammar for concision.

## What this is

Ops Console: local web app on top of Claude Code. Shows connected MCP servers, services and their
Datadog health, database connections, servers over SSH, open PRs and Claude sessions. The agent verifies a failing
route locally, the operator reviews, and only then does the agent fix and open a PR. Area specs say
what each screen does; the running app shows how it looks.

## Layout

- `frontend/`: React 18 + Vite web UI.
- `backend/`: NestJS daemon: API, WebSocket, agent runtime, terminal, scheduled jobs. SQLite store.
- `cli/`: `ops-console` command (start, stop, status, open, logs, update, uninstall and more; run bare, it lists all).
- `desktop/`: Electron shell around the UI the daemon serves.
- `shared/`: TypeScript types both sides import: REST bodies, WebSocket events.
- `install.sh`, `install.ps1`: `curl … | sh` installer and its Windows twin. `Formula/`, `Casks/`, `bucket/`: Homebrew and Scoop manifests. Release tarballs from `.github/workflows/release.yml`.
- `site/`: opsconsole.org: static docs site, built by `node site/build.mjs` into `site/dist`; Privacy and Terms come from the root `PRIVACY.md` and `TERMS.md`. Cloudflare Workers Builds deploys it from the `site` branch using `wrangler.jsonc`; `scripts/move-site.sh` moves that branch along `main`.
- `scripts/`: dev, packaging and release scripts, pre-push hook. `tools/biome/`: lint plugins.
- `docs/specs/`: one current-state spec per area (`system.md` maps them), plus a change spec while `/spec` and `/ship` work on it.
- `docs/adr/`, `GLOSSARY.md`: domain docs. `docs/` holds only ADRs and specs: no diagrams.

## Workflow

`/spec <description>` writes a change spec, `docs/specs/<slug>.md`. `/ship <slug>` in a fresh session
builds it to an open GitHub PR, folds it into the area specs it touches and deletes it. No Jira: the
area specs and ADRs are the record. The user merges; never run `gh pr merge`.

## Skills to reach for

Module shape: `codebase-design`. Architecture sweep: `improve-codebase-architecture`. Hard bug:
`diagnosing-bugs`. Datadog: `dd-pup`, `dd-logs`.

## Domain docs

Before design or code, read `GLOSSARY.md`, the area spec in `docs/specs/` and the ADRs in `docs/adr/`
touching the area. `docs/specs/system.md` maps modules to their area specs.

- Use glossary terms exactly. Term missing or fuzzy: settle it, add it to `GLOSSARY.md`.
- Change contradicting an ADR: flag it, stop, ask. Approved, rewrite the ADR in place: the replaced
  design joins Considered Options with why it lost; git keeps the old text.
- New ADR only when decision is hard to reverse, surprising, and a real trade-off.
- Docs state current intent. No history; that goes in commit message.
- A change that alters behavior updates its area spec in the same PR, so the specs always say what the code does.

## Invented requirements

A guard for a race or security case that no spec or ADR names is an invented requirement (shapes in
[CODING_STANDARDS.md](CODING_STANDARDS.md#invented-requirements)). Before writing one, tell the
user in words a 10-year-old follows: what goes wrong, how likely it is, how much code it adds.
Write it after their OK; until then the diff holds what was asked.

The console's kept rules are not invented requirements: a secret it stores lives in the Keychain and no API answer
returns it ([ADR 0004](docs/adr/0004-secrets-in-keychain.md)), and the server listens on loopback only
([ADR 0003](docs/adr/0003-local-only-server.md)). Keep them.

## Prose

Prose written into this repo goes through `humanizer`. `CODING_STANDARDS.md` carries the rule in
full, plus naming, test and comment rules review enforces. Commit messages go through
`commit-message`.

Read `git diff --stat` before reporting work done, and report from it. Step meant and skipped reads
as taken otherwise, and nothing downstream catches it.

## Skills

Vendored in `.agents/skills/`, linked into `.claude/skills/`, upstream sources in
`skills-lock.json`. Committed copy is the pin. `spec`, `ship` and `commit-message` are local to this
repo. Add one: `npx skills add <source> --skill <name> -a universal -a claude-code`; commit lock
and files as one.

## Commands

pnpm workspace. Run from repo root.

```
pnpm install
pnpm dev               # backend :4556, frontend :4555, data in backend/.data; installed app keeps :4545
pnpm dev:open          # open UI signed in to dev backend
pnpm check             # lint + site and scripts tests + typecheck + test, every package; husky pre-push hook runs it
pnpm check:site        # lint + site tests; what hook runs when only site and docs changed
pnpm db:generate       # Drizzle migration from backend/src/db/schema.ts
```

Installed app: `ops-console start | stop | status | open | logs | update | uninstall`.

## Public repo

`origin` is public on GitHub. No secrets, connection strings, internal hostnames, AWS account ids,
customer shop domains or people's emails in commits, specs, fixtures or screenshots. Use
`example.com`-style placeholders.

## Prod

Console may show PROD connections; agent treats them read-only unless the operator set write access
for that connection and approved the action. Command that writes to prod is the user's to run: name
it and stop.
