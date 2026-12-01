import { defineConfig, devices } from '@playwright/test';

// Production viewer checks (gallery, run page, timeline jumps, milestone animations) on ports 4381 (API) and 5221 (UI).
// Run: npx playwright test -c tests/e2e/prod/playwright.config.ts
// With CIVIL_DB=<a copy of a recorded database> the API serves those runs (no model key is read); without it, the
// hand-built v4 viewer fixture. Screenshots land in test-results/prod-viewer/ at device scale factor 2.
const api = process.env.CIVIL_PORT ?? '4381', ui = process.env.CIVIL_UI_PORT ?? '5221';
const env: Record<string, string> = { CIVIL_PORT: api, CIVIL_UI_PORT: ui, ...(process.env.CIVIL_DB ? { CIVIL_DB: process.env.CIVIL_DB } : {}) };
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.pw\.ts$/,
  outputDir: '../../../test-results/prod-viewer/artifacts',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:' + ui, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
    trace: 'retain-on-failure', screenshot: 'only-on-failure', launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } },
  webServer: [
    { command: 'node tests/e2e/prod/server.ts', cwd: '../../..', env, url: 'http://127.0.0.1:' + api + '/api/v1/session', reuseExistingServer: !!process.env.REUSE_SERVERS, timeout: 60_000 },
    { command: 'node node_modules/vite/bin/vite.js --config apps/viewer/vite.config.ts', cwd: '../../..', env, url: 'http://127.0.0.1:' + ui + '/', reuseExistingServer: !!process.env.REUSE_SERVERS, timeout: 30_000 },
  ],
});
