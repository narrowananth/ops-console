# Settings and appearance

**Status:** current
**Screens:** Settings (every tab), the Theme editor window, the Welcome page (`/welcome`), the Usage page, the Sessions
inbox's keyboard browsing, the desktop app's quit pill

Settings is where the operator sets how the console looks, how the composer and conversation behave, which keys run
which command, and the console's own housekeeping. Most choices are this browser's; the ones that change what the daemon
does are daemon settings and hold in every browser. A Repo can set some daemon settings for itself.

## Behavior

### Tabs and the setting registry

1. Settings has 13 tabs in four groups (`frontend/src/settings/tabs.tsx`): General, Appearance, Chat, Diffs & pull
   requests, Keybindings and Notifications (no group heading); Agents: Accounts, Sessions; Code: Browser; More: Storage &
   privacy, Diagnostics, Archive, About. General is the default tab and is left out of the address.
2. Old addresses redirect: a usage tab goes to `/usage`; runs, insights and failures go to `/activity`, as does
   `?view=failures` with no tab; the old Agent runs address goes to `/activity`, and Accounts & Privacy to the
   Accounts tab, `/usage` or `?tab=storage`; privacy goes to `?tab=storage`; an old General section anchor goes to the
   tab that now holds it. The rest of the query and the hash come along. An unknown tab opens General.
3. One registry in the browser (`frontend/src/settings/registry.ts`) lists settings, each with its tab, section,
   label, the words it is found by, where its value is kept (this browser, a daemon setting and field, the theme,
   Display size, or nowhere a reset reaches) and the Repo settings it holds. Search, Reset, Restore defaults and the
   Repo picker read it, so they do not reach a setting it leaves out: the Confirmations rows, SnapShot, Sidebar pages,
   Repo order, Usage bars, the themes picked for light and dark and the theme library, Look, Session view, Fonts,
   Session rows, Check for newer agent CLIs and the Browser tab. A setting kept nowhere a reset reaches is only found
   by search. Look, Fonts and Session rows have resets of their own. The daemon has its own registry
   (`backend/src/settings/settings.registry.ts`), where each module registers its key, schema and default.
4. A breadcrumb tops each tab: Settings, then the group when it has a heading, then the tab, then the picked Repo and the
   section a search opened.

### Search, Reset and Restore defaults

5. Search settings sits in the Settings header. `settings.search` focuses it: mod+F (`settingsPageOpen &&
   !terminalFocus`) and `/` (`settingsPageOpen && !editableFocus`). Typing lists at most 12 matches: labels that start
   with the words, then labels that hold them, then the rest in registry order, each with its tab and section. Arrow keys
   move, Enter or a click opens the tab, scrolls to the row and tints it for 1.6 seconds. A row inside a fold opens the
   fold first. A setting that does not apply here, such as a desktop-only one in a browser, is left out. Escape clears
   the box. No match says so.
6. A registry row a reset reaches shows Reset while its value differs from the default; it puts that one value back.
   Language, Time format and the Look sliders have a Reset of their own.
7. Restore defaults in the header puts back every changed setting on the tab that the registry lists and a reset
   reaches; Restore all defaults under the tab list does it for all of Settings. Each asks first in a dialog listing
   what it will change, and is disabled when nothing differs. A Repo's own settings stay. This browser's values go
   back at once, and daemon settings go back through one `PATCH /settings` with each default from `GET
   /settings/defaults`, keeping the fields of an object setting that no row on the tab names. Appearance mode goes
   back to `system` and Display size to `medium`; the themes picked for light and dark stay.

### Repo settings

8. The settings a Repo can set are fixed in `shared/src/repo-settings.ts` (8 of them, among them its default model,
   effort and Access mode, its auto-settle rules, Carry on runs after a restart and `browser.agent_access`). The value in
   force for a Repo is its override, else the daemon's stored value, else the default. A stored override that no longer
   parses counts as inheriting. So does one of a setting the Managed policy locks: a Repo cannot set it (409
   `setting_locked`), and a value saved before the lock can only be cleared.
9. The Settings for picker sits in the header of each tab whose rows hold a Repo setting: General, Accounts and
   Sessions. It lists Every Repo (the console's own value), then each Repo A to Z with "Sets N of its own" or "Inherits
   every setting". The pick is kept in the address as `?repo=<id>`, so it holds across those tabs and in a copied link. A
   removed Repo reads as Every Repo. With no Repo the picker is hidden.
10. With a Repo picked, the tab shows only the rows a Repo can set, under a note naming the Repo with Reset all for
    <Repo>, which makes the Repo inherit every setting. Restore defaults is hidden.
11. Each such row shows the value in force for the Repo, marked Overridden (with Reset, which makes it inherit again) or
    Inherited. Changing a row saves the Repo's own value and marks it Overridden. Hovering the mark lists where the value
    comes from, nearest first. A row whose setting is locked shows the Managed by note and its control is disabled; Reset
    still works.
12. On Every Repo, a row some Repos set themselves says how many ("2 Repos set their own"), naming them on hover. A click
    asks first, then makes each of them inherit it again.
13. Every set and reset sends `repo_settings.updated`; every browser reads the overrides and the Repos again.

### General

14. General holds, top to bottom: Language and time, Confirmations, SnapShot, Sidebar and lists, Background work
    (Background activity, Keep awake while agents work, Carry on runs after a restart) and On this machine
    ([browser-and-dev-tools](browser-and-dev-tools.md), On this machine). Confirmations asks before unpin and archive
    (both off by default) and before delete and closing a terminal with a running command (both on). Sidebar and lists,
    kept per browser, holds Sidebar pages, which hides Pull requests, Monitor, Repos, Integrations, Servers or Skills
    (Sessions and Settings always show, and a hidden page still opens from its address and the command palette); Repo
    order, by Name (the default), Newest or Most Sessions, on the Repos page and in the palette; and Usage bars, Used
    (the default) or Remaining.
15. Background activity's Advanced holds how often the machine's lock, power and battery are read, in use and while
    locked; an Off choice for the agent check interval, leaving checks to sign-in and runs; and a pause for tabs in a
    browser that reports battery at 20% or less. A browser's lease (`PUT /background-activity/leases/:client_id`)
    carries `low_power` from its Battery API.

### Chat

16. Composer: Send shortcut is Enter (Shift+Enter adds a line), mod+Enter for multiline (Enter sends one line and adds a
    line once there are two) or mod+Enter always; the Send button's tip follows it. Resize image attachments, on by
    default, scales a PNG, JPEG or WebP over 2000 pixels on its longest edge to 2000 before upload. Skills in the / menu,
    off by default, lists skills after the commands. The rich text composer is a row here too, on by default.
17. Conversation: Open Sessions at your last message, off by default. Tool calls in chat: Show all, Hide successful,
    Hide all or Zen (each turn's final answer only); Approvals, questions, errors and the operator's messages always
    show. Response streaming: Live (the default), By paragraph, or When the turn ends. Render math, off by default,
    typesets LaTeX in the agent's replies outside code; copying a formula keeps its TeX. Wrap code, on by default, wraps
    long lines in the replies' code blocks, and each block's Wrap button switches that block. Both are kept per browser.

### Diffs & pull requests

18. Default merge method is Repository default (the default, saved as `merge_method: null`), Merge commit, Squash or
    Rebase. The pull request page's Merge starts with it when the repository allows that method, else with the first
    method the Git host lists, as Repository default always does. The operator can pick another before confirming; the
    page, not the daemon, applies the setting. The daemon refuses a method the repository does not offer with 400
    `<repo> does not allow a <method> merge`. GitHub and Forgejo get the method as asked. GitLab offers the project's
    own method and, where the project allows it, Squash; only Squash is sent, and otherwise the project's method
    applies. Bitbucket gets `merge_commit`, `squash` or `fast_forward`. A merge's Action log line names the method.

### Appearance: themes

19. Theme has three rows: Mode (System, Light or Dark), Light theme and Dark theme, the last two searchable lists of
    the themes that have that mode. The sidebar's light and dark button picks Light or Dark. The page draws the theme
    for the mode in effect; System follows the machine as it changes.
20. Themes lists the standard theme, the built-in themes, the machine's Published themes and this browser's Custom
    themes, each card with a preview, its source (Standard, Built-in, This machine, This browser, or the collection's
    name for a theme from Open VSX), its modes and whether it is in use. Use puts it on for the modes it has; a theme
    with one mode also switches the console to that mode. A Custom theme hides a Published one with the same id.
21. `appearance.cycle` (mod+Alt+Shift+A) cycles System, Light and Dark; `theme.select` (mod+Alt+A) and the palette's
    Change theme list every theme.
22. A script in `index.html` draws the saved mode, theme colours, contrast, glass, panel animation time, chat width,
    HTML preview width, fonts and smoothing before the bundle loads, so a reload shows no flash of the standard theme.
    Custom CSS and a background image come with the bundle.
23. Create theme, or `themeEditor.toggle` (mod+Alt+Shift+T), opens the Theme editor, a floating window that can be
    minimized: name, modes, Simple (a background and an accent, the rest worked out) or Advanced (every colour role),
    and Custom CSS. Inspect picks a role by clicking an element on the page. Changes show as they are made. Save keeps the
    theme in this browser and puts it on. A theme keeps the id it was made with; renaming changes its label only.
    Editing a theme that is not the operator's own edits a copy.
24. Custom CSS styles the page. `@import`, `image-set()` and any `url()` other than a `data:` address or a `#id` are left
    out, and the editor says so. All of it is off while the page asks the operator something, so it cannot hide or
    change the words: an Approval card, a secret request, a confirm dialog, the push hook dialog, a Plan card, a
    question of the Browser's page, or a card that asks again in its own place before it deletes, disconnects, stops or
    updates. The theme's colours and fonts stay on. When the theme's text and the surface behind it have a contrast
    under 2.5:1, or a surface lets the theme's background image through, the console's own colours show for that time.
25. Every card offers Use, Edit and Duplicate, and all but the standard theme's offer Export. Custom and Published
    themes have Remove, which does not ask first; on a Published theme it deletes the machine's file. A theme removed
    while in use gives way to the standard theme. Only a Published theme has Every browser. Select ticks several
    Custom themes to remove at once, with a Select <collection> for each Open VSX collection.
26. Import takes a pasted theme file or picked files: the console's own theme JSON, a t3code theme file or a VS Code
    colour theme, which is converted. A light and a dark VS Code theme of one name become one theme. The button hover
    colour is the theme's own when its text reads at 4.5:1 and it stands apart from the button, else a shade that
    does, else the button's own colour. A clash with a Custom or Published theme offers Update or Keep both ("<name>
    2", id ending `-2`). Files that cannot be read are counted. A theme with Custom CSS is named as such, and Import
    asks once more.
27. Community themes searches Open VSX, sorted by best match, most downloaded, best rated or newest. Import downloads the
    extension through the daemon (20 MB at most, 40 themes per extension, includes nested 8 deep), checks that its
    licence is on the console's list and matches the registry's, and converts its themes into Custom themes. An installed
    extension offers Update. An Open VSX failure shows the error and changes nothing.

### Appearance: Published themes and the Environment theme

28. A Published theme is a `<id>.json` file in the data folder's `themes/`, with an optional background image (JPEG, PNG
    or WebP, up to 16 MB) beside it, drawn behind the console. A theme file needs a canvas and an accent, or `colors`.
    Ids are lowercase letters, digits and dashes, up to 48, never `system`, `light`, `dark` or a built-in id. The first
    32 `.json` files are read, 2 MB in all. The daemon watches the folder, so a file added by hand shows at once.
29. Every browser on a Published theme's card makes it the Environment theme (kept in `theme-defaults.json`). Each set
    carries a time: a browser applies a set it has not seen once, then keeps the operator's later choice. The
    Environment mode works the same way. Clearing it writes an empty theme with a new time, so every browser switches
    to the standard theme once; the mode stays. After a set by an agent, each browser that applies it shows the notice
    "An agent changed the theme" with the theme's name, "with Custom CSS" when it carries some, or "Light or dark
    mode", and Undo, which puts back the themes and mode that browser had. When the agent published the theme already
    on again, the button is Use standard theme, which puts the mode back too.
30. `ops-console theme show | set <id|file.json> [--id <id>] [--appearance light|dark|system] | clear` reads and sets
    the Environment theme. Given a file, `set` publishes it under `--id`, else its file name, and picks it; `set
    --appearance` alone sets the mode. `show` also lists the Published and built-in ids and the themes folder.
31. The agent in the operator's chat has `read_theme` (a guide to restyling the console, the Environment theme, the
    Published themes, the built-in ids and the themes folder) and `set_theme` (pick a theme, publish one and pick it,
    or set the mode). Each `set_theme` call writes an Action Log row. The row, and the Approval card on Cursor, say
    when the theme carries Custom CSS.

### Appearance: look, fonts, Session view and rows

32. Look sets Contrast (50 to 200%, with a reset), Glass (40 to 100%), Chat width (Comfortable 48rem, Wide 64rem or Full)
    and Panel animations (0 to 400 ms), and the Environment marker: a console that is not a stable release (a dev build,
    or a nightly by its version) shows a Band or a Pill by its name in the sidebar, or None. A stable release draws no
    marker and the row says so.
33. Fonts sets family and size for the interface and the prompt (12 to 20, default 14), code (10 to 18, default 13)
    and the terminal (8 to 20, default 13). With Separate fonts off, only the Interface and Code rows show: the prompt
    uses the interface font and the terminal the code font. List installed fonts shows where the browser can list
    them. Font smoothing, on by default, switches grayscale smoothing on macOS. A family not installed falls back to
    the default stack. Reset fonts puts back the defaults. Terminals take the terminal font and always draw dark, in
    the theme's dark terminal colours; code blocks take the code font.
34. Session view: HTML preview width (Match chat, Wide up to 80rem, Full), Keep the branch strip (the strip under a Repo
    Session's composer otherwise shows until the first message) and Shared right-panel width (on by default; off, each
    Session keeps its own dragged width).
35. Session rows arranges a Session row's pieces (Repo icon, Repo name, Status, Last active, State dot, Title, Branch,
    Pull request, Model, Spacer) on three lines, Top, Middle and Bottom, or under Hidden, by drag or arrow keys, with
    a preview. Title cannot be hidden, and a row holds at most 6 Spacers. Reset rows puts the default back. The
    Sessions list draws rows that way.
36. Display sets Display size: Small (80%), Medium (90%, the default) or Large (100%). Sections run Theme, Themes,
    Community themes, Look, Session view, Fonts, Session rows, Display.
37. Every Appearance choice except Published themes and the Environment theme is kept per browser. A stored value a
    later build cannot read falls back to its default and never stops the page from drawing.

### Language and time

38. Settings › General › Language and time offers System default and eleven languages, each named in its own words:
    English, Deutsch, Español, Français, 日本語, 한국어, Polski, Português (Brasil), Русский, Svenska, 中文（简体）. It starts on
    English and is kept per browser. A pick applies at once in every tab of the browser and sets the page's `lang`.
39. System default takes the first host language a catalog matches (the OS's in the desktop app, the browser's
    elsewhere). A regional tag matches its language; Traditional Chinese tags (`zh-TW`, `zh-Hant`, `zh-HK`, `zh-MO`)
    match none. No match is English. A change of the browser's languages applies without a reload.
40. The catalogs cover two message areas, `language` and `time` (`frontend/src/i18n/en/index.ts`); the hook is used by
    the Language and time section and the desktop app's native strings. The rest of the console is English in every
    language.
41. A message a catalog lacks shows in English. A catalog that fails to load leaves the language it was in (English at
    start). A stored language a later build no longer ships reads as System default. The picked catalog loads before
    the first draw.
42. The ten non-English catalogs are machine translated, each file's `_meta` marked `needsReview`; while one is in use
    the section says so.
43. Time format is System default, 12-hour or 24-hour, per browser, with Reset and a preview of the current time. The
    formatters in `frontend/src/i18n/time.ts` read the host's regional locale and the chosen clock; today they draw the
    preview and the date picker's locale and week start.

### Keybindings

44. The registry (`shared/src/keybindings.ts`) lists every command with its label and its default rules, t3code's
    names in console terms (`thread.*` is `session.*`, `preview.*` is `browser.*`, `threadPanel.toggle` is
    `sessionPanel.toggle`). The default table there is the source; Settings › Keybindings shows it. `script.<action
    id>.run` runs a Repo Action, for an id of up to 24 characters. A command with no default rule stays unassigned
    until it is given a shortcut.
45. A `when` clause uses `!`, `&&`, `||` and parentheses over `terminalFocus`, `terminalOpen`, `previewFocus`,
    `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `settingsPageOpen`, `composerFocus`,
    `turnRunning`, `composerEmpty`, `sessionUnstarted`, `editableFocus`, `isMac`, `isWeb`, `isDesktop`, `true` and
    `false`. A name nothing provides is false. A clause deeper than 64 levels, a key over 64 characters or a clause over
    256 does not parse.
46. A key joins modifiers and a key with `+`: `mod` (Cmd on macOS, Ctrl elsewhere), `cmd`/`meta`, `ctrl`/`control`,
    `alt`/`option`, `shift`; `mod++` is mod and plus, and `space` and `esc` name those keys. A press matches by the
    character typed and, when that is not a plain a to z or 0 to 9, by the key's place.
47. One listener per page takes the rules last first. A rule counts when its key matches, something on the page
    handles its command and its clause holds. The newest handler runs; one that returns false passes the press on, in
    the end to the page. A press in a focused confirmation or while an input method is composing runs nothing. In the
    command palette only `commandPalette.toggle`, `filePicker.toggle`, `projectSearch.toggle` and the Session jumps
    run. The capture field of Settings › Keybindings gets every key while it records.
48. `keybindings.json` in the data folder holds the operator's rules; with no file the defaults are written. At start
    new defaults are added, unless the file has an invalid entry, and a default is skipped when an operator rule already
    uses its key and clause. Invalid entries are ignored and listed in Settings. A file that is not a JSON array leaves
    the defaults in force and is never overwritten. A hand edit applies once saved and every browser hears
    `keybindings.changed`. At most 256 rules are kept, the newest.
49. The last matching rule wins across commands. A command with any rule of its own drops all its defaults, so the
    first rule Settings saves for a command writes the command's other defaults beside it and they stay in force.
50. Settings › Keybindings has one row per rule in force and an Unassigned row for each command with none, every Repo
    Action's command included. Search covers the command, label, shortcut, clause and source. A row captures a
    shortcut from a press (Escape alone cancels) and takes a clause. It notes a conflict when another command has the
    same keys and either clause is empty or `true`, or both clauses are the same. A condition nothing provides says
    "It never holds."; a clause that does not parse blocks Save. Unassign saves the rule with `when: false`. A Custom
    row that stands in for a default has Reset to default; one that does not has Remove. Invalid entries are listed on
    top.
51. Special commands:
    - `session.stop` (Escape) stops the run unless a dialog, menu or picker takes the key.
    - `sidebar.toggle` (mod+B) leaves Ctrl+B to a focused terminal.
    - `session.undo` undoes the lifecycle action whose toast shows, within its 5 seconds.
    - `composer.stash` always claims mod+S.
    - `composer.sendBackground` (mod+Enter or mod+Alt+Enter while the composer of a Session with no turn yet has focus)
      sends the first message and opens New Session in the same Repo while this one runs. On a Session that has run,
      `composer.sendAndNewSession` (mod+Alt+Enter) and `composer.sendAndNextSession` (mod+Enter) send, then open the
      New Session form or the next Session in the inbox.
    - `session.newInRepo` (mod+Shift+N) opens New Session with the open Session's Repo picked; with no Session open, or
      one in no Repo, it opens the form as `session.new` does.
    - `composer.previousWorktree` (mod+Shift+L), in New Session, picks the branch of the newest Session in the picked
      Repo. With none, or when that branch is gone from the Repo, it says so.
    - `composer.workspace` (mod+Shift+X) opens the open `repo` Session's Workspace choice, its Session worktree or the
      Repo folder; moving asks to confirm and waits while the agent works.
    - On the Usage page only, and never while typing: C, T and L pick the Cost, Tokens and Limits views
      (`usage.cost`, `.tokens`, `.limits`); mod+Shift+1 to 4 pick Today, 7, 30 and 90 days (`usage.period.day`,
      `.week`, `.month`, `.quarter`), with mod+Alt+3 and 4 for the longer two on macOS, which keeps Cmd+Shift+3 and 4.
    - `session.previous`, `.next` and `session.jump.1` to `.9` follow the Sessions inbox in order, folded sections left
      out, round the end; the Tab pair and the jumps need the desktop app.
    - `session.recent.next` and `.previous` (unbound) walk the visit history with the Recent-Session switcher.
    - `session.find` opens the find bar over the conversation; `browser.find` and `terminal.find` take mod+F in their
      own focus.
    - `session.copyReference` copies the open pull request's address, else the Session's link;
      `pullRequest.copyNumber` copies `#n`.
    - `view.reopenClosed` reopens the last closed right-panel surface or browser tab, up to 20, kept in memory per
      Session view. `rightPanel.close` closes the active browser tab, else the right panel; a browser keeps mod+W and
      mod+Shift+T, the desktop app hands them to the page.
    - `modelPicker.toggle`, `composer.effort` and `composer.mode` open the composer's settings popover at its search,
      Reasoning or Access row.
52. A button whose action has a shortcut names it in its tip, from its newest rule that is not unassigned, whether or
    not that rule's clause holds at the moment.
53. In the desktop app Cmd+Q or Ctrl+Q holds by default: hold 1.2 seconds, with a "Hold ⌘Q to quit" pill. Settings ›
    General › Confirmations › Quit shortcut picks Hold, Double press (within 500 ms) or Direct, kept in the desktop
    app's `desktop-settings.json`. Quit from the menu always quits at once.
54. In the Sessions inbox, Tab reaches each row and its actions; Up and Down move without opening; Enter opens; Right and
    Left unfold and fold a section from its header; Shift+F10 or the Context Menu key opens the row's menu.

### Archive

55. Settings › Archive (`/settings/archived`) lists every archived Session of every kind, newest archived first, read 100
    at a time and drawn 50 at a time with Show more. Rows sit under their Repo, A to Z, with No Repo last; each shows the
    title, Repo, branch, when it was made and archived (full date on hover) and its folder.
56. Search runs on the daemon over the title, branch, Repo name and Repo folder. While Unarchive or Delete is under
    way on a row, both its buttons wait. A right click or Shift+F10 opens Unarchive, Delete… and Copy title, and Copy
    branch and Copy folder path when the Session has them. With nothing archived the page says how a Session gets
    there. The count reads the rows loaded with a plus (`100+`, then `200+`) until the last page is read.

### About and agent CLIs

57. About names the organization that manages the console when a managed policy sets one, with Get help when it gives
    a link. Clicking the version copies it. The Version row has Check for Updates, left out of a build that cannot
    update, and Update everything sits below it; the desktop app adds a Desktop app section. Open downloads shows
    while an update is available, after an update error or a rollback; the desktop app's downloaded update shows
    Restart. Switching Update track to a track with no build says so and will not confirm; Nightly is disabled when
    the policy keeps the console on Stable. Legal and setup links the privacy policy and Reopen Welcome.
58. Agent CLIs sits under Settings › Accounts. Check for newer agent CLIs (`agent_cli_update_checks`, on by default)
    turns the timed check off, which greys out Update agent CLIs automatically (`agent_cli_auto_update`, off by
    default); the check runs 5 minutes after start, then every 30 minutes. Remove, for a CLI a package manager
    installed, asks first and names the command.

### Welcome

59. A fresh console (no Repo, no Session, Welcome never finished) opens on Welcome once per page load; one in use that
    never saw it stays where it is. It is at `/welcome`; `/setup` leads there. Done is the daemon setting
    `welcome_completed_at`.
60. Welcome has three steps: Sign in to an agent, Bring in your projects, and Start. Step 1 signs in to an agent with
    the Accounts cards and lists the accounts already ready. Step 2 lists the folders Claude Code and Codex worked in,
    newest first, from their own history folders (`CLAUDE_CONFIG_DIR` and `CODEX_HOME`, else `~/.claude` and
    `~/.codex`; the newest 2,000 files per agent), each with its conversations. A git folder with three or more
    conversations in the last 30 days that is not a Repo yet is ticked at first, and Select all and Select none change
    every tick; a folder that is a Repo can be ticked only while it has conversations left to bring in; a gone folder
    is hidden; a folder that is not a git repository can't be ticked. The pick survives a reload.
61. Import makes each ticked folder's repository a Repo and, with Bring in past conversations on, each conversation a
    Session there: the conversation file is copied into an account folder of its agent, so the Session shows it and
    resumes it. The agents' own files are never changed. A conversation already imported is not imported twice. A folder
    or conversation that can't be imported is listed with why (not a git repository, no account of that agent, not found
    in the agent's history). `/import-history` imports chosen conversations alone.
62. Open Sessions or Skip for now marks Welcome done and goes to Sessions.

### Diagnostics

63. Diagnostics has five views: Problems (the default), Log, Traces, Machine and Setup ([diagnostics and
    health](diagnostics-and-health.md)). In Machine, This machine shows the system, cores (with a cgroup cap), load,
    free memory (with a cap), free space on the data disk, and the daemon's pid, memory, heap and uptime. Readings
    says how often the process table is read, how many readings are kept, the last one and its error, and the lock and
    power state; Retry reads them now. Checked X ago and Refresh sit above the page.
64. Open logs folder opens the installed console's logs folder, which holds `daemon.log`, when there is one, else the
    folder of the trace files.
65. In Machine, Resources offers 5, 15, 30 and 60 minute windows, a disk I/O chart and bytes read and written per kind
    of process and per busy process; where the OS gives no I/O per process (macOS) it says so. Child processes show
    each command line with the program, flag names and script names kept and every value as `…`, the tree, and a
    count. Traces shows the trace file's path, file count, size, spans and unread lines; a slow span opens in the list
    above it, and an open span has Copy trace id. OTLP export, in Setup, has Discard beside Save.

### Accounts and Usage

66. Each account row says when its sign-in was last checked. Check all checks every signed-in account in turn, then reads
    usage. Codex and Claude Code rows link Manage usage to the provider's page for the plan.
67. A Claude Code account's Read usage from Anthropic, when off, means the console never asks for that account's
    usage; runs still report theirs. No other agent's account shows the switch. Reset to defaults asks first, then
    clears the name and colour, Custom endpoint, Program, Launch arguments, Check timeout, Custom models and
    Environment with their Keychain secrets; the sign-in and Read usage stay. It is disabled when none is set.
68. An agent card's Name it first… sets the Display name before sign-in. Skip for now, on a waiting sign-in, stops it and
    keeps the account to sign in later.
69. The Usage page (`/usage`) charts Today per local hour stacked by account, from the runs kept 90 days, and longer
    ranges per day (`range=today|7d|30d|90d|all`). By kind of token splits cost into input, output, cache read and cache
    write, with total-only tokens apart, what the cache saved, and tokens no price covers. By model lists each model's
    share, tokens, savings and cost, dearest first, and where its price comes from; a model opens its detail and Set a
    price for this model. Prices (`usage_prices`) and Model aliases (`usage_model_aliases`) set the operator's price per
    million tokens, which wins over the list and costs past usage again.

### Shortcut hints

70. Holding Cmd (macOS) or Ctrl alone for 300 ms shows each jump shortcut on the first nine rows of the Sessions
    inbox, and on the composer's Send what mod+Enter does. Another key, letting go or leaving the window ends it.

### Managed settings

71. On a console with a Managed policy every tab starts with a banner: "Managed by <organization>", then "Its policy
    limits what this console may do." or how many settings it locks, and Get help when the policy gives a link. A
    locked setting shows "Managed by <organization>" and its control is disabled ([mcp-servers](mcp-servers.md) 58 to
    62).

## Settled

- **Browser choices**: Chat, Appearance (but Published and Environment themes), Language, Time format, Diffs options,
  Notifications and the reclaim Dismiss are kept per browser, as t3code keeps client settings. Daemon settings hold
  what changes the daemon's work.
- **Repo scope in the address**: `?repo=<id>`, so Back and Forward step through picks. There is no machine or checkout
  scope: the console runs on one machine.
- **Repo overrides in one table**: one row per Repo and setting in `repo_setting_overrides`; the list of settings a Repo
  can set is code, not data.
- **Own i18n runtime, not `gt-react`**: each message is `<area>.<key>` in a typed English catalog, other languages are
  JSON per area loaded on demand, so a misspelled key fails the type check.
- **What stays English**: agent text, names the operator gave, daemon and CLI errors, log lines, command and key names.
- **Ops Console terms over t3code's names** in the keybinding registry, so a t3code rule reads the same after the rename.
- **Hold ignores a double press**: t3code's code and test do so, whatever its document says.
- **Session navigation follows the Sessions inbox**: the sidebar lists pages, not Sessions.
- **Environment theme applies once** per set, so the operator can still pick another in one browser.
- **Theme editor is a floating window**, so it stays open while the operator moves around to see colours in place.
- **Welcome imports from Claude Code and Codex only**: the two agents whose CLIs keep conversations as files here.

## Not required

- **Themes following the operator across browsers**: export a Custom theme, or publish it with the CLI or the agent.
- **Checking a font is installed**: a missing family falls back with no warning.
- **Right-to-left layout, translated daemon and CLI output, reviewed translations**.
- **Commands with no feature here**: `composer.dictation`, `composer.host`, `composer.cycleHost`, `chat.newLocal`.
- **Live count while paging the Archive**: it reads `100+`.
- **Remote access, paired devices, Scopes and the Device hub**: taken out of the code (ADR 0003). Every route needs only
  the session token.

## Safety

Every Settings action is the operator's own. The agent's only reach here is `read_theme` and `set_theme`, which read and
write theme files in the data folder, run in every Access mode with no Approval and log each `set_theme` to the Action
Log. The daemon fetches from Open VSX only when the operator searches or imports there. Account secrets stay in the
Keychain, and no API answer returns one (ADR 0004).

## Database

- `repo_setting_overrides`: one row per Repo and setting id with its value; see `backend/src/db/schema.ts`.
- Daemon settings are keys of the settings table with a default from the settings registry, among them `browser`,
  `merge_method`, `welcome_completed_at`, `agent_cli_update_checks`, `usage_prices`, `usage_model_aliases`, `privacy`
  and `storage_cleanup`.
- Files in the data folder: `keybindings.json`, `themes/<id>.json` with its background, `theme-defaults.json`.

## API

All routes sit under `/api` behind the session token.

- `GET /settings`, `PATCH /settings` `{ <key>: value }`; `GET /settings/defaults`. `settings.updated { keys }`.
- `GET /settings/repo-overrides` (removed Repos left out). `PUT /repos/:id/settings/:setting_id` `{ value }`.
  `DELETE /repos/:id/settings/:setting_id`, `DELETE /repos/:id/settings`,
  `DELETE /settings/repo-overrides/:setting_id[?repo_id=…]` (repeatable): 204. 400 `validation_failed` for a bad value;
  404 `not_found` for an unknown setting or Repo; 409 `setting_locked` on a `PUT` of a locked setting.
  `repo_settings.updated { repo_ids, setting_ids }`.
- `GET /themes` → `{ defaults: { theme, theme_set_at, appearance, appearance_set_at, set_by_agent }, themes: [...],
  themes_dir }`; a theme's `background` is its image revision (`<size>-<mtime>`). `PUT /themes/defaults`
  `{ theme_id?, theme?, appearance? }`, `DELETE /themes/defaults`. `PUT /themes/:id`, `DELETE /themes/:id` (takes its
  image, and clears the Environment theme if it was this one). `GET|PUT|DELETE /themes/:id/background` (Put body is the
  image). `GET /themes/open-vsx?query=&sort=`, `POST /themes/open-vsx/imports` `{ id }`. Errors: 400 `validation_failed`
  (reserved id, no colours, too large, wrong image type), 404 `not_found` (unknown theme, no background), 502
  `upstream_failed` (Open VSX). `themes.changed {}` on any change by API, CLI or disk.
- `GET /keybindings` → `{ rules, issues, path }`; `POST /keybindings` saves a rule (with `replace`); `POST
  /keybindings/removals` removes one. 409 `invalid_state` when the file is not a JSON array or there is no room for the
  inherited defaults. `keybindings.changed {}`.
- `GET /sessions?archived=true&q=`.
- `GET /welcome` → `{ completed_at, fresh }`; `POST /welcome/complete`; `GET /welcome/past-work`;
  `POST /welcome/import` `{ paths (1 to 200), conversations }` → `{ repos, sessions, skipped: [{ path, reason }] }`;
  `POST /welcome/import-conversations` `{ conversations: [{ agent, id }] }` (up to 500).
- `GET /diagnostics/system`, `GET /diagnostics/trace-file`, `POST /diagnostics/resources/samples`,
  `POST /diagnostics/logs-folder/open`; `POST /background-activity/power-readings`.
- `POST /agent-accounts` `{ display_name? }`; `DELETE /agent-accounts/:id/logins?keep=true` (Skip for now);
  `POST /agent-accounts/checks`; `DELETE /agent-accounts/:id/settings`; `PATCH /agent-accounts/:id` `{ read_usage }`;
  `POST /agent-accounts/usage-reads`, `/:id/usage-reads`; `GET /agent-accounts/usage?range=&account=`.
- `DELETE /updates/agent-clis/:id`: 409 `invalid_state` when not installed, updating, not removable or in use.
- `POST /repos/:repo/pull-requests/:number/merge` `{ method?, expected_head_sha, delete_branch?, remove_agent_credit? }`.

## UI

- **Settings header**: breadcrumb, Search settings, Settings for (on General, Accounts and Sessions), Restore defaults.
  Loading: rows show their control disabled until values arrive. A failed save shows "Not saved:" under the row.
- **Appearance**: the sections in Behavior 36. Every control is from `components/ui`, the colour picker included.
- **Theme editor**: floating over any page, minimizable.
- **Keybindings**: the command list with search, capture, clause field, conflicts and invalid entries.
- **Archive**: grouped rows, empty state, Show more, the row menu.
- **Welcome**: three steps, the import result with skipped folders and why.
- **Desktop**: the quit pill and Settings › General › Confirmations.

## Tests

- `frontend/e2e/settings-infra.spec.ts`, `chat-settings.spec.ts`, `general-preferences.spec.ts`: 1 to 7, 16, 17.
- `backend/test/repo-settings.test.ts`, `frontend/e2e/settings-scopes.spec.ts`: 8 to 12 (13's event is not pinned).
  `backend/test/managed-policy.test.ts`: a locked setting in 8.
- `backend/test/themes.test.ts`, `frontend/e2e/themes-appearance.spec.ts`, `display-size.spec.ts`: 19 to 37.
  `frontend/e2e/theme-css-cards.spec.ts`: 24.
- `frontend/e2e/interface-language-catalogs.spec.ts`, `interface-languages.spec.ts`: 38 to 43.
- `backend/test/keybindings.test.ts`, `desktop/test/quit-hold.test.ts`, `frontend/e2e/keybindings.spec.ts`,
  `session-keys.spec.ts`, `composer-keys.spec.ts`: 44 to 54.
- `frontend/e2e/settings-pages.spec.ts`, `backend/test/session-lifecycle.test.ts`: 55, 56.
- `frontend/e2e/updates.spec.ts`, `desktop-and-updates.spec.ts`, `managed-policy.spec.ts`,
  `backend/test/agent-clis.test.ts`: 57, 58.
- `backend/test/welcome.test.ts`, `frontend/e2e/welcome.spec.ts`, `history-import.spec.ts`: 59 to 62.
- `backend/test/diagnostics.test.ts`, `diagnostics-parts.test.ts`, `frontend/e2e/diagnostics.spec.ts`: 63 to 65.
- `backend/test/background-activity.test.ts`, `frontend/e2e/storage-and-background.spec.ts`: 15.
- `backend/test/pr-host-actions.test.ts`, `frontend/e2e/pr-host-actions.spec.ts`: 18.
- `backend/test/account-depth.test.ts`, `agent-accounts.test.ts`, `usage-breakdown.test.ts`, `account-usage.test.ts`,
  `frontend/e2e/accounts-depth.spec.ts`, `account-settings.spec.ts`, `account-usage.spec.ts`: 66 to 69.

## Rejected

- **Themes in `state.db`, shared by every browser**: the operator wants them per browser; Published themes cover the
  machine-wide case.
- **The Theme editor as a Settings page**: it must stay open while the operator moves around.
- **`[` for the sidebar**: a bare key is lost to every text field.
- **Mixed switch state across Repos**: Every Repo shows how many Repos differ instead.
