# HTML in Markdown, drawn like GitHub and Bitbucket

**Status:** shipped
**Design:** none. Pull requests page as in `design/ops-console-sidebar.html`; tables, images and folds take the look of the console's Markdown tables.

## Problem

Bots write their pull request comments in HTML. A Cloudflare Workers comment on the Pull requests page shows as text:
`<table> <thead> <tr> <th align="left">Worker</th>…`, `<img src=…>`, `<sub>Updated: <relative-time …>`. GitHub and
Bitbucket draw that HTML as a table, an image and a link. Its base64 `[cloudflare-bot-data]` line is one unbroken word and
pushes the comment wider than its column. The console had two Markdown renderers, one for messages and pull requests and
one for the Viewer, and neither drew HTML.

## Behavior

1. Every place the console draws Markdown uses one renderer: a pull request's description and comments, an agent
   message, a sent message with no mentions, a Report, a question, an Alert's report, release notes and a Markdown file
   in the Viewer.
2. The renderer draws GitHub-flavoured Markdown and the HTML GitHub allows in a comment: tables (`thead`, `tbody`, `tr`,
   `th`, `td`, with `align`, `colspan`, `rowspan`), links, images, `details` and `summary`, `sub`, `sup`, `br`, `hr`,
   `p`, `div`, `span`, `code`, `pre`, `em`, `strong`, `b`, `i`, lists, `blockquote`, headings, `kbd`, `picture` and
   `source`.
3. HTML that opens in one block and closes in another nests as on GitHub: a `<details>` with Markdown inside, then
   `</details>` after a blank line, is one fold.
4. An unknown tag shows its text: `<relative-time>` reads as the date it holds. A name HTML does not know, as in
   `Promise<void>` or `Vec<u8>`, stays text.
5. A link opens in a new tab with no referrer, or in the Session's Browser panel when it points at a page on this Mac,
   as links in messages already do. Only http, https and mailto links are links; any other keeps its text and loses its
   address. An address is written out in full, so `http:api` is `http://api/` and never resolves against the console.
6. An image loads when its address is http or https, with its `width` and `height`, no referrer, and no wider than
   its column. Any other image is dropped.
7. A table has a border on every cell and scrolls sideways inside the comment when it is wider than the column. A code
   block keeps its Copy button, and Expand for a language the Viewer draws.
8. A long word wraps inside the comment. No comment, description or message makes the page scroll sideways.
9. What must not regress: Markdown tables, task lists, code blocks with Copy and Expand, a table row still streaming in,
   mention chips in a sent message, and the Viewer's parse limits on a hostile 2 MB file.

## Settled

- **One parser, then the browser's HTML parser**: the console's own Markdown parser turns Markdown into HTML and keeps
  raw HTML as it is. DOMPurify parses the whole string in a detached document and sanitises it. The renderer then
  builds React elements from the result, tag by tag. Raw HTML nests across blocks because the browser parses it in one
  pass.
- **DOMPurify**: it was already in the lockfile through Mermaid and is now a direct dependency of the frontend.
- **Two layers**: DOMPurify keeps the allowed tags and attributes. The React builder then keeps only the attributes
  each tag needs and checks every address again, so a tag or address has to pass both.
- **Images load**: the operator wants comments as GitHub shows them. GitHub proxies images; the console loads them
  directly, with no referrer.

## Not required

- **Link reference definitions** (`[name]: address`): they show as text, as before. The bot's data line is one of them
  and wraps.
- **Image proxying**: the image's host sees the operator's address, as when they open the link.
- **Dark-mode images**: a `<picture>`'s `<source media>` is kept, and the browser picks by its own scheme.
- **Indented code blocks** and a table rule's column alignment: not drawn, as before.
- **Blocking images at this Mac's addresses**: an image at `http://localhost:…` loads like any other, a plain GET.

## Safety

Text from a pull request, a bot or the agent is untrusted. No script runs and no style applies. `script`, `style` and
`iframe` are dropped with their contents. `object`, `embed`, `form`, `input` and any other tag not in the list are
dropped and their text kept. `on*` handlers and `style` attributes are dropped. A link is http, https or mailto; an image
or `srcset` is http or https; `javascript:` and `data:` addresses never reach the page. Parsing happens in a detached
document, so nothing loads before the renderer checks the address. The output is React elements inside the comment's
own box, and HTML in it cannot change the rest of the page. No change to the daemon, the agent's reach or any
Connection.

## UI

Pull requests (Description, Activity), Sessions (messages, Reports, questions), Health (an Alert's report), Updates
(release notes), the Viewer (Markdown files). States: as each page had them.

## Rejected

- **`marked` with DOMPurify**: `marked` is also in the lockfile, but the Viewer's hostile 2 MB inputs ran past five
  minutes in it, where each must parse in under a second.
- **`react-markdown` with `rehype-raw` and `rehype-sanitize`**: many new packages (unified, micromark, the mdast and hast
  utilities) for a parser the console already has.
- **`dangerouslySetInnerHTML` of the sanitised HTML**: it loses the console's links that open in the Browser panel and
  its code blocks with Copy and Expand.

## Seams

- **Browser** (`frontend/e2e/pr-html-rendering.spec.ts`, Git host faked): 2 to 8 on a bot comment and a description.
- **Viewer** (`frontend/e2e/output-viewer.spec.ts`): 1, 2, 5, 6 on a Markdown file.
- **Parser limits** (`frontend/e2e/viewer-parsers.spec.ts`): 9, with tags, quotes and comments that never close.
- **Regression**: 9 by the existing tests.
