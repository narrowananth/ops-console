# Repo settings in Settings

**Status:** shipped
**Design:** Settings page (`design/ops-console-sidebar.html`): a Repo picker beside the tab's search box and Restore
defaults; no screen of its own.

## Problem

A Repo can set fourteen daemon settings for itself (Repo overrides): its default model, effort and Access mode, its
text generation choices, its auto-settle rules, Carry on runs after a restart, and its worktree cleanup and submodules.
Until now only text generation, worktree cleanup and submodules had a way in, each with its own picker in its own
section, and nothing showed which rows a Repo set itself or which it inherited. The operator could not tell, for one
Repo, what applies to it, and could not put it back in one place.

## Behavior

1. A value in force for a Repo is the Repo's override, else the daemon's stored value, else the setting's default. A
   Repo with no override inherits.
2. On the tabs that hold a Repo setting (General, Accounts, Text generation, Sessions, Worktrees), a **Settings for**
   picker sits in the tab's header: Every Repo, then each Repo A→Z, each saying how many settings it sets itself. The
   pick is kept in the address as `repo`, so it holds from one of these tabs to the next and a copied link opens on it.
   A Repo since removed reads as Every Repo.
3. With a Repo picked, the tab shows only the rows a Repo can set, under a note naming the Repo: a change applies to
   its Sessions only, a row marked Inherited follows the console, and settings a Repo cannot set are on Every Repo.
   Restore defaults gives way to **Reset all for <Repo>**, which makes the Repo inherit every setting again.
4. Each scoped row shows the value in force for the Repo. A row the Repo sets itself is marked **Overridden** with
   Reset beside it; Reset makes the Repo inherit that row again. Any other row is marked **Inherited**. Changing a row
   saves the Repo's own value, and the row turns Overridden. Hovering either mark lists where the value comes from,
   nearest first: the Repo's own, the console's, then the default, each level that inherits saying Inherits.
5. On Every Repo, a scoped row that some Repos set themselves says how many ("2 Repos set their own"), naming them on
   hover. A click asks first, then makes every one of them inherit it again.
6. A change made in another browser, or by the agent, shows at once: `repo_settings.updated` reads the overrides again.
7. A paired device without the `settings` Scope reads these tabs and changes nothing, as before.

## Settled

- **Repo override**: one row per Repo and setting in `repo_setting_overrides`; the fourteen settings are fixed in
  `shared/src/repo-settings.ts`. No new table.
- **Scope in the address**: `?repo=<id>`, so Back and Forward step through picks.
- **Every Repo** is the console's own value; there is no machine or checkout scope: the console runs on one machine.
- **Text generation and worktree rows** keep their own Inherit choices inside the Repo view; the page picker replaces
  their section pickers.

## Not required

- **Thread or checkout scope**: a Session has no settings of its own beyond its chips; t3code's checkout scope needs
  several machines.
- **Mixed switch state** as t3code draws it: Every Repo shows how many Repos differ instead.

## Safety

No change. The agent's reach is the same; the routes keep the `settings` Scope.

## API

Unchanged: `GET /settings/defaults`, `GET /settings/repo-overrides`, `PUT` and `DELETE /repos/:id/settings/:setting_id`,
`DELETE /repos/:id/settings`, `DELETE /settings/repo-overrides/:setting_id`.

### WebSocket `repo_settings.updated`

Server to client, `{ repo_ids, setting_ids }`, on every set and reset. The browser reads the overrides, the Repos and
text generation again.

## UI

Settings header: breadcrumb, Search settings, Settings for (on the five tabs), Restore defaults. Loading: rows show
their control disabled until the values arrive. Error: a failed save shows "Not saved:" under the row.

## Glossary

- **Repo override**: a Repo's own value of one of the daemon settings a Repo can set, which wins over the console's
  for its Sessions; each row is Overridden or Inherited when the Repo is picked in Settings for.

## Seams

- **Backend + SQLite** (`backend/test/repo-settings.test.ts`): 1, 6.
- **Browser** (`frontend/e2e/settings-scopes.spec.ts`): 2, 3, 4, 5.

## Out of scope

- Repo pin, hide, colour and icon, branch naming and workspace mode (the git-actions slice).
