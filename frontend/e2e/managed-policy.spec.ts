import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

/** `GET /api/policy` as a daemon started with Example Corp's policy answers it. */
async function managed(page: Page, rest: { locked_settings?: string[]; mcp_clients?: boolean } = {}) {
  await page.route(/\/api\/policy$/, (route) =>
    route.fulfill({
      json: {
        data: {
          managed: true,
          organization: 'Example Corp',
          support_url: 'https://help.example.com',
          source: '/etc/ops-console/policy.json',
          fingerprint: '0123456789ab',
          locked_settings: rest.locked_settings ?? [],
          limits: {
            max_access_mode: null,
            allowed_agents: null,
            locked_account_fields: {},
            remote_access_modes: null,
            require_approval: false,
            pairing_scopes: null,
            mcp_clients: rest.mcp_clients ?? true,
            otlp_export: true,
            worktree_layout_commands: true,
            updates: null,
          },
        },
      },
    }),
  );
}

test('a setting the policy locks shows Managed by and takes no change; the rest stay open', async ({ page }) => {
  await managed(page, { locked_settings: ['session_lifecycle'] });
  await page.goto(`${daemon.url}/settings?tab=sessions#token=${daemon.token}`);

  const banner = page.locator('[data-managed-banner]');
  await expect(banner).toContainText('Managed by Example Corp');
  await expect(banner).toContainText('Its policy locks one setting');
  await expect(banner.getByRole('link', { name: 'Get help' })).toHaveAttribute('href', 'https://help.example.com');

  const autoSettle = page.getByRole('region', { name: 'Auto-settle' });
  await expect(autoSettle.getByText('Managed by Example Corp')).toBeVisible();
  await expect(autoSettle.getByRole('switch', { name: 'Settle when the pull request merges' })).toBeDisabled();
  await expect(page.getByRole('switch', { name: 'Session groups' })).toBeEnabled();
});

test('an unmanaged console shows no banner and no lock', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=sessions#token=${daemon.token}`);
  await expect(page.getByRole('region', { name: 'Auto-settle' })).toBeVisible();
  await expect(page.locator('[data-managed-banner]')).toHaveCount(0);
  await expect(page.getByText(/Managed by/)).toHaveCount(0);
});
