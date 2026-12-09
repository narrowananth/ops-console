# Alert click-through and themed favicon

**Status:** shipped
**Design:** none. The tab icon copies the sidebar logo in each theme.

## Problem

A desktop alert such as "Recovered: pg-local" tells the operator that something changed, and a click on it does
nothing. They find the console's tab, then the page, by hand.

The tab's icon stays the light theme's bright tile with a white glyph when the console is dark. The sidebar logo turns
a muted tile with a dark glyph there, so the tab looks like another app's.

## Behavior

1. A click on a desktop alert brings the console's tab to the front, opens the page of what the alert is about in that
   tab, and closes the alert.
2. A run alert (Needs you, a run that ended, Finished) opens its Session on the Sessions page.
3. A health alert opens what broke or answers again: the Connector or MCP server open beside the Integrations list. A
   Connection's alert opens the Sessions page, where the operator asks the agent to fix it.
4. The test alert in Notifications only brings the tab to the front. The page stays where it is.
5. A newer alert about the same Session, Connector or MCP server takes the older one's place: a Recovered alert replaces
   the failing one. Every Connection alert opens the Sessions page, so a newer one about any Connection takes the place
   of the last. The newer alert still pops up.
6. When an alert shows is unchanged: switched on, allowed by the browser, and the tab not in front.
7. The tab's icon matches the sidebar logo in the console's theme: the bright tile with a white glyph in light, the
   muted tile with a dark glyph in dark. It changes when the operator switches the theme. On load it follows the stored
   choice, or the Mac's appearance when there is none.
8. The installed daemon serves both icons with the rest of the UI.

## Settled

- **Tag**: an alert's tag is the address of the page it opens, so one page has one alert at a time. The test alert has
  a tag of its own.
- **Renotify**: every alert sets Chrome's `renotify`, so a replacement pops up instead of swapping in silently. Other
  browsers ignore it.
- **`health.changed`**: unchanged. Its `target` and `id` name the page; an MCP server's `id` is its name, and a
  Connection's target alone names the Sessions page.
- **Icons**: two SVGs drawn from the logo, one in the light theme's accent and on-fill colours, one in the dark
  theme's. The page points the icon link at the one for the theme.

## Not required

- **The right icon before the page's script runs**: a dark console shows the light icon for the moment before the
  theme applies.
- **A click after the tab closed**: the alert has no page to open. Opening a new tab would need a service worker, and
  the console has none.
- **A Session, Connector or MCP server that is gone**: the page opens with nothing picked.

## Safety

No change. A click opens a page of the console; it reads and sends nothing new.

## UI

Every desktop alert, Send a test alert in Notifications on Accounts & Privacy, and the browser tab's icon. No loading,
empty or error state.

## Rejected

- **One icon with a `prefers-color-scheme` rule inside**: it follows the Mac's appearance, not the theme picked in the
  console.
- **The Integrations list for a Connector or MCP server's alert**: the operator would look for the item a second time.

## Seams

- **Run alerts and the test alert** (browser): 1, 2, 4.
- **Health alerts** (browser): 1, 3, 5, 6.
- **Tab icon** (browser): 7, 8.

## Out of scope

- Alerts for a pull request or a Monitor Alert: the console raises none today. Their own spec when it does.
