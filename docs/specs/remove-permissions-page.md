# Remove the Permissions page

**Status:** shipped
**Design:** none. No Permissions page; its statuses sit in the On this machine section of Accounts & Privacy.

## Problem

Full Disk Access, Start at login and the Keychain are statuses the operator reaches rarely. A sidebar item and a page of
their own are weight for little use.

## Behavior

1. The sidebar has no Permissions item and `/permissions` is not a page. A visit to it opens Sessions.
2. Accounts & Privacy, on its Accounts tab, ends with an On this machine section, "What macOS lets the console do.", with
   one row per status: its name, a pill and a line on what it means. A link to `#on-this-machine` lands on it.
3. **Full Disk Access** reads on or off, or "off · dev build" for `pnpm dev`. Off, it gives the steps to grant it, with
   Open System Settings and Check again. A row the daemon cannot read is left out.
4. **Start at login** reads on or off, or "off · dev build" for `pnpm dev`, and says macOS lists the console under App
   Background Activity. The installed app's row has Open Login Items, and Check again while it is off. A row the daemon
   cannot read is left out.
5. **Keychain** says macOS asks before each saved password. While the Mac waits for the login password, the pill reads
   "waiting since" a time and the line says to answer it on the Mac. A refused Keychain handover shows as an alert under
   it until the next start.
6. The rows call `GET /terminals/disk-access` and `GET /terminals/start-at-login`, and the Keychain wait and handover
   routes.

## Settled

- **No control for Start at login in the console**: the operator switches it in macOS Login Items; the row opens them.
- **Keychain row**: it cannot change macOS asking each time. It is the one place the Keychain wait and a refused
  handover show.

## Safety

No change. The rows read statuses and open System Settings.

## UI

Accounts & Privacy, Accounts tab, On this machine. Each row shows its own error under it.

## Seams

- **Browser** (`frontend/e2e/shell.spec.ts`): 1 to 4.
- **Browser** (`frontend/e2e/keychain-handover.spec.ts`): 5.
