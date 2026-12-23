# Pull requests are never stored

The console reads pull requests from the Git host and keeps them only in memory: lists for 30 minutes, a pull request's detail for 15 seconds, and no host reads for 10 minutes after a rate limit. `state.db` keeps only what the console itself did: the pull requests a Session opened, PR Session Rounds and the comments the agent posted.

## Consequences

What the operator sees matches the host, including changes made there directly. A restart reads the lists again. Pages wait on the host, and a rate limit leaves the last list on screen.

## Considered Options

- **A database cache**: faster after a restart. It lost because it drifts when someone acts on the host directly.
