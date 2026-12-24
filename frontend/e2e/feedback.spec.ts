import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (route: string) => `${daemon.url}/api${route}`;

// Other specs count the daemon's Sessions, so each one made here is deleted.
const made: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.delete(api(`/sessions/${id}`), { headers: auth });
});

test('Diagnostics sets when the agent files Feedback, keeps a report the operator writes, and deletes it', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=diagnostics&view=setup#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Feedback' });
  await expect(section.getByText('No reports yet.')).toBeVisible();

  const mode = section.getByRole('button', { name: 'Agent reports' });
  await expect(mode).toContainText('When asked');
  await mode.click();
  await page.getByRole('option', { name: /^On/ }).click();
  await expect(mode).toContainText('On');
  await page.reload();
  await expect(mode).toContainText('On');
  // The daemon is shared with the other specs: put the mode back.
  await mode.click();
  await page.getByRole('option', { name: /^When asked/ }).click();
  await expect(mode).toContainText('When asked');

  await section.getByRole('button', { name: 'Write a report' }).click();
  const form = section.getByRole('form', { name: 'New report' });
  const keep = form.getByRole('button', { name: 'Keep report' });
  await expect(keep).toBeDisabled();
  await form.getByRole('button', { name: 'Kind' }).click();
  await page.getByRole('option', { name: 'Confusing' }).click();
  await form.getByLabel('About').fill('Settings › Diagnostics');
  await form.getByLabel('What happened').fill('The heap snapshot button gave no path');
  await keep.click();
  await expect(form).toHaveCount(0);

  const report = section.getByRole('listitem', { name: 'Confusing: Settings › Diagnostics' });
  await expect(report).toContainText('From you');
  await expect(report).toContainText('The heap snapshot button gave no path');
  const link = report.getByRole('link', { name: 'Open GitHub issue' });
  const href = (await link.getAttribute('href')) ?? '';
  expect(href).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/new\?title=Confusing/);
  expect(decodeURIComponent(href)).toContain('The heap snapshot button gave no path');

  await report.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(report).toHaveCount(0);
  await expect(section.getByText('No reports yet.')).toBeVisible();
});

test("the palette's Triage starts a Triage Session through the daemon and opens it", async ({ page, request }) => {
  // A real Triage Session would start an agent run; the daemon's answer is stood in for with a Session made here.
  const created = await request.post(api('/sessions'), { headers: auth, data: { kind: 'anonymous' } });
  const id = ((await created.json()) as { data: { id: string } }).data.id;
  made.push(id);
  const sent: unknown[] = [];
  await page.route('**/api/triage', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { data: { session_id: id, title: 'Triage an Ops Console problem' } } });
  });

  await page.goto(`${daemon.url}/settings?tab=diagnostics#token=${daemon.token}`);
  // The keys work once the page has drawn.
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('combobox').fill('Triage');
  await palette.getByRole('option', { name: /^Triage an issue/ }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions\\?session=${id}`));
  expect(sent).toEqual([{}]);
});
