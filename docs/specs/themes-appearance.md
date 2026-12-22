# Themes and appearance

**Status:** shipped
**Design:** Settings › Appearance in `design/ops-console-sidebar.html`. Departure: the design has only the light/dark
choice and Display size. The Theme, Themes, Community themes, Look, Fonts and Session rows sections, plus the Theme
editor window, follow t3code's Appearance settings, drawn with the console's own controls.

## Problem

The console had one look: the standard colours, in light or dark. Operators who spend the day in it want the colours
their editor uses, a font they can read, higher contrast, a narrower chat and Session rows that show what they care
about. The theme engine had been ported but nothing used it. An operator also had no way to set one look for every
browser on the machine, and the agent couldn't restyle the console when asked.

## Behavior

### Picking a theme

1. Settings › Appearance › Theme sets the Appearance mode (System, Light or Dark) and picks one theme for light and
   one for dark. The page draws the theme for the mode in effect. System follows the machine as it changes.
2. Themes lists the standard theme, the built-in themes, the machine's Published themes and this browser's Custom
   themes. Each card shows a preview, where the theme comes from (Standard, Built-in, This machine, This browser), its
   modes and whether it is in use. Use puts it on for the modes it has.
3. The `appearance.cycle` shortcut cycles System, Light and Dark. `theme.select` and the palette's Change theme list
   every theme.
4. A script in `index.html` draws the saved theme, contrast and fonts before the bundle loads, so a reload shows no
   flash of the standard theme.
5. Terminals take the terminal font and the theme's colours. Code blocks take the code font.

### Custom themes

6. Create theme opens the Theme editor. `themeEditor.toggle` (mod+alt+shift+T) opens and closes it as well. The editor
   is a floating window. It can be minimized and has fields for the name, the modes, Simple (a background and an
   accent, with the rest worked out from them) or Advanced (every colour role), and Custom CSS. Inspect picks a role
   by clicking an element on the page.
7. Changes show on the page as they are made. Save keeps the theme in this browser and puts it on. A theme keeps the
   id it was made with; renaming changes only its label.
8. Editing a theme that is not the operator's own edits a copy.
9. Custom CSS styles the page. CSS that loads anything from elsewhere (`url()`, `@import` and the like) is left out,
   and the editor says so in an alert.
10. A theme card offers Use, Edit, Duplicate, Export and Remove. Select lets the operator tick several Custom themes and
    remove them at once.

### Import

11. Import… takes a pasted theme file or picked files: the console's own theme JSON or a VS Code colour theme. VS
    Code themes are converted, with a button hover colour that keeps 4.5:1 contrast.
12. When an imported theme has the same name as one already here, the dialog offers Update (replace it) or Keep both
    (adds it as "<name> 2").
13. Community themes searches Open VSX for VS Code colour themes and sorts by best match, most downloaded, best rated
    or newest. Import downloads the extension through the daemon, checks that its licence allows converting it and
    converts its themes. The browser keeps them as Custom themes, and an installed extension offers Update. If Open VSX
    fails, the section shows the error and nothing changes.

### Published themes and the Environment theme

14. A Published theme is a `<id>.json` file in the data folder's `themes/`, with an optional background image beside
    it. Every browser of this console lists Published themes. The daemon watches the folder, so a file added by hand
    shows at once.
15. Every browser on a theme card sets that theme as the Environment theme. Each browser switches to it once and may
    pick another afterwards. The Environment mode works the same way.
16. A Published theme can carry a background image (JPEG, PNG or WebP, up to 16 MB) that the page draws behind the
    console.
17. `ops-console theme show | set <id|file.json> [--appearance light|dark|system] | clear` reads and sets the
    Environment theme from the shell. Given a file, `set` publishes it and picks it in one step.
18. The agent in the operator's chat has `read_theme` and `set_theme`. `read_theme` returns a guide to restyling the
    console, the Environment theme and the Published themes. `set_theme` picks a theme, publishes one and picks it, or
    sets the mode. Each `set_theme` call writes an Action Log row.

### Look and fonts

19. Look sets Contrast (50–200%, with a reset), Glass (how solid menus and dialogs are, 40–100%), Chat width
    (Comfortable, Wide or Full, which caps a Session's messages and composer) and Panel animations (0–400 ms).
20. Fonts sets the family and size for the interface, the prompt, code and the terminal. With Separate fonts off, the
    prompt uses the interface font and the terminal uses the code font. Font smoothing switches grayscale smoothing
    on macOS. A family that is not installed falls back to the default stack. Reset fonts puts back the defaults.

### Session view

21. Session view sets HTML preview width: Match chat keeps a page the agent published in the message column, Wide lets
    it grow to 80rem and Full to the conversation's width, centred on the messages either way.
22. Effort display shows the Session's effort on the composer's model button as its word (Opus High) or as bars, one
    per step the model takes, filled up to the Session's.
23. The strip under a Repo Session's composer, with its branch and whether it works in a Session worktree or the Repo
    folder, shows until the first message. Keep the branch strip keeps it after.
24. Shared right-panel width, on by default, gives the right panel (Session, Diff, Browser, side chat) one width in
    every Session. Off, each Session keeps the width it was dragged to, starting from the shared one.

### Environment marker

25. Look's Environment marker marks a console that is not a stable release in the sidebar: a dev build (the daemon runs
    from source, or the page is a dev build) or a nightly (by its version). Band draws stripes behind the name, Pill a
    pill beside it, None nothing. A stable release draws no marker, and the row says so.

### Session rows

26. Session rows arranges a Session row's pieces (Repo icon, Repo name, Status, Last active, State dot, Title, Branch,
    Pull request, Model, Spacer) on three lines or hides them. The Sessions list draws rows that way. The default
    layout draws the row as it looked before.

### What must not regress

27. Everything in items 1–13 and 19–26 is kept per browser, as the light/dark choice is. A stored value that a later
    build can't read falls back to its default and never stops the page from drawing.
28. Display size keeps working as before.

## Settled

- **Storage**: themes, Custom themes, fonts and the Look settings are kept per browser (operator, 2026-12-22). Only
  Published themes and the Environment theme are on the machine, in files in the data folder, not in `state.db`.
- **Environment theme applies once**: each set carries a time. A browser applies a set it has not seen, then keeps the
  operator's own later choice.
- **Published theme ids**: lowercase letters, digits and dashes, up to 48, never `system`, `light`, `dark` or a
  built-in id. At most 32 files are read, 2 MB in all.
- **Open VSX**: only extensions under a licence on the console's list are converted. The manifest's licence must match
  the registry's.

## Not required

- **Themes following the operator across browsers**: a Custom theme lives in the browser that made it. To share one,
  export it, or publish it with the CLI or the agent.
- **Checking that a font is installed**: the family is typed. A missing font falls back without a warning.

## Safety

The agent gains `read_theme` and `set_theme`. They read and write theme files in the data folder and nothing else.
They run in every Access mode with no Approval, and each `set_theme` call writes an Action Log row. The daemon fetches
from Open VSX only when the operator searches or imports there.

## API

### Common

`ThemesState`:

```json
{ "defaults": { "theme": "", "theme_set_at": "", "appearance": "", "appearance_set_at": "" },
  "themes": [{ "id": "harbor", "name": "Harbor", "appearance": "dark", "canvas": "#10161c", "accent": "#3fa7d6", "background": "r1" }],
  "themes_dir": "/path/to/data/themes" }
```

- `defaults`: the Environment theme and mode. An empty `theme` with a set time means the standard theme.
- `themes`: the Published themes, each its theme file with its `id`. `background` is the revision of its image, absent without one.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | Reserved id, a file with no colours, a file or image too large, an image of another type |
| 404 | `not_found` | `theme_id` names no Published or built-in theme |
| 502 | `upstream_failed` | Open VSX failed or answered badly |

### `GET /themes`

Scope Read. Returns `ThemesState`.

### `PUT /themes/defaults` · `DELETE /themes/defaults`

Scope Settings. Body `{ theme_id?, theme?, appearance? }`: makes `theme_id` the Environment theme, publishing `theme`
under it first when given, and `appearance` the Environment mode. Delete clears both.

### `PUT /themes/:id` · `DELETE /themes/:id`

Scope Settings. Publishes or removes a Published theme. Removing it also removes its background image, and clears the
Environment theme if it was this theme.

### `GET|PUT|DELETE /themes/:id/background`

Get needs Scope Read. Put and Delete need Scope Settings. The Put body is the image itself.

### `GET /themes/open-vsx?query=&sort=` · `POST /themes/open-vsx/imports`

Scope Settings. Search returns extensions. Import takes `{ id }` and returns the converted theme files.

### WebSocket `themes.changed`

Server to client, `{}`. Fires when a Published theme, a background image or the Environment theme changes, by the API,
the CLI or a change on disk. Clients read `GET /themes` again.

## UI

Settings › Appearance, top to bottom: Theme, Themes, Community themes, Look, Session view, Fonts, Session rows,
Display. The Theme editor is a floating window over any page. The Sessions list draws rows from the Session row
layout. The sidebar's name carries the Environment marker; the composer carries the effort bars and the branch strip.
Every control is from `components/ui`, including the colour picker (HSV, hex, RGB).

## Rejected

- **Themes in `state.db`, shared by every browser**: the operator wants them per browser, like the light/dark choice.
  Published themes cover the machine-wide case.
- **The theme editor as a Settings page**: it has to stay open while the operator moves around the console to see the
  colours in place.

## Glossary

- **Theme**: changed. It now means a named set of colours. Light, Dark and System are the Appearance mode.
- **Appearance mode**, **Custom theme**, **Published theme**, **Environment theme**, **Theme editor**, **Session row
  layout**: added.
