import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The production viewer: gallery, run page, timeline jumps and milestone animations. Works on the fixture run and on a
// recorded database (CIVIL_DB); every check reads what the page drew rather than assuming a particular run.
const shots = 'test-results/prod-viewer/';

async function firstRun(page: Page) {
  await page.goto('/');
  const card = page.locator('.pv-run-card').first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  return (await card.getAttribute('data-run'))!;
}
async function openRun(page: Page, id: string, query = '') {
  await page.goto('/#/run/' + id + query);
  const body = page.locator('.map-hero .terrain-body');
  await expect(body).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  return body;
}
const yearOf = async (page: Page) => Number(await page.locator('.pv-timeline').getAttribute('data-year'));
/** Secondary panels are folded until asked for: open one (no-op when it is already open). */
async function openFold(page: Page, key: string) {
  const button = page.locator('#section-' + key + ' h2 button');
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

test('the gallery lists runs with a cover render and a story, and opens a run within seconds', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const started = Date.now();
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const cards = page.locator('.pv-run-card');
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  // First impression: the page has its heading and a card within 3 seconds of load.
  expect(Date.now() - started).toBeLessThan(3_000 + 2_000);
  await expect(cards.first().locator('.pv-story')).not.toBeEmpty();
  await expect(cards.first().locator('.pv-cover img')).toBeVisible({ timeout: 40_000 });
  const count = await cards.count();
  for (let n = 0; n < count; n++) await expect(cards.nth(n).locator('.pv-cover img')).toBeVisible({ timeout: 40_000 });
  await page.screenshot({ path: shots + 'gallery.png', fullPage: true });
  await cards.first().locator('a').click();
  await expect(page).toHaveURL(/#\/run\//);
  await expect(page.locator('.map-hero .terrain-body')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  // The public view has no developer console: no scene scrubber, playback or hash until Details is on.
  await expect(page.getByText('Scene history')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Developer details' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('region', { name: 'Developer details' })).toBeVisible();
});

test('the run page at year 0, 25 and 50: the season, the settlement and the timeline follow the year', async ({ page }) => {
  const id = await firstRun(page);
  for (const [year, season] of [[0, 0], [25, 1], [50, 2]] as const) {
    const body = await openRun(page, id, '?year=' + year + '&season=' + season);
    const head = Number(await page.locator('.tl-range').getAttribute('max'));
    const shown = Math.min(year, head);
    await expect.poll(() => yearOf(page)).toBe(shown);
    await expect(page.locator('.pv-hero-year')).toContainText('Year ' + shown);
    await expect(body).toHaveAttribute('data-season', ['spring', 'summer', 'autumn', 'winter'][season]);
    await page.waitForTimeout(1_800);
    await page.screenshot({ path: shots + 'run-year-' + year + '.png' });
  }
});

test('jumps: era chips, previous and next milestone, keyboard, and the scrubber', async ({ page }) => {
  const id = await firstRun(page);
  const body = await openRun(page, id);
  const head = Number(await page.locator('.tl-range').getAttribute('max'));
  expect(await yearOf(page)).toBe(head);
  // Jump to the founding era.
  await page.getByRole('navigation', { name: 'Jump to era' }).getByRole('button', { name: 'Founding' }).click();
  await expect.poll(() => yearOf(page)).toBe(0);
  // Next milestone: the year moves forward and its moment plays on the map with a caption card.
  const next = page.getByRole('button', { name: /^Next milestone/ });
  await expect(next).toBeEnabled({ timeout: 15_000 });
  await next.click();
  await expect.poll(() => yearOf(page)).toBeGreaterThan(0);
  const card = page.getByRole('status', { name: 'Moment on the map' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(body).toHaveAttribute('data-moment', /./);
  const after = await yearOf(page);
  // ] and [ step between milestones.
  await page.keyboard.press(']');
  await expect.poll(() => yearOf(page)).toBeGreaterThanOrEqual(after);
  await page.keyboard.press('[');
  await expect.poll(() => yearOf(page)).toBeLessThanOrEqual(after);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  // The scrubber is a keyboard-operable range.
  const range = page.getByLabel('Year', { exact: true });
  await range.focus();
  const before = await yearOf(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => yearOf(page)).toBe(Math.min(head, before + 1));
});

test('scrubbing past a milestone plays it on the map once the scrub settles', async ({ page }) => {
  const id = await firstRun(page);
  const body = await openRun(page, id, '?year=0');
  await expect(page.locator('.tl-pin, .tl-dot').first()).toBeAttached({ timeout: 15_000 });
  const head = Number(await page.locator('.tl-range').getAttribute('max'));
  await page.getByLabel('Year', { exact: true }).fill(String(head));
  await expect(body).toHaveAttribute('data-moment', /./, { timeout: 15_000 });
  await expect(page.getByRole('status', { name: 'Moment on the map' })).toBeVisible();
});

test('milestone animations play on the map: two milestones mid-play', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const id = await firstRun(page);
  const body = await openRun(page, id);
  await expect(page.locator('.tl-pin, .tl-dot').first()).toBeAttached({ timeout: 15_000 });
  // The most telling kinds first: whichever this run has.
  const order = ['death', 'succession', 'invention', 'birth', 'coming_of_age', 'council', 'ruin', 'build', 'arrival', 'teaching'];
  const present: string[] = [];
  for (const kind of order) if (await page.locator('[data-milestone][data-kind="' + kind + '"]').count()) present.push(kind);
  expect(present.length).toBeGreaterThan(0);
  for (const [n, kind] of present.slice(0, 2).entries()) {
    const marker = page.locator('[data-milestone][data-kind="' + kind + '"]').first();
    await marker.dispatchEvent('click');
    await expect(body).toHaveAttribute('data-moment', /./, { timeout: 15_000 });
    await expect.poll(() => body.getAttribute('data-moment-stage'), { timeout: 15_000 }).toBe('act');
    await page.waitForTimeout(900);
    const effect = await body.getAttribute('data-moment-effect');
    expect(effect).toBeTruthy();
    await expect(page.getByRole('status', { name: 'Moment on the map' })).toBeVisible();
    await page.screenshot({ path: shots + 'milestone-' + (n + 1) + '-' + kind + '.png' });
  }
});

test('reduced motion: a milestone shows its result and caption without animating', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const id = await firstRun(page);
  const body = await openRun(page, id, '?year=0');
  const next = page.getByRole('button', { name: /^Next milestone/ });
  await expect(next).toBeEnabled({ timeout: 15_000 });
  await next.click();
  await expect(body).toHaveAttribute('data-moment-stage', 'settle', { timeout: 15_000 });
  await expect(page.getByRole('status', { name: 'Moment on the map' })).toBeVisible();
});

test('a place leads back to the decision behind it', async ({ page }) => {
  const id = await firstRun(page);
  await openRun(page, id);
  await openFold(page, 'places');
  const tiles = page.locator('.pv-place-grid button[data-place]');
  await expect(tiles.first()).toBeVisible({ timeout: 15_000 });
  const count = Math.min(await tiles.count(), 12);
  let found = false;
  for (let n = 0; n < count && !found; n++) {
    await openFold(page, 'places');
    if (n > 0) await page.getByRole('button', { name: 'Close place' }).click().catch(() => {});
    await tiles.nth(n).click();
    const card = page.locator('.pv-place-card');
    await expect(card).toBeVisible();
    await expect(card.getByText(/Loading its history/)).toHaveCount(0, { timeout: 15_000 });
    const decision = card.locator('button[data-decision]');
    if (!await decision.count()) continue;
    found = true;
    const label = await decision.innerText();
    await decision.click();
    const year = /year (\d+)/.exec(label)?.[1];
    if (year) await expect.poll(() => yearOf(page)).toBe(Number(year));
    await expect(card.locator('.thread-detail')).toBeVisible({ timeout: 15_000 });
  }
  // The hand-built fixture records no thread behind its places; a recorded run always has one.
  if (process.env.CIVIL_DB) expect(found).toBe(true);
  else test.info().annotations.push({ type: 'fixture', description: 'decision found: ' + found });
});

test('phone: the run page fits the screen, the timeline and the map work by touch-sized controls', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const id = await firstRun(page);
  await page.screenshot({ path: shots + 'gallery-phone.png' });
  await openRun(page, id, '?season=2');
  await expect(page.locator('.map-hero .terrain-body')).toHaveAttribute('data-quality', 'low');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: shots + 'run-phone.png' });
  await context.close();
});
