import { expect, test } from '@playwright/test';

const shots = 'test-results/v4-viewer/';

test('the year snapshot draws codex kinds across render families with people, plays a codex moment, and shows the codex and laws', async ({ page }) => {
  await page.goto('/#/studio');
  // The newest settlement run opens by default (not the demo, not a legacy save).
  await expect(page.getByRole('heading', { name: 'v4 viewer fixture' })).toBeVisible();
  const map = page.locator('.chronicle-map .terrain-body');
  await expect.poll(async () => (await map.getAttribute('data-families'))?.split(' ').filter(Boolean).length ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
  await expect.poll(async () => Number(await map.getAttribute('data-villagers') ?? 0)).toBeGreaterThan(0);
  await expect(map.locator('.map-label[data-stalled="true"]')).toHaveCount(1);
  await expect(map.locator('.map-label[data-kind="smokehouse"]')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Story beats' })).toBeVisible();
  // Visible map labels never overlap (a live run once drew a pile of 70 labels on one terrace).
  const boxes = await map.locator('.map-label').evaluateAll(labels => labels.filter(label => (label as HTMLElement).style.visibility === 'visible')
    .map(label => { const box = label.getBoundingClientRect(); return { x: box.x, y: box.y, w: box.width, h: box.height }; }));
  expect(boxes.length).toBeGreaterThan(0);
  const overlaps = boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
  expect(overlaps).toEqual([]);
  await page.screenshot({ path: shots + 'year-snapshot.png', fullPage: true });

  // Generation diff: places and people since the last era boundary.
  await page.getByRole('button', { name: 'Diff' }).click();
  await expect(page.locator('.people-diff [data-diff="born"]')).toContainText('Tam the younger');
  await page.screenshot({ path: shots + 'generation-diff.png', fullPage: true });

  // How this world works: kinds with inputs and outputs, and the action that created each.
  await page.getByRole('tab', { name: 'How it works' }).click();
  const codex = page.getByRole('region', { name: 'How this world works' });
  for (const name of ['Smokehouse', 'Longhouse', 'Fish weir', 'Stone cistern']) await expect(codex.getByText(name, { exact: true })).toBeVisible();
  await expect(codex.locator('[data-kind="smokehouse"]')).toContainText('2 smoked-fish');
  await page.screenshot({ path: shots + 'codex-panel.png', fullPage: true });

  // A moment plays for a codex kind.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await codex.getByRole('button', { name: 'Play moment for Smokehouse' }).click();
  const moment = page.locator('.moment-view');
  await expect(moment).toHaveAttribute('data-source', 'codex');
  await expect(moment).toHaveAttribute('data-template', 'build');
  await expect(moment.locator('.moment-stage svg')).toHaveAttribute('data-family', 'workshop');
  await page.screenshot({ path: shots + 'codex-moment.png', fullPage: true });

  // Still hardcoded: read-only Law and Plumbing rows.
  await page.getByRole('tab', { name: 'Hardcoded' }).click();
  const laws = page.getByRole('region', { name: 'Still hardcoded' });
  await expect(laws.locator('[data-law="A4"]')).toBeVisible();
  await page.screenshot({ path: shots + 'laws-panel.png', fullPage: true });
});

test('wave 9: the map is above the fold, shows kinds, paths, fields and households, and a moment plays on the map with its people', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/#/studio');
  await expect(page.getByRole('heading', { name: 'v4 viewer fixture' })).toBeVisible();
  const body = page.locator('.chronicle-map .terrain-body');
  await expect.poll(async () => Number(await body.getAttribute('data-paths') ?? 0), { timeout: 15_000 }).toBeGreaterThan(0);
  // Above the fold: the map starts in the first screen with most of its body visible.
  const box = (await body.boundingBox())!;
  expect(box.y).toBeLessThan(560);
  expect(Number(await body.getAttribute('data-kinds'))).toBeGreaterThanOrEqual(4);
  expect(Number(await body.getAttribute('data-households'))).toBeGreaterThan(0);
  await expect(page.locator('.map-household').first()).toBeAttached();
  await expect(page.locator('.kind-legend [data-invented]').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/w9-viewer/e2e-fixture-map.png' });

  // The beat list follows the year slider: no beat after the selected year is listed.
  const year = page.getByLabel('Year', { exact: true });
  const max = Number(await year.getAttribute('max'));
  const early = Math.max(1, Math.floor(max / 3));
  await year.fill(String(early));
  await expect(page.locator('.year-slider')).toHaveAttribute('data-year', String(early));
  const listed = await page.locator('.beat-list li').allInnerTexts();
  for (const line of listed) expect(Number(/Year (\d+)/.exec(line)?.[1])).toBeLessThanOrEqual(early);
  await year.fill(String(max));

  // A moment plays on the map: the camera goes to it, its people are named over their pawns, the caption sits under the map.
  // A year with a recorded moment (the slider marks each one), then that year's moments list.
  const marker = page.locator('.year-marker').last();
  const markerYear = Number(/Year (\d+)/.exec((await marker.getAttribute('title'))!)![1]);
  await year.fill(String(markerYear));
  await page.getByRole('tab', { name: 'Moments' }).click();
  const first = page.getByRole('region', { name: 'Moments' }).locator('button[data-moment]').first();
  await expect(first).toBeVisible();
  const listLabel = (await first.locator('span').innerText()).split(' · ')[0];
  const id = await first.getAttribute('data-moment');
  await first.click();
  await expect(body).toHaveAttribute('data-moment', id!);
  const bar = page.getByRole('status', { name: 'Moment on the map' });
  await expect(bar).toBeVisible();
  await expect(bar.locator('.moment-kind')).toHaveText(listLabel, { ignoreCase: true });
  const barBox = (await bar.boundingBox())!, mapBox = (await body.boundingBox())!;
  expect(barBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height - 1);
  await expect.poll(async () => body.getAttribute('data-moment-stage'), { timeout: 6_000 }).toBe('act');
  const pawns = Number(await body.getAttribute('data-moment-pawns'));
  if (pawns > 0) await expect(page.locator('.map-pawn-tag').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/w9-viewer/e2e-fixture-moment.png' });
  await expect.poll(async () => body.getAttribute('data-moment-stage'), { timeout: 12_000 }).toBe('settle');
  await bar.getByRole('button', { name: 'Stop the moment' }).click();
  await expect(bar).toBeHidden();
  await expect(body).not.toHaveAttribute('data-moment', /./);
});
