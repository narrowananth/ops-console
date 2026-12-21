# Notifications by event

**Status:** shipped
**Design:** none. Settings › General gains Session notifications and In-app notifications under Notifications, and a
Screen reader section.

## Problem

The operator learned of a Session's events only through a chime when their own run ended and two Desktop alert
switches ("needs me", "ends"). A turn that hit a usage limit read like any failure. Nothing showed in the console while
it had focus, so a Session finishing in another part of the console went unseen. The tab gave no sign of how many
Sessions were waiting. A screen reader heard nothing from Sessions in the background, and the window title never said
what the open Session was doing. t3code covers all of this (`threadNotifications.ts`, `ThreadNotificationCoordinator`,
`BackgroundThreadAnnouncer`, `ThreadActivityAnnouncer`, `NotificationSettings.tsx`, the desktop app's
`notificationBadge.ts`).

## Behavior

1. **Events.** Five events notify, each named as t3code names it:
   - a turn completed ("Session completed"), from `session.finished` with outcome `done`;
   - an Approval waits ("Approval needed"), from `approval.requested` with a Session;
   - the agent asks a question or a Masked field ("Input needed"), from `question.asked` and `secret.requested`;
   - the run ended on the account's usage limit ("Usage limit reached"), outcome `rate_limited`;
   - the run failed ("Session failed"), outcome `failed`, `signed_out` or `interrupted`.
2. **Session notifications** is one setting per browser, as t3code's notification mode: Off, Notifications only,
   Sound only, or Notifications with sound. A browser new to the console starts at Off. A browser that used the console
   before keeps what it had: its chime (on unless it was turned off) becomes sound, and either run alert switch becomes
   notifications. The choice is read once and kept.
3. **Choosing notifications** asks the browser for permission. A browser without notifications, or a page that is not a
   secure context, says notifications need a supported browser over HTTPS or on this machine, or the desktop app. A
   refusal says to allow them in the browser or system settings and choose again. Either way the mode stays as it was,
   and the line says Sound only is still available.
4. **Sound.** With sound in the mode, a completed turn plays a rising chime and every other event plays a repeated high
   note. A sound plays whatever window is in front, the open Session included. A second event of the same sound while
   the first still plays is dropped; the other sound keeps its own slot. A browser plays only after the operator's
   first click or key; the desktop app plays at once. Volume (0 to 100) sets both, and Play sounds the chime in any mode.
5. **In-app notifications**, off by default, show a toast while the console has focus, for an event of a Session the
   operator is not looking at. A toast names the event and the Session, carries Open Session, and leaves after five
   seconds unless the pointer or the focus rests on it. Opening the Session, from the toast or any other way, closes its
   toasts. Turning both Session notifications and In-app notifications off closes every toast.
6. **System notifications.** With notifications in the mode, the browser's permission granted and the console not in
   front, an event shows one system notification, silent (the console plays its own sound). Each Session has one: a newer
   one replaces its earlier one through a tag, a 16-digit hash of the Session's id. On Windows each carries a tag of its
   own and the Session's earlier one is closed instead, and a completed turn's stays until clicked. A click brings the
   console to the front and opens the Session, or brings forward the Session's own window when it has one.
7. **Where nothing shows.** A Session whose own window has the focus gets no toast and no system notification. The
   main window shows a toast for a Session popped out into its own window even while its placeholder is open.
8. **Gate**, as t3code's:
   - a request notifies once by its id, and may again once the Session has worked or rested in between;
   - a run's end notifies once by its message;
   - a completed turn stays quiet while the Session is snoozed, and for a run a job started (a Verify step, an Agent
     Review);
   - a stopped or paused run never notifies;
   - an archived Session never notifies; a snoozed one still does for a request or a failure.
9. **Badge.** The count of Sessions with an unread system notification shows on the browser tab's icon as a red disc
   (9+ past nine), on the desktop app's dock icon on macOS and Linux, and as the taskbar overlay on Windows, which names
   the count for a screen reader. Focus on the console clears them all, and the desktop app clears the badge when any of
   its windows takes focus and tells the page. Opening a Session clears its own. Changing the mode clears them all.
10. **Background announcements.** A polite live region, outside the sidebar, speaks events of Sessions other than the
    open one, for the life of the page: "Needs approval: Fix the cart", "Needs your input: …", and each run's end as
    "Done", "Failed" or "Stopped". A job's completed turn, snoozed Sessions and archived ones stay quiet. Events of one
    moment are read as one line.
11. **Screen reader announcements** (Status only by default, Status and messages, Everything) set what the open Session
    tells a screen reader, through two polite live regions. Status only says a turn starting ("Working"), needing the
    operator ("Needs approval", "Needs your input") and ending ("Done", "Failed", "Stopped"). The state first seen is a
    silent baseline. Status and messages adds each message the agent writes and moves on from, as "Agent: …", in plain
    words, cut at 2,000 characters with "More in the Session." Everything adds each step, up to 120 characters; a step
    waits two seconds after a status, and after a message about 50 ms per character (2 to 15 seconds), and a newer step
    takes the place of one still waiting. Raising the level mid-turn replays nothing.
12. **Window title.** With a Session open, on the Sessions page or in its own window, the title reads
    `checkout-api / Fix the cart - Ops Console`; a Session outside a Repo shows "No Repo". The desktop app drops the
    app's name. On any other page it reads Ops Console, or Ops Console (dev) for a development run.
13. **Screen reader window title** (off by default) leads the title with the Session's status, then the Session, then
    the Repo: `Needs approval: Fix the cart - checkout-api - Ops Console`. The status is Needs approval, Needs your
    input or Working; a Session at rest has none.
14. **Kept.** The health alert (a Connection, Connector or MCP server breaks or recovers) keeps its own switch. Alert
    status and Send a test alert stay. Pairing alerts follow Session notifications: they show when the mode includes
    notifications. The Alerts pill reads on when the mode includes notifications or the health alert is on.

## Settled

- **One mode for every event**: as t3code has; the operator chose it over a switch per event.
- **Event source**: the live events, not the Agent runs list. `session.finished` carries the run's `outcome` so a
  stopped run, a usage limit and a failure can be told apart.
- **Sounds are drawn in the browser** with Web Audio, as the chime was, so no audio file ships.
- **The count on the badge** is Sessions with an unread system notification, as t3code's, not every Session waiting.
- **Session windows** report their focus to the main window over a `BroadcastChannel`, which stands in for t3code's
  pop-out store.
- **Settings are per browser**, as t3code's client settings: `notify.mode`, `notify.in-app`, `notify.volume`,
  `a11y.announcements`, `a11y.window-title`.

## Not required

- **Guest requests**: Ops Console has no guests, so there is no "Guest request" notification.
- **Background-work grace**: t3code waits five seconds before a monitor wake's completion. Ops Console runs have no
  monitor wakes.
- **Visited on another client**: t3code closes a notification when another client opens the thread. Ops Console keeps
  no per-Session visit time; focus on this console clears them.
- **Project scope and tag filters**: t3code skips threads its sidebar hides by scope or tag. The Sessions inbox has
  neither.
- **Events missed while the socket was down**: a reconnect reads every page again but does not notify for what happened
  while it was down.
- **Broadcast mode**: Ops Console has no broadcast mode to hide the window title.

## Safety

No change. Notifications read events the console already sends.

## API

### WebSocket `session.finished`

Server to client, when a run ends. Gains one field:

```json
{ "outcome": "done" }
```

- `outcome`: the run's Run outcome: `done`, `stopped`, `paused`, `failed`, `rate_limited`, `signed_out` or
  `interrupted`. A client that reads an older event without it treats `status` `done` as completed and `failed` as
  failed.

## UI

- **Settings › General › Notifications**: Session notifications (a select), In-app notifications (a switch), Volume
  with Play (greyed in a mode without sound), Alert when a connection or integration breaks, Alert status with Send a
  test alert. A refusal shows in the Session notifications line.
- **Settings › General › Screen reader**: Screen reader announcements (a select), Screen reader window title (a switch).
- **Toasts**: top right of every page in the main window.

## Tests

- **Browser** (`session-notifications.spec.ts`): 1, 4 to 13 and the migration in 2.
- **Browser** (`notifications.spec.ts`, `chime.spec.ts`): 2, 3, 4's Volume, 14.
- **Daemon** (`agent-sessions.test.ts`, `agent-accounts.test.ts`): the `outcome` of a done, stopped, rate-limited and
  signed-out run.
- **Desktop** (`notification-badge.test.ts`): 9 on each platform, and what the page may send.
