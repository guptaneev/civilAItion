import { defineConfig, devices } from '@playwright/test';

// "Start your own" on a PUBLIC server with the fake transport: connect a key, configure, create, watch the years stream
// in, pause at the cap, raise it, and fork a curated run with one founder changed. No model is called; no .env is read.
// Run: npx playwright test -c tests/e2e/prod-create/playwright.config.ts   (screenshots: test-results/prod-create/, scale 2)
const api = process.env.CIVIL_PORT ?? '4391', ui = process.env.CIVIL_UI_PORT ?? '5231';
const env: Record<string, string> = { CIVIL_PORT: api, CIVIL_UI_PORT: ui };
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.pw\.ts$/,
  outputDir: '../../../test-results/prod-create/artifacts',
  workers: 1,
  retries: 0,
  timeout: 150_000,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:' + ui, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
    trace: 'retain-on-failure', screenshot: 'only-on-failure', launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } },
  webServer: [
    // Public mode answers 403 to the loopback Host Playwright probes with, which still means it is up.
    { command: 'env -u OPENAI_API_KEY node tests/e2e/prod-create/server.ts', cwd: '../../..', env, url: 'http://127.0.0.1:' + api + '/api/v1/session', reuseExistingServer: !!process.env.REUSE_SERVERS, timeout: 90_000 },
    { command: 'node node_modules/vite/bin/vite.js --config apps/viewer/vite.config.ts', cwd: '../../..', env, url: 'http://127.0.0.1:' + ui + '/', reuseExistingServer: !!process.env.REUSE_SERVERS, timeout: 30_000 },
  ],
});
