# Settings search, Restore defaults and Chat choices

**Status:** shipped
**Design:** Settings page (`design/ops-console-sidebar.html`); the composer as in `design/ops-console.html`.

## Problem

Settings had grown to fifteen tabs and the command palette found tabs and four sections, not a single setting. A
setting changed long ago could only be put back by remembering its default, and nothing put a whole tab back. The Chat
tab lacked t3code's composer choices: what Enter does, image resizing, skills under `/`, which tool steps the
conversation shows, how replies stream and where a Session opens.

## Behavior

1. One registry in the browser lists every setting: its tab, section, label, words it is found by, where its value is
   kept (this browser, the daemon, or nowhere a reset reaches), and the Repo settings it holds. Search, Reset, Restore
   defaults and the Repo picker read it.
2. **Search settings** sits in the Settings header. mod+F and `/` focus it on the Settings page (keybinding
   `settings.search`). Typing lists matching settings, best first, each with its tab and section; Arrow keys move,
   Enter or a click opens the setting's tab, scrolls to its row and tints it for a moment. A row inside a folded part
   (Advanced) opens the fold first. A setting that does not apply here, such as a desktop-only one in a browser, is
   left out. No match says so.
3. A breadcrumb tops each tab: Settings › group › tab, then the picked Repo and the section a search opened.
4. A row whose value differs from its default shows **Reset**, which puts that one value back.
5. **Restore defaults** in the header puts back every changed setting on the tab; **Restore all defaults** under the
   tab list does it for all of Settings. Each asks first in a dialog listing the settings it will change, and is
   disabled when nothing differs. A Repo's own settings stay.
6. Settings › Chat › Composer:
   - **Send shortcut**: Enter (Shift+Enter adds a line); mod+Enter for multiline (Enter sends one line, adds a line
     once there are two, and mod+Enter sends); mod+Enter always (Enter adds a line). The Send button's tip follows it.
   - **Resize image attachments**, on by default: a PNG, JPEG or WebP over 2000 pixels on its longest edge is scaled to
     2000 before upload; GIF, SVG and other files go as they are.
   - **Skills in the / menu**, off by default: `/` lists skills after the commands; picking one does what `$` does.
7. Settings › Chat › Conversation:
   - **Open Sessions at your last message**, off by default: a Session opens with the operator's last message at the
     top instead of at the end.
   - **Tool calls in chat**: Show all; Hide successful (running and failed steps stay); Hide all; Zen (each turn's
     final answer only). Approvals, questions and errors always show. The operator's messages always show whole.
   - **Response streaming**: Live (each word, the default); By paragraph (each paragraph or code block once complete);
     When the turn ends.

## Settled

- **Browser choices**: the Chat choices are kept per browser, as t3code keeps them per client.
- **Restore defaults** resets daemon settings through `PATCH /settings` with each setting's default from
  `GET /settings/defaults`, keeping the fields of an object setting no row on the tab names.

## Not required

- **Rich text composer**: the composer-rich slice builds it.

## Safety

No change.

## UI

Settings header and every tab's rows as above.

## Glossary

- **Restore defaults**: putting a Settings tab, or all of Settings, back to the defaults after a confirmation.

## Seams

- **Browser** (`frontend/e2e/settings-infra.spec.ts`, `frontend/e2e/chat-settings.spec.ts`): 1 to 7.

## Out of scope

- The rich text composer and the Voice settings.
