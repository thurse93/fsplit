import { defineConfig, devices } from '@playwright/test';

const port = 18080;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `FSPLIT_LISTEN_ADDR=127.0.0.1:${port} ../build/fsplit`,
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    timeout: 15_000,
  },
});
