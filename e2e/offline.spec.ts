import { expect, test } from '@playwright/test';
import { cloud, live, objectCount, openApp, saveStatus, signUp, typeCommands } from './helpers';

test('keeps working offline, then syncs when the connection returns', async ({ page, context }) => {
  await openApp(page);
  await signUp(page, 'Offline');
  await typeCommands(page, 'L', '0,0', '100,0', '');
  await cloud(page, 'saveAsCloudProject', 'Site visit');
  await expect(saveStatus(page)).toHaveText('Saved · live');

  await context.setOffline(true);
  await page.evaluate(() => (window as any).__opencad.live().ws?.close()); // the socket notices the network is gone
  await expect.poll(() => live(page).then((s) => s.online)).toBe(false);
  await typeCommands(page, 'C', '0,0', '10');
  await typeCommands(page, 'C', '30,0', '10');
  await expect(saveStatus(page)).toHaveText('Offline — 2 changes waiting');

  await context.setOffline(false);
  await expect(saveStatus(page)).toHaveText('Saved · live', { timeout: 20_000 });

  // A fresh load of the drawing has all three objects.
  await page.reload();
  await expect(saveStatus(page)).toHaveText('Saved · live');
  expect(await objectCount(page)).toBe(3);
});

test('unsynced cloud edits survive closing the tab (Drawing Recovery)', async ({ page, context }) => {
  await openApp(page);
  await signUp(page, 'Recover');
  await typeCommands(page, 'L', '0,0', '100,0', '');
  await cloud(page, 'saveAsCloudProject', 'Recovered plan');
  await expect(saveStatus(page)).toHaveText('Saved · live');

  await context.setOffline(true);
  await page.evaluate(() => (window as any).__opencad.live().ws?.close());
  await expect.poll(() => live(page).then((s) => s.online)).toBe(false);
  await typeCommands(page, 'REC', '0,20', '@40,20');
  await expect(saveStatus(page)).toHaveText('Offline — 1 change waiting');
  await page.waitForTimeout(1500); // recovery record is written shortly after a change
  await page.close();

  await context.setOffline(false);
  const again = await context.newPage();
  await openApp(again);
  const dlg = again.getByRole('dialog', { name: 'Drawing Recovery' });
  await expect(dlg.getByText('Recovered plan')).toBeVisible();
  await expect(dlg.getByText(/1 change not synced/)).toBeVisible();
  await dlg.getByRole('button', { name: 'Restore & sync' }).click();
  await expect(saveStatus(again)).toHaveText('Saved · live', { timeout: 20_000 });
  expect(await objectCount(again)).toBe(2);

  // Synced, so the record is gone and a reload just reopens the drawing.
  await again.waitForTimeout(1500);
  await again.reload();
  await expect(again.getByRole('dialog', { name: 'Drawing Recovery' })).toHaveCount(0);
  await expect(saveStatus(again)).toHaveText('Saved · live');
  expect(await objectCount(again)).toBe(2);
});

test('an unsaved local drawing is offered back after a reload', async ({ page }) => {
  await openApp(page);
  await typeCommands(page, 'C', '0,0', '5');
  await typeCommands(page, 'C', '20,0', '5');
  await page.waitForTimeout(1500);
  await page.reload();
  const dlg = page.getByRole('dialog', { name: 'Drawing Recovery' });
  await expect(dlg.getByText('Local drawing · unsaved')).toBeVisible();
  await dlg.getByRole('button', { name: 'Open', exact: true }).click();
  expect(await objectCount(page)).toBe(2);
});
