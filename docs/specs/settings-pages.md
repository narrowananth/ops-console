# Settings pages: the rest of t3code's rows

**Status:** draft
**Design:** Settings (`design/ops-console-sidebar.html`), with the pages below added to its list

## Problem

Settings covers what the console does day to day, but t3code's Settings has pages and rows the console lacks: a full
Archive, open-source licenses, a first-run Welcome, and depth on About, Diagnostics, Storage, Remote access, Accounts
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

## Settled

- **All kinds in the Archive**: PR Sessions archived from the inbox show there too.
- **Welcome imports from Claude Code and Codex only**: the two agents whose CLIs keep conversations as files here.
- **Welcome done is one daemon setting**, `welcome_completed_at`, not per browser.

## Not required

- **Live count while paging**: the count reads `100+` until the last page is read.
- **Byte progress on CLI installs in Welcome**: the sign-in card shows its usual spinner.
- **Desktop sign-in and phone app steps**: no hosted account, no mobile app.

## Safety

No change. Every action here was already the operator's own.

## API

- `GET /sessions?archived=true&q=` also matches the branch and the Repo's name and folder.
- `GET /third-party-licenses.json`: served beside the web UI.
- `GET /welcome` → `{ completed_at, fresh }`. `POST /welcome/complete` sets `completed_at`.
- `GET /welcome/past-work` → `{ projects: [{ path, name, exists, git, repo_id, conversations, last_active_at, recent }], agents: [{ agent, folder, found }] }`.
- `POST /welcome/import` `{ paths, conversations }` → `{ repos, sessions, skipped: [{ path, reason }] }`.
- Every Welcome route needs the Settings scope.
