// Playwright config for the Vorsorge-Kompass E2E suite.
// Runs in mcr.microsoft.com/playwright:v1.65.2-noble against a throwaway stack (tools/e2e.sh).
// The journeys share one seeded database: workers = 1, files run in name order.
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  outputDir: './results/artifacts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['json', { outputFile: 'results/results.json' }],
    ['junit', { outputFile: 'results/junit.xml' }],
    ['html', { outputFolder: 'results/html', open: 'never' }],
  ],
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:8080',
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    screenshot: { mode: 'on', fullPage: true },
    trace: 'retain-on-failure',
    video: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
});
