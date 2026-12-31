# Notifications

**Status:** current
**Screens:** Settings › Notifications (with Screen reader); toasts on every page of the main window; Desktop alerts; the browser tab's icon and title; the desktop app's dock or taskbar badge; the Alerts pill

The console tells the operator when a Session needs them or finishes, and when a Connection, integration or Server breaks or recovers, whichever part of the console or which app is in front. One setting per browser picks notifications, sound, both or neither for Session events; toasts cover the console while it has focus; a badge counts what is unread; and a screen reader hears what happens in the open Session and in the background. A click on a Desktop alert opens what it is about.

## Behavior

### Session events

1. Five events notify: a turn completed ("Session completed", `session.finished` with outcome `done`); an Approval waits ("Approval needed", `approval.requested` with a Session); the agent asks a question or a Masked field ("Input needed", `question.asked`, `secret.requested`); the run hit the account's usage limit ("Usage limit reached", outcome `rate_limited`); the run failed ("Session failed", outcome `failed` or `signed_out`). A `session.finished` with no `outcome` reads `status` `done` as completed and `failed` as failed.
2. Session notifications is one setting per browser: Off, Notifications only, Sound only, Notifications with sound. A browser new to the console starts at Off. On the first load of a browser that used the console before (any `ops-console:` key stored), the old chime (on unless turned off) becomes sound and either old run alert switch becomes notifications; the result is kept with a `notify.mode-migrated` marker, before anything else is stored. The old keys stay.
3. Choosing a mode with notifications asks the browser for permission. No notification support or a page that is not a secure context says notifications need a supported browser over HTTPS or on this machine, or the desktop app. A refusal says to allow them in the browser or system settings and choose again. An error reads "Notifications are unavailable in this browser. Sound only is still available." In each case the mode stays as it was.
4. "Only when a Session needs you" (off by default) drops completed turns: no notification, toast or sound for them.
5. Gate: a request notifies once by its id. A completed turn notifies once by its message for the life of the page. A failure or usage limit notifies once per message until the Session goes working or idle again, after which a replayed event would notify again. A completed turn of a run the console started (`started_by: "console"`, such as a Verify step or an Agent Review) stays quiet. A stopped or paused run and an archived Session never notify. With the mode Off and In-app notifications off, every event is ignored.

### Sound

6. With sound in the mode, a completed turn plays a rising chime (784 then 1046.5 Hz) and every other event a repeated high note (987.8 Hz twice, 0.13 s apart), drawn with Web Audio. A sound plays whatever window is in front, the open Session and its own window included. A second event of the same sound while the first plays is dropped; the other sound has its own slot. A browser plays only after the operator's first click or key; the desktop app plays at once.
7. Volume (0 to 100, step 5, default 100) scales both (peak 0.5 × volume / 100). The slider greys in a mode without sound; Play stays enabled and sounds the chime in any mode, silent at 0. Letting go of the slider plays the chime at the new volume.

### Toasts and Desktop alerts

8. In-app notifications (off by default) show a toast, top right of the main window, while the console is visible and focused, for an event of a Session the operator is not looking at. A toast names the event and the Session ("Session" until it is listed, or the latest `session.updated` title), carries Open Session and a dismiss button, and leaves after five seconds unless the pointer or focus rests on it. Opening the Session by any route closes its toasts. Turning both Session notifications and In-app notifications off closes every toast. The toast region is a polite live region labelled "Notification toasts". The notice that an agent set the theme ([settings-and-appearance](settings-and-appearance.md), 29) uses the same toasts, belongs to no Session, and shows whatever these settings say.
9. With notifications in the mode, permission granted and the console not visible and focused, an event shows one silent system notification. Its tag is a 16-hex-digit FNV-1a hash of the Session id, so a newer one replaces the Session's earlier one; it sets no `renotify`. On Windows (`navigator.platform` starting `win`) each tag adds `-<n>` counted per page load, the Session's earlier one is closed instead, and a completed turn's stays until clicked (`requireInteraction`).
10. A click on a Session notification brings the console to the front and opens `/sessions?session=<id>`, or brings forward the Session's own window when it has one, and closes the notification.
11. A Session whose own window has focus gets no toast and no system notification. The main window still toasts a Session popped out to its own window while its placeholder is open. Session windows (`ops-console-session-<id>`) report focus over the `ops-console:session-windows` BroadcastChannel (`state { id, focused }`, `closed { id }`, `hello`).
12. Health alerts have their own switch, "Alert when a connection, integration or server breaks" (`notify.alert-health`, off by default), which asks for permission when turned on; a refusal reads "The browser did not allow alerts…". On `health.changed`, with permission granted, the switch on and the document without focus, it shows "Connection failing: <name>", "Integration failing: <name>" or "Server failing: <name>" with the detail and "Failing since HH:MM", or "Recovered: <name>" with "Answers again.".
13. A health alert's tag is the page it opens, with `renotify` set, so a newer alert about the same thing replaces the older one and still pops up. A Connector opens `/integrations?open=connector:<id>`, an MCP server `/integrations?open=mcp:<name>`, a Server `/servers/<id>`, and every Connection `/sessions`, where the operator asks the agent to fix it; so a newer alert about any Connection replaces the last. A click brings the tab to the front, opens the page and closes the alert. A Session, Connector or MCP server that is gone opens the page with nothing picked.
14. Send a test alert shows "Test alert from Ops Console" now, whatever is switched on and whatever is in front, asking for permission first, with tag `test` and `renotify`. A click only brings the tab to the front. The line beside it reads the result: sent, blocked, unsupported or failed.
15. A `role=alert` warning shows on the page when the mode or the health alert wants notifications without permission.
16. The Alerts pill reads "Alerts blocked" while permission is denied, "Alerts on" when permission is granted and the mode includes notifications or the health alert is on, else "Alerts off". It links to `/settings?tab=notifications`.

### Badge

17. The count of Sessions with an unread system notification shows as a red disc on the tab's icon (9+ past nine), as the desktop app's dock count on macOS and Linux (the raw number), and as the taskbar overlay on Windows, labelled "N Sessions with new notifications". Focus on the console clears them all; the desktop app clears its badge when any of its windows takes focus and tells the pages. Opening a Session clears its own. Changing the mode clears them all. Only the main window may set the desktop badge, over `ops-console:notification-badge` with `{ count, image }`, the image a PNG data address of at most 16,384 characters.

### Tab icon and window title

18. The tab's icon is the sidebar logo drawn as an inline SVG from the theme's `--color-accent` and `--color-on-fill`, so it matches the sidebar in light, dark and any theme picked in Appearance, and follows a switch at once. `index.html` points at `/favicon.svg` until the script runs.
19. With a Session open, on the Sessions page or in its own window, the title reads `checkout-api / Fix the cart - Ops Console`; a Session outside a Repo shows "No Repo". The desktop app drops "- Ops Console". On any other page it reads Ops Console, or Ops Console (dev) in a development run.
20. Screen reader window title (off by default) leads with the Session's status, then the Session, then the Repo: `Needs approval: Fix the cart - checkout-api - Ops Console`. The status is Needs approval, Needs your input or Working; a Session at rest has none.

### Screen reader

21. A polite live region outside the sidebar speaks events of Sessions other than the open one, whatever the mode: "Needs approval: Fix the cart", "Needs your input: …", and each run's end as "Done", "Failed" (`rate_limited` and `signed_out` included) or "Stopped". A job's completed turn and archived Sessions stay quiet. Events of one moment are read as one line.
22. Screen reader announcements (Status only, the default; Status and messages; Everything) set what the open Session says through two polite live regions. Status only: a turn starting ("Working"), needing the operator ("Needs approval", "Needs your input") and ending ("Done", "Failed", "Stopped"); the state first seen is a silent baseline. Status and messages adds each finished agent message as "Agent: …" in plain words, cut at 2,000 characters with "More in the Session.". Everything adds each step, up to 120 characters; a step waits two seconds after a status or another step, and after a message about 50 ms per character (2 to 15 seconds); a newer step takes the place of one still waiting, and a waiting step drops when the Session leaves Working. Raising the level mid-turn replays nothing.
23. Live regions clear after 7 seconds; a repeated line gains a no-break space so it is read again.

## Settled

- **One mode for every Session event**: the operator chose it over a switch per event.
- **Live events, not the Agent runs list**: `session.finished` carries `outcome` so a stop, a usage limit and a failure can be told apart.
- **Sounds drawn with Web Audio**: no audio file ships.
- **Badge counts Sessions with an unread system notification**, not every Session waiting.
- **Session tag is a hash of the Session id; a health alert's tag is its page**: one notification per Session, and one per page for health, so a Recovered alert replaces the failing one.
- **Tab icon drawn from the theme's colours**: a file with a `prefers-color-scheme` rule follows the system appearance, not the theme picked in the console.
- **Settings are per browser**: kept in `localStorage` with the `ops-console:` prefix as JSON; a value equal to its default is removed.

## Not required

- **Guest requests, background-work grace, broadcast mode, project scope and tag filters**: the console has no guests, monitor wakes, broadcast mode, scopes or tags.
- **Closing a notification when another client opens the Session**: the console keeps no per-Session visit time; focus on this console clears them.
- **Events missed while the socket was down**: a reconnect reads every page again and notifies nothing for the gap.
- **Opening a page after the tab closed**: that needs a service worker, which the console does not have.
- **The right tab icon before the script runs**: a dark console shows the static icon for that moment.
- **A Desktop alert for a pull request or a Monitor Alert**: the console raises none.

## Safety

Notifications read events the console already sends and open pages of the console. They send nothing out.

## API

The WebSocket events read, server to client (`shared/src/ws.ts`):

- `session.finished`: `session_id`, `message_id`, `status` (`done` or `failed`; a stop or pause arrives as `done`), `outcome` (`done`, `stopped`, `paused`, `failed`, `rate_limited`, `signed_out`; null on an older event), `started_by` (`operator` or `console`), `state`, `error_code`. A run cut by a daemon restart is written as `interrupted` and sends only `session.updated`.
- `approval.requested`: `approval_id`, `session_id` (nullable). `question.asked`, `secret.requested`: `session_id`, `request_id`. `session.updated`: `session_id`, `title`, `state`. `session.output`: `session_id`, `message_id`, `part_index`, `part`.
- `health.changed`: `target` (`connection`, `connector`, `mcp_server`, `server`), `id` (an MCP server's name), `name`, `area`, `status`, `detail`, `since`, `recovered`.

Stored keys (`ops-console:` + key):

| Key | Values | Default |
| --- | ------ | ------- |
| `notify.mode` | `off`, `notifications`, `sound`, `notifications-and-sound` | `off` |
| `notify.in-app` | boolean | false |
| `notify.volume` | 0 to 100 | 100 |
| `notify.needs-you-only` | boolean | false |
| `notify.alert-health` | boolean | false |
| `a11y.announcements` | `status`, `messages`, `everything` | `status` |
| `a11y.window-title` | boolean | false |
| `notify.mode-migrated` | `true` | none |

## UI

- **Settings › Notifications** (`/settings?tab=notifications`, Preferences group; the old `#notifications` and `#screen-reader` anchors redirect here): Session notifications (a dropdown, its refusal shown on its line), Only when a Session needs you, In-app notifications, Volume with Play, Alert when a connection, integration or server breaks, Alert status with Send a test alert.
- **Screen reader** section: Screen reader announcements (a dropdown), Screen reader window title (a switch).
- **Toasts**: top right of every page in the main window; tones success, warning and error.

## Tests

- `frontend/e2e/session-notifications.spec.ts`: 1, 5, 6, 8 to 10, 17, 19 to 22, the migration in 2, and 4.
- `frontend/e2e/notifications.spec.ts`: the options and stored values in 2, 3, 14, 16, the settings tab and anchor redirect.
- `frontend/e2e/chime.spec.ts`: 7.
- `frontend/e2e/health-watch.spec.ts`: 12 and 13.
- `frontend/e2e/shell.spec.ts`: 18 in light, dark, after a reload and in a custom theme.
- `backend/test/agent-sessions.test.ts`, `backend/test/agent-accounts.test.ts`: the `outcome` of a done, stopped, failed, rate-limited and signed-out run. `backend/test/health-watch.test.ts`: the `health.changed` payload.
- `desktop/test/notification-badge.test.ts`: 17 on each platform and what a page may send.
- Not pinned by a test: 11 (pop-out windows), the Windows tags and `requireInteraction` in 9, the 2,000 and 120 character cuts in 22, "No Repo" and the desktop title in 19, 9+ in 17.

## Rejected

- **A switch per event**: more settings for a choice the operator makes once.
- **Two icon files picked by theme**: a custom theme in Appearance would still show the wrong colours.
- **The Integrations list for a Connector or MCP server's alert**: the operator would look for the item a second time.
