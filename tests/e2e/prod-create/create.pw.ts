import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { sentinel } from '../../fixtures/responses.ts';

// "Start your own" on a public server with the fake transport. Every check reads the page; the key is the test sentinel.
const shots = 'test-results/prod-create/';

/** Every response body the page received (event streams excepted), to prove the key never comes back. */
function recordResponses(page: Page) {
  const bodies: string[] = [];
  page.on('response', async response => {
    if ((response.headers()['content-type'] ?? '').includes('event-stream')) return;
    try { bodies.push(await response.text()); } catch { /* A body that is gone (navigation) cannot hold the key either. */ }
  });
  return bodies;
}
/** The key appears nowhere the page keeps things: the DOM (with live input values), web storage, cookies, responses. */
async function assertNoKey(page: Page, bodies: string[]) {
  const dom = await page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map(input => (input as HTMLInputElement).value).join('\n'));
  expect(dom.includes(sentinel)).toBe(false);
  expect(dom).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage.includes(sentinel)).toBe(false);
  expect(storage).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
  const cookies = JSON.stringify(await page.context().cookies());
  expect(cookies.includes(sentinel)).toBe(false);
  expect(bodies.length).toBeGreaterThan(5);
  for (const body of bodies) expect(body.includes(sentinel)).toBe(false);
}
async function connectKey(page: Page, cap?: string) {
  await page.getByLabel('OpenAI API key').fill(sentinel);
  if (cap) await page.getByLabel('Spending cap in US dollars').fill(cap);
  await page.getByRole('button', { name: 'Connect and verify' }).click();
  await expect(page.getByText('Your key is connected and verified')).toBeVisible({ timeout: 15_000 });
}
const liveRevision = async (page: Page) => Number(await page.getByRole('region', { name: 'Live run' }).getAttribute('data-revision'));
const yearOf = async (page: Page) => Number(await page.locator('.pv-timeline').getAttribute('data-year'));

test('start your own: connect a key, configure the world, create, watch the years stream in, pause at the cap, raise it', async ({ page }) => {
  const bodies = recordResponses(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  // The gallery leads to "Start your own"; the developer studio is not offered to visitors.
  await expect(page.locator('.pv-run-card').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.pv-dev-link')).toHaveCount(0);
  await page.getByRole('link', { name: 'Start your own' }).first().click();
  await expect(page).toHaveURL(/#\/create$/);
  await expect(page.getByRole('heading', { name: 'Connect your OpenAI key' })).toBeVisible();
  // The cap starts at the server's public default and cannot go past its maximum.
  await expect(page.getByLabel('Spending cap in US dollars')).toHaveValue('2');
  await expect(page.getByLabel('Spending cap in US dollars')).toHaveAttribute('max', '50');
  await expect(page.getByRole('button', { name: '2 Your world', exact: true })).toBeDisabled();
  await page.screenshot({ path: shots + 'create-1-key.png', fullPage: true });

  // A key of the wrong shape is refused in the page, without a request.
  await page.getByLabel('OpenAI API key').fill('not-a-key');
  await page.getByRole('button', { name: 'Connect and verify' }).click();
  await expect(page.getByRole('alert')).toContainText('does not look like an OpenAI API key');
  // The real (fake-transport) key: connected, verified, and the field emptied.
  await connectKey(page, '0.6');
  await page.screenshot({ path: shots + 'create-1-key-connected.png', fullPage: true });
  await assertNoKey(page, bodies);

  // Step 2: a starter, a founder edit with the server's checks, the land, the hazard and the horizon with its estimate.
  await page.getByRole('button', { name: 'Continue to your world' }).click();
  await expect(page.getByRole('heading', { name: 'Your world' })).toBeVisible();
  await page.getByRole('radio', { name: /Terraced Bank/ }).click();
  await expect(page.getByRole('tab', { name: 'Hale' })).toBeVisible();
  await page.getByRole('tab', { name: 'Sefa' }).click();
  await page.getByLabel('Founder name').fill('');
  await expect(page.getByRole('alert', { name: /Problems with founder 2/ })).toContainText('Every founder needs a name.');
  await expect(page.getByRole('button', { name: 'Review and start' })).toBeDisabled();
  await page.getByLabel('Founder name').fill('Sefa Vell');
  await page.getByLabel('Founder age').fill('12');
  await expect(page.getByRole('alert', { name: /Problems with Sefa Vell/ })).toContainText('Age must be a whole number from 16 to 80.');
  await page.getByLabel('Founder age').fill('34');
  await page.getByLabel('Value 2').fill('a fair share for every household');
  await page.getByLabel('Skill 2', { exact: true }).fill('weaving');
  await expect(page.getByRole('button', { name: 'Add a second skill' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add a household member' }).click();
  await page.getByLabel('Member 2 name').fill('Orla');
  await page.getByLabel('Member 2 age').fill('7');
  await expect(page.locator('.pv-founder .pv-issues')).toHaveCount(0);
  // Describing the land adds one world call to the estimate; switch back to the preset.
  await page.getByRole('radio', { name: /Describe it/ }).click();
  await expect(page.getByText(/One extra world call/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review and start' })).toBeDisabled();
  await page.getByRole('radio', { name: /Choose a terrain/ }).click();
  await page.getByRole('radio', { name: /Harsh/ }).click();
  await page.getByRole('radio', { name: /^25 years/ }).click();
  const estimate = page.getByRole('region', { name: 'Estimate' });
  await expect(estimate.locator('[data-estimate="dollars"]')).toHaveText('$3.01–$4.55');
  await expect(estimate.locator('[data-estimate="minutes"]')).toHaveText('about 9–11 minutes');
  await expect(estimate).toContainText('Your cap of $0.60 covers about');
  await page.getByRole('radio', { name: /^100 years/ }).click();
  await expect(estimate.locator('[data-estimate="dollars"]')).toHaveText('$12.01–$18.05');
  await page.getByRole('radio', { name: /^25 years/ }).click();
  await page.screenshot({ path: shots + 'create-2-world.png', fullPage: true });

  // Step 3: review, then found it; the run opens on its public page, live and playing.
  await page.getByRole('button', { name: 'Review and start' }).click();
  await expect(page.getByRole('heading', { name: /Ready to found Terraced Bank/ })).toBeVisible();
  await expect(page.locator('.pv-review')).toContainText('Hale, Sefa Vell, Tobin, Ivo');
  await page.screenshot({ path: shots + 'create-3-review.png', fullPage: true });
  await page.getByRole('button', { name: 'Found it and watch' }).click();
  await expect(page).toHaveURL(/#\/run\/[0-9a-f-]+/, { timeout: 20_000 });
  const live = page.getByRole('region', { name: 'Live run' });
  await expect(live).toBeVisible({ timeout: 20_000 });
  await expect(live).toHaveAttribute('data-state', 'playing', { timeout: 20_000 });
  // Years stream in: the live revision, the timeline's year and the list of new seasons all move.
  const start = await liveRevision(page);
  await expect.poll(() => liveRevision(page), { timeout: 30_000 }).toBeGreaterThan(start + 4);
  await expect.poll(() => yearOf(page), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(live.getByRole('list', { name: 'New years' }).locator('li').first()).toBeVisible();
  await expect(page.locator('.map-hero .terrain-body')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  await page.screenshot({ path: shots + 'live-streaming.png' });

  // It stops by itself at the visitor's cap, says so, and nothing more is spent.
  await expect(live).toHaveAttribute('data-state', 'cap', { timeout: 90_000 });
  const stopped = page.getByRole('alert', { name: 'Paused at your cap' });
  await expect(stopped).toContainText('Paused at your $0.60 cap');
  const capRevision = await liveRevision(page);
  await page.waitForTimeout(2_000);
  expect(await liveRevision(page)).toBe(capRevision);
  await stopped.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shots + 'live-paused-at-cap.png' });
  // Raise the cap: it resumes and more years come.
  await stopped.getByLabel('Raised cap in US dollars').fill('1.2');
  await stopped.getByRole('button', { name: 'Raise cap and continue' }).click();
  await expect(live).toHaveAttribute('data-state', 'playing', { timeout: 20_000 });
  await expect.poll(() => liveRevision(page), { timeout: 30_000 }).toBeGreaterThan(capRevision);
  await expect(live.getByRole('meter', { name: 'Spending' })).toHaveAttribute('aria-valuetext', /of \$1\.20$/);
  // Pause by hand.
  await live.getByRole('button', { name: 'Pause' }).click();
  await expect(live).toHaveAttribute('data-state', 'paused', { timeout: 15_000 });
  await page.screenshot({ path: shots + 'live-raised-and-paused.png', fullPage: true });
  await assertNoKey(page, bodies);
});

test('fork a curated run with one founder changed, paid with the visitor key, and watch it generate', async ({ page }) => {
  const bodies = recordResponses(page);
  await page.goto('/');
  const card = page.locator('.pv-run-card').first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.locator('a').click();
  await expect(page.locator('.map-hero .terrain-body')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  await expect(page.getByRole('region', { name: 'Live run' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Change a founder' }).click();
  const dialog = page.getByRole('dialog', { name: 'What if one founder were different?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Fork and watch' })).toBeDisabled();
  await page.screenshot({ path: shots + 'fork-1-key.png' });
  await connectKey(page, '0.4');
  // Choose a founder and change them; an unchanged founder cannot be forked.
  await expect(dialog.getByText('Change something about this founder first.')).toBeVisible();
  await dialog.getByLabel('Founder to change').selectOption({ label: 'Cato' });
  await dialog.getByLabel('New name').fill('Corwin');
  await dialog.getByLabel('Temperament').fill('generous and easily swayed');
  await dialog.getByLabel('Skill 1', { exact: true }).fill('healing');
  await expect(dialog.locator('.pv-issues')).toHaveCount(0);
  await expect(dialog.getByRole('region', { name: 'Estimate' })).toContainText('for 8 years');
  await page.screenshot({ path: shots + 'fork-2-founder.png' });
  await dialog.getByRole('button', { name: 'Fork and watch' }).click();
  await expect(page).toHaveURL(/#\/run\/[0-9a-f-]+/, { timeout: 20_000 });
  const live = page.getByRole('region', { name: 'Live run' });
  await expect(live).toHaveAttribute('data-state', /playing|cap|complete/, { timeout: 20_000 });
  await expect.poll(() => liveRevision(page), { timeout: 30_000 }).toBeGreaterThan(2);
  await expect(page.locator('.pv-hero-title h1')).toContainText('what if Cato were Corwin');
  // The changed founder is in the new history.
  await page.getByRole('tab', { name: 'People' }).click();
  await expect(page.locator('.pv-tab-panel')).toContainText('Corwin', { timeout: 15_000 });
  await page.getByRole('tab', { name: 'Story' }).click();
  await page.screenshot({ path: shots + 'fork-3-live.png' });
  await assertNoKey(page, bodies);
});

test('the studio is hidden from visitors unless ?dev=1, and the create page works on a phone', async ({ page }) => {
  await page.goto('/#/studio');
  await expect(page).toHaveURL(/#\/create$/, { timeout: 15_000 });
  await page.goto('/?dev=1#/');
  await expect(page.locator('.pv-dev-link').first()).toBeVisible({ timeout: 20_000 });
  await page.locator('.pv-dev-link').first().click();
  await expect(page).toHaveURL(/#\/studio/);
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible({ timeout: 15_000 });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/create');
  await expect(page.getByRole('heading', { name: 'Connect your OpenAI key' })).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: shots + 'phone-create-1-key.png', fullPage: true });
  await connectKey(page);
  await page.getByRole('button', { name: 'Continue to your world' }).click();
  await page.getByRole('radio', { name: /Blank/ }).click();
  await expect(page.locator('.pv-founder-tabs i')).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: shots + 'phone-create-2-blank.png', fullPage: true });
});
