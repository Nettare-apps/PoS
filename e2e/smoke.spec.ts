import { expect, test } from '@playwright/test';
import { goLibrary, signIn } from './helpers';

test('sign in, see the floor, and the library prices the seed', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await signIn(page, '1111');
  // the floor is the landing view; no Register nav button exists (SPEC §8)
  await expect(page.getByRole('button', { name: 'Quick ticket' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Register' })).toHaveCount(0);
  await goLibrary(page);
  await page.getByLabel('Search products').fill('Bank Note');
  await page.getByRole('button', { name: /Bank Note 5yr Peated/ }).click();
  await expect(page.getByRole('cell', { name: '$6', exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
