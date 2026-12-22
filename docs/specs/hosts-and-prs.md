# Git hosts and pull request actions

**Status:** shipped
**Design:** Pull requests page and the PR view in `design/ops-console-sidebar.html`; Settings in `design/ops-console.html`. Departs from the design with a Git hosts tab in Settings, a More actions menu, Checks, Stack, Labels and Artifacts cards in the PR view's sidebar, and filters and Saved views above the Pull requests list, none of which the design has.

## Problem

The operator reviews and lands pull requests from the console, but could only read, comment, resolve, review and merge with the host's default method. Editing the title, asking for reviewers, labels, closing, auto-merge, reverts, reactions and Viewed ticks all meant going to the host's page. Checks showed as one roll-up with no link. GitLab merge requests could not be opened, Azure DevOps and Forgejo Repos read as local, and so did any Repo on a self-hosted GitHub Enterprise or GitLab. Each host had one sign-in, the CLI's, so a second account or a pasted token was impossible.

## Behavior

### Git host accounts

1. Settings › Git hosts lists the Git host accounts: host, server, who it signs in as, its state and how many Repos use it. An empty list says pull requests use the host CLI's own sign-in.
2. Add account takes a host (GitHub, GitLab, Azure DevOps, Forgejo), a server (`github.com` or a self-hosted one such as `git.example.com`) and either a pasted token or the CLI sign-in. Bitbucket is not offered: it signs in through `bkt` alone.
3. A pasted token is checked against the server first. A refused token keeps nothing and says why. An accepted one is kept in the Keychain as `git-host-token:<id>` and never sent back to the browser (ADR 0004, ADR 0005).
4. A CLI sign-in (`gh`, `glab`, `az`) starts the CLI's browser sign-in and shows the page and one-time code it printed. The account reads `signing_in` until the CLI finishes, then `ok` with its login. Forgejo has no CLI and takes a token only.
5. Each account can be checked, signed in again, given a new token, or removed after a confirm. Removing one puts its Repos back on the CLI's own sign-in.
6. Each Repo picks an account for its host and server, or none. A Repo that names an account reads and writes its pull requests through it. A failed account shows its reason on the row; the Repo's pull request reads fail with that reason until it is fixed.
7. A remote on a server the operator added an account for reads as that host, with the server kept on the Repo. Without an account a self-hosted remote stays a local Repo.
8. A run in a Repo with a token account gets that token in the variables `gh` and `glab` read, so the agent works as the same account the PR pages use. The account wins over the GitHub Connector's token.
9. Every account change emits `git_host_account.changed` so other browsers update.

### Hosts

10. GitHub, GitLab, Bitbucket, Azure DevOps (through `az`) and Forgejo, Gitea and Codeberg (over HTTPS) list, read, comment on, review and merge pull requests. Each adapter answers a capability list; an action the host lacks is hidden in the UI and refused by the API with `unsupported_by_host`.
11. A GitLab Repo says merge request: the Session card, the Open form and the PR view read Merge request, MR, Create MR and Review MR.

### Pull request actions

12. The PR view's More actions menu offers, where the host has them: Edit title and description, Mark ready or Convert to draft, Close or Reopen, Delete branch, Update branch, Merge when ready (auto-merge) or Turn off auto-merge, Open revert pull request, and Star the Repo. Each destructive one asks first.
13. Merge opens a dialog with the host's merge methods (merge, squash, rebase), Delete branch, and for a squash Remove agent credit, which drops agents' `Co-Authored-By` lines from the message.
14. Merge, auto-merge and Update branch send the head commit the operator read. A pull request pushed to since is refused with `head_moved` and nothing changes; the view reloads the new head.
15. The merge check counts the base's commits the branch lacks; Ready to merge? names them and points at Update branch.
16. The People card asks for and drops reviewers; the Labels card adds and removes labels. Both pick from what the Repo offers or take a typed name.
17. A comment of the operator's has Edit beside Delete. Reactions show under each comment with counts and toggle.
18. Changes on a commit opens what that commit alone changed.
19. Viewed ticks go to the host where it keeps them, else to the console, so every browser shows the same files viewed. A refused tick goes back and says why.
20. A line comment can Start a review or Add to review instead of posting alone, where the host takes a batch. Pending comments sit under their line, survive a reload in that browser, and go to the host in one review with the summary: comment, approve or request changes, at the head read. A host without batch reviews offers Add comment alone.

### Checks, conflicts and fixes

21. The Checks card lists every check on the head commit, failing first, each with its state, link and Required where the base requires it.
22. Fix in a Session on a failing check, or on all of them, opens a Repo Session on the pull request's branch and tells the agent which checks fail, their links and whether they are required. Resolve in a Session on the conflict banner does the same with the conflicting files; Fix finding does it with a review finding. The agent commits and leaves pushing to the operator.
23. CI runs from a fork waiting for a maintainer show Approve and run. CI artifacts list under the checks with size and expiry.

### Stack, list, links

24. A Stack card lists stacked pull requests top first and opens each; the header names the one this is stacked on.
25. The Pull requests list filters by checks, author, label, review, draft and base, and groups by next step, repository or none. A Saved view keeps the whole set, Whose included (mine, others, all), and puts it back when picked. Saved views live in the console, so every browser sees them.
26. The Open pull request form takes Labels and Open as a draft.
27. A Session in a Repo gets Link pull request: paste the address of one of that Repo's pull requests and it joins the Session's list. An address of another Repo is refused with where to link it instead.
28. A link in agent text that names a pull request of an imported Repo shows a hover card: title, slug and number, state, branch into base, checks and review. It reads the host once when the card first opens, kept a minute; other links stay plain.

### What must not regress

29. A Repo with no account keeps using the host CLI's sign-in exactly as before.
30. Opening a pull request from a Session or a Fix (`console-opens-pull-request`) is unchanged apart from draft and labels.

## Settled

- **Pasted tokens**: the third exception to ADR 0005, kept in the Keychain like New Relic's key.
- **Account per Repo, not per Session**: a Repo's pull requests are read and written as one account.
- **Capabilities**: per host, from the adapter; the UI shows only what the host offers.
- **Head pinning**: merge, auto-merge and Update branch name the head read; the host refuses a moved head where it can, the console checks it where it cannot.
- **Viewed ticks**: on the host where kept (`viewed_on_host`), else a console row per file.
- **Pending review**: kept per browser and pull request until sent; nothing reaches the host before Submit.
- **Fix sessions**: the console writes the prompt; the agent does not push.

## Not required

- **Pending comments across browsers**: a review started in one browser is not seen in another until submitted.
- **Live check updates**: the Checks card reads on open and on the PR view's refresh.
- **Bitbucket accounts**: Bitbucket keeps `bkt`'s sign-in.

## Safety

The agent gains no new tool. A run in a Repo with a token account acts as that account through `gh` and `glab`. Every write in this change is an operator click, written as the account the Repo names. Fix sessions commit only; pushing stays with the operator or `open_pull_request` (ADR 0002). Tokens never reach the browser.

## Database

```sql
CREATE TABLE git_host_accounts (
  id text PRIMARY KEY NOT NULL,
  host text NOT NULL,
  server text NOT NULL,        -- hostname, e.g. github.com or git.example.com
  login text,                  -- null until the first check
  auth text NOT NULL,          -- cli | token; a token lives in the Keychain as git-host-token:<id>
  status text NOT NULL,        -- ok | signing_in | failed
  error text,                  -- why the last check failed
  created_at text NOT NULL
);
ALTER TABLE repos ADD host_server text;  -- self-hosted server the remote is on
ALTER TABLE repos ADD host_account_id text REFERENCES git_host_accounts(id) ON DELETE SET NULL;
CREATE TABLE pr_viewed_files (
  repo_id text NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  pr_number integer NOT NULL,
  path text NOT NULL,
  viewed_at text NOT NULL,
  PRIMARY KEY (repo_id, pr_number, path)
);
CREATE TABLE pr_saved_views (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  filters text NOT NULL,       -- JSON of the list's filters
  created_at text NOT NULL
);
```

Existing Repos keep `host_account_id` null and use the CLI sign-in.

## API

### Common

`:repo` is a Repo id, `:number` the pull request's number. Writes the host lacks answer 409 `unsupported_by_host`; a moved head 409 `head_moved`. Reviews also send `expected_head_sha`.

### Git host accounts

- `GET /git-host-accounts`, `POST /git-host-accounts` (`host`, `server`, `auth`, `token` for a token account), `POST /git-host-accounts/:id/check`, `POST /git-host-accounts/:id/sign-in` (answers `code` and `url`), `PUT /git-host-accounts/:id/token`, `DELETE /git-host-accounts/:id`.
- A Repo's `host_account_id` is set through the Repo update.

### Pull request actions

- `PATCH /repos/:repo/pull-requests/:number`: `title`, `body`, `draft`, `state` (`open` | `closed`).
- `PUT .../reviewers`, `PUT .../labels`; `GET /repos/:repo/pull-request-options` answers labels, people and merge methods.
- `POST .../merge`: `expected_head_sha`, `method`, `delete_branch`, `remove_agent_credit`.
- `PUT .../auto-merge` (`method`, `expected_head_sha`), `DELETE .../auto-merge`, `POST .../update-branch` (`expected_head_sha`), `DELETE .../branch`, `POST .../revert` (answers the new pull request's number, link and branch).
- `PUT .../comments/:comment_id/body`, `POST .../comments/:comment_id/reactions` (`reaction`, `on`).
- `PUT .../viewed` (`path`, `viewed`).
- `POST .../reviews` gains `comments`: the pending line comments, each `body`, `file_path`, `line`.
- `GET .../checks`, `GET .../artifacts`, `POST .../approve-runs` (`run_ids`), `GET .../commits/:sha/diff`.
- `POST .../fix-sessions`: `kind` (`failing_checks` | `conflicts` | `finding`), `checks` or `finding`; answers the new Session.
- `GET` and `PUT /repos/:repo/star` (`starred`).
- `GET`, `POST /pull-request-views` (`name`, `filters`), `DELETE /pull-request-views/:id`.
- `GET /pull-request-preview?url=`, `POST /sessions/:id/linked-pull-requests` (`url`).

### WebSocket `git_host_account.changed`

Server to client: `{ account | null, id }` when an account is added, checked, signed in or removed.

## UI

- Settings › Git hosts: account list, Add account dialog (token or CLI sign-in with page and code), per-account Check, Sign in again, New token, Remove; per-Repo account picker.
- PR view: More actions menu, Merge dialog, People, Labels, Checks, Artifacts and Stack cards, comment Edit and reactions, pending review bar, Viewed ticks, Changes on a commit.
- Pull requests list: filter bar, Group by, Saved views.
- Session panel: Link pull request; Open form gains Labels and Open as a draft.
- Chat: pull request hover card.

## Glossary

- **Git host**: now GitHub, GitLab, Bitbucket, Azure DevOps or Forgejo, self-hosted servers included.
- **Git host account**: one sign-in on one Git host server, pasted token or CLI sign-in, picked per Repo.
- **Saved view**: a named set of the Pull requests list's filters.

## ADR

- **ADR 0005**: pasted Git host tokens join the exceptions to "Claude Code is the integration layer"; the CLI-only design moves to Considered Options.

## Seams

- **Adapters against a fake host** (backend unit): 7, 10, 14, 19, 20.
- **Git host accounts service with a fake Keychain** (backend + SQLite): 1–6, 8, 9, 29.
- **PR host actions service** (backend + SQLite): 12–18, 21–23, 25, 27.
- **Browser, fake host fixture** (Playwright `git-hosts`, `pr-host-actions`, `pr-checks`, `pr-people-and-comments`, `pr-pending-review`, `pr-viewed`, `pr-stack`, `pr-list-views`, `pr-link-preview`, `open-pull-request`, `session-pull-requests`): 1–6, 11–28, 30.

## Out of scope

- Issues and issue trackers: their own slice.
- GitCafe, Cursor Origin and TanStack Source forges; PR watch; PR routing across machines.
- Azure DevOps rebase merge and merge types forbidden by branch policy.
