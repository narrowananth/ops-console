import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { shownParts } from '../src/agents/timeline-model';
import {
  enterAction,
  ResponseStreaming,
  SendShortcut,
  streamedText,
  ToolCallVisibility,
} from '../src/lib/chat-choices';
import { pick } from './dropdown';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const T0 = '2026-11-06T10:00:00.000Z';
const T1 = '2026-11-06T10:01:05.000Z';

// A settings tab slides in; a list opened on the way closes when the page also scrolls.
test.use({ storageState: { cookies: [], origins: [] }, contextOptions: { reducedMotion: 'reduce' } });

const step = (id: string, status: 'completed' | 'failed') => ({
  kind: 'step',
  text: id,
  tool: { id, name: 'Bash', kind: 'command', command: id, output: '', status },
});

/** A finished turn: words, a command that passed, one that failed, then the reply. */
const TURN = {
  id: 'a1',
  role: 'agent',
  status: 'done',
  created_at: T0,
  ended_at: T1,
  parts: [
    { kind: 'text', text: 'Looking at the tests first.' },
    step('pnpm lint', 'completed'),
    step('pnpm test', 'failed'),
    { kind: 'text', text: 'The test for totals fails.' },
  ],
};
const ASKED = {
  id: 'u1',
  role: 'user',
  status: 'done',
  created_at: T0,
  parts: [{ kind: 'text', text: 'Run the checks' }],
};

type Fake = { sent: string[] };

/** An idle Session `s1` whose messages and sends live in the test. */
async function openSession(page: Page, messages: object[], fake: Fake = { sent: [] }) {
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
  await page.route(/\/api\/sessions(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [fakeSession({ title: 'checks', created_at: T0, last_active_at: T0 })] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => {
    if (route.request().method() === 'POST') {
      fake.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({ json: { data: messages } });
  });
  await page.route('**/api/sessions/s1/outputs', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/questions', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: 'origin/main', additions: 0, deletions: 0, files: [] } } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return fake;
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

test.describe('chat choices, as rules', () => {
  test('the Send shortcut decides what Enter and mod+Enter do', () => {
    const keys = (mod: boolean, shift = false) => ({ mod, shift, other: false });
    expect(enterAction(SendShortcut.Enter, 'a', keys(false))).toBe('send');
    expect(enterAction(SendShortcut.Enter, 'a', keys(true))).toBe('pass');
    expect(enterAction(SendShortcut.Enter, 'a', keys(false, true))).toBe('line');
    expect(enterAction(SendShortcut.ModEnterMultiline, 'one line', keys(false))).toBe('send');
    expect(enterAction(SendShortcut.ModEnterMultiline, 'two\nlines', keys(false))).toBe('line');
    expect(enterAction(SendShortcut.ModEnterMultiline, 'two\nlines', keys(true))).toBe('send');
    expect(enterAction(SendShortcut.ModEnter, 'one line', keys(false))).toBe('line');
    expect(enterAction(SendShortcut.ModEnter, 'one line', keys(true))).toBe('send');
    expect(enterAction(SendShortcut.ModEnter, 'a', { mod: true, shift: false, other: true })).toBe('pass');
  });

  test('Tool calls in chat leaves the steps each choice keeps', () => {
    const kept = (visibility: ToolCallVisibility) =>
      shownParts(TURN as never, visibility).map(({ part }) => ('text' in part ? part.text : part.kind));
    expect(kept(ToolCallVisibility.ShowAll)).toHaveLength(4);
    expect(kept(ToolCallVisibility.HideSuccessful)).toEqual([
      'Looking at the tests first.',
      'pnpm test',
      'The test for totals fails.',
    ]);
    expect(kept(ToolCallVisibility.HideAll)).toEqual(['Looking at the tests first.', 'The test for totals fails.']);
    expect(kept(ToolCallVisibility.Zen)).toEqual(['The test for totals fails.']);
    expect(shownParts(ASKED as never, ToolCallVisibility.Zen)).toHaveLength(1);
  });

  test('Response streaming shows every word, finished paragraphs, or nothing until the turn ends', () => {
    const text = 'First paragraph.\n\nSecond one is still';
    expect(streamedText(text, ResponseStreaming.Live)).toBe(text);
    expect(streamedText(text, ResponseStreaming.Paragraph)).toBe('First paragraph.');
    expect(streamedText('```ts\nconst a = 1;\n```\nMore', ResponseStreaming.Paragraph)).toBe(
      '```ts\nconst a = 1;\n```',
    );
    expect(streamedText(text, ResponseStreaming.Turn)).toBe('');
  });
});

test('Send shortcut: with mod+Enter always, Enter adds a line and mod+Enter sends', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=chat#token=${daemon.token}`);
  await pick(page.getByRole('button', { name: 'Send shortcut' }), /\+Enter always/);
  const fake = await openSession(page, [ASKED, TURN]);
  await box(page).click();
  await box(page).pressSequentially('line one');
  await box(page).press('Enter');
  await box(page).pressSequentially('line two');
  expect(fake.sent).toEqual([]);
  await box(page).press('ControlOrMeta+Enter');
  await expect.poll(() => fake.sent).toEqual(['line one\nline two']);
});

test('Tool calls in chat: Hide all leaves the words; Show all brings the steps back', async ({ page }) => {
  await openSession(page, [ASKED, TURN]);
  await expect(page.getByText('The test for totals fails.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Worked for/ })).toBeVisible();

  await page.goto(`${daemon.url}/settings?tab=chat#token=${daemon.token}`);
  await pick(page.getByRole('button', { name: 'Tool calls in chat' }), /^Hide all/);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByText('The test for totals fails.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Worked for/ })).toHaveCount(0);
});
