import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const slowMo = Number(process.env.PW_SLOW_MO ?? '0');

const port = Number(process.env.E2E_PORT ?? '18080');
const baseURL = `http://127.0.0.1:${port}`;

function resolveSqlitePath(): string {
  const existing = process.env.FSPLIT_E2E_SQLITE_PATH;
  if (existing) {
    return existing;
  }

  // Create one temporary DB per test run in the main process and share it with workers/teardown.
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsplit-e2e-'));
  const created = path.join(tempDir, 'fsplit.db');
  process.env.FSPLIT_E2E_SQLITE_PATH = created;
  return created;
}

const sqlitePath = resolveSqlitePath();

export default defineConfig({
  testDir: './e2e',
  globalTeardown: './e2e/globalTeardown.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: process.env.CI ? 1 : undefined,
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: {
    timeout: process.env.CI ? 15_000 : 5_000,
  },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    locale: 'en-US',
    timezoneId: 'UTC',
    serviceWorkers: 'block',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: slowMo > 0 ? { slowMo } : undefined,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Pixel 7'],
        // Verify the mobile-first layout on a compact phone viewport (390x844).
        viewport: { width: 390, height: 844 },
      },
      retries: process.env.CI ? 2 : 0,
    },
    {
      name: 'webkit',
      use: {
        ...devices['iPhone 14'],
        // Verify WebCrypto, IndexedDB, and core flows on WebKit with a compact phone viewport.
        viewport: { width: 390, height: 844 },
      },
      retries: 2,
    },
  ],
  webServer: {
    command: process.env.FSPLIT_E2E_BINARY ?? '../build/fsplit',
    env: {
      FSPLIT_LISTEN_ADDR: `127.0.0.1:${port}`,
      FSPLIT_SQLITE_PATH: sqlitePath,
      // Explicitly keep TTL enabled even if the caller exports FSPLIT_GROUP_TTL_DAYS=0.
      FSPLIT_GROUP_TTL_DAYS: '365',
      FSPLIT_LOG_LEVEL: 'warn',
    },
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    timeout: process.env.CI ? 30_000 : 15_000,
  },
});
