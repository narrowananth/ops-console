# Settings pages: the rest of t3code's rows

**Status:** draft
**Design:** Settings (`design/ops-console-sidebar.html`), with the pages below added to its list

## Problem

Settings covers what the console does day to day, but t3code's Settings has pages and rows the console lacks: a full
Archive, open-source licenses, a first-run Welcome, and depth on About, Diagnostics, Storage, Remote access, Accounts
and Usage. The operator wants each of those rows built the console's way.

## Behavior

### Archive

1. Settings › Archive lists every archived Session of every kind, newest archived first, read from the daemon 100 at a
   time. It draws 50 rows, and Show more draws 50 more, reading the next page once the drawn rows run out.
2. Rows sit under their Repo's name, Repos A→Z, with Sessions that have no Repo last under No Repo.
3. A row shows the title, the Repo, the branch, when the Session was made and when it was archived (the full date on
   hover), and its folder.
4. Search runs on the daemon and matches the title, the branch, the Repo's name and the Repo's folder, so a match past
   the first page is found. The inbox's own search still matches the title alone.
5. While Unarchive or Delete is on its way for a row, both buttons on it wait.
6. A right click on a row, or Shift+F10 on it, opens a menu: Unarchive, Delete…, Copy title, Copy branch and Copy
   folder path.
7. With nothing archived, the page says how a Session gets there. `/settings/archived` opens the Archive tab.

## Settled

- **All kinds in the Archive**: PR Sessions archived from the inbox show there too.

## Not required

- **Live count while paging**: the count reads `100+` until the last page is read.

## Safety

No change. Every action here was already the operator's own.

## API

- `GET /sessions?archived=true&q=` also matches the branch and the Repo's name and folder.
