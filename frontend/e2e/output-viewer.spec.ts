import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { asClipboardText } from './clipboard';
import { fakeSession, readFromItsOwnTab, TOKEN_READER } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const T0 = '2026-11-06T10:00:00.000Z';
const T1 = '2026-11-06T10:05:00.000Z';
const T2 = '2026-11-06T10:10:00.000Z';
const SHOTS = process.env.VIEWER_SHOTS;
const UI_SHOTS = process.env.UI_FIXES_SHOTS;

type Served = { body: string; modified_at?: string; type?: string };

const REPORT = [
  '# Weekly report',
  '',
  'Totals went **up**, *slightly*, and ~~one~~ item is [documented](https://example.com/docs) or [unsafe](javascript:alert(1)). Names like snake_case_name stay as written.',
  '',
  '- [x] ship the viewer',
  '- [ ] write the docs',
  '',
  '| route | p95 |',
  '| --- | --- |',
  '| /orders | 120ms |',
  '',
  '> a quoted line',
  '',
  '![chart](https://example.com/chart.png)',
  '',
  '<script>window.__ran = 1</script>',
  '',
  '<details><summary>More</summary>',
  '',
  'Folded <kbd>⌘</kbd> text.',
  '',
  '</details>',
  '',
  '```ts',
  'const total = 1;',
  '```',
].join('\n');

const RESULT = JSON.stringify({
  connection: 'orders-db',
  query: 'select id, status from orders limit 2',
  columns: ['id', 'status'],
  rows: [
    [1, 'paid'],
    [2, 'refunded'],
  ],
  total: 120,
  ms: 14,
});

const rows = (count: number) =>
  ['n,label', ...Array.from({ length: count }, (_, at) => `${at + 1},row ${at + 1}`)].join('\n');

const FILES: Record<string, Served> = {
  'report.md': { body: REPORT, modified_at: T1 },
  'data.json': {
    body: JSON.stringify({ name: 'orders', count: 2, ok: true, none: null, items: [{ id: 1 }, { id: 2 }] }),
    modified_at: T1,
  },
  'broken.json': { body: '{\n  "a": 1,\n  "b": }\n', modified_at: T1 },
  'events.jsonl': { body: '{"id":1}\n{"id":2}\n', modified_at: T1 },
  'result.json': { body: RESULT, modified_at: T1 },
  'sales.csv': { body: 'region,total\n"North, East",10\nWest,9\nSouth,100\n', modified_at: T1 },
  'big.csv': { body: rows(1500), modified_at: T1 },
  'flow.mmd': {
    body: 'flowchart LR\n  A[Alert] --> B{Verified?}\n  B -->|yes| C[Fix]\n  B -->|no| D[Close]',
    modified_at: T1,
  },
  'bad.mmd': { body: 'flowchart LR\n  A --> -->', modified_at: T1 },
  'graph.dot': { body: 'digraph G { api -> db; api -> cache; cache -> db }', modified_at: T1 },
  'bad.dot': { body: 'digraph G { api -> }', modified_at: T1 },
  'page.html': { body: '<h1>Page</h1><script>window.parent.__ran = 1</script>', modified_at: T1 },
  // Its scripts would change the heading and the title, so a changed heading shows one ran.
  'live.html': {
    body: [
      '<!doctype html><title>Static title</title><h1 id="t">Static</h1>',
      '<script>document.getElementById("t").textContent = "Inline ran"; document.title = "Inline ran";</script>',
      '<script src="data:text/javascript,document.getElementById(%22t%22).textContent=%22External%20ran%22"></script>',
      "<p onmouseover=\"document.getElementById('t').textContent = 'Handler ran'\">hover me</p>",
      // A refresh would move the frame to a page whose own script runs; the Viewer makes it inert.
      '<meta http-equiv="refresh" content="0;url=data:text/html,%3Ch1%3EMoved%3C%2Fh1%3E">',
    ].join('\n'),
    modified_at: T1,
  },
  // Twice as wide as the Viewer's box, so it opens scaled down.
  'shape.svg': {
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1000" viewBox="0 0 2000 1000"><rect width="2000" height="1000" fill="#38c"/><circle cx="1000" cy="500" r="300" fill="#fc3"/></svg>',
    modified_at: T1,
  },
  'long.txt': { body: Array.from({ length: 300 }, (_, at) => `line ${at + 1}`).join('\n'), modified_at: T1 },
  'doc.pdf': {
    body: '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
    type: 'application/pdf',
    modified_at: T1,
  },
  'diagram.md': { body: '# Flow\n\n```mermaid\nflowchart LR\n  A --> B\n```\n', modified_at: T1 },
  'huge.log': { body: `${'x'.repeat(300 * 1024)}END`, modified_at: T1 },
  'huge.json': { body: JSON.stringify({ pad: 'y'.repeat(2 * 1024 * 1024 + 10) }), modified_at: T1 },
  'huge.html': { body: `<h1>Big page</h1><!-- ${'z'.repeat(2 * 1024 * 1024 + 10)} -->`, modified_at: T1 },
  'later.txt': { body: 'later', modified_at: T2 },
};

async function open(page: Page, extraMessageText = '', extraFiles: Record<string, Served> = {}) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'r1',
            name: 'apis',
            path: '/work/apis',
            host: 'github',
            remote_slug: 'example/apis',
            origin_slug: null,
            default_branch: 'main',
            created_at: T0,
            branch: 'main',
            dirty: false,
            missing: false,
            session_count: 1,
          },
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({
      json: {
        data: [
          fakeSession({
            title: 'flow',
            created_at: T0,
            last_active_at: T0,
          }),
        ],
      },
    }),
  );
  const text = [
    'Here you go.',
    '',
    '```json',
    '{"a": [1, 2]}',
    '```',
    '',
    '```ts',
    'const a = 1;',
    '```',
    '',
    '```mermaid',
    'flowchart LR\n  X --> Y',
    '```',
    '',
    '```ops-result',
    RESULT,
    '```',
    extraMessageText,
  ].join('\n');
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'agent',
            status: 'done',
            created_at: T0,
            parts: [
              { kind: 'text', text: 'Here you go.' },
              { kind: 'code', lang: 'json', text: '{"a": [1, 2]}' },
              { kind: 'code', lang: 'ts', text: 'const a = 1;' },
              { kind: 'code', lang: 'mermaid', text: 'flowchart LR\n  X --> Y' },
              {
                kind: 'result',
                connection: 'orders-db',
                query: 'select 1',
                columns: ['n'],
                rows: [[1]],
                total: 1,
                ms: 3,
              },
            ],
          },
        ],
      },
    }),
  );
  void text;
  await page.route('**/api/sessions/s1/outputs', (route) =>
    route.fulfill({
      json: {
        data: Object.entries({ ...FILES, ...extraFiles }).map(([name, file]) => ({
          name,
          size: file.body.length,
          modified_at: file.modified_at ?? T1,
        })),
      },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/outputs\/[^/]+$/, (route) => {
    const name = decodeURIComponent(route.request().url().split('/').pop() ?? '');
    const file = { ...FILES, ...extraFiles }[name];
    return file
      ? route.fulfill({ status: 200, contentType: file.type ?? 'application/octet-stream', body: file.body })
      : route.fulfill({
          status: 404,
          json: { error: { code: 'not_found', message: `No file ${name} in the output folder` } },
        });
  });
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: 'origin/main', additions: 0, deletions: 0, files: [] } } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
}

/** What the operator sees of an image: its size on screen, after any zoom. */
const shownBox = (image: Locator) =>
  image.evaluate((img) => {
    const { left, top, width } = img.getBoundingClientRect();
    return { left, top, width };
  });

/** A Ctrl wheel on `target`, as a trackpad pinch arrives. Resolves true when the page's own zoom was stopped. */
const pinchOn = (target: Locator, deltaY: number) =>
  target.evaluate((el, travel) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const event = new WheelEvent('wheel', {
      ctrlKey: true,
      deltaY: travel,
      clientX: left + width / 2,
      clientY: top + height / 2,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }, deltaY);

const heightOf = async (target: Locator) => (await target.boundingBox())?.height ?? 0;

/** A trackpad pinch as Chrome, Edge and Firefox report it: a wheel event with Ctrl held. A negative `deltaY` zooms in. */
async function pinch(stage: Locator, deltaY: number, at: { x: number; y: number }) {
  await stage.dispatchEvent('wheel', { ctrlKey: true, deltaY, clientX: at.x, clientY: at.y });
}

const chip = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Output files' }).getByRole('button', { name });

async function shot(page: Page, name: string) {
  if (SHOTS) await page.getByRole('dialog').screenshot({ path: `${SHOTS}/${name}.png` });
}

test('Markdown draws as elements with GitHub’s HTML, runs no script, loads an http image and drops a javascript link', async ({
  page,
}) => {
  await page.route('https://example.com/chart.png', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
    }),
  );
  await open(page);
  await chip(page, 'report.md').click();
  const viewer = page.getByRole('dialog', { name: 'report.md' });
  await expect(viewer.getByRole('heading', { name: 'Weekly report' })).toBeVisible();
  await expect(viewer.getByRole('strong')).toHaveText('up');
  await expect(viewer.locator('em')).toHaveText('slightly');
  await expect(viewer).toContainText('snake_case_name');
  await expect(viewer.getByRole('checkbox', { name: 'Done', exact: true })).toBeChecked();
  await expect(viewer.getByRole('checkbox', { name: 'Not done' })).not.toBeChecked();
  await expect(viewer.getByRole('cell', { name: '/orders' })).toBeVisible();
  await expect(viewer.locator('blockquote')).toHaveText('a quoted line');
  // The script is gone and did not run; the fold is drawn and opens.
  await expect(viewer).not.toContainText('window.__ran');
  expect(await page.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined();
  await expect(viewer.getByText('Folded')).toBeHidden();
  await viewer.getByText('More', { exact: true }).click();
  await expect(viewer.locator('kbd')).toHaveText('⌘');
  // The http image loads, with no referrer.
  const image = viewer.getByRole('img', { name: 'chart' });
  await expect(image).toHaveAttribute('src', 'https://example.com/chart.png');
  await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
  // A good link opens a new tab with no referrer; the javascript one is plain text.
  const link = viewer.getByRole('link', { name: 'documented' });
  await expect(link).toHaveAttribute('href', 'https://example.com/docs');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(viewer.getByRole('link', { name: 'unsafe' })).toHaveCount(0);
  await expect(viewer).toContainText('unsafe');
  await shot(page, 'markdown');

  await viewer.getByRole('button', { name: 'Source' }).click();
  await expect(viewer.locator('pre')).toContainText('# Weekly report');
  await viewer.getByRole('button', { name: 'Copy', exact: true }).first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(asClipboardText(REPORT));
  await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'report.md');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});

test('JSON is a tree with the first level open, Expand all and Collapse all, and a bad file shows its line', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'data.json').click();
  const viewer = page.getByRole('dialog', { name: 'data.json' });
  await expect(viewer.getByText('"orders"')).toBeVisible();
  // The array under `items` starts folded, so its objects are not there yet.
  await expect(viewer.getByText('items', { exact: true })).toBeVisible();
  await expect(viewer.getByText('"id"')).toHaveCount(0);
  await shot(page, 'json-first-level');
  await viewer.getByRole('button', { name: 'Expand all' }).click();
  await expect(viewer.getByText('id', { exact: true })).toHaveCount(2);
  await shot(page, 'json');
  await viewer.getByRole('button', { name: 'Collapse all' }).click();
  await expect(viewer.getByText('"orders"')).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Source' }).click();
  await expect(viewer.locator('pre')).toContainText('"name":"orders"');
  await page.keyboard.press('Escape');

  await chip(page, 'broken.json').click();
  const broken = page.getByRole('dialog', { name: 'broken.json' });
  await expect(broken.getByRole('alert')).toContainText('line 3');
  await expect(broken.locator('pre')).toContainText('"b": }');
  await page.keyboard.press('Escape');

  await chip(page, 'events.jsonl').click();
  const lines = page.getByRole('dialog', { name: 'events.jsonl' });
  await lines.getByRole('button', { name: 'Expand all' }).click();
  await expect(lines.getByText('line 1')).toBeVisible();
  await expect(lines.getByText('line 2')).toBeVisible();
});

test('a JSON file holding one ops-result object shows as the Result table', async ({ page }) => {
  await open(page);
  await chip(page, 'result.json').click();
  const viewer = page.getByRole('dialog', { name: 'result.json' });
  const table = viewer.getByRole('region', { name: 'Result from orders-db' });
  await expect(table).toContainText('select id, status from orders limit 2');
  await expect(table.getByRole('cell', { name: 'refunded' })).toBeVisible();
  await expect(table).toContainText('120 rows');
  await expect(table).toContainText('14ms');
  await shot(page, 'ops-result');
});

test('CSV is a table that sorts on a header click, and a long one shows the first 1000 rows with the total', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'sales.csv').click();
  const viewer = page.getByRole('dialog', { name: 'sales.csv' });
  await expect(viewer.getByRole('cell', { name: 'North, East' })).toBeVisible();
  const first = () => viewer.locator('tbody tr').first();
  await expect(first()).toContainText('North, East');
  await viewer.getByRole('button', { name: 'total', exact: false }).click();
  await expect(first()).toContainText('West');
  await viewer.getByRole('button', { name: 'total', exact: false }).click();
  await expect(first()).toContainText('South');
  await shot(page, 'csv');
  await page.keyboard.press('Escape');

  await chip(page, 'big.csv').click();
  const big = page.getByRole('dialog', { name: 'big.csv' });
  await expect(big.locator('tbody tr')).toHaveCount(1000);
  await expect(big).toContainText('1500 rows');
  await expect(big).toContainText('showing the first 1000');
  await expect(big.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'big.csv');
});

test('Mermaid and Graphviz draw as an image, with zoom, and a bad source shows the message and the source', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'flow.mmd').click();
  const viewer = page.getByRole('dialog', { name: 'flow.mmd' });
  const image = viewer.getByRole('img', { name: 'flow.mmd' });
  await expect(image).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(50);
  // The drawing is an `<img>`: no SVG sits in the page.
  await expect(viewer.locator('svg')).toHaveCount(0);
  const before = (await shownBox(image)).width;
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await shownBox(image)).width).toBeGreaterThan(before);
  await viewer.getByRole('button', { name: 'Zoom out' }).click();
  await viewer.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(before, 0);
  await shot(page, 'mermaid');
  await viewer.getByRole('button', { name: 'Source' }).click();
  await expect(viewer.locator('pre')).toContainText('flowchart LR');
  await page.keyboard.press('Escape');

  await chip(page, 'bad.mmd').click();
  const bad = page.getByRole('dialog', { name: 'bad.mmd' });
  await expect(bad.getByRole('alert')).toContainText('Could not draw it');
  await expect(bad.locator('pre')).toContainText('A --> -->');
  await page.keyboard.press('Escape');

  await chip(page, 'graph.dot').click();
  const graph = page.getByRole('dialog', { name: 'graph.dot' });
  const drawn = graph.getByRole('img', { name: 'graph.dot' });
  await expect.poll(() => drawn.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(50);
  await expect(graph.locator('svg')).toHaveCount(0);
  await shot(page, 'dot');
  await page.keyboard.press('Escape');

  await chip(page, 'bad.dot').click();
  const badDot = page.getByRole('dialog', { name: 'bad.dot' });
  await expect(badDot.getByRole('alert')).toContainText('Could not draw it');
  await expect(badDot.locator('pre')).toContainText('digraph G { api -> }');
});

test('a pinch zooms an image around the cursor, a wheel and a drag pan, a double click fits, and the keys zoom', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'shape.svg').click();
  const viewer = page.getByRole('dialog', { name: 'shape.svg' });
  const stage = viewer.getByRole('application');
  const image = viewer.getByRole('img', { name: 'shape.svg' });
  await expect(image).toBeVisible();
  const fitted = await shownBox(image);
  expect(fitted.width).toBeLessThan(1100);
  const area = await stage.boundingBox();
  if (!area) throw new Error('the zoom box is not on the page');
  // Right of the middle, on the image: the spot under the cursor stays under it.
  const at = { x: area.x + area.width / 2 + 150, y: area.y + area.height / 2 };
  const under = (shown: { left: number; width: number }) => (at.x - shown.left) / shown.width;

  await pinch(stage, -50, at);
  await expect.poll(async () => (await shownBox(image)).width).toBeGreaterThan(fitted.width * 1.5);
  const zoomed = await shownBox(image);
  expect(under(zoomed)).toBeCloseTo(under(fitted), 2);
  await pinch(stage, 50, at);
  await pinch(stage, 50, at);
  await expect.poll(async () => (await shownBox(image)).width).toBeLessThan(zoomed.width);

  await viewer.getByRole('button', { name: 'Actual size' }).click();
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(2000, 0);
  const still = await shownBox(image);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - 120, at.y - 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await shownBox(image)).left).toBeLessThan(still.left - 100);
  const dragged = await shownBox(image);
  await page.mouse.wheel(0, 60);
  await expect.poll(async () => (await shownBox(image)).top).toBeLessThan(dragged.top);

  await stage.dblclick();
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(fitted.width, 0);
  await stage.dblclick();
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(2000, 0);
  await stage.dblclick();
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(fitted.width, 0);
  await stage.focus();
  await page.keyboard.press('-');
  await expect.poll(async () => (await shownBox(image)).width).toBeLessThan(fitted.width);
  await page.keyboard.press('0');
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(fitted.width, 0);
  await page.keyboard.press('+');
  await expect.poll(async () => (await shownBox(image)).width).toBeGreaterThan(fitted.width);
  await shot(page, 'image-zoom');
});

test('a pinch zooms a diagram, and Copy as SVG and Copy as PNG fill the clipboard', async ({ page }) => {
  await open(page);
  await chip(page, 'flow.mmd').click();
  const viewer = page.getByRole('dialog', { name: 'flow.mmd' });
  const stage = viewer.getByRole('application');
  const image = viewer.getByRole('img', { name: 'flow.mmd' });
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(50);
  const area = await stage.boundingBox();
  if (!area) throw new Error('the zoom box is not on the page');
  const before = (await shownBox(image)).width;
  await pinch(stage, -50, { x: area.x + area.width / 2, y: area.y + area.height / 2 });
  await expect.poll(async () => (await shownBox(image)).width).toBeGreaterThan(before * 1.5);
  await viewer.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(async () => (await shownBox(image)).width).toBeCloseTo(before, 0);

  await viewer.getByRole('button', { name: 'Copy as SVG' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^<svg[\s\S]*<\/svg>$/);
  await viewer.getByRole('button', { name: 'Copy as PNG' }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.clipboard.read()).flatMap((item) => item.types).includes('image/png')),
    )
    .toBe(true);
});

test('an HTML file scales from its zoom bar and from a pinch inside the page, reflowing in the frame', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'page.html').click();
  const viewer = page.getByRole('dialog', { name: 'page.html' });
  const frame = viewer.locator('iframe');
  const laidOut = () => frame.evaluate((el: HTMLIFrameElement) => el.clientWidth);
  const shown = () => frame.evaluate((el: HTMLIFrameElement) => el.getBoundingClientRect().width);
  const before = await laidOut();
  const filled = await shown();
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  // The page lays out in a narrower window and is scaled up to fill the same box.
  await expect.poll(laidOut).toBeLessThan(before);
  expect(await shown()).toBeCloseTo(filled, 0);
  await viewer.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(laidOut).toBeCloseTo(before, 0);
  await viewer.getByRole('application').focus();
  await page.keyboard.press('+');
  await expect.poll(laidOut).toBeLessThan(before);
  await page.keyboard.press('0');
  await expect.poll(laidOut).toBeCloseTo(before, 0);
  await expect(viewer.getByRole('button', { name: 'Actual size' })).toHaveCount(0);

  // A pinch inside the page is a Ctrl wheel its own document gets; the forwarder hands it to the console.
  const heading = viewer.frameLocator('iframe').getByRole('heading', { name: 'Page' });
  await heading.dispatchEvent('wheel', { ctrlKey: true, deltaY: -50, bubbles: true, cancelable: true });
  await expect.poll(laidOut).toBeLessThan(before * 0.8);
  await heading.dispatchEvent('wheel', { ctrlKey: true, deltaY: 100, bubbles: true, cancelable: true });
  await expect.poll(laidOut).toBeGreaterThan(before * 0.9);
  // A wheel without Ctrl is the page's own scroll: nothing is forwarded.
  const scrolled = await laidOut();
  await heading.dispatchEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true });
  await page.waitForTimeout(150);
  expect(await laidOut()).toBe(scrolled);
});

test('a Mermaid block in a Markdown file has Expand, which opens the diagram over the file', async ({ page }) => {
  await open(page);
  await chip(page, 'diagram.md').click();
  const file = page.getByRole('dialog', { name: 'diagram.md' });
  // The block draws its diagram in place; its header keeps Expand.
  const block = file.locator('[data-code-block="mermaid"]');
  await block.getByRole('button', { name: 'Expand' }).click();
  const diagram = page.getByRole('dialog', { name: 'block.mmd' });
  await expect(diagram.getByRole('img', { name: 'block.mmd' })).toBeVisible();
  await expect(diagram.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(diagram).toHaveCount(0);
  await expect(file).toBeVisible();
});

test('a pinch zooms Markdown, JSON, text and CSV by their text size, and stops the console page from zooming', async ({
  page,
}) => {
  await open(page);
  const files = [
    { name: 'report.md', probe: (viewer: Locator) => viewer.getByRole('heading', { name: 'Weekly report' }) },
    { name: 'data.json', probe: (viewer: Locator) => viewer.getByText('"orders"') },
    { name: 'later.txt', probe: (viewer: Locator) => viewer.locator('pre') },
    { name: 'sales.csv', probe: (viewer: Locator) => viewer.getByRole('columnheader', { name: 'region' }) },
  ];
  for (const { name, probe } of files) {
    await chip(page, name).click();
    const viewer = page.getByRole('dialog', { name });
    const shown = probe(viewer);
    await expect(shown).toBeVisible();
    const before = await heightOf(shown);
    // Ctrl and wheel is what Chrome would take for the page's own zoom; the Viewer takes it and stops it.
    expect(await pinchOn(shown, -50)).toBe(true);
    await expect.poll(() => heightOf(shown)).toBeGreaterThan(before * 1.4);
    await expect(viewer.getByText(/^\d+%$/)).toHaveText('165%');
    // One wheel step is capped at about 0.6, so two bring 165% down to 60%.
    await pinchOn(shown, 200);
    await pinchOn(shown, 200);
    await expect.poll(() => heightOf(shown)).toBeLessThan(before);
    await viewer.getByRole('button', { name: 'Fit' }).click();
    await expect.poll(() => heightOf(shown)).toBeCloseTo(before, 0);
    await viewer.getByRole('region').focus();
    await page.keyboard.press('+');
    await expect.poll(() => heightOf(shown)).toBeGreaterThan(before);
    await page.keyboard.press('0');
    await expect.poll(() => heightOf(shown)).toBeCloseTo(before, 0);
    // Over the header, which zooms nothing, the pinch is still the Viewer's.
    expect(await pinchOn(viewer.getByRole('heading', { name }), -50)).toBe(true);
    await page.keyboard.press('Escape');
  }
});

test('a pinch in long text keeps the line under the cursor where it was', async ({ page }) => {
  await open(page);
  await chip(page, 'long.txt').click();
  const viewer = page.getByRole('dialog', { name: 'long.txt' });
  const box = viewer.getByRole('region');
  await expect(viewer.locator('pre')).toContainText('line 300');
  await box.evaluate((el) => {
    el.scrollTop = 1000;
  });
  const area = await box.boundingBox();
  if (!area) throw new Error('the scroll box is not on the page');
  const at = { x: area.x + 120, y: area.y + 150 };
  const was = await box.evaluate((el) => el.scrollTop);
  await pinch(box, -50, at);
  await expect(viewer.getByText(/^\d+%$/)).toHaveText('165%');
  // The content point under the cursor stays under it: its distance from the top grows by the zoom, less the cursor's.
  const expected = (was + 150) * Math.exp(0.5) - 150;
  await expect.poll(async () => Math.abs((await box.evaluate((el) => el.scrollTop)) - expected)).toBeLessThan(8);
});

test('a PDF scales from its zoom bar and keys, and the page around it does not zoom', async ({ page }) => {
  await open(page);
  await chip(page, 'doc.pdf').click();
  const viewer = page.getByRole('dialog', { name: 'doc.pdf' });
  const frame = viewer.locator('iframe');
  const laidOut = () => frame.evaluate((el: HTMLIFrameElement) => el.clientWidth);
  const before = await laidOut();
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(laidOut).toBeLessThan(before);
  await viewer.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(laidOut).toBeCloseTo(before, 0);
  await viewer.getByRole('application').focus();
  await page.keyboard.press('+');
  await expect.poll(laidOut).toBeLessThan(before);
  expect(await pinchOn(viewer.getByRole('heading', { name: 'doc.pdf' }), -50)).toBe(true);
});

test('the drawing code loads only when a Mermaid or Graphviz file opens, each with its own', async ({ page }) => {
  const loaded: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script' || request.url().endsWith('.wasm')) loaded.push(request.url());
  });
  await open(page);
  await page.waitForLoadState('networkidle');
  const initial = loaded.length;
  // A Markdown, JSON and CSV file open with no code beyond the page's own.
  for (const name of ['report.md', 'data.json', 'sales.csv']) {
    await chip(page, name).click();
    await expect(page.getByRole('dialog', { name })).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await page.waitForLoadState('networkidle');
  expect(loaded.slice(initial)).toEqual([]);
  await chip(page, 'flow.mmd').click();
  await expect(page.getByRole('dialog', { name: 'flow.mmd' }).getByRole('img', { name: 'flow.mmd' })).toBeVisible();
  // No new code for it: the Mermaid block in the Session's transcript drew itself, so Mermaid came with the page.
  const afterMermaid = loaded.length;
  await page.keyboard.press('Escape');
  // Graphviz's code was not in Mermaid's: it comes in when its file opens.
  await chip(page, 'graph.dot').click();
  await expect(page.getByRole('dialog', { name: 'graph.dot' }).getByRole('img', { name: 'graph.dot' })).toBeVisible();
  expect(loaded.length).toBeGreaterThan(afterMermaid);
});

test('HTML stays in a frame that may only run the console’s own script, and its own scripts do not run', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'page.html').click();
  const viewer = page.getByRole('dialog', { name: 'page.html' });
  const frame = viewer.locator('iframe');
  // `allow-scripts` alone: no `allow-same-origin`, so the page keeps an opaque origin and cannot reach the console.
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  expect(await frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
  // The CSP admits one script by its hash: no `unsafe-inline`, no `unsafe-eval`, no host.
  const csp = ((await frame.getAttribute('csp')) ?? '').split(';').map((directive) => directive.trim());
  expect(csp).toContain("default-src 'none'");
  expect(csp.find((directive) => directive.startsWith('script-src'))).toMatch(/^script-src 'sha256-[A-Za-z0-9+/]+=*'$/);
  expect(await page.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined();
  await viewer.getByRole('button', { name: 'Source' }).click();
  await expect(viewer.locator('iframe')).toHaveCount(0);
  await expect(viewer.locator('pre')).toContainText('<h1>Page</h1>');
  // Download saves the file as it is, not the copy the frame loads.
  await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'page.html');
  await page.keyboard.press('Escape');

  // A page whose inline script, external script and event handler would each change the heading shows it unchanged.
  await chip(page, 'live.html').click();
  const live = page.getByRole('dialog', { name: 'live.html' });
  const inside = live.frameLocator('iframe');
  await expect(inside.getByRole('heading', { name: 'Static' })).toBeVisible();
  await inside.getByText('hover me').hover();
  await page.waitForTimeout(300);
  await expect(inside.getByRole('heading', { name: 'Static' })).toBeVisible();
  await expect(inside.locator('body')).not.toContainText(/ran/i);
  await expect(inside.getByRole('heading', { name: 'Moved' })).toHaveCount(0);
  expect(await live.locator('iframe').evaluate((el: HTMLIFrameElement) => el.contentDocument)).toBeNull();
});

test('no way of writing a refresh in an HTML file moves its frame to another page', async ({ page }) => {
  const MOVED = 'https://example.com/moved';
  const refresh = (value: string) => `<meta http-equiv="${value}" content="0;url=${MOVED}">`;
  const files: Record<string, string> = {
    'encoded.html': refresh('&#114;efresh'),
    'encoded-capital.html': refresh('REFRES&#72;'),
    // Text to a parser with scripting on, as the frame's is; a tag to one with it off.
    'noscript.html': `<noscript><!--</noscript>${refresh('&#114;efresh')}-->`,
    // The bytes between the two escapes are one quoted value in this encoding, and markup in UTF-8.
    'other-encoding.html': `<meta charset="iso-2022-jp"><p>\u001b$B<!--\u001b(B${refresh('&#114;efresh')}-->`,
  };
  const moves: string[] = [];
  await page.route(`${MOVED}*`, (route) => {
    moves.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<h1>Moved</h1>' });
  });
  await open(
    page,
    '',
    Object.fromEntries(
      Object.entries(files).map(([name, refreshes]) => [
        name,
        { body: `<!doctype html><title>t</title><h1>${name}</h1>${refreshes}`, modified_at: T2 },
      ]),
    ),
  );
  for (const name of Object.keys(files)) {
    await chip(page, name).click();
    const viewer = page.getByRole('dialog', { name });
    await expect(viewer.locator('iframe')).toBeVisible();
    await page.waitForTimeout(500);
    expect(moves, name).toEqual([]);
    await expect(viewer.frameLocator('iframe').getByRole('heading', { name })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
  }
});

test('a file’s image and its Download never open as a page that reads the console’s token', async ({ page }) => {
  const files: Record<string, Served> = {
    'drawing.svg': {
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#38c"/><script>${TOKEN_READER}</script></svg>`,
      modified_at: T2,
    },
    'leaflet.html': { body: `<h1>Leaflet</h1><script>${TOKEN_READER}</script>`, modified_at: T2 },
    'feed.xml': {
      body: `<x:script xmlns:x="http://www.w3.org/1999/xhtml">${TOKEN_READER}</x:script>`,
      type: 'text/xml',
      modified_at: T2,
    },
  };
  await open(page, '', files);
  for (const name of Object.keys(files)) {
    await chip(page, name).click();
    const viewer = page.getByRole('dialog', { name });
    const download = viewer.getByRole('link', { name: 'Download' });
    await expect(download).toHaveAttribute('download', name);
    expect(await readFromItsOwnTab(page, await download.getAttribute('href')), `Download of ${name}`).toBe('nothing');
    if (name === 'drawing.svg') {
      const image = viewer.getByRole('img', { name });
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(40);
      expect(await readFromItsOwnTab(page, await image.getAttribute('src')), 'the image').toBe('nothing');
    }
    // Download still saves the file's own bytes under its own name.
    const saving = page.waitForEvent('download');
    await download.click();
    const saved = await saving;
    expect(saved.suggestedFilename()).toBe(name);
    expect(readFileSync(await saved.path(), 'utf8')).toBe(files[name]?.body);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
  }
});

test('a file over 2 MB, and other text over 256 KB, show their first 256 KB as source with a note', async ({
  page,
}) => {
  await open(page);
  await chip(page, 'huge.json').click();
  const json = page.getByRole('dialog', { name: 'huge.json' });
  await expect(json.locator('pre')).toContainText('the rest is cut here');
  await expect(json.getByRole('button', { name: 'Source' })).toHaveCount(0);
  await expect(json.getByRole('button', { name: 'Expand all' })).toHaveCount(0);
  expect((await json.locator('pre').textContent())?.length).toBeLessThan(300 * 1024);
  await page.keyboard.press('Escape');
  await chip(page, 'huge.log').click();
  const log = page.getByRole('dialog', { name: 'huge.log' });
  await expect(log.locator('pre')).toContainText('the rest is cut here');
  await expect(log.locator('pre')).not.toContainText('END');
});

test('an HTML file over 2 MB still draws in its frame, and its source is cut', async ({ page }) => {
  await open(page);
  await chip(page, 'huge.html').click();
  const viewer = page.getByRole('dialog', { name: 'huge.html' });
  // The frame runs only the pinch forwarder: scripts allowed by hash, never the console's origin.
  await expect(viewer.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(viewer.frameLocator('iframe').getByRole('heading', { name: 'Big page' })).toBeVisible();
  await viewer.getByRole('button', { name: 'Source' }).click();
  await expect(viewer.locator('pre')).toContainText('the rest is cut here');
});

test('a file that is gone shows the error line', async ({ page }) => {
  await open(page);
  await page.unroute(/\/api\/sessions\/s1\/outputs\/[^/]+$/);
  await page.route(/\/api\/sessions\/s1\/outputs\/[^/]+$/, (route) =>
    route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'No file in the output folder' } } }),
  );
  await chip(page, 'report.md').click();
  await expect(page.getByRole('dialog', { name: 'report.md' }).getByRole('alert')).toContainText(
    'Could not open the file',
  );
});

test('a video streams from its address with a Media ticket, and a stop on an expired ticket gets a fresh one once', async ({
  page,
}) => {
  await open(page, '', { 'clip.webm': { body: 'not really a video', modified_at: T1 } });
  const asked: unknown[] = [];
  // The second refusal takes the video off the page, so its ticket waits until the test has seen the video.
  let renew = () => {};
  const seen = new Promise<void>((resolve) => {
    renew = resolve;
  });
  await page.route('**/api/media-tickets', async (route) => {
    const count = asked.push(route.request().postDataJSON());
    if (count > 1) await seen;
    return route.fulfill({ json: { data: { ticket: `t${count}`, expires_at: T2 } } });
  });
  const loads: string[] = [];
  await page.route(/\/api\/sessions\/s1\/outputs\/clip\.webm/, (route) => {
    loads.push(route.request().url());
    return route.fulfill({ status: 401, json: { error: { code: 'unauthorized', message: 'Ticket expired' } } });
  });
  await chip(page, 'clip.webm').click();
  const viewer = page.getByRole('dialog', { name: 'clip.webm' });
  // The element loads the file itself, with the ticket for its own path; the page never fetches it whole.
  await expect(viewer.locator('video')).toHaveAttribute(
    'src',
    /\/api\/sessions\/s1\/outputs\/clip\.webm\?media_ticket=t/,
  );
  renew();
  expect(asked[0]).toEqual({ path: '/api/sessions/s1/outputs/clip.webm' });
  // Refused, it asks for a fresh ticket once; refused again, it says so.
  await expect(viewer.getByRole('alert')).toHaveText('Could not open the file: The file could not be played.');
  expect(asked).toHaveLength(2);
  expect(loads.some((url) => url.endsWith('media_ticket=t1'))).toBe(true);
  expect(loads.some((url) => url.endsWith('media_ticket=t2'))).toBe(true);
});

test('a code block of a drawn language has Expand beside Copy and opens the Viewer on its text', async ({ page }) => {
  await open(page);
  const json = page.locator('pre', { hasText: '{"a": [1, 2]}' });
  await json.hover();
  await expect(json.locator('xpath=..').getByRole('button', { name: 'Expand' })).toBeVisible();
  await expect(json.locator('xpath=..').getByRole('button', { name: 'Copy code' })).toBeVisible();
  // A language the Viewer does not draw gets no Expand.
  const ts = page.locator('pre', { hasText: 'const a = 1;' });
  await expect(ts.locator('xpath=..').getByRole('button', { name: 'Expand' })).toHaveCount(0);
  await json.locator('xpath=..').getByRole('button', { name: 'Expand' }).click();
  const viewer = page.getByRole('dialog', { name: 'block.json' });
  await expect(viewer.getByText('a', { exact: true })).toBeVisible();
  await viewer.getByRole('button', { name: 'Source' }).click();
  await expect(viewer.locator('pre')).toHaveText('{"a": [1, 2]}');
  // Download saves the text with the language's extension.
  await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'block.json');
  await page.keyboard.press('Escape');

  const diagram = page.locator('[data-code-block="mermaid"]');
  await diagram.getByRole('button', { name: 'Expand' }).click();
  await expect(page.getByRole('dialog', { name: 'block.mmd' }).getByRole('img')).toBeVisible();
  await page.keyboard.press('Escape');

  // The ops-result block shows as the Result table, and its Expand opens the same table in the Viewer.
  await page.getByRole('region', { name: 'Result from orders-db' }).getByRole('button', { name: 'Expand' }).click();
  await expect(
    page.getByRole('dialog', { name: 'block.json' }).getByRole('region', { name: 'Result from orders-db' }),
  ).toBeVisible();
});

test('the Session panel lists the five newest Output files with their size, and a click opens the Viewer', async ({
  page,
}) => {
  await open(page);
  const list = page
    .getByRole('complementary', { name: 'Session' })
    .getByRole('list', { name: 'Files the agent wrote' });
  const items = list.getByRole('listitem');
  await expect(items).toHaveCount(5);
  await expect(items.first()).toContainText('later.txt');
  await expect(items.first()).toContainText('5 B');
  await list.getByRole('button', { name: /report\.md/ }).click();
  await expect(page.getByRole('dialog', { name: 'report.md' })).toBeVisible();
  // The list holds the same five after a reload.
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(items).toHaveCount(5);
});

test('the Session panel shows five Output files, then Show N more reveals the rest and Show less folds back', async ({
  page,
}) => {
  await open(page);
  const names = Array.from({ length: 12 }, (_, at) => `out-${String(at + 1).padStart(2, '0')}.txt`);
  await page.unroute('**/api/sessions/s1/outputs');
  await page.route('**/api/sessions/s1/outputs', (route) =>
    route.fulfill({
      json: {
        data: names.map((name, at) => ({
          name,
          size: 3,
          modified_at: `2026-11-06T11:${String(at).padStart(2, '0')}:00.000Z`,
        })),
      },
    }),
  );
  await page.reload();
  const panel = page.getByRole('complementary', { name: 'Session' });
  const items = panel.getByRole('list', { name: 'Files the agent wrote' }).getByRole('listitem');
  const more = panel.getByRole('button', { name: 'Show 7 more' });
  await expect(items).toHaveCount(5);
  await expect(items.first()).toContainText('out-12.txt');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.scrollIntoViewIfNeeded();
  if (UI_SHOTS) await panel.screenshot({ path: `${UI_SHOTS}/output-files-collapsed.png` });

  await more.click();
  await expect(items).toHaveCount(12);
  await expect(items.last()).toContainText('out-01.txt');
  const less = panel.getByRole('button', { name: 'Show less' });
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  await less.scrollIntoViewIfNeeded();
  if (UI_SHOTS) await panel.screenshot({ path: `${UI_SHOTS}/output-files-expanded.png` });

  await less.click();
  await expect(items).toHaveCount(5);
  await expect(panel.getByRole('button', { name: 'Show 7 more' })).toBeVisible();
});

test('the Session panel has no Show more button for exactly five Output files', async ({ page }) => {
  await open(page);
  await page.unroute('**/api/sessions/s1/outputs');
  await page.route('**/api/sessions/s1/outputs', (route) =>
    route.fulfill({
      json: {
        data: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name: `${name}.txt`, size: 1, modified_at: T1 })),
      },
    }),
  );
  await page.reload();
  const panel = page.getByRole('complementary', { name: 'Session' });
  await expect(panel.getByRole('list', { name: 'Files the agent wrote' }).getByRole('listitem')).toHaveCount(5);
  await expect(panel.getByRole('button', { name: /^Show (\d+ more|less)/ })).toHaveCount(0);
});

test('the Session panel has no Output files section when the Session has none', async ({ page }) => {
  await open(page);
  await page.unroute('**/api/sessions/s1/outputs');
  await page.route('**/api/sessions/s1/outputs', (route) => route.fulfill({ json: { data: [] } }));
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Session' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Files the agent wrote' })).toHaveCount(0);
});
