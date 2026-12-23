import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T09:00:00.000Z';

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

type Started = { model: string; session_id: string | null; error: string | null };

/** A new Repo Session that has not run: no agent has taken it yet. */
const FRESH = fakeSession({ id: 's1', title: 'New Session', agent: null, created_at: NOW, last_active_at: NOW });

/**
 * Opens the Session with a daemon that records what the composer sends: a fan-out answers with `answer` for the
 * models it was given, a plain send is counted.
 */
async function open(page: Page, session: FakeSession, answer: (models: string[]) => Started[]) {
  const state = { fanOuts: [] as { text: string; models: string[] }[], sent: [] as string[], model: session.model };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [{ ...session, model: state.model }] } }),
  );
  await page.route(/\/api\/sessions\/s1$/, (route) => {
    const patch = route.request().postDataJSON() ?? {};
    if (patch.model) state.model = patch.model;
    return route.fulfill({ json: { data: { ...session, model: state.model } } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      state.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.route(/\/api\/sessions\/s1\/fan-out$/, (route) => {
    const body = route.request().postDataJSON();
    state.fanOuts.push({ text: body.text, models: body.models });
    return route.fulfill({ status: 202, json: { data: { started: answer(body.models) } } });
  });
  await page.route(/\/api\/sessions\/s1\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/file-menu\?.*/, (route) => route.fulfill({ json: { data: { items: [] } } }));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return state;
}

const everyoneStarts = (models: string[]): Started[] =>
  models.map((model, index) => ({ model, session_id: index === 0 ? 's1' : `s${index + 10}`, error: null }));

/** A model's row; the default model's name carries a `default` tag after it. */
const option = (page: Page, name: string) =>
  page.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: new RegExp(`^${name}( default)?$`) });

test('shift-click picks several models and one send starts a Session for each', async ({ page }) => {
  const state = await open(page, FRESH, everyoneStarts);
  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await pill.click();
  await expect(page.getByText('Shift-click to send the first message to several models')).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Model' })).toHaveAttribute('aria-multiselectable', 'true');
  await option(page, 'Sonnet 5.5').click({ modifiers: ['Shift'] });
  await option(page, 'Haiku 5.5').click({ modifiers: ['Shift'] });
  for (const name of ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5'])
    await expect(option(page, name)).toHaveAttribute('aria-selected', 'true');
  await expect(pill).toContainText('Opus 5.5, Sonnet 5.5, 1 more');
  await page.keyboard.press('Escape');

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await box.pressSequentially('fix the rounding');
  await box.press('Enter');
  await expect.poll(() => state.fanOuts).toHaveLength(1);
  expect(state.fanOuts[0]).toEqual({
    text: 'fix the rounding',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  });
  expect(state.sent).toEqual([]);
  await expect(
    page.getByRole('status').filter({ hasText: 'Started 2 more Sessions in the background.' }),
  ).toBeVisible();
  await expect(box).toHaveText('');
  // The selection is spent: the pill names the Session's own model again.
  await expect(pill).toContainText('Opus 5.5 Medium');
});

test('a model that could not start stays picked and its words come back', async ({ page }) => {
  const state = await open(page, FRESH, (models) => [
    { model: models[0] ?? '', session_id: 's1', error: null },
    { model: models[1] ?? '', session_id: null, error: 'the worktree could not be made' },
  ]);
  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await pill.click();
  await option(page, 'Sonnet 5.5').click({ modifiers: ['Shift'] });
  await page.keyboard.press('Escape');
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await box.pressSequentially('check the totals');
  await box.press('Enter');
  await expect.poll(() => state.fanOuts).toHaveLength(1);
  await expect(
    page.getByRole('status').filter({ hasText: 'did not start: the worktree could not be made' }),
  ).toBeVisible();
  await expect(box).toHaveText('check the totals');
  // One model left is a plain pick, not a selection.
  await expect(pill).toContainText('Opus 5.5 Medium');
});

test('shift-clicking back to one model sends as one, and a plain click drops the selection', async ({ page }) => {
  const state = await open(page, FRESH, everyoneStarts);
  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await pill.click();
  await option(page, 'Sonnet 5.5').click({ modifiers: ['Shift'] });
  await expect(pill).toContainText('Opus 5.5, Sonnet 5.5');
  await option(page, 'Opus 5.5').click({ modifiers: ['Shift'] });
  // Sonnet alone: it becomes the Session's model.
  await expect.poll(() => state.model).toBe('claude-sonnet-5-5');
  await expect(pill).toContainText('Sonnet 5.5 Medium');
  await option(page, 'Haiku 5.5').click({ modifiers: ['Shift'] });
  await expect(pill).toContainText('Sonnet 5.5, Haiku 5.5');
  await option(page, 'Opus 5.5').click();
  await expect(pill).toContainText('Opus 5.5 Medium');
  await page.keyboard.press('Escape');
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await box.pressSequentially('one model');
  await box.press('Enter');
  await expect.poll(() => state.sent).toEqual(['one model']);
  expect(state.fanOuts).toEqual([]);
});

test('a Session that has run takes one model: Shift picks as a plain click', async ({ page }) => {
  const state = await open(page, fakeSession({ id: 's1', agent: 'claude' }), everyoneStarts);
  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await pill.click();
  await expect(page.getByText('Shift-click to send the first message to several models')).toHaveCount(0);
  await option(page, 'Sonnet 5.5').click({ modifiers: ['Shift'] });
  await expect.poll(() => state.model).toBe('claude-sonnet-5-5');
  await expect(pill).toContainText('Sonnet 5.5 Medium');
});
