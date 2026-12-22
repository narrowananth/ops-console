# Automatic checks

The console checks your Connections, Connectors and MCP Servers on a schedule, with no browser open, and tells you when one breaks.

## How often

| Area | Default | Choices |
| ---- | ------- | ------- |
| Integrations (Connectors and MCP Servers) | Every hour | 30 minutes, 1, 2, 6, 12 or 24 hours, or off |
| Connections | Every 2 hours | The same |

Set the Integrations interval in the check strip at the top of Integrations. The first checks run about 20 seconds after the console starts. At most two checks run at once.

Check now runs every check of the area at once, and shows "Checking… N of M done".

## What a check reads

- Each Connection whose Access Level is not none.
- Each Connector that is not off.
- Each enabled MCP Server that no Connector stands for. A server that fails while its Connector passes fails that Connector, with the server's reason.

A Connector or server that has never answered counts as not set up, and raises nothing.

## When one breaks

An item fails on `fail` or `auth`. It shows "Failing 14 min" and the reason, and a stripe of its last 24 checks. One that answers again reads Recovered for an hour.

- The top of Integrations shows "<name> needs attention", or "Everything answers.".
- The sidebar shows a red count on Integrations.
- A Session whose runs used a failing Connection shows a notice.
- With Alert when a connection or integration breaks on in [Notifications](/docs/notifications/), you get a desktop alert when an item breaks and when it recovers.

## Retries

A check that reads `fail` is tried again 1 minute later, then 5, then 15. `auth` is not retried, since it needs you to sign in.

After your machine wakes from sleep, the console waits 60 seconds, then checks every area once.

Checks are kept 90 days.
