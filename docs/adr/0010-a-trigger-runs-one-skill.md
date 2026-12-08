# A Trigger runs one skill; the Playbook is retired

Each Trigger that starts work (Verify, Fix, Review PR, Check reply, Address comments) runs one Trigger skill in one agent run. The skill holds the steps of the work in order: `monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check` and `pr-comments-address` ship with the console and carry the steps of the built-in Playbooks they replace, and the operator may pick a Custom Skill for a Trigger instead. The console keeps the brief, the locks on the run, the closing turn or submit tool that ends it, and the job's writes outside the run's folder: the Ticket, the branch, the push, the pull request and the posts on the Git host ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)). Reply in thread and Session message run no Trigger skill.

The console records no step. A job shows the skill it followed and its transcript, and a failed job starts over: Verify again for a Verification, the failed stage's retry for a Fix. Each Playbook the operator made became a Custom Skill, and its branches, Jira ticket setting and held Skills moved to the Trigger.

## Consequences

A Verification costs one agent run plus the closing turn, where the Playbook cost a turn per step that each carried the rules and the console's lines again. The operator changes how a Trigger works by editing one skill, and a team's own method can drive a Trigger.

The console no longer knows which step a run is on. There are no step rows for a new job and no Retry or Skip from a step; a long run that fails late repeats its earlier work. Step tracking can come back later as its own decision.

A Trigger skill's text is method, not a lock: a run that ignores it still has only the skills on its list, and nothing else in the run stops it ([ADR 0006](0006-agent-runs-are-not-sandboxed.md)). The Fix PR description's parts sit in the console's PR turn, so a Custom Skill on the Fix Trigger cannot drop them.

## Considered Options

- **The Playbook**: Rules, ordered steps run one agent turn each, and held Skills. It lost because one turn per step resent the Rules and the console's lines on every step, three places that each said how the agent works confused operators, and a team's skill could not be handed to a Trigger.
- **A step-recording tool for Retry and Skip from a step**: the agent records each step through a console tool, and the console retries or skips from the recorded rows. It lost for now: it keeps a per-step mechanism in a design meant to cut tokens, and it adds an agent tool that writes outside the run's folder.
- **A Repo skill that replaces the whole Trigger**: the console must still check the result and do the push, the post and the Ticket, so a Repo skill supplies only the method inside them.
