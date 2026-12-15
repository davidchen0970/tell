import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, PROBE_URL, WS_PROXY_TARGET } from './tests/browser/address.ts';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI === 'true' ? 1 : 0,
  forbidOnly: process.env.CI === 'true',
  timeout: 60_000,
  expect: { timeout: 5_000 },
  outputDir: '.playwright-artifacts/',
  reporter: [
    ['list'],
    ['json', { outputFile: '.playwright-artifacts/report.json' }],
  ],
  use: {
    baseURL: BASE_URL,
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev:web -- --strictPort',
    url: PROBE_URL,
    timeout: 90_000,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
    env: { WS_PROXY_TARGET },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
