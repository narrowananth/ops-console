import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { commandBody, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-03T09:00:00.000Z';

const REPO = {
  id: 'r1',
  name: 'checkout-api',
  path: '/work/checkout-api',
  host: 'github',
  remote_slug: 'example/checkout-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

const SESSION = fakeSession({
  title: 'Fix the review account',
  state: 'waiting_input',
  created_at: NOW,
  last_active_at: NOW,
});

const QUESTIONS = [
  {
    kind: 'question',
    text: 'How should I fix the missing data?',
    header: 'Fix approach',
    multi_select: false,
    options: [
      { label: 'SQL script', description: 'Idempotent, you run it' },
      { label: 'Auto-provision', description: 'The code creates it' },
    ],
  },
  {
    kind: 'question',
    text: 'Which stores?',
    header: 'Stores',
    multi_select: true,
    options: [
      { label: 'store-a', description: '' },
      { label: 'store-b', description: '' },
    ],
  },
];

const REQUEST = {
  request_id: 'toolu_1',
  asked_at: NOW,
  questions: [
    ...QUESTIONS.map(({ kind: _kind, ...question }) => ({ id: question.text, secret: false, ...question })),
    { id: 'key', header: 'Key', text: 'Paste the API key', multi_select: false, secret: true, options: [] },
  ],
};

type Call = { method: string; url: string; body: unknown };

async function open(page: import('@playwright/test').Page, calls: Call[]) {
  let pending = true;
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [SESSION] } }));
  await page.route(/\/api\/sessions\/s1\/questions(\/.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { data: pending ? [REQUEST] : [] } });
    calls.push({ method: request.method(), url: request.url(), body: commandBody(request) });
    pending = false;
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) =>
    route.fulfill({
      json: {
        data: [
          { id: 'm1', role: 'user', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'Fix it' }] },
          { id: 'm2', role: 'agent', status: 'done', created_at: NOW, parts: QUESTIONS },
        ],
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return page.getByRole('region', { name: 'The agent asks' });
}

test('the agent’s questions show one at a time, keep their picks through a reload, and send one answer each', async ({
  page,
}) => {
  const calls: Call[] = [];
  let panel = await open(page, calls);
  await expect(panel.getByText('Fix approach')).toBeVisible();
  await expect(panel.getByText('Idempotent, you run it')).toBeVisible();
  await expect(panel.getByText('1 / 3')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Next' })).toBeDisabled();

  await panel.getByRole('radio', { name: /SQL script/ }).check();
  await expect(panel.getByText('2 / 3')).toBeVisible();
  await panel.getByRole('checkbox', { name: 'store-a' }).check();
  await panel.getByRole('checkbox', { name: 'store-b' }).check();

  // A reload keeps the picks and the question the operator was on.
  await page.waitForTimeout(500);
  await page.reload();
  panel = page.getByRole('region', { name: 'The agent asks' });
  await expect(panel.getByText('2 / 3')).toBeVisible();
  await expect(panel.getByRole('checkbox', { name: 'store-b' })).toBeChecked();
  await panel.getByRole('button', { name: 'Next' }).click();

  // The secret is asked in a Masked field.
  const secret = panel.getByLabel('Secret answer');
  await expect(secret).toHaveAttribute('type', 'password');
  await expect(panel.getByRole('button', { name: 'Send answers' })).toBeDisabled();
  await secret.fill('sk-live-0123456789');
  await panel.getByRole('button', { name: 'Send answers' }).click();
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'POST',
        url: expect.stringContaining('/api/sessions/s1/questions/toolu_1'),
        body: {
          answers: {
            'How should I fix the missing data?': ['SQL script'],
            'Which stores?': ['store-a', 'store-b'],
            key: ['sk-live-0123456789'],
          },
        },
      },
    ]);
  await expect(panel).toBeHidden();
  // The secret was never written to the browser's storage.
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('sk-live');
});

test('a question can be dismissed without an answer, and a message typed meanwhile queues', async ({ page }) => {
  const calls: Call[] = [];
  const queued: unknown[] = [];
  // Enter steers by default; a turn waiting on a question cannot take it, so the daemon queues it with a note.
  await page.route(/\/api\/sessions\/s1\/steer$/, (route) => {
    queued.push(commandBody(route.request()));
    return route.fulfill({
      json: { data: { steered: false, queued: true, id: 'q1', note: 'The agent waits on your answer.' } },
    });
  });
  const panel = await open(page, calls);

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('also check the logs');
  await page.keyboard.press('Enter');
  await expect.poll(() => queued).toEqual([{ text: 'also check the logs' }]);

  await panel.getByRole('button', { name: 'Dismiss question without answering' }).click();
  await expect
    .poll(() => calls)
    .toEqual([{ method: 'DELETE', url: expect.stringContaining('/api/sessions/s1/questions/toolu_1'), body: null }]);
  await expect(panel).toBeHidden();
});

test('an option that replaces a typed answer moves the text to the message box, and Put back returns it', async ({
  page,
}) => {
  const panel = await open(page, []);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('check staging first');
  await panel.getByRole('textbox', { name: 'Or type your own answer' }).fill('A migration, not a script');
  await panel.getByRole('radio', { name: /SQL script/ }).check();
  await expect.poll(() => box.innerText()).toMatch(/^check staging first\s+A migration, not a script\s*$/);
  // A single choice moves on to the next question; the first one still offers its text back.
  await expect(panel.getByText('Which stores?')).toBeVisible();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByRole('status')).toContainText('moved to the message box');
  await panel.getByRole('button', { name: 'Put back' }).click();
  await expect(panel.getByRole('textbox', { name: 'Or type your own answer' })).toHaveValue(
    'A migration, not a script',
  );
  await expect.poll(() => box.innerText()).toMatch(/^check staging first\s*$/);
});

test('a file attached to an answer uploads and goes with that question’s answer', async ({ page }) => {
  const calls: Call[] = [];
  const saved = { name: 'trace.log', path: '/data/attachments/s1/1.log', size: 4, type: 'text/plain' };
  await page.route(/\/api\/sessions\/s1\/attachments\?name=/, (route) => route.fulfill({ json: { data: saved } }));
  const panel = await open(page, calls);
  await panel.getByRole('textbox', { name: 'Or type your own answer' }).fill('See the trace');
  await panel.locator('input[type=file]').setInputFiles({
    name: 'trace.log',
    mimeType: 'text/plain',
    buffer: Buffer.from('boom'),
  });
  await expect(panel.getByRole('list', { name: 'Files to send' })).toContainText('trace.log');
  await panel.getByRole('button', { name: 'Next' }).click();
  // The next question has files of its own: none yet.
  await expect(panel.getByRole('list', { name: 'Files to send' })).toBeHidden();
  await panel.getByRole('checkbox', { name: 'store-a' }).check();
  await panel.getByRole('button', { name: 'Next' }).click();
  // A secret takes no files.
  await expect(panel.getByRole('button', { name: 'Attach files' })).toBeHidden();
  await panel.getByLabel('Secret answer').fill('sk-live-0123456789');
  await panel.getByRole('button', { name: 'Send answers' }).click();
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'POST',
        url: expect.stringContaining('/api/sessions/s1/questions/toolu_1'),
        body: {
          answers: {
            'How should I fix the missing data?': ['See the trace'],
            'Which stores?': ['store-a'],
            key: ['sk-live-0123456789'],
          },
          attachments: { 'How should I fix the missing data?': [saved] },
        },
      },
    ]);
});
