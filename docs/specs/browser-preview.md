# Browser panel parity

**Status:** shipped
**Design:** the Browser panel of `design/session-browser.html`. The zoom row, the Find bar, the markup dialog, the mini player, the cookie profile menu and Settings › Browser have no screen there; they use the panel's toolbar look and the kit in `components/ui`.

## Problem

The Browser panel shows the Session's pages and lets the agent drive them, but the operator lacks what a browser
gives: zoom, find, history, a screenshot to point at, a recording of what happened. The agent's clicks go unseen, a
page's alert or select menu stalls headless Chrome, a device page has one fixed size, and every Session starts signed
out. T3 Code's preview has each of these; this spec brings them to the Browser panel the Ops Console way.

## Behavior

### Zoom and find

1. `Mod+=` (or `Mod++`), `Mod+-` and `Mod+0` zoom the tab in, out and back to 100% while the panel or a Browser window
   has the focus, page included, in Chrome's steps from 25% to 500%. The Device menu has a zoom row (−, the zoom, +). A
   zoom other than 100% shows as a chip in the toolbar; a click on it resets. A change shows the zoom over the page's
   top right for a moment. The zoom is the tab's until it closes; Settings › Browser sets what a new tab starts with.
2. `Mod+F` opens Find over the page. Typing marks every match and scrolls to the first, showing `n/m`; Enter and
   Shift+Enter step round the ends; Aa matches case; Escape or × closes it and takes the marks off. A page that loads
   again is searched again.
3. The console's own shortcuts work while the page has the keyboard; a key no shortcut takes goes to the page.

### History

4. Each page a Browser panel shows goes into this browser's history, newest first, with its title and favicon; an
   Incognito Session adds nothing. Typing in the address field suggests pages from it; the arrows move, Enter or a
   click opens, Shift+Delete forgets the highlighted one. Words that are not an address get a "Search for …" row that
   opens the search engine Settings › Browser picks. A blank tab lists the recent pages, each with × to forget it.

### Screenshots and recording

5. Screenshot takes the page as it is and opens a markup dialog: draw, arrow, box, text and erase, six colors, Undo
   (`Mod+Z`) and Clear. "Add to message" puts the PNG in the composer's files; "Save to Output files" keeps it in the
   Session's Output files.
6. Record records the tab to a WebM video, at the frame rate Settings › Browser sets, marking clicks, keys and the
   agent's pointer when that setting is on. While it records the button shows Stop and the time. Stop saves the video
   to the Output files and the panel says its name. A recording ends by itself at 50 MB or when its tab closes, and
   says why.

### The agent

7. Where an agent's tool acts on the page, the panel draws the agent's pointer, with a ripple for a click and the
   action's name, for a moment. A tab the agent starts on comes forward.
8. While the Browser panel is closed and the agent drives a tab, the mini player shows that tab in the corner of the
   conversation, with "Agent is using this tab", and stays a moment after the agent lets go. It has Open (the panel),
   Picture in picture and ×, which hides it until the agent starts on a tab again. Settings › Browser turns it off.
9. Picture in picture, from the mini player or the toolbar, floats the tab over every window (Chrome and Edge). It
   lasts until it or the tab closes; the corner player gives way to it. A browser without it says so.
10. The agent has tools to wait for text or a load, read the tab's status, list and close tabs, answer a dialog, size the
    page, set its color scheme, choose in a select, save a screenshot, and start and stop a recording. Settings ›
    Browser, or a Repo's own setting, takes every browser tool from the agent.

### The page

11. A page's alert, confirm, prompt or leave-page question waits over the page for the operator or the agent to answer.
    Enter is OK, Escape is Cancel; a prompt has its text field. A load that raises one ends with the dialog open.
12. A page's `<select>` opens its options in the panel under the select, with its groups as headings. The arrows, Home
    and End move, Enter or a click chooses, Escape or a click outside closes it unchanged.
13. A device page (any size but Fill) has handles on its right edge, bottom edge and corner. A drag shows the new size
    and sets it as a custom size on release; a focused handle takes the arrow keys, 10 px a press, 50 with Shift.

### Cookie profiles

14. The toolbar's person button holds the Session's cookie profile: its own jar, Incognito (nothing kept after its Chrome
    closes) or a named profile shared with every Session that picks it. "New profile…" names one. Switching asks first
    and closes the Session's tabs. "Clear … cookies" clears the jar in use, after a confirm.
15. Settings › Browser lists the named profiles, each with its cookies and the Sessions using it: add (20 at most),
    rename, clear, delete (its Sessions go back to their own jar) and "Import cookies…" from a browser on this machine,
    for every site or the ones named. It sets the jar a new Session starts with. The browsers it reads are Google
    Chrome, Microsoft Edge and Firefox, plus Safari on macOS. Chrome and Edge on Windows are left out because their
    cookies are locked to Windows' DPAPI. Safari's cookie file needs Full Disk Access for Ops Console, and the import
    says so when macOS refuses it.

### Settings › Browser

16. Settings › Browser holds: agent browser access, where conversation links open, the search engine (Google or
    Bing), a new tab's page size, zoom and color scheme, the mini player, recording frame rate and input marks and the
    cookie profiles. Each is a daemon setting, so it holds in every browser.

### Preview tunnel

17. On a Paired device's Desktop app, "Open in your browser" on a loopback page opens it in the device's own browser
    through the Preview tunnel, so the page keeps its origin and hot reload. It needs the terminal Scope and refuses the
    console's own ports. Settings › Browser turns it off, which closes open tunnels.

## Settled

- **Zoom**: per tab, Chrome's steps; the default zoom applies to new tabs only.
- **History**: kept per browser like Chrome's own; not a daemon row.
- **Dialogs**: wait for an answer from the operator or the agent (operator decision 6, 2026-12-22).
- **Cookie profiles**: named jars may be shared between Sessions; per-Session and Incognito stay (operator decision 7).
- **Recording**: encoded in a hidden page of the Session's Chrome with its own MediaRecorder; no ffmpeg.
- **Mini player**: on by default.

## Not required

- **Operator control UI**: the daemon lets the operator take a tab from the agent (`take_control`), but the panel has no
  button for it yet; the agent's tools still yield to an open dialog.
- **Picture in picture in Firefox and Safari**: they lack Document Picture-in-Picture; the panel says so.

## Safety

The agent gains the browser tools in Behavior 10, on the Session's own tabs only, and only while browser access is on.
It may answer a page's dialogs. It cannot read or import cookies, manage profiles or open the Preview tunnel. Stored
secrets stay masked (ADR 0004); a picked password field carries no value.

## API

### `PATCH /api/browser/tabs/:tabId`

Adds `zoom` (0.25–5), `appearance` (`system`, `light`, `dark`), `dialog` (`{ accept, prompt_text? }`) and
`take_control` (boolean). A tab carries `zoom`, `appearance`, `dialog`, `control` and `recording`.

### `POST /api/browser/tabs/:tabId/find`, `DELETE /api/browser/tabs/:tabId/find`

Body `{ query, direction: first | next | previous, match_case }`; answers `{ matches, active }`. Delete takes the marks off.

### `GET /api/browser/tabs/:tabId/screenshot`, `POST /api/browser/tabs/:tabId/screenshots`

The page as a PNG; the POST saves a marked-up PNG to the Output files.

### `POST /api/browser/tabs/:tabId/recording`, `DELETE /api/browser/tabs/:tabId/recording`

Starts recording; Delete stops it and answers `{ name, size }` of the saved file.

### Cookie profiles

`GET /api/browser/profiles`, `POST /api/browser/profiles` `{ name }`, `PATCH /api/browser/profiles/:id` `{ name }`,
`DELETE /api/browser/profiles/:id`, `POST /api/browser/profiles/:id/clear`, `GET /api/browser/cookie-sources`,
`POST /api/browser/profiles/:id/import` `{ source, domains }`, `PUT /api/sessions/:id/browser/profile` `{ profile }`.
`GET /api/sessions/:id/browser` adds `profile`.

### Settings

`PATCH /api/settings` takes `browser`, the Settings › Browser fields.

### Page stream

Client to server: `select_choose { id, index }`. Server to client: `agent_cursor { x, y, action }`,
`select_menu { id, options, selected, box }`, `select_closed { id }`, `recording_saved { name, size, reason }`.

### WebSocket `browser.file_saved`

Server to client, `{ session_id, name }`, when the panel saved a recording or a screenshot to the Output files.

## UI

The Browser panel's toolbar gains the zoom chip, Picture in picture, Screenshot, Record and the cookie profile menu
(a person button), which holds clearing the cookies. The page gains the Find bar, the zoom
indicator, the agent's pointer, the dialog, the select menu and the resize handles. The conversation gains the mini
player. Settings gains a Browser page in the Code group.

## Glossary

- **Cookie profile**: added.
- **Mini player**: added.
- **Preview tunnel**: added.
