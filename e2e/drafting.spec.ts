import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { history, objectCount, openApp, submit, typeCommands } from './helpers';

test.describe('drafting from the command line', () => {
  test('LINE with typed coordinates, then U undoes the whole command', async ({ page }) => {
    await openApp(page);
    await typeCommands(page, 'L', '0,0', '100,0', '@0,50', '');
    expect(await objectCount(page)).toBe(2);
    await expect(page.getByText('Specify next point or [Close/Undo]:').first()).toBeAttached();
    await typeCommands(page, 'C', '50,25', '10');
    expect(await objectCount(page)).toBe(3);
    await typeCommands(page, 'U');
    expect(await objectCount(page)).toBe(2);
    await typeCommands(page, 'U');
    expect(await objectCount(page)).toBe(0);
  });

  test('feet-inch input with architectural units', async ({ page }) => {
    await openApp(page);
    await typeCommands(page, 'UNITS', 'Architectural', '4');
    await expect(page.getByText('Architectural · in').first()).toBeVisible();
    await typeCommands(page, 'L', '0,0', `13'6",0`, '');
    const len = await page.evaluate(() => {
      const e = [...(window as any).__opencad.useUi.getState().doc.entities.values()][0];
      return Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y);
    });
    expect(len).toBe(162);
  });

  test('SCRIPT draws the 10-marla house: plans and 3D model', async ({ page }) => {
    await openApp(page);
    const chooser = page.waitForEvent('filechooser');
    await typeCommands(page, 'SCRIPT');
    await (await chooser).setFiles(resolve('examples/house-10-marla.scr'));
    await expect.poll(() => history(page).then((h) => h.some((l) => /Script finished/.test(l))), { timeout: 30_000 }).toBe(true);
    expect(await objectCount(page)).toBe(682);
    const rejected = (await history(page)).filter((l) => /Unknown command|Invalid|requires|cannot|must be/i.test(l));
    expect(rejected).toEqual([]);
    const solids = await page.evaluate(() => [...(window as any).__opencad.useUi.getState().doc.entities.values()].filter((e: { type: string }) => e.type === '3DSOLID').length);
    expect(solids).toBeGreaterThan(250);
    // Show only the model, shaded, from the south-west.
    await submit(page, '-LAYER', 'Freeze', 'A-*', '', 'VSCURRENT', 'Realistic');
    await page.evaluate(() => (window as any).__opencad.view.setStandardView('swiso'));
    await expect(page.getByRole('button', { name: '[SW Isometric]' })).toBeVisible();
    await submit(page, 'ZOOM', 'E');
    await expect(page.getByRole('button', { name: '[Realistic]' })).toBeVisible();
    await expect(page.locator('canvas').first()).toHaveScreenshot('house-3d.png', { maxDiffPixelRatio: 0.03 });
  });
});
