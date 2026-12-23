# The Sessions list

Keep the Sessions list short: pin what matters, settle what is done and archive what you want out of sight.

## Sections

The list has four sections, top to bottom.

| Section | Holds |
| ------- | ----- |
| Pinned | Sessions you pinned, in your own order |
| Active | Every other open Session, newest activity first |
| Working | Active Sessions whose run is going |
| Settled | Sessions marked done, newest first. Folded, ten at a time |

The filter tabs (All, Needs you, Running), the Repo picker and the search narrow every section.

## Pin, settle and reopen

- Pin puts a Session at the top of Pinned. `mod+shift+p` pins or unpins the open one.
- Settle marks a Session done. It stays searchable. `mod+shift+s` settles or reopens the open one.
- Reopen, or any new message, moves a settled Session back to Active.

A Session cannot settle while its run is going, while it waits on you, or while a queued message waits.

Each row shows Settle on hover. Press it and drag up or down to settle a run of rows at once. Dragging a row between sections pins, unpins, settles or reopens it.

Unpin, settle and archive show a toast with Undo for 5 seconds. `mod+z` undoes it while the toast shows.

## The Session menu

The row's ⋯ menu, also in the open Session's header, holds Pin, Settle, Copy link, Copy Session ID, Copy branch, Auto-settle and Archive. After a run that ended on a usage limit it adds Resume and Cancel auto-resume.

## Archive

Archive takes a Session out of the list and the search, and stops its run. Settings › Archive lists archived Sessions with Unarchive and Delete.

## Auto-settle

Every 5 minutes the console settles a Session left alone for 7 days, or whose pull request merged or closed. Settings › Sessions sets the days (1 to 90, or off), whether a merge settles, and whether a Session with a pull request is ever settled for inactivity. Set one Session to Never with Auto-settle in its menu.

Pinned Sessions, a Session you reopened, and a Session with a run going or work waiting are never auto-settled.
