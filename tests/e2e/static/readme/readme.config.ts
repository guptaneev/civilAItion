import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: /shots\.pw\.ts$/, outputDir: '../../../../test-results/readme-shots', workers: 1, retries: 0,
  use: { ...devices['Desktop Chrome'], baseURL: process.env.SHOTS_URL ?? 'https://civilaition.vercel.app', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
    trace: 'off', screenshot: 'only-on-failure', launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } },
});
