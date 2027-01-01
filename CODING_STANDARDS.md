# Coding standards

Read at review. Setup and commands live in [CONTRIBUTING.md](CONTRIBUTING.md).

## Tests

Tautological tests considered harmful.

A test asserts an outcome the operator, a caller or a store observes, and fails only when that
outcome changes. Flag change-detector tests in the diff: reading a config value back instead of
driving the component that reads it, snapshotting markup no one reviews, matching exact SQL text or
migration names, asserting a fake's call order.

Flag a test bent to pass instead of code fixed: assertion loosened, `.skip` or `.only` added, the
unit under test mocked.

Tests run real code against real stores. Backend tests start the daemon on a temporary data folder
with its own SQLite file. A fake stands in only for what lives outside the process: Claude, the
`claude` CLI, the Keychain, Datadog, GitHub, Slack, an MCP server, launchd, the shell.

Tooling: Vitest in `backend`, `cli` and `desktop`, Playwright for the frontend (`frontend/e2e`), Supertest for
HTTP against `startTestDaemon`, `node --test` for `site/` and `scripts/`.

Before approving a new test, grep the behaviour it drives. A test already pinning the same outcome
gets extended; no second test elsewhere.

A bug fix adds a test only where no existing test fails on the bug.

## Comments

Keep comments short. Delete any claim from comments that is derivable from the code. A comment
states the current reason; history ("used to", "replaced") goes in the commit message.

## TypeScript

`strict` on in every package. No `any`; `unknown` at a boundary, narrowed once. No non-null `!`
except where a comment states the fact the compiler can't see.

A changed exported type in `shared/` is not done until `pnpm check` passes in every package.

## Invented requirements

Code guarding a requirement no spec or ADR states is a finding. Ask what the operator sees without
it; if nothing, delete it.

- Lock, mutex or `SELECT … FOR UPDATE` keeping loosely related rows in step.
- Re-check mid-request that narrows a race window and leaves it open.
- Retry, fallback or cache invalidation where the next scan or a reload already recovers.
- Client-side dedup of WebSocket events the server already sends once.

A spec's Not required section records guarantees given up on purpose. A guard the user approved
names its reason in the commit message.

## Boundaries

Parse an outside value once, where it enters: request body, WebSocket message, CLI output (`claude
mcp list`, `pup`, `gh`), MCP tool result, env, row read. Validate it there with a Zod schema into a
typed value and pass that inward. Past the boundary, trust the type: flag a re-check of what the
type already guarantees.

Catch an exception only where the code recovers or adds context; let the rest propagate. Flag a
catch that logs and rethrows, or wraps without adding anything.

## Security

Console code keeps the 18 rules the console gives its agents (`SECURE_CODE_RULE` in
`backend/src/agent/prompts.ts`). What each one means here; a break is a finding:

1. SQL injection: Drizzle binds values. `sql.raw` and `sql.identifier` take the console's own
   constants and numbers only.
2. Cross-site scripting: agent and provider text goes through the `Markdown` component. Agent HTML
   renders in a sandboxed frame without `allow-same-origin`.
3. Cross-site request forgery: the session token is a Bearer header, never a cookie. A GET changes nothing.
4. Server-side request forgery: a fetch of an address from outside has a timeout and a size cap, and sends no
   console credential to a host the operator did not name. `fetch_url` reaches local hosts by design (ADR 0006).
5. CORS: no route sends a CORS header. Every socket passes `httpGuard`'s checks.
6. Remote code execution: see Agent and shell.
7. Prompt injection: mark outside text in a prompt as data, and put it last or quote it as JSON, so no line in it can
   pass for the console's.
8. Session hijacking: the token stays out of logs, traces and queries (ADR 0003).
9. Exposed API keys: see Agent and shell. No secret goes on a command line, where `ps` shows it (ADR 0004).
10. Unauthenticated endpoints: every `/api` route sits behind the auth middleware. A listener outside it
    needs an ADR.
11. Mass assignment: map a parsed body to columns by name; never spread it into a write.
12. Webhooks: the console takes none. A sign-in callback acts only on a matching `state`.
13. Storage buckets: the console has none. Files go out through an authorized route or a media ticket.
14. Input validation: see Boundaries.
15. File uploads: cap the size, take the type from an allowlist, store under a name the console makes, serve
    with `serveFile`.
16. Excessive AI permissions: a tool checks the Access Level before it acts. Runs are not sandboxed (ADR 0006).
17. Privilege escalation: the daemon checks an Access Level or Access mode at each call; the page only greys it out.
18. Authentication bypass: compare secrets with `timingSafeEqual`, and refuse by default.

## Agent and shell

Spawn processes with an argument array (`execFile`, `node-pty` args), never a shell string built
from input. Every agent action that leaves the process (DB write, shell command, Slack, GitHub)
writes an Action Log row before it runs.

Secrets never reach the database, logs, WebSocket payloads or the browser. Read them from the
Keychain adapter at the moment of use.

## API responses

REST returns `{ data }` or, for lists, `{ data, meta }` with `meta.next_cursor`, or nothing for 204. Errors return
`{ error: { code, message } }`. `message` is specific and safe to show: no secret, no customer
data. The client branches on `code`, never `message`.

## Frontend

Server state through TanStack Query; UI-only state in Zustand. No fetch in components outside a
query or mutation hook. Shared components live in `frontend/src/components/ui`; colours and
spacing come from the theme tokens in `frontend/src/styles/theme.css`, never hard-coded.

Every panel has loading, empty and error states.

No native form controls: a pick-list is a `Dropdown`, a date a `DatePicker`, a time a `TimePicker`, a tick box a
`Checkbox`, a slider a `Slider`, all from `frontend/src/components/ui`. The OS draws `<select>`, `<datalist>` and checkbox,
date, time and range inputs in its own style. A Biome plugin in `tools/biome` fails `pnpm check` on them outside
`components/ui`.

A list of named things (Repos, projects, Services, envs, branches, Connections, servers, tools)
renders A→Z through `ascending` in `frontend/src/lib/sort.ts`. A list ordered by time or severity
(Sessions, Alerts, logs, messages, pull requests in a project) keeps that order.

## Performance

- A mutation callback (`onSuccess`, `onSettled`, `onError`) never returns `invalidateQueries`. TanStack Query awaits
  what it returns, so the button's spinner waits for every refetch. Write `void client.invalidateQueries(…)`. A Biome
  plugin in `tools/biome` fails `pnpm check` on it.
- A button never waits on network git. A click path reads the last fetch and lets a background read of the remote
  catch up.
- A list endpoint carries no unbounded column (Samples, report bodies, transcripts) and pages once it can grow past a
  few hundred rows. `backend/test/perf-budget.test.ts` seeds a busy console and fails a plain read that takes over
  300 ms or sends over 1.5 MB.
- A new MCP server a run starts needs an entry in `agent/mcp-scope.ts`. A run starts only the servers its kind uses.
- Every run logs its start-up stages: set-up, Claude Code with its MCP servers, model.
- A stream event patches the cached query it belongs to (`session.output` into the transcript). It refetches only
  when it cannot place the data.
- A page's code loads with its route (`React.lazy` in `app/shell.tsx`), and a library that only one page uses, such as
  xterm, loads with that page.

## Prose

Prose written into this repo goes through the `humanizer` skill, including ADRs, specs,
`GLOSSARY.md`, `README.md` and `CONTRIBUTING.md`. Titles count as prose. Code blocks, identifiers, commands and error
text stay exact.

## Naming

- Database tables: plural, snake case (`run_steps`, `session_pull_requests`).
- Domain types: singular, Pascal case (`Alert`, `Connection`).
- REST routes: plural (`/connections`, `/connections/:id`).
- Files: kebab case (`mcp-status-bar.tsx`, `monitor.service.ts`).
- WebSocket events: `<area>.<past-tense verb>` (`session.finished`, `alert.verified`).
