# Viewer pinch zoom

**Status:** shipped
**Design:** none. Extends the Viewer of `output-viewer`.

## Problem

A trackpad pinch does nothing in the Viewer, or worse, zooms the whole console page behind it. An HTML report from a
Session, a wide image, a long Markdown report or a large Mermaid diagram opens at a size the operator cannot read, and the
only way in is a zoom button that exists on diagrams alone. HTML runs in a frame that swallows the pinch. Mermaid diagrams, the file the agent writes most often for a flow, have no way to be
copied out as an image, and a Mermaid block inside a Markdown report cannot be opened at all.

## Behavior

1. A trackpad pinch over an image, an SVG or a drawn Mermaid or Graphviz diagram zooms it around the cursor: the spot
   under the cursor stays under it. Chrome, Edge and Firefox report a pinch as a wheel with Ctrl held, Safari as gesture
   events; both work. Zoom runs from 10% to 800%.
2. A plain wheel or two-finger scroll over the same view moves it. A drag moves it when it is larger than the box. The
   page behind the Viewer does not scroll or zoom meanwhile.
3. A double click goes to Fit when the view is zoomed, and to 100% (around the click) when it is at Fit.
4. With the view focused, `+` zooms in, `-` out, `0` goes to Fit and `1` to 100%.
5. A zoom bar above the view shows `−`, the zoom in percent, `+`, Fit and 100%. A view opens at Fit: all of it in the box,
   never larger than its own size. A box that changes size, as in full screen, keeps Fit at Fit and keeps a zoom inside
   the box.
6. An HTML file has the zoom bar with `−`, the percent, `+` and Fit, and the same keys. A pinch inside the page zooms it
   too: a trackpad pinch over the page changes the zoom as it does on an image. The page lays out as in a window narrower
   by the zoom, and the whole is scaled to fill the box: it reads larger and reflows. A page's own script, inline or
   external, and its event handlers never run, as before.
7. A PDF has the zoom bar with `−`, the percent, `+` and Fit, and the same keys. The bar scales the frame as it does an
   HTML page's. The browser's own PDF viewer inside the frame still takes a pinch over the PDF itself.
8. A diagram has Copy as SVG and Copy as PNG beside the zoom bar. The SVG is the drawing's text. The PNG is the drawing at
   twice its size on a white background. Each button shows Copied or Not copied for 1.5 seconds, as the other Copy
   buttons do. A diagram also has Full screen, which fills the display with the diagram and its bar; Escape leaves it.
9. A fenced block in a Markdown file has Expand beside Copy under the rule of the Viewer's code blocks (`output-viewer`
   Behavior 10), so a `mermaid` block opens as a diagram over the file. Escape closes the diagram and leaves the file open.
10. Markdown, JSON (the tree, the Result table and the parse error), CSV and TSV, and every Source view (text, logs, code)
    zoom by a pinch, the zoom bar and the keys, from 50% to 300%. The text changes size, so it reflows to the box and stays
    sharp; the spot under the cursor stays where it was; a plain wheel scrolls. Fit and 100% are one. A table's row count
    and the bar's buttons keep their size.
11. A video scales as an image does: a pinch, the wheel, the bar and the keys. It has no drag, so its controls take their
    clicks. Audio has nothing to zoom.
12. A pinch never zooms the console page, anywhere in the Viewer: over the header, a file with no preview and the dimmed
    page included. Over a frame, that frame's document gets the pinch first: an HTML page forwards it (6) and the browser's
    PDF viewer handles it itself.
13. What must not regress: Rendered and Source, Copy, Download, Close and Escape on every type; a diagram that does not
    parse shows the message and its source with no zoom bar; a file over 2 MB shows its source; the tree, table and
    Markdown draw as before at 100%; nothing the agent wrote runs script or loads a remote address.

## Settled

- **One pan and zoom for images, SVG and diagrams**: the image sits in a box and moves by a CSS transform. The math is a few
  pure functions; no library.
- **Pinch events**: Ctrl wheel zooms by `exp(-deltaY / 100)`, with one wheel step capped, so a mouse wheel with Ctrl held
  moves in firm notches and a trackpad pinch stays smooth. Safari's gesture events zoom from the view the gesture began on.
- **HTML scaling**: the frame sits in a wrapper that is scaled, and the frame is sized to the box divided by the zoom.
  The zoom is a reflow, as a browser's page zoom is, so no point under the cursor is held; the forwarder sends no position.
- **HTML pinch**: a pinch inside the frame goes to the frame's own document, so the console puts one small script at the top
  of the page the frame loads. It listens for a Ctrl wheel and Safari's gesture events, stops their default and posts the
  wheel's `deltaY` and `deltaMode`, or the gesture's `scale`, to the console. The console zooms only on a message from that
  frame's own window, in one of those two shapes, with the numbers clamped by the same pinch factor and range as an image.
- **The frame loads a copy**: the file with that script and its CSP in front. Download and Source use the file as it is.
  A page with no doctype draws in standards mode, because the copy opens with `<!doctype html>`.
- **Text zoom is the CSS `zoom` of the content**, not a transform: the text lays out again at the new size, so it reflows
  and stays sharp. Firefox has had `zoom` since 126. A scroll box keeps the content point under the cursor in place; the
  browser's own scroll anchoring is off there.
- **PDF**: the browser's PDF viewer is a separate frame the page cannot listen into, and a cover over it would take its
  clicks and scroll, so a pinch over the PDF is the browser's. The PDF has the bar, which drives the frame the way the HTML
  view's does, so zoom works in every browser whatever its viewer does with a pinch. The Viewer stops the page's own zoom
  wherever it can listen.
- **Video has no drag**: a drag would take the clicks of the controls.
- **A fenced block's Viewer opens on the page's body**, not under the block: a block inside zoomed text would inherit the
  zoom, and the Viewer would open at 165%.
- **Fit never enlarges**: a small image opens at its own size, centred.
- **Zoom is not kept**: a file opens at Fit each time.
- **An SVG with no size of its own** is drawn in an 800 by 600 box and fitted from there.
- **Expand for every drawn language in a Markdown file**, as in a message, so one rule covers both.

## Not required

- **A held point under the cursor in an HTML page**: the page reflows, and its scroll position is the page's own.
- **Two-finger pinch on a touch screen**: a one-finger drag pans; the zoom bar and buttons zoom.
- **Zoom for audio**: it has a control strip and nothing to enlarge.
- **A pinch over a PDF zooming only the PDF in every browser**: the browser's viewer decides; the bar always works.
- **Full screen where the browser has no Fullscreen API**: the button is absent.
- **A remembered zoom or position** between opens of a file.

## Safety

The frame's `sandbox` goes from empty to `allow-scripts`, and nothing else is added: never `allow-same-origin`. The page
keeps an opaque origin, so no script in it can reach the console's page, the daemon, the token or any storage, and it has
no form and no top navigation. A script runs only if the frame's CSP admits it, and the CSP admits one: `script-src` is the
SHA-256 of the forwarder's exact text, with no `unsafe-inline`, no `unsafe-eval` and no host. The page's own inline scripts,
external scripts and event handlers match no hash and are blocked, as is every request, since `default-src 'none'` and
the other directives are as they were. The CSP is given twice: as the frame's `csp` attribute, which Chrome and Edge
enforce, and as a `<meta>` in front of the file's first byte, which every browser enforces; a CSP the file adds can only
narrow it. The forwarder reads a wheel's or a gesture's numbers and posts them. It takes no input, and a page that cannot
run script cannot make it say more. The console takes a message only from that frame's window, reads it with a schema, and
uses it for a zoom level and nothing else. A `<meta http-equiv="refresh">` in the file is made inert in the copy
the frame loads, since a page the frame moved to on its own would run its own script; a link the operator clicks still
opens in the frame, and that page may run its own script there, inside the same sandbox: an opaque origin with no
way to the console, its storage or the daemon. Copy as SVG and Copy as PNG put the drawing already on the page on the clipboard,
on the operator's click. The agent's reach is the same.

## UI

- **Viewer**: every type that has something to zoom has the zoom bar over its content. Images, SVG, diagrams and video fill
  the body with a box that holds the drawing. A grab cursor shows
  where the view can be dragged. The focused box has an outline. HTML has the zoom bar over its frame, and a pinch over the
  frame zooms it.
- States: HTML also shows Opening while the frame's copy is made, and an error line if the browser cannot make it.
- **Diagram bar**: Copy as SVG, Copy as PNG and Full screen at the right end of the zoom bar.
- **Text bar**: Markdown, JSON, CSV, TSV and Source have the bar with `−`, the percent, `+` and Fit; JSON also has Expand all
  and Collapse all at its end. A scroll box holds the text, and takes focus for the keys.
- States: Opening, Drawing, Could not draw (message with source, no bar), Could not open (error line).

## Rejected

- **A pan and zoom library**: a dependency for under a hundred lines of math.
- **Zooming by resizing the image in a scrolling box**, as diagram zoom did: keeping the cursor spot fixed needs scroll
  arithmetic, and the browser's scroll fights a drag.
- **A CSS transform for text**: it scales a bitmap of the lines without wrapping them again, so a large zoom blurs and runs
  off the box.
- **Zoom bar only for HTML**: the first version. A pinch is how the operator zooms everywhere else, and a bar alone feels broken.
- **`allow-same-origin` with the forwarder, or the file's own scripts allowed**: lets the page reach the console. The
  Viewer never grants it.
- **A hash-less `script-src 'unsafe-inline'`**: lets every inline script of the file run.
- **Putting the pinch on an overlay above a frame**: it would take the page's own clicks and scroll, and CSS cannot cover
  only a Ctrl wheel.

## Glossary

- **Viewer**: the popup over the page that opens an attached file, an Output file or a message's code block, rendered by
  type with a Source toggle, zoomable by trackpad pinch wherever it has something to enlarge, and never runs the file's
  script.

## Seams

- **Viewer zoom** (browser, against a mocked outputs API): 1 to 8, 10 to 13.
- **Code block Expand** (browser): 9.

## Out of scope

- Touch-screen pinch and a remembered zoom. Each is its own spec.
