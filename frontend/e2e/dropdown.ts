import type { Locator, Page } from '@playwright/test';

/** A Dropdown's button, by the name a screen reader reads; it shows the picked option's label. */
export const dropdown = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole('button', { name, exact: typeof name === 'string' });

/** Picks `option` by its label: the button opens a list that floats over the page. */
export async function pick(button: Locator, option: string | RegExp) {
  await button.click();
  await button
    .page()
    .getByRole('listbox')
    .getByRole('option', { name: option, exact: typeof option === 'string' })
    .click();
}
