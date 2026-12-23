# Usage history outlives Sessions; run detail lasts 90 days

Each run's cost and tokens add to per-day totals (`usage_daily`, `run_daily`) as it ends. The totals are never pruned and no delete removes them. Run detail (`run_steps`, `run_agents`, `run_usage`, `run_outcomes`) is pruned after 90 days in batches of 250 rows, and outlives a deleted Session until then.

## Consequences

The Usage page shows spending from the first run on, whatever was cleaned up. The record only grows, a row per day and model. Deleting a Session never erases what it cost.

## Considered Options

- **Usage tied to Sessions**: it lost because deleting Sessions to free space would also erase the spending history.
