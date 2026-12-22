import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * End-to-end tests: a real API (embedded Postgres in a throwaway folder) and
 * the Vite dev server on their own ports, driven through system Chrome.
 *   pnpm e2e            run headless
 *   pnpm e2e --headed   watch it
 * Set E2E_CHANNEL=chromium to use Playwright's bundled browser instead
 * (after `npx playwright install chromium`).
 */
const API_PORT = 4100;
const WEB_PORT = 5180;
const WEB = `http://localhost:${WEB_PORT}`;
process.env.E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'opencad-e2e-'));

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB,
    ...devices['Desktop Chrome'],
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    viewport: { width: 1400, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'pnpm --filter @opencad/api start',
      url: `http://127.0.0.1:${API_PORT}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        API_PORT: String(API_PORT), WEB_ORIGIN: WEB, DATA_DIR: process.env.E2E_DATA_DIR,
        LIVE_CHECKPOINT_MS: '500', NODE_ENV: 'development',
      },
    },
    {
      command: `pnpm --filter @opencad/web exec vite --port ${WEB_PORT} --strictPort`,
      url: WEB,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { API_URL: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
