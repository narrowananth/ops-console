import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

/** Every test starts with no Skill of the operator's and no pack installed; a deleted Skill leaves every Trigger. */
async function reset(request: APIRequestContext) {
  await request.delete(api('/skill-packs/caveman/install'), { headers: auth });
  await request.delete(api('/skill-packs/ops-console/install'), { headers: auth });
  const skills = await request.get(api('/skills'), { headers: auth });
  const list = (await skills.json()) as { data: { items: { id: string }[] } };
  for (const skill of list.data.items) await request.delete(api(`/skills/${skill.id}`), { headers: auth });
}

async function makeSkill(request: APIRequestContext, name: string, description = `Use ${name} when it applies.`) {
  const made = await request.post(api('/skills'), {
    headers: auth,
    data: { name, description, instructions: `Steps for ${name}.` },
  });
  return ((await made.json()) as { data: { id: string } }).data.id;
}

const setTrigger = (request: APIRequestContext, trigger: string, patch: Record<string, unknown>) =>
  request.patch(api(`/triggers/${trigger}`), { headers: auth, data: patch });

type Saved = { trigger: string; skill: { id: string | null } | null; helpers: { id: string }[] };

const saved = async (request: APIRequestContext, trigger: string) => {
  const list = await request.get(api('/triggers'), { headers: auth });
  return ((await list.json()) as { data: Saved[] }).data.find((row) => row.trigger === trigger);
};

const openSkills = (page: Page, id?: string) =>
  page.goto(`${daemon.url}/skills?${id ? `skill=${id}` : 'tab=yours'}#token=${daemon.token}`);

const regions = (page: Page) => ({
  list: page.getByRole('complementary', { name: 'Skills', exact: true }),
  editor: page.getByRole('region', { name: 'Skill', exact: true }),
});

test.beforeEach(async ({ request }) => {
  await reset(request);
});

test('with no Skills Yours keeps its tabs; New Skill opens a Skill to fill in', async ({ page }) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Skills' }).click();
  await page.getByRole('tab', { name: 'Yours' }).click();
  await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
  await expect(page.getByText('No Skills yet.')).toBeVisible();

  // The header's New Skill is the way in; the page has no empty-state card.
  await page.getByRole('button', { name: '+ New Skill' }).click();
  const { list, editor } = regions(page);
  await expect(editor.getByRole('textbox', { name: 'Name' })).toHaveValue('new-skill');
  await expect(list.getByRole('button', { name: /new-skill/ })).toContainText('On no Trigger');

  await page.getByRole('button', { name: '+ New Skill' }).click();
  await expect(editor.getByRole('textbox', { name: 'Name' })).toHaveValue('new-skill-2');
});

test('the list is A to Z with the Triggers using each; edits show a save bar, Discard restores, Save writes', async ({
  page,
  request,
}) => {
  const zeta = await makeSkill(request, 'zeta-method');
  const alpha = await makeSkill(request, 'alpha-method');
  await setTrigger(request, 'verify', { skill_id: alpha });
  await setTrigger(request, 'fix', { helper_ids: [alpha] });
  await setTrigger(request, 'review_pr', { helper_ids: [alpha] });
  await openSkills(page, zeta);
  const { list, editor } = regions(page);

  await expect(list.getByRole('button')).toHaveText([
    /^alpha-method\s*Trigger skill of Verify · Helper skill of Fix and Review PR/,
    /^zeta-method\s*On no Trigger/,
  ]);
  await expect(editor.getByRole('textbox', { name: 'Name' })).toHaveValue('zeta-method');
  await expect(editor).toContainText(
    'Do not put secrets, connection strings or customer data in a Skill: the agent can read its text.',
  );
  await expect(editor.getByRole('textbox', { name: 'Description' })).toHaveValue('Use zeta-method when it applies.');
  await expect(editor).toContainText(/\d+ \/ 1024/);
  await expect(editor).toContainText(/\d+ \/ 20000/);
  await expect(editor.getByRole('button', { name: 'Save' })).toHaveCount(0);

  await editor.getByRole('textbox', { name: 'Instructions' }).fill('First read the log.');
  await expect(editor.getByText('Unsaved edits')).toBeVisible();
  await expect(list.getByRole('img', { name: 'Unsaved edits' })).toBeVisible();
  await editor.getByRole('button', { name: 'Discard' }).click();
  await expect(editor.getByRole('textbox', { name: 'Instructions' })).toHaveValue('Steps for zeta-method.');
  await expect(editor.getByRole('button', { name: 'Save' })).toHaveCount(0);

  await editor.getByRole('textbox', { name: 'Name' }).fill('beta-method');
  await editor.getByRole('textbox', { name: 'Instructions' }).fill('First read the log.');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(list.getByRole('button')).toHaveText([/^alpha-method/, /^beta-method/]);

  await page.reload();
  await expect(editor.getByRole('textbox', { name: 'Instructions' })).toHaveValue('First read the log.');
});

test('a name another Skill has, or a field over its limit, refuses the save and says why', async ({
  page,
  request,
}) => {
  await makeSkill(request, 'alpha');
  const beta = await makeSkill(request, 'beta');
  await openSkills(page, beta);
  const { editor } = regions(page);

  await editor.getByRole('textbox', { name: 'Name' }).fill('alpha');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toContainText('Another Skill is named alpha');

  await editor.getByRole('textbox', { name: 'Name' }).fill('not a valid name');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toContainText(/name/i);

  await editor.getByRole('textbox', { name: 'Name' }).fill('beta');
  await editor.getByRole('textbox', { name: 'Description' }).fill('');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toContainText(/description/i);
});

test('Used by links each Trigger; Delete names the Trigger that runs it, which goes back to its built-in', async ({
  page,
  request,
}) => {
  const skill = await makeSkill(request, 'trace-method');
  const keep = await makeSkill(request, 'zz-other');
  await setTrigger(request, 'verify', { skill_id: skill });
  await setTrigger(request, 'fix', { helper_ids: [skill] });
  await setTrigger(request, 'review_pr', { helper_ids: [skill, keep] });
  await openSkills(page, skill);
  const { list, editor } = regions(page);

  const used = editor.getByRole('region', { name: 'Used by' });
  await expect(used.getByRole('link')).toHaveText([
    'Verify · Trigger skill',
    'Fix · Helper skill',
    'Review PR · Helper skill',
  ]);
  await expect(used.getByRole('link', { name: 'Verify · Trigger skill' })).toHaveAttribute(
    'href',
    '/triggers?trigger=verify',
  );

  await editor.getByRole('button', { name: 'Delete' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete trace-method?' });
  await expect(dialog).toContainText(
    'Verify runs it and goes back to its built-in Trigger skill. Fix and Review PR hold it as a Helper skill and will lose it.',
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(list.getByRole('button', { name: /trace-method/ })).toBeVisible();

  await editor.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(list.getByRole('button', { name: /trace-method/ })).toHaveCount(0);
  await expect(list.getByRole('button', { name: /zz-other/ })).toContainText('Helper skill of Review PR');
  expect((await saved(request, 'verify'))?.skill?.id).toBeNull();
  expect((await saved(request, 'fix'))?.helpers).toEqual([]);
  expect((await saved(request, 'review_pr'))?.helpers.map((helper) => helper.id)).toEqual([keep]);
});

test('a Skill over the length limit says it runs whole, and Save waits until it is shortened', async ({
  page,
  request,
}) => {
  const id = await makeSkill(request, 'checkout-deep-check');
  // Only the upgrade from Playbooks can store a Skill this long, so the read is made to say so.
  await page.route('**/api/skills', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    for (const skill of json.data.items) if (skill.id === id) skill.instructions = 'x'.repeat(20_001);
    await route.fulfill({ response, json });
  });
  await openSkills(page, id);
  const { editor } = regions(page);

  await expect(
    editor.getByText('These instructions are 20,001 characters, over the 20,000 a Custom Skill holds.'),
  ).toBeVisible();
  await editor.getByRole('textbox', { name: 'Description' }).fill('Use it on checkout failures.');
  await expect(editor.getByRole('button', { name: 'Save' })).toBeDisabled();
  await editor.getByRole('textbox', { name: 'Instructions' }).fill('Read the checkout log first.');
  await expect(editor.getByText(/These instructions are/)).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('a paste over 5,000 characters is refused with an error, and a shorter one goes in', async ({ page, request }) => {
  const id = await makeSkill(request, 'gamma');
  await openSkills(page, id);
  const { editor } = regions(page);
  const box = editor.getByRole('textbox', { name: 'Instructions' });
  const paste = (text: string) =>
    box.evaluate((element, value) => {
      element.focus();
      const data = new DataTransfer();
      data.setData('text/plain', value);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  const before = await box.inputValue();

  await paste('x'.repeat(6000));
  await expect(editor.getByRole('alert')).toContainText('The limit is 5,000 characters');
  await expect(box).toHaveValue(before);

  // Typing again clears the error.
  await box.fill('Read the log first.');
  await expect(editor.getByRole('alert')).toHaveCount(0);
});
