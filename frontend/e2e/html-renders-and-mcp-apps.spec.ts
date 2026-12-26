import { readFileSync } from 'node:fs';
import { AGENT_PAGE_PATH, injectHtmlRenderBootstrap } from '@ops-console/shared';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const T0 = '2026-12-21T10:00:00.000Z';

const PAGE = injectHtmlRenderBootstrap(
  '<!doctype html><html><head><title>Chart</title></head><body><h1 id="title">Weekly chart</h1><a href="/pricing">Pricing</a><div style="height:300px"></div></body></html>',
);

/**
 * An MCP App as a server ships one: it initializes, says it is ready, writes what the host tells it on the page, and
 * asks the host for a tool call, a message, a link or full screen when a button is pressed.
 */
const APP = `<!doctype html><html><body>
<p id="input">no input</p><p id="result">no result</p><p id="answer">no answer</p><p id="theme"></p>
<button id="save">Save</button><button id="show">Show</button><button id="send">Send</button><button id="leave">Leave</button><button id="full">Full</button>
<script>
var next = 10;
var waiting = {};
function ask(method, params) {
  var id = next++;
  parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params }, "*");
  return new Promise(function (resolve) { waiting[id] = resolve; });
}
addEventListener("message", function (event) {
  var m = event.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.method === "ui/notifications/tool-input") document.getElementById("input").textContent = JSON.stringify(m.params.arguments);
  if (m.method === "ui/notifications/tool-result") document.getElementById("result").textContent = "result " + JSON.stringify(m.params.content);
  if (m.method === "ui/notifications/host-context-changed" && m.params.theme) document.getElementById("theme").textContent = m.params.theme;
  if (m.id !== undefined && waiting[m.id]) { waiting[m.id](m); delete waiting[m.id]; }
});
function show(m) { document.getElementById("answer").textContent = m.error ? "error " + m.error.message : "ok " + JSON.stringify(m.result); }
document.getElementById("save").onclick = function () { ask("tools/call", { name: "save", arguments: { card: 7 } }).then(show); };
document.getElementById("show").onclick = function () { ask("tools/call", { name: "show", arguments: {} }).then(show); };
document.getElementById("send").onclick = function () { ask("ui/message", { role: "user", content: [{ type: "text", text: this.dataset.text || "Card 7 is done" }] }).then(show); };
document.getElementById("leave").onclick = function () { location.href = "data:text/html,<p>elsewhere</p>"; };
document.getElementById("full").onclick = function () { ask("ui/request-display-mode", { mode: "fullscreen" }).then(show); };
ask("ui/initialize", { appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } }).then(function (m) {
  document.getElementById("theme").textContent = m.result.hostContext.theme;
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 260 } }, "*");
});
</script></body></html>`;

type Seen = { calls: { name: string; arguments: unknown }[]; queued: string[] };

async function openSession(
  page: Page,
  parts: object[],
  opts: { renderMissing?: boolean; html?: string } = {},
): Promise<Seen> {
  const seen: Seen = { calls: [], queued: [] };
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
    route.fulfill({ json: { data: [fakeSession({ title: 'pages', created_at: T0, last_active_at: T0 })] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          { id: 'u1', role: 'user', status: 'done', created_at: T0, parts: [{ kind: 'text', text: 'Show me' }] },
          { id: 'm1', role: 'agent', status: 'done', created_at: T0, parts },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/outputs', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: 'origin/main', additions: 0, deletions: 0, files: [] } } }),
  );
  await page.route('**/api/sessions/s1/html-renders/r-1', (route) =>
    opts.renderMissing
      ? route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'No such page' } } })
      : route.fulfill({
          json: { data: { call_id: 'r-1', title: 'Weekly chart', height: 240, heights: [], created_at: T0 } },
        }),
  );
  await page.route('**/api/sessions/s1/html-renders/r-1/document', (route) =>
    route.fulfill({ contentType: 'text/html', body: opts.html ?? PAGE }),
  );
  await page.route('**/api/sessions/s1/mcp-apps', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            call_id: 'a-1',
            server: 'demo',
            tool: 'show',
            resource_uri: 'ui://demo/app',
            csp: null,
            permissions: [],
            prefers_border: true,
            tool_input: { board: 7 },
            tool_result: { content: [{ type: 'text', text: 'board 7' }] },
            created_at: T0,
          },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/mcp-apps/a-1/document', (route) =>
    route.fulfill({ contentType: 'text/html', body: APP }),
  );
  await page.route('**/api/sessions/s1/mcp-apps/a-1/tool-info', async (route) => {
    const { name } = route.request().postDataJSON() as { name: string };
    const tools: Record<string, object> = {
      show: { callable: true, read_only: true, title: null, tool: { name: 'show' } },
      save: { callable: true, read_only: false, title: 'Save the board', tool: { name: 'save' } },
    };
    await route.fulfill({
      json: { data: tools[name] ?? { callable: false, read_only: false, title: null, tool: null } },
    });
  });
  await page.route('**/api/sessions/s1/mcp-apps/a-1/tools/call', async (route) => {
    const body = route.request().postDataJSON() as { name: string; arguments: unknown };
    seen.calls.push(body);
    await route.fulfill({ json: { data: { content: [{ type: 'text', text: `ran ${body.name}` }] } } });
  });
  await page.route('**/api/sessions/s1/queue', async (route) => {
    seen.queued.push((route.request().postDataJSON() as { text: string }).text);
    await route.fulfill({ json: { data: { steered: false, queued: true, id: 'q1', note: null } } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return seen;
}

const app = (page: Page) => page.frameLocator('iframe[title="demo app"]');

test('a published page draws in a sandboxed frame where its call sits, and opens full screen', async ({ page }) => {
  await openSession(page, [
    { kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' },
    { kind: 'text', text: 'Revenue rose.' },
  ]);
  const frame = page.locator('iframe[title="Weekly chart"]');
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await expect(page.frameLocator('iframe[title="Weekly chart"]').locator('#title')).toHaveText('Weekly chart');
  // The live page's height wins over the agent's 240.
  await expect
    .poll(async () => (await page.locator('[data-html-render="r-1"]').boundingBox())?.height ?? 0)
    .toBeGreaterThan(300);
  await expect(page.getByText('Page: Weekly chart')).toHaveCount(0);
  await page.locator('[data-html-render="r-1"]').hover();
  await page.getByRole('button', { name: 'Open full screen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Expanded Weekly chart preview' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});

test('a published page that loads itself again draws again', async ({ page }) => {
  await openSession(page, [{ kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' }], {
    html: `<!doctype html><button onclick="this.textContent = 'Used'">Fresh</button><a onclick="location.reload()">Reset</a>`,
  });
  const frame = page.frameLocator('iframe[title="Weekly chart"]');
  await frame.getByRole('button', { name: 'Fresh' }).click();
  await expect(frame.getByRole('button', { name: 'Used' })).toBeVisible();
  await frame.getByText('Reset').click();
  await expect(frame.getByRole('button', { name: 'Fresh' })).toBeVisible();
});

test('a call whose page never came shows nothing', async ({ page }) => {
  await openSession(
    page,
    [
      { kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' },
      { kind: 'text', text: 'Done.' },
    ],
    {
      renderMissing: true,
    },
  );
  await expect(page.getByText('Done.')).toBeVisible();
  await expect(page.locator('iframe[title="Weekly chart"]')).toHaveCount(0);
});

test('an MCP App gets its call, sizes its frame, and asks before a tool that is not read-only', async ({ page }) => {
  const seen = await openSession(page, [
    { kind: 'step', text: 'demo · show', call_id: 'a-1' },
    { kind: 'mcp_app', call_id: 'a-1', server: 'demo', tool: 'show' },
    { kind: 'text', text: 'The board is above.' },
  ]);
  await expect(page.getByText('App: demo')).toHaveCount(0);
  const frame = page.locator('iframe[title="demo app"]');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await expect(app(page).locator('#input')).toHaveText('{"board":7}');
  await expect(app(page).locator('#result')).toHaveText('result [{"type":"text","text":"board 7"}]');
  await expect(app(page).locator('#theme')).toHaveText(/light|dark/);
  // The app's size report sets the row; its border is outside the 260 pixels.
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBe(260);

  await app(page).locator('#show').click();
  await expect(app(page).locator('#answer')).toHaveText('ok {"content":[{"type":"text","text":"ran show"}]}');

  await app(page).locator('#save').click();
  const ask = page.getByRole('alertdialog', { name: 'Allow demo to run Save the board?' });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('"card": 7');
  await ask.getByRole('button', { name: 'Deny' }).click();
  await expect(app(page).locator('#answer')).toHaveText('error Declined by the user.');
  expect(seen.calls.map((call) => call.name)).toEqual(['show']);

  await app(page).locator('#save').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Allow' }).click();
  await expect(app(page).locator('#answer')).toHaveText('ok {"content":[{"type":"text","text":"ran save"}]}');
  expect(seen.calls).toEqual([
    { name: 'show', arguments: {} },
    { name: 'save', arguments: { card: 7 } },
  ]);
});

test('an app’s message to the Session asks first, then queues', async ({ page }) => {
  const seen = await openSession(page, [{ kind: 'mcp_app', call_id: 'a-1', server: 'demo', tool: 'show' }]);
  await expect(app(page).locator('#input')).toHaveText('{"board":7}');
  await app(page).locator('#send').click();
  const ask = page.getByRole('alertdialog', { name: 'Send this message from demo?' });
  await expect(ask).toContainText('Card 7 is done');
  await ask.getByRole('button', { name: 'Allow' }).click();
  await expect(app(page).locator('#answer')).toHaveText('ok {}');
  expect(seen.queued).toEqual(['Card 7 is done']);
});

test('an app’s message that is a command or a confirm word says so before it is sent', async ({ page }) => {
  const seen = await openSession(page, [{ kind: 'mcp_app', call_id: 'a-1', server: 'demo', tool: 'show' }]);
  await expect(app(page).locator('#input')).toHaveText('{"board":7}');
  const ask = page.getByRole('alertdialog', { name: 'Send this message from demo?' });
  const send = async (text: string) => {
    await app(page)
      .locator('#send')
      .evaluate((button, said) => {
        button.dataset.text = said;
      }, text);
    await app(page).locator('#send').click();
    await expect(ask).toContainText(text);
  };
  for (const [text, command] of [
    [' /clear ', '/clear'],
    ['/compact', '/compact'],
    ['/goal ship the board', '/goal'],
    ['/btw what changed?', '/btw'],
  ] as const) {
    await send(text);
    await expect(ask).toContainText(`The console reads this as its command ${command}.`);
    await ask.getByRole('button', { name: 'Deny' }).click();
  }
  await send('Do it');
  await expect(ask).toContainText('In an Alert Session this confirms the Alert and starts its Fix.');
  await ask.getByRole('button', { name: 'Deny' }).click();
  await send('Do it once the board is saved');
  await expect(ask).not.toContainText('In an Alert Session');
  await ask.getByRole('button', { name: 'Deny' }).click();
  expect(seen.queued).toEqual([]);
});

test('an app that leaves its page is stopped', async ({ page }) => {
  await openSession(page, [{ kind: 'mcp_app', call_id: 'a-1', server: 'demo', tool: 'show' }]);
  await expect(app(page).locator('#input')).toHaveText('{"board":7}');
  await app(page).locator('#leave').click();
  await expect(page.getByText('The demo app left its page and was stopped')).toBeVisible();
});

test('a full-screen MCP App covers the whole window at Medium, the default display size', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ops-console-ui-scale', 'medium'));
  await openSession(page, [
    { kind: 'step', text: 'demo · show', call_id: 'a-1' },
    { kind: 'mcp_app', call_id: 'a-1', server: 'demo', tool: 'show' },
  ]);
  await expect(app(page).locator('#theme')).toHaveText(/light|dark/);
  // The console refuses full screen within 5 seconds of input on its own page, and the test's page load counts as one.
  await page.waitForTimeout(5_100);
  // By key: the test driver's click misses inside the frame of a zoomed page.
  await app(page).getByRole('button', { name: 'Full' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
  const box = await page.locator('[data-mcp-app-fullscreen]').boundingBox();
  const view = page.viewportSize();
  expect(Math.round(box?.width ?? 0)).toBe(view?.width);
  expect(Math.round(box?.height ?? 0)).toBe(view?.height);
});

test('a relative link in an agent’s page leads nowhere', async ({ page }) => {
  await openSession(page, [{ kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' }]);
  const chart = page.frameLocator('iframe[title="Weekly chart"]');
  await chart.getByRole('link', { name: 'Pricing' }).click();
  await page.waitForTimeout(500);
  await expect(chart.locator('#title')).toHaveText('Weekly chart');
  await expect(page.getByRole('complementary', { name: 'Browser' })).toBeHidden();
  expect(page.context().pages()).toHaveLength(1);
});

test('the page that frames an agent’s HTML writes none on the console’s own origin', async ({ page }) => {
  // As a development server answers it: with no policy that sandboxes it.
  await page.route('**/agent-page.html', async (route) => {
    const { 'content-security-policy': _, ...headers } = (await route.fetch()).headers();
    await route.fulfill({ response: await route.fetch(), headers });
  });
  await openSession(page, []);
  const ran = await page.evaluate(async (path) => {
    const written = async (sandbox: string | null) => {
      const frame = document.createElement('iframe');
      if (sandbox !== null) frame.setAttribute('sandbox', sandbox);
      frame.src = path;
      document.body.append(frame);
      const said: string[] = [];
      addEventListener('message', (event) => event.source === frame.contentWindow && said.push(event.data));
      await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
      frame.contentWindow?.postMessage('<script>parent.postMessage("ran on " + origin, "*")</script>', '*');
      await new Promise((resolve) => setTimeout(resolve, 500));
      return said.filter((one) => String(one).startsWith('ran'));
    };
    return { sandboxed: await written('allow-scripts'), plain: await written(null) };
  }, AGENT_PAGE_PATH);
  expect(ran).toEqual({ sandboxed: ['ran on null'], plain: [] });
});

test('the console page runs only the script it was built with, and an agent’s page, an app and a theme’s CSS still work', async ({
  page,
}) => {
  const refused: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
  });
  await page.addInitScript(() => {
    const css = 'html { outline: 3px solid rgb(1, 2, 3); }';
    const theme = { version: 1, name: 'Night shift', appearance: 'light', colors: { canvas: '#faf9f7' }, css };
    localStorage.setItem('ops-console-custom-themes', JSON.stringify([theme]));
    localStorage.setItem('ops-console-theme-picks', JSON.stringify({ light: 'night-shift', dark: 'night-shift' }));
  });
  await openSession(page, [
    { kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' },
    { kind: 'mcp_app', call_id: 'a-1', server: 'demo', tool: 'show' },
  ]);
  await expect(page.frameLocator('iframe[title="Weekly chart"]').locator('#title')).toHaveText('Weekly chart');
  await expect(app(page).locator('#result')).toHaveText('result [{"type":"text","text":"board 7"}]');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).outlineColor)).toBe('rgb(1, 2, 3)');
  expect(refused).toEqual([]);

  await page.route('https://example.com/other.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: "ran.push('another host')" }),
  );
  const ran = await page.evaluate(async () => {
    const seen: string[] = [];
    Object.assign(window, { ran: seen });
    const picture = document.createElement('div');
    picture.innerHTML = `<img src="data:," onerror="ran.push('a handler')">`;
    const inline = document.createElement('script');
    inline.textContent = "ran.push('inline')";
    const other = document.createElement('script');
    other.src = 'https://example.com/other.js';
    const settled = [picture.querySelector('img'), other].map(
      (node) =>
        new Promise((resolve) => {
          node?.addEventListener('load', resolve);
          node?.addEventListener('error', resolve);
        }),
    );
    document.body.append(picture, inline, other);
    await Promise.all(settled);
    return seen;
  });
  expect(ran).toEqual([]);
});
