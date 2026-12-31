# Contributing

## Layout

| Folder | What |
|---|---|
| `frontend/` | React 18 + Vite web UI |
| `backend/` | NestJS daemon: API, WebSocket, agent runtime, terminals, scheduled jobs; SQLite store |
| `cli/` | The `ops-console` command |
| `shared/` | Zod schemas and types both sides import: REST bodies, WebSocket events |
| `install.sh`, `install.ps1` | The installers: macOS and Linux, Windows |
| `Formula/`, `Casks/`, `bucket/` | The Homebrew formula and cask and the Scoop manifests, which the release workflow commits |
| `scripts/` | `pnpm dev:open`, `pnpm package`, the Homebrew formula and Scoop manifest renders, and the DevTools build |
| `desktop/` | The Electron desktop app |
| `site/` | The opsconsole.org docs site, built by `pnpm site` into `site/dist` |
| `docs/specs/` | What each area does today, one spec per area; start at [system.md](docs/specs/system.md) |
| `docs/adr/` | The decisions and why |
| [`GLOSSARY.md`](GLOSSARY.md) | Domain terms |

## Develop

Needs Node 24 and pnpm (`mise install`).

```sh
pnpm install
pnpm dev               # backend on 127.0.0.1:4556, UI on http://127.0.0.1:4555
pnpm dev:open          # open the UI signed in to the dev backend
```

It runs beside the installed app, which keeps 4545. The dev backend keeps its data in `backend/.data` and its
Keychain items under the service `ops-console-dev`, so it never reads or moves the installed app's. The tab reads
Ops Console (dev). On macOS launchd runs it as `Ops Console (dev).app`, so macOS
asks for Full Disk Access under that name, not the terminal's. The console's Keychain items move to each new build
of the app, so it reads them without asking. Its log streams into the `pnpm dev` terminal, and Ctrl+C stops it.
`OPS_CONSOLE_DEV_INLINE=1 pnpm dev` runs it in the terminal instead; macOS then asks for each Keychain item.

The Browser panel's Inspect button opens Chrome's DevTools, which `pnpm devtools-frontend` builds from the revision pinned
in `scripts/devtools-frontend.json` into `frontend/public/devtools-frontend`: a 3.4 GB download of build tools and 8 to 19
minutes the first time, then nothing until the pin changes. `pnpm package` and CI run it themselves; without it Inspect
opens an empty window in dev.

## Check

```sh
pnpm check             # lint, typecheck and tests in every package
pnpm check:site        # lint and the site's tests
pnpm db:generate       # write a migration after changing backend/src/db/schema.ts
pnpm package           # build out/ops-console-<os>-<arch>.tar.gz (.zip on Windows) for this machine
```

`pnpm install` sets up a husky pre-push hook that runs `pnpm check` before every push, or `pnpm check:site` when only the
site and docs changed. GitHub runs no check by itself; `gh workflow run ci.yml --ref <branch>` runs
`pnpm check` on macOS, and the type check with the backend, CLI and end-to-end tests on Linux and Windows.

## Try your build

To try the install flow from your build (it replaces the installed app, and `pnpm dev` can keep running):

```sh
pnpm build && pnpm package
(cd out && shasum -a 256 ops-console-*.tar.gz > checksums.txt)
OPS_CONSOLE_RELEASE_URL="file://$PWD/out" sh install.sh
ops-console stop && ops-console start
```

## Release

Pushing a `v*` tag builds the six packages (macOS arm64 and Intel, Linux x64 and arm64, Windows x64 and arm64), each on
its own OS's runner, installs and starts each with its own installer, turns Administrator access on and drives it end to end,
then attaches them to the GitHub Release and commits the Homebrew formula and the Scoop manifest. Running the workflow by
hand (`gh workflow run release.yml --ref <branch>`) is a dry run: the same builds and checks, with nothing published. Add `-f nightly=true`
to publish a nightly from that branch.

A change to the site alone deploys when it reaches `main`. One that changed the app too deploys after the release that
ships it.

Google Docs, Sheets, Drive and Gmail sign in with a Google OAuth client the build ships. The release reads it from the repo
secrets `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`; `pnpm dev` reads `OPS_CONSOLE_GOOGLE_CLIENT_ID` and
`OPS_CONSOLE_GOOGLE_CLIENT_SECRET`. A build with neither cannot connect them.

## Make a change

1. `/spec <what you want>` in Claude Code writes `docs/specs/<slug>.md`.
2. `/ship <slug>` in a fresh session builds it, verifies it on the running app and opens a PR.
3. Review and merge the PR yourself.
