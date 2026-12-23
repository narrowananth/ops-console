# An update copies the database first and rolls back if the new version does not answer

Before an update starts the new version, `ops-console update` copies `state.db` with SQLite's online backup into `db-backup/`, keeping one copy. If the new version does not answer health within 10 minutes (`UPDATE_GUARD_MS`), the command restores the copy and points `current` back at the old version.

## Consequences

A broken release leaves the operator on the version they had, with their data. The data folder holds one extra copy of the database. A downgrade is refused when the database holds a migration the older version does not know.

## Considered Options

- **No backup**: the operator copies the folder by hand. It lost because a failed migration would leave a console that does not start.
- **Several copies**: it lost on disk use; one copy covers the update in progress.
