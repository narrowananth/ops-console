# Project file and Actions

`ops-console.json` at the top of a Repo, checked in like any file, gives the Repo its Actions, Setup and Settle scripts, and how its worktrees are made. A Repo without it works as before.

## The file

```json
{
  "$schema": "https://opsconsole.org/schema/ops-console.json",
  "iconPath": "public/logo.svg",
  "scripts": [
    { "name": "Install", "command": "pnpm install", "icon": "configure", "runOnWorktreeCreate": true },
    { "name": "Dev", "command": "pnpm dev", "previewUrl": "http://localhost:5173", "autoOpenPreview": true, "stopOnSettle": true },
    { "name": "Test", "command": "pnpm test", "icon": "test" }
  ]
}
```

Comments and trailing commas are fine. An editor checks the file against the [schema](/schema/ops-console.json) once it names it in `$schema`. A file that does not parse, or breaks the schema, is ignored whole, and the Repo card shows the first error and where it is.

| Key | What it does |
| --- | ------------ |
| `scripts` | Up to 50 Actions |
| `iconPath` | The Repo's icon, a file inside the Repo |
| `worktreeSparsePatternsPath` | A file of sparse-checkout patterns; new worktrees check out only what they match |
| `worktreeCopy` | Ignored files, such as `.env`, copied from the Repo folder into each new worktree |
| `ignoreRepositories` | Folders to leave out when you import a folder of repositories |

## Actions

An Action is a named command of a Repo: one of the file's `scripts`, or one you keep in the console from the Repo card's Actions dialog. Each has a `name`, a `command` and an `icon` (`play`, `test`, `lint`, `configure`, `build` or `debug`).

Run one from the Session panel's Actions list, from the [Terminals](/docs/terminal/) script menu, or with a shortcut on `script.<id>.run` in Settings › Keybindings. It runs as a Session process in the Session's worktree, as you, with these variables set: `OPS_CONSOLE_PROJECT_ROOT`, `OPS_CONSOLE_WORKTREE_PATH` and `OPS_CONSOLE_SESSION_ID`.

| Flag | Does |
| ---- | ---- |
| `runOnWorktreeCreate` | Makes it the Setup script |
| `async` | With `false`, the Session's first run waits for the Setup script to end. `true` by default |
| `runOnSettle` | Makes it the Settle script |
| `stopOnSettle` | Stops the process when the Session settles |
| `previewUrl` | Adds Open preview, which opens the address in the [Browser panel](/docs/browser/) |
| `autoOpenPreview` | Opens the preview as the Action starts |

## Setup and Settle scripts

The Setup script runs each time the console makes a Session worktree, as for a new Session. The agent is told it started, so it does not start a second dev server. A failed Setup script does not stop the run.

When a Session settles, its `stopOnSettle` processes stop, then the Settle script runs in its worktree. One that fails stays in the Terminals dock.

Pull request Sessions, Verifications and Fixes run no Setup script.

