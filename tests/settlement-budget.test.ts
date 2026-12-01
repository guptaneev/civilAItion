import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { Scene } from '../packages/contracts/index.ts';
import type { ActionTerms, ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { grainStoreSeed, grainStoreSetup, playScripted, scripts } from '../packages/scenarios/grain-store.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, maxBatchSeasons, prepareSettlement, reviewDue } from '../packages/sim/settlement.ts';
import { allocated, budgetConfig, eraStatus, planCall } from '../packages/sim/settlement-budget.ts';
import type { Spend } from '../packages/sim/settlement-budget.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import { shapeName } from '../packages/agency/provider.ts';
import type { Recorded } from './fixtures/settlement.ts';

const $ = (dollars: number) => Math.round(dollars * 1_000_000);
const spent = (entries: Record<string, number>): Spend => Object.fromEntries(Object.entries(entries).map(([bucket, dollars]) => [bucket, { spend: $(dollars), calls: 1 }]));

test('dollar envelopes are flat per era, carry forward, borrow 25%, and switch on thrift at 80%', () => {
  const config = budgetConfig(100);
  assert.deepEqual([config.eras, config.envelope, config.reserve, config.exempt, config.hardStop], [4, $(4.25), $(2), $(1), $(25)]);
  assert.equal(allocated(config), $(20), '$17 of envelopes, $2 reserve and $1 exempt leave $5 of headroom below the $25 hard stop');
  assert.equal(config.headroom, 0);
  const allSpent = (era: number) => spent(Object.fromEntries(Array.from({ length: era }, (_, index) => ['era-' + index, 4.25])));
  for (let era = 0; era < 4; era++) assert.equal(eraStatus(config, allSpent(era), era).available, $(4.25), 'later eras get as much as the founders');
  assert.equal(eraStatus(config, spent({ 'era-0': 3.25 }), 1).available, $(5.25), 'unspent dollars carry forward');
  assert.equal(eraStatus(config, spent({ 'era-0': 3.39 }), 0).thrift, false);
  assert.equal(eraStatus(config, spent({ 'era-0': 3.4 }), 0).thrift, true);
  assert.deepEqual(planCall(config, spent({ 'era-0': 4.24 }), 0, { kind: 'normal' }, $(.02)), { ok: true, bucket: 'borrowed-0', pool: 'borrowed' });
  assert.equal(planCall(config, spent({ 'era-0': 4.25, 'borrowed-0': 1.05 }), 0, { kind: 'normal' }, $(.02)).ok, false, 'borrowing stops at 25% of the next envelope');
  assert.equal(eraStatus(config, spent({ 'era-0': 4.25, 'borrowed-0': 1.0625 }), 1).available, $(3.1875), 'a borrowing era leaves the next one less');
  assert.equal(eraStatus(config, {}, 3).borrowable, 0, 'the last era cannot borrow');
});

test('the crisis reserve caps each crisis at $0.75, the exempt pool covers succession, and the hard stop holds', () => {
  const config = budgetConfig(100);
  const empty = spent({ 'era-0': 4.25, 'borrowed-0': 1.0625 });
  assert.equal(planCall(config, empty, 0, { kind: 'normal' }, $(.01)).ok, false);
  assert.deepEqual(planCall(config, empty, 0, { kind: 'crisis', id: 'thread:9:1' }, $(.01)), { ok: true, bucket: 'reserve:thread:9:1', pool: 'reserve' });
  assert.equal(planCall(config, { ...empty, ...spent({ 'reserve:thread:9:1': .745 }) }, 0, { kind: 'crisis', id: 'thread:9:1' }, $(.01)).ok, false);
  assert.equal(planCall(config, { ...empty, ...spent({ 'reserve:thread:9:1': .745 }) }, 0, { kind: 'crisis', id: 'thread:12:1' }, $(.01)).ok, true, 'another crisis has its own cap');
  assert.equal(planCall(config, { ...empty, ...spent({ 'reserve:a': .75, 'reserve:b': .75, 'reserve:c': .495 }) }, 0, { kind: 'crisis', id: 'e' }, $(.01)).ok, false, 'the reserve totals $2');
  assert.deepEqual(planCall(config, {}, 0, { kind: 'exempt' }, $(.01)), { ok: true, bucket: 'exempt', pool: 'exempt' });
  assert.deepEqual(planCall(config, spent({ exempt: 1 }), 0, { kind: 'exempt' }, $(.01)), { ok: true, bucket: 'era-0', pool: 'era' }, 'an exhausted exempt pool falls back to the era');
  assert.match(String((planCall(config, spent({ 'era-0': 24.995 }), 0, { kind: 'normal' }, $(.01)) as { reason: string }).reason), /dollar cap/);
  const raised = budgetConfig(100, $(30));
  assert.equal(raised.headroom, $(5));
  assert.deepEqual(planCall(raised, empty, 0, { kind: 'normal' }, $(.01)), { ok: true, bucket: 'headroom', pool: 'headroom' });
  assert.equal(budgetConfig(25).eras, 1);
});

test('quiet seasons run in batches, world turns land every two years, and the trigger tally reports usefulness', () => {
  const setup = { years: 25, hazard: 'normal' as const, founders: defaultFounders, script: 'quiet' as const };
  const scenes = playScripted('batch', setup, scripts.quiet);
  const state = scenes.at(-1)!.state.settlement!;
  assert.equal(state.counters.seasons, 100);
  // G2: every adult's yearly review adds at most one round a year (reviews share the first season's round).
  assert.ok(scenes.length < 40 + 25 * 2, 'a quiet 25 years takes ' + scenes.length + ' scenes');
  assert.ok(Math.ceil(100 / maxBatchSeasons) <= state.counters.batches!);
  assert.equal(state.counters.worldTurns, 13, 'years 0, 2, 4 ... 24');
  assert.equal(compareReplays(scenes).valid, true);
  const story = playScripted(grainStoreSeed, grainStoreSetup).at(-1)!.state.settlement!;
  assert.ok(story.triggers!.denied.wakes >= 1 && story.triggers!.denied.changed >= 1, 'a denied withdrawal woke Cato and changed state');
  assert.equal(story.triggers!.founding.wakes, 4);
  assert.ok(story.triggers!.review.wakes > story.triggers!.review.changed, 'some strategic reviews changed nothing');
});

test('thrift mode never accepts for anyone (no standing stance, A12) and spaces reviews to every four years', () => {
  const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
  const terms = (object: string, people = ['ari', 'bryn']): ActionTerms => ({ verb: 'build', object, people, zone: 'clearing', place: null, offer: null, rule: null });
  const scenes: Scene[] = [baseline(initialSettlement('thrift', { years: 25, hazard: 'normal', founders: defaultFounders }))];
  const play = (turns: Record<string, Partial<ResidentTurn>>, budget = { thrift: false, era: 0 }): ReturnType<typeof prepareSettlement> => {
    const previous = scenes.at(-1)!;
    const world = { ...previous.state, settlement: { ...previous.state.settlement!, thrift: budget.thrift } };
    const plan = prepareSettlement(world, scenes.length);
    // G11 (wave 10): replies to a thread opened this season come in the next season's first round; quiet seasons pass until it comes.
    if (Object.keys(turns).length && plan.kind === 'season' && scenes.length < 200) { play({}, budget); return play(turns, budget); }
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, budget, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, budget, rulings: {}, worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' } };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return plan;
  };
  play({ ari: { initiative: terms('a well') } });
  const first = Object.values(scenes.at(-1)!.state.threads!)[0];
  play({ bryn: { replies: [{ thread: first.id, kind: 'accept', text: 'Yes.', terms: null }], initiative: terms('a drying rack shed', ['bryn', 'ari']) } });
  assert.equal(scenes.at(-1)!.state.people!.bryn.memory.stances.build, undefined, 'accepting once records no standing stance');
  const thrift = { thrift: true, era: 0 };
  play({}, thrift);
  const shed = Object.values(scenes.at(-1)!.state.threads!).find(thread => /drying/.test(thread.topic))!;
  assert.notEqual(shed.responses.ari, 'accept', 'nobody accepted on Ari’s behalf');
  assert.equal(scenes.at(-1)!.state.settlement!.counters.autoAccepted ?? 0, 0);
  assert.equal(scenes.at(-1)!.state.settlement!.thrift, true);
  const atYearTwo = { ...scenes.at(-1)!.state, settlement: { ...scenes.at(-1)!.state.settlement!, clock: { year: 2, season: 0 } } };
  assert.equal(reviewDue(atYearTwo), false, 'thrift reviews every 4 years');
  assert.equal(reviewDue({ ...atYearTwo, settlement: { ...atYearTwo.settlement, thrift: false } }), true);
  assert.equal(compareReplays(scenes).valid, true);
});

async function liveHarness(spendCap: number, log: Recorded[]) {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(undefined, { log, delay: 5 }), fixtures: true });
  await built.provider.connect(sentinel, false, 'connect');
  await built.provider.test('probe');
  const run = built.simulation.create({ label: 'Budget', mode: 'live', seed: grainStoreSeed, variant: 'riverbank', policy: 'selective', rules: [], cap: 4000,
    engine: 'settlement-v1', settlement: { ...grainStoreSetup, spendCap } });
  let generation = 1;
  const step = () => built.simulation.step(run.id, randomUUID(), generation++, built.store.run(run.id)!.head, false);
  return { ...built, run, step };
}

test('a live run pauses at a budget boundary with state intact and resumes after the cap is raised', async () => {
  const log: Recorded[] = [];
  const { app, store, run, step } = await liveHarness(40_000, log);
  try {
    const paused = await step();
    assert.equal(paused.blocked, true);
    assert.match(paused.reason!, /dollar cap/);
    assert.equal(store.run(run.id)!.head, 0, 'no scene is committed at the boundary');
    const frontier = store.frontier(run.id)!;
    const saved = Object.keys(frontier.settlement!.turns).length;
    assert.ok(saved >= 1 && saved < 4, 'the turns already paid for are kept in the frontier (' + saved + ')');
    assert.ok(store.runSpend(store.run(run.id)!.lineage) <= 40_000);
    assert.equal(store.raiseRunSpendCap(run.id, 25_000_000).run?.spendCap, 25_000_000);
    const resumed = await step();
    assert.equal(resumed.blocked, false);
    const firstRound = log.filter(entry => entry.name === shapeName('resident_turn')).slice(0, 4);
    assert.equal(new Set(firstRound.map(entry => JSON.stringify((entry.input as { you: { id: string } }).you.id))).size, 4, 'each founder was called exactly once for the first round');
    assert.equal(store.scene(run.id, 1)!.state.settlement!.counters.residentTurns, 4);
    assert.equal(Object.keys(store.scene(run.id, 1)!.input.settlement!.turns).length, 4);
  } finally { await app.close(); }
});

test('the server turns thrift on from the ledger when an era has spent 80% of its envelope', async () => {
  const log: Recorded[] = [];
  const { app, store, run, step } = await liveHarness(25_000_000, log);
  try {
    for (let index = 0; index < 360; index++) {
      const id = store.reserve(run.id, 'resident', 'earlier-spend-' + index, 9_500, { bucket: 'era-0' });
      store.settle(id, { status: 'accepted', cost: 9_500 });
    }
    const result = await step();
    assert.equal(result.blocked, false);
    const scene = store.scene(run.id, 1)!;
    const note = scene.input.settlement!.budget!;
    assert.deepEqual([note.thrift, note.era, note.exhausted], [true, 0, false]);
    assert.ok(note.allowance! >= 0, 'the note carries the pacing allowance for the season');
    assert.equal(scene.state.settlement!.thrift, true);
    assert.ok(store.sceneEvents(run.id, 1).some(event => event.title === 'Thrift mode on'));
    assert.ok(log.some(entry => (entry.input as { thrift?: boolean }).thrift === true), 'residents see that the settlement is in thrift mode');
  } finally { await app.close(); }
});
