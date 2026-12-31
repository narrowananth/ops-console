import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, connectorGroups, DOCS, markdown, sections, siteHref } from './build.mjs';
import { LOCALES, LOCALIZED, localeHref, rawMessages } from './i18n.mjs';
import { MOVED } from './pages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const root = path.join(here, '..');

/** A built page's HTML, by its address. */
const page = (url) => readFile(path.join(dist, url, url.endsWith('/') ? 'index.html' : ''), 'utf8');

/** The part of `html` from the h2 with `id` up to the next h2. */
const section = (html, id) => html.match(new RegExp(`<h2 id="${id}">[\\s\\S]*?(?=<h2 |</article>)`))?.[0];

test('markdown turns headings, lists, tables, code and links into HTML, and escapes the rest', () => {
  const { html, headings } = markdown(
    [
      '# Title `x`',
      '',
      'A <b>bold</b> move with **strong**, `a<b` and [a link](/docs/).',
      '',
      '- one',
      '- two',
      '  more',
      '',
      '1. first',
      '',
      '| A | B |',
      '| - | - |',
      '| `c` | d |',
      '',
      '```',
      '<script>',
      '```',
      '',
      '### Names',
      '',
      '### Names',
    ].join('\n'),
  );
  assert.deepEqual(headings, [
    { level: 1, id: 'title-x', text: 'Title x' },
    { level: 3, id: 'names', text: 'Names' },
    { level: 3, id: 'names-2', text: 'Names' },
  ]);
  assert.match(html, /<h1 id="title-x">Title <code>x<\/code><\/h1>/);
  assert.match(
    html,
    /A &lt;b&gt;bold&lt;\/b&gt; move with <strong>strong<\/strong>, <code>a&lt;b<\/code> and <a href="\/docs\/">a link<\/a>/,
  );
  assert.match(html, /<ul><li>one<\/li><li>two more<\/li><\/ul>/);
  assert.match(html, /<ol><li>first<\/li><\/ol>/);
  assert.match(html, /<th>A<\/th><th>B<\/th>[\s\S]*<td><code>c<\/code><\/td><td>d<\/td>/);
  assert.match(html, /<pre><code>&lt;script&gt;<\/code><\/pre>/);
});

test('markdown passes HTML blocks through with Markdown between their tags, and allows only kbd inline', () => {
  const { html } = markdown(
    [
      '<div class="os-tabs">',
      '<div data-os="Windows">',
      '',
      '```',
      'irm x | iex',
      '```',
      '',
      '</div>',
      '</div>',
      '',
      'Press <kbd>Esc</kbd>, not <i>this</i>.',
    ].join('\n'),
  );
  assert.match(
    html,
    /<div class="os-tabs">\n<div data-os="Windows">\n<pre><code>irm x \| iex<\/code><\/pre>\n<\/div>\n<\/div>/,
  );
  assert.match(html, /<p>Press <kbd>Esc<\/kbd>, not &lt;i&gt;this&lt;\/i&gt;\.<\/p>/);
});

test("the repo's own links point at the site or at GitHub", () => {
  assert.equal(siteHref('PRIVACY.md'), '/privacy/');
  assert.equal(siteHref('TERMS.md'), '/terms/');
  assert.match(siteHref('LICENSE'), /^https:\/\/github\.com\/narrowananth\/ops-console\/blob\/main\/LICENSE$/);
  assert.equal(siteHref('/docs/'), '/docs/');
});

test('the build writes every page, each dark, with the links Google asks of a home page', async () => {
  const pages = await build();
  const localized = LOCALES.flatMap(({ code }) => LOCALIZED.map((url) => localeHref(code, url)));
  const expected = [
    ...localized,
    '/docs/',
    ...DOCS.map(({ slug }) => `/docs/${slug}/`),
    '/privacy/',
    '/terms/',
    '/releases/',
  ];
  assert.deepEqual(pages.toSorted(), expected.toSorted());
  for (const url of pages) {
    const html = await page(url);
    assert.match(html, /<title>[^<]+<\/title>/, url);
    assert.match(html, /href="\/privacy\/"/, `${url} links the privacy policy`);
    assert.match(html, /href="\/terms\/"/, `${url} links the terms`);
    assert.match(html, /<meta name="color-scheme" content="dark">/, `${url} is dark`);
    assert.doesNotMatch(html, /data-theme-toggle|theme\.js/, `${url} has no theme switch`);
  }
  const privacy = await page('/privacy/');
  assert.match(privacy, /<h1 id="privacy-policy">Privacy policy<\/h1>/);
  assert.doesNotMatch(privacy, /PRIVACY\.md|TERMS\.md/);
  const sitemap = await readFile(path.join(dist, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/opsconsole\.org\/privacy\/<\/loc>/);
});

test('the docs are ten pages in three groups, with no diagrams', async () => {
  assert.deepEqual(
    DOCS.map(({ slug }) => slug),
    [
      'install',
      'quick-start',
      'sessions',
      'repos-and-pull-requests',
      'monitor',
      'connections-and-integrations',
      'servers',
      'settings-and-privacy',
      'troubleshooting',
    ],
  );
  assert.deepEqual(
    [...new Set(DOCS.map(({ group }) => group))],
    ['Get started', 'Use the console', 'Settings and help'],
  );
  const files = (await readdir(path.join(here, 'content', 'docs'))).toSorted();
  assert.deepEqual(files, ['index.md', ...DOCS.map(({ slug }) => `${slug}.md`)].toSorted(), 'no page is left over');
  for (const file of files) {
    const source = await readFile(path.join(here, 'content', 'docs', file), 'utf8');
    assert.doesNotMatch(source, /```mermaid|!\[|<img|<svg|\.png|graph (TD|LR)|flowchart/i, `${file} holds no diagram`);
    assert.doesNotMatch(source, /—/, `${file} has no em dash`);
  }
});

test('every old docs address redirects to a page that is built, with and without its slash', async () => {
  const pages = new Set(await build());
  const redirects = await readFile(path.join(dist, '_redirects'), 'utf8');
  const lines = new Set(redirects.trim().split('\n'));
  for (const [from, to] of MOVED) {
    assert.ok(!pages.has(from), `${from} is no page any more`);
    assert.ok(to.startsWith('https://github.com/') || pages.has(to), `${from} goes to ${to}, which is built`);
    assert.ok(lines.has(`${from} ${to} 301`), `${from} redirects`);
    assert.ok(lines.has(`${from.replace(/\/$/, '')} ${to} 301`), `${from} without its slash redirects`);
  }
  const install = await page('/docs/install/');
  assert.match(install, /id="custom-frontend"/, "the desktop app's link to /docs/install/#custom-frontend lands");
});

test('links to the docs from outside the site land on a page or a redirect', async () => {
  const pages = new Set(await build());
  const moved = new Set(MOVED.map(([from]) => from));
  for (const file of ['PRIVACY.md', 'README.md', 'desktop/src/frontend-pages.ts', 'desktop/src/menu.ts']) {
    const text = await readFile(path.join(root, file), 'utf8');
    for (const [, url] of text.matchAll(/https:\/\/opsconsole\.org(\/docs\/[a-z0-9-]*\/?)/g)) {
      const target = url.endsWith('/') ? url : `${url}/`;
      assert.ok(pages.has(target) || moved.has(target), `${file} links ${url}, which neither exists nor redirects`);
    }
  }
});

test('the troubleshooting page lists messages by area, then how to report a problem, then the FAQ', async () => {
  await build();
  const html = await page('/docs/troubleshooting/');
  const headings = [...html.matchAll(/<h2 id="[^"]+">([^<]+)<\/h2>/g)].map(([, text]) => text);
  assert.deepEqual(headings, [
    'Install fails',
    "The console won't start",
    "Secrets can't be saved or read",
    "Administrator access won't turn on",
    "The agent can't read a folder (macOS)",
    "A Connector won't connect",
    "A Server won't connect",
    'Report a problem',
    'FAQ',
  ]);
  assert.ok((section(html, 'faq')?.match(/<h3 /g) ?? []).length >= 4, 'the FAQ has its questions');
  const install = await page('/docs/install/');
  assert.match(install.slice(install.indexOf('<article')), /href="\/docs\/troubleshooting\/"/, 'Install links it');
  const index = await page('/docs/');
  assert.match(index, /class="card" href="\/docs\/troubleshooting\/"/, 'the docs index has its card');
});

test('no page loads anything from a third party, and every internal link has a page', async () => {
  const pages = await build();
  const known = new Set(pages);
  for (const url of pages) {
    const html = await page(url);
    assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:src|href)="https?:\/\/(?!github\.com|opsconsole\.org)/, url);
    for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g)) {
      assert.ok(
        known.has(href) || href.startsWith('/assets/') || href.startsWith('/schema/'),
        `${url} links ${href}, which is no page`,
      );
    }
  }
});

test('the Connections page lists every Connector the app has, in its groups', async () => {
  await build();
  const html = await page('/docs/connections-and-integrations/');
  const [table] = section(html, 'connectors')?.match(/<table>[\s\S]*?<\/table>/) ?? [];
  assert.ok(table, 'the Connectors section has its table');
  const rows = [...table.matchAll(/<tr><td>([^<]+)<\/td><td>([^<]+)<\/td><\/tr>/g)].map(([, group, names]) => [
    group.replace('&amp;', '&'),
    names.split(', '),
  ]);
  assert.deepEqual(
    rows,
    (await connectorGroups()).map(({ title, connectors }) => [title, connectors.map(({ name }) => name)]),
  );
  for (const id of ['mcp-servers', 'databases', 'secrets-in-the-keychain', 'agent-accounts']) {
    assert.ok(section(html, id), `the page has its ${id} section`);
  }
  const secrets = section(html, 'secrets-in-the-keychain');
  assert.match(secrets, /shows in plain text/, 'the page says that output is shown as it is');
  assert.match(secrets, /Masked field/);
  assert.match(section(html, 'databases'), /<td>read and write<\/td>/, 'Access Levels are listed');
});

test('the Monitor page covers each log source, the log format, and Verify and Fix', async () => {
  await build();
  const html = await page('/docs/monitor/');
  for (const name of ['Datadog', 'CloudWatch logs', 'Loki logs', 'New Relic logs', 'OpenTelemetry logs']) {
    assert.match(section(html, 'log-sources'), new RegExp(`<td>${name}</td>`), `${name} is a log source`);
  }
  assert.match(html, /CloudWatchLogsReadOnlyAccess/);
  assert.match(html, /<code>aws login<\/code>/);
  assert.match(section(html, 'log-format'), /&quot;status&quot;:502/, 'the page shows a log line');
  assert.match(section(html, 'verify-and-fix'), /Fix with agent/);
});

test('the install page has the Homebrew trust step between tap and install', async () => {
  await build();
  const html = await page('/docs/install/');
  const [commands] = html.match(/<pre><code>brew tap[\s\S]*?<\/code><\/pre>/) ?? [];
  assert.ok(commands, 'the page shows the Homebrew commands');
  const lines = commands.split('\n');
  const at = (start) => lines.findIndex((line) => line.includes(start));
  assert.ok(at('brew trust narrowananth/ops-console') > at('brew tap'), 'trust comes after tap');
  assert.ok(at('brew trust narrowananth/ops-console') < at('brew install ops-console'), 'trust comes before install');
});

test('the docs home lists every page under its sidebar group, and each page marks itself and links its neighbours', async () => {
  await build();
  const home = await readFile(path.join(dist, 'docs', 'index.html'), 'utf8');
  const groups = [...new Set(DOCS.map(({ group }) => group))];
  const sections = [
    ...home.matchAll(/<section class="card-group"[^>]*><h2 id="[^"]+">([^<]+)<\/h2>([\s\S]*?)<\/section>/g),
  ];
  assert.deepEqual(
    sections.map(([, heading]) => heading),
    groups,
  );
  for (const [, heading, cards] of sections) {
    const slugs = [...cards.matchAll(/class="card" href="\/docs\/([^/]+)\/"/g)].map(([, slug]) => slug);
    assert.deepEqual(
      slugs,
      DOCS.filter(({ group }) => group === heading).map(({ slug }) => slug),
      `${heading} holds its own pages`,
    );
  }
  for (const [index, { slug, title }] of DOCS.entries()) {
    const html = await page(`/docs/${slug}/`);
    const side = html.slice(html.indexOf('<nav class="docs-side"'), html.indexOf('</nav>', html.indexOf('docs-side')));
    assert.match(side, new RegExp(`href="/docs/${slug}/" aria-current="page"`), `${slug} marks itself in the sidebar`);
    assert.equal(side.match(/aria-current/g)?.length, 1);
    const previous = DOCS[index - 1];
    const next = DOCS[index + 1];
    if (previous) assert.match(html, new RegExp(`href="/docs/${previous.slug}/" rel="prev"`), `${title} links back`);
    if (next) assert.match(html, new RegExp(`href="/docs/${next.slug}/" rel="next"`), `${title} links on`);
  }
});

test('sections cuts a page at its h2 and h3 headings and keeps the text before the first', () => {
  const { html } = markdown(
    ['# Page', '', 'Intro.', '', '## One', '', 'First.', '', '### Sub', '', 'Deeper `x`.'].join('\n'),
  );
  assert.deepEqual(sections(html, 'Page'), [
    { heading: 'Page', id: '', text: 'Intro.' },
    { heading: 'One', id: 'one', text: 'First.' },
    { heading: 'Sub', id: 'sub', text: 'Deeper x .' },
  ]);
});

test('every page offers both favicons by colour scheme, for the light or dark tab bar', async () => {
  const pages = await build();
  for (const url of pages) {
    const html = await page(url);
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.includes('href="/assets/favicon.svg" media="(prefers-color-scheme: light)"'), url);
    assert.ok(head.includes('href="/assets/favicon-dark.svg" media="(prefers-color-scheme: dark)"'), url);
  }
});

test('every page links its stylesheet and script by content hash, so a deploy is never read from a stale cache', async () => {
  const pages = await build();
  const css = await readFile(path.join(dist, 'assets', 'styles.css'));
  const hash = createHash('sha256').update(css).digest('hex').slice(0, 10);
  for (const url of pages) {
    const html = await page(url);
    assert.ok(
      html.includes(`<link rel="stylesheet" href="/assets/styles.css?v=${hash}">`),
      `${url} links the stylesheet`,
    );
    assert.match(html, /<script src="\/assets\/site\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  }
});

test('the Sessions page names Full access as the default Access mode and how a cut-off run recovers', async () => {
  await build();
  const html = await page('/docs/sessions/');
  assert.match(html, /<td>Full access<\/td><td>bypassPermissions<\/td><td>The default\./);
  assert.match(section(html, 'when-a-run-is-cut-off'), /5 seconds, 30 seconds, then 2 minutes/);
});

test('the Servers page covers adding one, its fingerprint, and the Access Levels the app offers', async () => {
  await build();
  const html = await page('/docs/servers/');
  assert.match(section(html, 'add-a-server'), /ssh-keygen -lf/);
  const form = await readFile(path.join(root, 'frontend', 'src', 'servers', 'server-form.tsx'), 'utf8');
  const levels = [...form.matchAll(/value: AccessLevel\.\w+, label: '([^']+)'/g)].map(([, label]) => label);
  assert.equal(levels.length, 3, 'the app offers three Access Levels');
  const access = section(html, 'what-the-agent-may-do');
  for (const level of levels) assert.ok(access.includes(`<td>${level}</td>`), `the table has ${level}`);
  assert.match(access, /A new Server gets Full access/);
});

test('the privacy section says the console is local, names each provider, and that only GitHub hears from it', async () => {
  await build();
  const html = await page('/docs/settings-and-privacy/');
  const local = section(html, 'what-stays-on-your-machine');
  assert.ok(local, 'the page has What stays on your machine');
  assert.match(local, /<code>127\.0\.0\.1<\/code> only/);
  assert.match(local, /<code>runtime\.json<\/code>/, 'and says a run can read the session token');
  assert.match(local, /only requests tied to the project go to GitHub/);
  for (const provider of ['Anthropic', 'OpenAI', 'xAI', 'DeepSeek'])
    assert.match(local, new RegExp(`<td>${provider}</td>`));
  await assert.rejects(
    readFile(path.join(dist, 'docs', 'remote-access', 'index.html'), 'utf8'),
    'no Remote access page',
  );
  assert.doesNotMatch(await page('/'), /Remote access/);
  assert.match(await page('/privacy/'), /cannot reach it/, 'the privacy policy says other devices cannot reach it');
});

test('search.json indexes every docs page by section, with anchors that exist on the page', async () => {
  await build();
  const index = JSON.parse(await readFile(path.join(dist, 'search.json'), 'utf8'));
  assert.deepEqual(
    index.map(({ url }) => url),
    DOCS.map(({ slug }) => `/docs/${slug}/`),
  );
  for (const { url, title, group, sections: parts } of index) {
    assert.ok(title && group, `${url} has a title and a group`);
    const html = await page(url);
    for (const { id, text } of parts) {
      if (id) assert.match(html, new RegExp(`id="${id}"`), `${url}#${id} is on the page`);
      assert.doesNotMatch(text, /<a href=|<\/[a-z]+>|&[a-z]+;/, `${url}#${id} holds text, not markup`);
    }
  }
  const modes = index.find(({ url }) => url === '/docs/sessions/').sections.find(({ id }) => id === 'access-modes');
  assert.match(modes.text, /bypassPermissions/, 'a section holds the text of its tables');
  assert.match(await page('/'), /data-search="\/search\.json"/, 'the header search reads the index');
});

test('each docs page lists its sections on this page, each h3 under its h2, with an edit link', async () => {
  await build();
  const html = await page('/docs/install/');
  const [toc] = html.match(/<nav class="docs-toc"[\s\S]*?<\/nav>/) ?? [];
  assert.ok(toc, 'the Install page has an On this page list');
  assert.deepEqual(
    [...toc.matchAll(/class="toc-h2" href="#([^"]+)"/g)].map(([, id]) => id),
    [...html.matchAll(/<h2 id="([^"]+)">/g)].map(([, id]) => id),
  );
  assert.match(
    toc,
    /class="toc-h2" href="#desktop-app">Desktop app<\/a><div class="toc-subs"><a class="toc-h3" href="#the-first-open-on-macos">/,
    'an h3 sits under its own h2',
  );
  assert.match(
    toc,
    /href="https:\/\/github\.com\/narrowananth\/ops-console\/edit\/main\/site\/content\/docs\/install\.md"/,
  );
});

test('the home page has one headline, the install tabs, the product window, seven feature tiles and three platforms', async () => {
  await build();
  const source = await readFile(path.join(root, 'shared', 'src', 'connectors.ts'), 'utf8');
  const block = source.slice(source.indexOf('export const CONNECTOR_NAMES'));
  const names = [...block.slice(0, block.indexOf('};')).matchAll(/\]:\s*'([^']+)'/g)];
  const home = await page('/');
  assert.equal(home.match(/<h1[ >]/g)?.length, 1, 'one h1');
  assert.match(home, new RegExp(`<h3>${names.length} Connectors</h3>`), 'the tile counts every Connector');
  assert.doesNotMatch(home, /\{\{/, 'no placeholder is left');
  assert.match(home, /<figure class="shot" role="img" aria-label="[^"]+">/, 'the product window has a name');
  const tiles = [...home.matchAll(/<a class="tile" href="([^"]+)"><span class="tile-icon" aria-hidden="true"><svg/g)];
  assert.equal(tiles.length, 7, 'seven tiles, each with its icon');
  assert.ok(
    tiles.some(([, href]) => href === '/docs/servers/'),
    'Servers has its tile',
  );
  assert.equal(home.match(/<ul class="os">[\s\S]*?<\/ul>/)?.[0].match(/<li>/g)?.length, 3, 'three platforms');
  const install = await page('/docs/install/');
  const tabs = [...home.matchAll(/role="tabpanel" id="install-(\w+)"[^>]*data-copy-text="([^"]+)"/g)];
  assert.deepEqual(
    tabs.map(([, id]) => id),
    ['sh', 'ps', 'brew', 'scoop'],
  );
  for (const [, id, text] of tabs) {
    const lines = text.split('&#10;');
    assert.deepEqual(lines.slice(-2), ['ops-console start', 'ops-console open'], `${id} starts and opens the console`);
    for (const line of lines) assert.ok(install.includes(line), `${id}: the install page has ${line}`);
  }
});

test('the download page offers the command for each OS and the desktop app, and the release notes load from GitHub', async () => {
  await build();
  const download = await page('/download/');
  assert.match(download, /install\.sh \| sh/);
  assert.match(download, /install\.ps1 \| iex/);
  for (const file of [
    'mac-arm64.dmg',
    'mac-x64.dmg',
    'linux-amd64.deb',
    'linux-arm64.deb',
    'linux-x86_64.AppImage',
    'linux-arm64.AppImage',
    'win-x64.exe',
    'win-arm64.exe',
  ]) {
    assert.match(download, new RegExp(`releases/latest/download/ops-console-desktop-${file.replace('.', '\\.')}`));
  }
  const releases = await page('/releases/');
  assert.match(releases, /id="releases" class="releases" data-repo="narrowananth\/ops-console"/);
  assert.match(releases, /<noscript>[\s\S]*github\.com\/narrowananth\/ops-console\/releases/);
});

test('every language file holds exactly the English keys, keeps its markup and placeholders, and builds its pages', async () => {
  const english = rawMessages('en');
  const marks = (text) => [...text.matchAll(/<[^>]+>|\{\w+\}/g)].map(([mark]) => mark).sort();
  for (const { code } of LOCALES) {
    const own = rawMessages(code);
    assert.deepEqual(Object.keys(own).sort(), Object.keys(english).sort(), code);
    for (const [group, entries] of Object.entries(english)) {
      assert.deepEqual(Object.keys(own[group]).sort(), Object.keys(entries).sort(), `${code} ${group}`);
      for (const [key, text] of Object.entries(entries)) {
        assert.deepEqual(
          marks(own[group][key]),
          marks(text),
          `${code} ${group}.${key} keeps its tags and placeholders`,
        );
      }
    }
  }
  await build();
  for (const { code, lang } of LOCALES) {
    for (const page of LOCALIZED) {
      const url = localeHref(code, page);
      const html = await readFile(path.join(dist, url, 'index.html'), 'utf8');
      assert.match(html, new RegExp(`<html lang="${lang}">`), url);
      assert.match(html, /hreflang="x-default"/, `${url} names the English page as the default`);
    }
  }
});
