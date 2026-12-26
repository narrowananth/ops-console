# A desktop shell beside the web UI

The Desktop app (`desktop/`) is an Electron shell around the console the daemon serves. It holds no daemon of its own.
At launch it reads the runtime file, attaches to the daemon that answers, and loads the daemon's UI signed in with the
Session token, as `ops-console open` does. With no daemon answering, it runs the installed `ops-console start` with the
operator's login PATH. The Service manager then owns the daemon, which keeps running after the app quits. While the app
runs it also watches the daemon: it reads health every 5 seconds and runs `ops-console start` again when the daemon stops
answering, backing off from half a second to ten seconds and never giving up, with a recovery window from the third
failure (`desktop/src/supervisor.ts`). The web UI
stays the one UI. It works in a plain browser as before, and the Desktop app adds only what a browser can't: Desktop
links (`ops-console://`), native menus, app windows for a Session and for another machine's console, and its own
updates.

The Desktop app updates itself from this repository's GitHub Releases with electron-updater, apart from the daemon's
update. It downloads an update in the background unless the connection is metered, and installs it only when the
operator restarts the app. The release builds a dmg and zip for macOS, NSIS for Windows, and a deb and an AppImage for
Linux, and signs them only when the environment holds the identities. An unsigned macOS build can't replace itself,
so it sends the operator to the releases page instead.

The trade-off is a second artifact, update path and signing setup to keep, for desktop links, native menus and windows.
The Desktop app depends on the daemon's UI and API at the version installed, so a Desktop app much older or newer than the
daemon may miss a bridge call; the bridge stays small (show a page, sign in again, try again) to keep that rare. Moving
the daemon into the app would change where the Service manager points and how the console installs, so this is hard to
reverse once operators use the app.

The app may load its UI from a Custom frontend instead of the daemon's: a development server on this machine, the LAN or
the tailnet that proves the Vite plugin's key, or a build folder. The API stays the daemon's. This is for developing the
UI, and it breaks the rule that the daemon serves the UI that matches it, so a mismatched frontend is the developer's to
avoid.

## Considered Options

- **A daemon inside the app, as t3code's desktop runs its server**: one download, but the daemon's native modules
  (`better-sqlite3`, `node-pty`) would need Electron's ABI. Two daemons would compete for the data folder and the
  Service manager's job, and Homebrew, Scoop and the install scripts would need a second shape.
- **The UI bundled in the app and served from an app scheme, as t3code's `t3code://app`**: it works offline from the
  daemon, but the UI would drift from the API it calls. The daemon already serves the UI that matches it.
- **No desktop app, the browser only**: nothing new to ship, but no way for another app or a script to open a Session
  or a pull request, no window of its own and no sign-in after a daemon restart without the terminal.
- **Tauri or a native shell**: smaller downloads, but a second toolchain (Rust or Swift) in a TypeScript repository. The
  operator chose Electron, as t3code did.
