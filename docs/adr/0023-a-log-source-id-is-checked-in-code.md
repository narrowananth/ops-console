# A log source id is checked in code, not by the database

`services`, `scans` and `alerts` store a log source id in a `connector` column with no `CHECK` constraint. The code validates it against the log sources it knows.

## Consequences

Adding a log source needs a seed row and code, not a table rebuild. SQLite cannot refuse a bad value, so a bug that writes one is caught only by the code that reads it.

## Considered Options

- **A `CHECK` widened for each source**: it lost because SQLite changes a `CHECK` only by rebuilding the table, and these tables hold every Alert and Scan.
