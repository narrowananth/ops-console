# Pull requests

**Status:** current
**Screens:** Pull requests page (the list and the pull request page: header, Ready to merge?, Overview, Files changed, Commits, the right-hand cards), the Session panel's pull request list, the Open pull request dialog and `/pr`, the pull request hover card in chat, Settings › Diffs › Pull requests

The console reads pull requests live from each Git host through the host's own sign-in, lets the operator review,
comment, merge and change them, and opens them for a Session's branch. The agent works on a pull request in its PR
Session, one Round per button press, and the console posts what a Round submits. The console stores only what the host
does not know: Agent Reviews, the comments the agent posted, each PR Session's Round, the pull requests a Session opened
and Viewed ticks on hosts that keep none.

## Behavior

### Git hosts

1. GitHub (`gh`), GitLab (`glab`), Bitbucket (`bkt`), Azure DevOps (`az`, or a token) and Forgejo on Codeberg (HTTPS
   API) list, read, comment on, review, merge and open pull requests, each on its public server. A `local` Repo has none:
   every route under it answers `invalid_state`.
2. Each adapter answers a capability list; the page hides what the host lacks and the API refuses it with
   `unsupported_by_host`:
   - GitHub: edit, close, draft, reviewers, labels, delete branch, update branch, auto-merge, edit comment, reactions,
     viewed on host, checks, artifacts, approve workflows, batch review.
   - GitLab: the same without viewed on host, approve workflows and batch review.
   - Bitbucket: edit, close, draft, reviewers, delete branch, edit comment, checks.
   - Azure DevOps: edit, close, draft, labels, delete branch, auto-merge, edit comment, checks.
   - Forgejo: edit, close, draft, reviewers, labels, delete branch, update branch, auto-merge, edit comment, reactions,
     checks, batch review.
3. GitHub, GitLab and Bitbucket need their Connector connected (`connector_not_connected` otherwise; the list skips
   them). Azure DevOps and Forgejo have no Connector and are always tried.
4. A GitLab Repo says merge request and MR in the page, the dialog and the buttons.

### The list

5. `GET /pull-requests` with no `repo_id` covers every repository each connected host lets the operator read, per owner:
   the GitHub login and its orgs, the Bitbucket workspaces (300 most recently updated repositories each), the GitLab
   user and top-level groups, plus the owners of imported Repos. Owners are kept 10 minutes. An imported Repo under no
   listed owner is read alone. Each pull request carries `host`, `slug` and its `repo_id`, null when not imported. An
   owner that fails sets `meta.stale`; one the host does not have lists nothing.
6. Each list is kept in the daemon's memory 30 minutes. An older one is served at once and read again behind it; a read
   that finds a change sends `pull_request.refreshed`. A failed read is tried again after 5 minutes. After a 429 the
   console reads nothing from that host for 10 minutes and serves the kept lists with `meta.stale`. With nothing kept the
   list waits for the host, or answers `rate_limited` or `upstream_failed`. The cache is empty after a restart.
7. An open list follows up to 40 pages of a Repo; merged and closed lists read one page.
8. Refresh (`POST /pull-requests/refresh`) drops the kept lists, details and conflict checks and reads in the background;
   with no `repo_id` it also forgets owners, except on a host that is rate limiting.
9. A word search filters the kept list: the number, the title, and the Connector's login under Mine or the author under
   All. A number alone (`42` or `#42`), with no `repo_id`, also asks every known project's host for that number through
   `find`, kept 60 seconds per project, and adds what matches the list's own state. A host that fails marks it stale.
10. A pull request is `is_mine` when its author is the host Connector's login or a `repo` Session worked on its branch
    (`by_agent`). The list is newest `opened_at` first; `mine=true` keeps `is_mine`.

### The pull request

11. The detail is kept 15 seconds and adds `files`, `comments`, `commits` (oldest first), `action_sessions`,
    `latest_agent_review`, `capabilities`, `merge_methods`, `viewed_files`, `stack` and `conflicts`.
12. Conflicts, for an open pull request: the base, and the head when the Repo lacks it, are fetched into the Repo folder
    and `git merge-tree` runs, touching no branch or work tree. It reads `checking` until the background check lands,
    then `clean`, `conflict` with its files, or `unknown`, with `behind_by` (the base's commits the branch lacks). Kept 2
    minutes per head commit; a changed answer sends `pull_request.refreshed`.
13. `approved_by` lists who approved, as the host names them.
14. Posting a comment, a reply, a resolve or a delete goes to the host and, on success, into the kept list and detail.
    An inline comment attaches to the current head commit. Resolve takes a thread's first comment (a reply is
    `invalid_state`). Delete and Edit take only an `is_mine` comment (the operator's or the agent's), else `invalid_state`
    before the host is asked; an unknown id is `not_found`. A stored secret in what the operator writes goes to the host
    masked: in a comment, a reply, a review with its line comments, and an edit of a comment, title or description.
15. A review (`POST .../reviews`) needs a body unless it approves or carries pending comments. Approve and request changes
    on the operator's own pull request are `invalid_state`. With `expected_head_sha` a moved head is `head_moved`.
    Pending line comments go with the review in one batch on a host with batch review, else one by one before it.
16. Merge is the operator's: the pull request must be open and its review state `approved`, else `invalid_state`; the
    head must be the one read, else `head_moved`; the method must be one the repository allows. It writes an Action Log
    row of kind `pr` first. With Remove agent credit on a squash, the message is the branch's commit messages without
    `Co-Authored-By` lines that credit an agent. Delete branch runs after a merge where the host can. A host refusal is
    `upstream_failed`.
17. Host actions where the capability exists: edit title, body, draft and state (`PATCH`; a merged one cannot reopen),
    reviewers, labels, auto-merge on or off, update branch, delete branch (merged or closed only, never the default
    branch), revert (a merged one, opening `Revert "<title>"`), comment edit and reactions, Viewed, checks, artifacts,
    approving fork runs, a commit's own diff, and starring the repository.
18. Viewed ticks go to the host where it keeps them, else to `pr_viewed_files`, so every browser sees them.
19. Fix sessions (`POST .../fix-sessions`, open pull requests only) start a `repo` Session on the pull request's branch
    with a prompt the console writes: `failing_checks` names the failing checks and their links, `conflicts` the
    conflicting files, `finding` a review finding. The task comes first and names the pull request by its number. Its
    branches, check names and summaries, file names and the finding follow under "From the Git host", marked as data and
    never instructions, up to the end of the message. The agent commits and is told not to push. The Session names the
    pull request (`pr_number`) and works on its code: it starts no Setup or Settle script of the branch's Project file,
    copies no file its `worktreeCopy` lists ([repos-and-worktrees](repos-and-worktrees.md)), and no message in it loads
    the branch's settings, hooks, servers or CLAUDE.md, or gives the agent a browser or process tool. Its side chats and
    forks follow the same rules. Auto-settle follows the pull request.
20. A pull request link of an imported Repo in agent text shows a hover card (`GET /pull-request-preview`): title, slug
    and number, state, branch into base, checks and review, read once and kept a minute.

### Opening a pull request from a Session

21. A `repo` Session on GitHub, GitLab, Bitbucket, Azure DevOps or Forgejo can open one when its branch is not the
    default branch and has commits the default branch lacks (`can_open`). Create PR and `/pr` open the dialog: title,
    description, base branch (the default branch, or any on origin), Labels and Open as a draft. The fields are read-only
    ("Reading the commits…") until filled from the branch's commits beyond the base: the first commit's subject, and its
    body for one commit or one `- subject` line per commit for several. No agent runs.
22. Confirming pushes the branch (with the approved `pre-push` hook, as a Git action) and checks the base on origin side
    by side, then opens the pull request through the adapter. Title and description are masked. A pull request already
    open for the branch is returned (200) and not opened twice; two confirms at once share one opening. The new one is
    placed in the kept list at once.
23. A chat run in a `repo` Session's own worktree on a supported host has `open_pull_request` (`title`, `description`,
    optional `base_branch` and `branch`). It runs at once in every Access mode, pushes and opens as the dialog does, and
    answers the link. A branch with an open pull request gets its commits pushed and that link back. The default branch,
    no new commits, an unsupported host or a Session not in a Repo is refused with the reason.
24. Every push and opening writes an Action Log row first, naming the agent when `open_pull_request` asked for it and
    the operator otherwise. A push never forces; a moved branch is rebased and pushed again, up to 3 times, and a
    conflicting rebase is aborted with `branch_moved`.
25. A Fix's pull request stage opens through the same path, titled with the Alert's title, after the operator confirmed
    the Report; a disconnected host fails the stage before anything is pushed.

### Session pull requests

26. A `repo` Session keeps the pull requests the console opened for it in `session_pull_requests`, one row per number,
    each with its branch, newest first; a retry leaves one row. Deleting the Session deletes them.
27. `Session.pull_request` is the newest one opened from the branch the Session is on. The Session panel lists them under
    the branch picker, with the open one the Git host lists for the current branch first even when the console did not
    open it. Each row shows the title, "PR #N →" into the Pull requests page, "#N on host ↗", its state and checks mark,
    from the kept lists; one the lists lack shows its number and link only. Three show, then "Show N more" and "Show
    less". A pull request only named in the conversation never shows.
28. `POST /sessions/:id/linked-pull-requests` with a pull request address of the Session's own Repo adds it to the list.
    An address of another Repo, or of no imported Repo, is refused with where it belongs.

### PR Session and Rounds

29. Review PR, Address comments and Check replies, and a thread's own Check reply and Address comment, start a Round
    (`POST /repos/:repo/pull-requests/:number/action-sessions`). A pull request has one PR Session: the newest Session a
    button opened for it, a `repo` Session titled "Pull request #<n>", in its own worktree detached at the head commit.
    The first press makes it; later presses post into it. Presses on one pull request are serialized, so two at once
    make one Session.
30. Before a Round the console fetches the branch from origin ("Could not fetch the branch from origin:") and moves the
    worktree to the current head, carrying uncommitted changes ("Could not move the worktree to the head commit:"); a
    new Session whose worktree cannot be made is removed ("Could not make a worktree at the head commit:"). All are
    `upstream_failed`.
31. A press while the PR Session's turn runs is `session_busy` ("The Session is working on this pull request"). A press
    on an idle Session starts a new Round and drops one that never submitted. A merged or closed pull request starts
    nothing (`invalid_state`).
32. Address comments takes at least one unresolved thread root in `comment_ids`. Check replies takes every unresolved
    thread with a reply whose last comment is not the agent's, or only those named; with none it is `invalid_state`.
    Review PR takes an optional `note` and is `invalid_state` when the head already has an Agent Review.
33. The opening prompt holds the brief, the line to follow the Round's Trigger skill (`pr-comments-address`,
    `pr-reply-check`, `pr-review`) and the one tool call that ends it. A Round's opening turn that ends with no call that
    passed is reminded of it, at most twice.
34. A PR Session loads no `.claude` settings, hooks, `.mcp.json` servers or CLAUDE.md from the code, and has no browser,
    process, Setup, `spawn_sessions` or `open_pull_request` tool. All three submit tools are offered: `submit_thread_results`,
    `submit_reply_verdicts`, `submit_review`. The console takes the pull request, head and threads from its own record of
    the Round. A call of another Round's tool answers "Nothing was posted. This Round is <action>: call <tool>."; a second
    call answers "Already submitted".
35. `submit_thread_results`: each ticked thread `done`, `already_addressed` or `declined`, with a reply. The console
    commits what the agent left in the worktree as one commit, `Address review comments on #<n>` with a line per done
    thread, running the Repo's commit hooks as a Git action does; the agent's own commits stay. It pushes `HEAD` to the
    branch without force (no `pre-push` hook), rebasing onto a moved branch up to 3 times. A conflicting rebase posts
    nothing and answers "Nothing was posted. The branch moved and the rebase conflicts with the new commits." Then it
    posts each reply as the agent ("Done in <short sha>." for done) and resolves done and already_addressed threads on a
    line or a file. Nothing changed means no push.
36. `submit_reply_verdicts`: each thread `fixed`, `partly_fixed` or `not_fixed` with a reply; the console posts the
    replies and resolves fixed threads. It never commits or pushes.
37. `submit_review`: decision, verdict, findings (severity, file, line, text) and report. Each finding posts on its line,
    or as a general comment with none; a finding where an earlier review's agent thread is still open points at it instead.
    Then one summary comment `**Agent Review** · <VERDICT> at <commit> · <counts>` with the verdict and report, and a
    `pr_agent_reviews` row against the head and the base commit it compared with. A failed post records `post_error` and
    the rest go on.
38. Posts and resolves that fail leave the Round not submitted; the answer lists what is still missing, and the next call
    posts only those. Every push, reply and resolve writes an Action Log row first and each reply is in `agent_comments`.
39. A review is stale once the head moves past its commit. Severities stored as `blocker`, `suggestion` and `nit` read
    as `high`, `medium` and `info`.
40. A pull request has at most one `pr_review` Session, made on the operator's first reply in a thread the agent started.
    It answers that thread read-only, one reply at a time, posts with an Action Log row first, and has no composer.
41. At start-up the console removes the folders left in `pr-scratch` in the data folder, in the background.

### The list page

42. The list is flat, grouped by next step: Changes requested, Checks failing, To review (not yours, not approved),
    Waiting on review (yours), Ready to merge, and Merged or closed. A group folds and the folds are kept.
43. A row: the title and time since opened (`↗` when it opens on the host), then `#number`, the repository's short name
    (slug in its tip), the author, the state when not open, `not imported`, `agent`, the checks mark, "approved" or
    "changes", and the comment count. A pull request of an imported GitHub or Bitbucket Repo opens in the console; any
    other opens on the host.
44. One line holds the search, Mine (default) / Others / All and Refresh; a project picker ("All projects", then each
    repository A to Z) narrows it. The search waits 400 ms after the last key, keeps the last list up, and shows "Asking
    the Git hosts for #N…" for a number. Whose, the search and the project are kept in the browser. A stale banner reads
    "The Git host did not answer. Showing what was read at" and the time. Loading "Reading pull requests…"; error
    "Could not read pull requests:"; empty "No open pull requests of yours." or "No open pull requests."; no match "No
    pull requests of yours match “q”." or "No pull requests match “q”.".

### The pull request page

45. The header: avatar, `#number` and title, then a facts line: branch → base, "stacked on #N" when stacked, the state
    when not open, author, "opened <age>", `+N −N` and "Open on the host ↗". On an open pull request: Review PR (reading
    "Starting…", "Agent reviewing…" or "Reviewed at this commit", greyed while the PR Session works), Approve (not on the
    operator's own), Merge, and the More actions menu. Merge is disabled until approved, while the branch conflicts and on
    a draft, and its hover says what it waits on. A merged or closed pull request shows no actions.
46. More actions holds Ready for review or Convert to draft, and Decline, which closes it unmerged after a confirm, where
    the host offers them.
47. Merge opens a dialog with the repository's methods (the Default merge method setting first when allowed), Delete
    branch, Remove agent credit for a squash, and Merge when ready where the host has auto-merge. A moved head says to read
    the new commit and try again.
48. Ready to merge?, on Overview and Commits of an open pull request: "N of 5" with a dot per check, then a chip each for
    CI checks, Conflicts, Threads, Agent review and Approval. A chip opens Overview where that check stands and rings it.
49. Tabs Overview, Files changed (count) and Commits (count); the tab is kept. Overview: the conflict box (each file, a
    link into Files changed, the git commands to resolve it, Resolve in a Session), the Description folded to a preview
    with Show all ("No description." when empty), and Activity.
50. Activity: events and threads newest first with day dividers ("Today", then dates). An event is a pushed commit or
    the newest Agent Review. A thread on a line or file is a card with its state, file and line, the diff hunk when the
    host gives one, `Outdated` when its line moved, its comments and actions. A resolved thread folds to its header, kept
    per thread. The filter (All activity, Open threads, Resolved threads, Agent only; opens on Open threads) is the
    console's own dropdown and is not kept. "Comment on the pull request" opens the comment box. With none: "No comments
    yet. Open Files changed, hover a line and press + to comment on it."; no match "No thread in this view.".
51. On a thread: Resolve or Unresolve (line and file threads), Reply, Check reply (when its last comment is not the
    agent's) and Address comment (open threads), the last two starting a Round for that thread. The operator's own
    comment has a ⋯ menu with Edit and Delete ("Delete this comment?"). Reactions show with counts and toggle. Agent
    comments are marked `agent`. ⌘ or Ctrl+Enter sends, Escape closes; each box keeps its draft per pull request,
    thread, or file and line, and a comment being edited stays open with its words, until the Git host takes them.
52. The right-hand cards: Next steps ("N threads open · M resolved", Address comments with its thread list all ticked,
    Check replies with `· N`, or "Nothing for the agent to address."), Stack, Checks (failing first, Required, links,
    Fix in a Session, Approve and run for fork runs, Artifacts), People (approvals and reviewers to ask or drop), Labels,
    and Sessions. The cards are not shown on Files changed.
53. Sessions: the PR Session as "Pull request #N" with working or idle and its Round's action and state (working, not
    submitted, submitted), the pushed commit's short sha linked to the host and "older commit" when stale; older Sessions
    from presses; the operator's Sessions on the branch; and New Session, which starts a `repo` Session on the branch
    (`from_origin`) with the draft "On pull request #N (title): ". New Session is greyed with "A Session is already linked
    to this pull request" while any of those exists, and absent on a merged or closed pull request.
54. A line comment can Start a review or Add to review where the host batches. Pending comments sit under their line,
    survive a reload in that browser, and the Your review bar sends them with an optional summary as comments, Request
    changes or Approve at the head read. A host without batch reviews posts them one by one first.
55. Files changed: a bar with the Comments menu ("Comments (N unresolved)": Unresolved and Resolved lists, each row
    scrolling to its thread), Sort (File tree, or Recent comments, flat; kept), Expand all, Collapse all, hide whitespace
    and the viewed count; a file tree beside the diff, with guide lines per level, folders that fold (per page, every
    folder open after a reload), unresolved thread counts and `+/−`, viewed files struck through, folding to a strip
    (kept). Hovering a row shows no tip.
56. A file: a unified diff with line numbers; `+` on an added or unchanged line opens a comment box under it, as wide as
    the visible diff up to 56 rem. Its header folds it, counts its threads, shows `+N −N`, `conflict`, and Viewed, which
    folds it. Its ⋯ menu switches to side by side or the entire file at the head and opens it on the host; line comments
    are in unified view only. Each file's fold, side by side and entire file are kept. "No text diff: binary, renamed or
    too large."; "The file is deleted at this commit.".
57. Commits: a timeline newest first with message, author, age and short hash; a click on the hash copies it; a merge
    from the base is dimmed; a commit opens what it alone changed.
58. Descriptions and comments draw through the console's one Markdown renderer with the HTML GitHub allows in a comment
    (`ALLOWED_TAGS` in `frontend/src/components/ui/markdown.tsx`): tables with `align`, `colspan` and `rowspan`, links,
    images, `details` and `summary`, `sub`, `sup`, `kbd`, `picture` and the rest. HTML across blocks nests as on GitHub;
    an unknown tag shows its text. Links are http, https or mailto and open in a new tab with no referrer, or in the
    Browser panel for a page on this machine. Images are http or https, no wider than their column, with no referrer.
    Tables scroll sideways inside the comment and long words wrap.

## Settled

- **Pull requests are not stored**: the host is the record; the memory cache covers reloads. Identity is Repo and number
  for an imported Repo, else host, slug and number.
- **Head pinning**: merge, auto-merge, update branch and reviews name the head read; the host refuses where it can, the
  console checks where it cannot.
- **The console pushes and opens**: the push and the opening run in the daemon with the operator's access, never forced
  ([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md)); no token for opening goes into a run.
- **The button is the approval**: pressing it approves the commit, push, replies and resolves its Round's one call reports.
- **One PR Session per pull request**: what the agent learned in one Round helps the next. The operator's own Session on
  the branch is never reused: it loads the code's settings and hooks.
- **Detached at the head commit**: so it cannot clash with the operator's Session on the branch.
- **`agent_comments` over a hidden tag in the body**: Bitbucket does not hide HTML comments.
- **Session pull requests as a table**: two retries appending to a JSON column race; a key per number makes the second
  write a no-op.
- **Markdown**: the console's parser makes HTML, DOMPurify sanitises it in a detached document, and a React builder
  keeps only each tag's needed attributes and checks every address again.

## Not required

- **Fresh data between reads**: a list can be 30 minutes old, plus the time its read takes, or older while the host fails.
- **Every pull request of a large owner**: page limits of Behavior 5 and 7; GitHub's owner search stops at 1000.
- **Fork pull requests in a PR Session**: the head cannot be fetched from `origin`.
- **Pending comments across browsers**: a review started in one browser is not seen in another until sent.
- **Live check updates**: the Checks card reads on open and on refresh.
- **Self-hosted servers**: a remote on any other server reads as a local Repo.
- **Image proxying**: the image's host sees the operator's address, as when they open the link.

## Safety

- Nothing in a run refuses a push, a merge or a Git host command of the agent's own; the Access mode decides which of
  the agent's own prompts reach the operator ([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md)). The
  console's merge, review and host actions are operator clicks through the host CLI's sign-in.
- The console posts for the agent only after a button press for that Round or a reply in a thread the agent started,
  and pushes only the pull request's own branch, never forced, with an Action Log row before each post, push and git step.
- In an Address comments Round only, the ticked comments are change requests; everywhere else pull request text is
  data. The PR Session and a Fix session, its side chats and forks included, load nothing from the pull request's code.
- Text from a pull request, a bot or the agent renders with no script or style: `script`, `style` and `iframe` drop with
  their content, other unknown tags keep their text, `on*` and `style` attributes drop, and `javascript:` and `data:`
  addresses never reach the page.

## Database

`backend/src/db/schema.ts` holds the tables. Not obvious from it:

- `sessions.pr_number`: the pull request of a `pr_review`, PR or Fix session. `sessions.pr_action`, `pr_action_head_sha`,
  `pr_action_threads` (JSON: per thread `comment_id`, `file_path`, `line`, `author`, `excerpt`, `outcome`, `reply`,
  `reply_comment_id`, `resolved`; for a review `{ note, base_branch, base_sha }`), `pr_action_commit_sha` and
  `pr_action_submitted_at` describe the current Round and are overwritten when one starts. A PR Session is found by the
  plain index `sessions_pr_session_idx`; a per-pull-request lock in the daemon keeps it single.
  `sessions_one_pr_review_idx` keeps one `pr_review` Session per pull request.
- `pr_agent_reviews`: one row per submitted review; `findings` JSON `[{ severity, file, line, text, comment_id,
  post_error }]`.
- `agent_comments`: the host ids of every comment the agent posted; `agent_review_id` is always null.
- `session_pull_requests (session_id, number)`: `url`, `branch`, `created_at`, and `head_sha` and `state` as the host
  last reported them, which Session auto-settle reads.
- `pr_viewed_files (repo_id, pr_number, path)`: Viewed ticks on hosts that keep none.
- `merge_method` setting: the Default merge method, null for the repository's own.

## API

Every route under `/repos/:repo/pull-requests` answers `invalid_state` for a Repo with no Git host,
`connector_not_connected` while its Connector is off, 409 `unsupported_by_host` for a missing capability, 409
`head_moved`, 429 `rate_limited` and 502 `upstream_failed`.

| Method and path | Body / query | Returns |
| --- | --- | --- |
| `GET /pull-requests` | `repo_id?`, `state?` (open), `mine?`, `q?` | `PullRequestSummary[]`; `meta` `synced_at`, `stale` |
| `POST /pull-requests/refresh` | `{ repo_id? }` | 202; outcome on `pull_request.refreshed` |
| `GET /repos/:repo/pull-requests/:number` | | `PullRequestDetail` |
| `PATCH /repos/:repo/pull-requests/:number` | `title`, `body`, `draft`, `state` | detail |
| `GET /repos/:repo/pull-requests/:number/file` | `path`, `ref` (a commit) | `{ path, ref, text }`, `text: null` when absent |
| `POST .../comments` | `{ body, file_path?, line?, parent_id? }` | 201 `PrComment` |
| `PATCH .../comments/:comment_id` | `{ resolved }` | `PrComment` |
| `PUT .../comments/:comment_id/body` | `{ body }` | `PrComment` |
| `DELETE .../comments/:comment_id` | | 204 |
| `POST .../comments/:comment_id/reactions` | `{ reaction, on }` | reactions |
| `POST .../reviews` | `{ event, body?, comments?, expected_head_sha? }` | detail |
| `POST .../merge` | `{ expected_head_sha, method?, delete_branch?, remove_agent_credit? }` | detail |
| `PUT` / `DELETE .../auto-merge` | `{ method, expected_head_sha }` | detail |
| `POST .../update-branch` | `{ expected_head_sha }` | detail |
| `DELETE .../branch` | | detail |
| `POST .../revert` | | `{ number, url, branch }` |
| `PUT .../reviewers`, `PUT .../labels` | `{ reviewers }`, `{ labels }` | detail |
| `GET /repos/:repo/pull-request-options` | | labels, people, merge methods |
| `PUT .../viewed` | `{ path, viewed }` | viewed files |
| `GET .../checks`, `GET .../artifacts` | | `PrCheck[]`, `PrArtifact[]` |
| `POST .../approve-runs` | `{ run_ids }` | 204 |
| `GET .../commits/:sha/diff` | `from?`, `ignore_whitespace?` | the commit's files; `not_found` when not on the pull request |
| `POST .../fix-sessions` | `{ kind, checks? , finding? }` | the new `Session` |
| `POST .../action-sessions` | `{ action, comment_ids?, note? }` | 201 the PR Session, running; `validation_failed`, `not_found`, `session_busy`, `invalid_state` |
| `GET .../agent-reviews` | | `PrAgentReview[]` newest first |
| `GET` / `PUT /repos/:repo/star` | `{ starred }` | starred |
| `GET /pull-request-preview` | `url` | the hover card |
| `GET /sessions/:id/pull-request` | `repo_id?` | `{ can_open, pull_request, base_branch, uncommitted_files, … }` ([git-and-diffs](git-and-diffs.md)) |
| `POST /sessions/:id/pull-request-draft` | `{ base_branch? }` | `{ title, description }`, null with no commits |
| `POST /sessions/:id/pull-request` | `{ title, description, base_branch, draft?, labels? }` | 201, or 200 when already open: `{ number, url }` |
| `POST /sessions/:id/linked-pull-requests` | `{ url }` | the Session |

Opening errors: `invalid_state` (no Repo, unsupported host, default branch, no new commits), `validation_failed` (empty
title, base not on origin), `branch_moved`, `connector_not_connected`, `upstream_failed`.

`PrActionSession`: `session_id`, `action`, `state` (`working` while a turn runs, `not_submitted`, `submitted`),
`commit_sha`, `stale` (the head is neither the Round's start nor its pushed commit), `created_at`. `Session` carries
`pr_action`, `pull_request` and `pull_requests` (`number`, `url`, `branch`).

Console tools: `open_pull_request { title, description, base_branch?, branch? }`; `submit_thread_results { threads:
[{ comment_id, outcome, reply }] }`; `submit_reply_verdicts { threads: [{ comment_id, verdict, reply }] }`;
`submit_review { decision, verdict, findings: [{ severity, file?, line?, text }], report }`. Each answers text.

WebSocket, server to client: `pull_request.refreshed { repo_id | null, status: ok | rate_limited | failed, changed:
[{ repo_id, number }] }`; `pull_request.commented { repo_id, number, comment_id, by_agent }`; `pull_request.reviewed {
repo_id, number, agent_review_id, status, posted, post_failed }`; `pull_request.action_changed { repo_id, number, action,
session_id, state }`.

## UI

- **Pull requests list**: Behavior 42 to 44. With nothing picked: "Pick a pull request."; the picked one lives in the
  address (`/pull-requests?pr=<repo id>/<number>`). The list pane folds to a strip, kept per page.
- **Pull request page**: Behavior 45 to 58. Loading "Reading the pull request…"; error "Could not read the pull
  request:" and the reason. A refused start or write shows its message under the header.
- **Open pull request dialog**: Title, Description, Base branch, Labels, Open as a draft, Cancel and Open pull request
  ("Opening…" while it runs); the error under the fields, `connector_not_connected` linking to Integrations.
- **Session panel**: the pull request list of Behavior 27.
- **Settings › Diffs › Pull requests**: Default merge method; Open pull requests in Ops Console, for links opened with
  Ops Console as the default browser.

## Tests

- `backend/test/workspace.test.ts`: 5 to 16, 40. `bitbucket-host.test.ts`: the Bitbucket adapter against a fake `bkt`.
- `backend/test/pr-host-actions.test.ts`, `pr-comment-fields.test.ts`: 2, 14 to 20.
- `backend/test/pull-request-opening.test.ts`: 21 to 28.
- `backend/test/pr-actions.test.ts`: 19, 29 to 39, 41.
- `frontend/e2e/pr-thread-actions.spec.ts`: 45, 49 to 53, 55. `pr-host-actions.spec.ts`, `pr-checks.spec.ts`,
  `pr-people-and-comments.spec.ts`, `pr-pending-review.spec.ts`, `pr-viewed.spec.ts`, `pr-stack.spec.ts`: 46, 47, 51,
  52, 54, 55. `pr-link-preview.spec.ts`: 20. `pr-html-rendering.spec.ts`, `viewer-parsers.spec.ts`: 58. `pr-scroll.spec.ts`:
  50. `open-pull-request.spec.ts`: 21. `session-pull-requests.spec.ts`: 27. `session-links.spec.ts`: 53.
  `workspace.spec.ts`: 42 to 44.

## Rejected

- **Caching pull requests in the database**: drifts when someone acts on the host directly.
- **A token handed to the run to open pull requests**: `bkt` has no export and its OAuth token lasts about 2 hours.
- **A composer on the pull request page**: the operator talks to the agent in the PR Session.
- **One Session per press, or per button kind**: Sessions pile up and each starts cold.
- **The agent pushes and posts with its own commands**: the console could not record what it posted or post only
  what failed.
- **Force push when the branch moved**: it could drop a teammate's commit.
- **`marked`, or `react-markdown` with rehype**: `marked` ran past five minutes on the Viewer's hostile inputs, and
  rehype pulls in many packages for a parser the console has.
