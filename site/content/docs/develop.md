# Run from source

Build and run Ops Console from the repository, beside an installed copy. It is open source under the MIT License.

## Run it

You need Node 24 and pnpm; `mise install` sets both up.

```
git clone https://github.com/narrowananth/ops-console.git
cd ops-console
pnpm install
pnpm dev               # backend on 127.0.0.1:4556, UI on http://127.0.0.1:4555
pnpm dev:open          # open the UI signed in to the dev backend
```

The dev build keeps its data in `backend/.data` and its secrets under the service `ops-console-dev`, so it never touches the installed app on port 4545. <kbd>Ctrl</kbd> <kbd>C</kbd> stops it.

The Browser panel's Inspect needs DevTools built once with `pnpm devtools-frontend`: a 3.4 GB download and up to 19 minutes the first time.

## Google sign-in

A build from source has no Google client. To connect the Google Connectors, create a Desktop app OAuth client in your own Google Cloud project, enable the Docs, Sheets, Drive and Gmail APIs, then:

```
export OPS_CONSOLE_GOOGLE_CLIENT_ID='<your client id>'
export OPS_CONSOLE_GOOGLE_CLIENT_SECRET='<your client secret>'
```

Restart `pnpm dev`.

## Check and package

```
pnpm check             # lint, typecheck and tests in every package
pnpm db:generate       # write a migration after changing backend/src/db/schema.ts
pnpm package           # build a release package for this machine in out/
```

## Contribute

Write a spec with `/spec <what you want>` in Claude Code, then build it with `/ship <slug>` in a fresh session. You review and merge the pull request. The [architecture notes](https://github.com/narrowananth/ops-console/blob/main/docs/architecture.md) and [decision records](https://github.com/narrowananth/ops-console/tree/main/docs/adr) explain how the parts fit.
