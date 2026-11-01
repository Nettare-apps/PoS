import type { Page } from '@playwright/test';

/** Tap the PIN pad (1111 Alex staff, 2222 Morgan manager). */
export async function signIn(page: Page, pin = '2222') {
  for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click();
}

export async function goLibrary(page: Page) {
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Library' }).click();
}
