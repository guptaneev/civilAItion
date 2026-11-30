import { defineConfig, devices } from '@playwright/test';

// Stream D viewer checks on their own ports (4331 API, 4332 UI), so they never collide with a running dev server
// (4310/5173) or the main e2e suite (4312 to 4314). Run: npx playwright test -c tests/e2e/v4/playwright.config.ts
const api = process.env.CIVIL_PORT ?? '4331', ui = process.env.CIVIL_UI_PORT ?? '4332';
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.pw\.ts$/,
  outputDir: '../../../test-results/v4-viewer',
  workers: 1,
  retries: 0,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:' + ui, trace: 'retain-on-failure', screenshot: 'only-on-failure', viewport: { width: 1440, height: 1000 } },
  webServer: [
    { command: 'node tests/e2e/v4/server.ts', cwd: '../../..', env: { CIVIL_PORT: api, CIVIL_UI_PORT: ui }, url: 'http://127.0.0.1:' + api + '/api/v1/session', reuseExistingServer: false, timeout: 30_000 },
    { command: 'node node_modules/vite/bin/vite.js --config apps/viewer/vite.config.ts', cwd: '../../..', env: { CIVIL_PORT: api, CIVIL_UI_PORT: ui }, url: 'http://127.0.0.1:' + ui + '/', reuseExistingServer: false, timeout: 30_000 },
  ],
});
