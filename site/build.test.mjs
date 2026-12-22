import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build, connectorGroups, DOCS, markdown, sections, siteHref } from './build.mjs';
import { LOCALES, LOCALIZED, localeHref, rawMessages } from './i18n.mjs';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');

/**
 * Runs theme.js against the smallest page it can work on: the two icon links of the built head, a theme button, the
 * OS colour scheme and localStorage. Returns what a visitor sees: the theme, the tab's icon and the button's state.
 */
async function themePage({ osDark = false, stored = null } = {}) {
  const source = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'theme.js'), 'utf8');
  const listeners = {};
  const schemeListeners = [];
  const storage = new Map(stored === null ? [] : [['theme', stored]]);
  const links = [];
  const head = {
    append(link) {
      link.remove = () => links.splice(links.indexOf(link), 1);
      links.push(link);
    },
  };
  const button = {
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    closest: (selector) => (selector === '[data-theme-toggle]' ? button : null),
  };
  class Element {}
  Object.setPrototypeOf(button, Element.prototype);
  for (const [href, media] of [
    ['/assets/favicon.svg', '(prefers-color-scheme: light)'],
    ['/assets/favicon-dark.svg', '(prefers-color-scheme: dark)'],
  ]) {
    head.append({ rel: 'icon', type: 'image/svg+xml', href, media });
  }
  const document = {
    documentElement: { dataset: {} },
    head,
    querySelectorAll: (selector) =>
      selector === 'link[rel="icon"]' ? links.filter((link) => link.rel === 'icon') : [button],
    createElement: () => ({}),
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
  };
  const scheme = { matches: osDark, addEventListener: (_type, listener) => schemeListeners.push(listener) };
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  vm.runInNewContext(source, { document, localStorage, Element, window: { matchMedia: () => scheme } });
  listeners.DOMContentLoaded?.();
  const seen = () => ({
    theme: document.documentElement.dataset.theme,
    icons: links.map((link) => link.href),
    pressed: button.attributes['aria-pressed'],
    stored: storage.get('theme') ?? null,
  });
  return {
    seen,
    click: () => listeners.click({ target: button }),
    osTurns: (dark) => {
      for (const listener of schemeListeners) listener({ matches: dark });
    },
  };
}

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

test('the build writes every page, with the links Google asks of a home page', async () => {
  const pages = await build();
  const localized = LOCALES.flatMap(({ code }) => LOCALIZED.map((page) => localeHref(code, page)));
  const expected = [
    ...localized,
    '/docs/',
    ...DOCS.map(({ slug }) => `/docs/${slug}/`),
    '/privacy/',
    '/terms/',
    '/releases/',
  ];
  assert.deepEqual(pages.toSorted(), expected.toSorted());
  for (const page of pages) {
    const html = await readFile(path.join(dist, page, page.endsWith('/') ? 'index.html' : ''), 'utf8');
    assert.match(html, /<title>[^<]+<\/title>/, page);
    assert.match(html, /href="\/privacy\/"/, `${page} links the privacy policy`);
    assert.match(html, /href="\/terms\/"/, `${page} links the terms`);
    assert.match(
      html,
      /<script src="\/assets\/theme\.js\?v=[0-9a-f]{10}"><\/script>/,
      `${page} sets the theme before it paints`,
    );
    assert.match(html, /data-theme-toggle/, `${page} has the theme button`);
  }
  const privacy = await readFile(path.join(dist, 'privacy', 'index.html'), 'utf8');
  assert.match(privacy, /<h1 id="privacy-policy">Privacy policy<\/h1>/);
  assert.doesNotMatch(privacy, /PRIVACY\.md|TERMS\.md/);
  const sitemap = await readFile(path.join(dist, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/opsconsole\.org\/privacy\/<\/loc>/);
});

test('the troubleshooting page has its place, its sections and its links', async () => {
  const slugs = DOCS.map(({ slug }) => slug);
  const at = slugs.indexOf('troubleshooting');
  assert.ok(at > -1, 'DOCS lists troubleshooting');
  assert.equal(slugs[at - 1], 'glossary');
  assert.equal(slugs[at + 1], 'develop');
  await build();
  const page = await readFile(path.join(dist, 'docs', 'troubleshooting', 'index.html'), 'utf8');
  const sections = [...page.matchAll(/<h2 id="[^"]+">([^<]+)<\/h2>/g)].map(([, text]) => text);
  assert.deepEqual(sections, [
    'Install fails',
    "The console won't start",
    "Secrets can't be saved or read",
    "Administrator access won't turn on",
    "The agent can't read a folder (macOS)",
    "A Connector won't connect",
    'When it is not here',
  ]);
  const install = await readFile(path.join(dist, 'docs', 'install', 'index.html'), 'utf8');
  assert.match(
    install.slice(install.indexOf('<article')),
    /href="\/docs\/troubleshooting\/"/,
    'Install links it in the text',
  );
  const index = await readFile(path.join(dist, 'docs', 'index.html'), 'utf8');
  assert.match(index, /class="card" href="\/docs\/troubleshooting\/"/, 'the docs index has its card');
});

test('no page loads anything from a third party, and every internal link has a page', async () => {
  const pages = await build();
  const known = new Set(pages);
  for (const page of pages) {
    const html = await readFile(path.join(dist, page, page.endsWith('/') ? 'index.html' : ''), 'utf8');
    assert.doesNotMatch(
      html,
      /<(?:script|link|img)[^>]+(?:src|href)="https?:\/\/(?!github\.com|opsconsole\.org)/,
      page,
    );
    for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g)) {
      assert.ok(
        known.has(href) || href.startsWith('/assets/') || href.startsWith('/schema/'),
        `${page} links ${href}, which is no page`,
      );
    }
  }
});

test('the data-flow summary in PRIVACY.md comes before the table of what leaves, and links the docs page by full address', async () => {
  const source = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'PRIVACY.md'), 'utf8');
  const flow = source.indexOf('\n## Data flow\n');
  assert.ok(flow > -1, 'PRIVACY.md has a Data flow section');
  assert.ok(
    flow < source.indexOf('\n## What leaves your machine\n'),
    'Data flow comes before What leaves your machine',
  );
  for (const heading of ['## Google data', '## Your control']) {
    assert.ok(source.includes(`\n${heading}\n`), `${heading} stays`);
  }
  const section = source.slice(flow, source.indexOf('\n## What leaves your machine\n'));
  assert.match(section, /https:\/\/opsconsole\.org\/docs\/data-flow\//);
});

test('the data-flow docs page sits between Safety and Glossary, and the site links it', async () => {
  const slugs = DOCS.map(({ slug }) => slug);
  const at = slugs.indexOf('data-flow');
  assert.ok(at > -1, 'DOCS lists data-flow');
  assert.equal(slugs[at - 1], 'safety');
  assert.equal(slugs[at + 1], 'glossary');
  await build();
  const page = await readFile(path.join(dist, 'docs', 'data-flow', 'index.html'), 'utf8');
  assert.match(page, /<h1 id="data-flow">Data flow<\/h1>/);
  for (const from of ['docs/safety', 'privacy']) {
    const html = await readFile(path.join(dist, from, 'index.html'), 'utf8');
    assert.match(html, /href="(?:https:\/\/opsconsole\.org)?\/docs\/data-flow\/"/, `${from} links the data-flow page`);
  }
  const home = await readFile(path.join(dist, 'index.html'), 'utf8');
  assert.match(home, /href="\/docs\/data-flow\/"/);
});

test('the Connectors page lists thirty Connectors and has OpenTelemetry logs, CloudWatch logs, Loki logs and New Relic logs sections', async () => {
  await build();
  const page = await readFile(path.join(dist, 'docs', 'connectors', 'index.html'), 'utf8');
  assert.match(page, /<h2 id="[^"]+">The thirty Connectors<\/h2>/);
  const [table] = page.match(/<table>[\s\S]*?<\/table>/) ?? [];
  assert.ok(table, 'the page has the Connector table');
  assert.equal(table.match(/<tr><td>/g)?.length, 30, 'one row per Connector');
  assert.match(table, /<td>OpenTelemetry logs<\/td>/);
  assert.match(page, /<h2 id="opentelemetry-logs">OpenTelemetry logs<\/h2>/);
  assert.match(page, /<pre><code>[\s\S]*exporters:[\s\S]*<\/code><\/pre>/, 'the section shows a Collector config');
  assert.match(table, /<td>CloudWatch logs<\/td>/);
  const [section] = page.match(/<h2 id="cloudwatch-logs">CloudWatch logs<\/h2>[\s\S]*?(?=<h2 )/) ?? [];
  assert.ok(section, 'the page has a CloudWatch logs section');
  assert.match(section, /CloudWatchLogsReadOnlyAccess/);
  assert.match(section, /<code>statusCode<\/code>/, 'the section lists the JSON log fields');
  assert.match(
    section,
    /<pre><code>[\s\S]*&quot;status&quot;:502[\s\S]*<\/code><\/pre>/,
    'the section shows a log line',
  );
  assert.match(section, /per GB scanned/);
  assert.match(section, /Choose the Profile/);
  assert.match(section, /<code>aws login<\/code>/);
  assert.match(section, /<code>aws sso login<\/code>/);
  assert.match(section, /2\.32\.0/);
  assert.match(section, /<code>brew upgrade awscli<\/code>/);
  const [otel] = page.match(/<h2 id="opentelemetry-logs">OpenTelemetry logs<\/h2>[\s\S]*?(?=<h2 )/) ?? [];
  assert.match(otel, /Choose folder/);
  assert.match(otel, /The Log folder has no \.json or \.jsonl files/);
  assert.match(table, /<td>Loki logs<\/td>/);
  const [loki] = page.match(/<h2 id="loki-logs">Loki logs<\/h2>[\s\S]*?(?=<h2 )/) ?? [];
  assert.ok(loki, 'the page has a Loki logs section');
  assert.match(loki, /Grafana Cloud/);
  assert.match(loki, /Self-hosted Grafana/);
  assert.match(loki, /Direct Loki/);
  assert.match(loki, /picker with their names/);
  assert.match(loki, /<code>service_name<\/code>/);
  assert.match(loki, /<code>deployment_environment_name<\/code>/);
  assert.match(loki, /<code>http_status_code<\/code>/, 'the section lists the log fields');
  assert.match(loki, /<pre><code>[\s\S]*&quot;status&quot;:502[\s\S]*<\/code><\/pre>/, 'the section shows a log line');
  assert.match(loki, /Keychain/);
  assert.match(loki, /5,000/);
  assert.match(loki, /your Grafana sign-in decides what they can reach/);
  assert.doesNotMatch(loki, /brew install logcli/);
  assert.match(table, /<td>New Relic logs<\/td>/);
  const [newRelic] = page.match(/<h2 id="new-relic-logs">New Relic logs<\/h2>[\s\S]*?(?=<h2 )/) ?? [];
  assert.ok(newRelic, 'the page has a New Relic logs section');
  assert.match(newRelic, /US, EU or JP/);
  assert.match(newRelic, /login password once/);
  assert.match(newRelic, /<code>service\.name<\/code>/);
  assert.match(newRelic, /<code>environment<\/code>/);
  assert.match(newRelic, /<code>http\.response\.status_code<\/code>/, 'the section lists the log fields');
  assert.match(
    newRelic,
    /<pre><code>[\s\S]*&quot;http\.response\.status_code&quot;:502[\s\S]*<\/code><\/pre>/,
    'the section shows a log event',
  );
  assert.match(newRelic, /5,000/);
  assert.match(newRelic, /your New Relic sign-in decides what they can reach/);
  assert.doesNotMatch(newRelic, /brew install newrelic-cli/);
  assert.match(newRelic, /Use a User API key instead/, 'the section documents the key route');
  assert.match(newRelic, /<code>query_new_relic<\/code>/, 'and the agent tool that keeps the key in the daemon');
  assert.match(newRelic, /from the Keychain if you used one/, 'and that Disconnect removes the key');
});

test('the Connectors page and the data-flow page name the nine Local tools, nginx last', async () => {
  await build();
  const connectors = await readFile(path.join(dist, 'docs', 'connectors', 'index.html'), 'utf8');
  assert.match(
    connectors,
    /On this machine lists Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az and nginx,/,
  );
  assert.match(connectors, /nginx its log folder/);
  const flow = await readFile(path.join(dist, 'docs', 'data-flow', 'index.html'), 'utf8');
  const [row] = flow.match(/<tr><td>Program on your machine<\/td>[\s\S]*?<\/tr>/) ?? [];
  assert.ok(row, 'the By route table has a Program on your machine row');
  assert.match(row, /Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az, nginx</);
});

test('the data-flow page puts the Log folder on the machine and its records in a prompt only as Samples', async () => {
  await build();
  const page = await readFile(path.join(dist, 'docs', 'data-flow', 'index.html'), 'utf8');
  const [row] = page.match(/<tr><td>Log folder<\/td>[\s\S]*?<\/tr>/) ?? [];
  assert.ok(row, 'the By route table has a Log folder row');
  assert.match(row, /on your machine/);
  assert.match(row, /only as Samples/);
});

test("the data-flow page says the daemon calls the AWS CLI and CloudWatch events reach the agent's provider only as Samples or tool output", async () => {
  await build();
  const page = await readFile(path.join(dist, 'docs', 'data-flow', 'index.html'), 'utf8');
  const [row] = page.match(/<tr><td>AWS CLI and MCP Server<\/td>[\s\S]*?<\/tr>/) ?? [];
  assert.ok(row, 'the By route table has an AWS row');
  assert.match(row, /calls the AWS CLI as you/);
  assert.match(row, /calls AWS from there/);
  assert.match(row, /only as Samples in a prompt or as the agent's tool output/);
});

test("the data-flow page keeps logcli and newrelic out of the CLI group and says Loki lines and New Relic events reach the agent's provider only as Samples or tool output", async () => {
  await build();
  const page = await readFile(path.join(dist, 'docs', 'data-flow', 'index.html'), 'utf8');
  const [cli] = page.match(/<tr><td>CLI the daemon calls<\/td>[\s\S]*?<\/tr>/) ?? [];
  assert.ok(cli, 'the By route table has the CLI row');
  assert.doesNotMatch(cli, /logcli|newrelic/);
  const [row] = page.match(/<tr><td>Hosted MCP server<\/td>[\s\S]*?<\/tr>/) ?? [];
  assert.ok(row, 'the By route table has a hosted MCP server row');
  assert.match(row, /Loki logs, New Relic logs/);
  assert.match(row, /token it holds in your Keychain/);
  assert.match(row, /never writes or refreshes/);
  assert.match(row, /no model turn/);
  assert.match(
    row,
    /Loki lines and New Relic events reach the agent's provider only as Samples in a prompt or as the agent's tool output/,
  );
});

test('the install page has the Homebrew trust step between tap and install', async () => {
  await build();
  const page = await readFile(path.join(dist, 'docs', 'install', 'index.html'), 'utf8');
  const [commands] = page.match(/<pre><code>brew tap[\s\S]*?<\/code><\/pre>/) ?? [];
  assert.ok(commands, 'the page shows the Homebrew commands');
  const lines = commands.split('\n');
  const at = (start) => lines.findIndex((line) => line.includes(start));
  assert.ok(at('brew trust narrowananth/ops-console') > at('brew tap'), 'trust comes after tap');
  assert.ok(at('brew trust narrowananth/ops-console') < at('brew install ops-console'), 'trust comes before install');
});

test('the theme follows the OS until the visitor picks one, and the favicon follows the theme', async () => {
  const light = await themePage();
  assert.deepEqual(light.seen(), { theme: 'light', icons: ['/assets/favicon.svg'], pressed: 'false', stored: null });
  light.osTurns(true);
  assert.deepEqual(light.seen().icons, ['/assets/favicon-dark.svg'], 'the OS turning dark swaps the icon');
  assert.equal(light.seen().theme, 'dark');

  const dark = await themePage({ osDark: true });
  assert.deepEqual(dark.seen(), { theme: 'dark', icons: ['/assets/favicon-dark.svg'], pressed: 'true', stored: null });
  dark.click();
  assert.deepEqual(dark.seen(), { theme: 'light', icons: ['/assets/favicon.svg'], pressed: 'false', stored: 'light' });
  dark.osTurns(true);
  assert.equal(dark.seen().theme, 'light', 'a choice the visitor made outlasts an OS change');

  const chosen = await themePage({ osDark: false, stored: 'dark' });
  assert.deepEqual(chosen.seen(), {
    theme: 'dark',
    icons: ['/assets/favicon-dark.svg'],
    pressed: 'true',
    stored: 'dark',
  });
});

test('every page offers both favicons by colour scheme before theme.js runs, so a page without JavaScript still picks one', async () => {
  const pages = await build();
  for (const page of pages) {
    const html = await readFile(path.join(dist, page, page.endsWith('/') ? 'index.html' : ''), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    const light = head.indexOf('href="/assets/favicon.svg" media="(prefers-color-scheme: light)"');
    const dark = head.indexOf('href="/assets/favicon-dark.svg" media="(prefers-color-scheme: dark)"');
    const script = head.search(/<script src="\/assets\/theme\.js\?v=[0-9a-f]{10}"><\/script>/);
    assert.ok(light > -1 && dark > -1, `${page} has both favicons`);
    assert.ok(script > Math.max(light, dark), `${page} runs theme.js after the icon links it swaps`);
  }
  const icon = await readFile(path.join(dist, 'assets', 'favicon-dark.svg'), 'utf8');
  assert.match(icon, /<svg/);
});

test('every page links its stylesheet and scripts by content hash, so a deploy is never read from a stale cache', async () => {
  const pages = await build();
  const css = await readFile(path.join(dist, 'assets', 'styles.css'));
  const hash = createHash('sha256').update(css).digest('hex').slice(0, 10);
  for (const page of pages) {
    const html = await readFile(path.join(dist, page, page.endsWith('/') ? 'index.html' : ''), 'utf8');
    assert.ok(
      html.includes(`<link rel="stylesheet" href="/assets/styles.css?v=${hash}">`),
      `${page} links the current stylesheet`,
    );
    assert.match(html, /<script src="\/assets\/site\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  }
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
    const page = await readFile(path.join(dist, 'docs', slug, 'index.html'), 'utf8');
    const side = page.slice(page.indexOf('<nav class="docs-side"'), page.indexOf('</nav>', page.indexOf('docs-side')));
    assert.match(side, new RegExp(`href="/docs/${slug}/" aria-current="page"`), `${slug} marks itself in the sidebar`);
    assert.equal(side.match(/aria-current/g)?.length, 1);
    const previous = DOCS[index - 1];
    const next = DOCS[index + 1];
    if (previous) assert.match(page, new RegExp(`href="/docs/${previous.slug}/" rel="prev"`), `${title} links back`);
    if (next) assert.match(page, new RegExp(`href="/docs/${next.slug}/" rel="next"`), `${title} links on`);
  }
});

test('the docs name the Console relay as how runs sign in, run recovery, Full access as the default Access mode, and masked secrets', async () => {
  await build();
  const accounts = await readFile(path.join(dist, 'docs', 'claude-accounts', 'index.html'), 'utf8');
  assert.match(
    accounts,
    /<h2 id="the-console-relay">The Console relay<\/h2>\s*<p>Every run of Claude Code or a harness agent reaches the Console relay/,
  );
  assert.doesNotMatch(accounts, /Per-account folders/i, 'per-account folders is not a choice');
  const sessions = await readFile(path.join(dist, 'docs', 'sessions', 'index.html'), 'utf8');
  assert.match(sessions, /<h2 id="when-a-run-is-cut-off">/);
  assert.match(sessions, /5 seconds, 30 seconds, then 2 minutes/);
  assert.match(
    sessions,
    /<td>Full access<\/td><td>bypassPermissions<\/td><td>The default\./,
    'Full access is the default mode',
  );
  const safety = await readFile(path.join(dist, 'docs', 'safety', 'index.html'), 'utf8');
  const [secrets] = safety.match(/<h2 id="secrets">[\s\S]*?(?=<h2 )/) ?? [];
  assert.ok(secrets, 'Safety has a Secrets section');
  assert.match(secrets, /<code>\[redacted\]<\/code>/, 'that says stored secrets read [redacted]');
  assert.match(secrets, /Masking never stops a run/);
  assert.match(safety, /<code>runtime\.json<\/code>/, 'and says a run can read the session token');
  const runs = await readFile(path.join(dist, 'docs', 'agent-runs', 'index.html'), 'utf8');
  assert.match(runs, /Activity › Insights/, 'the Agent runs page names Insights');
  assert.match(runs, /Activity › Failed runs/, 'and Failed runs');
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
    const page = await readFile(path.join(dist, url, 'index.html'), 'utf8');
    for (const { id, text } of parts) {
      if (id) assert.match(page, new RegExp(`id="${id}"`), `${url}#${id} is on the page`);
      assert.doesNotMatch(text, /<a href=|<\/[a-z]+>|&[a-z]+;/, `${url}#${id} holds text, not markup`);
    }
  }
  const sessions = index.find(({ url }) => url === '/docs/sessions/');
  const modes = sessions.sections.find(({ id }) => id === 'access-modes');
  assert.match(modes.text, /bypassPermissions/, 'a section holds the text of its tables');
  const home = await readFile(path.join(dist, 'index.html'), 'utf8');
  assert.match(home, /data-search="\/search\.json"/, 'the header search reads the index');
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

test('each docs page lists its sections on this page, each h3 under its h2, with an edit link', async () => {
  await build();
  const page = await readFile(path.join(dist, 'docs', 'connectors', 'index.html'), 'utf8');
  const [toc] = page.match(/<nav class="docs-toc"[\s\S]*?<\/nav>/) ?? [];
  assert.ok(toc, 'the Connectors page has an On this page list');
  const h2s = [...page.matchAll(/<h2 id="([^"]+)">/g)].map(([, id]) => id);
  assert.deepEqual(
    [...toc.matchAll(/class="toc-h2" href="#([^"]+)"/g)].map(([, id]) => id),
    h2s,
  );
  assert.match(
    toc,
    /class="toc-h2" href="#cloudwatch-logs">CloudWatch logs<\/a><div class="toc-subs"><a class="toc-h3" href="#what-a-scan-reads">/,
    'an h3 sits under its own h2',
  );
  assert.match(
    toc,
    /href="https:\/\/github\.com\/narrowananth\/ops-console\/edit\/main\/site\/content\/docs\/connectors\.md"/,
  );
});

test("the home page counts every Connector the app has, and its install tabs copy the install page's own commands", async () => {
  await build();
  const source = await readFile(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'src', 'connectors.ts'),
    'utf8',
  );
  const block = source.slice(source.indexOf('export const CONNECTOR_NAMES'));
  const names = [...block.slice(0, block.indexOf('};')).matchAll(/\]:\s*'([^']+)'/g)].map(([, name]) => name);
  assert.equal(names.length, 30);
  assert.deepEqual(
    (await connectorGroups()).map(({ connectors }) => connectors.length),
    [6, 6, 6, 8, 4],
  );
  const home = await readFile(path.join(dist, 'index.html'), 'utf8');
  assert.match(home, /<h3>30 Connectors<\/h3>/);
  assert.doesNotMatch(home, /\{\{/, 'no placeholder is left');
  const install = await readFile(path.join(dist, 'docs', 'install', 'index.html'), 'utf8');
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

test('the docs cover Remote access: its page, the CLI commands, Safety and the home page', async () => {
  await build();
  const remote = await readFile(path.join(dist, 'docs', 'remote-access', 'index.html'), 'utf8');
  for (const id of ['pick-a-route', 'pair-a-device', 'scopes', 'require-approval-for-new-devices', 'paired-devices']) {
    assert.match(remote, new RegExp(`<h2 id="${id}">`), `Remote access has ${id}`);
  }
  for (const scope of ['read', 'sessions', 'connections', 'terminal', 'settings']) {
    assert.match(remote, new RegExp(`<td><code>${scope}</code></td>`), `and the ${scope} Scope`);
  }
  const cli = await readFile(path.join(dist, 'docs', 'cli', 'index.html'), 'utf8');
  for (const command of ['remote', 'pair', 'devices', 'up --lan', 'service status', 'trace summary']) {
    assert.match(cli, new RegExp(`<code>ops-console ${command}`), `CLI lists ops-console ${command}`);
  }
  const safety = await readFile(path.join(dist, 'docs', 'safety', 'index.html'), 'utf8');
  const [local] = safety.match(/<h2 id="the-console-is-local">[\s\S]*?(?=<h2 )/) ?? [];
  assert.ok(local, 'Safety says what stays local');
  assert.match(local, /href="\/docs\/remote-access\/"/, 'and links Remote access');
  assert.doesNotMatch(local, /There is no tunnel/);
  const home = await readFile(path.join(dist, 'index.html'), 'utf8');
  assert.match(home, /Turn on Remote access/);
  const privacy = await readFile(path.join(dist, 'privacy', 'index.html'), 'utf8');
  assert.doesNotMatch(privacy, /cannot reach it/, 'the privacy policy no longer says other devices cannot reach it');
});
