# Managed policy

An administrator can deploy one policy file for every user of a machine. It can turn off the console's own updates, point them at a mirror, keep the machine on Stable, and cap the Access mode Sessions may use.

## Where the file goes

| OS | Path |
| -- | ---- |
| macOS | `/Library/Application Support/OpsConsole/policy.json` |
| Linux | `/etc/ops-console/policy.json` |
| Windows | `C:\Program Files\OpsConsole\policy.json` |

Each path needs administrator rights to write, so a user cannot replace it. The console reads it each time it needs it, so a new policy applies without a restart.

## The file

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "updates": {
      "mode": "auto",
      "feedUrl": "https://updates.example.com/ops-console",
      "allowNightly": false
    },
    "maxAccessMode": "accept_edits"
  }
}
```

| Key | Does |
| --- | ---- |
| `organization` | The name the console shows, such as "Example Corp manages Ops Console updates." |
| `limits.updates.mode` | `auto` lets the console, its command and the desktop app update. `off` stops every check, download and install |
| `limits.updates.feedUrl` | An HTTPS mirror laid out like the GitHub releases |
| `limits.updates.allowNightly` | `false` keeps every install on Stable |
| `limits.maxAccessMode` | The most a Session may allow: `supervised`, `accept_edits`, `auto` or `full` |

## What users see

- With updates managed, Settings › About shows the organization in place of the update actions, and `ops-console update` says so.
- With an Access ceiling, the Access modes above it are greyed out in every picker, with the reason.

## A file the console cannot use

A policy that is not JSON, or breaks the format, fails closed: updates turn off, and Sessions are held to Supervised, each with a message naming the file. No file at all means the machine is unmanaged.
