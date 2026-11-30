import { expect, test } from '@playwright/test';

const shots = 'test-results/v4-viewer/';

test('the year snapshot draws codex kinds across render families with people, plays a codex moment, and shows the codex and laws', async ({ page }) => {
  await page.goto('/');
  // The newest settlement run opens by default (not the demo, not a legacy save).
  await expect(page.getByRole('heading', { name: 'v4 viewer fixture' })).toBeVisible();
  const map = page.locator('.chronicle-map .terrain-body');
  await expect.poll(async () => (await map.getAttribute('data-families'))?.split(' ').filter(Boolean).length ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
  await expect.poll(async () => Number(await map.getAttribute('data-villagers') ?? 0)).toBeGreaterThan(0);
  await expect(map.locator('.map-label[data-stalled="true"]')).toHaveCount(1);
  await expect(map.locator('.map-label[data-kind="smokehouse"]')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Story beats' })).toBeVisible();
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
