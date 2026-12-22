import { expect, type Page } from '@playwright/test';

/** Open the editor and wait until the engine is ready. */
export const openApp = async (page: Page) => {
  page.on('dialog', (d) => void d.accept());
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as { __opencad?: unknown }).__opencad);
  await expect(page.getByRole('textbox', { name: 'Command line' })).toBeVisible();
};

/** Type entries at the command line with the real keyboard (Enter after each; '' = just Enter). */
export const typeCommands = async (page: Page, ...entries: string[]) => {
  const box = page.getByRole('textbox', { name: 'Command line' });
  await box.click();
  for (const e of entries) {
    if (e) await box.pressSequentially(e, { delay: 5 });
    await box.press('Enter');
  }
};

/** Submit entries straight to the engine (fast path for setup steps). */
export const submit = (page: Page, ...entries: string[]) =>
  page.evaluate((list) => {
    const { engine } = (window as any).__opencad.useUi.getState();
    for (const t of list) engine.submitText(t);
  }, entries);

export const objectCount = (page: Page) => page.evaluate(() => (window as any).__opencad.useUi.getState().doc.entities.size as number);
export const history = (page: Page) => page.evaluate(() => (window as any).__opencad.useUi.getState().history as string[]);
export const live = (page: Page) => page.evaluate(() => {
  const s = (window as any).__opencad.useLive.getState();
  return { active: s.active as boolean, online: s.online as boolean, unsent: s.unsent as number, role: s.role as string | null, peers: (s.peers as { displayName: string }[]).map((p) => p.displayName) };
});

let n = 0;
/** Create an account through the sign-in dialog. */
export const signUp = async (page: Page, name: string) => {
  const email = `${name.toLowerCase()}-${Date.now().toString(36)}-${n++}@example.test`;
  await page.getByRole('button', { name: 'Sign in' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: 'Create an account' }).click();
  await dlg.getByLabel('Name').fill(name);
  await dlg.getByLabel('E-mail').fill(email);
  await dlg.getByLabel('Password').fill('correct horse battery staple');
  await dlg.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTitle(email)).toBeVisible(); // the account button
  return email;
};

/** Call a function of the app's cloud module (dev builds expose it for tests). */
export const cloud = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(async ([f, a]) => {
    const m = await (window as any).__opencad.cloud();
    return m[f as string](...(a as unknown[])) as T;
  }, [fn, args] as const);

export const saveStatus = (page: Page) => page.getByTestId('save-status');
