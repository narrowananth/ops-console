# Dev tools into Sessions

**Status:** shipped
**Design:** the sidebar (`design/ops-console-sidebar.html`) has no Dev tools item.

## Problem

A Session reaches the operator's databases, and a Session is where the operator checks data and carries on to the fix.
A Dev tools page was a second place for the same questions, with its own terminal and scope picker, so there were two
screens to learn and the answers did not sit beside the code.

## Behavior

1. The sidebar has no Dev tools item and `/devtools` opens the Sessions page. A saved address or a link to it does the
   same.
2. An existing `devtools` Session stays. It opens in the Sessions page as a Session with no Repo, takes messages, and
   reaches every Connection whose Access Level is not none, as every run does
   ([connections-everywhere](connections-everywhere.md)). Its runs work in `devtools/` under the data folder, made with
   mode `0700`.
3. A `devtools` run is told to answer through the Connections' MCP servers: a question that names no Connection or type
   goes to every Connection it reaches, one that names a Connection or a type ("in mongo", "pg-tenant") only to those,
   and it says in one line which it picked before the first query. It hands rows back as Result and Comparison blocks
   ([10-dev-tools-compare](10-dev-tools-compare.md)). It has no Trigger.
4. No new `devtools` Session can be made: `POST /sessions` with that kind answers `validation_failed`. `POST /sessions`
   picks its handler by `kind`, and a body with no `kind` is a `repo` Session. `pr_review` or an unknown kind answers
   `validation_failed`.
5. The Agent runs page links a `devtools` run to its Session in the Sessions page.
6. A Result or a Comparison in any Session's transcript is drawn as a table, as
   [10-dev-tools-compare](10-dev-tools-compare.md) says.

## Settled

- **`devtools` Sessions stay** as a kind no new Session can have, so no history is lost and no migration runs.
- **Removed screens**: the Dev tools page and its scope picker. Their Result and Comparison drawing stays, since the
  transcript uses it.

## Not required

- **A Dev tools terminal** (tabs, per-terminal scope, typed-text drafts).

## Database

None.

## API

### `POST /sessions`

A body with `kind: "devtools"` answers `validation_failed`.

## UI

- **Sidebar**: no Dev tools item. The Operate group is Sessions, Pull requests, Monitor.
- **Sessions**: a `devtools` Session lists with the Sessions that have no Repo.
- **Agent runs**: the link for a `devtools` run opens its Session.

## Rejected

- **Delete the `devtools` kind and its Sessions**: a migration for history the operator may still want.

## Seams

- **Dev tools removal and session creation** (backend + SQLite over HTTP): 2, 3, 4.
- **Sidebar, redirect, Agent runs link** (frontend e2e): 1, 5, 6.

## Out of scope

- A Dev tools terminal, and deleting the `devtools` kind.
