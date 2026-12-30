# An update copies the database first and rolls back if the new version does not answer

Before an update starts the new version, `ops-console update` copies `state.db` with SQLite's online backup into `db-backup/`. If the new version does not answer health within 10 minutes (`UPDATE_GUARD_MS`), the command restores the copy and points `current` back at the old version.

When the new version changed the tables, the copy stays 3 days as `db-backup/before-<version>`. The next update deletes it earlier, so the folder never holds more than one update's copy.

## Consequences

A broken release leaves the operator on the version they had, with their data. The data folder holds one extra copy of the database, for 3 days after an update that changed the tables. Going back to it by hand loses what was saved since. A downgrade is refused when the database holds a migration the older version does not know.

## Considered Options

- **No backup**: the operator copies the folder by hand. It lost because a failed migration would leave a console that does not start.
- **Deleting the copy once the new version answers**: it lost because a fault in a migration can show hours after the health check passes.
- **Several copies**: it lost on disk use; the last update is the one to go back from.
