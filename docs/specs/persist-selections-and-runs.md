# Persist selections and the sign-in

**Status:** shipped
**Design:** none; every page in `design/ops-console.html` keeps its layout. This spec changes what each page remembers, not what it draws.

## Problem

The operator opens an Alert on the Monitor, narrows the list to one source and a search, switches to Pull requests to check one, and comes back. The Alert and the filters are gone. The same happens on a reload, and closing the tab loses the sign-in as well: reopening the console asks for `ops-console open` again. Every page holds what the operator picked only while it is on screen, so moving around the console keeps undoing their work.

## Behavior

### Remembered view

1. On every page, what the operator picks stays picked until they change it: through switching pages, reloading, and closing the tab and opening the console again. Pages that have nothing to pick are left as they are.
2. The picked item of a page lives in the address, so Back and Forward step through picks and a copied address opens the same item:
   - Monitor: `?alert=<id>`.
   - Sessions: `?session=<id>`, with `&message=<id>` for a linked prompt.
   - Pull requests: `?pr=<repo id>/<number>`.
   - Integrations: `?open=connector:<id>` or `?open=mcp:<name>`, and the group.
3. Every other choice on a page is kept in the browser's local storage for that page:
   - Monitor: the source tab, the severity tab, Closed, Suspicious only, the logs search, how many logs are shown, each Alert's picked Report version, the range and the status codes.
   - Sessions and Pull requests: the Sessions search and filters, "show all" of idle Sessions, the Repo and branch picked for a new Session, the pull request search, Mine, Others or All, the Repo filter, the pull request tab, each pull request file's split and full view and whether it is open, the file tree's folds and sort, and which line's comment box and which thread's reply box are open. So are whether each page's list pane is folded and the Session's Browser, Changes, Terminals and Session panels: open or not, the Changes split, and their widths.
4. Typed drafts are kept per target until they are sent or cleared: a pull request comment by file and line or on the pull request itself, a reply by thread, a Request changes body by pull request, a Session's message box by Session, and a filter or search box by page.
5. Clicking a page in the sidebar opens it at the address it had when the operator last left it, Repos, Accounts & Privacy and Skills included; the Agent runs page opens at its plain address. Opening the console at `/`, or at an address that is no page, lands on the last page visited, `/monitor` the first time.
6. A link from the Monitor that names a Session opens it on the Sessions page and keeps `?session=<id>` in the address.
7. A picked item that no longer exists, such as a deleted Session or a dismissed and purged Alert, leaves the page in its nothing-picked state. The pick is dropped from the address and storage, with no error shown.
8. The Agent runs page keeps its view, the open run, its range and its filters in the address, Accounts & Privacy its tab, account and range, and Skills the picked skill.
9. A stored value that fails to read, from an older build or a hand edit, is ignored and the page shows its default.
10. Menus, confirm steps (Delete, Merge, Remove), dropdowns and "Copied" flashes start closed after a reload or a page switch.

### Sign-in

11. The sign-in token is kept in local storage, so closing the tab and opening the console again lands where the operator left off. A daemon that answers `unauthorized`, such as after a reinstall that made a new token, clears the stored token and shows "Run `ops-console open` to sign in". Remembered views stay. A token an older build kept in the tab's session storage moves to local storage on the next load.

### What must not regress

12. A browser reload, a page switch or a closed tab never stops a run.
13. The page that loads first after a reload shows within the current timings: no extra request waits before it draws, and local storage reads are synchronous.

## Settled

- **Address or storage**: the item a page shows (Session, pull request, Alert, Integration) goes in the address. Everything else that shapes the page goes in local storage. This keeps links and Back working, and keeps addresses short.
- **Scope of storage**: per browser profile, keyed by page. Two tabs share it; the last change wins, and the other tab reads it on its next load.
- **Validation**: each stored value is parsed with a schema; a failed parse means the default (Behavior 9).
- **Transient UI**: menus, confirm steps and flashes are not remembered (Behavior 10). A confirm step for a destructive action never reopens on its own.

## Not required

- **Live sync between tabs**: a pick in one tab shows in another only after that tab reloads.
- **Sync between browsers or machines**: picks stay in the browser that made them.
- **Scroll position**: lists open at the top after a reload; the picked row is in the address and highlighted, but the list does not scroll back to it.
- **Runs through a daemon restart**: [runs-survive-limits](runs-survive-limits.md) covers a run the restart cut off; this spec keeps nothing of a run.

## Safety

The agent's reach does not change. The sign-in token is kept in local storage, so it stays on disk in the browser profile. The daemon listens on `127.0.0.1` only and checks the token on every request and WebSocket (ADR 0003). A new token, after a reinstall or `ops-console open` with a fresh one, replaces it.

## UI

- **Every page**: reads its remembered view on load before the first draw and writes each change as it happens. A pick that no longer exists falls back as in Behavior 7. Loading, empty and error states are unchanged.
- **Sidebar**: each item links to the page's last address (Behavior 5).
- **Monitor**: Alert, source tab, severity tab, Closed, Suspicious only, search, log count, Report version, range and status codes kept.
- **Sessions and Pull requests**: Session or pull request, filters, searches, split and full, open files, open comment and reply boxes, panels and drafts kept.
- **Integrations**: picked item in the address.
- **Sign-in**: closing and reopening the tab skips the sign-in panel while the token holds.

## Rejected

- **Keeping picks in SQLite through the daemon**: the same picks in every browser, but every page would wait on a request before drawing and every pick would need an endpoint. The operator works from one browser.
- **Only the address**: Back would step through every tick and tab change, and addresses would carry drafts.

## Glossary

- **Remembered view**: what the operator picked, ticked, typed or opened on a page, kept until they change it, through page switches, reloads and reopening the console.

## Seams

- **Browser (Playwright e2e)**: Behaviors 1 to 13. Pick and tick on each page, switch pages, reload, close the context and open a new page, then check the picks, address, drafts and open panels. A stale pick and a bad stored value check fallbacks; a stored token skips sign-in.

## Out of scope

- Live sync of picks between tabs and browsers: a later spec if the operator works across machines.
- Scroll position restore: later, per list, if long lists make it matter.
