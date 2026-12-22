import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

// A fresh browser each time: the Language and Time format settings are this browser's own.
test.use({ storageState: { cookies: [], origins: [] } });

const general = (page: Page) => page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
const lang = (page: Page) => page.evaluate(() => document.documentElement.lang);

test('the console starts in English; picking Deutsch redraws it in German at once and after a reload', async ({
  page,
}) => {
  await general(page);
  await expect(page.getByRole('heading', { name: 'Language and time' })).toBeVisible();
  expect(await lang(page)).toBe('en');
  await expect(page.getByTestId('machine-translated')).toHaveCount(0);

  await pick(dropdown(page, 'Language'), 'Deutsch');
  await expect(page.getByRole('heading', { name: 'Sprache und Zeit' })).toBeVisible();
  expect(await lang(page)).toBe('de');
  // A machine-translated catalog says so.
  await expect(page.getByTestId('machine-translated')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sprache und Zeit' })).toBeVisible();
  expect(await lang(page)).toBe('de');

  // Reset brings English back.
  await page.getByRole('button', { name: 'Sprache auf Standard zurücksetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Language and time' })).toBeVisible();
  expect(await lang(page)).toBe('en');
});

/** Each locale's name in its own words, as the Language picker lists it. */
const NAMES: Record<string, string> = {
  es: 'Español',
  fr: 'Français',
  ja: '日本語',
  ko: '한국어',
  pl: 'Polski',
  'pt-BR': 'Português (Brasil)',
  ru: 'Русский',
  sv: 'Svenska',
  zh: '中文（简体）',
};

test('every language loads, each named in its own words', async ({ page }) => {
  await general(page);
  // The picker's own name changes with the language, so it is found by its place.
  const picker = page.locator('#language [aria-haspopup=listbox]').first();
  const headings: Record<string, string> = {
    es: 'Idioma y hora',
    fr: 'Langue et heure',
    ja: '言語と時刻',
    ko: '언어 및 시간',
    pl: 'Język i czas',
    'pt-BR': 'Idioma e hora',
    ru: 'Язык и время',
    sv: 'Språk och tid',
    zh: '语言和时间',
  };
  await picker.click();
  await expect(page.getByRole('listbox').getByRole('option')).toContainText([
    'System default',
    'English',
    'Deutsch',
    'Español',
    'Français',
    '日本語',
    '한국어',
    'Polski',
    'Português (Brasil)',
    'Русский',
    'Svenska',
    '中文（简体）',
  ]);
  await picker.press('Escape');
  for (const [locale, heading] of Object.entries(headings)) {
    await pick(picker, NAMES[locale] ?? locale);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    expect(await lang(page)).toBe(locale);
  }
});

test.describe('System default', () => {
  test.use({ locale: 'fr-FR' });

  test('follows the browser language', async ({ page }) => {
    await general(page);
    await pick(dropdown(page, 'Language'), 'System default');
    await expect(page.getByRole('heading', { name: 'Langue et heure' })).toBeVisible();
    expect(await lang(page)).toBe('fr');
  });
});

test.describe('a browser language no catalog has', () => {
  test.use({ locale: 'fi-FI' });

  test('falls back to English', async ({ page }) => {
    await general(page);
    await pick(dropdown(page, 'Language'), 'System default');
    await expect(page.getByRole('heading', { name: 'Language and time' })).toBeVisible();
    expect(await lang(page)).toBe('en');
  });
});

test('Time format shows times on the 12- or 24-hour clock, and Reset brings back the system clock', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 11, 21, 14, 5));
  await general(page);
  const format = dropdown(page, 'Time format');
  await expect(format).toHaveText('System default');

  await pick(format, '24-hour');
  await expect(page.getByText('Now: 14:05')).toBeVisible();
  await pick(format, '12-hour');
  await expect(page.getByText(/^Now: 2:05\sPM$/)).toBeVisible();

  await page.reload();
  await expect(dropdown(page, 'Time format')).toHaveText('12-hour');
  await page.getByRole('button', { name: 'Reset time format to default' }).click();
  await expect(dropdown(page, 'Time format')).toHaveText('System default');
});

test('a catalog that fails to load leaves the console in English', async ({ page }) => {
  await general(page);
  await expect(page.getByRole('heading', { name: 'Language and time' })).toBeVisible();
  // Every translation chunk fails from here on; English ships with the page.
  await page.route(/\/assets\/.*\.js$/, (route) =>
    route.request().url().includes('/assets/index-') ? route.continue() : route.abort(),
  );
  await pick(dropdown(page, 'Language'), '한국어');
  await expect(page.getByRole('heading', { name: 'Language and time' })).toBeVisible();
  expect(await lang(page)).toBe('en');
});
