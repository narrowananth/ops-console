# A Session's pages call any host, and its processes run as the operator

A Session has a Browser panel and a Terminals dock. The panel runs the operator's own Google Chrome in the daemon, headless,
one profile per Session, and draws it in the page. It blocks nothing: CSS, scripts, fonts, frames, WebSockets and requests
to any host work as in the operator's own Chrome, so a frontend the Session runs behaves as it will in production. On macOS
that Chrome starts from the console's own copy of the app in the data folder, made in the background for each Chrome
version; the original runs until the copy is ready, and a Chrome named by `OPS_CONSOLE_CHROME_PATH` runs where it is. The
dock runs a Session process: a command the daemon starts as the operator, in the Session's
worktree, with the environment the operator's login shell builds, until the operator stops it, the Session is deleted or
the daemon exits. A frontend, a backend and a database run side by side.

The daemon reads that environment once per folder, in the background, by running `$SHELL -ilc 'env -0'`, and reads it
again when an rc file or one of the folder's version files changes. A command then runs as `$SHELL -c` with the saved
environment, so PATH, nvm, mise and the like resolve as in the operator's terminal without the 0.6 to 0.8 seconds the
rc files cost on every start. Until the first read of a folder has finished, a command runs as `$SHELL -ilc`. A terminal
the operator types in is always a login shell. On Windows there is no login environment to read: a process runs in
`pwsh`, or Windows PowerShell when `pwsh` is missing, with the daemon's environment.

With Administrator access on ([ADR 0015](0015-administrator-access-by-default.md)), a Session process gets the console's
`sudo` too. On Linux and macOS the wrapper's folder goes first on its PATH and `SUDO_ASKPASS` names the askpass helper;
for a command run in a login shell, and for a terminal, both are set after the rc files have run, since those rebuild
PATH. A `sudo` there asks nothing. On Windows the process runs elevated, as the daemon does.

The operator starts a process, or the agent does with `start_process`, which runs at once in every Access mode, as the
operator with the Repo's environment. The agent drives the panel in a chat the operator started with the `browser_*`
tools, `browser_evaluate` included, with no Approval, but only on loopback pages (`localhost`, `*.localhost`,
`127.x.x.x`, `::1`, not the console's own ports); it opens no other host, acts on no tab that has left loopback, and
neither reads nor acts in a frame that shows another host. A screenshot or a recording of a loopback page can still show
such a frame, and that is accepted. No job, no PR Session, no `pr_review` Session and no read-only run has these tools.
The operator's own address field opens any `http` or `https` page.

The panel's Inspect button shows Chrome's own DevTools frontend for a tab, docked in the panel or in a window of its own: the real frontend, built from a
pinned revision of its repository and served by the daemon. It talks to the page through a relay, a WebSocket route behind the
session token. Each window gets a CDP session of its own through Playwright. The relay forwards the DevTools domains
(DOM, CSS, Runtime, Network, Debugger, Storage and the like) and a short list of `Page`, `Security` and `Target` methods
that only read. It refuses every other domain and method, among them `Browser`, `Fetch`, `Tracing`, `Input`, `Emulation`,
`Page` navigation and screencast, and the two methods that would read a file or stall requests; it answers the calls that
attach child targets with an empty result. Chrome is never started with a remote debugging port.

A run's commands also run as the operator and reach any host and `localhost`
([ADR 0006](0006-agent-runs-are-not-sandboxed.md)), but the servers they start end with the run.

## Considered Options

- **An iframe of the dev server**: pages that refuse framing do not load, and the agent can neither see nor drive the
  page. It lost to a page that lives in the daemon, as T3 Code does.
- **Block or allow per host, one click each**: the page's outside hosts would show "Blocked" until the operator allowed
  them. It lost because fonts, CDNs, analytics and sign-in each need a click and the page looks broken until then, which
  defeats running the real frontend.
- **Loopback only for the page and for the operator's address field**: the safest reach. It lost because the operator
  must test pages that call real APIs, and may open a staging site as in any browser. Only the agent keeps loopback.
- **The agent starts servers from its own run's commands**: the servers end with the run, so no project stays up.
- **An Approval on each browser tool call**: it stops the agent on every click. The reach is a loopback page the operator
  watches.
- **`start_process` and `browser_evaluate` ask in every Access mode but Full**: the previous design, since a process runs
  as the operator and a page script can send data out. It lost with the console's other asks: the operator wants runs to
  be seamless, as on other agent platforms ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)).
- **Chrome with `--remote-debugging-port`, DevTools pointed at it**: no relay to write. It lost because any process on the
  machine, the agent's own commands included, could then drive the Session's Chrome and read its cookies around the mediated
  `browser_*` tools and the token (ADR 0003).
- **A DevTools frontend from a package or a Google host**: `chrome-devtools-frontend` on npm is 68 MB of source with no
  built files; `devtools-frontend-prebuilt` is a 2021 build by one person with no licence file; the copy at
  `chrome-devtools-frontend.appspot.com` is served file by file with no list to pin, and the release would wait on it.
  Building the pinned tag costs 3.4 GB of build tools and 8 to 19 minutes cold, depending on the network, then about 40 seconds of build; a cache keyed by the pin makes every later run free. Two clean builds gave the same hash, which the build checks.
- **An inspector written for the console**: a DOM tree and a console cover a fraction of DevTools.
- **DevTools on a second origin** (`localhost` beside `127.0.0.1`), the token passed by `postMessage`: a flaw in DevTools
  that a hostile page triggered could not read the token. It lost to a smaller design for now: the page is one the
  operator opened to inspect, and the frontend is Chrome's own. It stays open as a hardening step.
- **The operator's Chrome app started where it is on macOS**: nothing to copy. Any Chrome there makes a temporary copy of
  its app and deletes it on exit; macOS can take the original for that copy, and then kills the Chrome being started and
  shows its crash dialog. The console's copy shares its disk space with the original.
- **Playwright's Chromium, bundled or downloaded**: 150 to 366 MB for a browser the operator already has.
- **`$SHELL -ilc` for every command**: PATH is exactly what the terminal has, with nothing to keep in step. It lost
  because every process start and restart paid the full rc-file start-up, which the operator waits for. The saved
  environment matches a login shell's while the rc files and the folder's version files stay unchanged, and those are
  what a login shell reads.
- **One environment for the whole machine**: a single read at daemon start. It lost because version managers such as
  mise set PATH from the folder's own files, so two folders of one machine can have different `node`.

## Consequences

A page the agent wrote can send what it reads to any host. If text the agent read steers it, the page could post the
Repo's files or `.env` values to any host. The operator reads the code in the Session's diff and runs the
page; the console cannot stop this without blocking the page. A process runs with the Repo's own `.env`, so it may reach
whatever that file names. A variable that a shell function or a prompt hook exports only after a command runs is not in the
saved environment. A process the agent starts runs at once, so a steered chat can start one that reaches any database
that file names with no click.

The Inspector runs on the console's origin, in an iframe or a window, and reads the token from local storage to open its socket, so a flaw in
DevTools that a hostile page could trigger would reach it. The relay narrows what the window can ask of Chrome; it cannot
narrow what the operator does in the page's own DevTools, such as running script or reading the cookies of every site the
Session visited.

A steered chat can read a loopback page, click in it and run a script in it. The pages it reaches are the operator's own
dev servers.

Chrome missing leaves the panel with an explanation and the external-browser button; the Terminals dock and the agent's
process tools still work.
