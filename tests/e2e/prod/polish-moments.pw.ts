import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The run page after the polish pass: secondary panels folded until clicked, a "what's happening now" card, the
// highlights strip, and highlights played dramatically (vignette, title card, the story moving on by itself).
// Works on the fixture and on a recorded database (CIVIL_DB); with the curated runs present it screenshots each.
const shots = 'test-results/polish/polish-moments/';
const curated = ['starter-river-bend', 'starter-terraced-bank', 'starter-divided-founders'];

async function runIds(page: Page) {
  await page.goto('/');
  const cards = page.locator('.pv-run-card');
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  return (await cards.evaluateAll(list => list.map(card => card.getAttribute('data-run')!)));
}
const fold = (page: Page, key: string) => page.locator('#section-' + key + ' h2 button');
async function openRun(page: Page, id: string, query = '') {
  await page.goto('/#/run/' + id + query);
  await expect(page.locator('.map-hero .terrain-body')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
}

test('secondary panels are folded by default and open on click; the map, timeline and the "now" card stay in view', async ({ page }) => {
  const [id] = await runIds(page);
  await openRun(page, id);
  await expect(page.locator('.pv-hero')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Timeline' })).toBeVisible();
  await expect(page.getByRole('region', { name: /^What is happening in year/ })).toBeVisible();
  const folds = page.locator('.pv-fold h2 button');
  await expect(folds).toHaveCount(4);
  for (const [key, name] of [['story', 'The story, era by era'], ['people', 'People and families'], ['places', 'Places'], ['codex', 'How it works']]) {
    await expect(fold(page, key)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('region', { name, exact: true })).toHaveCount(0);
  }
  // The season switch shows only the current season until opened; the legend is folded too.
  await expect(page.locator('.pv-lens [role="group"]')).toBeHidden();
  await page.locator('.pv-lens summary').click();
  await expect(page.locator('.pv-lens [role="group"]')).toBeVisible();
  await page.locator('.pv-lens summary').click();
  await expect(page.locator('.map-legend-drawer')).not.toHaveAttribute('open', '');
  // Opening one shows it; opening another keeps both; clicking again folds it.
  await fold(page, 'story').click();
  await expect(page.getByRole('region', { name: 'The story, era by era', exact: true })).toBeVisible();
  await expect(page.locator('.pv-era').first()).toBeVisible({ timeout: 15_000 });
  await fold(page, 'places').click();
  await expect(page.locator('.pv-place-grid button[data-place]').first()).toBeVisible({ timeout: 15_000 });
  await fold(page, 'story').click();
  await expect(page.getByRole('region', { name: 'The story, era by era', exact: true })).toHaveCount(0);
  await fold(page, 'people').click();
  await expect(page.getByRole('region', { name: 'People and families', exact: true })).toBeVisible();
  // Clicking a place on the map opens its panel.
  await fold(page, 'places').click();
  const label = page.locator('.map-hero .map-label[style*="visible"], .map-hero .map-label:not([style*="hidden"])').first();
  if (await label.count()) {
    await label.dispatchEvent('click');
    await expect(page.locator('.pv-place-card')).toBeVisible();
  }
});

test('the highlights strip lists the run\'s dramatic moments, and Play the story plays them in order with a title card', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const [id] = await runIds(page);
  await openRun(page, id);
  const strip = page.getByRole('region', { name: 'Highlights' });
  await expect(strip).toBeVisible({ timeout: 15_000 });
  const items = strip.locator('.hl-item');
  const count = await items.count();
  expect(count).toBeGreaterThan(0);
  if (process.env.CIVIL_DB) expect(count).toBeGreaterThanOrEqual(5);
  expect(count).toBeLessThanOrEqual(8);
  // Highlights are the larger marks on the timeline.
  await expect(page.locator('.tl-star')).toHaveCount(count);
  const hero = page.locator('.pv-hero');
  await strip.getByRole('button', { name: 'Play the story' }).click();
  const first = await items.first().getAttribute('data-highlight');
  await expect(hero).toHaveAttribute('data-dramatic', 'true', { timeout: 15_000 });
  await expect(hero).toHaveAttribute('data-highlight', first!);
  const card = page.getByRole('note', { name: 'Highlight' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('1 of ' + count);
  await expect(page.locator('.pv-vignette')).toBeAttached();
  await expect(items.first()).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.tl-star[aria-current="true"]')).toHaveCount(1);
  await expect(page.getByRole('status', { name: 'Moment on the map' })).toBeVisible();
  if (count > 1) {
    // The story moves on by itself once the moment has played.
    await expect(card).toContainText('2 of ' + count, { timeout: 30_000 });
    await expect(hero).toHaveAttribute('data-highlight', (await items.nth(1).getAttribute('data-highlight'))!);
    // Next highlight skips ahead; Stop ends the story.
    if (count > 2) { await card.getByRole('button', { name: /Next highlight/ }).click(); await expect(card).toContainText('3 of ' + count, { timeout: 15_000 }); }
  }
  await strip.getByRole('button', { name: 'Stop the story' }).click();
  await expect(card).toHaveCount(0);
  await expect(hero).not.toHaveAttribute('data-dramatic', 'true');
  // A single highlight plays dramatically on its own; an ordinary milestone stays subtle (no title card).
  await items.last().click();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  const ordinary = page.locator('.tl-pin:not(.tl-star), .tl-dot').first();
  if (await ordinary.count()) {
    await ordinary.dispatchEvent('click');
    await expect(page.getByRole('status', { name: 'Moment on the map' })).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveCount(0);
    await expect(hero).not.toHaveAttribute('data-dramatic', 'true');
  }
});

test('reduced motion: a highlight shows its title card without the vignette', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const [id] = await runIds(page);
  await openRun(page, id);
  const items = page.locator('.hl-item');
  await expect(items.first()).toBeVisible({ timeout: 15_000 });
  await items.first().click();
  await expect(page.getByRole('note', { name: 'Highlight' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.pv-vignette')).toHaveCount(0);
});

test('phone: the timeline, the strip and the folds fit the screen', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const [id] = await runIds(page);
  await openRun(page, id);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // Only highlights are drawn as icons on a phone; the range stays touch-sized.
  const pins = await page.locator('.tl-pin:not(.tl-star)').evaluateAll(list => list.filter(pin => getComputedStyle(pin).display !== 'none').length);
  expect(pins).toBe(0);
  const range = await page.locator('.tl-range').boundingBox();
  expect(range!.height).toBeGreaterThanOrEqual(32);
  await fold(page, 'places').click();
  await expect(page.getByRole('region', { name: 'Places', exact: true })).toBeVisible();
  await context.close();
});

test('screenshots: each curated run at rest, during a highlight, and on a phone', async ({ browser }) => {
  test.skip(!process.env.CIVIL_DB, 'needs the curated runs (CIVIL_DB)');
  test.setTimeout(420_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const ids = (await runIds(page)).filter(id => curated.includes(id));
  expect(ids.length).toBe(3);
  for (const id of ids) {
    const name = id.replace(/^starter-/, '');
    await openRun(page, id);
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: shots + name + '-page.png', fullPage: true });
    const items = page.locator('.hl-item');
    for (const n of [0, 2]) {
      await items.nth(n).click();
      await expect(page.locator('.pv-hero')).toHaveAttribute('data-dramatic', 'true', { timeout: 15_000 });
      await expect.poll(() => page.locator('.map-hero .terrain-body').getAttribute('data-moment-stage'), { timeout: 15_000 }).toBe('act');
      await page.waitForTimeout(1_200);
      await page.screenshot({ path: shots + name + '-highlight-' + (n + 1) + '.png' });
      await page.keyboard.press('Escape');
    }
    await fold(page, 'story').click();
    await page.screenshot({ path: shots + name + '-story-open.png', fullPage: true });
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const small = await phone.newPage();
  for (const id of ids) {
    const name = id.replace(/^starter-/, '');
    await openRun(small, id);
    await small.waitForTimeout(1_200);
    await small.screenshot({ path: shots + name + '-phone.png', fullPage: true });
    await small.getByRole('button', { name: 'Play the story' }).click();
    await expect(small.getByRole('note', { name: 'Highlight' })).toBeVisible({ timeout: 15_000 });
    await small.waitForTimeout(2_500);
    await small.screenshot({ path: shots + name + '-phone-highlight.png' });
    // Escape ends the story (the strip's Stop button may be scrolled away on a phone, or the story may already have ended).
    await small.keyboard.press('Escape');
  }
  await phone.close();
  await context.close();
});
