# A Managed policy the daemon cannot enforce stops it

The daemon reads the Managed policy at start. A policy with an unknown key, or one that does not parse, stops the daemon with exit code 78 (`EX_CONFIG`), so the service manager's log shows a configuration fault. Two policy sources at once are refused, not merged.

## Consequences

An administrator learns of a typo at once, on the machine it reaches. One bad deployment also stops the console on every machine it reaches until it is fixed. A policy key from a newer release stops an older daemon.

## Considered Options

- **Ignore unknown keys**: the console keeps running. It lost because a limit the administrator believes is set would silently not apply.
- **Merge the sources**: it lost because which source wins a conflicting key is a guess the administrator cannot see.
