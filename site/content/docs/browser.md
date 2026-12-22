# Browser panel

Run your app, look at it with the agent, and debug it with Chrome's DevTools, all inside a Session.

## Use the Browser panel

The Browser panel shows the Session's own Chrome tabs. You and the agent drive the same tabs. The agent opens pages only on `localhost`; you can type any address.

| Control | Does |
| ------- | ---- |
| Address field | Opens the address you type. `mod+l` puts the cursor there |
| Reload | Loads the page again. `mod+r` while the page has the focus |
| New tab | Opens another tab in the Session. `mod+t` while the panel is open |
| Open in a window | Moves the tab into a window of its own |
| Open in your browser | Opens the address in your own browser |
| Clear this Session's cookies | Starts the Session's tabs fresh |

A tab the agent opened says so on its tab. `mod+shift+j` shows or hides the panel, and `mod+alt+e` widens it over the conversation.

It needs Google Chrome (or Chromium on Linux). Set `OPS_CONSOLE_CHROME_PATH` to use another.

## Try another device size

Device sets the page size: the panel's own, or one of iPhone SE, iPhone 14 Pro Max, Pixel 7, iPad Mini, Desktop 1440×900 and Desktop 1920×1080. Type a width and height for any other size, and turn a phone or tablet on its side.

## Point the agent at an element

1. Press Pick an element.
2. Click the element on the page.
3. It becomes a chip in your message, carrying its selector, text and styles.

Typed values, passwords and cookies are never taken.

## Open DevTools

Press Inspect for Chrome's DevTools: Elements, Console, Sources, Network, Application and Memory. Dock them under or beside the page, or open them in a window.

## Open a local server

Local servers lists the servers your Session started. Click one to open it in a tab. A process that listens opens its page in the panel by itself; see [Terminals](/docs/terminal/).

## Upload a file to a page

When a page asks for a file, the panel says so. Pick one from this computer, or drop it on the panel.
