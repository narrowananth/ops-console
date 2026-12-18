// Builds the opsconsole.org site into site/dist: `node site/build.mjs`. No dependencies.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
export const ORIGIN = 'https://opsconsole.org';
export const REPO = 'https://github.com/narrowananth/ops-console';

/** The docs pages, in the order the sidebar lists them, each with its sidebar group and its line on the docs home. */
export const DOCS = [
  {
    slug: 'install',
    title: 'Install and update',
    group: 'Get started',
    blurb: 'The installer or Homebrew, start at login, the commands, and where the console keeps its files.',
  },
  {
    slug: 'quick-start',
    title: 'Quick start',
    group: 'Get started',
    blurb: 'From a fresh install to a first Session with the agent.',
  },
  {
    slug: 'sessions',
    title: 'Sessions and Access modes',
    group: 'Use the console',
    blurb:
      'Worktrees, Access modes, Connections, the Browser panel and Terminals, pull request review, and runs that carry on by themselves.',
  },
  {
    slug: 'monitor',
    title: 'Monitor and Triggers',
    group: 'Use the console',
    blurb:
      'From a failing log line to a pull request, the Triggers and skills that steer the agent, and the Agent runs page.',
  },
  {
    slug: 'connectors',
    title: 'Connectors',
    group: 'Use the console',
    blurb: 'The thirty Connectors, the programs on your Mac, and how each log source is read.',
  },
  {
    slug: 'google',
    title: 'Google Docs, Sheets, Drive and Gmail',
    group: 'Use the console',
    blurb: 'One Google sign-in for every agent, what the agent may do with your files and mail, and how to revoke it.',
  },
  {
    slug: 'claude-accounts',
    title: 'Agent accounts',
    group: 'Use the console',
    blurb:
      'Seven agents and their accounts, Sessions moving between agents, Auto-switch and Smart usage, the Console relay, and CLIProxy.',
  },
  {
    slug: 'data-flow',
    title: 'Data flow',
    group: 'Safety and data',
    blurb: "What moves between your Mac, each agent's provider and each Connector, and what your Mac keeps.",
  },
  {
    slug: 'safety',
    title: 'Safety',
    group: 'Safety and data',
    blurb: 'What a run can reach in each Access mode, and how the console masks your secrets.',
  },
  {
    slug: 'troubleshooting',
    title: 'Troubleshooting',
    group: 'Help',
    blurb: 'The messages people meet between install and a first run, with what causes each and what to do.',
  },
  {
    slug: 'develop',
    title: 'Run from source',
    group: 'Help',
    blurb: 'Build and run the console from the repository, beside an installed copy.',
  },
];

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
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return out.replace(/\uE000(\d+)\uE000/g, (_m, i) => codes[Number(i)]);
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

/**
 * Markdown to HTML: headings, paragraphs, lists, tables, fenced code, block quotes and rules. Headings get ids, a
 * repeated one with `-2`, `-3` after it, so every anchor finds its own heading.
 * Returns the HTML and the headings found.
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
      !/^(#{1,4}\s|```|>\s?|\s*([-*]|\d+\.)\s|\s*\|)/.test(lines[i] ?? '')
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

/** Two letters for a Connector's tile: its initials, or its first two letters for a one-word name. */
const monogram = (name) => {
  const words = name.split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase();
};

/** The Connectors explorer on the home page: every group with its Connectors, which site.js filters. */
function connectorExplorer(groups) {
  const total = groups.reduce((sum, group) => sum + group.connectors.length, 0);
  const filters = [
    `<button type="button" class="filter" data-filter="all" aria-pressed="true">All <span class="filter-n">${total}</span></button>`,
    ...groups.map(
      ({ id, title, connectors }) =>
        `<button type="button" class="filter" data-filter="${id}" aria-pressed="false">${escapeHtml(title)} <span class="filter-n">${connectors.length}</span></button>`,
    ),
  ].join('');
  const sections = groups
    .map(
      ({ id, title, sub, connectors }) =>
        `<section class="cx-group" data-group="${id}" aria-labelledby="cx-${id}"><div class="cx-group-head"><h3 id="cx-${id}">${escapeHtml(title)}</h3><p>${escapeHtml(sub)}</p></div><ul class="cx-grid">${connectors
          .map(
            ({ name, via }) =>
              `<li class="cx-card" data-name="${escapeHtml(`${name} ${via ?? ''}`.toLowerCase())}"><span class="cx-tile" aria-hidden="true">${escapeHtml(monogram(name))}</span><span class="cx-text"><b>${escapeHtml(name)}</b><small>${escapeHtml(via ?? '')}</small></span></li>`,
          )
          .join('')}</ul></section>`,
    )
    .join('');
  return `<div class="cx" data-connectors>
  <div class="cx-bar" hidden>
    <div class="cx-filters" role="group" aria-label="Show a group">${filters}</div>
    <label class="cx-search"><span class="sr-only">Find a Connector</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" placeholder="Find a Connector" autocomplete="off" spellcheck="false"></label>
  </div>
  <p class="cx-count" aria-live="polite"></p>
  ${sections}
  <p class="cx-empty" hidden>No Connector matches. The <a href="/docs/connectors/">Connectors page</a> lists every one.</p>
</div>`;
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

const NAV = [
  { href: '/docs/', label: 'Docs' },
  { href: '/releases/', label: 'Releases' },
  { href: REPO, label: 'GitHub' },
];

const FOOTER = [
  {
    heading: 'Product',
    links: [
      ['Overview', '/'],
      ['Monitor', '/docs/monitor/'],
      ['Agent accounts', '/docs/claude-accounts/'],
      ['Connectors', '/docs/connectors/'],
      ['Safety', '/docs/safety/'],
    ],
  },
  {
    heading: 'Resources',
    links: [
      ['Docs home', '/docs/'],
      ['Install', '/docs/install/'],
      ['Troubleshooting', '/docs/troubleshooting/'],
      ['Release notes', '/releases/'],
      ['Source code', REPO],
    ],
  },
  {
    heading: 'Legal',
    links: [
      ['Privacy policy', '/privacy/'],
      ['Terms of service', '/terms/'],
      ['MIT License', `${REPO}/blob/main/LICENSE`],
    ],
  },
];

/** The app's logo. Its colours come from the theme, as in the app's sidebar, so it changes with the theme button. */
const LOGO =
  '<svg class="logo" width="28" height="28" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect class="logo-tile" width="32" height="32" rx="7"/><path class="logo-chevron" d="M8 9.5l7 6.5-7 6.5"/><rect class="logo-mark" x="17" y="20" width="8" height="3.2"/><rect class="logo-mark" x="25" y="4" width="3" height="3"/></svg>';

const SUN =
  '<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON =
  '<svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

/** One full page around `body`. `url` is the page's path, such as `/docs/install/`. */
/** Each stylesheet and script's content hash, set by `build`, so a changed file is fetched fresh past any cache. */
const versions = new Map();

/** An asset's address with its content hash, when the build has read it. */
const asset = (name) => `/assets/${name}${versions.has(name) ? `?v=${versions.get(name)}` : ''}`;

export function layout({ title, description, url, body, bodyClass = '' }) {
  const full =
    title === 'Ops Console' ? 'Ops Console: a local console for your coding agents' : `${title} · Ops Console`;
  const nav = NAV.map(
    ({ href, label }) =>
      `<a href="${href}"${url.startsWith(href) && href !== REPO ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('');
  const columns = FOOTER.map(
    ({ heading, links }) =>
      `<nav class="foot-col" aria-label="${heading}"><h2>${heading}</h2>${links
        .map(([label, href]) => `<a href="${href}">${label}</a>`)
        .join('')}</nav>`,
  ).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(full)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${ORIGIN}${url}">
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
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap top-row">
    <a class="brand" href="/">${LOGO}<span>Ops Console</span></a>
    <nav class="nav" aria-label="Main">${nav}</nav>
    <div class="top-actions">
      <button class="search-open" type="button" data-search-open hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span class="search-label">Search docs</span><kbd aria-hidden="true">/</kbd></button>
      <button class="icon-button" type="button" data-theme-toggle aria-pressed="false" aria-label="Dark theme">${SUN}${MOON}</button>
      <a class="button primary small" href="/docs/install/">Install</a>
    </div>
  </div>
</header>
<dialog class="search" aria-label="Search the docs" data-search="/search.json">
  <div class="search-box">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input type="text" role="combobox" aria-expanded="false" aria-controls="search-results" aria-autocomplete="list" aria-label="Search the docs" placeholder="Search the docs" autocomplete="off" spellcheck="false">
    <button type="button" class="search-close" data-search-close><kbd>Esc</kbd><span class="sr-only">Close search</span></button>
  </div>
  <ul class="search-results" id="search-results" role="listbox" aria-label="Results"></ul>
  <p class="search-status" aria-live="polite">Type to search every docs page.</p>
</dialog>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot-grid">
    <div class="foot-about">
      <a class="brand" href="/">${LOGO}<span>Ops Console</span></a>
      <p>A local console for your coding agents. It runs on your Mac, shows how your services are doing, and has the agent fix a failing route's code once you confirm its Report.</p>
    </div>
    ${columns}
  </div>
  <div class="wrap foot-base">
    <p>© 2026 Ops Console. Open source under the MIT License.</p>
    <p>This site sets no cookies and runs no trackers.</p>
  </div>
</footer>
</body>
</html>
`;
}

async function write(file, content) {
  const target = path.join(here, 'dist', file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

const read = (file) => readFile(file, 'utf8');

/** The docs sidebar, grouped. On a phone it becomes one row that scrolls sideways. */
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
  return `<nav class="docs-side" aria-label="Docs">${groups}</nav>`;
}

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
  return `<div class="progress" aria-hidden="true"></div>
<div class="wrap docs">
  ${docsSide(slug)}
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

export async function build() {
  await rm(path.join(here, 'dist'), { recursive: true, force: true });
  await cp(path.join(here, 'assets'), path.join(here, 'dist', 'assets'), { recursive: true });
  for (const name of ['styles.css', 'theme.js', 'site.js']) {
    const content = await readFile(path.join(here, 'assets', name));
    versions.set(name, createHash('sha256').update(content).digest('hex').slice(0, 10));
  }
  const pages = [];

  const { version } = JSON.parse(await read(path.join(root, 'package.json')));
  const groups = await connectorGroups();
  const connectorCount = groups.reduce((sum, group) => sum + group.connectors.length, 0);
  const home = (await read(path.join(here, 'content', 'index.html')))
    .replaceAll('{{version}}', escapeHtml(version))
    .replaceAll('{{connector-count}}', String(connectorCount))
    .replace('<!-- connectors -->', connectorExplorer(groups));
  await write(
    'index.html',
    layout({
      title: 'Ops Console',
      description:
        'Ops Console is an open-source local console for your coding agents. It watches your services, and once you confirm a Report the agent fixes the code and the console opens the pull request.',
      url: '/',
      body: home,
      bodyClass: 'home',
    }),
  );
  pages.push('/');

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
  for (const { slug, group } of DOCS) {
    const source = await read(path.join(here, 'content', 'docs', `${slug}.md`));
    const { html, headings } = markdown(source, siteHref);
    const { title, description } = summary(source);
    search.push({ title, url: `/docs/${slug}/`, group, sections: sections(html, title) });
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
