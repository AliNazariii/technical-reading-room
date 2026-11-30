import { defineConfig } from '@playwright/test';

const prefix = '/technical-reading-room/';
const address = 'http://127.0.0.1:4179';

export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.ts',
  globalSetup: './tests/setup.ts',
  outputDir: '.playwright/test-results',
  timeout: 45_000,
  use: {
    browserName: 'chromium',
    baseURL: `${address}${prefix}`,
    actionTimeout: 12_000,
    navigationTimeout: 20_000,
    viewport: { width: 1440, height: 1000 },
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4179 --strictPort',
    env: { PAGES_BASE: prefix },
    url: `${address}${prefix}`,
    reuseExistingServer: false,
  },
});
