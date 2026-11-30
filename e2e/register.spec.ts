/** Milestone 2 flows: floor → tab → ring-in → send → close (SPEC §8, §11). */
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await signIn(page, '1111');
});

async function openTable15(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '15', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '2', exact: true }).click();
  await page.getByRole('button', { name: 'Open tab', exact: true }).click();
}

async function ringBankNote(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Spirits', exact: true }).click();
  await page.getByRole('button', { name: 'Whisky', exact: true }).click();
  // scope to the product grid: the ticket line carries the product name too
  await page.locator('.pgrid').getByRole('button', { name: /Bank Note 5yr Peated/ }).click();
  await page.getByRole('button', { name: /^1 oz/ }).click();
}

test('the floor renders Nettare and opens a tab through the guest prompt', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'B7', exact: true })).toBeVisible();
  await openTable15(page);
  await expect(page.getByRole('heading', { name: 'Table 15' })).toBeVisible();
  await expect(page.getByText('Alex · 2 guests · Dining Room')).toBeVisible();
});

test('rings a standard pour and a custom pour at engine prices', async ({ page }) => {
  await openTable15(page);
  await ringBankNote(page);
  await expect(page.locator('.lines')).toContainText('$6');
  // custom 1.5 oz → bucket 1 → $9
  await page.locator('.pgrid').getByRole('button', { name: /Bank Note 5yr Peated/ }).click();
  for (const k of ['1', '.', '5']) await page.locator('.keys').getByRole('button', { name: k, exact: true }).click();
  await page.getByRole('button', { name: 'Add $9' }).click();
  await expect(page.locator('.lines')).toContainText('$9');
  await expect(page.locator('.lines')).toContainText('bucket 1');
});

test('the pending lock prompts on leaving with new, uncoursed items', async ({ page }) => {
  await openTable15(page);
  await ringBankNote(page);
  await page.getByRole('button', { name: '← Floor' }).click();
  await expect(page.getByRole('heading', { name: 'Pending items' })).toBeVisible();
  await page.getByRole('button', { name: 'Stay on this check' }).click();
  await expect(page.locator('.lines')).toContainText('$6');
  await page.getByRole('button', { name: '← Floor' }).click();
  await page.getByRole('button', { name: 'Discard items' }).click();
  // back on the floor; the tab is open and empty
  await expect(page.getByRole('button', { name: 'Quick ticket' })).toBeVisible();
});

test('send asks which courses go now; the table turns blue; close posts and clears', async ({ page }) => {
  await openTable15(page);
  await ringBankNote(page);
  // assign a course via the modifier screen, then another uncoursed item
  await page.locator('.lines .lmain').first().click();
  await page.getByRole('button', { name: 'Course 1', exact: true }).click();
  await page.getByRole('button', { name: /^Done/ }).click();
  await ringBankNote(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Which courses go now?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Send', exact: true }).click();
  // back on the floor, table 15 shows the fired state
  await expect(page.locator('.ftable.st-blue', { hasText: '15' })).toBeVisible();
  // reopen and close the check
  await page.getByRole('button', { name: '15', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Quick ticket' })).toBeVisible();
  await expect(page.locator('.ftable.st-blue')).toHaveCount(0);
  // the close event carries the server attribution
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Activity' }).click();
  await expect(page.locator('.evlist').getByText('close_tab').first()).toBeVisible();
});

test('a required/shown-automatically group opens the modifier screen right after ring-in', async ({ page }) => {
  await page.getByRole('button', { name: 'Quick ticket' }).click();
  await page.getByRole('button', { name: 'Cocktails', exact: true }).click();
  await page.locator('.pgrid').getByRole('button', { name: /Strawberry & Fig/ }).click();
  // cocktails carry Seats as "shown automatically": no tap on the line needed
  await expect(page.getByRole('heading', { name: /Seats/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share (table)' })).toBeVisible();
  await page.getByRole('button', { name: /^Done/ }).click();
  await expect(page.locator('.lines')).toContainText('Strawberry & Fig');
});

test('a quick ticket rings and closes like a tab without a table', async ({ page }) => {
  await page.getByRole('button', { name: 'Quick ticket' }).click();
  await page.getByRole('button', { name: 'Cocktails', exact: true }).click();
  await page.locator('.pgrid').getByRole('button', { name: /Strawberry & Fig/ }).click();
  // the Seats group (shown automatically) opens; skippable, so Done is enabled
  await page.getByRole('button', { name: /^Done/ }).click();
  await expect(page.locator('.lines')).toContainText('Strawberry & Fig');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Quick ticket' })).toBeVisible();
});
