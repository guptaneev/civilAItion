import { defineConfig, devices } from '@playwright/test';

// The static gallery (what vercel.json deploys): build it first with `npm run build:static`, then
//   npx playwright test -c tests/e2e/static/playwright.config.ts      (or npm run test:static)
// The page is served by a plain file server (tests/e2e/static/serve.ts) with no API behind it.
const port = process.env.STATIC_PORT ?? '4395';
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.pw\.ts$/,
  outputDir: '../../../test-results/static-site/artifacts',
  workers: 1,
  retries: 0,
  timeout: 120_000,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:' + port, viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure', screenshot: 'only-on-failure', launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } },
  webServer: [{ command: 'node tests/e2e/static/serve.ts', cwd: '../../..', env: { STATIC_PORT: port }, url: 'http://127.0.0.1:' + port + '/', reuseExistingServer: false, timeout: 15_000 }],
});
