import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkCap, planRuns, readable, runSettlementStudy, studyDatabase } from './evals/settlement-study.ts';
import type { StudyOptions } from './evals/settlement-study.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import { studyAgents } from './fixtures/settlement-study-agents.ts';

const base: StudyOptions = { seeds: ['study-a', 'study-b'], years: 6, maxDollars: 2, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: false };

test('the study refuses to run without an explicit cap, beyond the maximum, or live without a key', () => {
  assert.throws(() => checkCap({ ...base, maxDollars: Number.NaN }, 2), /max-dollars/);
  assert.throws(() => checkCap({ ...base, maxDollars: 500 }, 2), /installation maximum/);
  assert.throws(() => checkCap({ ...base, maxDollars: .05 }, 2), /under \$0.05/);
  assert.throws(() => checkCap({ ...base, live: true, key: undefined }, 2), /OPENAI_API_KEY/);
  assert.equal(checkCap({ ...base, maxDollars: 8 }, 3), 2_666_666);
  const plans = planRuns({ ...base, variantSeat: 2, repeats: 2 });
  assert.equal(plans.length, 8);
  assert.notDeepEqual(plans[1].setup.founders[2].values, plans[0].setup.founders[2].values, 'a variant changes one founder');
  assert.deepEqual(plans[1].setup.founders[0], plans[0].setup.founders[0], 'and only that founder');
});

test('an offline study through the fake transport reports the phase 3 and 4 gate metrics and stays under its cap', async () => {
  let calls = 0;
  const fake = settlementTransport(studyAgents);
  const transport: typeof fetch = async (url, init) => { calls++; assert.match(String(url), /^https:\/\/api\.openai\.com\//); return fake(url, init); };
  const result = await runSettlementStudy({ ...base, variantSeat: 3, transport, narrator: true });
  assert.ok(calls > 10);
  assert.equal(result.live, false);
  assert.equal(result.runs.length, 4);
  assert.ok(result.totalSpend <= 2);
  for (const run of result.runs) {
    assert.ok(run.calls > 0 && run.spend > 0 && run.blendedPerCall > 0);
    assert.ok(run.conversationShare > 0 && run.conversationShare <= 1);
    assert.ok(run.firstDecade.length > 0, run.label);
    assert.equal(run.verified, true);
    if (!run.paused) assert.equal(run.narratedEras, 1, 'the era narrator ran once through the provider, from the exempt pool');
    assert.ok(run.trace.share >= 0 && run.trace.share <= 1);
  }
  for (const gate of ['blendedPerCall', 'projectedCentury', 'wallClock', 'conversationShare', 'shortageShare', 'firstDecadeDifferences', 'generation4', 'lateCallCost', 'traceToDecision', 'verify', 'changeOneFounder'])
    assert.ok(gate in result.gates, gate);
  assert.ok(Object.keys(result.triggerUsefulness).includes('founding'));
  assert.match(readable(result), /Gates:/);
});

test('a tight cap pauses runs at their hard stop and the study total never exceeds it', async () => {
  const result = await runSettlementStudy({ ...base, seeds: ['tight'], years: 25, maxDollars: .1 });
  assert.ok(result.totalSpend <= .1, String(result.totalSpend));
  assert.ok(result.runs[0].paused, 'the run paused at its dollar cap');
});

test('the study reports the section 8.3 society gates and lists the ones that fail (a non-zero exit)', async () => {
  const result = await runSettlementStudy({ ...base, years: 3 });
  for (const gate of ['diversity', 'treadmill', 'placeVariety', 'residentProduction', 'noSilentStalls', 'agencyChanges', 'agencyGenerations', 'institutionsMatter', 'politics', 'divergence', 'founderSwap', 'economySane',
    'distinctMixes', 'citesOwnValues', 'temperamentMatters', 'noPromptEcho', 'noEcho', 'fallbacks', 'beats']) assert.ok(gate in result.gates, gate);
  // Three years reach no era: the era gates are NOT MEASURED, never passed by default.
  assert.equal(result.gates.placeVariety.pass, null);
  for (const run of result.runs) assert.ok('fallbacks' in run, 'each run reports its fallback counts (H3)');
  assert.ok(Array.isArray(result.soft));
  assert.equal(result.gates.residentProduction.pass, null);
  assert.ok(Array.isArray(result.failed));
  for (const name of result.failed) assert.equal((result.gates as Record<string, { pass: boolean | null }>)[name].pass, false);
  const text = readable(result);
  assert.match(text, /NOT MEASURED placeVariety/);
  assert.match(text, /fallbacks \(fired \/ outcomes of that kind\)/);
  if (result.failed.length) assert.match(text, /FAIL: \d+ society gate/);
});

test('a study never collides with a running dev server: it defaults to its own database, and a locked one fails clearly', async () => {
  assert.match(studyDatabase('2026-11-30T10:00:00.000Z'), /^\.data\/studies\/study-2026-11-30T10-00-00-000Z\.sqlite$/);
  const directory = mkdtempSync(join(tmpdir(), 'study-lock-'));
  const path = join(directory, 'held.sqlite');
  const holder = new DatabaseSync(path);
  holder.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS hold(x); BEGIN EXCLUSIVE; INSERT INTO hold VALUES (1);');
  try {
    await assert.rejects(runSettlementStudy({ ...base, seeds: ['locked'], years: 1, database: path }), /locked by another process.*npm run dev/s);
  } finally { holder.exec('ROLLBACK'); holder.close(); rmSync(directory, { recursive: true, force: true }); }
});
