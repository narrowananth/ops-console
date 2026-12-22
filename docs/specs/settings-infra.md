# Settings search, Restore defaults, Chat choices and prompt suggestions

**Status:** shipped
**Design:** Settings page (`design/ops-console-sidebar.html`); the composer as in `design/ops-console.html`.

## Problem

Settings had grown to fifteen tabs and the command palette found tabs and four sections, not a single setting. A
setting changed long ago could only be put back by remembering its default, and nothing put a whole tab back. The Chat
tab lacked t3code's composer choices: what Enter does, image resizing, skills under `/`, which tool steps the
conversation shows, how replies stream and where a Session opens. Prompt suggestions was saved but nothing produced one
and its row was never drawn.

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
8. **Prompt suggestions** (Settings › Text generation, on by default): after a turn the operator started ends well,
   the text generator that writes the Session's titles predicts the next message. Default writes none. A side chat gets
   none. The text is one line, masked, at most 300 characters.
9. The empty composer of an idle Session offers the suggestion as a chip, while no message of the operator's is newer
   than it. A click or Tab puts it in the box to edit and send; × or Escape dismisses it for the page. Typing hides it.
10. A suggestion that fails is logged; the generator's row in Settings keeps showing only failures of what it writes.
11. Turning Prompt suggestions off stops new suggestions and hides the chip.

## Settled

- **Browser choices**: the Chat choices are kept per browser, as t3code keeps them per client.
- **Suggestion lifetime**: kept in the daemon's memory per Session until the next turn's suggestion or a restart.
- **Restore defaults** resets daemon settings through `PATCH /settings` with each setting's default from
  `GET /settings/defaults`, keeping the fields of an object setting no row on the tab names.

## Not required

- **Suggestions after a restart**: the chip comes back after the next turn.
- **Rich text composer**: the composer-rich slice builds it.

## Safety

No change. A suggestion only fills the composer; nothing is sent until the operator sends it.

## API

### `GET /sessions/:id/prompt-suggestion`

`{ data: { at, text } | null }`: the suggestion after the Session's last turn, written `at`. 404 `not_found` for an
unknown Session.

### WebSocket `session.prompt_suggested`

Server to client, `{ session_id, at, text }`, when a suggestion is written.

## UI

Settings header and every tab's rows as above. The chip sits above the composer box, beside the Cite and review chips.

## Glossary

- **Prompt suggestion**: the next message the text generator predicts after a turn, offered in the empty composer.
- **Restore defaults**: putting a Settings tab, or all of Settings, back to the defaults after a confirmation.

## Seams

- **Backend + SQLite** (`backend/test/text-generation.test.ts`): 8, 10, 11.
- **Browser** (`frontend/e2e/settings-infra.spec.ts`, `frontend/e2e/chat-settings.spec.ts`): 1 to 7, 9.

## Out of scope

- The rich text composer and the Voice settings.
