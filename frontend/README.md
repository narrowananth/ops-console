# frontend

React 18 + TypeScript + Vite web UI. The installed daemon serves the built UI on
`127.0.0.1:4545`; in development Vite serves it on `127.0.0.1:4555` and proxies `/api`, `/ws`, `/terminals`,
`/server-terminals`, `/browser` and `/processes` to the backend on 4556. Stack and areas in [../docs/specs/system.md](../docs/specs/system.md).

```
src/
├── app/              # app gate, sidebar shell and its cards, routes, updates, running tasks, UI store, Display size
├── workspace/ monitor/ integrations/ repos/ agents/ agent-runs/ skills/   # the pages; workspace holds Sessions and Pull requests
├── servers/ activity/ usage/ settings/ welcome/   # the Servers, Activity, Usage and Settings pages, first-run set-up
├── browser/          # a Session's Browser panel, Inspector and Terminals dock
├── privacy/ health/ devtools/ triggers/ mcp/   # parts pages share: Storage & privacy, health checks, Results tables, a job's skill, MCP status
├── appearance/ keybindings/ notifications/ palette/ i18n/   # themes, shortcuts, alerts and toasts, the command palette, the Message catalogs
├── components/ui/    # shared controls: Tip, fold, side panel, resize handle, pathway, Markdown, Viewer
├── lib/              # api client, session token, queries, live events, Remembered view, chime
└── styles/           # theme tokens ported from the design
e2e/                  # Playwright against the built daemon
```

`pnpm test` builds the daemon and UI, starts the daemon on a temporary data folder and runs
Playwright. Run `pnpm exec playwright install chromium` once.
