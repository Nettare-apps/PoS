/**
 * On-device storage: the device's data lives in the browser's larger store
 * (IndexedDB). An older localStorage save moves across on first run, and the
 * activity log can outgrow the old 5 MB cap without a storage error.
 */
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

/** What the database holds under a key (the stored JSON text), or null. */
function stored(page: Page, key: string): Promise<string | null> {
  return page.evaluate(
    (k) =>
      new Promise<string | null>((resolve, reject) => {
        const req = indexedDB.open('pour-register', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const get = req.result.transaction('kv', 'readonly').objectStore('kv').get(k);
          get.onsuccess = () => {
            req.result.close();
            resolve(typeof get.result === 'string' ? get.result : null);
          };
          get.onerror = () => reject(get.error);
        };
      }),
    key,
  );
}

test('an older save on the device moves to the larger store, and the old copy is kept as a backup', async ({ page }) => {
  // a device that used the app before this change: signed in, with history
  const oldEvents = JSON.stringify([
    { ts: new Date().toISOString(), type: 'from_the_old_store', user: '2222', tab: null, committed: true, data: {} },
  ]);
  await page.addInitScript((events) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('pr1.user', JSON.stringify('2222'));
    localStorage.setItem('pr1.events', events);
  }, oldEvents);

  await page.goto('/');
  // still signed in, and the old history came with it
  await expect(page.getByRole('button', { name: 'Lock' })).toBeVisible();
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.locator('.evlist').getByText('from_the_old_store')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  // the database now holds the data; the old copy is untouched
  await expect.poll(async () => (await stored(page, 'pr1.events'))?.includes('from_the_old_store')).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('pr1.store'))).toBe('idb');
  expect(await page.evaluate(() => localStorage.getItem('pr1.events'))).toBe(oldEvents);

  // new changes go to the database only: lock, reload, and the lock holds
  // even though the old copy still says someone is signed in
  await page.getByRole('button', { name: 'Lock' }).click();
  await expect.poll(() => stored(page, 'pr1.user')).toBe('""');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Lock' })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('pr1.user'))).toBe('"2222"');
  await signIn(page);
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.locator('.evlist').getByText('from_the_old_store')).toBeVisible();
});

test('the activity log grows past the old 5 MB cap with no storage error', async ({ page }) => {
  await page.goto('/');
  await signIn(page);
  await expect(page.getByRole('button', { name: 'Lock' })).toBeVisible();

  // put 45,000 button presses (about 6.5 million characters) in the log
  const size = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const ts = new Date().toISOString();
        const events = Array.from({ length: 45_000 }, (_, i) => ({
          ts,
          type: 'tap',
          user: '2222',
          tab: 't_abc123',
          committed: false,
          data: { label: `Old Fashioned ${i}`, view: 'register' },
        }));
        const json = JSON.stringify(events);
        const req = indexedDB.open('pour-register', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(json, 'pr1.events');
          tx.oncomplete = () => {
            req.result.close();
            resolve(json.length);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  expect(size).toBeGreaterThan(5_300_000); // more than localStorage could ever hold

  await page.reload();
  await expect(page.getByRole('button', { name: 'Lock' })).toBeVisible();
  // every press is still recorded on top of that, and saving it raises no error
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByText(/45,?\d{3} events on this device/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => ((await stored(page, 'pr1.events')) ?? '').length).toBeGreaterThan(size);

  await page.reload();
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByText(/45,?\d{3} events on this device/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
