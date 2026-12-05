import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const HUB = {
  enabled: false,
  address: 'http://127.0.0.1:8317',
  has_key: false,
  status: 'no_key',
  status_detail: null,
  checked_at: null,
};

const FALLBACK = {
  account_id: 'acc-1',
  label: 'ops@example.com',
  reason: 'Anthropic answered 401: OAuth token not accepted',
  until: '2026-12-01T11:00:00.000Z',
};

const relayView = (fallbacks: (typeof FALLBACK)[], serving: boolean) => ({
  mode: 'relay',
  serving,
  check: {
    status: fallbacks.length > 0 ? 'fell_back' : 'working',
    detail: fallbacks.length > 0 ? `ops@example.com: ${FALLBACK.reason}` : null,
    at: '2026-12-01T10:00:00.000Z',
  },
  fallbacks,
});

test('a refused account is skipped while the others serve, Try relay again brings it back, and the hub choice sends the mode', async ({
  page,
}) => {
  const sent: unknown[] = [];
  let answered = 0;
  let relay = relayView([FALLBACK], true);
  await page.route('**/api/cliproxy**', (route) => route.fulfill({ json: { data: HUB } }));
  await page.route('**/api/relay**', (route) => {
    if (route.request().method() === 'POST') relay = relayView([], true);
    return route.fulfill({ json: { data: relay } });
  });
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ response: await route.fetch({ method: 'GET' }) });
      answered++;
      return;
    }
    return route.fallback();
  });
  await page.goto(`${daemon.url}/agents#token=${daemon.token}`);
  const main = page.getByRole('main');

  const choice = main.getByRole('radiogroup', { name: 'How runs sign in' });
  await expect(choice.getByRole('radio', { name: 'Console relay' })).toHaveAttribute('aria-checked', 'true');
  await expect(main.getByText(`Relay: skipping an account (ops@example.com: ${FALLBACK.reason})`)).toBeVisible();
  // One account refused: the others carry its requests, in the same home, so nothing is an alert.
  const notice = main.getByRole('status').filter({ hasText: 'Console relay skips ops@example.com' });
  await expect(notice).toContainText(FALLBACK.reason);
  await expect(notice).toContainText('Its requests go to your other accounts, and integrations stay signed in.');
  await expect(main.getByRole('alert').filter({ hasText: 'refused every account' })).toHaveCount(0);

  await notice.getByRole('button', { name: 'Try relay again' }).click();
  await expect(main.getByText('Relay: working')).toBeVisible();
  await expect(main.getByRole('status').filter({ hasText: 'Console relay skips' })).toHaveCount(0);

  await choice.getByRole('radio', { name: 'Per-account folders' }).click();
  await expect.poll(() => sent).toContainEqual({ account_hub: { mode: 'folders' } });
  // The save is answered here, never by the shared daemon, before the test ends.
  await expect.poll(() => answered).toBe(sent.length);
});

test('when every account is refused, the alert says runs use their own folders until the relay is tried again', async ({
  page,
}) => {
  let relay = relayView([FALLBACK, { ...FALLBACK, account_id: 'acc-2', label: 'dev@example.com' }], false);
  await page.route('**/api/cliproxy**', (route) => route.fulfill({ json: { data: HUB } }));
  await page.route('**/api/relay**', (route) => {
    if (route.request().method() === 'POST') relay = relayView([], true);
    return route.fulfill({ json: { data: relay } });
  });
  await page.goto(`${daemon.url}/agents#token=${daemon.token}`);
  const main = page.getByRole('main');
  const alert = main.getByRole('alert').filter({ hasText: 'refused every account' });
  await expect(alert).toContainText(
    "Anthropic refused every account through the Console relay. Runs use each account's own folder until you try the relay again; integrations there need their own sign-in.",
  );
  await expect(main.getByRole('status').filter({ hasText: 'Console relay skips' })).toHaveCount(0);
  await alert.getByRole('button', { name: 'Try relay again' }).click();
  await expect(alert).toHaveCount(0);
});
