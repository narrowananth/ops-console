# Display size

**Status:** shipped
**Design:** none. A Display section on Accounts & Privacy, above Notifications, with one row and a segmented control;
the Claude accounts popover is wider and its header is one line.

## Problem

The operator sets Chrome's zoom to 80%, 90% or 100% to fit the console on their screen, and has to do it again in every
browser and after a reset. The Claude accounts popover is too narrow for its usage bars, and its "Usage seen" line takes
a second row.

## Behavior

1. Accounts & Privacy has a Display section with a Display size row: Small (80%), Medium (90%) and Large (100%).
2. A browser that never chose starts at Medium. The choice applies at once and is kept by the browser
   (`ops-console-ui-scale` in its local storage), so a reload starts at it with no jump.
3. The size scales the whole console like the browser's zoom: text, buttons, panels and popovers.
4. Menus, tooltips, hover cards, drag handles, the run timeline, image pan and zoom, and the Terminals dock follow the
   pointer at every size. A terminal is drawn at the size's font and its clicks and selections land on the cell under
   the pointer.
5. The Claude accounts popover is 512 pixels wide at Large, as wide as an account's rows need: each percent and its
   reset sit on one line right after the bar, with no blank space before the buttons. Its header holds the title, the
   count, what the last usage read did, Refresh all and the link to Accounts & Privacy on one line.

## Settled

- **How**: CSS `zoom` on the page root; Large sets none. Code that reads the pointer or a box in window pixels converts
  to the console's own before it places or sizes anything (`consolePx`, `consoleRect`, `consoleWindow`). A terminal is
  drawn unzoomed with its font scaled, since xterm measures its own cells.
- **Kept per browser**, as the theme is: no server setting.

## Seams

- **Display size** (browser): 1, 2, 3.
- **Claude accounts popover** (browser): 5.
- The e2e suite runs at Large through its storage state, since its specs measure pixels at the browser's own size.
