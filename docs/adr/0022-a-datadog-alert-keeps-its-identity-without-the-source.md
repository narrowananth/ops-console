# A Datadog Alert keeps its identity without the log source

An Alert's Fingerprint is its Service, Route, HTTP status code and error signature. Every log source but Datadog adds its own id to that (`monitor/fingerprint.ts`); a Datadog Alert does not.

## Consequences

Existing Datadog Alerts kept their identity when other sources came, so none reopened or doubled. One failure seen in Datadog and in another source is two Alerts, and Datadog's rule is the odd one out.

## Considered Options

- **The source in every Fingerprint**: one rule for all. It lost because it would reopen or duplicate every Datadog Alert already stored.
