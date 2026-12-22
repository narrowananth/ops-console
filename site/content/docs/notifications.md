# Notifications

Know when a Session needs you, without watching it: system alerts, sounds, in-app toasts, badges, and announcements for a screen reader. Each is set per browser in Settings › Notifications.

## What notifies

| Event | When |
| ----- | ---- |
| Session completed | A turn finished |
| Approval needed | The agent waits for an Approval |
| Input needed | The agent asks a question or a masked field |
| Usage limit reached | A run stopped on its account's usage limit |
| Session failed | A run failed, was signed out or was cut off |

A stopped run, an archived Session and a run a job started (a Verification, an Agent Review) stay quiet.

## Session notifications

Pick Off, Notifications only, Sound only, or Notifications with sound. It starts at Off.

- **Notifications** ask the browser's permission. They show while the console is not in front, one per Session, and a click opens that Session. They need a browser over HTTPS, the console on this machine, or the [desktop app](/docs/desktop/).
- **Sound** plays a rising chime for a completed turn and a short high note for the rest, whatever is in front. Volume sets both, and Play tries it.

In-app notifications, off by default, show a toast for a Session you are not looking at while the console has focus. The toast has Open Session and leaves after five seconds.

## Badges

The number of Sessions with an unread notification shows on the browser tab's icon, the desktop app's dock icon on macOS and Linux, and its taskbar button on Windows. Focusing the console clears it.

## Broken Connections and Integrations

Alert when a connection or integration breaks sends a desktop alert when an [automatic check](/docs/health-checks/) finds one broken, and again when it recovers. Send a test alert checks that alerts reach you.

## Screen readers

| Setting | What the open Session says |
| ------- | -------------------------- |
| Status only (default) | Working, Needs approval, Needs your input, Done, Failed, Stopped |
| Status and messages | Adds each message the agent writes |
| Everything | Adds each step |

Events of other Sessions are announced as they happen, such as "Needs approval: Fix the cart". Screen reader window title puts the Session's status first in the window title.

The window title names the open Session and its Repo, such as `checkout-api / Fix the cart - Ops Console`.
