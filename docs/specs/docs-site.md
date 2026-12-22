# Docs site: every feature, eleven languages, a download page and llms.txt

**Status:** shipped
**Design:** none. The pages keep the layout `docs/specs/website.md` set; the footer gains a language menu and a
Download link, and the header's Install button leads to the download page.

## Problem

opsconsole.org documented 24 pages and left out much of what the console does: keyboard shortcuts, appearance and
themes, secrets, terminals, diffs, Remote access and paired devices, managed policy, and an FAQ. The home page was in
English only, though the console ships in eleven languages. There was no page per OS for getting the app, and agents
had no `llms.txt` to read the docs from.

## Behavior

1. The docs have 54 pages in eight sidebar groups: Get started, Work with the agent, Agents and accounts, Repos and
   code, Services and data, Your machine, Customize and Reference. `site/pages.mjs` lists them in sidebar order, each
   with its group and the one-line blurb the docs home and `llms.txt` show. Adding a page means writing
   `site/content/docs/<slug>.md` and adding its entry there.
2. New pages cover plan mode, rewind, diffs, subagents, handoffs, the Viewer, Repos, worktrees, source control,
   account settings, text generation, keyboard shortcuts, the Session list, the Composer, approvals, the Browser panel
   and Terminals as two pages, MCP Servers, automatic checks, usage, notifications, appearance, themes, diagnostics,
   background work, secrets, managed policy, Remote access and devices, Settings, the FAQ, and an Issues page that
   says what to do until a fix ships.
3. Remote access is documented on its own page (routes, pairing a device, Scopes, approval for new devices, paired
   devices, the Tailscale card), on the CLI page (`ops-console remote`, `pair`, `devices`, `up --lan`), on Safety
   (the server listens on loopback unless Remote access is on, as ADR 0003 says), and on the home page.
4. The home page and a new download page (`/download/`) are built in the console's eleven languages: English at the
   root, the other ten under their own folder (`/de/`, `/pt-br/`, `/zh/` and so on). Docs, release notes and the legal
   pages stay in English. The messages live in `site/i18n/<code>.json`; English is the source and the other ten are
   machine translated. A message a language file lacks falls back to English.
5. Every page's footer has a language menu. On a page built in every language it leads to that page's copy in each
   language; elsewhere it leads to each language's home page. Localized pages list every copy with `hreflang` and name
   the English page as `x-default`.
6. The download page gives the install command for macOS and Linux and for Windows (PowerShell), the Homebrew and
   Scoop routes, and the desktop app, with the current version.
7. The build writes `llms.txt` (what Ops Console is and its official addresses), `docs/llms.txt` (every docs page by
   group, each linking its Markdown), `llms-full.txt` (every page in one file, in sidebar order), and each page's
   Markdown beside it at `docs/<slug>.md`.
8. A page that moved keeps its old address: the build writes `_redirects` with a 301 from each old path in `MOVED`
   to the new one (`/docs/browser-and-terminals/` goes to `/docs/browser/`).
9. Tests check that every language file holds exactly the English keys with the same tags and placeholders, that
   every localized page is built with its `lang` and `x-default`, that every internal link and anchor on the built
   site resolves, and that the Remote access, CLI and Safety pages cover the features above.

## Settled

- **Which pages are translated**: the home and download pages only. The docs change with every release, and a stale
  translation of a how-to does more harm than English.
- **Machine translation**, checked by tests for keys, markup and placeholders rather than by a reader.
- **No language redirect**: the site never sends a visitor elsewhere by browser language. The language menu is the
  only switch, so every address shows the same page to everyone.
- **Builds name their folder**: `build(dir)` writes into the folder it is given, `site/dist` by default, so test
  files that `node --test` runs at once don't delete each other's output.

## Seams

- **Docs pages** (`site/pages.mjs`, `site/content/docs/`): 1, 2, 3.
- **Languages** (`site/i18n.mjs`, `site/i18n/`, `site/build.mjs`): 4, 5.
- **Download page** (`site/content/download.html`): 6.
- **Agent files and redirects** (`site/build.mjs`): 7, 8.
- **Tests** (`site/build.test.mjs`, `site/links.test.mjs`): 9.
