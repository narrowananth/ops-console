# Managed policy

**Status:** shipped
**Design:** none. The Managed by notes use the existing Settings rows and the `components/ui` kit.

## Problem

An administrator who rolls the console out to a team had no way to set what it may do on every machine. They could not
cap Access modes, keep an agent out, keep Remote access closed, turn off OTLP export or updates, or lock a setting. The
operator saw nothing saying a control was managed.

## Behavior

### Managed policy

1. **Where it comes from.** The daemon reads the Managed policy once at start: a policy file
   (`/Library/Application Support/OpsConsole/policy.json`, `C:\Program Files\OpsConsole\policy.json`,
   `/etc/ops-console/policy.json`), a macOS configuration profile for `dev.ops-console.desktop`, or the
   `HKLM\SOFTWARE\Policies\OpsConsole` registry key Group Policy writes. Two sources at once are refused, not merged.
   A policy deployed later applies at the next start.
2. **Fail closed.** A policy that does not parse, holds a key this build does not know, or manages a setting no
   Settings key takes stops the daemon with exit code 78 and a message naming the file and the first problem. The CLI
   and the Desktop app keep running with such a policy, with updates off and a line saying why.
3. **Managed settings.** A setting the policy marks `locked` reads as the policy says everywhere, shows "Managed by
   <organization>" and takes no change (409 `setting_locked`). One not locked replaces the default until the operator
   changes it.
4. **Limits.** The Access ceiling caps every Session's Access mode. `agents.allowed` leaves the other agents out of
   pickers, runs and moves; `agents.accounts` pins Program, Launch arguments and Environment on every account of an
   agent, locked or as a default. `remoteAccess` limits the Remote access modes, forces Require approval for new
   devices, and caps the Scopes a Pairing code grants (Read is always granted). `otlpExport: false` turns OTLP export
   off; `updates` turns updates off,
   points them at a mirror, or keeps installs on Stable.
5. **What clients learn.** `GET /policy` names the organization, the support link, the source and a fingerprint, the
   locked settings and each limit, never a value such as a feed URL or an agent's environment. Settings shows a Managed
   by banner with the support link.
6. **`ops-console policy`** shows the installed policy and whether the running daemon loaded it (by fingerprint),
   checks a draft as a start would (with the running daemon checking its managed settings), lists the manageable
   settings with their defaults, and writes the ADMX, ADML and a configuration profile for a policy.
