# Desktop app: native touches, remote updates and more ways to install

**Status:** shipped
**Design:** none. The design has no desktop shell. Settings › General gains a SnapShot section in the Desktop app,
Settings › Notifications two switches, Settings › About a Desktop app on this machine card outside the app.

## Problem

The Desktop app wraps the console's page and little more. To show an agent what another app looks like, the operator
takes a screenshot by hand, saves it, and drops it on the composer; the text on screen gets retyped. A right click in a
text field shows nothing, so a misspelled word has no suggestions and there is no Cut, Copy or Paste menu. A file in the
Files tab cannot be dragged into Finder or another app. On Windows and Linux the menu bar is hidden and no key brings it
up. The menus and the app's own dialogs stay English when the console is in Japanese.

Updates download in the background on a phone hotspot. An operator who reaches the console from a laptop cannot see or
move the Desktop app's update on the console's machine. The console installs by a shell one-liner, Homebrew or Scoop;
`npx` and the AUR, where many developers look first, have nothing. A pull request that changes the Desktop app has no
build to try before it merges. Every finished turn notifies, though many operators only want to hear when a Session
needs them, and a device asking to join keeps alerting while the operator decides.

## Behavior

SnapShot

1. In the Desktop app, Cmd+Shift+Option+S on macOS, Ctrl+Shift+Alt+S on Windows and Linux, takes a SnapShot from any
   app, the console in the background: the OS's own screenshot tool opens for a region or a window. macOS runs
   `screencapture -i`; Windows opens Snipping Tool's clip and reads the image it leaves on the clipboard; Linux runs the
   first it finds of `gnome-screenshot -a`, `spectacle -r`, `grim` with `slurp`, `flameshot gui`, `scrot -s`.
2. The capture goes into the open Session's Draft as an image file, and the app comes to the front on that Session. A
   capture cancelled with Escape adds nothing. With no Session open, the console says to open one and take it again.
3. On macOS and Windows a SnapShot also reads the text of the window in front through the accessibility API (System
   Events on macOS, UI Automation on Windows) and adds it as a text file named `snapshot-text.txt` beside the image.
   Linux adds the image alone. Text over 200 000 characters is cut there.
4. macOS asks for Screen Recording before a capture and Accessibility before reading text. When either is missing the
   console shows its own dialog, drawn by the page: what the permission is for, Open System Settings at that pane, and
   Take without text, which captures the image alone. No OS dialog of the app's own.
5. Settings › General › SnapShot, in the Desktop app only: a switch (on by default) and the shortcut. Another app that
   owns the shortcut leaves it unregistered; the section says so.

Text fields

6. A right click in a text field of the Desktop app opens the console's own menu, drawn by the page: the spelling
   suggestions for a misspelled word (up to five), Add to Dictionary, then Cut, Copy, Paste and Select All, each enabled
   as the field allows. A right click on a link outside a field offers Copy Link; on selected text, Copy. The console's
   own right-click menus (files, diffs, links in replies) keep theirs.
7. Spelling checks in the UI language and the OS's preferred languages that have a dictionary, first the UI language,
   at most three. macOS uses its own checker and its own language choice.

Drag out, menus and language

8. A file row in the Files tab drags out of the Desktop app as the file itself, into Finder, Explorer or another app.
   Only an existing regular file drags; a folder or a path that is gone drags nothing.
9. On Windows and Linux, pressing Alt alone and letting go opens the app's menu at the top left of the window. Alt held
   with another key, or with the mouse, opens nothing.
10. The app's menus, its pairing and Custom frontend dialogs and its status pages follow the console's Language setting
    in every language the console has. A language the app has no text for shows English. The menus rebuild when the
    Language setting changes.

Updates

11. On a metered connection (Windows' connection cost is Fixed or Variable, NetworkManager says Metered yes or guess-yes)
    a background check that finds an update does not download it: Settings › About says the update is ready to
    download and is paused on a metered connection, with Download. Download by the operator always downloads. macOS
    reads as unmetered.
12. Outside the Desktop app (a browser on this machine or a Paired device with the Settings Scope), Settings › About
    shows Desktop app on <machine> while one has reported in the last 15 seconds: its version, track and update state
    as the app shows it, with Check, Download or Restart to update as that state allows. The app does it within five
    seconds and the card follows. With no app reporting, the card is absent.

Notifications

13. Settings › Notifications › Only when a Session needs you, off by default: when on, a completed turn makes no system
    notification, toast or sound; approvals, questions, Masked field requests, usage limits and failures still do.
14. Settings › Notifications › Device join requests, on by default: a device asking to connect raises a system
    notification and the request card, whatever the Session notification mode. Off, neither shows; the Remote access
    tab still lists the request. The card gains Not now; Not now or Deny mutes both for 24 hours in this browser.

Installing and building

15. `npx ops-console` installs the release whose version the package carries, with the release's install script, then
    starts and opens the console; `npx ops-console <command>` installs if needed and runs the command. With the console
    installed it installs nothing. A stable release publishes it under `latest`, a nightly under `nightly`, when the
    repository has an npm token.
16. Arch Linux's `ops-console-bin` in the AUR carries the release tarball for x86_64 and aarch64, and the same entry
    command Homebrew installs: the first `ops-console` installs that version into `~/.ops-console`. A stable release
    pushes it when the repository has an AUR key.
17. A pull request that touches the Desktop app builds the macOS dmg for Apple silicon and Intel, keeps it 14 days as a
    workflow artifact, and comments the link on a branch of this repository. It is signed when the signing secrets
    reach the run; a fork's build is ad hoc.
18. Windows installers come for x64 and arm64; the NSIS fix for an uninstaller that crashes at exit and empties the
    install folder on update is patched into electron-builder.

Releases

19. Before a release publishes, the Windows build is checked: both installers are there, each unpacked app is built for
    its own architecture, the update feed gives each installer its real size and sha512 at the release's version, and
    with a signing certificate every installer and app carries a valid signature. Each installer then installs
    silently on a runner of its own architecture, its app runs for 15 seconds, and its uninstaller removes it. A
    failure stops the release.
20. A release's notes list its commits by the area each subject names, fixes and unnamed changes last, without merges
    and housekeeping (specs, formatting, CI, tests), and end with a link to every commit since the release before it:
    the last stable release for a stable one, the last nightly for a nightly.
21. A published release is announced to the chat channel the repository's `RELEASE_WEBHOOK_URL` secret names (Discord
    or Slack), with its link and as much of its notes as fits one message. Without the secret nothing is posted.

Desktop settings the OS keeps

22. On Linux the window's bar and the console's System theme follow the desktop's dark mode as the freedesktop
    Settings portal reports it (GNOME, KDE), and change with it while the app runs. No portal, no change: Chromium's own
    reading stays.
23. In a GNOME session the console's times follow GNOME's 12-hour or 24-hour clock under the Time format setting's
    Locale choice.
24. On Linux, where the desktop turned middle-click paste off (`gtk-enable-primary-paste` false), a middle click in the
    app pastes nothing.
25. A link, a second launch or a SnapShot brings the window to the front on Windows past the focus-stealing rule, which
    otherwise only flashes the taskbar button; on macOS it activates the app.

What must not regress

26. The Quit shortcut, Paste as Text, Check for Updates…, pairing, Custom frontend and pop-out windows work as before. A
    browser tab sees no SnapShot, drag-out or text-field menu: the browser's own stays.

## Settled

- **SnapShot**: one capture from the OS's own tool plus, where the OS allows, the window's accessibility text, added to
  the open Session's Draft. No capture code of the app's own; no recording.
- **Shortcut**: global, registered only while the switch is on; kept in the Desktop app's own settings file, not the
  daemon's, since it belongs to the machine's app.
- **Permission dialog**: drawn by the page from the permission state the app reports; the app never calls
  `askForMediaAccess`. Accessibility is asked through System Settings only.
- **Text-field menu**: the app sends the click's facts (field or not, misspelled word, suggestions, what can be edited,
  link) to the page; the page draws the menu and sends the chosen action back. Actions run on the window's own page.
- **Desktop app report**: the app `PUT`s its update state to the daemon every 5 seconds and on each change, with the
  session token (Loopback only). The daemon keeps the last report in memory; none survives a restart. The answer names
  the update actions asked since, each once; the app runs them, an install last.
- **Shapes**: `shared/src/desktop-app.ts`: `GET /desktop-app`, `PUT /desktop-app`, `POST /desktop-app/requests`,
  `desktop_app.changed`.
- **Scope**: reading needs `read`; an update request needs `settings`, as the daemon's own updates do.
- **Mute**: per browser, `notify.device-requests-muted-until`; the switch `notify.device-requests`; the Session switch
  `notify.needs-you-only`.
- **Metered**: read before each background download, never cached; a read that fails counts as unmetered.
- **Languages**: the app's strings live in the app, one table per console language; the page tells the app its
  language with the bridge.

## Not required

- **Dictation, read-aloud**: out of scope by decision.
- **Linux accessibility text**: AT-SPI has no command-line reader worth shipping; Linux SnapShots carry the image.
- **macOS Low Data Mode**: no API reachable from the main process; macOS reads as unmetered.
- **A queued update request across a daemon restart**: lost; the operator asks again.
- **GNOME extension capture**: the OS tools above cover GNOME.

## Safety

No change to the agent's reach. A SnapShot holds what the operator captured and goes only into their Draft; nothing is
sent until they send the message. Drag-out drags only a file the page names that exists. The Desktop app's report is
Loopback only; a Paired device reads it and asks for an update only with its Scopes.

## API

### `PUT /desktop-app` (Loopback only)

Body `{ "state": DesktopUpdateState }`. Answers `{ "data": { "actions": ["check" | "download" | "install"] } }`, the
actions asked since the last report, which the daemon then forgets. Fires `desktop_app.changed` when the state moved.

### `GET /desktop-app` (`read`)

`{ "data": { "state": DesktopUpdateState, "seen_at": "<ISO time>" } }`, or `{ "data": null }` with no report in the last
15 seconds.

### `POST /desktop-app/requests` (`settings`)

Body `{ "action": "check" | "download" | "install" }`. Answers 202 `{ "data": { "action" } }`; the same action asked twice
before the next report runs once. 409 `desktop_app_absent` with no report in the last 15 seconds.

### WebSocket `desktop_app.changed`

Server to every client: `{ "app": { state, seen_at } | null }`, when a report moves the state, and when the app stops
reporting.

## UI

- Settings › General › SnapShot (Desktop app only): switch, shortcut, a line when it could not register.
- SnapShot permission dialog (macOS): drawn with the console's dialog; Open System Settings, Take without text, Cancel.
- Text-field menu: the console's context menu.
- Settings › Notifications: Only when a Session needs you, Device join requests.
- Request card: Approve, Deny, Not now, Review.
- Settings › About › Desktop app: paused on a metered connection. Outside the app: Desktop app on <machine>.

## Rejected

- **Electron's `desktopCapturer` with a picker of our own**: a second capture UI beside the OS's, and on macOS it needs
  the same permission.
- **The OS's native context menu**: the console draws its own controls (no OS-native menus but the menu bar).
- **Storing the Desktop app's report in SQLite**: it is live state that goes stale in 15 seconds.

## Glossary

- **SnapShot**: a capture the Desktop app takes with the OS's screenshot tool, with the window's accessibility text
  where the OS gives it, added to the open Session's Draft.
- **Desktop app report**: the Desktop app's update state as the daemon last heard it, for other clients to read and act
  on.
