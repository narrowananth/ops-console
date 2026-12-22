# Issues

**Status:** shipped
**Design:** none. The Issues page is a list page like Pull requests in `design/ops-console-sidebar.html`: the list on
the left, the picked issue on the right. Settings › Issue trackers sits in the Code group.

## Problem

A Repo's Issue tracker was a link: Open issues sent the operator to the tracker's site. To read an issue, file one or
start work on one, they left the console, and a Session knew nothing about the issue it was for. Jira and Shortcut were
reachable only by the agent, through their Connectors' MCP servers. t3code reads and writes issues on GitHub, GitLab,
Azure Boards, Forgejo, Jira and Linear, files them from templates and links them to threads (`IssuesPage.tsx`,
`IssueDetailPanel.tsx`, `IssueThreadLinks.tsx`, `S/issue/IssueService.ts`); the operator asked for Shortcut as well.

## Behavior

Trackers and sign-in

1. The Issues page reads and writes the Repo's Issue tracker when it is GitHub, GitLab, Azure Boards, Forgejo, Jira,
   Linear or Shortcut. Bitbucket's issues and any other address still open on the web only.
2. A tracker's place comes from the Repo's Issue tracker address: the account (host, organization or workspace) its
   sign-in is kept under, and the scope that narrows it to the Repo (`owner/name`, a GitLab project, an Azure project,
   a Jira project key, a Linear team key, or nothing for the whole account).
3. GitHub and GitLab are read as the operator through `gh` and `glab`, on the host the address names.
4. Azure Boards, Forgejo, Jira, Linear and Shortcut take a token the operator pastes into Settings › Issue trackers,
   one per tracker account. Jira Cloud also takes the Atlassian email; a Jira token with no email is a Data Center
   personal access token. The pane lists kept accounts and removes one. The token goes to the Keychain as
   `issue-tracker:<kind>:<account>` and never comes back to the browser.
5. With no token kept, Jira and Shortcut use their Connector's hosted MCP server on the console's own Daemon sign-in,
   refreshed once when the server refuses it, or the sign-in Claude Code holds for it.
6. A tracker with no sign-in the console can use answers `tracker_not_signed_in`; the page says how to sign in and links
   to Settings › Issue trackers, or Integrations for GitHub and GitLab.

The page

7. The sidebar's Issues entry, Mod+Shift+Y and the palette's Open issues open the page. The Repo, the issue and New
   issue live in the address; the page remembers the last Repo.
8. The list shows the Repo's issues, a page at a time, with Open, Closed and All, a search, a label filter and Mine. A
   search written as a reference (`#12`, `OPS-7`, `sc-3`) reads that one issue.
9. An issue opens with its text and comments, oldest first, and the Sessions linked to it. The operator edits the title,
   text, labels and assignees, closes or reopens it and adds a comment.
10. New issue lists the Repo's issue templates (`.github/ISSUE_TEMPLATE`, `.gitlab/issue_templates`,
    `.gitea`/`.forgejo` folders, or a single `.github/ISSUE_TEMPLATE.md`) and fills title, text and labels from the
    pick. Filing opens the new issue.
11. Each write (create, edit, comment) makes an Action Log row of kind Ticket before it runs, closed with how it went.

Sessions

12. Start a Session on an issue makes a Session in the Repo on a new branch named from the key and title
    (`ops-7-fix-the-total`, `issue-12-…` for a number), titles it with the reference and title, links it to the issue
    and sends a first message with the reference, title, address and text.
13. The Session panel lists the Session's issues, links another by key (read from the tracker first, so a mistyped key
    is refused) and unlinks one. It shows only where the Repo's tracker is one the page reads.
14. A pull request the console drafts for a Session ends with a closing line for each linked issue, in the tracker's
    form: `Closes #12` on GitHub, GitLab and Forgejo, `Fixes AB#12` on Azure Boards, a `[sc-3]` link on Shortcut, and
    the key with its address on Jira and Linear.
15. A pull request shows a chip for each issue its title, text and branch name refer to; a chip opens the issue on the
    Issues page.
16. Typing a Jira or Linear key (`ENG-7`) or a Shortcut story (`sc-12`) in the palette offers Open issue. The daemon
    tries the Repos whose tracker names that project or team first, then up to five that name none, and opens the
    first that has it.

## Settled

- Tokens are an exception to ADR 0005, as the decision on Git host tokens allows: [ADR 0005](../adr/0005-claude-code-is-the-integration-layer.md).
- Jira and Shortcut prefer a kept token over the Connector, so a token the operator gave for the Issues page wins.

## Not required

- Issues across every Repo at once; the page shows one Repo's tracker.
- Bitbucket issues on the page: they still open on the web.

## Safety

Tokens live in the Keychain and are masked everywhere ([ADR 0004](../adr/0004-secrets-in-keychain.md)). A token goes
only to the base address of its tracker account and is never logged. Writes act as the operator and are recorded in
the Action Log.

## Database

`issue_tracker_accounts (kind, account, email, created_at)`: one row per kept token; the token itself is in the
Keychain. `session_issues (session_id, repo_id, key, tracker, url, title, created_at)`: a Session's linked issues,
removed with the Session or Repo.

## API

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `tracker_not_signed_in` | no sign-in, or the tracker refused it |
| 409 | `invalid_state` | the Repo's tracker is not one the page reads |
| 404 | `not_found` | no such issue, project or account |
| 429 | `rate_limited` | the tracker is rate limiting the console |
| 502 | `upstream_failed` | the tracker failed, with its own words |

- `GET /repos/:repo/issues?state&q&label&mine&cursor`: `{ data: Issue[], meta: { next_cursor, tracker } }`.
- `POST /repos/:repo/issues`: `NewIssue`, 201 with the issue.
- `GET /repos/:repo/issues/:key`: `IssueDetail`. `PATCH` with `IssueChange`. `POST …/comments` with `{ body }`.
- `POST /repos/:repo/issues/:key/sessions`: `{ prompt?, workspace_mode? }`, 201 with the Session.
- `GET /repos/:repo/issue-labels`, `GET /repos/:repo/issue-templates`.
- `GET /issues/lookup?ref=`: `{ repo_id, issue }`.
- `GET|POST /sessions/:id/issues`, `DELETE /sessions/:id/issues/:repo/:key`.
- `GET|PUT /issue-tracker-accounts`, `DELETE /issue-tracker-accounts/:kind/:account`.

## UI

As in Behavior: the Issues page, Settings › Issue trackers, the Session panel's Issues section, pull request chips, the
palette's Open issue and Open issues on the tracker. Keybinding `issues.open`, Mod+Shift+Y, when `!terminalFocus`.

## Rejected

- **Every tracker through its MCP server, with no tokens**: Linear, Azure Boards and Forgejo have no server the console
  can sign in to on its own, and a model turn per list costs tokens.

## Glossary

- **Issue tracker**: where a Repo's issues live.
- **Tracker account**: a tracker host, organization or workspace the console keeps a token for.
- **Linked issue**: an issue tied to a Session, by starting from it or linking it in the Session panel.

## ADR

[ADR 0005](../adr/0005-claude-code-is-the-integration-layer.md) names issue tracker tokens as an exception.

## Seams

- **Backend + SQLite** (`backend/test/issues.test.ts`, `backend/test/issue-tracker-clients.test.ts`): 1–6, 8, 9, 10,
  11, 12, 13, 14, 16.
- **Browser** (`frontend/e2e/issues.spec.ts`): 6, 7, 8, 9, 10, 12, 13, 15, 16.

## Out of scope

- PR and issue link hover cards in chat: the chat slice.
