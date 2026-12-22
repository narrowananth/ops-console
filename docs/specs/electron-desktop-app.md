# Electron desktop app

**Status:** ready
**Design:** none. The design has no desktop shell. The Session header gains one icon button, the Sessions page a panel for a Session that is out in its own window, and the Remote access tab one Copy button.

## Problem

The console lives in a browser tab. The operator opens it with `ops-console open`, and it shares a window with everything else they browse. A link to a Session or a pull request can't come from outside the browser: a script, a chat message or another app has no way to open the console on that page. A Session they want to keep in view while they work elsewhere in the console has no window of its own. After the daemon updates and restarts, the tab loses its sign-in and asks for `ops-console open` again.

t3code ships an Electron desktop app beside its web client (`apps/desktop`). It starts or attaches to the server, registers a `t3code://` scheme, has native menus, pops a thread out into its own window, and updates itself from GitHub Releases. The operator approved an Electron desktop app for Ops Console (roadmap row F7). Mobile apps are out.

## Behavior

Starting and signing in

1. Opening the Desktop app attaches to the daemon running on this machine and shows the console signed in, on the page it would open in a browser. No terminal and no `ops-console open`.
2. With no daemon answering, the Desktop app runs the installed `ops-console start`, with the operator's login PATH so the daemon finds `claude` and the other CLIs. Meanwhile the window reads "Starting Ops Console…". Once the daemon answers, it shows the console. The Service manager owns the daemon, so it keeps running after the Desktop app quits.
3. With no console installed, the window says so, shows the install command for this OS and offers Try again. When `ops-console start` fails, or the daemon it started never answers, the window shows what the command printed, with Try again.
4. When the daemon restarts with a new Session token, as after an update, a page that loses its token asks the Desktop app to sign it in. The app loads the same page with the current token. If the daemon still has the token that failed, the page keeps "Run `ops-console open` to sign in".
5. A page load that fails while the console is open (the daemon stopped) makes the app attach again, starting the daemon if needed.
6. Administrator access waiting for its password shows its banner, as in a browser. The Desktop app types nothing.

Desktop links

7. `ops-console://sessions/<session id>` opens the Session on the Sessions page in the main window. A `?message=<message id>` opens it with that message in view. `ops-console://pull-requests/<repo id>/<number>` opens the pull request on the Pull requests page. In a running app the window comes to the front and the page's own router shows the page without a reload. When the app is not running, it starts and opens on that page once it attaches. On macOS, with the main window closed, a new one opens.
8. `ops-console://pair?url=<pairing link>` asks "Pair with the console at `<origin>`?". For a plain-HTTP address it warns that anyone on the network can read the code. Pair opens that console's Pair page, filled from the link, in a window of its own, and adds the origin to the Window menu to open again. The same link a second time in one run opens that console without asking, since its code works once.
9. The Remote access tab offers Copy desktop link beside Copy link for each Pairing code: the same pairing link wrapped as `ops-console://pair?url=…`.
10. Any other link opens nothing: another page or host, an id the daemon would never make, a pull request number that isn't a positive whole number, a pairing link that isn't HTTP or HTTPS, isn't a `/pair` page or carries a user name or password.
11. One Desktop app runs at a time. A second launch hands its link to the first and quits; with no link it brings the first one's window to the front.

Windows and links

12. In the Desktop app, a page of the same console that a console page opens (a Session window, a browser tab window, the Inspector) opens as a window of the app. A web page, another port on this machine included, opens in the operator's default browser. Anything else, `about:blank`, `file:` and other apps' schemes included, opens nothing. An agent sign-in that opens a blank tab first falls back to its dialog with the sign-in link, which then opens in the browser.
13. A window showing another machine's console gets no desktop bridge, and follows the same rule for its own origin.

Session windows

14. The Session header has Open in a window. It opens the Session in a Session window at `/session-window/<session id>`: the Session's page with no sidebar and no Sessions list. Each Session has one window, so a second click shows the one already open. This works in a plain browser too, as a pop-up.
15. While a Session is out, the Sessions page shows "This Session is open in its own window." with Show the window and Bring it back. Closing the window, or Bring it back, shows the Session on the page again and reads the Session list again.
16. A link in a Session window to another page (a pull request, an Alert, a forked Session, Settings) opens in the window that opened it, which comes to the front, and the Session window stays on its Session. If that window has closed, the link opens in the Session window as in any tab.
17. A Session deleted in its own window reads "This Session was deleted." there. Back on the Sessions page it is gone from the list.
18. Both windows are clients of the daemon with their own socket, so a message sent in either shows in both, and a run's output streams to both.
19. A Session a link opens that is missing from the page's Session list, because it is newer than the list, reads the list once more before the page treats it as deleted.

Menus

20. The menus are App (named File on Windows and Linux), Edit, View, Window and Help. Settings… (`Cmd+,` or `Ctrl+,`) opens the console's Settings page. Check for Updates… sits in the App menu on macOS and in Help elsewhere. Window lists each console paired through a desktop link. Help has Ops Console Docs, Show the Daemon Log (the log file in the Finder, Explorer or file manager) and Report an Issue.

Updates

21. A packaged Desktop app checks this repository's GitHub Releases 15 seconds after launch and every hour. A newer version asks Download or Later. Once downloaded it asks Restart or Later; Later installs it when the app quits. A version the operator put off in the background is not asked about again until the next launch. Check for Updates… always checks, and says "You're up to date" when nothing is newer.
22. A copy that can't update itself never checks in the background: a development run, `OPS_CONSOLE_DISABLE_AUTO_UPDATE` set, a Linux build not run from its AppImage, or an unsigned macOS build, which macOS won't let replace itself. Check for Updates… says why and offers the releases page.
23. The Desktop app's updates are its own. The daemon updates through `ops-console update` and its own auto-update, as before.

Builds

24. `pnpm desktop:package` builds this OS's installers into `desktop/out`: a dmg and a zip for Apple silicon and Intel Macs, an NSIS installer each for x64 and arm64 Windows, and an AppImage for Linux x64 and arm64. A tag's release workflow builds them on each OS and attaches them, with electron-updater's `latest*.yml` feed, to the release. Signing comes from the environment. With none set the build is unsigned: ad hoc on macOS, so Apple silicon runs it.
25. `pnpm install` and `pnpm check` never download Electron or build the app. `pnpm desktop` runs it from source against the installed console. `pnpm desktop --dev` runs it against `pnpm dev`. Either one downloads the Electron runtime the first time.

What must not regress

26. In a plain browser the console works as before, apart from Open in a window and Copy desktop link, which work there too. `ops-console open`, Remote access and Paired devices are unchanged.

## Settled

- **Name**: the Desktop app's product name is Ops Console; its bundle id is `dev.ops-console.desktop`, apart from the daemon's own app bundle. It keeps its files in `ops-console-desktop` under the OS's app data folder, apart from the daemon's data folder; a development run uses `ops-console-desktop-dev`.
- **No daemon of its own**: the Desktop app is a window onto the installed console. It runs the installed command's own Node and script (`current/node` and `current/cli/ops-console.js`) with `start`, as the command's wrapper does.
- **Login PATH**: the login shell's PATH, read with `$SHELL -ilc` within 5 seconds, comes first, then the app's own. Windows skips this: an app started from the Start menu already has the user's PATH.
- **Signing in**: the app reads the Session token from the runtime file and loads `<page>#token=<token>`, as `ops-console open` does. On the page it already shows, it reloads so the page takes the new token.
- **Desktop bridge**: the main window's preload adds `window.opsConsoleDesktop` with `onOpen(listener)`, `signIn()` and `retry()`. Renderers run sandboxed with context isolation and no Node. The main process takes `signIn` and `retry` only from the main window's own page. A page that registers `onOpen` gets pages through it; until then a page to show is loaded instead.
- **Desktop links**: hosts `sessions`, `pull-requests` and `pair`. Session, Repo and message ids match `[A-Za-z0-9_-]{1,128}`. The OS hands links over through `open-url` on macOS and the command line on Windows and Linux. Links that arrive before the app is ready wait for it.
- **Session window**: a second client of the daemon in a window the Sessions page opens with `window.open`, named after the Session. The Sessions page checks twice a second whether it closed, as the Browser panel's tab windows do. A link it is sent to goes to the window that opened it with `postMessage`, checked against this origin.
- **Update cadence**: first check 15 seconds after launch, then hourly, as t3code. No automatic download, as t3code. One check at a time.
- **Signing environment**: macOS signs with `CSC_LINK` (or `CSC_NAME`) and `CSC_KEY_PASSWORD`. It notarizes when `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` (or the App Store Connect API key trio) are set too. Windows signs with `WIN_CSC_LINK` (or `CSC_LINK`) and its password. The build records whether it was signed, which the app reads to decide whether it can update itself.
- **Versions**: the Desktop app takes the release tag's version, the same as the daemon's. The release attaches its installers to the same GitHub release.
- **Electron in the lockfile**: Electron's own install script stays off in `pnpm install` (`allowBuilds`). The desktop scripts download the runtime when they need it.
- **Guards from t3code**: one instance with link hand-over; links queued until ready; a pairing link confirmed with its origin and scheme shown, and not asked about twice in a run; pages of the same console open as app windows, web pages in the browser, nothing else opens or navigates; sandboxed renderers with no Node; the bridge's messages taken only from the main window; one update check at a time; the reasons a copy can't update. No other guard is added.

## Not required

- **Window size and position**: each launch opens the main window at its default size.
- **Custom frontends**: t3code's View > Use Custom Frontend… is left out. The Desktop app shows the UI the daemon serves.
- **Tray icon and native notifications**: Desktop alerts stay the browser's own notifications, which Electron shows. The
  dock badge is [notifications-by-event](notifications-by-event.md)'s.
- **Start at login**: the daemon already starts at login through the Service manager. The Desktop app does not.
- **Paired consoles at launch**: a console paired through a desktop link opens again from the Window menu, not on its own at launch.
- **Session windows across a reload**: after the Sessions page reloads, it no longer knows a Session window is open and shows the Session too, until the window is closed or opened again.
- **Deletions in another tab**: the Sessions page learns that another client deleted a Session only from its next read of the list, as before. The exception is a Session window, which triggers that read when it closes.

## Safety

No change to what the agent may do. The Desktop app holds the Session token in memory and in the main window's storage, as a browser tab holds it after `ops-console open`. It reads the token from the runtime file the operator's processes already read ([ADR 0003](../adr/0003-local-only-server.md)). Another machine's console opens only after the operator confirms its address, in a window with no desktop bridge. The app never starts a daemon in a development run.

## UI

- **Session header**: Open in a window (icon button), with the Tip "Open this Session in a window of its own. Closing the window brings it back here." The Session window's own header has none.
- **Sessions page**: while the picked Session is out, a centered panel, "This Session is open in its own window. Closing the window brings it back here.", with Show the window (primary) and Bring it back, laid out as the Browser panel's tab-in-a-window panel. When the browser blocks the pop-up, a line over the Session reads "The browser blocked the window. Allow pop-ups for this page."
- **Session window**: the Session's page alone. The window title is the Session's title. A deleted Session reads "This Session was deleted."
- **Remote access tab**: under the pairing link, "On a machine with the Ops Console desktop app, this link pairs it." with Copy desktop link.
- **Status page** (Desktop app only, before the console loads): Starting Ops Console…, Ops Console is not installed (install command, Try again), The daemon did not start (what `start` printed, Try again), or The dev backend is not running (Try again).

## Rejected

- **t3code's pop-out, a portal from the main page into an empty window**: it keeps one React tree, but every listener, portal and size read in the Session's page would have to follow its owner window, and Chromium throttles a covered main window. Ops Console keeps Session state in the daemon and pushes it over the socket, and already opens browser tab windows as second clients, so a Session window is one more client.
- **A daemon inside the Desktop app**: t3code's desktop runs its own server. Here the daemon's native modules would need Electron's ABI, and two daemons would fight over the data folder and the Service manager's job. The app attaches to the installed console instead.
- **The UI served from the app (`t3code://app`)**: the UI would drift from the daemon it talks to. The daemon serves the UI that matches it.
- **Electron in `pnpm check`**: a 100 MB download and a platform build on every CI run. The desktop package's typecheck and unit tests run there; packaging runs on release only.
- **Automatic download of updates**: t3code turned it off too. Each step waits for the operator.

## Glossary

- **Desktop app**: the Electron app that shows the console on this machine in a window of its own. It attaches to the daemon, starting it through the installed command if needed. It also opens Desktop links, has native menus and updates itself from GitHub Releases. It holds no daemon of its own.
- **Desktop link**: an `ops-console://` link the Desktop app opens: a Session, a pull request, or a pairing link of a console on another machine.
- **Session window**: one Session shown in a window of its own, with no sidebar. While it is open, the Sessions page shows a stand-in, and closing the window brings the Session back.

## ADR

- **A desktop shell beside the web UI**: an Electron app that attaches to the installed daemon and loads the UI the daemon serves. It updates itself apart from the daemon. The web UI keeps working in a plain browser. Trade-off: a second release artifact and update path, and a signing setup, for desktop links, native menus and windows.

## Seams

- **Desktop unit (Vitest, `desktop/test`)**: attaching and starting (2, 3, 25), reading Desktop links (7, 8, 10), where links open (12), menus (20), the update flow and what blocks it (21, 22), signing from the environment (24).
- **Frontend (Playwright, `session-window.spec.ts`)**: Session windows (14, 15, 16, 17), the list read before a Session counts as deleted (19). `remote-access.spec.ts` gains Copy desktop link (9).
- **Desktop app driven with Playwright's Electron launcher** (run by hand, not in CI): signed-in start (1), a Session link through the router (7), the pairing link window (8), bad links (10), web pages out of the app (12), pop-out and return in the app (14, 15), Settings… (20), sign-in after a daemon restart (4).
- Not driven: 5, 6, 11, 13, 18, 23 and 26 by reading the code; 24 by a local unsigned macOS package.

## Out of scope

- Mobile apps (operator decision).
- Release channels for the Desktop app (roadmap row F9, `release-channels`).
- Custom frontends, a tray icon and window state, for a later change if the operator asks.
