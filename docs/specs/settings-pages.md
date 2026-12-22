# Settings pages: the rest of t3code's rows

**Status:** shipped
**Design:** Settings (`design/ops-console-sidebar.html`), with the pages below added to its list

## Problem

Settings covers what the console does day to day, but t3code's Settings has pages and rows the console lacks: a full
Archive, open-source licenses, a first-run Welcome, Devices, and depth on About, Diagnostics, Storage, Remote access, Accounts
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

### Open-source licenses

8. The build lists every open-source package the console ships (web UI, daemon, CLI, Desktop) with its license and
   notice text, read from the installed dependency tree.
9. Settings › Open-source licenses shows the count, a search over name and license, and each package's notice on
   open. When the list cannot be read it says so, with Retry.

### About

10. About names the organization that manages the console when a managed policy sets one, with a Get help link when
    the policy gives one.
11. Clicking the version copies it. When an update is downloaded, the status line offers Open downloads.
12. Switching Update track to a track with no build says so and will not confirm.
13. A Legal and setup section links the privacy policy, Open-source licenses and Reopen Welcome.

### Welcome

14. A fresh console (no Repo, no Session, Welcome never finished) opens on Welcome once per page load. A console in use
    that never saw Welcome stays where it is. `/setup` opens Welcome.
15. Step 1 signs in to an agent with the same cards as Settings › Accounts, and lists the accounts already ready.
16. Step 2 lists the folders Claude Code and Codex worked in, newest first, read from their own history folders. A git
    folder with three or more conversations in the last 30 days is ticked at first; a gone folder is hidden, a folder
    that is no git repository can't be ticked. The pick survives a reload.
17. Import makes each ticked folder's repository a Repo and, with Bring in past conversations on, each past
    conversation there a Session in the Repo folder. The conversation file is copied into the folder of an account of
    its agent, so the Session shows it and its next message resumes it. The agents' own files are never changed.
18. A conversation already imported is not imported twice. A folder or agent that can't be imported is listed with why
    (not a git repository, no account of that agent).
19. Open Sessions or Skip for now marks Welcome done. Settings › About reopens it.

### Diagnostics

20. This machine shows the system, cores (with a cgroup cap), load, free memory (with a cap), free space on the data
    disk, and the daemon's pid, memory, heap and uptime.
21. A Readings line says how often the process table is read, how many readings are kept, when the last one was and
    its error, with the machine's lock and power state. Retry reads the process table and the power state now.
22. Open logs folder opens the folder of `daemon.log` (an installed console) or the trace files (a daemon run from the
    repository) in the file manager.
23. Checked X ago sits above the page, and Refresh reads every figure again.
24. Resources offers 5, 15, 30 and 60 minute windows, figures for the whole window, a disk I/O chart and read and
    written bytes per kind of process and per busy process. Where the OS gives no I/O per process (macOS), it says so.
25. Child processes show each command line's shape with every value hidden as `…`, the tree, and a count with the
    daemon's pid.
26. Trace spans show the trace file: its path, file count, size, spans and lines not read. A slow span's trace id
    copies with one click.
27. OTLP export has Discard beside Save.

### Storage and Background work

28. Background activity's Advanced holds how often the machine's lock, power and battery are read, in use and while
    locked; an Off choice for the agent check interval, leaving checks to sign-in and runs; and a pause for tabs in a
    browser that says it runs on battery at 20% or less.
29. Storage cleanup can delete a Session's browser panel data unused past a number of days. A browser still open keeps
    its data. Delete now runs it with the other rules.
30. About › Agent CLIs can turn off the timed check for newer CLIs; Update automatically waits for it.
31. Dismiss beside Reclaim hides the offer in this browser until another 1 GiB is free in the file.

### Default merge method

32. Settings › Diffs & pull requests › Default merge method picks Merge commit, Squash or Rebase. Merge on a pull
    request's page starts with it, and the operator can pick another before confirming.
33. GitHub gets the method as asked. Bitbucket gets its nearest strategy: merge commit, squash, or rebase and
    fast-forward. A merge's Action log line names the method.

### Remote access

34. Picking Tailscale opens Set up Tailscale HTTPS first: the HTTPS port Tailscale Serve answers on (443 by default)
    and the address it will give, `https://<MagicDNS name>` with `:<port>` when not 443. A machine where Tailscale is
    not running shows no address; turning on then shows the setup card. A port outside 1 to 65535 won't confirm.
35. With Tailscale on, Tailscale HTTPS port shows the port, and Change opens the same dialog. Leaving Tailscale asks
    first and says the route on that port goes. The port is kept for the next time Tailscale is turned on.
36. Another server already on the picked HTTPS port stops the change, naming the port; a route the console made is
    removed from its old port when the port changes.
37. Paired devices says how many are active and ended. Expired and revoked devices fold under Show N ended devices.
38. Revoke asks first, and offers to require approval for new devices too when that is off.

### Accounts

39. Each account row says when its sign-in was last checked. Check all, above the agents, checks every signed-in
    account one after another, then reads Claude Code's usage.
40. Codex and Claude Code rows link Manage usage to the provider's own usage page for the plan.
41. A Claude Code account's settings hold Read usage from Anthropic. Off, the console never asks the provider for that
    account's usage, the row says usage reading off, and runs still report theirs.
42. Reset to defaults, in an account's settings, asks first, then clears every Account setting and takes its secrets out
    of the Keychain. The sign-in stays.
43. An agent card's menu has Name it first…: the Display name the account shows by from the start, and how it signs in.
    Empty keeps the email it signs in with.
44. Skip for now, on a sign-in that is waiting, stops it and keeps the new account, not signed in, to sign in later.
45. Settings › Accounts › Agent CLIs offers Remove for a CLI a package manager installed. It asks first and names the
    command; it waits while runs use the CLI.
46. On a Paired device without the settings Scope, Accounts says what that device can't do there.

### Usage

47. Today charts cost per hour, each local hour so far stacked by account, from the runs kept 90 days. Longer ranges
    keep the chart per day.
48. By kind of token splits the range's cost into input, output, cache read and cache write, with tokens a run kept only
    as a total apart. It says what the cache saved against paying the input price, and how many tokens no price
    covers, because a plan or the operator's own key pays them.
49. By model lists each model's share, tokens, cache savings and cost, dearest first, with where its price comes from:
    the list, the operator's price, an estimate at the dearest family's price, or not priced. A model opens its detail:
    tokens and cost per kind, its cache savings, its cost per day, and Set a price for this model.
50. Prices sets the operator's price per million tokens for a model id or the start of one, and Model aliases that
    price an id as another model. The operator's price wins over the list, and past usage is costed again at it.
51. The header names the range's days and has Refresh.


### Devices

52. Settings › Devices has the Device hub switch, off at first, with the version of each device tool found (Xcode's
    simctl, adb, the Android emulator) and Check tools to read them again.
53. With the hub on, On this machine lists each simulator and emulator with its OS and whether it runs; Start opens it,
    Stop shuts it down. With no tool found it says what to install.
54. Agent device access, only while the hub is on, gives the agent in the operator's chat `list_devices`,
    `boot_device`, `shutdown_device`, `device_open_url` and `device_screenshot`; each call lands in the Action log.
    Turning the hub off turns it off.
55. Add source offers a Mac over SSH, Expo Simulators and a Simlock pool. Each has its editor; Save checks the source
    and the row shows what it answered. An SSH target starting with `-` is refused.
56. A token typed for Expo or Simlock goes to the Keychain and never comes back to the page; Remove token clears it.
    Check, Check all, Edit and Remove (which asks first) sit on the rows.

- **All kinds in the Archive**: PR Sessions archived from the inbox show there too.
- **Welcome imports from Claude Code and Codex only**: the two agents whose CLIs keep conversations as files here.
- **Welcome done is one daemon setting**, `welcome_completed_at`, not per browser.

## Not required

- **Live count while paging**: the count reads `100+` until the last page is read.
- **Byte progress on CLI installs in Welcome**: the sign-in card shows its usual spinner.
- **Desktop sign-in and phone app steps**: no hosted account, no mobile app.

## Safety

Every action here is the operator's own, except the device tools, which the agent gets only while the operator has
turned on both the Device hub and Agent device access. Device source tokens live in the Keychain and never reach the
page (ADR 0004). An SSH target can't start with `-`, so ssh never reads it as an option.

## API

- `GET /sessions?archived=true&q=` also matches the branch and the Repo's name and folder.
- `GET /third-party-licenses.json`: served beside the web UI.
- `GET /welcome` → `{ completed_at, fresh }`. `POST /welcome/complete` sets `completed_at`.
- `GET /welcome/past-work` → `{ projects: [{ path, name, exists, git, repo_id, conversations, last_active_at, recent }], agents: [{ agent, folder, found }] }`.
- `POST /welcome/import` `{ paths, conversations }` → `{ repos, sessions, skipped: [{ path, reason }] }`.
- Every Welcome route needs the Settings scope.
- `POST /repos/:repo/pull-requests/:number/merge` takes `{ method? }`; the `merge_method` setting is the default.
- `PUT /remote-access` takes `tailscale_port?`; `GET /remote-access` gives `tailscale_port`;
  `GET /remote-access/tailscale` gives `dns_name` while Tailscale runs.
- `GET /diagnostics/system`, `GET /diagnostics/trace-file`, `POST /diagnostics/resources/samples`,
  `POST /diagnostics/logs-folder/open` (Settings scope); `POST /background-activity/power-readings`.
- `POST /agent-accounts` takes `display_name?`. `DELETE /agent-accounts/:id/logins?keep=true` is Skip for now.
- `POST /agent-accounts/checks` checks every signed-in account. `DELETE /agent-accounts/:id/settings` resets one.
- `GET /agent-accounts/usage` adds `hours` (Today), `models`, `days[].by_model`, `cost_by_type`, `cache_savings_usd`
  and `unpriced_tokens`. Prices are the `usage_prices` and `usage_model_aliases` settings, through `PATCH /settings`.
- `GET /devices[?fresh=true]`, `PATCH /devices/settings`, `POST /devices/local/:id/actions` `{ action }`,
  `POST|PUT|DELETE /devices/sources[/:id]` `{ source, token? }`, `POST /devices/sources/:id/check`,
  `POST /devices/sources/checks` (Settings scope).
- `PATCH /agent-accounts/:id` takes `read_usage`. `DELETE /updates/agent-clis/:id` removes a CLI.
