import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import { callEffort, defaultReasoning } from '../apps/server/settlement.ts';
import { residentStakes, seatFirstYears, threadOfReason } from '../apps/server/settlement-stakes.ts';
import type { Run, World } from '../packages/contracts/index.ts';
import type { SettlementSetup, Thread, Wake } from '../packages/contracts/settlement.ts';
import { shapeName } from '../packages/agency/provider.ts';
import { grainStoreSeed, grainStoreSetup } from '../packages/scenarios/grain-store.ts';
import { initialSettlement } from '../packages/sim/settlement.ts';
import { parseReasoning, planRuns } from './evals/settlement-study.ts';
import { readableWallClock, residentEfforts, tokenColumns, wallClock } from './evals/settlement-latency.ts';
import type { AttemptRow } from './evals/settlement-latency.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import type { Recorded } from './fixtures/settlement.ts';

// Wave 11: hybrid resident reasoning. Low reasoning for high-stakes business, none for the rest; the effort is recorded
// with each call and never changes what replay computes.

/** A year-3 world with no pending wakes: ari holds seat-1 since founding, tam lives in ari's household, bryn and cato elsewhere. */
function quiet(): World {
  const world = structuredClone(initialSettlement('stakes', grainStoreSetup));
  world.settlement!.wakes = [];
  world.settlement!.clock = { year: 3, season: 1 };
  world.threads = {};
  return world;
}
const wakeFor = (world: World, wake: Partial<Wake> & Pick<Wake, 'person' | 'kind'>) => { world.settlement!.wakes.push({ reason: 'x', subject: null, cause: null, ...wake } as Wake); };
function thread(world: World, id: string, fields: Partial<Thread>): string {
  world.threads![id] = { id, topic: 'Share the well', kind: 'action', tier: 'consequential', status: 'open', proposer: 'bryn', parties: ['bryn', 'ari', 'cato'], awaiting: ['ari'],
    responses: {}, revisions: [{ n: 1, by: 'bryn', terms: { verb: 'form_agreement', object: 'share the well', people: ['bryn', 'ari'] } as never, year: 3, season: 0 }], rounds: 1,
    reopenings: { era: 0, count: 0 }, reopen: [], places: [], opened: { year: 3, season: 0 } as never, closed: null, charge: 0, recent: [], messageCount: 1, produced: {}, scope: 'shared', ...fields } as Thread;
  return 'Reply in thread ' + id + ': Share the well';
}
const stakes = (world: World, person: string, reasons: string[] = []) => residentStakes(world, { person, reasons });

test('thread ids are read without the colon that starts the topic', () => {
  assert.equal(threadOfReason('Reply in thread thread:12:3: build a well'), 'thread:12:3');
  assert.equal(threadOfReason('Strategic review for year 4.'), null);
});

test('routine business is not high-stakes: a plain reply, a yearly review, a wake about someone else’s coming of age', () => {
  const world = quiet();
  const reply = thread(world, 'thread:9:1', {});
  wakeFor(world, { person: 'ari', kind: 'coming_of_age', subject: 'pell' });
  wakeFor(world, { person: 'ari', kind: 'completion' });
  wakeFor(world, { person: 'ari', kind: 'damage', cause: null });
  assert.deepEqual(stakes(world, 'ari', [reply, 'Yearly review for year 3: you may take one initiative of your own.']), []);
  assert.deepEqual(stakes(world, 'tam', []), [], 'a founding holder is not new to their seat');
  world.threads!['thread:9:1'].responses = { tam: 'decline' };
  assert.deepEqual(stakes(world, 'ari', [reply]), [], 'a decline from one’s own household is not opposition');
});

test('each high-stakes thread is classified: contested, constitution or seats scope, a household move, opposition from another household', () => {
  const cases: [Partial<Thread>, string][] = [
    [{ tier: 'contested' }, 'contested thread'],
    [{ scope: 'constitution' }, 'thread on constitution'],
    [{ scope: 'seats' }, 'thread on seats'],
    [{ revisions: [{ n: 1, by: 'ari', terms: { verb: 'move_household', object: 'a household of our own', people: ['ari'] } as never, year: 3, season: 0 }], proposer: 'ari' }, 'household move'],
    [{ responses: { cato: 'decline' } }, 'opposed thread'],
    [{ recent: [{ id: 'm', from: 'cato', kind: 'counter', text: 'no', year: 3, season: 0, revision: 2 }] }, 'opposed thread'],
    [{ revisions: [{ n: 1, by: 'bryn', terms: null, year: 3, season: 0 }, { n: 2, by: 'cato', terms: null, year: 3, season: 1 }] }, 'opposed thread'],
  ];
  for (const [fields, expected] of cases) {
    const world = quiet();
    assert.deepEqual(stakes(world, 'ari', [thread(world, 'thread:9:1', fields)]), [expected], expected);
  }
});

test('each high-stakes wake is classified, and a new seat holder’s first year', () => {
  const cases: [Partial<Wake> & Pick<Wake, 'person' | 'kind'>, string][] = [
    [{ person: 'ari', kind: 'founding' }, 'founding'],
    [{ person: 'ari', kind: 'succession', reason: 'seat-2 is empty after Bryn.' }, 'succession'],
    [{ person: 'ari', kind: 'succession', reason: 'Your strength is failing; this is your last turn. Hand over.' }, 'dying holder'],
    [{ person: 'pell', kind: 'coming_of_age', subject: 'pell' }, 'coming of age'],
    [{ person: 'tam', kind: 'partner', subject: 'lio' }, 'partner ask'],
    [{ person: 'tam', kind: 'inheritance', subject: 'ari' }, 'inheritance review'],
    [{ person: 'tam', kind: 'inheritance', subject: 'h-bryn' }, 'household split'],
    [{ person: 'ari', kind: 'shortage' }, 'crisis: shortage'],
    [{ person: 'ari', kind: 'denied' }, 'crisis: denied'],
    [{ person: 'ari', kind: 'damage', cause: 'event:3' }, 'crisis: damage'],
  ];
  for (const [wake, expected] of cases) {
    const world = quiet();
    wakeFor(world, wake);
    assert.deepEqual(stakes(world, wake.person), [expected], expected);
    assert.deepEqual(stakes(world, wake.person === 'ari' ? 'bryn' : 'ari'), [], 'only the person woken');
  }
  const owner = quiet();
  wakeFor(owner, { person: 'ari', kind: 'inheritance', subject: 'place:1' });
  assert.deepEqual(stakes(owner, 'ari'), [], 'an ownerless place to claim is routine');
  const heir = quiet();
  const seat = heir.settlement!.seats['seat-1'];
  seat.history = [{ ...seat.history[0], to: 2 }, { holder: 'tam', from: 2, to: null, reason: 'heir' }];
  seat.holder = 'tam'; heir.people!.tam.seat = 'seat-1'; heir.people!.ari.seat = null;
  assert.deepEqual(stakes(heir, 'tam'), ['new seat holder']);
  heir.settlement!.clock.year = 2 + seatFirstYears + 1;
  assert.deepEqual(stakes(heir, 'tam'), []);
});

test('hybrid sends low for high-stakes turns and none otherwise; recorded efforts above low and other settings are kept', () => {
  const run = (reasoning: SettlementSetup['reasoning']) => ({ settlement: { ...grainStoreSetup, reasoning } }) as unknown as Run;
  assert.equal(callEffort(run({ resident: 'hybrid' }), { cls: 'resident', effort: 'low', stakes: ['founding'] }), 'low');
  assert.equal(callEffort(run({ resident: 'hybrid' }), { cls: 'resident', effort: 'low', stakes: [] }), 'none');
  assert.equal(callEffort(run({ resident: 'hybrid' }), { cls: 'reply', effort: 'low', stakes: [] }), 'none', 'replies follow the resident setting');
  assert.equal(callEffort(run({ resident: 'hybrid' }), { cls: 'resident', effort: 'medium', stakes: [] }), 'medium');
  assert.equal(callEffort(run({ resident: 'hybrid' }), { cls: 'world', effort: undefined }), undefined);
  assert.equal(callEffort(run({ resident: 'none' }), { cls: 'resident', effort: 'low', stakes: ['founding'] }), 'none');
  assert.equal(callEffort(run({ resident: 'low' }), { cls: 'resident', effort: 'low', stakes: [] }), 'low');
  assert.deepEqual(defaultReasoning(grainStoreSetup), { resident: 'hybrid' });
  assert.deepEqual(defaultReasoning({ ...grainStoreSetup, reasoning: { resident: 'none', world: 'none' } }), { resident: 'none', world: 'none' });
  assert.deepEqual(parseReasoning('resident=hybrid'), { resident: 'hybrid' });
  assert.throws(() => parseReasoning('world=hybrid'), /purpose=effort/);
  assert.equal(planRuns({ seeds: ['a'], years: 5, maxDollars: 1, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: true, narrator: false, reasoning: { resident: 'hybrid' } })[0].setup.reasoning?.resident, 'hybrid');
});

async function liveRun(setup: SettlementSetup, steps = 8) {
  const log: Recorded[] = [];
  const built = buildServer({ database: ':memory:', transport: settlementTransport(undefined, { log }), fixtures: true });
  await built.provider.connect(sentinel, false, 'connect');
  assert.equal((await built.provider.test('probe')).state, 'ready');
  const run = built.simulation.create({ label: 'Hybrid', mode: 'live', seed: grainStoreSeed, variant: 'riverbank', policy: 'selective', rules: [], cap: 2000, engine: 'settlement-v1', settlement: setup } as Parameters<typeof built.simulation.create>[0]);
  let generation = 1, expected = 0;
  for (let step = 0; step < steps && !built.simulation.status(run.id).complete; step++) {
    const result = await built.simulation.step(run.id, randomUUID(), generation++, expected, false);
    assert.equal(result.blocked, false, result.reason);
    expected = result.revision;
  }
  const saved = built.store.run(run.id)!;
  const scenes = built.store.history(run.id, saved.head);
  const attempts = built.store.attemptsForRun(run.id);
  const replay = built.simulation.replay(run.id);
  await built.app.close();
  return { log, saved, scenes, attempts, replay };
}

test('new live runs default to hybrid: founding turns reason, later routine turns do not; the effort is recorded per call and replay is unaffected', async () => {
  const hybrid = await liveRun(grainStoreSetup);
  assert.equal(hybrid.saved.settlement?.reasoning?.resident, 'hybrid', 'recorded on the run');
  const residents = hybrid.log.filter(entry => entry.name === shapeName('resident_turn'));
  assert.ok(residents.some(entry => entry.effort === 'low') && residents.some(entry => entry.effort === 'none'), 'both efforts used: ' + residents.map(entry => entry.effort).join(','));
  assert.ok(hybrid.log.filter(entry => entry.name === shapeName('world_ruling')).every(entry => entry.effort === 'low'), 'world calls keep low');
  // Every founder's first turn carries the founding wake.
  const firstRound = hybrid.scenes.find(scene => scene.input?.settlement && Object.keys(scene.input.settlement.turns).length)!;
  const turns = Object.values(firstRound.input!.settlement!.turns);
  assert.ok(turns.length && turns.every(turn => turn.effort === 'low' && turn.stakes?.includes('founding')), JSON.stringify(turns.map(turn => [turn.effort, turn.stakes])));
  // The scene input and the ledger record what was sent.
  const recorded = hybrid.scenes.flatMap(scene => Object.values(scene.input?.settlement?.turns ?? {}));
  assert.deepEqual(recorded.map(turn => turn.effort).sort(), residents.map(entry => entry.effort).sort());
  assert.ok(recorded.every(turn => turn.effort === 'low' ? !!turn.stakes?.length : !turn.stakes));
  const ledger = hybrid.attempts.filter(row => String(row.binding).includes(':turn:')).map(row => String(row.effort)).sort();
  assert.deepEqual(ledger, residents.map(entry => entry.effort).sort());
  assert.equal(hybrid.replay.valid, true);
  // Effort only changes the live call: the same run at low effort computes the same scenes.
  const low = await liveRun({ ...grainStoreSetup, reasoning: { resident: 'low' } });
  assert.ok(low.log.filter(entry => entry.name === shapeName('resident_turn')).every(entry => entry.effort === 'low'));
  assert.deepEqual(low.scenes.map(scene => scene.hash), hybrid.scenes.map(scene => scene.hash));
  // The latency report counts resident calls by effort.
  const rows: AttemptRow[] = hybrid.attempts.map(row => ({ purpose: String(row.purpose), binding: String(row.binding), status: String(row.status), elapsed: 1000, ...tokenColumns(row) }));
  const efforts = residentEfforts(rows)!;
  assert.equal(efforts.calls, residents.length);
  assert.equal(efforts.counts.low + efforts.counts.none, residents.length);
  const report = readableWallClock(wallClock(rows, 2));
  assert.ok(report.some(line => /resident reasoning: .*low \d+ \(\d+%\).*none \d+ \(\d+%\)|resident reasoning: .*none \d+ \(\d+%\).*low \d+ \(\d+%\)/.test(line)), report.join('\n'));
  assert.equal(residentEfforts(rows.map(row => ({ ...row, effort: null }))), null);
});
