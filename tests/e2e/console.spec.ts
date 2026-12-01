import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { sentinel } from '../fixtures/responses.ts';

test.beforeEach(async ({ page }) => {
  await page.route('https://api.openai.com/**', () => { throw new Error('Browser attempted OpenAI access.'); });
});
async function create(page: Page, name: string, mode = 'scripted') {
  await page.getByRole('button', { name: 'New settlement' }).click();
  await page.getByLabel('Settlement name').fill(name);
  await page.getByLabel('Seed', { exact: true }).fill('river-042');
  await page.getByLabel('Decision mode').selectOption(mode);
  if (mode === 'live') await page.getByLabel('Simulation profile').selectOption('');
  await page.getByRole('button', { name: 'Create paused settlement' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('Scene 00', { exact: true })).toBeVisible();
}
test('recorded demo, causal links, history, fork, compare, and zero provider attempts', async ({ page }) => {
  await page.goto('/#/studio');
  await expect(page.getByRole('heading', { name: 'Riverbank settlement' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Communication network' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ari to Bryn, 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Ari to Bryn, 1' }).click();
  const inspector = page.getByLabel('Record inspector');
  await inspector.getByRole('button', { name: /The low cache is exposed/ }).click();
  await expect(inspector.getByRole('heading', { name: 'Message trace' })).toBeVisible();
  await expect(inspector.getByText('Read at 06:01')).toBeVisible();
  const history = page.getByLabel('Scene history');
  await history.focus();
  await history.press('Home');
  await expect(page.getByText('Scene 00', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next scene' })).toBeDisabled();
  await page.getByRole('button', { name: 'Fork scene' }).click();
  await page.getByLabel('Settlement name').fill('Baseline fork');
  await page.getByRole('button', { name: 'Fork paused branch' }).click();
  await expect(page.getByRole('heading', { name: 'Baseline fork' })).toBeVisible();
  await page.getByRole('button', { name: 'Next scene' }).click();
  await expect(page.getByText('Scene 01', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Verify replay' }).click();
  await expect(page.getByText('Verified 2 scene hashes.')).toBeVisible();
  await page.getByRole('button', { name: 'Compare runs' }).click();
  await expect(page.getByText('Directed deliveries')).toBeVisible();
  await expect(page.getByText('Run progress', { exact: true })).toBeVisible();
  expect((await (await page.request.get('/api/v1/usage')).json()).attempted).toBe(0);
});

test('keys, explicit probe, independent first cohort, and linked deliverable reply', async ({ page }) => {
  await page.goto('/#/studio');
  await create(page, 'Live fixture', 'live');
  await expect(page.getByRole('button', { name: 'Next scene' })).toBeDisabled();
  await page.getByRole('button', { name: 'Connect OpenAI key' }).click();
  await page.getByLabel('Project API key').fill(sentinel);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText(/Credential accepted/)).toBeVisible();
  await expect(page.getByLabel('Project API key')).toHaveValue('');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('Ready for live decisions.')).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  for (let scene = 1; scene <= 3; scene++) {
    await page.getByRole('button', { name: 'Next scene' }).click();
    await expect(page.getByText('Scene 0' + scene, { exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Bryn to Ari, 1' }).click();
  await page.getByLabel('Record inspector').getByRole('button', { name: /I can get some reeds/ }).click();
  await expect(page.getByRole('heading', { name: 'In reply to' })).toBeVisible();
  const usage = await (await page.request.get('/api/v1/usage')).json();
  expect(usage.purposes).toMatchObject({ metadata: 1, probe: 1, resident: 6 });
  await page.getByLabel('Open settlement').selectOption('riverbank-demo');
  await page.getByRole('button', { name: 'Fork into live run' }).click();
  await expect(page.getByLabel('Decision mode')).toHaveValue('live');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Start live settlement' }).click();
  await expect(page.getByLabel('Decision mode')).toHaveValue('live');
  await page.getByRole('button', { name: 'Close dialog' }).click();
});

test('active viewer plays offline scenes and pause freezes the cursor', async ({ page }) => {
  await page.goto('/#/studio');
  await create(page, 'Playback fixture');
  await page.getByLabel('Playback speed').selectOption('0');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await expect(page.getByText('Scene 01', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Scene 01', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Inject event' }).click();
  await page.getByLabel('Event description').fill('A second rain band approaches.');
  await page.getByRole('button', { name: 'Schedule event' }).click();
  await expect(page.getByText('Scene 02', { exact: true })).toBeVisible();
});

test('mobile and reduced-motion view keeps map and inspector accessible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#/studio');
  await expect(page.getByRole('heading', { name: 'World map' })).toBeVisible();
  await page.getByRole('button', { name: 'Food cache', exact: true }).click();
  await expect(page.getByLabel('Record inspector').getByRole('heading', { name: 'Food cache' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const navigation = page.getByRole('button', { name: 'Show navigation diagnostics' });
  await navigation.click();
  await expect(navigation).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/amber reserved/)).toBeVisible();
  await page.getByRole('button', { name: 'Reset camera' }).focus();
  await page.keyboard.press('Enter');
});

test('the development proxy preserves the browser host during key entry', async ({ page }) => {
  for (const host of ['localhost', '127.0.0.1']) {
    await page.goto('http://' + host + ':4313/#/studio');
    await expect(page.getByRole('heading', { name: 'Riverbank settlement' })).toBeVisible();
    await page.getByRole('button', { name: /Connect OpenAI key|OpenAI connected/ }).click();
    await page.getByLabel('Project API key').fill(sentinel);
    await page.getByLabel('Verify model metadata on Connect').uncheck();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('Credential loaded. Inference verification is pending.')).toBeVisible();
    await expect(page.getByLabel('Project API key')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(page.getByText('No OpenAI provider attached.')).toBeVisible();
  }
});
