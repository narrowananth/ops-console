# A log source keeps a Local and a Prod setup and reads one

Loki and OpenTelemetry logs each keep two setups, Local and Prod. The active one lives in the Connector's own fields and the Monitor reads only it; the other is parked until the operator switches.

## Consequences

One sign-in, one health check and one set of Alerts per source. Alerts carry no setup tag, so only the env value tells local logs from prod logs after a switch.

## Considered Options

- **A second Connector id for Local**: it lost because it splits one source's sign-in, check and Alerts in two.
- **A list of named setups**: it lost for the same reason, with more to choose between.
