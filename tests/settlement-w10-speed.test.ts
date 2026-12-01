import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import { cacheKey, callEffort, settlementConcurrency } from '../apps/server/settlement.ts';
import type { Run } from '../packages/contracts/index.ts';
import { maxParallel, shapeName } from '../packages/agency/provider.ts';
import { grainStoreSeed, grainStoreSetup } from '../packages/scenarios/grain-store.ts';
import { parseReasoning, planRuns } from './evals/settlement-study.ts';
import { adjustedCentury, outputFit, speedProjections, tokenUse } from './evals/settlement-latency.ts';
import type { AttemptRow } from './evals/settlement-latency.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import type { Recorded } from './fixtures/settlement.ts';

// Wave 10 (W10-speed): prompt-cache keys, per-purpose reasoning and reply models, wider concurrency, and the latency report.

async function liveRun(setup = grainStoreSetup, steps = 6) {
  const log: Recorded[] = [];
  const built = buildServer({ database: ':memory:', transport: settlementTransport(undefined, { log }), fixtures: true });
  await built.provider.connect(sentinel, false, 'connect');
  assert.equal((await built.provider.test('probe')).state, 'ready');
  const run = built.simulation.create({ label: 'Speed', mode: 'live', seed: grainStoreSeed, variant: 'riverbank', policy: 'selective', rules: [], cap: 2000, engine: 'settlement-v1', settlement: setup } as Parameters<typeof built.simulation.create>[0]);
  let generation = 1, expected = 0;
  for (let step = 0; step < steps && !built.simulation.status(run.id).complete; step++) {
    const result = await built.simulation.step(run.id, randomUUID(), generation++, expected, false);
    assert.equal(result.blocked, false, result.reason);
    expected = result.revision;
  }
  await built.app.close();
  return log;
}

test('every settlement call carries a prompt-cache key: residents by person, world calls by shape; world calls keep low effort', async () => {
  assert.equal(maxParallel, 32);
  assert.equal(settlementConcurrency, 32);
  const log = await liveRun();
  const residents = log.filter(entry => entry.name === shapeName('resident_turn'));
  assert.ok(residents.length >= 4);
  assert.ok(residents.every(entry => /^civ:resident_turn:[0-9a-f]{12}$/.test(entry.cacheKey ?? '')));
  const people = new Map<string, string>();
  for (const entry of residents) { const id = (entry.input as { you: { id: string } }).you.id; people.set(id, entry.cacheKey!); }
  assert.equal(new Set(people.values()).size, people.size, 'one key a person');
  assert.equal(cacheKey('resident_turn', 'ari'), people.get('ari'));
  const world = log.filter(entry => entry.name === shapeName('world_ruling'));
  assert.ok(world.length && world.every(entry => entry.cacheKey === 'civ:world_ruling'));
  // Wave 11: a new live run records hybrid residents (low or none per turn); world calls keep low, and a run recorded without a setting keeps low.
  assert.ok(log.filter(entry => entry.name !== 'civil_probe_v1' && entry.name !== shapeName('resident_turn')).every(entry => entry.effort === 'low'), 'world calls: low as before');
  assert.ok(residents.every(entry => entry.effort === 'low' || entry.effort === 'none'));
  assert.equal(callEffort({ settlement: grainStoreSetup } as unknown as Run, { cls: 'resident', effort: 'low' }), 'low', 'no setting recorded: low as before');
});

test('a run’s reasoning setting lowers a purpose class to none; residents recorded above low keep their effort', async () => {
  const log = await liveRun({ ...grainStoreSetup, reasoning: { resident: 'none' } });
  assert.ok(log.filter(entry => entry.name === shapeName('resident_turn')).every(entry => entry.effort === 'none'));
  assert.ok(log.filter(entry => entry.name === shapeName('world_ruling')).every(entry => entry.effort === 'low'));
  const run = { settlement: { ...grainStoreSetup, reasoning: { reply: 'none' } } } as unknown as Run;
  assert.equal(callEffort(run, { cls: 'reply', effort: 'low' }), 'none');
  assert.equal(callEffort(run, { cls: 'resident', effort: 'low' }), 'low');
  assert.equal(callEffort({ settlement: { ...grainStoreSetup, reasoning: { resident: 'none' } } } as unknown as Run, { cls: 'reply', effort: undefined }), 'none', 'replies follow the resident setting unless set apart');
  assert.equal(callEffort({ settlement: { ...grainStoreSetup, reasoning: { resident: 'none' } } } as unknown as Run, { cls: 'resident', effort: 'medium' }), 'medium');
  assert.equal(callEffort({ settlement: grainStoreSetup } as unknown as Run, { cls: 'world', effort: undefined }), undefined);
});

test('a reply model needs a pinned rate', () => {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(), fixtures: true });
  assert.throws(() => built.simulation.create({ label: 'Reply', mode: 'live', seed: grainStoreSeed, variant: 'riverbank', policy: 'selective', rules: [], cap: 2000, engine: 'settlement-v1',
    settlement: { ...grainStoreSetup, models: { reply: 'gpt-unpriced' } } } as Parameters<typeof built.simulation.create>[0]), /No rate is pinned/);
  void built.app.close();
});

test('the study takes per-purpose reasoning and a reply model into the run setup, and refuses unknown purposes', () => {
  assert.deepEqual(parseReasoning('resident=none, reply=low'), { resident: 'none', reply: 'low' });
  assert.equal(parseReasoning(undefined), undefined);
  assert.throws(() => parseReasoning('people=none'), /purpose=effort/);
  assert.throws(() => parseReasoning('resident=high'), /purpose=effort/);
  const plans = planRuns({ seeds: ['a'], years: 5, maxDollars: 1, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: true, narrator: false, reasoning: { reply: 'none' }, replyModel: 'gpt-x' });
  assert.deepEqual(plans[0].setup.reasoning, { reply: 'none' });
  assert.equal(plans[0].setup.models?.reply, 'gpt-x');
  assert.equal(planRuns({ seeds: ['a'], years: 5, maxDollars: 1, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: true, narrator: false })[0].setup.reasoning, undefined);
});

test('the latency report reads cached share and projects a century without resident reasoning', () => {
  const rows: AttemptRow[] = [];
  for (let scene = 1; scene <= 40; scene++) for (const person of ['a', 'b', 'c']) {
    const reasoning = 100 + (scene * 7 + person.charCodeAt(0)) % 200, output = reasoning + 300;
    rows.push({ purpose: 'resident', binding: 's' + scene + ':turn:' + person, status: 'accepted', elapsed: Math.round(2000 + 6 * output), input: 8000, cached: person === 'a' ? 3200 : 0, output, reasoning });
  }
  const tokens = tokenUse(rows);
  assert.equal(tokens.resident.prefix, 3200);
  assert.equal(tokens.resident.callsHit, .333);
  assert.equal(tokens.resident.cachedShare, round(3200 * 40 / (8000 * 120)));
  const fit = outputFit(rows)!;
  assert.ok(Math.abs(fit.perToken - .006) < 1e-4 && Math.abs(fit.fixed - 2) < .01);
  const speed = speedProjections(rows, 10)!;
  assert.equal(speed.measured, adjustedCentury(rows, 10, value => value));
  assert.ok(speed.residentNoReasoning < speed.measured && speed.residentShorterOutput < speed.measured);
});
const round = (value: number) => Math.round(value * 1000) / 1000;

test('wave 10 people line: a yearly rate that grows with seatless adults, and a coming of age is called from it once the exempt pool is spent', async () => {
  const { peopleLine, peopleReviewCap } = await import('../packages/sim/settlement-laws.ts');
  const { callable, defaultFounders, initialSettlement } = await import('../packages/sim/settlement.ts');
  assert.equal(peopleLine(100, peopleReviewCap(100), 12), 6, 'the even pace of 600 a century');
  assert.equal(peopleLine(100, peopleReviewCap(100), 45), 15, 'one for every three seatless adults');
  const make = (version: string) => {
    const world = initialSettlement('line', { years: 100, hazard: 'calm', founders: defaultFounders, profile: { id: 'default', version } });
    const person = Object.values(world.people!).find(item => !item.seat && world.settlement!.clock.year - item.born >= 16)!;
    const s = world.settlement!;
    s.wakes = [...s.wakes, { person: person.id, reason: 'You came of age.', kind: 'coming_of_age' } as typeof s.wakes[number]];
    s.exempt = { cap: 1, used: 1 };
    return { world, person: person.id };
  };
  const v12 = make('12'), v11 = make('11');
  assert.equal(callable(v12.world, v12.person), true);
  assert.equal(callable(v11.world, v11.person), false, 'v11 keeps the exempt-only rule');
});
