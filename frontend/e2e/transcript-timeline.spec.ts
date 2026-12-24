import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { formatDuration, messageSegments, readText, summarizeWork } from '../src/agents/timeline-model';
import { asClipboardText } from './clipboard';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const T0 = '2026-11-06T10:00:00.000Z';
const T1 = '2026-11-06T10:01:05.000Z';

const tool = (id: string, kind: string, extra: object) => ({
  kind: 'step',
  text: id,
  tool: { id, name: id, kind, status: 'completed', ...extra },
});

/** A finished turn: a read, a command and a search, then the reply. */
const WORKED = {
  id: 'a1',
  role: 'agent',
  status: 'done',
  created_at: T0,
  ended_at: T1,
  parts: [
    { kind: 'text', text: 'Looking at the config first.' },
    tool('Read', 'read', {
      path: '/work/apis/src/app.ts',
      output: '     1→const port = 3000;\n     2→export default port;',
    }),
    tool('Bash', 'command', {
      command: 'pnpm test',
      output: 'FAIL src/app.test.ts\n1 failed',
      exit_code: 1,
      status: 'failed',
    }),
    tool('Grep', 'search', { pattern: 'port', path: '/work/apis/src', output: 'src/app.ts:1' }),
    { kind: 'text', text: 'The port is **3000**.' },
  ],
};

async function openSession(page: Page, messages: object[]) {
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
      json: { data: [fakeSession({ title: 'flow', created_at: T0, last_active_at: T0, folder: '/work/apis' })] },
    }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: messages } }));
  await page.route('**/api/sessions/s1/outputs', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: 'origin/main', additions: 0, deletions: 0, files: [] } } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
}

const agent = (id: string, text: string) => ({
  id,
  role: 'agent',
  status: 'done',
  created_at: T0,
  parts: [{ kind: 'text', text }],
});

test.describe('timeline model', () => {
  test('durations read as t3code reads them', () => {
    expect(formatDuration(450)).toBe('450ms');
    expect(formatDuration(4_260)).toBe('4.3s');
    expect(formatDuration(59_600)).toBe('1m 0s');
    expect(formatDuration(65_000)).toBe('1m 5s');
    expect(formatDuration(3_600_000)).toBe('1h');
  });

  test('a finished turn folds its work and keeps its reply; a stopped one says so', () => {
    const segments = messageSegments(WORKED as never);
    expect(segments.map((one) => one.kind)).toEqual(['fold', 'part']);
    expect(segments[0]?.kind === 'fold' && segments[0].label).toBe('Worked for 1m 5s');
    expect(segments[0]?.kind === 'fold' && segments[0].failed).toBe(true);
    const stopped = messageSegments({ ...WORKED, stopped: true } as never);
    expect(stopped[0]?.kind === 'fold' && stopped[0].label).toBe('You stopped after 1m 5s');
    // While it streams nothing folds: the work shows as one group.
    const live = messageSegments({ ...WORKED, status: 'streaming' } as never);
    expect(live.map((one) => one.kind)).toEqual(['part', 'work', 'part']);
  });

  test('a work group sums up its two leading kinds of action', () => {
    const parts = WORKED.parts.filter((part) => part.kind === 'step') as never[];
    expect(summarizeWork(parts).summary).toBe('Read 1 file, ran 1 command, and performed 1 other action');
    expect(readText('     1→a\n     2→b')).toBe('a\nb');
  });
});

test('a finished turn folds its work under Worked for, each call opens to its output', async ({ page }) => {
  await openSession(page, [WORKED]);
  await expect(page.getByText('The port is 3000.')).toBeVisible();
  await expect(page.getByText('Looking at the config first.')).toHaveCount(0);
  const fold = page.getByRole('button', { name: 'Worked for 1m 5s, a tool call failed' });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await fold.click();
  await expect(page.getByText('Looking at the config first.')).toBeVisible();
  const group = page.getByRole('button', { name: /^Read 1 file, ran 1 command/ });
  await group.click();
  await page.getByRole('button', { name: 'Failed pnpm test, tool call failed' }).click();
  const command = page.locator('[data-output="command"]');
  await expect(command.locator('[data-panel="command"]')).toHaveText('$ pnpm test');
  await expect(command.locator('[data-panel="output"]')).toContainText('1 failed');
  await expect(command).toContainText('Exit code 1.');
  // Paths inside the Session's folder show from there; a read shows the file's own lines, without Claude Code's numbers.
  await expect(page.getByRole('button', { name: 'Searched for port in src' })).toBeVisible();
  await page.getByRole('button', { name: 'Read src/app.ts' }).click();
  await expect(page.locator('[data-output="read"] [data-panel="output"]')).toHaveText(
    'const port = 3000;export default port;',
  );
});

test('a copied reply or selection holds what was said, not the tool steps', async ({ page }) => {
  await openSession(page, [
    { ...agent('u1', 'Which port?'), role: 'user' },
    WORKED,
    agent('a2', 'Restart it to apply.'),
  ]);
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole('button', { name: 'Copy response' }).first().click();
  await expect.poll(read).toBe(asClipboardText('Looking at the config first.\n\nThe port is **3000**.'));

  const fold = page.getByRole('button', { name: 'Worked for 1m 5s, a tool call failed' });
  await fold.click();
  const group = page.getByRole('button', { name: /^Read 1 file, ran 1 command/ });
  await group.click();
  await page.getByRole('button', { name: 'Failed pnpm test, tool call failed' }).click();
  const select = (from: string, to: string) =>
    page.evaluate(
      ([start, end]) => {
        const textNode = (words: string) => {
          const walk = document.createTreeWalker(
            document.querySelector('[data-timeline]') as Node,
            NodeFilter.SHOW_TEXT,
          );
          while (walk.nextNode()) if (walk.currentNode.textContent?.includes(words)) return walk.currentNode as Text;
          throw new Error(`no text ${words}`);
        };
        const last = textNode(end);
        window.getSelection()?.setBaseAndExtent(textNode(start), 0, last, last.length);
      },
      [from, to] as const,
    );
  // From the prompt, and from inside a reply: each starts the copy in another element.
  for (const from of ['Which port?', 'Looking at the config first.']) {
    await select(from, 'Restart it to apply.');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(read).toContain('Restart it to apply.');
    const copied = await read();
    expect(copied.startsWith(from)).toBe(true);
    expect(copied).toContain('The port is **3000**.');
    expect(copied).not.toMatch(/pnpm test|1 failed|Read 1 file|Worked for/);
  }
  // Inside one step, its own text copies.
  await select('1 failed', '1 failed');
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(read).toContain('1 failed');
});

test('a code block has its language, wrap, copy and Run in terminal', async ({ page }) => {
  await openSession(page, [agent('a1', 'Run:\n\n```bash\npnpm install\n```\n\nAnd read:\n\n```ts\nconst a = 1;\n```')]);
  const shell = page.locator('[data-code-block="bash"]');
  await expect(shell).toContainText('bash');
  await expect(shell.locator('pre')).toHaveText('pnpm install');
  const ts = page.locator('[data-code-block="ts"]');
  await expect(ts.getByRole('button', { name: 'Run in terminal' })).toHaveCount(0);

  // Wrap follows Settings › Chat › Wrap code (on), and each block switches its own.
  await expect(shell).toHaveAttribute('data-wrap', 'true');
  await shell.getByRole('button', { name: 'Disable line wrap' }).click();
  await expect(shell).toHaveAttribute('data-wrap', 'false');
  await expect(ts).toHaveAttribute('data-wrap', 'true');

  await shell.getByRole('button', { name: 'Copy code' }).click();
  await expect(shell.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(asClipboardText('pnpm install'));

  const started = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/sessions/s1/processes'),
  );
  await page.route('**/api/sessions/s1/processes', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 500, json: { error: 'not here' } })
      : route.fallback(),
  );
  await shell.getByRole('button', { name: 'Run in terminal' }).click();
  expect((await started).postDataJSON()).toEqual({ name: 'Chat code block', command: 'pnpm install' });
});

test('math typesets once Render math is on, and copies as TeX', async ({ page }) => {
  await openSession(page, [agent('a1', 'Energy is $E = mc^2$ and $5 and $10 stay.\n\n$$\n\\int_0^1 x\\,dx\n$$')]);
  await expect(page.getByText('$E = mc^2$', { exact: false })).toBeVisible();
  await expect(page.getByRole('math')).toHaveCount(0);

  await page.evaluate(() => localStorage.setItem('ops-console:chat.render-math', 'true'));
  await page.reload();
  await expect(page.getByRole('math')).toHaveCount(2);
  await expect(page.getByText('$5 and $10 stay.', { exact: false })).toBeVisible();
  // KaTeX's MathML is the one math a screen reader finds; the formula keeps its TeX for a copy.
  await expect(page.locator('[data-tex="$E = mc^2$"]').getByRole('math')).toHaveCount(1);
  await expect(page.locator('div[data-tex^="$$"]').getByRole('math')).toHaveCount(1);
});

test('Settings › Chat switches Render math and Wrap code', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=chat#token=${daemon.token}`);
  const math = page.getByRole('switch', { name: 'Render math' });
  const wrap = page.getByRole('switch', { name: 'Wrap code' });
  await expect(math).toHaveAttribute('aria-checked', 'false');
  await expect(wrap).toHaveAttribute('aria-checked', 'true');
  await math.click();
  await wrap.click();
  await expect(math).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('ops-console:chat.render-math'))).toBe('true');
  expect(await page.evaluate(() => localStorage.getItem('ops-console:chat.wrap-code'))).toBe('false');
});

test('a table copies as Markdown, CSV and for chat apps; a details block opens', async ({ page }) => {
  await openSession(page, [
    agent(
      'a1',
      '| Name | Port |\n| :--- | ---: |\n| web, api | 3000 |\n| db | 5432 |\n\n<details><summary>Logs</summary>\n\nHidden line\n\n</details>',
    ),
  ]);
  const copy = page.getByRole('button', { name: /^(Copy table|Copied)$/ });
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  await copy.click();
  await page.getByRole('menuitem', { name: 'Copy as Markdown' }).click();
  await expect.poll(read).toBe(asClipboardText('| Name | Port |\n| :--- | ---: |\n| web, api | 3000 |\n| db | 5432 |'));
  await copy.click();
  await page.getByRole('menuitem', { name: 'Copy as CSV' }).click();
  await expect.poll(read).toBe(asClipboardText('Name,Port\n"web, api",3000\ndb,5432'));
  await copy.click();
  await page.getByRole('menuitem', { name: 'Copy for chat apps' }).click();
  await expect
    .poll(read)
    .toBe(asClipboardText('```\nName      Port\n--------  ----\nweb, api  3000\ndb        5432\n```'));

  const details = page.getByRole('button', { name: 'Logs' });
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Hidden line')).toBeHidden();
  await details.click();
  await expect(page.getByText('Hidden line')).toBeVisible();
});

test('a long conversation draws only what is near the screen; find and the map still reach every message', async ({
  page,
}) => {
  const messages = Array.from({ length: 300 }, (_, n) => ({
    id: `m${n}`,
    role: n % 2 === 0 ? 'user' : 'agent',
    status: 'done',
    created_at: T0,
    parts: [{ kind: 'text', text: `message number ${n}` }],
  }));
  await openSession(page, messages);
  await expect(page.getByText('message number 299', { exact: true })).toBeInViewport();
  expect(await page.locator('[data-timeline] > [data-message-id]').count()).toBeLessThan(60);

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  await page.getByRole('searchbox', { name: 'Find in the Session' }).fill('message number 7');
  // "7" and "70" to "79": 11 matches, the first the oldest.
  await expect(page.getByRole('search')).toContainText('1/11');
  await expect(page.getByText('message number 7', { exact: true })).toBeInViewport();

  const marks = page.getByRole('navigation', { name: 'Conversation map' }).getByRole('button');
  await expect(marks).toHaveCount(300);
  // 300 marks share the rail, so each is a pixel or two tall and its neighbour's bar covers its middle: the click goes
  // to the mark itself.
  await marks.nth(150).dispatchEvent('click');
  await expect(page.getByText('message number 150', { exact: true })).toBeInViewport();
  await expect(marks.nth(150)).toHaveAttribute('aria-current', 'location');
});

for (const size of ['small', 'medium', 'large'])
  test(`a tall message ends above the reply under it at display size ${size}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('ops-console-ui-scale', value), size);
    const paste = Array.from({ length: 120 }, (_, n) => `Installing gem ${n}`).join('\n');
    await openSession(page, [
      { id: 'u1', role: 'user', status: 'done', created_at: T0, parts: [{ kind: 'text', text: paste }] },
      agent('a1', 'The install failed.'),
    ]);
    await expect(page.getByText('The install failed.')).toBeInViewport();
    // The rows' own margins are 8px each, less what the display size takes off.
    const gap = () =>
      page.evaluate(() => {
        const row = (id: string) =>
          document.querySelector(`[data-timeline] > [data-message-id="${id}"]`)?.getBoundingClientRect();
        return (row('a1')?.top ?? 0) - (row('u1')?.bottom ?? 0);
      });
    await expect.poll(gap).toBeGreaterThan(10);
    expect(await gap()).toBeLessThan(20);
  });

for (const size of ['small', 'medium', 'large'])
  test(`find puts a match deep in a tall message a third down the view at display size ${size}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('ops-console-ui-scale', value), size);
    const paste = Array.from({ length: 300 }, (_, n) => (n === 200 ? 'the needle line' : `Installing gem ${n}`)).join(
      '\n',
    );
    await openSession(page, [
      { id: 'u1', role: 'user', status: 'done', created_at: T0, parts: [{ kind: 'text', text: paste }] },
      agent('a1', 'The install failed.'),
    ]);
    await expect(page.getByText('The install failed.')).toBeInViewport();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    await page.getByRole('searchbox', { name: 'Find in the Session' }).fill('needle');
    await expect(page.getByRole('search')).toContainText('1/1');
    // How far down the view the match sits, as a share of the view's height.
    const share = () =>
      page.evaluate(() => {
        const list = document.querySelector('[data-timeline]');
        let view = list?.parentElement ?? null;
        while (view && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
        const walker = document.createTreeWalker(list as Node, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const at = walker.currentNode.textContent?.indexOf('needle') ?? -1;
          if (at === -1 || !view) continue;
          const range = document.createRange();
          range.setStart(walker.currentNode, at);
          range.setEnd(walker.currentNode, at + 6);
          const box = view.getBoundingClientRect();
          return (range.getBoundingClientRect().top - box.top) / box.height;
        }
        return -1;
      });
    await expect.poll(share).toBeCloseTo(1 / 3, 1);
  });
