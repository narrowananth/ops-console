# Terminal output is kept on disk

Each Session process keeps its last 256 KB of output (`REPLAY_CHARS`) in a file of its own, `terminal-history/<process id>` in the data folder, written with mode 600 and with stored secrets masked. A Terminal opened after a daemon restart replays it.

## Consequences

A restart or update does not wipe what a dev server or test run printed. A secret the masking does not know, printed by a process, stays in that file until the process or its Session is deleted.

## Considered Options

- **Output in memory only**: nothing on disk. It lost because every update emptied every Terminal the operator was reading.
