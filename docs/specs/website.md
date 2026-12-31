# Website

**Status:** current

opsconsole.org is the project's public home. A visitor learns what Ops Console does, installs it, and reads how to use it. Google's consent screen also needs its home page, privacy policy and terms.

## Behavior

1. `node site/build.mjs` builds the site from `site/` into `site/dist` with no dependencies and no framework. Cloudflare Workers Builds deploys `site/dist` from the `site` branch with `wrangler.jsonc`, and answers a missing page with `404.html`. `scripts/move-site.sh` moves that branch along `main`. A commit that changed the site and not the app goes out when it reaches `main` (`site.yml`). One that changed both waits, with every commit after it, until a stable release holding it is published (`release.yml`).
2. The pages are the home page, the download page (`/download/`), the docs (`/docs/` and one page per entry in `site/pages.mjs`), the release notes (`/releases/`), `/privacy/`, `/terms/` and a 404 page. The build also writes `sitemap.xml`, `robots.txt`, `_headers` and `_redirects`.
3. The site is dark only and has no theme switch. Colours come from the app's dark tokens. Body text keeps WCAG AA contrast, every control shows a focus ring, and motion stops under `prefers-reduced-motion`. The tab shows the light or dark favicon by the OS colour scheme.
4. The home page shows, in order: a version pill linking the release notes, one headline, a short lead, the install box, and links to the Quick start and the docs. Below them sit a drawn product window, seven feature tiles each with an inline SVG icon (four over three on a wide window, no empty cell at any width), and three platform cards. The install box has tabs for macOS and Linux, Windows, Homebrew and Scoop. Copy copies the tab in view, and every command it copies also appears on the Install docs page.
5. The product window is HTML and CSS: the app's sidebar (New Session, Search, Work, Set up, the running and usage cards, Settings) beside a Session where the agent fixes a bug. It carries one translated accessible name, and its contents are hidden from screen readers.
6. The Connectors tile counts the Connectors in `shared/src/connectors.ts`, so the number follows the app.
7. The home and download pages are built in the console's eleven languages: English at the root, the others under their own folder (`/de/`, `/pt-br/`, `/zh/` and so on). Their words live in `site/i18n/<code>.json`. English is the source and the other ten are machine translated. Every language file holds exactly English's keys, with the same tags and placeholders. The docs, release notes and legal pages are in English.
8. Each page's footer has a language menu. On a page built in every language it leads to that page's copy in each language; elsewhere, to each language's home page. Localized pages list every copy with `hreflang` and name the English page as `x-default`. The site never sends a visitor elsewhere by browser language.
9. The download page gives the install command for each OS, the Homebrew and Scoop routes, and the desktop app's installers for each OS and architecture, with the current version. On an ARM Linux or Windows machine, where the browser tells, its arm64 installer is the first button.
10. The docs are ten Markdown files in `site/content/docs/`: `index.md` and nine pages in three sidebar groups. Get started has Install and Quick start. Use the console has Sessions, Repos and pull requests, Monitor and Fix, Connections and integrations, and Servers. Settings and help has Settings and privacy, and Troubleshooting. `site/pages.mjs` lists them in sidebar order, each with its group and the one-line blurb the docs home and `llms.txt` show.
11. Each docs page tells a user what to do and nothing more. The docs hold no diagram, Mermaid block, image of a diagram or em dash.
12. Troubleshooting lists messages by area (install, start, secrets, Administrator access, macOS folder access, Connectors, Servers), each with its fix. Then it says how to report a problem, and ends with a short FAQ.
13. Each docs page has a sidebar marking itself, previous and next links, an On this page list with each h3 under its h2, an Edit this page link on GitHub, an anchor on each heading and a Copy button on each code block. OS tabs in a page pick the reader's OS first and keep one choice across the page. Below 900px the sidebar folds behind a Menu button.
14. The header search reads `search.json`, which indexes every docs page by h2 and h3 section, with anchors that exist on the page.
15. The build writes `llms.txt`, `docs/llms.txt` (every docs page by group, each linking its Markdown), `llms-full.txt` (every page in one file, in sidebar order), and each page's Markdown at `docs/<slug>.md`.
16. Every old docs address in `MOVED` (`site/pages.mjs`) gets a 301 in `_redirects`, with and without its trailing slash, to a page that is built or to the repository on GitHub. A browser keeps the old link's `#section`, so a target keeps the anchors outside links use, such as `#custom-frontend`, which the desktop app opens. Every `opsconsole.org/docs/` link in `PRIVACY.md`, `README.md` and the desktop app lands on a page or a redirect.
17. Release notes load in the visitor's browser from GitHub's releases API, newest first on a timeline, with a filter. Without JavaScript, or when GitHub does not answer, the page links the releases on GitHub.
18. Privacy and terms are built from the root `PRIVACY.md` and `TERMS.md`, so the repo and the site hold one text. A link in them to `PRIVACY.md`, `TERMS.md`, `LICENSE` or `NOTICE` goes to the site page or to GitHub.
19. The site loads nothing from a third party: its own copies of the Archivo and JetBrains Mono fonts, no analytics and no cookies. `_headers` allows scripts, styles and images from the site only, plus one outside request, GitHub's API.
20. Every page links its stylesheet and script with their content hash, so a deploy is never read from a stale cache.

## Settled

- **Host and domain**: Cloudflare, where `opsconsole.org` is registered.
- **Dark only**: one palette is easier to keep polished than two, and it suits a product site. The app keeps its own light and dark themes.
- **A drawn product window**: it follows the current sidebar and needs no image. A screenshot goes stale when a screen changes.
- **Which pages are translated**: the home and download pages only. The docs change with every release, and a stale translation of a how-to does more harm than English.
- **Docs size**: one page per area a user works in. Reference detail that only a developer needs stays in the repository's `CONTRIBUTING.md` and `docs/`.
- **Builds name their folder**: `build(dir)` writes into the folder it is given, `site/dist` by default, so test files that `node --test` runs at once don't delete each other's output.

## Tests

- `site/build.test.mjs`: the Markdown converter; every page built and dark, with the privacy and terms links; the ten docs pages, their groups, and no diagrams or em dashes; every redirect, with and without its slash, landing on a built page; outside docs links landing; the troubleshooting sections and FAQ; no third-party asset and no dead internal link; the Connectors table matching the app; the Monitor, Sessions, Servers and privacy sections; favicons; content hashes; the docs home, sidebar and pager; `search.json`; On this page; the home page's headline, install tabs, product window, seven tiles and three platforms; the download and release pages; and every language file.
- `site/links.test.mjs`: every internal link, asset and anchor on the built site resolves, and every external link is https.
- By hand: Playwright screenshots of the home page at 1440px and 390px, a docs page and the release notes.
