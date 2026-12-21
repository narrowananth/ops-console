# Desktop app

The desktop app shows the console that runs on this machine in a window of its own. It has no daemon of its own: it attaches to the one `ops-console start` runs, and starts it when none answers.

## Install it

The installer offers it on a first install in a terminal at the machine. To add it later:

| OS | Command |
| -- | ------- |
| macOS | `brew install --cask narrowananth/ops-console/ops-console-desktop`, or `curl … \| OPS_CONSOLE_DESKTOP=1 sh` |
| Linux | `curl … \| OPS_CONSOLE_DESKTOP=1 sh` puts the AppImage in `~/Applications` |
| Windows | `scoop install ops-console/ops-console-desktop`, or `$env:OPS_CONSOLE_DESKTOP = '1'` before `irm … \| iex` |

The installers are also on each [release](/releases/). Once the app is installed, `ops-console open` opens it instead of a browser.

## Updates

The app checks for a newer build 15 seconds after it opens, then every hour, and again shortly after the machine wakes. It downloads one in the background; a download that fails is tried again a day later. Restart installs it, from Settings › About, the app menu's Check for Updates…, or the countdown Update everything shows.

Settings › About › Update track picks Stable or Nightly, for the app and the console together. Nightly builds come out several times a day.

The app cannot update itself as a development run, with `OPS_CONSOLE_DISABLE_AUTO_UPDATE` set, as an AppImage you extracted, or as an unsigned macOS build. Check for Updates… says which, and links the releases page.

If the app reopens on the old version, About says the update did not apply; install it again from there.

## The ops-console command

Settings › About › ops-console command shows whether a terminal finds `ops-console`. Install links it into `~/.local/bin`; Remove takes that link away. When `~/.local/bin` is not on your PATH, Add to PATH writes one line, marked `# Added by Ops Console`, to your `.zshrc`, `.bashrc` (Linux) or `config.fish`; on Windows it adds the folder to your user PATH. Open a new terminal after.

The first launch links the command once, when nothing else is there. Another `ops-console` that a terminal finds first is left in place.

## Use as your default browser (macOS)

Choose Ops Console in System Settings › Desktop & Dock › Default web browser. Then:

- A pull request link of an imported Repo opens on its page in the console. Turn that off with Open pull requests in Ops Console in Settings › About.
- Any other link opens as a tab in the Browser panel of the Session on screen, when that panel is open.
- Otherwise it opens a new Session with no Repo, its Browser panel on the page, so you can ask the agent about it.

HTML files you open with the app open the same way.

## Custom frontend

You can show the console's web UI from a development server or a build folder, to try UI changes in your everyday window. Your Sessions, runs and settings stay on the daemon.

<div class="callout">

Only use code you trust. A Custom frontend runs with your access: it can read your Sessions, reach your Connections and run commands.

</div>

1. In a checkout of Ops Console, run `pnpm --filter @ops-console/frontend dev`, or build with `pnpm --filter @ops-console/frontend build`.
2. In the app, choose View › Use Custom Frontend….
3. Paste the server's root URL (such as `http://127.0.0.1:4555`) or the build folder's full path (`frontend/dist`), or press Browse….
4. Press Trust and Use.

A development server must be on this machine, your LAN or your tailnet, and run the checkout's own Vite plugin, which proves who it is and signs each file it sends. One not on this machine shows its fingerprint before you trust it: compare it with the one your terminal prints. A new identity at a saved address asks again.

A build folder reloads the window when its `index.html` changes. When the development server stops, the window keeps its page and reloads once the same server is back.

To go back, choose View › Restore Bundled Frontend, or Use bundled frontend on the page that says the frontend is unavailable or on the crash screen. If the saved source is missing when the app opens, it shows the console's own UI and View still names the saved one.

## When the console does not start

If the daemon stops answering, the app starts it again, waiting half a second, then longer each time up to ten seconds, for as long as it takes. From the third failed start a window says why, shows what `ops-console start` printed, and offers Try again, Copy details and Quit, and a newer app version when there is one. Help › Restart the Daemon stops and starts it by hand.

## Menus

| Menu | Items |
| ---- | ----- |
| App (macOS) | About, Check for Updates…, Settings… (`Cmd+,`), Quit |
| File | Settings… and Quit on Windows and Linux; Close Window on macOS |
| Edit | Undo, Redo, Cut, Copy, Paste, Paste as Text (`Cmd/Ctrl+Shift+V`), Select All, Speech (macOS) |
| View | Reload, Force Reload, Developer Tools, Use Custom Frontend…, Restore Bundled Frontend, zoom, Full Screen |
| Window | Minimize, the consoles on other machines you paired with |
| Help | Docs, Show the Daemon Log, Restart the Daemon, Report an Issue, Check for Updates… (Windows and Linux) |

A Session opened in its own window from its header is a window of the app. It closes when the main window leaves its page.
