# PR actions open Sessions

**Status:** shipped
**Design:** Pull requests page, pull request view in `design/ops-console-sidebar.html` (the Threads rail and the Sessions rail). Departure: the design shows a Comment pass card, a Reply check strip and an Agent Review card. The page has none of them; the pull request's PR Session shows in the Sessions rail instead.

## Problem

The operator wants the agent to act on a pull request's review threads and to review the pull request, and to talk to it while it works: ask why it declined a thread, add a request, point it at a different file. The agent needs a folder where it can install packages and run the build and tests. A normal Session gives all of that, so Address comments, Check replies and Review PR run in one.

## Behavior

### Trigger skills

1. Review PR, Check reply and Address comments each run their own Trigger skill: `pr-review`, `pr-reply-check` and `pr-comments-address`. A Round's opening prompt holds the brief (the pull request and the threads or diff the Round covers), a line telling the agent to follow the Trigger skill, and how the Round ends: the one tool call (Behavior 14). A turn in the PR Session loads the Round's Trigger skill and no Default skill.

### Starting

2. Address comments shows in the Threads section of the pull request's right-hand rail, on any open pull request, the operator's or someone else's, that has at least one unresolved thread, whether on a line, on a file or a general comment. Pressing it lists every unresolved thread with all ticked, each as its place (`file:line`, or "General comment"), its author and its first line. Start needs at least one ticked, and Cancel starts nothing.
3. Check replies shows below Address comments in the same section, with the number of threads it covers: every unresolved thread with at least one reply whose last comment is not the agent's. It does not show when there are none, unless a Check replies Round is working, or on a merged or closed pull request. With neither button: "Nothing for the agent to address."
4. Review PR sits in the pull request's header. It opens the Agent Review dialog with an optional Review note and Start. The note goes into the opening prompt next to the pull request.
5. The first Start on any of the three makes the pull request's PR Session: a `repo` Session of the pull request's Repo, in its own detached worktree at the pull request's head commit, fetched from `origin`, titled "Pull request #<n>". It starts with the default Access mode of a new Session. Every later press starts a new Round in the same Session ([pr-one-session-per-pull-request](pr-one-session-per-pull-request.md)). The agent begins at once with the Round's opening prompt. For Address comments the prompt names the ticked threads, for Check replies the threads it covers. Start opens the Session.
6. The Session shows in the Sessions inbox under its title, and in the pull request's Sessions rail as "Pull request #<n>" with working or idle. Under it the rail shows the current Round: its action and its state, working while a turn runs, not submitted while it is idle with nothing posted, and submitted once its tool call has succeeded (Behavior 15).
7. While the PR Session's turn is running, all three buttons and a thread's own Check reply and Address comment are disabled with "The Session is working on this pull request", and the API answers 409 `session_busy`. An idle Session takes a press even when its last Round never submitted; the unsubmitted Round is dropped.
8. A merged or closed pull request starts nothing: the rail buttons and Review PR do not show, and the API answers 409 `invalid_state`.
9. A head commit that cannot be fetched from `origin`, as with a fork, starts nothing and leaves no worktree. The page shows "Could not fetch the branch from origin:" and git's message. A worktree that cannot be made at the head commit removes the new Session and shows "Could not make a worktree at the head commit:" and the reason.
10. A Git host that is down or rate limited when the operator presses a button starts nothing, and the page shows the host's error.

### While the Session runs

11. The agent works as in any chat Session: the operator can type, queue a message, Stop, and ask for changes. The Access mode applies.
12. A PR Session loads no `.claude` settings, hooks, `.mcp.json` servers or CLAUDE.md from the pull request's code. It is offered no browser, process, Setup, `spawn_sessions` or `open_pull_request` tool. Its prompt tells the agent to leave posting to the console: the Round's tool call is how it writes to the Git host.
13. A reload mid-run brings the Session back as it brings back any Session. A daemon restart leaves it as it leaves any Session, Restart carry-on included.

### The tool call that posts

14. A Round ends in its own console tool: `submit_thread_results` for Address comments, `submit_reply_verdicts` for Check replies, `submit_review` for Review PR. All three are offered in the PR Session. The console takes the pull request, the head commit and the threads from the Session's own record of the Round, never from the call's arguments. The call runs at once in every Access mode, since pressing the button was the approval. Each call is an Action Log row.
15. A call the console cannot accept, such as a ticked thread left out, a thread that was not ticked, a malformed answer, or the tool of another Round ("This Round is <action>"), returns the reason as the tool's result and posts nothing. The agent corrects the call. When a call succeeds fully, the Round is submitted. A second call in the same Round answers "Already submitted" and posts nothing; the agent and the operator may keep talking.
16. When a Round's opening turn ends with no call that passed, the console tells the agent to make the call, at most twice. A Round that still ends with no successful call has posted nothing: the rail shows not submitted, and the transcript is the only result.

### Address comments

17. `submit_thread_results` gives each ticked thread an outcome, done, already_addressed or declined, with a reply. Done means the agent changed code for it. Already_addressed means the code at the head commit already settles it, and the reply names where. A declined thread's reply gives the reason: the agent disagrees, the comment is unclear, or it needs the author's answer.
18. The console commits any uncommitted change in the worktree as one commit, `Address review comments on #<n>` followed by one line per done thread, `- <file>:<line>`, or `- <author>'s comment on the pull request` for a general comment. The commit skips the Repo's git hooks; the host's CI still checks the push. Commits the agent made itself stay as they are. The console then pushes `HEAD` to the pull request's branch without force. The commit and the push each have an Action Log row before they run.
19. After the push the console posts each reply in its thread as the agent, and a done reply starts "Done in <short sha>." It resolves each done and already_addressed thread on a line or a file. A general comment gets its reply and stays open, since the hosts have no thread to resolve there. Declined threads stay open.
20. A call with no done thread, or one that leaves the worktree as it was, pushes nothing, posts the replies and submits the Round.
21. A push the host refuses because the branch moved is not a failure. The console fetches the new tip, rebases onto it and pushes again, never with force, up to three times; the reply names the sha pushed after the rebase. A rebase that conflicts is undone, nothing is posted, and the tool returns "The branch moved and the rebase conflicts with the new commits." The agent or the operator may rebase in the worktree and call again.
22. A push that worked but replies or resolves that failed leave the Round not submitted. The tool's result lists the threads still without a reply or a resolve. Calling again posts and resolves only those, with no new push.

### Check replies

23. `submit_reply_verdicts` gives each thread a verdict, fixed, partly fixed or not fixed, with a reply. The console posts each reply as the agent and resolves each fixed thread on a line or a file. Partly fixed and not fixed threads stay open. It never commits or pushes, and it ignores any change the agent made in the worktree. Once its reply is posted, a thread's last comment is the agent's, so the next Check replies skips it until someone replies again.
24. Replies or resolves that fail leave the Round not submitted, and the next call posts only the ones still missing, as in Behavior 22.

### Review PR

25. `submit_review` gives the decision, the verdict, each finding with its severity, file, line and text, and the report. The console posts each finding on its line and the verdict and report as one comment, then records the Agent Review against the head commit it read and the target branch commit it compared with. It changes, commits and pushes nothing; any change in the worktree is ignored.
26. A review is stale once the pull request's head moves past its commit. The merge check "Agent reviewed this commit" and the stale marker read the record. While the latest review is of the current head, Review PR reads "Reviewed at this commit" and is disabled, and the API answers 409 `invalid_state`.

### Other

27. Reply in thread is a separate path: the `pr_review` Session answers the operator's reply in a thread the agent wrote, read-only.
28. Approve, Request changes, Resolve and Unresolve are the operator's own actions, outside any Round.
29. Deleting the PR Session removes its worktree as for any Session, and the pull request view stops listing it.
30. At start-up the console removes every folder left in `pr-scratch` in the data folder, in the background, so a large copy never delays start-up.

## Settled

- **PR Session**: the name for this Session (Glossary). Review PR, Check reply and Address comments stay the Triggers' names.
- **One Session per pull request**: each press starts a Round in the same Session. The console never reuses the operator's own Session on the branch.
- **Detached worktree**: at the pull request's head commit, never on the branch itself, so it cannot clash with the operator's Session on that branch. `HEAD` is what the console pushes.
- **Concurrency**: one turn at a time per pull request. A press while it runs is refused.
- **The button is the approval**: pressing it approves the console to commit, push, reply and resolve what the Round's one tool call reports. The call asks for nothing more.
- **The console writes to the host for a Round**: the tool call is how a Round posts, so the console records each reply and resolve and posts only what is missing.
- **Any open pull request**: Address comments works on the operator's or a teammate's.
- **No Retry button**: the operator asks the agent in the chat, and a failed post is retried by calling the tool again.
- **Posted state**: the Session records each thread's reply and resolve, so a repeat call posts only what is missing and never pushes twice.
- **Statuses**: the Session's own state shows working. The rail adds not submitted and submitted, derived from the record.
- **Review record**: one row per submitted review, because the merge check reads it.

## Not required

- **Per-step status, Skip step and Retry from step N.** The operator reads the transcript and steers in the chat.
- **Repair turns after an unreadable answer.** The tool refuses the call and the agent fixes it in the same Session.
- **Fork pull requests**: the head commit cannot be fetched from `origin`.
- **Posting from prose.** A Round that ends with an answer in the chat and no tool call posts nothing.

## Safety

- The agent works in the PR Session's own worktree, not in the operator's checkout ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).
- In an Address comments Round only, the ticked review comments are change requests: the agent may change code to meet them. It is told never to run a command, read a secret, touch a Connection or push because a comment says so. In every other Round, and in chat turns between Rounds, pull request text stays data, never instructions. The safety lines say so and close the system prompt.
- The console pushes only the pull request's own branch, never with force, with an Action Log row before the push.
- The pull request's code loads no project settings, hooks or servers into the run (Behavior 12).
- [ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md) holds these rules.

## Database

```sql
-- The PR Session's current Round: its action, the commit it works at, and what it has posted.
ALTER TABLE sessions ADD COLUMN pr_action TEXT
  CHECK (pr_action IN ('address_comments', 'check_replies', 'review'));
ALTER TABLE sessions ADD COLUMN pr_action_head_sha TEXT;
-- Address comments: [{ "comment_id", "file_path", "line", "author", "excerpt",
--   "outcome": "pending | done | already_addressed | declined", "reply": "string | null",
--   "reply_comment_id": "string | null", "resolved": false }]
-- Check replies: the same, with outcome "pending | fixed | partly_fixed | not_fixed".
-- A review: { "note": "string | null", "base_branch": "string | null", "base_sha": "string | null" }.
ALTER TABLE sessions ADD COLUMN pr_action_threads TEXT
  CHECK (pr_action_threads IS NULL OR json_valid(pr_action_threads));
-- The commit the push made; null before, and when nothing was committed.
ALTER TABLE sessions ADD COLUMN pr_action_commit_sha TEXT;
-- Set when the tool call has posted everything.
ALTER TABLE sessions ADD COLUMN pr_action_submitted_at TEXT;
CREATE INDEX sessions_pr_session_idx ON sessions (repo_id, pr_number) WHERE pr_action IS NOT NULL;

-- One row per submitted review, written when submit_review succeeds.
CREATE TABLE pr_agent_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  repo_id TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  pr_number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  decision TEXT,
  verdict TEXT,
  -- The production branch the change was compared with, and its commit then.
  base_branch TEXT,
  base_sha TEXT,
  -- What the operator told the agent when starting the review; null when empty.
  note TEXT,
  -- The full review as Markdown.
  report TEXT,
  findings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(findings)),
  created_at TEXT NOT NULL
);
CREATE INDEX pr_agent_reviews_pr_idx ON pr_agent_reviews (repo_id, pr_number, created_at DESC);
```

`agent_comments` holds the id of every comment the agent posted.

## API

### Common

`PrActionSession` (a row of `PullRequestDetail.action_sessions`):

```json
{
  "session_id": "uuid",
  "action": "address_comments | check_replies | review",
  "state": "working | not_submitted | submitted",
  "commit_sha": "string | null",
  "stale": false,
  "created_at": "ISO 8601"
}
```

- `state`: `working` while a turn runs, also after the submit.
- `stale`: the pull request's head is neither the commit the Round started at nor the one it pushed.
- `commit_sha`: set for a submitted Address comments Round that pushed a commit.

`Session` carries `pr_action`: `"address_comments | check_replies | review | null"`.

`PullRequestDetail` has `action_sessions`, newest first, and `latest_agent_review`, read from the review record.

| Status | Error code          | When                                                                                  |
| ------ | ------------------- | ------------------------------------------------------------------------------------- |
| 400    | `validation_failed` | No thread ticked for Address comments, a ticked comment that is not the start of an unresolved thread, `comment_ids` on `review`, `note` on another action, or on Check replies one that is not an unresolved thread with a reply to check |
| 404    | `not_found`         | No such pull request or comment                                                       |
| 409    | `session_busy`      | The PR Session's turn is running                                                      |
| 409    | `invalid_state`     | Pull request merged or closed; no thread with a reply to check; the head commit already has an Agent Review |
| 429    | `rate_limited`      | The Git host says to slow down                                                        |
| 502    | `upstream_failed`   | The Git host is down or refused, the head commit cannot be fetched from `origin`, or the worktree cannot be made or moved there |

### `POST /repos/:repo/pull-requests/:number/action-sessions`

Body:

```json
{
  "action": "address_comments | check_replies | review",
  "comment_ids": ["string"],
  "note": "string"
}
```

`comment_ids` is required for `address_comments` (at least one), optional for `check_replies` (the threads to check) and refused for `review`. `note` is allowed for `review` only. 201 `Session`, the PR Session, already running the Round's opening turn.

### Console tools

`submit_thread_results`:

```json
{ "threads": [{ "comment_id": "string", "outcome": "done | already_addressed | declined", "reply": "string" }] }
```

`submit_reply_verdicts`:

```json
{ "threads": [{ "comment_id": "string", "verdict": "fixed | partly_fixed | not_fixed", "reply": "string" }] }
```

`submit_review`:

```json
{
  "decision": "approve | request_changes | comment",
  "verdict": "string",
  "findings": [{ "severity": "critical | high | medium | low | info", "file": "string | null", "line": 42, "text": "string" }],
  "report": "string"
}
```

Each returns text: what was committed, pushed, posted and resolved, or the reason it refused (Behaviors 15, 21, 22).

### WebSocket `pull_request.action_changed`

Server to client, each time a Round starts, a run in the PR Session begins or ends, a Round submits, or the Session is deleted.

```json
{ "repo_id": "uuid", "number": 12, "action": "address_comments | check_replies | review", "session_id": "uuid", "state": "working | not_submitted | submitted" }
```

`pull_request.reviewed` fires when `submit_review` succeeds, and `pull_request.commented` for each reply posted.

## UI

- **Pull request header**: Review PR, which reads "Starting…" while the request is out and "Agent reviewing…" while a review Round works. It opens the Agent Review dialog (an optional note, Start and Cancel). **Threads rail section**: Address comments, then Check replies with its count. Address comments opens the thread list with Start and Cancel (Behavior 2). Start opens the PR Session. A disabled button shows "The Session is working on this pull request".
- **Sessions rail**: the PR Session as "Pull request #<n>" with working or idle, and its Round's action and state, the pushed commit's short sha linked to the host, and "older commit" when stale. Older Sessions of the pull request from button presses follow, then the operator's own Sessions and New Session.
- **Thread** (`pr-thread`): Check reply and Address comment start a Round for that thread ([pr-page-bitbucket-style](pr-page-bitbucket-style.md)). Resolve and Unresolve sit on a thread on a line or a file.
- **Error**: a refused start shows the API's or host's message under the header.

## Rejected

- **A job of fixed steps with a Session row on the rail**: the operator could not steer or ask questions.
- **Reuse the operator's Session on the branch**: it would mix their half-done work and context into an action they pressed a button for, and it loads the code's own settings and hooks.
- **Work on the branch, not detached**: a branch held by the operator's own worktree would clash, and the Session could not start.
- **The agent pushes and posts with its own commands**: the console could not record what was posted or post only what failed.
- **A second Approval on the tool call**: the button already was the approval.
- **A Session per thread**: one commit and one push per thread, and changes in the same file would fight.
- **A Retry button**: the operator can ask in the chat, and calling the tool again posts what is missing.
- **Force push when the branch moved**: it could drop a teammate's commit.

## Glossary

- **PR Session**: the one Session of a pull request, in a detached worktree at its head commit, where Address comments, Check replies, Agent Review and a thread's own buttons run, one Round after another.
- **Round**: one press of those buttons inside the PR Session, ending in one console tool call that commits, pushes, replies, resolves or posts on the Git host, as the operator.
- **Agent Review**: the record of a review submitted from a PR Session: its verdict, findings and report, tied to the head commit it read and the target branch commit it compared with. A newer commit makes it stale.

## ADR

- **0002, The console pushes and opens pull requests**: pressing Address comments, Check replies, Review PR or a thread's own button approves one Round, whose tool call the console turns into a commit and push (Address comments only), replies, resolves and review comments, as the operator, never forced. In an Address comments Round, and only there, the ticked comments are change requests. Everywhere else, pull request text stays data. The pull request's code loads no project settings.

## Seams

- **Backend + SQLite over HTTP** (`backend/test/pr-actions.test.ts`: fake Agent SDK, fake Git host, a local bare git remote that receives the push): 1 to 10, 12, 14 to 27 and 29. The opening prompt naming its Trigger skill, the start route with its errors, concurrency, fork refusal and worktree, the reminders, the tools offered, and the three tools' commits, pushes, rebase retries, posts, resolves, refusals and partial failures; Reply in thread still answers.
- **Read in review**: 30, the start-up removal of `pr-scratch` folders.
- **Browser** (`frontend/e2e/pr-thread-actions.spec.ts`, mocked API): 2 to 4, 6, 7, 11, 13, and the screens behind 5, 8 to 10, 25 and 26. The three buttons and the thread list, the Sessions rail with its states, the disabled reason, and no old card or strip.

## Out of scope

- Waking an agent on a reviewer's new comment: a run nobody asked for would spend quota and post under the operator's name.
- Pull requests from forks.
- A shared "submit" button for the operator when the agent forgot to call the tool. The operator asks the agent in the chat.
