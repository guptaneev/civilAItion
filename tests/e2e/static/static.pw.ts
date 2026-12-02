import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// The static gallery with no server behind it: the three curated runs open, jump years, play a highlight, show the
// family tree and a place's history; nothing asks for /api; "Start your own" explains the full app with no key form;
// the build holds no key-shaped string. Build first: npm run build:static.
const dist = fileURLToPath(new URL('../../../apps/viewer/dist/', import.meta.url));
const shots = 'test-results/static-site/';
const runs = ['starter-river-bend', 'starter-terraced-bank', 'starter-divided-founders'];

/** Fails the test on any request that would need a server, and on any page error. */
function watch(page: Page) {
  const api: string[] = [], errors: string[] = [], missing: string[] = [];
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname.startsWith('/api')) api.push(url.pathname); });
  page.on('response', response => { if (response.status() >= 400) missing.push(response.status() + ' ' + new URL(response.url()).pathname); });
  page.on('pageerror', error => errors.push(error.message));
  return () => { expect(api, 'requests to /api').toEqual([]); expect(missing, 'failed requests').toEqual([]); expect(errors, 'page errors').toEqual([]); };
}
async function openRun(page: Page, id: string, query = '') {
  await page.goto('/#/run/' + id + query);
  const body = page.locator('.map-hero .terrain-body');
  await expect(body).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  return body;
}
const yearOf = async (page: Page) => Number(await page.locator('.pv-timeline').getAttribute('data-year'));
async function openFold(page: Page, key: string) {
  const button = page.locator('#section-' + key + ' h2 button');
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

test('the build holds the static data and no key-shaped string', () => {
  const walk = (directory: string): string[] => readdirSync(directory).flatMap(name => statSync(join(directory, name)).isDirectory() ? walk(join(directory, name)) : [join(directory, name)]);
  const files = walk(dist);
  const leaked = files.filter(file => /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/.test(readFileSync(file, 'latin1'))).map(file => relative(dist, file));
  expect(leaked).toEqual([]);
  const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
  expect(bytes).toBeLessThan(100e6);
  for (const run of runs) expect(files).toContain(join(dist, 'data/runs', run, 'head.json'));
  // The bundle never calls the API: no '/api/v1' route string is left in a static build's scripts.
  const scripts = files.filter(file => file.endsWith('.js')).map(file => readFileSync(file, 'utf8')).join('\n');
  expect(scripts).not.toContain('/api/v1');
  expect(scripts).not.toContain('Connect and verify');
});

test('the gallery lists the three curated runs with covers and stories', async ({ page }) => {
  const done = watch(page);
  await page.goto('/');
  const cards = page.locator('.pv-run-card');
  await expect(cards).toHaveCount(3, { timeout: 20_000 });
  expect((await cards.evaluateAll(items => items.map(item => item.getAttribute('data-run')))).sort()).toEqual([...runs].sort());
  for (let n = 0; n < 3; n++) {
    await expect(cards.nth(n).locator('.pv-story')).not.toBeEmpty();
    await expect(cards.nth(n).locator('.pv-cover img')).toBeVisible({ timeout: 40_000 });
  }
  await expect(page.locator('.pv-dev-link')).toHaveCount(0);
  await page.screenshot({ path: shots + 'gallery.png', fullPage: true });
  done();
});

for (const id of runs) {
  test('run ' + id + ': jump years, play a highlight, family tree, place history', async ({ page }) => {
    const done = watch(page);
    const body = await openRun(page, id);
    const head = Number(await page.locator('.tl-range').getAttribute('max'));
    expect(head).toBeGreaterThan(0);
    // Jump years: a linked year, the slider, and an era's "Go to year".
    for (const year of [0, 37, Math.min(head - 1, 81)]) {
      await page.goto('/#/run/' + id + '?year=' + year);
      await expect.poll(() => yearOf(page)).toBe(year);
      await expect(page.locator('.pv-hero-year')).toContainText('Year ' + year);
    }
    const range = page.getByLabel('Year', { exact: true });
    await range.focus();
    const before = await yearOf(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => yearOf(page)).toBe(before + 1);
    await openFold(page, 'story');
    const era = page.locator('.pv-era').nth(1);
    await expect(era).toBeVisible({ timeout: 15_000 });
    const goTo = era.getByRole('button', { name: /^Go to year/ });
    const target = Number((await goTo.textContent())!.replace(/\D+/g, ''));
    await goTo.click();
    await expect.poll(() => yearOf(page)).toBe(target);

    // Play a highlight: its moment plays on the map with the title card.
    const highlight = page.locator('.pv-highlight-strip .hl-item').first();
    await expect(highlight).toBeVisible({ timeout: 15_000 });
    await highlight.click();
    await expect(body).toHaveAttribute('data-moment', /./, { timeout: 15_000 });
    await expect(page.getByRole('note', { name: 'Highlight' })).toBeVisible();
    await page.screenshot({ path: shots + id + '-highlight.png' });
    await page.keyboard.press('Escape');

    // The family tree, at the head.
    await openRun(page, id);
    await openFold(page, 'people');
    await page.getByRole('group', { name: 'Show the family as' }).getByRole('button', { name: 'Tree' }).click();
    await expect(page.locator('.ft [data-person]').first()).toBeAttached({ timeout: 15_000 });
    expect(await page.locator('.ft [data-person]').count()).toBeGreaterThan(4);

    // A place's history and the decision behind it (the thread transcript).
    await openFold(page, 'places');
    const tiles = page.locator('.pv-place-grid button[data-place]');
    await expect(tiles.first()).toBeVisible({ timeout: 15_000 });
    const count = Math.min(await tiles.count(), 15);
    let decided = false;
    for (let n = 0; n < count && !decided; n++) {
      if (n > 0) await page.getByRole('button', { name: 'Close place' }).click();
      await openFold(page, 'places');
      await tiles.nth(n).click();
      const card = page.locator('.pv-place-card');
      await expect(card.locator('.pv-history, button[data-decision]').first()).toBeVisible({ timeout: 15_000 });
      const decision = card.locator('button[data-decision]');
      if (!await decision.count()) continue;
      await decision.click();
      await expect(card.locator('.thread-detail')).toBeVisible({ timeout: 15_000 });
      decided = true;
    }
    expect(decided).toBe(true);
    await page.screenshot({ path: shots + id + '-place.png' });

    // A place's history at an earlier year (its own scene's detail).
    await openRun(page, id, '?year=40');
    await expect.poll(() => yearOf(page)).toBe(40);
    await openFold(page, 'places');
    // The same run page keeps the place opened above: close it to get back to the grid.
    if (await page.getByRole('button', { name: 'Close place' }).count()) await page.getByRole('button', { name: 'Close place' }).click();
    await tiles.first().click();
    await expect(page.locator('.pv-place-card .pv-history')).toBeVisible({ timeout: 15_000 });
    done();
  });
}

test('generating needs the full app: Start your own, the fork card and the studio explain it with no key form', async ({ page }) => {
  const done = watch(page);
  for (const hash of ['#/create', '#/studio']) {
    await page.goto('/' + hash);
    await expect(page.locator('[data-static-notice]')).toContainText('Generating your own settlement needs the full app');
    await expect(page.getByRole('link', { name: /Run it locally/ })).toHaveAttribute('href', /github\.com\/guptaneev\/civilAItion/);
    await expect(page.locator('input')).toHaveCount(0);
  }
  await page.screenshot({ path: shots + 'start-your-own.png' });
  await openRun(page, runs[0]);
  const card = page.getByRole('region', { name: 'Fork this run' });
  await expect(card.locator('[data-static-notice]')).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(page.locator('input[type="password"], input[autocomplete="off"][placeholder^="sk-"]')).toHaveCount(0);
  done();
});
