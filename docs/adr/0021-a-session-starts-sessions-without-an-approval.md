# A Session starts Sessions without an Approval

The operator's chat in a Session may start Sessions in other imported Repos with `spawn_sessions`, at once and with no Approval, as it may open a pull request ([ADR 0002](0002-console-pushes-and-opens-pull-requests.md)). Each Spawned Session gets its own worktree, branch and pull request. At most 8 of one starting Session's Spawned Sessions work at once (`SPAWN_LIMIT`): a call that would pass the limit starts none and says how many still work. A Spawned Session cannot spawn.

## Consequences

One steered call can open several pull requests across Repos. The cap and the one level of spawning bound how much work one message can start.

## Considered Options

- **An Approval per call**: it lost for the same reason as for pull requests: the operator asked for the work in the message.
- **A queue past the cap**: the rest wait for a place. It lost to a refusal, which lets the agent wait or start fewer.
- **No cap**: it lost because many runs at once slow the console and spend an account's limits quickly.
