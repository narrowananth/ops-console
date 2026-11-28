# Monitor: a Scan reads every failing log, and New Relic's attributes are read as New Relic lists them

**Status:** shipped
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
6. The Scan of every other source is unchanged. `GET /monitor/log-services` stays for the API; the Monitor no longer asks
   it.

## Not required

- **A detector for malicious logs.** Not built: what makes a log malicious is not defined here.
- **A no-service rule for Datadog, Loki, CloudWatch and OpenTelemetry.** They group by something always present or a
  setting.

## Safety

No change.

## Seams

- **Attribute list shapes and route names** (backend, over HTTP, NRQL stand-in): 4, 5.
- **Scan button and the missing menu** (frontend e2e, API mocked): 1, 2, 3.

## Out of scope

- The "malicious" rule, Service rules of the other four sources.
