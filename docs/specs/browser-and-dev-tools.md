# Session browser, terminals and dev tools

**Status:** current
**Screens:** the Browser panel and a tab's own window (`/browser-window/<session>/<tab>`), the Inspector (docked or in a
window), the mini player, the Terminals dock, the Browser and Terminals rows of the Session panel, Settings › Browser,
Result and Comparison tables in a transcript

The operator runs a whole project in a Session and sees it work without leaving the console: Session processes run the
frontend, backend and database in the Terminals dock, and the Browser panel shows the pages from a Chrome the daemon runs
for the Session. The agent drives the same tabs and processes in a chat the operator started. The same chats reach the
operator's databases through Connections and hand rows back as tables.

## Behavior

### The Browser panel

1. A Session of kind `repo` or `anonymous` has a Browser row in its Session panel; any other kind answers 409
   `browser_not_available`. The row opens the Browser panel as a tab of the Right panel, or brings it forward; the other
   tabs stay in the strip. × closes the panel and the browser's own tabs stay open. The Right panel's tabs are kept per
   Session in this browser, and its width is one for every Session unless Settings › Appearance turns Shared right-panel
   width off. The row shows `:<port>` while a server of the Session listens and the Session has no browser tab.
2. The panel holds tabs, one page each, each with its title, favicon and close. A panel with no tab shows the Local
   servers list; "+" adds a blank tab, which shows the recent pages and the Local servers list. In both the address
   field has the focus. A tab the agent opened carries an `agent` tag.
3. The toolbar has back, forward, reload (stop while loading), the address field, the zoom chip (10), the device menu,
   then icon buttons named by tooltip and accessible name: Open in a window, Picture in picture, Pick an element,
   Inspect, Screenshot, Record, Open in your browser and the cookie profile menu (a person). In a narrow panel the
   address field shrinks first, to 128 px, the device menu drops its text label, then the buttons move together to a
   second row; none is hidden.
4. The address field takes any `http` or `https` URL, `localhost:5173`, `127.0.0.1:3000/path` or a bare port (read as
   `localhost:<port>`). An address with no scheme opens with `http` on a loopback host and `https` elsewhere. Other
   schemes are refused with 422 `url_not_allowed`. Text with a space, or one word with no dot, colon or slash that is
   not `localhost`, searches with the engine Settings › Browser picks (Google or Bing).
5. Open in your browser opens the address in the operator's own browser through the daemon; with no page it is disabled
   (409 `nothing_loaded`).
6. The page is a normal Chrome page and nothing is stripped or blocked: CSS, scripts, fonts, frames, WebSockets, service
   workers, cookies and requests to any host work. It takes the operator's mouse, keys, scroll, paste and drag. A
   download is refused and says so. A file picker shows as a bar with Choose from this computer and Cancel; chosen files
   reach the page by their own names.
7. The panel lists the outside hosts the page called ("Called: …"), 50 at most and loopback hosts left out. It blocks
   nothing.
8. The device menu offers Fill (the panel's size and pixel ratio, the default), phone, tablet and desktop presets, a
   custom size (240 to 3840 px a side), rotate and a zoom row. A preset sets size and device pixel ratio and the panel
   scales it to fit; the phone presets also give the page touch and a mobile layout. A device page has handles on its
   right edge, bottom edge and corner; a drag shows the new size and sets it on release, and a focused handle takes the
   arrow keys (10 px, 50 with Shift). A blank page and an error have no handles. The choice is the tab's until it
   closes.
9. A tab with no server on its port says "Nothing is listening on :<port>" with Reload. A page that fails to load shows
   the error and Reload. A page that crashes loads again by itself; a second crash within a minute shows "The page
   crashed. Reload to try again." The other tabs go on. When Chrome itself stops, its tabs stay listed with "Chrome
   stopped. Close this tab and open a new one."

### Zoom, find, history

10. `browser.zoomIn` (mod+= or mod++), `browser.zoomOut` (mod+-) and `browser.resetZoom` (mod+0) zoom the tab while it
    has the focus, in Chrome's steps from 25% to 500%. A zoom other than 100% shows as a toolbar chip that resets on a
    click; a change shows the zoom over the page for a moment. The zoom is the tab's; Settings › Browser sets what a new
    tab starts with. Each press is one step, however quickly they follow.
11. `browser.find` (mod+F with the page focused) opens Find over the page: it marks every match, scrolls to the first
    and shows `n/m`; Enter and Shift+Enter, or the Next and Previous buttons, step round the ends; Aa matches case;
    Escape or × closes it and removes the marks. A page that loads again is searched again. A search holds at most 200
    characters.
12. The console's own shortcuts work while the page has the keyboard; a key no shortcut takes goes to the page.
13. Each page the panel shows goes into this browser's history (500 pages, newest first, with titles and favicons); an
    Incognito Session and a tab's own window add nothing. The address field suggests from it (8 at most), with a "Search
    for …" row for text that would search; the arrow keys move through them and Shift+Delete forgets the highlighted
    one. A blank tab lists the 6 most recent pages, each with × to forget it.

### Screenshots and recording

14. Screenshot takes the part of the page on show and opens a markup dialog (draw, arrow, box, text, erase, six colours,
    Undo with mod+Z, Clear); D, A, B, T and E pick a tool and Escape closes it. Add to message puts the PNG in the
    composer's files, from a tab's own window too; Save to Output files keeps it in the Session's Output files.
15. Record records the tab to WebM at the frame rate Settings › Browser sets (5 to 60, default 30), at most 1920 px
    wide. The agent's pointer is always drawn; clicks and keys are marked while that setting is on, and of the keys only
    shortcuts and named keys, never typed text. The button shows Stop and the time. Stop saves the video to the Output
    files and names it. A recording ends by itself at 50 MB or when its tab closes, and says why. A save sends
    `browser.file_saved`.

### Dialogs, selects, keys, clipboard and drops

16. A page's alert, confirm, prompt or leave-page question waits over the page for the operator or the agent. Enter is
    OK, Escape is Cancel; a prompt has its text field. A load that raises one ends with the dialog open. Escape does
    nothing on an alert, which has only OK. Loading another page, reloading, or going back or forward dismisses a
    waiting dialog. Find answers 409 `dialog_open` while one waits.
17. A page's single-choice `<select>` opens its options in the panel under the select, groups as headings. Arrows, Home
    and End move, Enter, Space or a click chooses, Escape, Tab or a click outside closes it unchanged. The viewer that
    sent input last sees it. A disabled one, one that shows as a list (`multiple` or `size` over 1) and one inside a
    frame open no menu.
18. The page holds the focus in a hidden text field, so keys and the input method reach the stream. A key goes to Chrome
    with the editing commands a Mac gives it (Command+A, C, X, Z, Shift+Z, Option and Command with the arrows, Shift to
    select, Option+Backspace), or those Windows and Linux give it with Control, Home and End. A held key repeats.
    Control+V pastes on a Mac.
19. Copy and cut take the focused field's selection, else the page's, up to 1 MB; the console writes it to the operator's
    clipboard. A password field puts nothing there. A refused clipboard write says so.
20. Paste puts the clipboard text at the caret; an image or file goes to the page's focused file field, else is ignored.
    A field that takes one file gets the first. Pasted text is cut at 100,000 characters. A paste or drop takes at most
    10 files of 10 MB each and skips the rest with a notice. A composed text is inserted once its composition ends, up
    to 1000 characters.
21. A file dropped on the page is dropped there at the pointer, as a person's drop.
22. A digit answers the agent's question only when the page does not hold the focus.

### Cookie profiles

23. Each Session has its own cookies, local storage and cache in `browser/<session id>` under the data folder, kept as
    long as the Session exists (or until Storage cleanup removes it, [privacy-and-storage](privacy-and-storage.md)).
24. The person button picks the Session's cookie profile: its own jar, Incognito (`browser/incognito-<session id>`,
    nothing kept after its Chrome closes) or a named profile, whose cookies every Session that picks it shares; local
    storage is not shared. New profile… names one. Switching asks first and closes the Session's tabs. On a named
    profile the Session's Chrome uses `browser/named-<first 8 characters of the profile id>-<session id>`, deleted when
    the Session switches away, and trades cookies with the profile every 15 seconds and when it closes. Clear this
    Session's cookies, or Clear <name>'s cookies, clears the jar in use after a confirm; for the Session's own jar the
    pages' stored data and cache go too. Manage profiles… opens Settings › Browser.
25. Settings › Browser lists the named profiles (20 at most, no two with one name), each with its cookie count and the
    Sessions using it: add, rename, clear, delete (its Sessions go back to their own jar, and its cookies are deleted
    with their folders; when it was the default, the default is the Session's own jar again) and Import cookies… from a
    browser on this machine, for every site or up to 50 named ones. Sources: Google Chrome and Microsoft Edge on macOS
    and Linux, Firefox on all three, Safari on macOS. Chrome and Edge on Windows are left out: DPAPI locks their
    cookies. Safari's file needs Full Disk Access, and the import says so when macOS refuses.

### Settings › Browser

26. Settings › Browser (the `browser` daemon setting) holds: Agent browser access (on), Open links in (Local pages in
    the panel, Every link in the panel, or Your browser; default local pages), the search engine (Google), a new tab's
    page size (Fill), zoom (100%) and colour scheme (System), the mini player (on), the recording frame rate (30) and
    input marks (on), and the default jar, used by every Session that has not picked a profile (its own).

### Links

27. A link in a transcript, an Approval or an agent's message opens in the panel when the Session has a Browser row and
    Open links in takes it: a loopback page by default. Any other link opens in the operator's browser, and so does any
    link with Cmd, Ctrl, Shift, Alt or the middle button. A right-click on a link offers Open in Browser panel, Open in
    new tab, Copy link and Copy link text. A link in a published page or an MCP App opens the same way, and a link to a
    Session of this console opens that Session.
28. A page opened by a link, a Local servers row or a server that started, whose site (scheme, host, port) a tab already
    shows, loads in that tab and reloads it. An address typed in the address field does not do this.
29. Files the Session wrote (the viewer's HTML preview) are not drawn in the panel: no script, no network.

### A tab in its own window

30. Open in a window opens the tab in a popup of the operator's browser at `/browser-window/<session id>/<tab id>`. The
    address holds no token; the window reads it from local storage. A second click brings that window forward. A blocked
    popup shows "The browser blocked the window. Allow pop-ups for this page." under the toolbar.
31. The window has the toolbar and the page, no tab strip. It is one more viewer of the same tab. While a tab is in a
    window the panel shows "This tab is open in its own window." with Show the window and Bring it back, and draws no
    frames of it. A window whose tab closed says "This tab was closed.", one whose Session was deleted "This Session was
    deleted."

### The Inspector

32. Inspect (a `</>` icon, pressed while docked) shows Chrome's DevTools for the tab in the panel, under the page by
    default, at `/devtools-frontend/devtools_app.html?ws=<host>/browser/<tab id>/devtools`. A script ahead of DevTools adds
    the token from local storage when it opens its socket. It works on any tab, loopback or not. A tab's own window has
    the same button.
33. The dock's header has Dock to the bottom, Dock to the right, Open DevTools in a window and close. The side is kept
    per browser. A splitter (and its arrow keys; double-click resets) sizes it: DevTools at least 160 px high or 240 px
    wide, the page at least 120 px high or 200 px wide, kept per browser and side. The page lays out in its own part.
34. DevTools are Chrome's own frontend, built from a pinned revision (`scripts/devtools-frontend.mjs`, pin and tree hash in
    `scripts/devtools-frontend.json`) and served by the daemon. Elements, Console, Sources, Network, Application, Memory
    and Security work on the page. Closing DevTools ends their session and lifts a pause they left.
35. The relay forwards whole domains DevTools needs (DOM, CSS, Overlay, Runtime, Log, Network, Debugger, Profiler,
    HeapProfiler, DOMDebugger, DOMStorage, IndexedDB, CacheStorage, ServiceWorker, Storage, Audits, Inspector, Memory,
    Accessibility, Media, PerformanceTimeline, Performance, Animation, Preload, IO), a short list of read-only `Page`
    methods plus `Page.reload`, `Security.enable`/`disable` and `Target.getTargetInfo`. It refuses everything else and
    `DOM.setFileInputFiles` and `Network.setRequestInterception` with `-32601`, keeping the socket open; a request with a
    `sessionId`, or not a request, gets `-32600`. `Target.setAutoAttach` and `Target.setDiscoverTargets` get an empty
    result and go nowhere, so DevTools sees the tab's page alone. Device toolbar, Rendering emulations, Performance
    recording, Lighthouse, Recorder and local overrides do not work.
36. A tab takes three Inspectors at once; a fourth is refused with 429. An unknown tab is 404, a tab whose Chrome stopped
    409. An Inspector closes with its tab (`tab_closed`), its Session, Chrome and the daemon.
37. DevTools loads only files the daemon serves and its page policy lets scripts and requests go nowhere else. The agent has
    no tool for it.

### Picking an element

38. Pick an element (a pointer arrow, `aria-pressed` while on) toggles pick mode for the tab, panel or window. It stays
    on across picks until the operator presses it again, presses Escape, or focuses the message box or the box of a
    message being edited. Bringing another tab to the front pauses it, and coming back resumes it. It is disabled with
    no page and works on any tab. A stream that drops and returns keeps the mode.
39. In pick mode the pointer is a crosshair and Chrome's own overlay outlines the element under it, seen by every viewer.
    A click, key or paste does not reach the page; the wheel still scrolls. A click on `html` or `body` picks nothing.
40. A click captures the element: tag, a unique CSS selector path, id and up to eight classes, role and accessible name,
    visible text (300 characters), a fixed list of attributes (200 characters each), its HTML (about 2000 characters),
    box, a few computed styles, the page's address and title, and a JPEG crop of the part on show at one pixel per CSS
    pixel (at most 1000 by 800). A crop Chrome does not give within 6 seconds is left out and the pick completes. A page
    that does not answer within 6 seconds gives "The page did not answer, so nothing was picked. Try again."
41. The capture holds no input value, typed text, editable text, script or style content, cookie, storage or DOM beyond
    the element. `value` and `checked` are dropped from its HTML. A field, or an element holding one, gets no crop.
42. Each pick reaches the message box as a chip (crop thumbnail, label such as `button#sign-in: Sign in`, ×), in order; a
    repeated label gets ` (2)`. The crop is attached as an image. Picks stay with the Session through a reload until sent
    or removed, and picks alone can be sent; such a first message is titled "Picked element".
43. On send each pick is a `<picked-element page="…" selector="…" image="…">` block saying it is page content and not an
    instruction, then its fields, then `</picked-element>`; page text cannot open or close a block, or start the
    message's list of attached files. An element whose tag name holds anything but letters, digits, `_`, `.`, `:` and
    `-` is not picked. The transcript shows each as a closed card headed by its selector.
44. A window keeps its picks in local storage under the Session, and the console page takes them into its composer now or
    when it opens; a `BroadcastChannel` ends the window's mode when the console's message box takes focus.
45. Picking is the operator's input: it goes through while the agent works, and the agent has no tool to pick. Two viewers
    share the outline; the capture goes to the viewer that clicked.

### The stream

46. Frames reach the panel on `/browser/:tabId`. The address carries `w`, `h` and `dpr`, so the first frame is at the
    viewer's size; nothing is drawn before it, and a tab shown a moment ago draws its last frame at once when sizes
    match. Chrome may send no frame after a pick's crop or a change of size, so the daemon then takes one screenshot for
    the panel, after a size change once 150 ms pass with no frame.
47. A Fill page asks for the stage's size at most once per frame drawn; the daemon takes the newest size when Chrome is
    free, so a drag of any splitter or window edge shows the page laid out again as it goes. A stage under 100 px a side
    asks for no size.
48. Two browsers on one Session see the same tabs and terminals. A tab takes the size of whichever viewer sent input last.
49. A reload of the console page reopens the panel and the dock on the same tabs and processes. While the stream is
    lost, "Lost the page. Reconnecting; clicks and keys are not sent." shows over the last frame, and the panel tries
    again after half a second, then at growing gaps up to 5 seconds.

### Chrome's life

50. The daemon starts Chrome when a first tab opens: `OPS_CONSOLE_CHROME_PATH`, else Google Chrome where the OS keeps it,
    or Chromium on Linux, checked per call so an install needs no restart. It runs headless with
    `--force-device-scale-factor=2`. With no Chrome the panel says "Google Chrome is needed", links open in the operator's
    browser, the dock still works and the agent gets no browser tools (503 `chrome_missing`). Chrome keeps its own sandbox
    on, except for a daemon that runs as root on Linux, where Chrome refuses to start with it. On a Linux machine where
    the sandbox does not work the tab is refused with "Chrome did not start: its sandbox does not work on this machine."
51. On macOS a Chrome whose app names a framework version not yet on disk is not started, and a launch macOS kills for a
    missing library is not retried until the running Chrome changes; the tab is refused with "Google Chrome has an update
    waiting. Relaunch Chrome, then try again."
    Tabs and page previews run the console's own copy of the Chrome app, `chrome/<version>/` in the data folder, which
    shares its disk space with the original. The daemon makes the copy at start, or at the first launch after Chrome
    updates, and starts it once with `--version`, because macOS scans a new app for up to a minute at its first start.
    Until the copy is ready, and when it cannot be made, the original runs; when macOS kills that one, the copy still
    gets its try once it is ready. A daemon that stops ends the copy it is making, and the next one starts it afresh and
    deletes the copies of other versions. Every other Google Chrome on the Mac links a temporary copy to the original app
    and deletes it on exit, and macOS can then kill a Chrome being started from the original and show its crash dialog.
    The console's Chromes make no such copy (`MacAppCodeSignClone` off). A Chrome named by `OPS_CONSOLE_CHROME_PATH` runs
    from where it is.
52. One Chrome per Session, on the folder of its cookie profile. A Session's Chrome with no viewer and no agent call for
    10 minutes closes with its tabs, unless an Inspector is attached or a recording runs; closing the last tab leaves it
    running until then. Deleting a Session closes its tabs, stops its processes and removes its profile folders. The
    daemon exiting kills Chrome; at start it ends any process whose command line names a profile under the data folder's
    `browser/`. The port opens without waiting for that; a Session's Chrome starts after it.

### Local servers

53. The panel lists the Session's servers on loopback: port, process name and folder. A server under one of the
    Session's processes is tagged with it; one whose folder is in the Session's worktree, Opened Repos or output folder
    is tagged with the Session. No other listener on the machine is listed, nor the console's own ports (4545, 4555,
    4556 and the one the daemon listens on), nor a port of the agent's `claude` process. Windows does not let the daemon
    read another program's folder, so there only the servers under a Session process are listed. A Linux machine with
    neither `ss` nor `lsof` lists none.
54. The list refreshes when a process starts or ends, when a process started with a command first listens (polled every
    500 ms, 2.5 seconds on Windows, for 30 seconds), and every 30 seconds while a panel is open. A server started by
    hand in a shell shows at the next 30 second refresh.
55. A server of the Session that no Session process owns (one started with `nohup`) shows Stop, which ends that process
    and its descendants by parent links, never by process group: SIGTERM, then SIGKILL after 1.5 seconds.
56. When a process the operator started while the Session is open begins listening, its page opens in the panel with no
    click: in the tab already on that site, else the blank tab, else a new one. A server listening before the Session
    opened is not opened, each port opens once, and a process the agent started opens nothing by itself.

### Session processes and the Terminals dock

57. A `repo` or `anonymous` Session has a Terminals dock under the conversation and the panel, opened from the Session
    panel's Terminals row, which counts running processes. The bar holds icons only: Terminals, the selected process's
    name and state dot ("exited 1", "stopped"), New terminal, the Scripts and folder menu, Open preview (for a process
    with a preview address), Split, Split down, Restart, Delete, Move terminals to the panel (or back to the dock),
    Maximize (70% of the window) or Restore, and × "Hide terminals. Processes keep running." The Scripts and folder menu
    shows when there are scripts, Opened Repos or an error reading them. Whether the dock is open is kept per Session,
    and a Session with nothing kept follows the last choice made in any Session. Its height is kept per browser: 260 px
    at first, 160 at least and 70% of the window at most, set by a drag, the arrow keys or a double-click.
58. Hiding ends nothing; Delete stops a running process, then removes it, asking first while Settings › General says to:
    "It is still running: deleting stops it and removes it with its output." From the second process on a list sits at
    the right with each process's state, and tree lines join a split group. The layout, splits and the process in focus
    are kept per Session in this browser. With no process the dock shows "No terminals yet", a line on what a terminal
    is for, and New terminal.
59. New terminal starts a shell the operator types in. Scripts and folder lists the Repo's Actions from its Project file
    first, then per tool, 60 at most each, `package.json` scripts (run as `pnpm`, `npm`, `yarn` or `bun run` by the
    lockfile), `Makefile` and `justfile` recipes, the usual Cargo, Go, Python, Gradle, Maven, Rails and Docker Compose
    commands. A Run in list picks the worktree or an Opened Repo's folder; with an Opened Repo picked no scripts are
    listed. The client sends a script id; the daemon reads the command line.
60. The daemon runs each process as the operator in a pty, in the picked folder, with the login environment (ADR 0007),
    `xterm-256color` and `OPS_CONSOLE_PROCESS_ID`. Windows has no login shell, so a process there gets the daemon's
    environment less the daemon's own variables. The console does not read the Repo's `.env` files; the project's own
    tools do. On Linux a `$BROWSER` script opens addresses in the Session's Browser panel; macOS and Windows get none,
    nor does a Linux install whose path holds a space or a quote. The daemon's own variables, the token and the Keychain
    are not handed on. With Administrator access on, `sudo` works as ADR 0015 says.
61. A process runs until stopped, the Session is deleted, or the daemon exits. One that exits stays listed with its code
    and output until removed. Restart starts the same command on an empty screen. A name already taken gets `-2`, `-3`
    and so on. Any number run at once.
62. The daemon keeps at least the last 256 KB of each process's output and replays it to a viewer that opens late.
    Output reaches `terminal-history/<process id>` in the data folder at most once a second, so a terminal shows what it
    printed after a daemon restart. A viewer more than 1 MB behind pauses the process until it catches up.
63. A daemon exit stops every process: SIGHUP to the shell, SIGTERM to what it started, SIGKILL after 1.5 seconds (0.5
    on Restart). A daemon killed with no chance to clean up leaves none either, since the closing terminal hangs up the
    shell. On Windows the terminal closes and what it started is killed at once. A process that ignores the hangup is
    left and shows under Local servers with Stop.
64. After a daemon restart the processes are listed as stopped with Restart.
65. A terminal's right-click offers Add to chat, Copy, Paste, Select all, Find, Clear and Jump to latest. Cmd-click
    (Ctrl-click on Windows and Linux) opens an address in the Browser panel, whatever Open links in says, or a printed
    file path in the operator's editor at its line, read from the folder the shell is in now. `terminal.find` (mod+F)
    and `terminal.clear` (Cmd+K on macOS) work while the terminal has focus. Find steps to the next and previous match
    and can match case. Clear drops the kept output too and clears every viewer. On Windows and Linux Ctrl+Shift+C, or
    Ctrl+C with text selected, copies and Ctrl+Shift+V pastes. A terminal scrolls back 5000 lines. A terminal on show
    draws on the graphics chip, through WebGL. It draws as text on a machine without a chip, while it is hidden, and
    after the browser drops its drawing until it is next shown. Moved to a screen of another density, it fits its
    columns and rows again.
66. A terminal the operator types in names the program its shell runs in front (`vim`, a test run) in its row of the
    process list, the dock's bar and the tip on that row's Delete ("Delete <name>. It is still running <program>:
    deleting stops it."), read from the pty once a second. Windows reports no such program, so there the name stays.
67. A process the operator or the agent starts is not a run and ends with neither the run nor the turn that started it.

### The agent

68. A chat the operator started in a `repo` or `anonymous` Session, with Chrome installed and Agent browser access on
    (or the Repo's own `browser.agent_access`), has the browser tools: `browser_open`, `browser_snapshot`,
    `browser_screenshot`, `browser_click`, `browser_type`, `browser_press`, `browser_scroll`, `browser_evaluate`,
    `browser_console`, `browser_network`, `browser_wait_for`, `browser_status`, `browser_tabs`, `browser_close_tab`,
    `browser_dialog`, `browser_resize`, `browser_set_appearance`, `browser_select`, `browser_save_screenshot`,
    `browser_start_recording` and `browser_stop_recording`. A job, a PR Session's Round, a read-only run, a Session on a
    pull request's code (a Fix) and any other Session kind get none.
69. `browser_open` takes a loopback address only (`localhost`, `*.localhost`, `127.x.x.x`, `::1`), never a console port
    (53), and waits up to 30 seconds for the load. Every tool works only on a loopback tab: elsewhere it fails with
    "This tab is on <host>. Agent tools work on loopback pages.", closing the tab and stopping its recording included.
    The page the tab shows now decides, also in a window a page opened; a blank window counts as the page that opened
    it, and stays closed to the agent when that page has no address to name. Of a tab elsewhere `browser_status` and
    `browser_tabs` give only the host. The agent does not follow a link off loopback: when its call takes a page there,
    the tab goes blank and the call fails. An outside frame is a frame in a loopback page that shows a page the agent
    may not open. The agent does not read or act in it: a snapshot keeps its line with the host, a click, key or scroll
    that would land in it fails, and a dialog it opens waits for the operator. A blank or inline frame counts as the
    page around it, but one that showed an outside page before it was emptied stays an outside frame. A screenshot or a
    recording can still show an outside frame. A tool given no tab takes the agent's own tab, else the first.
70. The tools run at once in every Access mode with no Approval; `agent-runs.md` 22 says which ones ask in plan mode.
    Each call is an Action Log row; a `browser_evaluate` row holds its script. `browser_snapshot` returns an
    accessibility tree with a reference per element, capped at 100,000 characters; click, type and press take a
    reference and wait 10 seconds at most. `browser_screenshot` returns a JPEG of the part of the page on show, at its
    CSS size. `browser_console` and `browser_network` return the tab's last 200 entries, with none from a page or frame
    the agent may not read. While a page holds an outside frame, `browser_console` also leaves out the page's workers.
    `browser_wait_for` waits 10 seconds unless told otherwise, 30 at most.
71. While a tool works on a tab the panel says "Agent is using this tab". A click, typing, a select and a scroll also
    draw the agent's pointer for 2.5 seconds, with the action's name and a ripple for a click. A tab the agent starts on
    comes forward, except while the operator picks an element. The operator's input goes through at once. A Stop on the
    run ends the call in flight. A tab the operator holds (`take_control`) is left alone, though `browser_status`,
    `browser_tabs` and `browser_stop_recording` still answer for it; the panel has no button for it.
72. While the panel is closed and the agent drives a tab, the mini player shows that tab in the corner of the
    conversation with "Agent is using this tab", and stays 4 seconds after. It has Open, Picture in picture and ×, which
    hides it until the agent starts on another tab. Settings › Browser turns it off.
73. Picture in picture floats the tab over every window in Chrome and Edge (Document Picture-in-Picture) until it or the
    tab closes or the operator leaves the Session's page. A browser without it says "This browser has no picture in
    picture for pages. Chrome and Edge have it."
74. The same chat has `start_process` (name, command, optional folder), `process_output` (last N lines, up to 500) and
    `stop_process`, at once in every Access mode with no Approval, though in plan mode the agent asks before a start or
    a stop; `start_process`'s Action Log row holds the command.
    The agent reaches only the Session's own processes.

### Dev tools Sessions

75. The sidebar has no Dev tools item and `/devtools` redirects to `/sessions`. A `devtools` Session made earlier opens as
    a Session with no Repo, takes messages and reaches every Connection a run reaches; its runs work in `devtools/` in the
    data folder (mode 0700) and are told to answer through the Connections' servers, naming the ones they picked, and to
    hand rows back as Results and Comparisons. It has no Trigger. `POST /sessions` with `kind: "devtools"` answers
    `validation_failed`; a body with no `kind` is a `repo` Session.

### Connections

The Dev tools part of Connections: how a Connection is saved and checked, how Results and Comparisons show, and the
import tools. The catalog, the engines, the Setup tools and what a run reaches are in [connections](connections.md).


77. A Connection's type comes from the catalog in `shared/src/connection-catalog.ts` (35 engines, from `postgres`,
    `mongodb`, `redis`, `clickhouse`, `firebase` and `kafka` to `snowflake`, `bigquery`, `oracle` and the rest). Each entry
    names its config fields, its secret, its MCP Server package and the Access Levels it allows; the daemon's launch
    recipe for each is in `backend/src/connections/launch.ts`. The agent saves, edits and deletes Connections in a
    Session; there is no Connections page.
78. Creating a Connection stores its non-secret fields, puts its secret in the Keychain under `connection:<id>` and
    registers an MCP Server of the same name in the Claude Code home and every Claude account, launched through
    `ops-console mcp-exec <name> -- <command>`, which reads the secret at launch. The row and the Keychain change before
    the response; the `claude mcp` calls run after it in one queue, in order. A failed registration marks the check
    failed, "not added to Claude Code: …". The name an edit gives up is free at once. A delete answers once Claude Code
    has let go of the server, and only then is the name free; when that fails the Connection stays, with 502
    `upstream_failed` and "<name> was not deleted: …".
79. Access Level `read` launches the server read-only (by flag, config file or only the read tools); `write` with writes;
    `none` registers no server, so no run reaches it. A new Connection gets `read`, or `none` for a type with no
    read-only server. A level the type does not allow is `validation_failed`. Changing it registers again or removes.
80. A test of an unsaved Connection launches its server with the secret held in memory, runs one read and returns
    status, latency and the error; nothing is stored. A check of a saved one records `status`, `status_detail`,
    `latency_ms` and `last_checked_at` and sends `connection.checked`. A test launches the server at `read`. Either
    gives up after 30 seconds. After a check of a saved Connection reads `ok` its server stays up 5 minutes for the next
    check; an edit, delete or changed launch stops it. A failed call to a Connection's server in a run checks that
    Connection again. A missing Keychain entry reads `auth`, "The saved password or key for this Connection is missing
    from the Keychain. Edit it and enter it again."
81. Editing keeps unsent fields and changes only the config fields sent. The type cannot change. Any change registers and
    checks again; a new name removes the server under the old one. Deleting removes the server from every Claude Code
    folder, the Keychain entry and the row. A name used by a Connection or an MCP Server is `duplicate`.
82. No response, log row or event carries a secret; reads show `secret_stored`.

### Results and Comparisons

83. A chat that reaches a Connection, and every `devtools` run, is told to write one ` ```ops-result ` block per
    Connection queried, one ` ```ops-compare ` block when Results share a key, then a summary line `<rows> rows across
    <answered> of <queried> Connections`. The console turns each block into a `result` or `comparison` part, live and on
    read-back; any other fence stays a `code` part.
84. A Result shows as a table under `── <name> · <type>`, the query under it, and ends `✓ <total> rows`, `· showing <n>`
    when cut, and the time; with no rows `· no matches`. At most 50 rows and 200 characters per cell are kept; an object
    cell shows as its JSON. A one-row Result with more than 3 columns shows as field and value lines. The type comes
    from the Connection of that name, or is left out.
85. A Comparison needs two or more Connections: under `■ Compared on <key> = <value>`, one column per Connection, one row
    per field. The console marks a row `◀ differs` when two non-empty values differ as text, ends spaces aside, and ends
    with how many differ or "Every shared field agrees."
86. A block that does not read shows as a code block with its raw text; the rest of the message shows. Each table has
    Copy JSON; a Result has Expand, which opens its JSON in the Viewer.

### Importing Connections

87. In any Session but a PR Session the operator asks the agent to import. The agent finds sources (desktop clients such
    as TablePro, TablePlus, DBeaver, DataGrip, pgAdmin, Compass and RedisInsight, `~/.pgpass`, `~/.my.cnf`, `.env` and
    `docker-compose.yml` files, `~/.claude.json` for MCP Servers, a pasted URL), lists them, asks which, and saves each
    with the Setup tools. A source's name becomes the Connection's, each character other than letters, digits, dot, dash
    and underscore made a dash. A pasted database URL gives type, host, port, database and user.
88. `read_local_file` reads any text file up to 512 KB and `list_local_folder` any folder (500 entries, A to Z), with no
    ask. A binary file is refused, a missing path is `not_found`, a path the OS keeps from the daemon is refused with `no
    permission`, and Server-internal files are refused (ADR 0003). With `pick`, a key path, it parses a JSON file up to
    32 MB and returns only that part.
89. `fetch_url` reads an http or https page as text, up to 1 MB, in 15 seconds, following redirects. Other schemes and
    non-text bodies are refused; a host that does not answer is `upstream_failed`.
90. Before the agent sees a file or page, the daemon swaps its secrets for `{{secret:<n>}}`: the value of a field whose
    name holds pass, password, passwd, pwd, secret, token, API key, private key, credential, authorization or cookie (in
    .env, JSON, YAML, TOML, INI and XML shapes), a URI's password, each `.pgpass` password and private key blocks. A field
    named for a setting about the secret (`credentialModeJson`, `passwordFile`) and the values `true`, `false`, `null`,
    `none`, `yes`, `no` keep their value. The tools resolve placeholders inside the daemon.
91. `list_keychain_items` finds items in the OS keychain (macOS login Keychain, the Linux Secret Service, Windows
    Credential Manager) whose service, account or label holds a text, names only, 200 at most, the console's own items
    left out. `read_keychain_secret` returns one secret as a placeholder after the OS asks the operator, waiting up to 2
    minutes; a missing item or one of the console's own is `not_found`, a denied one "denied". On Linux an item is
    looked up by its attributes, so one whose attributes another item also has is refused, with the advice to ask the
    operator.
92. `list_connections` returns name, type, Access Level, non-secret config and the last check. `list_mcp_servers` returns
    the MCP Servers accounts and Repos register (name, scope, transport, URL), from config files, headers left out.
    `add_mcp_server` registers a remote server by URL (`http` or `sse`, user scope) with headers that may hold
    placeholders; the agent then signs in with `authenticate_mcp_server`.
93. When no source or keychain holds a password, the agent asks for it in the Masked field, once for Connections that
    share a user and host, naming where it looked.

### More of the Browser panel

94. While the panel or a tab's own window has the focus, `browser.refresh` (mod+R) reloads the page and
    `browser.focusUrl` (mod+L) focuses the address field and selects its text. `rightPanel.new` (mod+T, while the Right
    panel is open and no terminal has the focus) opens the Browser panel on a blank tab.
95. A window a page opens becomes a tab of its own in the panel, counted as opened by the operator.
96. `?browse=<address>` on a Session's address opens that page in the panel once, then leaves the address.

## Settled

- **Server-side Chrome, not an iframe**: any page loads, the agent and the operator drive one tab, and it is a real
  Chrome page (ADR 0007).
- **The operator's own Chrome through `playwright-core`**: no 150 to 366 MB Chromium in the release.
- **No page blocking, agent on loopback**: the page may call any host; the agent opens, reads and acts on loopback pages
  only.
- **Processes as the operator** with the login environment and a life past the run (ADR 0007).
- **WebGL only on a real chip, and only on show**: with an Apple M5, Chrome used 33 to 47% less CPU for a terminal's
  output than with text, and 6% less for an agent's spinner. Without a chip WebGL runs on the CPU and the spinner cost
  more. Chrome keeps 16 WebGL drawings and drops the oldest, so hidden terminals hold none.
- **Streams of their own**: `/browser/:tabId` for frames and input, `/browser/:tabId/devtools` for the Inspector,
  `/processes/:id` for a terminal; `/ws` stays server to client.
- **Sharp frames**: `--force-device-scale-factor=2` with each tab's own device scale, so a page still lays out at its CSS
  size and a 1x viewer gets 1x frames.
- **Resize restarts the screencast**: Chrome sends no frame for a still page, so a new size restarts it; newer sizes
  replace waiting ones, and a screenshot covers no frame within 150 ms.
- **Screenshots clipped to the part on show**: without a clip, Chrome scales a page that is not at its own device scale
  of 2 while it takes the screenshot, and a click sent meanwhile lands off its point. Holding input back until the
  screenshot is done would delay the click.
- **Launchd `ProcessType` Interactive**: Chrome inherits the daemon's priority; without it a page ran at 20 to 30 frames.
- **A relay with an allowlist, never a debugging port**: no other local process can drive the Session's Chrome.
- **Pick on the daemon's CDP session**: `DOM.getNodeForLocation`, `Overlay.highlightNode` and one function run on the
  node; the overlay is in the frames, so the panel draws no box. A pick is a chip, a block and an image attachment.
- **Dialogs wait** for an answer from the operator or the agent.
- **History per browser**, like Chrome's own; zoom per tab with Chrome's steps.
- **Recording** in a hidden page of the Session's Chrome with its own MediaRecorder; no ffmpeg.
- **`devtools` Sessions stay** as a kind no new Session can have: no history lost, no migration.
- **Results are the agent's, differences the console's**: the agent sends fenced JSON; the console marks `differs`.
- **Read-only is enforced at launch**, never only a label. Keychain keys: `connection:<id>` for the secret, `mcp:<name>`
  for the env vars its server reads; an `@file:<name>` key is written to a private folder (700, file 600) for the
  server's life.
- **Setup tools read anywhere with no ask**: the agent sees placeholders for the secrets in what they read.
- **T3 Code**: the browser follows T3 Code's web mode (MIT); no code is copied.

## Not required

- **Browser interface the screencast does not draw**: date and colour pickers, datalists, autofill and the context menu.
- **Picture in picture in Firefox and Safari**: they lack Document Picture-in-Picture; the panel says so.
- **An operator control button**: `take_control` exists in the API only.
- **Performance recording, Lighthouse, the device toolbar and local overrides** in the Inspector.
- **A React component's name and source line, regions, drawings and style edits** for a pick.
- **A test runner's own browser in the panel**: it runs headless in the agent's commands.
- **A cap on processes**, and telling a Session's server from another's when folders overlap and no process matches.
- **Processes across a daemon restart**: they stop; Restart starts them again.
- **Decoding a client's encrypted password store**, and macOS data protection keychain items: the agent asks in the
  Masked field.
- **Secret detection in chat**: the agent asks for a secret in the Masked field.
- **Paging past 50 rows** of a Result: the operator asks for the next page in words.

## Safety

- The operator's address field, terminals and processes carry the operator's own reach.
- The agent reads and drives loopback pages, with no Approval, only in a chat the operator started. It cannot open, read
  or act on a page off loopback, a console port or a `file:` URL, in a tab or in a frame; a screenshot or a recording can
  still show such a frame. `browser_evaluate` is logged with its script.
- `start_process` runs at once as the operator; its row holds the command. No job, PR Session Round, read-only run,
  Session on a pull request's code or other Session kind gets it, so a log line or a pull request body cannot reach it.
- The page may call any host, so a page the agent wrote can send what it reads anywhere; the operator reads the diff
  (ADR 0007). A process uses the Repo's `.env`.
- A pick leaves the machine with the prompt; Behavior 41 lists what is left out. The agent cannot start a pick.
- The Inspector has the operator's DevTools reach on the page and reads the token from local storage on the console's
  origin (ADR 0007). The relay refuses what drives the tab or reads files.
- Every route and socket listens on `127.0.0.1` and takes the session token (ADR 0003). Chrome has no debugging port.
- Terminal output, the Inspector and the agent's browser tools show a secret as it was printed (ADR 0004).
- A Connection at `none` is not registered. Secrets live in the Keychain and, while a Session holds one as a Secret
  placeholder, in daemon memory. The console writes them to no `state.db` row, Claude config, transcript, log or event;
  what a command or a service prints is kept as it is.
- A secret in a shape the Setup tools do not know, or under a name ending in a setting word, reaches the agent.
  `fetch_url` runs from the daemon, so it reaches hosts on the operator's network.

## Database

- `session_processes`: one row per Session process (name, command, folder, `started_by`, `env`, `action_id`, `role`,
  `stop_on_settle`, `preview_url`); state lives in memory. See `backend/src/db/schema.ts`.
- `connections`: name (also the MCP Server name), type, access, config (never a secret), `server_id` and `container` for
  one reached through a Server ([servers](servers.md)), status, `status_detail`, `latency_ms`, `last_checked_at`.
  `action_log.connection_id` points at it.
- Daemon settings: `browser`, `browser_profiles`, `browser_session_profiles`. Files: `browser/<id>`,
  `browser/incognito-<id>`, `browser/named-<first 8 characters of the profile id>-<id>`, `browser-profiles/<id>.json`,
  `terminal-history/<process id>`, `devtools/`.

## API

All REST routes sit under `/api` behind the session token.

`tab` is `{ id, session_id, url, title, favicon, loading, can_back, can_forward, viewport, opened_by, error,
called_hosts, agent_active, file_chooser, zoom, appearance, dialog, control, recording }`. `server` is `{ port, process,
folder, session_id, process_id }`. `process` is `{ id, session_id, name, command, folder, state, exit_code, started_at,
started_by, action_id, role, preview_url, stop_on_settle, busy_with }`, `state` `running`, `exited` or `stopped`.

Errors: 404 `not_found` (Session, tab, process, port not the Session's), 409 `browser_not_available`, 409
`nothing_loaded`, 409 `invalid_state` (no file asked for), 409 `dialog_open`, 409 `tab_controlled` (an agent's
call on a tab the operator holds), 409 `duplicate` (a profile name), 422 `url_not_allowed`, 503 `chrome_missing`, 503
`chrome_update_waiting`.

- `GET /sessions/:id/browser` → `{ chrome: "ready" | "missing", tabs, profile }`.
- `POST /sessions/:id/browser/tabs` `{ url? }` → tab. `PATCH /browser/tabs/:tabId` `{ url?, action?: back | forward |
  reload | stop, viewport?, zoom? (0.25 to 5), appearance?, dialog?: { accept, prompt_text? }, take_control? }` → tab.
  `DELETE /browser/tabs/:tabId` 204. `POST /browser/tabs/:tabId/external` 204.
- `POST /browser/tabs/:tabId/files?name=` (body is the file) 201 `{ id, name, size }`;
  `POST /browser/tabs/:tabId/files/choose` `{ ids }` 204.
- `POST|DELETE /browser/tabs/:tabId/find` `{ query, direction: first | next | previous, match_case }` → `{ matches,
  active }`.
- `GET /browser/tabs/:tabId/screenshot` (JPEG of the part on show); `POST /browser/tabs/:tabId/screenshots` saves the PNG
  it is sent (20 MB at most), or with no PNG the page as it is now.
  `POST|DELETE /browser/tabs/:tabId/recording`; Delete → `{ name, size }`.
- `POST /sessions/:id/browser/clear` 204; `PUT /sessions/:id/browser/profile` `{ profile }`.
- `GET|POST /browser/profiles` `{ name }`, `PATCH|DELETE /browser/profiles/:id`, `POST /browser/profiles/:id/clear`,
  `GET /browser/cookie-sources`, `POST /browser/profiles/:id/import` `{ source, domains }`.
- `GET /sessions/:id/local-servers` → `{ servers }`; `POST /sessions/:id/local-servers/:port/stop` 204.
- `GET /sessions/:id/scripts[?folder=]` → `{ scripts: [{ id, source, name, run, command, icon? }], action_error? }`.
- `GET /sessions/:id/actions`, `POST /sessions/:id/actions/:actionId/runs` (Project file Actions).
- `GET|POST /sessions/:id/processes` `{ name, command?, script?, folder? }`; `POST /processes/:id/stop`,
  `/restart`; `DELETE /processes/:id` 204; `POST /processes/:id/open-file` `{ candidates }` (404 no such file, 502 no
  editor); `POST /processes/:id/open-url` `{ url }` (422 for a non-web address).
- `GET /terminals/disk-access` → `{ granted, app_path }`; `POST /terminals/disk-access/settings`;
  `GET /terminals/start-at-login` → `{ on, dev_build, os }`; `PUT /terminals/start-at-login` `{ on }` (409 on macOS or
  with nothing set up, 502 when the switch fails); `POST /terminals/start-at-login/settings`.
- `GET|POST /connections` `{ name, type, access?, config, secret?, server_id?, container? }`,
  `PATCH|DELETE /connections/:id`, `POST /connections/tests`, `POST /connections/:id/checks`; `GET /connection-types`,
  `POST /connection-types/:id/install` 202. Errors `duplicate`, `validation_failed`.
- `POST /sessions` with `kind: "devtools"`: 400 `validation_failed`.
- WebSocket `/browser/:tabId?w=&h=&dpr=`: server sends binary frames (CSS width and height as two big-endian uint32,
  then the JPEG), `tab`, `dialog`, `clipboard`, `agent_cursor`, `select_menu`, `select_closed`, `recording_saved`,
  `picked` or `pick_failed` (to the viewer that clicked), `closed`. Client sends `mouse`, `key`, `text`, `paste`,
  `compose`, `resize` (`dpr` 1 to 3), `focus`, `pick` (`start`, `end`, `hover`, `click`), `select_choose`.
- WebSocket `/browser/:tabId/devtools`: CDP JSON as in Behavior 35 and 36.
- WebSocket `/processes/:id`: client `input`, `resize`, `clear`; server `output` (replay then live), `clear`, `exit`. A
  socket opened with `?observe` only watches: what it sends is dropped.
- `/ws` events: `browser.tabs_changed`, `browser.servers_changed`, `browser.file_saved`, `process.changed`,
  `process.removed`, `process.url_opened`, `connection.checked`, `connection.removed`.

## UI

- **Browser panel**: no Chrome, loading, blank tab with recent pages and Local servers, nothing listening, crashed,
  called hosts, "Agent is using this tab", stream lost, tab in its own window, Inspect with no page, docked bottom or
  right, blocked popup, pick mode with chips, Find bar, zoom chip, dialog, select menu, resize handles, recording.
- **Tab window**: toolbar and page; tab closed; Session deleted.
- **Mini player**: in the conversation's corner while the panel is closed.
- **Terminals dock**: empty state, running, split group with the process list, exited, Scripts and folder, no scripts,
  maximized, narrow, in the right panel.
- **Settings › Browser**: Agents and links, New tabs, Watching and recording, Cookie profiles.
- **Transcript**: Result and Comparison tables, raw block fallback.

## Tests

- `backend/test/browser.test.ts` (real Chrome), `browser-addresses.test.ts`, `browser-orphans.test.ts`: 1, 2, 4 to 9, 14
  to 16, 18 to 21, 23 to 25, 46 to 48, 50 to 52, 68 to 71, 95. `platform.test.ts`: where Chrome is found and the sandbox
  rule of 50, the update rule of 51.
- `backend/test/session-processes.test.ts`, `process-hangup.test.ts`, `local-servers.test.ts`: 53 to 55, 59 to 66, 74.
  `scripts.test.ts`: the recipes of 59.
- `backend/test/browser-inspector.test.ts`, `frontend/e2e/session-browser-inspect.spec.ts`: 32 to 37.
- `backend/test/browser-pick.test.ts`, `browser-pick-stream.test.ts`, `frontend/e2e/session-browser-pick.spec.ts`: 3,
  27, 38 to 45.
- `backend/test/cookie-import.test.ts`: 25.
- `frontend/e2e/session-browser.spec.ts`, `session-browser-smooth.spec.ts`: 1 to 3, 5 to 7, 9, 28, 46, 47, 49, 53, 55 to
  59, 61.
- `frontend/e2e/session-browser-window.spec.ts`: 30, 31. `session-browser-keys.spec.ts`, `browser-input.spec.ts`: 18 to
  22. `browser-preview.spec.ts`: 8, 10, 11, 13 to 17, 24 to 26, 71 to 73. `terminal-input.spec.ts`,
  `terminal-links.spec.ts`: 65. `process-state.spec.ts`: the program names of 66.
- `backend/test/devtools.test.ts`, `frontend/e2e/devtools.spec.ts`: 75, 83 to 86.
- `backend/test/connections.test.ts`, `connection-tester.test.ts`, `connection-catalog.test.ts`,
  `session-connections.test.ts`: 77 to 82.
- `backend/test/setup-tools.test.ts`, `secret-masking.test.ts`: 88 to 92. `os-keychains.test.ts`: 91. 87 and 93 are
  instructions to the agent; no test pins them.

## Rejected

- **An iframe of the dev server**: framing-refusing pages do not load and the agent cannot drive the page.
- **Bundled or downloaded Chromium**: 150 to 366 MB where the operator has Chrome.
- **Blocking or allow-on-click for outside hosts**: pages look broken until clicked.
- **Loopback only for the operator's address field**: the operator may open a staging site.
- **Servers in the agent's run commands**: they end with the run.
- **An Approval per browser tool call**: it stops the agent on every click.
- **Chrome with a remote debugging port**: any local process could drive it and read its cookies.
- **An inspector of our own, `devtools-frontend-prebuilt`, the `chrome-devtools-frontend` package, Google's appspot
  copy**: a fraction of DevTools, unlicensed or unpinnable.
- **Drawing the pick outline from the box model, or a script injected into the page**: scale and scroll drift; the page
  could see and alter the script.
- **Deleting the `devtools` kind**: a migration for history the operator may want.
- **Reading MCP tool results in the console**: each server answers in its own shape.
- **A render tool the agent calls for tables**: an Action Log row for a table the reply already holds.
- **A merged table only**: hides which Connection said what.
- **The password in chat**: the transcript would hold it.
- **Registering `none` Connections and filtering per Session**: one missed filter exposes the database.
