# A Trigger runs one skill; the Playbook is retired

Each Trigger that starts work (Verify, Fix, Review PR, Check reply, Address comments) runs one Trigger skill in one agent run. The Trigger skill is the console's own: `monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check` and `pr-comments-address` ship with the console and hold the steps of the work in order. The operator cannot pick another skill for a Trigger or add one to its run, and a Trigger has no settings: Verify and Fix read the Repo's default branch from origin, and a Fix makes no Jira issue. The console keeps the brief, the locks on the run, the closing turn or submit tool that ends it, and the job's writes outside the run's folder: the branch, the push, the pull request and the posts on the Git host ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)). Reply in thread and Session message run no Trigger skill.

The console records no step. A job shows the skill it followed and its transcript, and a failed job starts over: Verify again for a Verification, the failed stage's retry for a Fix. A Playbook the operator made is a Custom Skill, which a Session message can run and no Trigger does.

## Consequences

A Verification costs one agent run plus the closing turn, where the Playbook cost a turn per step that each carried the rules and the console's lines again. A button needs no setup before it runs. A Trigger's method changes only when the console's own skill does; a team's own method runs from a Session message. A team that tracks each Fix in Jira files the issue itself; Jira stays an Integration for Sessions.

The console no longer knows which step a run is on. There are no step rows for a new job and no Retry or Skip from a step; a long run that fails late repeats its earlier work. Step tracking can come back later as its own decision.

A Trigger skill's text is method, not a lock: a run that ignores it still has only the skills on its list, and nothing else in the run stops it ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). The Fix PR description's parts sit in the console's PR turn, so no skill can drop them.

## Considered Options

- **The Playbook**: Rules, ordered steps run one agent turn each, and held Skills. It lost because one turn per step resent the Rules and the console's lines on every step, and three places that each said how the agent works confused operators.
- **The operator picks each Trigger's skill on a Triggers page**: a Custom Skill in place of the console's, up to 8 Helper skills the run may load, a Branch field for Verify and Fix, and a Jira ticket switch for Fix. A team's own method could drive a button. It lost because it put a page of setup between a button and its skill, which the operator did not want, and everyone kept the settings' defaults. A page kept for Branch and the Jira ticket alone lost for the same reason.
- **A Fix makes a Jira issue whenever Jira is connected**: no switch to set. It lost because an operator who connected Jira for Sessions would start getting issues they never asked for.
- **A step-recording tool for Retry and Skip from a step**: the agent records each step through a console tool, and the console retries or skips from the recorded rows. It lost for now: it keeps a per-step mechanism in a design meant to cut tokens, and it adds an agent tool that writes outside the run's folder.
- **A Repo skill that replaces the whole Trigger**: the console must still check the result and do the push and the post, so a Repo skill supplies only the method inside them.
