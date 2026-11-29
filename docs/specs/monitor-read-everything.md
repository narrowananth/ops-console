# Monitor: a Scan reads every failing log, and New Relic's attributes are read as New Relic lists them

**Status:** shipped; Behaviors 7 to 11 extend the no-service rule to Datadog, OpenTelemetry and Loki
**Design:** the Monitor page (`design/ops-console.html`) without the Services button.

## Problem

Seen with Datadog and New Relic connected:

- Datadog logs arrive and New Relic's do not, though New Relic holds 214 error-level logs in the range. The reader asks
  New Relic which attributes a log has with `SELECT keyset()`. New Relic answers one row per attribute and type
  (`{ type: 'string', key: 'level' }`); the reader expected one row of lists. It saw no attribute, so it found no status,
  level, route or message, and read nothing. The test stand-in answered with the lists, so no test caught it.
- The account logs the route as `path`, not `route`. The reader took the first route name the account has (`route`, empty),
  so every Alert of a Service merged into one with no route.
- The Monitor reads a log for its HTTP status of 400 or more (or an error level). A Service name is not something every
  system logs, yet the Services menu made a Scan depend on picking or ticking Services, and a pick followed the operator
  across source tabs.

## Behavior

1. The Monitor has no Services button, no ticks and no picked Service. The Scan button reads "Scan · 24h" and reads every
   failing log of the sources in view, over the range and codes. The Scan request names no Service.
2. A `?service=` in the address is ignored. `?alert=` still opens an Alert.
3. The Alerts table, its search (which still matches a Service name), the Service column, the Closed switch and the source
   tabs stay. Alerts group by the same issue: Service, env, status code, method, route and masked message, as before.
4. New Relic reads the attribute list from either shape: a row per attribute and type, or one row of lists. An attribute
   listed with both a number and a text type is read as both.
5. New Relic reads a method and a route under every name present (`route` or `path`, `method` or `httpMethod`), and an
   event's own is the first it holds. Counts and Alerts group by it, and a filter that finds the Alert again matches any
   of the names.
6. `GET /monitor/log-services` stays for the API; the Monitor no longer asks it.
7. A failing log names its Service, or it does not. The Service is a label on the log, not a condition for reading it. In
   every source a failing log with no Service name is the Service `(no service)` in its env, as New Relic reads it
   ([monitor-picked-service-and-unnamed-logs](monitor-picked-service-and-unnamed-logs.md) 5). A Scan with no Service
   restriction reads it; a Scan whose request lists `services` reads it only when `(no service)` is listed. Its Alerts group
   like any Service's, and it shows in `GET /monitor/log-services` and `/monitor/status-codes` only when such a log exists
   in the range, envs and codes asked.
8. **Datadog:** a log with no `service` tag is the Service `(no service)`. A Scan counts the named Services with
   `service:*` and the unnamed logs with `-service:*`, and reads the Service `(no service)` with the query `-service:*`.
   Its Alerts keep that query, so a Recheck counts the same logs.
9. **OpenTelemetry:** a record whose resource has no `service.name` is the Service `(no service)`. It was `unknown_service`.
   A record that names itself, `unknown_service:node` included, keeps its name.
10. **Loki:** a stream with no `service_name` label is the Service `(no service)`. Loki needs one matcher that does not match
    an empty value, so the Scan picks these streams by the env label and a filter keeps the ones with no service label. A
    stream with neither label cannot be picked.
11. **CloudWatch:** no change. A Service there is the log group the operator picked, with the name and env they gave it; the
    Scan reads every failing event of the group and no field of the line names the Service, so no log is left out for want
    of a name.

## Settled

- **Datadog counts the named Services with `service:*`.** Whether `pup logs aggregate` puts a log with no tag in a bucket
  of value `N/A` or `null` is not known here; keeping the unnamed logs out of that query makes the answer the same either
  way.
- **Datadog's failing rule stays the status code** (`@http.status_code:>=400`, or the codes asked). A Datadog log with an
  error level and no status code is still not read; that is a different change.
- **Loki's `unknown_service`:** Loki 3 labels a stream with no service label `service_name="unknown_service"`. Such a
  stream has a name, so it is read as that Service and not renamed.

## Not required

- **A detector for malicious logs.** Not built here: what makes a log malicious is not defined here. The label
  [suspicious-alerts](suspicious-alerts.md) adds reads no extra log.

## Safety

No change.

## Seams

- **Attribute list shapes and route names** (backend, over HTTP, NRQL stand-in): 4, 5.
- **No-service logs** (backend, over HTTP): Datadog with a `pup` stand-in, 7 and 8; OpenTelemetry with a Log folder, 7 and 9;
  Loki with the Grafana stand-in, 7 and 10.
- **Scan button and the missing menu** (frontend e2e, API mocked): 1, 2, 3.

## Out of scope

- The "malicious" rule.
- A Datadog error-level log with no status code, and a Loki stream that has neither a service nor an env label.
