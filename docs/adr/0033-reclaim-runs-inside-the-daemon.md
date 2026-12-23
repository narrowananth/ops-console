# Reclaim runs inside the running daemon

Reclaim shrinks `state.db` while the daemon runs: it holds new runs, pauses the ones going, runs `VACUUM` with its temporary files on disk, and plays the paused runs again. The daemon's thread is blocked while `VACUUM` runs.

## Consequences

The operator frees space from Settings without stopping the console or losing a run. The console does not answer for the seconds `VACUUM` takes, longer for a large file.

## Considered Options

- **Stop the daemon and rebuild offline**, as `ops-console doctor` can: nothing else waits on the file. It lost because it ends every run going and needs a terminal.
