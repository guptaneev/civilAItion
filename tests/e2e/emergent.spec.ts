import { expect, test } from '@playwright/test';

test('editable starting profiles open an emergent settlement paused', async ({ page }) => {
  await page.goto('/#/studio');
  await page.getByRole('button', { name: 'New settlement' }).click();
  await page.getByLabel('Settlement name').fill('Emergent profile test');
  await page.getByLabel('Decision mode').selectOption('live');
  await expect(page.getByLabel('Simulation profile')).toHaveValue('emergent-v1');
  await expect(page.getByLabel('Run request limit')).toHaveValue('250');
  await expect(page.getByLabel('Run request limit')).toHaveAttribute('max', '10000');
  await page.getByLabel('Resident', { exact: true }).selectOption('bryn');
  await page.getByLabel('Starting skills (comma-separated)').fill('Reed weaving');
  await page.getByLabel('Observation window (days)').fill('7');
  await page.getByRole('button', { name: 'Create paused settlement' }).click();
  await expect(page.getByRole('heading', { name: 'Emergent profile test' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Development evidence' })).toBeVisible();
  await expect(page.getByText('Scheduled to end Day 8, 06:00')).toBeVisible();
  await expect(page.getByText('Scene 00', { exact: true })).toBeVisible();
});

for (const study of [
  { flag: '--emergent', trials: 4, edited: [[], ['bryn'], [], ['bryn']] },
  { flag: '--vision', trials: 9, edited: Array.from({ length: 3 }, () => [[], ['bryn'], ['ari']]).flat() },
  { flag: '--society-matrix', trials: 4, edited: [[], [], [], []] },
]) test(`the ${study.flag.slice(2)} study isolates trial caps and reports a common replay window`, async ({ request }) => {
  const { randomUUID } = await import('node:crypto');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { sentinel } = await import('../fixtures/responses.ts');
  const { token } = await (await request.get('/api/v1/session')).json();
  const headers = { origin: 'http://127.0.0.1:4312', 'x-civil-session': token };
  const provider = (action: string, body: object = {}) => request.post('/api/v1/provider/' + action, {
    headers, data: { ...body, commandId: randomUUID() },
  });
  await provider('connect', { secret: sentinel, verify: false });
  expect((await (await provider('test')).json()).result.state).toBe('ready');
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [
      'tests/evals/connected-study.ts', '--port', '4312', study.flag, '--days', '2', '--max-requests', String(study.trials * 4),
      ...(study.flag === '--society-matrix' ? ['--repeats', '1'] : []),
    ]);
    const report = JSON.parse(stdout);
    expect(report.targetMinute).toBe(2880);
    expect(report.measurements).toHaveLength(study.trials);
    expect(report.measurements.map((run: any) => Object.keys(run.setup.residents))).toEqual(study.edited);
    expect(report.measurements.every((run: any) => run.replay && run.attempts <= 4)).toBe(true);
    expect(report.measurements.every((run: any) => Array.isArray(run.development.proposals) &&
      Array.isArray(run.fullDevelopment.activities) && typeof run.completedWorkPerRequest === 'number')).toBe(true);
    if (study.flag === '--vision') expect(report.measurements.every((run: any) =>
      typeof run.arm === 'string' && Array.isArray(run.vision.daily) && Array.isArray(run.vision.evidence))).toBe(true);
    if (study.flag === '--society-matrix') {
      expect(report.measurements.map((run: any) => [run.setup.experiment.resident, run.setup.experiment.world])).toEqual([
        ['open-ended', 'adjudication'], ['open-ended', 'facilitation'], ['continuity', 'adjudication'], ['continuity', 'facilitation'],
      ]);
    }
  } finally {
    await provider('disconnect');
  }
});

test('a new generational run opens with a thousand-year timeline and four founders', async ({ page }) => {
  await page.goto('/#/studio');
  await page.getByRole('button', { name: 'New settlement' }).click();
  await page.getByLabel('Settlement name').fill('Chronicle UI test');
  await page.getByLabel('Decision mode').selectOption('live');
  await page.getByLabel('Timeline scale').selectOption('generational');
  await expect(page.getByLabel('Timeline (years)')).toHaveValue('1000');
  await page.getByRole('button', { name: 'Create paused settlement' }).click();
  await expect(page.getByRole('heading', { name: 'Civilization chronicle' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Settlement snapshot' }).getByText('Year 0 · Generation 1')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Civilization chronicle' }).getByText('Population 4')).toBeVisible();
  await expect(page.getByText('Scheduled to end Year 1000')).toBeVisible();
});
