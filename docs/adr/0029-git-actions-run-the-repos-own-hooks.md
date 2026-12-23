# Git actions run the Repo's own hooks

A commit the console makes for the operator (Commit, the Address comments commit) runs the Repo's commit hooks. A push runs the Repo's `pre-push` hook only after the operator approves its exact text, kept as a SHA-256 digest per Repo (`push_hook_approvals`); a changed hook asks again. Every other `git` call the daemon makes keeps hooks and `core.fsmonitor` off.

## Consequences

The Repo's formatters, linters and checks run as they do in the operator's terminal, so a commit from the console passes the same gate. Code from the checked-out branch runs on a commit. A `pre-push` hook from a branch the operator has not read cannot run on a push.

## Considered Options

- **`--no-verify` everywhere**: it lost because commits skipped the checks the Repo relies on.
- **Run `pre-push` without approval**: it lost because a branch can change its own hook, which would then run with the operator's push access.
