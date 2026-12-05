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

test('the hub choice sends the mode, and a relay fallback shows the notice with Try relay again', async ({ page }) => {
  const sent: unknown[] = [];
  let relay = {
    mode: 'relay',
    check: {
      status: 'fell_back',
      detail: `ops@example.com: ${FALLBACK.reason}` as string | null,
      at: '2026-12-01T10:00:00.000Z',
    },
    fallbacks: [FALLBACK],
  };
  await page.route('**/api/cliproxy**', (route) => route.fulfill({ json: { data: HUB } }));
  await page.route('**/api/relay**', (route) => {
    if (route.request().method() === 'POST') {
      relay = { ...relay, check: { status: 'working', detail: null, at: '2026-12-01T10:05:00.000Z' }, fallbacks: [] };
    }
    return route.fulfill({ json: { data: relay } });
  });
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ response: await route.fetch({ method: 'GET' }) });
    }
    return route.fallback();
  });
  await page.goto(`${daemon.url}/agents#token=${daemon.token}`);
  const main = page.getByRole('main');

  const choice = main.getByRole('radiogroup', { name: 'How runs sign in' });
  await expect(choice.getByRole('radio', { name: 'Console relay' })).toHaveAttribute('aria-checked', 'true');
  await expect(main.getByText(`Relay: fell back (ops@example.com: ${FALLBACK.reason})`)).toBeVisible();
  const notice = main.getByRole('alert').filter({ hasText: 'Console relay could not use ops@example.com' });
  await expect(notice).toContainText(
    `Console relay could not use ops@example.com: ${FALLBACK.reason}. Using that account's own folder; integrations there need their own sign-in.`,
  );

  await notice.getByRole('button', { name: 'Try relay again' }).click();
  await expect(main.getByText('Relay: working')).toBeVisible();
  await expect(main.getByRole('alert').filter({ hasText: 'Console relay could not use' })).toHaveCount(0);

  await choice.getByRole('radio', { name: 'Per-account folders' }).click();
  await expect.poll(() => sent).toContainEqual({ account_hub: { mode: 'folders' } });
});
