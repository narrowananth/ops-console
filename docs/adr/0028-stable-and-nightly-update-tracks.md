# Stable and Nightly update tracks

Releases come on two tracks, Stable and Nightly. A daemon follows the track of the version it runs; `ops-console update --channel` moves it. The Desktop app keeps its own track per device. Moving to an older version needs `--allow-downgrade`.

## Consequences

The daemon and the Desktop app can sit on different tracks. A Nightly user gets fixes first and can step back to Stable only by an explicit downgrade, which [ADR 0027](0027-an-update-copies-the-database-and-rolls-back.md) refuses when the database is ahead.

## Considered Options

- **Stable only**: one thing to test. It lost because fixes waited for a release that also had to be ready for everyone.
