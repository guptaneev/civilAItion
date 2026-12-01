import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The family tree on the run page (polish-tree): founders on the top row, children a row below, folding a branch,
// search, the person card (with "show their home on the map"), the list fallback, the enlarged view and a phone.
// Works on the fixture and on a recorded database (CIVIL_DB).
async function openPeople(page: Page, query = '') {
  await page.goto('/');
  const cards = page.locator('.pv-run-card');
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  const id = await cards.first().getAttribute('data-run');
  await page.goto('/#/run/' + id + query);
  await expect(page.locator('.map-hero .terrain-body')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  const fold = page.locator('#section-people h2 button');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.ft-person').first()).toBeVisible({ timeout: 20_000 });
}

test('the family tree: generations as rows, cards that do not overlap, fold, search and the person card', async ({ page }) => {
  await openPeople(page);
  const tree = page.locator('.ft');
  const people = Number(await tree.getAttribute('data-people'));
  await expect(page.locator('.ft-person')).toHaveCount(people);
  await expect(page.locator('.ft-rows li').first()).toHaveText('Founders');
  // No two cards overlap on screen.
  const boxes = await page.locator('.ft-person .ft-box').evaluateAll(list => list.map(item => { const r = item.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]];
    expect(a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5, 'cards ' + i + ' and ' + j + ' overlap').toBe(false);
  }
  // Fold the first family with children: its descendants disappear, and come back.
  const toggle = page.locator('.ft-family .ft-fold').first();
  if (await toggle.count()) {
    await toggle.click();
    await expect.poll(() => page.locator('.ft-person').count()).toBeLessThan(people);
    await toggle.click();
    await expect(page.locator('.ft-person')).toHaveCount(people);
  }
  // Search: Enter goes to the first match and opens their card.
  const name = (await page.locator('.ft-person .ft-name').last().textContent())!.replace('…', '');
  await page.getByLabel('Find a person in the family tree').fill(name);
  await page.getByLabel('Find a person in the family tree').press('Enter');
  const card = page.locator('.ft-card');
  await expect(card).toBeVisible();
  await expect(card.locator('h4')).toContainText(name);
  await expect(card).toContainText(/Born year/);
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toHaveCount(0);
  // A living person whose household has a home: the card offers the map.
  const living = (await page.locator('.ft-person.is-alive .ft-name').first().textContent())!.replace('…', '');
  await page.getByLabel('Find a person in the family tree').fill(living);
  await page.getByLabel('Find a person in the family tree').press('Enter');
  await expect(card).toBeVisible();
  await page.getByLabel('Find a person in the family tree').fill('');
  const locate = card.getByRole('button', { name: 'Show their home on the map' });
  if (await locate.count()) { await locate.click(); await expect(page.locator('.pv-hero')).toBeInViewport(); }
});

test('the family tree: drag pans, the enlarged view covers the page and Esc closes it, the list stays as a fallback', async ({ page }) => {
  await openPeople(page);
  const viewport = page.locator('.ft-viewport');
  await viewport.scrollIntoViewIfNeeded();
  const box = (await viewport.boundingBox())!;
  const before = await page.locator('.ft-svg > g').getAttribute('transform');
  await page.mouse.move(box.x + 30, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + box.height - 10, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.ft-svg > g')).not.toHaveAttribute('transform', before!);
  await page.getByRole('button', { name: 'Enlarge the tree' }).click();
  const full = page.locator('.ft-full');
  await expect(full).toBeVisible();
  const size = (await full.boundingBox())!;
  expect(size.width).toBeGreaterThan(1300);
  await page.keyboard.press('Escape');
  await expect(full).toHaveCount(0);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('.family-tree li').first()).toBeVisible();
  await page.getByRole('button', { name: 'Tree', exact: true }).click();
  await expect(page.locator('.ft-person').first()).toBeVisible();
});

test('phone: the family tree fits the screen and a tap opens the card', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await openPeople(page);
  await page.locator('.ft-person').first().scrollIntoViewIfNeeded();
  await page.locator('.ft-person').first().tap();
  await expect(page.locator('.ft-card')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await context.close();
});
