# A Trigger runs its own skill

**Status:** shipped
**Design:** departs from `design/ops-console-sidebar.html`: no Triggers page, and the Ops Console pack in Discover lists
its skills in one list.

## Problem

Each agent button already runs one Trigger skill, but the operator had to look after a Triggers page to get there: a
Trigger skill picker, up to 8 Helper skills, a Branch field for Verify and Fix, and a Jira ticket switch for Fix. The
operator wants a button to run its skill and nothing more, with no page to set up. On the Skills page, the Ops Console
pack split its skills into two lists, the pack's and the Trigger skills, which read as two kinds of skill.

## Behavior

### A Trigger runs its own skill

1. Verify, Fix, Review PR, Check reply and Address comments each run the Trigger skill that ships with the console:
   `monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check` and `pr-comments-address`. The operator cannot
   pick another skill for a Trigger.
2. A Trigger's run loads its Trigger skill and, outside a pull request's Round, the Default skills, and no other
   skill. Reply in thread loads only the Default skills. A Session message sees every skill, and `$name` runs the one
   it names.
3. A Verification or a Fix copies its Trigger skill when it starts, and a Fix stage's retry runs that copy. A Round's
   turns, and the operator's messages between Rounds, load the Trigger skill of the Round's button.
4. A button names only what it does ("Verify with agent", "Fix with agent", "Review PR"); it never names a skill.

### Verify and Fix read the production branch

5. Verify's scratch copy and a new Fix branch start from the newest commit of the Repo's default branch on origin, the
   local branch when origin cannot be reached. There is no Branch setting.

### A Fix makes no Jira ticket

6. A Fix runs Branch, Skill and PR. Its branch is `fix/<slug>`. It makes no Jira issue, writes no Jira key into the
   commit or pull request title, and moves no issue to In Review.
7. A Fix stopped at a Ticket stage resumes at Branch.
8. A Jira ticket a Fix made stays in its Alert's history as the Ticket created event.
9. Jira stays an Integration for Sessions. Its config holds the site only.

### Pages

10. There is no Triggers page and no Triggers item in the sidebar. `/triggers` opens the last page, as any unknown
    address does.
11. The Ops Console pack in Discover lists all its skills in one list, by name: the pack's skills and the five Trigger
    skills. Each Trigger skill carries a tag naming the button that runs it. The pack's count includes them.
12. Install and Uninstall add and remove the pack's own skills in the `$` menu. The Trigger skills stay whatever the
    pack's state, and the `$` menu never lists them.
13. A Custom Skill shows no "Used by" and no Trigger it runs on. Deleting or renaming one touches no Trigger.

## Settled

- **No settings**: a Trigger has no skill pick, no Helper skills, no Branch and no Jira ticket setting. It runs the
  console's Trigger skill, loads no Helper skill, reads the default branch and makes no ticket.
- **Migration**: drops the Trigger settings and Helper skill tables, the Branch copies on Reports and Fixes and the
  Fix's Jira columns; a Fix at `ticket` moves to `branch`; the Jira config loses everything but `site`.

## Not required

- **A Helper skill on an older job's retry**: the retry loads only the job's Trigger skill.
- **The Jira key of an older Fix on its retry**: a Fix with a ticket that fails at PR and is retried commits and titles
  without the key, and moves no issue.
- **The Branch of an older Fix on its retry**: a Fix started on another Branch and retried branches from, and opens its
  pull request against, the Repo's default branch.

## Safety

No change.

## Database

```sql
DROP TABLE trigger_helper_skills;
DROP TABLE trigger_settings;
ALTER TABLE reports DROP COLUMN branches;
-- fixes: drop jira_key, jira_url, ticket_skipped, branches, jira_ticket; stage defaults to 'branch'.
UPDATE fixes SET stage = 'branch' WHERE stage = 'ticket';
UPDATE connectors SET config = json_remove(config, '$.project_key', '$.issue_types', '$.in_review_status', '$.create_tickets')
  WHERE id = 'jira';
```

## API

### `GET /triggers`, `PATCH /triggers/:trigger`

Answer 404.

### `GET /skill-packs`

`trigger_skills` lists the Trigger skills shown under Ops Console, each with the Trigger that runs it; it is empty on
every other pack.

### `Fix`

No `jira_key`, `jira_url` or `ticket_skipped`. `stage` is `branch`, `steps` or `pr`.

### WebSocket `fix.advanced`

`{ fix_id, alert_id, stage, status, pr_number }`, with no `jira_key`.

## UI

- Sidebar: no Triggers item.
- Alert: the Fix path is Branch, Skill, PR. The Review footer says the Fix makes a branch, runs the Fix Trigger skill,
  pushes and opens a pull request.
- Skills, Discover: one list per pack; the Uninstall dialog names no Trigger.
- Skills, Yours: the list and the editor name no Trigger.

## Rejected

- **Keep the page for Branch and Jira ticket only**: the operator wants no setup between a button and its skill.
- **Fix makes a ticket whenever Jira is connected**: an operator with Jira connected and the switch off would start
  getting tickets they never asked for.

## Glossary

- **Trigger**: no Triggers page; each runs its own Trigger skill.
- **Trigger skill**: the console's own, never a Custom Skill.
- **Helper skill**: retired.
- **Ticket**: retired; a Fix makes none.
- **Fix**: Branch, Skill and PR.

## ADR

- **0010 A Trigger runs one skill**: rewritten in place: the Trigger skill is the console's own, and the operator's pick
  joins Considered Options.
