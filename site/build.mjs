// Builds the opsconsole.org site into site/dist: `node site/build.mjs`. No dependencies.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fill, LOCALES, localeHref, messages } from './i18n.mjs';
import { DOCS, MOVED } from './pages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
export const ORIGIN = 'https://opsconsole.org';
export const REPO = 'https://github.com/narrowananth/ops-console';

export { DOCS };

const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const slugify = (text) =>
  text
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** The sidebar groups, in order, each with its pages. */
const GROUPS = [...new Set(DOCS.map((doc) => doc.group))].map((group) => ({
  group,
  id: slugify(group),
  docs: DOCS.filter((doc) => doc.group === group),
}));

/** Inline Markdown: code, links and bold. `href` rewrites a link target. */
function inline(text, href) {
  const codes = [];
  let out = text.replace(/`([^`]+)`/g, (_m, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\uE000${codes.length - 1}\uE000`;
  });
  out = escapeHtml(out)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, target) => `<a href="${escapeHtml(href(target))}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/&lt;kbd&gt;(.*?)&lt;\/kbd&gt;/g, '<kbd>$1</kbd>');
  return out.replace(/\uE000(\d+)\uE000/g, (_m, i) => codes[Number(i)]);
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

/** A line that opens an HTML block: a block tag at the start of the line, such as the docs' callouts and OS tabs. */
const HTML_BLOCK = /^<\/?(div|details|summary|figure|figcaption|section|aside)(\s[^>]*)?>/;

/**
 * Markdown to HTML: headings, paragraphs, lists, tables, fenced code, block quotes, rules, and HTML blocks, which run
 * as written up to the next blank line, so Markdown between their tags still renders. `<kbd>` works inline; any other
 * inline tag is escaped. Headings get ids, a repeated one with `-2`, `-3` after it, so every anchor finds its own
 * heading. Returns the HTML and the headings found.
 */
export function markdown(source, href = (target) => target) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const headings = [];
  const used = new Map();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').startsWith('```')) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      html.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const base = slugify(heading[2]);
      const seen = (used.get(base) ?? 0) + 1;
      used.set(base, seen);
      const id = seen === 1 ? base : `${base}-${seen}`;
      headings.push({ level, id, text: heading[2].replace(/`/g, '') });
      html.push(`<h${level} id="${id}">${inline(heading[2], href)}</h${level}>`);
      i += 1;
      continue;
    }
    if (HTML_BLOCK.test(line)) {
      while (i < lines.length && (lines[i] ?? '').trim() !== '') {
        html.push(lines[i] ?? '');
        i += 1;
      }
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      html.push('<hr>');
      i += 1;
      continue;
    }
    if (line.trim().startsWith('|') && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) {
        rows.push(cells(lines[i] ?? ''));
        i += 1;
      }
      const th = head.map((cell) => `<th>${inline(cell, href)}</th>`).join('');
      const tr = rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell, href)}</td>`).join('')}</tr>`).join('');
      html.push(`<div class="table"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i] ?? '')) {
        body.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i += 1;
      }
      html.push(`<blockquote><p>${inline(body.join(' '), href)}</p></blockquote>`);
      continue;
    }
    const list = /^(\s*)([-*]|\d+\.)\s+/.exec(line);
    if (list) {
      const ordered = /\d/.test(list[2] ?? '');
      const items = [];
      while (i < lines.length) {
        const row = lines[i] ?? '';
        const start = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(row);
        if (start) {
          items.push(start[2] ?? '');
        } else if (/^\s{2,}\S/.test(row) && items.length > 0) {
          items[items.length - 1] += ` ${row.trim()}`;
        } else {
          break;
        }
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      html.push(`<${tag}>${items.map((item) => `<li>${inline(item, href)}</li>`).join('')}</${tag}>`);
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^(#{1,4}\s|```|>\s?|\s*([-*]|\d+\.)\s|\s*\|)/.test(lines[i] ?? '') &&
      !HTML_BLOCK.test(lines[i] ?? '')
    ) {
      para.push((lines[i] ?? '').trim());
      i += 1;
    }
    if (para.length === 0) {
      para.push(line.trim());
      i += 1;
    }
    html.push(`<p>${inline(para.join(' '), href)}</p>`);
  }
  return { html: html.join('\n'), headings };
}

/** The first heading's text and the first paragraph's, as a page title and description. */
function summary(source) {
  const title = /^#\s+(.*)$/m.exec(source)?.[1]?.replace(/`/g, '') ?? '';
  const first = source
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '' && !/^(#|\||```|>|[-*]\s|\d+\.\s)/.test(line));
  const description = (first ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '');
  return { title, description };
}

/** The text between `start` and the next `end` in `source`, or an error naming what the build could not find. */
function block(source, start, end, file) {
  const from = source.indexOf(start);
  if (from === -1) throw new Error(`site build: ${file} has no ${start}`);
  return source.slice(from, source.indexOf(end, from));
}

/**
 * The Connectors in the groups of the Integrations page, read from the app's own source so the home page lists what
 * the app does: names and routes from `shared/src/connectors.ts`, groups from `frontend/src/integrations/groups.ts`.
 * A Connector no group names goes in the last group, as in the app.
 */
export async function connectorGroups() {
  const connectorsFile = 'shared/src/connectors.ts';
  const groupsFile = 'frontend/src/integrations/groups.ts';
  const source = await read(path.join(root, connectorsFile));
  const groupsSource = await read(path.join(root, groupsFile));
  const pairs = (text) =>
    new Map([...text.matchAll(/\[ConnectorId\.(\w+)\]:\s*'([^']+)'/g)].map(([, id, v]) => [id, v]));
  const names = pairs(block(source, 'export const CONNECTOR_NAMES', '};', connectorsFile));
  const via = pairs(block(source, 'export const CONNECTOR_VIA', '};', connectorsFile));
  const groups = [
    ...block(groupsSource, 'export const SERVICE_GROUPS', '];', groupsFile).matchAll(
      /\{\s*id:\s*ServiceGroup\.(\w+),\s*title:\s*'([^']+)',\s*sub:\s*'([^']+)'\s*\}/g,
    ),
  ].map(([, key, title, sub]) => ({ key, id: slugify(title), title, sub, connectors: [] }));
  const members = block(groupsSource, 'const MEMBERS', '};', groupsFile);
  const placed = new Set();
  for (const [, key, list] of members.matchAll(/\[ServiceGroup\.(\w+)\]:\s*\[([^\]]*)\]/g)) {
    const group = groups.find((item) => item.key === key);
    for (const [, id] of list.matchAll(/ConnectorId\.(\w+)/g)) {
      group?.connectors.push({ name: names.get(id), via: via.get(id) });
      placed.add(id);
    }
  }
  for (const [id, name] of names) {
    if (!placed.has(id)) groups.at(-1)?.connectors.push({ name, via: via.get(id) });
  }
  if (names.size === 0 || groups.length === 0) throw new Error('site build: found no Connectors or no groups');
  return groups.filter((group) => group.connectors.length > 0);
}

/** Tags stripped and whitespace folded: the text a search matches. */
const plain = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** A docs page cut at its h2 and h3 headings, for the search index: each part's heading, anchor and text. */
export function sections(html, title) {
  const parts = html.split(/(?=<h[23] id=")/);
  return parts
    .map((part, index) => {
      const heading = /^<h[23] id="([^"]+)">([\s\S]*?)<\/h[23]>/.exec(part);
      return {
        heading: heading ? plain(heading[2]) : index === 0 ? title : '',
        id: heading?.[1] ?? '',
        text: plain(heading ? part.slice(heading[0].length) : part.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, '')),
      };
    })
    .filter((part) => part.text !== '' || part.id !== '');
}

/** Sends a link in the repo's own Markdown to its place on the site or on GitHub. */
export function siteHref(target) {
  const known = {
    'PRIVACY.md': '/privacy/',
    'TERMS.md': '/terms/',
    LICENSE: `${REPO}/blob/main/LICENSE`,
    NOTICE: `${REPO}/blob/main/NOTICE`,
  };
  return known[target] ?? target;
}

/** The header's icon links, right of the wordmark: each an icon with its name as tooltip and accessible name. */
const ICON = (paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
const NAV = [
  {
    href: '/docs/',
    key: 'docs',
    icon: ICON(
      '<path d="M4 19.5V5a2 2 0 0 1 2-2h14v15H6a2 2 0 0 0-2 2zm0 0A2 2 0 0 0 6 21.5h14"/><path d="M9 7.5h7"/>',
    ),
  },
  {
    href: '/releases/',
    key: 'releases',
    icon: ICON('<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.25"/>'),
  },
  {
    href: REPO,
    label: 'GitHub',
    icon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.27 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5z"/></svg>',
  },
];

const FOOTER = [
  ['docs', '/docs/'],
  ['download', '/download/'],
  ['releases', '/releases/'],
  ['GitHub', REPO],
  ['privacy', '/privacy/'],
  ['terms', '/terms/'],
];

/** The app's logo. Its colours come from the theme, as in the app's sidebar, so it changes with the theme button. */
const LOGO =
  '<svg class="logo" width="28" height="28" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect class="logo-tile" width="32" height="32" rx="7"/><path class="logo-chevron" d="M8 9.5l7 6.5-7 6.5"/><rect class="logo-mark" x="17" y="20" width="8" height="3.2"/><rect class="logo-mark" x="25" y="4" width="3" height="3"/></svg>';

const SUN =
  '<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON =
  '<svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

const GLOBE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';

/** Each stylesheet and script's content hash, set by `build`, so a changed file is fetched fresh past any cache. */
const versions = new Map();

/** An asset's address with its content hash, when the build has read it. */
const asset = (name) => `/assets/${name}${versions.has(name) ? `?v=${versions.get(name)}` : ''}`;

/**
 * The footer's language menu: each language's copy of `page` when the page is built in every language, else each
 * language's home page. The page's own language is marked.
 */
function languageMenu(locale, page, t) {
  const current = LOCALES.find((entry) => entry.code === locale) ?? LOCALES[0];
  const items = LOCALES.map(
    ({ code, lang, name }) =>
      `<li><a href="${localeHref(code, page ?? '/')}" hreflang="${lang}" lang="${lang}"${code === locale ? ' aria-current="true"' : ''}>${escapeHtml(name)}</a></li>`,
  ).join('');
  return `<details class="lang"><summary>${GLOBE}<span class="sr-only">${escapeHtml(t.language)}: </span>${escapeHtml(current.name)}</summary><ul>${items}</ul></details>`;
}

/**
 * One full page around `body`. `url` is the page's path, such as `/docs/install/`. `locale` sets the page's language
 * and the words of its header and footer. `page`, for a page built in every language, is its English address: the
 * head then lists each language's copy, and the language menu leads to them.
 */
export function layout({ title, description, url, body, bodyClass = '', locale = 'en', page = null }) {
  const t = messages(locale).layout;
  const lang = LOCALES.find((entry) => entry.code === locale)?.lang ?? 'en';
  const full = title.includes('Ops Console') ? title : `${title} · Ops Console`;
  const nav = NAV.map(({ href, key, label, icon }) => {
    const name = key ? t[key] : label;
    return `<a class="icon-button" href="${href}" title="${name}" aria-label="${name}"${url.startsWith(href) && href !== REPO ? ' aria-current="page"' : ''}>${icon}</a>`;
  }).join('');
  const footLinks = FOOTER.map(
    ([key, href]) => `<a href="${href === '/download/' ? localeHref(locale, href) : href}">${t[key] ?? key}</a>`,
  ).join('');
  const alternates = page
    ? `${LOCALES.map(
        ({ code, lang: tag }) => `\n<link rel="alternate" hreflang="${tag}" href="${ORIGIN}${localeHref(code, page)}">`,
      ).join('')}\n<link rel="alternate" hreflang="x-default" href="${ORIGIN}${page}">`
    : '';
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(full)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${ORIGIN}${url}">${alternates}
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg" media="(prefers-color-scheme: light)">
<link rel="icon" type="image/svg+xml" href="/assets/favicon-dark.svg" media="(prefers-color-scheme: dark)">
<script src="${asset('theme.js')}"></script>
<link rel="preload" href="/assets/fonts/archivo-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('styles.css')}">
<meta property="og:title" content="${escapeHtml(full)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${ORIGIN}${url}">
<meta property="og:type" content="website">
<meta property="og:image" content="${ORIGIN}/assets/logo.png">
<script src="${asset('site.js')}" defer></script>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
<a class="skip" href="#main">${t.skip}</a>
<header class="top">
  <div class="wrap top-row">
    <a class="brand" href="${localeHref(locale, '/')}">${LOGO}<span>Ops Console</span></a>
    <div class="top-actions">
      <button class="search-open" type="button" data-search-open hidden title="${t.searchDocs}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span class="search-label">${t.searchDocs}</span><kbd aria-hidden="true">/</kbd></button>
      <nav class="nav" aria-label="${t.main}">${nav}</nav>
      <button class="icon-button" type="button" data-theme-toggle aria-pressed="false" aria-label="${t.darkTheme}" title="${t.darkTheme}">${SUN}${MOON}</button>
      <a class="button primary small" href="${localeHref(locale, '/download/')}">${t.install}</a>
    </div>
  </div>
</header>
<dialog class="search" aria-label="${t.searchTheDocs}" data-search="/search.json">
  <div class="search-box">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input type="text" role="combobox" aria-expanded="false" aria-controls="search-results" aria-autocomplete="list" aria-label="${t.searchTheDocs}" placeholder="${t.searchTheDocs}" autocomplete="off" spellcheck="false">
    <button type="button" class="search-close" data-search-close><kbd>Esc</kbd><span class="sr-only">${t.closeSearch}</span></button>
  </div>
  <ul class="search-results" id="search-results" role="listbox" aria-label="${t.results}"></ul>
  <p class="search-status" aria-live="polite" data-idle="${t.searchIdle}">${t.searchIdle}</p>
</dialog>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot-row">
    <a class="brand" href="${localeHref(locale, '/')}">${LOGO}<span>Ops Console</span></a>
    <nav class="foot-links" aria-label="${t.footer}">${footLinks}</nav>
    ${languageMenu(locale, page, t)}
    <p class="foot-note">${t.footNote}${locale === 'en' ? '' : ` ${t.docsInEnglish}`}</p>
  </div>
</footer>
</body>
</html>
`;
}

/** The folder the build in progress writes to. */
let out = path.join(here, 'dist');

async function write(file, content) {
  const target = path.join(out, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

const read = (file) => readFile(file, 'utf8');

/** The docs sidebar, grouped. Below 900px it folds away behind the Menu button `docsBody` puts above it. */
function docsSide(slug) {
  const groups = GROUPS.map(
    ({ group, id, docs }) =>
      `<div class="side-group" role="group" aria-labelledby="side-${id}"><p class="side-label" id="side-${id}">${escapeHtml(group)}</p>${docs
        .map(
          ({ slug: other, title }) =>
            `<a href="/docs/${other}/"${other === slug ? ' aria-current="page"' : ''}>${escapeHtml(title)}</a>`,
        )
        .join('')}</div>`,
  ).join('');
  return `<nav class="docs-side" id="docs-side" aria-label="Docs">${groups}</nav>`;
}

const MENU =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';

/**
 * The docs grid: sidebar, `article`, and the page's own sections when it has more than one, each h2 with its h3s
 * under it. `source` names the Markdown file the "Edit this page" link opens on GitHub.
 */
function docsBody(slug, article, headings, source) {
  const toc = [];
  for (const heading of headings) {
    if (heading.level === 2) toc.push({ ...heading, subs: [] });
    else if (heading.level === 3 && toc.length > 0) toc.at(-1).subs.push(heading);
  }
  const link = (heading, className) => `<a class="${className}" href="#${heading.id}">${escapeHtml(heading.text)}</a>`;
  const nav =
    toc.length > 1
      ? `<nav class="docs-toc" aria-label="On this page"><h2>On this page</h2>${toc
          .map(
            (heading) =>
              `${link(heading, 'toc-h2')}${heading.subs.length > 0 ? `<div class="toc-subs">${heading.subs.map((sub) => link(sub, 'toc-h3')).join('')}</div>` : ''}`,
          )
          .join(
            '',
          )}${source ? `<a class="toc-edit" href="${REPO}/edit/main/${source}">Edit this page on GitHub</a>` : ''}<a class="toc-top" href="#main">Back to top</a></nav>`
      : '';
  const current = DOCS.find((doc) => doc.slug === slug)?.title ?? 'Docs home';
  return `<div class="wrap docs">
  <div class="docs-nav">
    <button class="docs-menu" type="button" aria-expanded="false" aria-controls="docs-side">${MENU}Menu<span class="docs-menu-current">${escapeHtml(current)}</span></button>
    ${docsSide(slug)}
  </div>
  <article class="prose">${article}
  </article>
  ${nav}
</div>`;
}

/** Previous and next links at the foot of a docs page. */
function pager(slug) {
  const index = DOCS.findIndex((doc) => doc.slug === slug);
  const previous = DOCS[index - 1];
  const next = DOCS[index + 1];
  const link = (doc, rel, label) =>
    doc
      ? `<a class="pager-${rel}" href="/docs/${doc.slug}/" rel="${rel}"><span>${label}</span>${escapeHtml(doc.title)}</a>`
      : '<span></span>';
  return `<nav class="pager" aria-label="Previous and next page">${link(previous, 'prev', 'Previous')}${link(next, 'next', 'Next')}</nav>`;
}

/** A template's `{{t:group.key}}` tokens in `locale`'s words, each with its `{name}` values filled in. */
export function translate(template, locale, values = {}) {
  const all = messages(locale);
  return template.replace(/\{\{t:(\w+)\.(\w+)\}\}/g, (_match, group, key) => {
    const text = all[group]?.[key];
    if (text === undefined) throw new Error(`site build: no message ${group}.${key}`);
    return fill(text, values);
  });
}

/** The site's `llms.txt` (llmstxt.org): what Ops Console is, and its official addresses. */
export function llms() {
  return `# Ops Console

> Ops Console is an open-source local console for coding agents: Claude Code, Codex, Cursor and agents that run through Claude Code. It runs on your own macOS, Linux or Windows machine, watches your services' logs, and once you confirm the agent's Report the agent fixes the code and the console opens the pull request. MIT licensed.

The official website is ${ORIGIN}. Official builds come from ${ORIGIN}/download/, the GitHub releases at ${REPO}/releases, and the Homebrew tap and Scoop bucket in that repository. Any other site offering an Ops Console download is not the project's.

## Docs

- [Documentation](${ORIGIN}/docs/): the user guide. Its index for agents is ${ORIGIN}/docs/llms.txt, and every page in one file is ${ORIGIN}/llms-full.txt
- [Download](${ORIGIN}/download/): the install commands and the desktop app for each OS
- [Release notes](${ORIGIN}/releases/): what changed in each release
- [Source code](${REPO}): the MIT-licensed repository
- [Project file schema](${ORIGIN}/schema/ops-console.json): the JSON Schema of \`ops-console.json\`

## Policies

- [Privacy policy](${ORIGIN}/privacy/)
- [Terms](${ORIGIN}/terms/)
`;
}

/** The docs' own `llms.txt`: every page by sidebar group, each linking its Markdown. */
export function docsLlms() {
  const groups = GROUPS.map(
    ({ group, docs }) =>
      `## ${group}\n\n${docs.map(({ slug, title, blurb }) => `- [${title}](${ORIGIN}/docs/${slug}.md): ${blurb}`).join('\n')}`,
  ).join('\n\n');
  return `# Ops Console documentation

> How to install, use and run Ops Console, a local console for coding agents. Each link is the page's Markdown; the page itself is the same address without \`.md\`, ending in a slash. Every page in one file: ${ORIGIN}/llms-full.txt

${groups}
`;
}

/**
 * Builds the site into `dir`, `site/dist` unless named. A test file that builds names a folder of its own, since
 * `node --test` runs the files at once and two builds into one folder delete each other's files.
 */
export async function build(dir = path.join(here, 'dist')) {
  out = dir;
  await rm(out, { recursive: true, force: true });
  await cp(path.join(here, 'assets'), path.join(out, 'assets'), { recursive: true });
  // The Project file's JSON Schema, at the address its `$schema` names (opsconsole.org/schema/ops-console.json).
  await cp(path.join(here, 'schema'), path.join(out, 'schema'), { recursive: true });
  for (const name of ['styles.css', 'theme.js', 'site.js']) {
    const content = await readFile(path.join(here, 'assets', name));
    versions.set(name, createHash('sha256').update(content).digest('hex').slice(0, 10));
  }
  const pages = [];

  const { version } = JSON.parse(await read(path.join(root, 'package.json')));
  const groups = await connectorGroups();
  const connectorCount = groups.reduce((sum, group) => sum + group.connectors.length, 0);
  // The home page and the download page, in every language: English at the root, the rest under their folder.
  const templates = [
    { page: '/', file: 'index.html', group: 'home', bodyClass: 'home' },
    { page: '/download/', file: 'download.html', group: 'download', bodyClass: '' },
  ];
  for (const { page, file, group, bodyClass } of templates) {
    const template = await read(path.join(here, 'content', file));
    for (const { code } of LOCALES) {
      const url = localeHref(code, page);
      const words = messages(code)[group];
      const values = {
        version: escapeHtml(version),
        count: String(connectorCount),
        download: localeHref(code, '/download/'),
      };
      await write(
        `${url.slice(1)}index.html`,
        layout({
          title: words.title,
          description: words.description,
          url,
          body: translate(template.replaceAll('{{version}}', values.version), code, values),
          bodyClass,
          locale: code,
          page,
        }),
      );
      pages.push(url);
    }
  }

  const index = await read(path.join(here, 'content', 'docs', 'index.md'));
  const indexSummary = summary(index);
  const rendered = markdown(index, siteHref);
  const cards = GROUPS.map(
    ({ group, id, docs }) =>
      `<section class="card-group" aria-labelledby="${id}"><h2 id="${id}">${escapeHtml(group)}</h2><div class="cards">${docs
        .map(
          ({ slug, title, blurb }) =>
            `<a class="card" href="/docs/${slug}/"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(blurb)}</p></a>`,
        )
        .join('')}</div></section>`,
  ).join('');
  await write(
    'docs/index.html',
    layout({
      title: 'Docs',
      description: indexSummary.description,
      url: '/docs/',
      body: docsBody(
        '',
        `${rendered.html}${cards}`,
        [...rendered.headings, ...GROUPS.map(({ group, id }) => ({ level: 2, id, text: group }))],
        'site/content/docs/index.md',
      ),
    }),
  );
  pages.push('/docs/');

  const search = [];
  const sources = [];
  for (const { slug, group } of DOCS) {
    const source = await read(path.join(here, 'content', 'docs', `${slug}.md`));
    const { html, headings } = markdown(source, siteHref);
    const { title, description } = summary(source);
    search.push({ title, url: `/docs/${slug}/`, group, sections: sections(html, title) });
    sources.push({ slug, source });
    // The page's Markdown beside it, for agents that read `llms.txt`.
    await write(`docs/${slug}.md`, source);
    await write(
      `docs/${slug}/index.html`,
      layout({
        title,
        description,
        url: `/docs/${slug}/`,
        body: docsBody(
          slug,
          `<p class="kicker">${escapeHtml(group)}</p>${html}${pager(slug)}`,
          headings,
          `site/content/docs/${slug}.md`,
        ),
      }),
    );
    pages.push(`/docs/${slug}/`);
  }

  await write('search.json', JSON.stringify(search));
  await write('llms.txt', llms());
  await write('docs/llms.txt', docsLlms());
  await write(
    'llms-full.txt',
    `# Ops Console documentation\n\nEvery page of ${ORIGIN}/docs/ in one file, in sidebar order.\n\n${sources
      .map(({ slug, source }) => `<!-- ${ORIGIN}/docs/${slug}/ -->\n\n${source.trim()}\n`)
      .join('\n---\n\n')}`,
  );
  await write('_redirects', `${MOVED.map(([from, to]) => `${from} ${to} 301`).join('\n')}\n`);

  for (const [file, slug] of [
    ['PRIVACY.md', 'privacy'],
    ['TERMS.md', 'terms'],
  ]) {
    const source = await read(path.join(root, file));
    const { html } = markdown(source, siteHref);
    const { title, description } = summary(source);
    await write(
      `${slug}/index.html`,
      layout({
        title,
        description,
        url: `/${slug}/`,
        body: `<div class="wrap narrow"><article class="prose legal"><p class="kicker">Legal</p>${html}</article></div>`,
      }),
    );
    pages.push(`/${slug}/`);
  }

  const releases = await read(path.join(here, 'content', 'releases.html'));
  await write(
    'releases/index.html',
    layout({
      title: 'Release notes',
      description: 'What changed in each Ops Console release, with the download for each.',
      url: '/releases/',
      body: releases,
    }),
  );
  pages.push('/releases/');

  await write(
    '404.html',
    layout({
      title: 'Page not found',
      description: 'That page is not here.',
      url: '/404.html',
      body: `<div class="wrap narrow"><div class="page-head not-found"><p class="kicker">404</p><h1>Page not found</h1><p class="lead">That page is not here. Try the <a href="/docs/">docs</a>, or go back to the <a href="/">home page</a>.</p><div class="actions"><a class="button primary" href="/">Home page</a><a class="button secondary" href="/docs/">Docs</a></div></div></div>`,
    }),
  );
  await write(
    'sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
      .map((page) => `  <url><loc>${ORIGIN}${page}</loc></url>`)
      .join('\n')}\n</urlset>\n`,
  );
  await write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  await write(
    '_headers',
    `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' https://api.github.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
/assets/*
  Cache-Control: public, max-age=3600
`,
  );
  return pages;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pages = await build();
  console.log(`site: ${pages.length} pages in site/dist`);
}
