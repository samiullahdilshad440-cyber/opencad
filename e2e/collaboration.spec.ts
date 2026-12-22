import { expect, test, type Page } from '@playwright/test';
import { cloud, live, objectCount, openApp, saveStatus, signUp, submit, typeCommands } from './helpers';

const remoteCursors = (page: Page) => page.evaluate(() => (window as any).__opencad.view.collab.cursors.map((c: { name: string }) => c.name) as string[]);

test('two people edit one drawing live', async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await openApp(a);
  await openApp(b);

  // A draws, saves to the cloud and shares with B through the Share dialog.
  await signUp(a, 'Ayesha');
  const bEmail = await signUp(b, 'Bilal');
  await typeCommands(a, 'L', '0,0', '200,0', '');
  await cloud(a, 'saveAsCloudProject', 'Shared plan');
  await expect(saveStatus(a)).toHaveText('Saved · live');
  await a.evaluate(async () => (await (window as any).__opencad.cloud()).useCloud.getState().set('dialog', 'share'));
  const share = a.getByRole('dialog', { name: 'Share' });
  await share.getByLabel('E-mail to share with').fill(bEmail);
  await share.getByLabel('Role').selectOption('editor');
  await share.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(share.getByText(bEmail)).toBeVisible();
  await a.keyboard.press('Escape');

  // B opens it from the cloud.
  await b.evaluate(async () => {
    const c = await (window as any).__opencad.cloud();
    const [p] = await c.listProjects();
    await c.openProject(p);
  });
  await expect(saveStatus(b)).toHaveText('Saved · live');
  expect(await objectCount(b)).toBe(1);
  await expect.poll(() => live(a).then((s) => s.peers)).toContain('Bilal');
  await expect(a.getByLabel('1 other person in this drawing')).toBeVisible();

  // Edits flow both ways.
  await typeCommands(a, 'C', '100,50', '25');
  await expect.poll(() => objectCount(b)).toBe(2);
  await typeCommands(b, 'REC', '0,100', '@50,30');
  await expect.poll(() => objectCount(a)).toBe(3);

  // B's cursor shows up on A's screen with B's name.
  const canvas = b.locator('canvas').last();
  const box = (await canvas.boundingBox())!;
  await b.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await b.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 5 });
  await expect.poll(() => remoteCursors(a)).toContain('Bilal');

  // What A has selected is locked for B: ERASE ALL on B leaves it alone.
  const lineHandle = await a.evaluate(() => {
    const { doc, setSelection } = (window as any).__opencad.useUi.getState();
    const line = [...doc.entities.values()].find((e: { type: string }) => e.type === 'LINE');
    setSelection([line.handle]);
    return line.handle as string;
  });
  await expect.poll(() => b.evaluate((h) => (window as any).__opencad.useUi.getState().doc.foreignLocks.get(h), lineHandle)).toBe('Ayesha');
  await submit(b, 'ERASE', 'ALL', '');
  await expect.poll(() => objectCount(a)).toBe(1);
  expect(await a.evaluate((h) => (window as any).__opencad.useUi.getState().doc.entities.has(h), lineHandle)).toBe(true);

  // UNDO on B brings its erase back for everyone.
  await typeCommands(b, 'U');
  await expect.poll(() => objectCount(a)).toBe(3);

  // A leaves; B sees the avatar go.
  await ctxA.close();
  await expect.poll(() => live(b).then((s) => s.peers)).not.toContain('Ayesha');
  await ctxB.close();
});
