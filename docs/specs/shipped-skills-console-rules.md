# The console's own skills follow the console's rules

**Status:** shipped
**Design:** none. No screen changes; skill text only.

## Problem

Three skills the console ships tell the agent to run `git fetch origin` (`code-review`, `refactor`, `ship`), while every
run is told never to fetch, pull or push: the sandbox has no git keys and the console fetches origin before each run. The
agent gets two orders, and a fetch it tries fails for lack of keys. `refactor` tells it to
`git stash` a step, and every Session worktree shares one stash stack, so a later pop can bring back another Session's
work. `ship` calls its sibling skills by bare name, which in a run can reach the Repo's own skill or a Bundled skill of
that name instead of the pack's. Other lines ask for things a run cannot do: an operator answer in a job, a tool-call cost
the agent cannot see, a skill the pack does not ship. The operator wants every shipped skill to work inside a console run.

## Behavior

1. No skill the console ships (the Ops Console pack, the Caveman pack and the Default skills) tells the agent to run
   `git fetch`, `git pull`, `git push`, `gh pr create` or a merge. Where a skill compares with the production branch, it
   says the console fetched origin before the run and to compare with `origin/<production branch>`, never the local
   branch of that name.
2. No shipped skill tells the agent to use `git stash`. `refactor` undoes a step with `git restore` on its files, or with a
   work-in-progress commit it resets later.
3. A shipped skill that calls a sibling skill of its pack reaches that sibling, never a Project skill, a User skill or a
   Bundled skill of the same name. In a run the sibling's name is its plugin name, `ops-console-skills:<name>`.
4. `ship`'s run-it step names the console's tools: in a chat it starts the server with the console's process tool and
   looks at the page with the console's browser tools. Where those tools are missing (a job, a pull request action, a
   read-only run), it runs the tests and the changed command and marks its Verified line `unit only`.
5. `code-review` asks where the spec is only in a chat. In a job or a pull request action it skips the Spec axis and says
   no spec was found.
6. `grilling` and `spec` say in their descriptions that they need the operator to answer and belong in a chat.
   `grilling`'s description is in the third person.
7. `spec` names the Default `diagrams` skill as the fallback for `diagram-design`, and with no Repo (an Anonymous Session)
   it writes the spec to the Session's output folder and says so.
8. `retro` asks for the calls that returned the most output, and for the cost on the Agent runs page when the operator
   shares it.
9. The Ops Console pack uses the console's own words: operator, not user; production branch, not default branch.
10. The Caveman pack's `caveman-commit` and `caveman-review` load only when named: their descriptions drop the generic
    triggers ("commit message", "/commit", "review this PR", "review the diff") they share with `commit-message` and
    `code-review`. `commit-message` drops "/commit" too.
11. The Caveman text drops the lines that point to pieces the console does not ship (the `ultracave` and `megacave`
    skills, `/caveman-compress`, the mode hook, "Native Core"), and the NOTICE file says the copied text was trimmed.
12. A test reads every shipped skill's text and fails on any line Behavior 1 or 2 forbids.
13. Must not regress: the packs, their skill names and their install and uninstall; each description within 1,024
    characters and each body within the console's 20,000-character limit; `pr` handing its title and body to the console's
    pull request tool; a `$skill` message for a pack skill getting the whole pack.

## Settled

- **Fetch wording**: one sentence in each skill that compares with the production branch: "The console fetched origin
  before this run: compare with `origin/<production branch>`, never the local branch of that name."
- **Sibling names**: rewritten when the console writes a run's skills, so the source text keeps readable bare names.
- **Caveman edits**: trims and description changes only; the method text stays as copied, and NOTICE records the trim.
- **Triggers kept**: `commit-message` and `code-review` keep their generic triggers; only the Caveman
  copies give them up.

## Not required

- **Splitting `humanizer`**: it is the largest shipped skill, and an invoked skill stays loaded once per run. Split it only
  if its cost shows on the Agent runs page.
- **Handing a held pack skill its siblings in a Playbook run**: Playbooks are retired by
  `trigger-skills-replace-playbooks`; a `$skill` message already gets the whole pack.

## Safety

No change to the agent's reach. The skills stop asking for commands the sandbox refuses (fetch, pull, push) and for the
shared stash.

## Rejected

- **Leave the conflicts to the run's rules**: the agent gets two orders, and the skill text is the one it follows step by
  step.
- **Write sibling names as `ops-console-skills:<name>` in the source**: the text the operator reads on the Skills page
  becomes harder to read, and a renamed plugin would break every skill.

## Seams

- **Shipped skill texts** (unit): 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13.
- **The plugin the console writes for a run** (backend + SQLite, fake Agent SDK): 3, 13.

## Out of scope

- Which skills a Trigger run sees: `button-run-skill-allowlist`.
- The five Trigger skills: `trigger-skills-replace-playbooks`.
