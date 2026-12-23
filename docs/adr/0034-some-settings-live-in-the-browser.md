# Some settings live in the browser, the rest in the daemon

Choices about how this browser shows the console live in the browser's own storage: the Chat settings, Appearance (theme and Display size), Language and time, and a dismissed offer. Choices about the work live in the daemon's `settings` table: agents, accounts, Sessions, Repos, cleanup and the rest.

## Consequences

Two browsers on one console can look different, and a choice does not follow the operator to another browser. Work settings are the same everywhere and reach the agent.

## Considered Options

- **Everything in `state.db`**: one place for all of it. It lost because a choice that suits one screen, such as the Display size, would change every other screen too.
