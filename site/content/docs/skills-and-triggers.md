# Skills and Triggers

Run a skill from a message, install the console's Skill packs, or write your own. The agent buttons (Triggers) each run the console's own skill, with nothing to set up.

## Triggers

| Button | Runs |
| ------ | ---- |
| Verify with agent | `monitor-log-verify` |
| Fix with agent | `monitor-log-fix` |
| Review PR | `pr-review` |
| Check replies | `pr-reply-check` |
| Address comments | `pr-comments-address` |

A Trigger's run loads only its own skill. Before every run, the console fetches the latest code from origin.

## Run a skill

1. Type `$` in the composer.
2. Pick a skill, then write the task after its name.
3. Send.

The menu lists your skills, installed packs and the Repo's own skills (folders with a `SKILL.md`).

## Install a Skill pack

1. Open Skills › Discover.
2. Pick Ops Console (spec to pull request: `spec`, `ship`, `code-review`, `pr` and more) or Caveman (terse coding methods).
3. Press Install.

Uninstall removes the pack's skills from the menu.

## Write your own

1. Open Skills › Yours and press + New Skill.
2. Name it in lowercase letters, digits and hyphens.
3. Write the Description (when to use it) and the Instructions (in Markdown), then Save.

The agent sees every skill's description and loads the instructions when the work fits.
