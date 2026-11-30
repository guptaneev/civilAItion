import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  retries: 0,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:4312', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    { command: 'npm run build && node tests/e2e/server.ts', url: 'http://127.0.0.1:4312/api/v1/session', reuseExistingServer: false, timeout: 30_000 },
    { command: 'node node_modules/vite/bin/vite.js --config apps/viewer/vite.config.ts',
      env: { CIVIL_PORT: '4312', CIVIL_UI_PORT: '4313' }, url: 'http://127.0.0.1:4313/', reuseExistingServer: false, timeout: 30_000 },
  ],
});
