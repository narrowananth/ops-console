# Our controls

**Status:** shipped
**Design:** `design/ops-console-sidebar.html`. Every pick-list, date, time, tick box and slider uses the console's own
components, drawn like the Dropdown: the card surface, a thin divider border, rounded corners, a shadow, and the accent
tick or fill.

## Problem

Some settings opened the operating system's own menu: on a Mac, a grey macOS list with its own font and highlight
(Worktrees › Submodules, General › Time format). Snooze opened the browser's own calendar and clock. Tick boxes and the
volume slider were the OS's too. None of them matched the console around them.

## Behavior

1. Every pick-list in the console is a Dropdown: a button that shows the current choice and opens a list in the
   console's floating box. The current option is tinted and ticked, and the arrow keys, Home, End, Enter and Escape
   work as in a native select. This covers Language, Time format, Submodules, Automatic worktree cleanup, Keep worktrees
   with local changes, the Background activity intervals, the Session notifications mode, Screen reader announcements,
   the snooze units and preset kind and day, a Repo action's Icon, and how a custom endpoint takes its key.
2. A text generator's Model is a searchable Dropdown. It lists the models Show models read, and a typed name that no
   model matches shows as a `Use “<name>”` row, so a model the list lacks can still be set.
3. A date is a DatePicker: a button showing the date that opens a month calendar in the same floating box. Arrow keys
   move a day or a week, Page Up and Page Down a month (Shift for a year), Home and End the week's ends, and Today jumps
   back. A custom snooze cannot pick a day before today.
4. A time is a TimePicker: typed as `HH:MM` (also `9:30` or `0930`), or picked from an hour list and a five-minute list
   that open from its clock button. A typed time that is no time of day turns the border red and goes back on blur.
5. Both pickers hand back the same values as the native fields did, `YYYY-MM-DD` and `HH:MM`, so snoozes and presets
   save as before.
6. A tick box is a Checkbox: a rounded square that fills with the accent and shows a tick, or a dash when only part of
   what it stands for is ticked, as an HTTP status class with some of its codes picked. A file's Viewed box fills green.
   A pick-one choice, as an agent's question with one answer, is a Radio: a ring that fills with an accent dot.
7. The Volume slider is a thin track filled with the accent up to a white knob, and grey while the mode has no sound.
8. Number fields look like the text fields beside them, with no spin buttons.
9. In the Desktop app, Check for Updates… opens Settings › About at the Desktop app section and runs the check there.
   The row follows it: Checking…, up to date, a version to Download, Restart once it is ready, or why this copy cannot
   update, with a link to Releases.
10. `pnpm check` fails when a page draws a native `<select>`, a `<datalist>`, or a checkbox, radio, date, time or range input
    outside `frontend/src/components/ui`.

## Settled

- **Kept native**: the Desktop app's pairing prompt, its Custom frontend trust prompt and its restore-frontend warning
  stay the OS's own dialogs, because a page must not be able to draw a fake of them. The OS file and folder pickers and
  the macOS menu bar also stay native.
- **Accessibility**: Checkbox, Radio and Slider keep a real input under the drawing, so a wrapping label, the keyboard and
  screen readers work as before. Each Dropdown keeps the name its select had.
- **Floating box**: the Dropdown, DatePicker and TimePicker share one placement. The box opens on the side with room,
  scrolls inside what it gets, and closes on Escape, an outside click, a resize, or a scroll that moves its button.
  Escape closes only the box, never a dialog around it.
- **Guard**: a Biome GritQL plugin (`tools/biome/native-form-controls.grit`) matched on the file path.

## Not required

- **The OS's own pickers' extras**: no week numbers, no locale-specific typed date format, no seconds in a time.
- **`lang` per language name**: the Language list no longer tags each name with its own language.

## Safety

No change.

## UI

Settings › General (Language and time, Background work), Notifications, Worktrees, Text generation, Agents (custom
endpoint), Remote access (Scopes), a Repo's actions, the snooze menu's Custom… dialog, Monitor (status codes, Closed),
pull request files (Viewed), an agent's question, Address comments, Rewind (Revert files too), Markdown task lists,
and Settings › About in the Desktop app.

## Rejected

- **Style the native select with CSS**: the open list is still the OS's menu, which a page cannot style.
- **A Vitest that greps `frontend/src`**: Biome already runs on every check and points at the line.

## Glossary

- **Dropdown**: the console's pick-list: a button showing the current choice that opens a floating list of options.
