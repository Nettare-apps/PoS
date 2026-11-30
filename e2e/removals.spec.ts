/** Removals and approvals (SPEC §10), and tab name/notes display. */
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function openTableWithName(page: Page) {
  await page.getByRole('button', { name: '15', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: '2', exact: true }).click();
  await dlg.getByPlaceholder('e.g. Jeff').fill('Jeff');
  await dlg.getByPlaceholder('Allergies, occasions, preferences').fill('Birthday · prefers rye');
  await page.getByRole('button', { name: 'Open tab', exact: true }).click();
}

async function ringBankNote(page: Page) {
  await page.getByRole('button', { name: 'Spirits', exact: true }).click();
  await page.getByRole('button', { name: 'Whisky', exact: true }).click();
  await page.locator('.pgrid').getByRole('button', { name: /Bank Note 5yr Peated/ }).click();
  await page.getByRole('button', { name: /^1 oz/ }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await signIn(page, '1111');
});

test('tab name and notes show on the ticket and the floor list', async ({ page }) => {
  await openTableWithName(page);
  await expect(page.getByRole('heading', { name: 'Table 15 · Jeff' })).toBeVisible();
  await expect(page.getByText('Birthday · prefers rye')).toBeVisible();
  await page.getByRole('button', { name: '← Floor' }).click();
  await expect(page.getByRole('button', { name: /Table 15 · Jeff/ })).toBeVisible();
});

test('unsent items delete without approval', async ({ page }) => {
  await openTableWithName(page);
  await ringBankNote(page);
  await page.locator('.lines .lmain').first().click();
  await page.getByRole('button', { name: 'Remove…' }).click();
  await expect(page.getByText('No approval needed.')).toBeVisible();
  await page.getByRole('button', { name: /^Delete/ }).click();
  await expect(page.locator('.lines .lmain')).toHaveCount(0);
});

test('staff request a discount, close is blocked, a manager approves from the queue', async ({ page }) => {
  await openTableWithName(page);
  await ringBankNote(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  // Send lands back on the floor: reopen the tab
  await page.getByRole('button', { name: /Table 15 · Jeff/ }).click();
  // remove → discount → reason → 10% → request
  await page.locator('.lines .lmain').first().click();
  await page.getByRole('button', { name: 'Remove…' }).click();
  await page.getByRole('button', { name: /^Discount/ }).click();
  await page.getByRole('button', { name: 'Service recovery' }).click();
  await page.getByRole('button', { name: '10%', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Request', exact: true }).click();
  await expect(page.locator('.lines')).toContainText('discount pending');
  await expect(page.locator('.lines')).toContainText('$6'); // still full price
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText(/waiting on a manager/)).toBeVisible();
  // the queue auto-opens for the manager
  await page.getByRole('button', { name: 'Lock' }).click();
  await signIn(page, '2222');
  await expect(page.getByRole('heading', { name: 'Pending removals' })).toBeVisible();
  await expect(page.getByText('Service recovery')).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  // applied: struck price, new total, close now works
  await page.getByRole('button', { name: /Table 15 · Jeff/ }).click();
  await expect(page.locator('.lines')).toContainText('10% off');
  await expect(page.locator('.lines .num s')).toContainText('$6');
  await expect(page.locator('.tfoot .big')).toContainText('$5.40');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Quick ticket' })).toBeVisible();
});

test('a manager comps directly and can undo it; voids zero the line', async ({ page }) => {
  await page.getByRole('button', { name: 'Lock' }).click();
  await signIn(page, '2222');
  await openTableWithName(page);
  await ringBankNote(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: /Table 15 · Jeff/ }).click();
  await page.locator('.lines .lmain').first().click();
  await page.getByRole('button', { name: 'Remove…' }).click();
  await page.getByRole('button', { name: /^Comp/ }).click();
  await page.getByRole('button', { name: 'Staff drink' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.locator('.lines')).toContainText('comped');
  await expect(page.locator('.tfoot .big')).toContainText('$0');
  // undo from the line's info panel
  await page.locator('.lines .lmain').first().click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.tfoot .big')).toContainText('$6');
});

test('check discount: open $, pending request blocks close, totals show the split', async ({ page }) => {
  await openTableWithName(page);
  await ringBankNote(page);
  await ringBankNote(page);
  await page.getByRole('button', { name: 'Stay', exact: true }).click();
  // staff request an open-$ check discount
  await page.getByRole('button', { name: 'Discount', exact: true }).click();
  await page.getByLabel('Open $').fill('2');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Service recovery' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Request', exact: true }).click();
  await expect(page.getByText('check discount')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText(/waiting on a manager/)).toBeVisible();
  // manager approves from the auto-opened queue, then the totals split shows
  await page.getByRole('button', { name: 'Lock' }).click();
  await signIn(page, '2222');
  await expect(page.getByRole('heading', { name: 'Pending removals' })).toBeVisible();
  await expect(page.getByText('whole check', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('button', { name: /Table 15 · Jeff/ }).click();
  await expect(page.getByText(/Subtotal \$12 · Check discount \$2 −\$2/)).toBeVisible();
  await expect(page.locator('.tfoot .big')).toContainText('$10');
});

test('a manager comps the whole check; tab details edit updates name, notes and guests', async ({ page }) => {
  await page.getByRole('button', { name: 'Lock' }).click();
  await signIn(page, '2222');
  await openTableWithName(page);
  await ringBankNote(page);
  await page.getByRole('button', { name: 'Discount', exact: true }).click();
  await page.getByRole('button', { name: 'Comp whole check' }).click();
  await page.getByRole('button', { name: 'Manager guest' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.locator('.tfoot .big')).toContainText('$0');
  await expect(page.getByText(/Check comp −\$6/)).toBeVisible();
  // undo from the info sheet
  await page.getByRole('button', { name: 'Discounted…' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.tfoot .big')).toContainText('$6');
  // edit the tab details
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByPlaceholder('e.g. Jeff').fill('Jeff & co');
  await page.getByPlaceholder('Allergies, occasions, preferences').fill('Anniversary');
  await page.getByRole('dialog').getByRole('button', { name: '6', exact: true }).click();
  await expect(page.getByText(/More guests than these tables seat/)).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Table 15 · Jeff & co' })).toBeVisible();
  await expect(page.locator('.tnote')).toContainText('Anniversary');
  await expect(page.getByText(/6 guests/)).toBeVisible();
});
