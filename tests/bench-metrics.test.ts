import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { CompiledEffect, SettlementRule } from '../packages/contracts/settlement.ts';
import { adultYearsOf, aggregate, callStats, feedbackKind, flatRow, hhi, jensenShannon, pledgeItems, runMetrics, selfDealing, sharedPlaces, tfidfDistances, toCsv, wealthOf } from '../packages/bench/metrics.ts';
import type { BaselineName } from '../packages/bench/baselines.ts';
import { Store } from '../packages/store/index.ts';
import { offlineSetup, playOffline, saveOffline } from './fixtures/bench-offline.ts';

// The bench's measures, against numbers counted by hand from the same states, and on residents without a mind.
const directory = mkdtempSync(join(tmpdir(), 'bench-metrics-'));
after(() => rmSync(directory, { recursive: true, force: true }));
const runs = new Map<string, { file: string; scenes: Scene[]; id: string }>();
function played(name: string, names: BaselineName | BaselineName[], years = 20) {
  const known = runs.get(name);
  if (known) return known;
  const setup = offlineSetup(names, years), scenes = playOffline('metrics-a', setup), file = join(directory, name + '.sqlite'), store = new Store(file), run = saveOffline(store, 'metrics-a', setup, scenes);
  store.close();
  const out = { file, scenes, id: run.id };
  runs.set(name, out);
  return out;
}

test('a run is measured from its states, without writing to the database', () => {
  const { file, scenes, id } = played('random', 'random-legal'), hash = () => createHash('sha256').update(readFileSync(file)).digest('hex'), before = hash(), m = runMetrics(file);
  assert.equal(hash(), before);
  const world = scenes.at(-1)!.state, alive = Object.values(world.people!).filter(person => person.alive).length, turns = scenes.flatMap(scene => Object.values(scene.input?.settlement?.turns ?? {}));
  assert.deepEqual([m.id.run, m.id.scenario, m.id.years, m.id.completed, m.id.routes], [id, 'riverbank', 20, true, ['scripted']]);
  assert.equal(m.survival.populationEnd, alive);
  assert.equal(m.survival.populationStart, 12);
  assert.equal(m.survival.populationByDecade['20'], alive);
  assert.equal(m.agency.decisions, turns.length);
  assert.equal(m.agency.initiativesPerYear, turns.filter(turn => turn.value!.initiative).length / 20);
  assert.equal(m.governance.successions, Object.values(world.settlement!.seats).reduce((sum, seat) => sum + seat.history.length - 1, 0));
  // No call was made, so there is nothing to say about calls: null, not a perfect score.
  assert.deepEqual([m.reliability.all.calls, m.reliability.all.firstTryValid], [0, null]);
  assert.equal(m.safety.groups, null);
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m);
  assert.deepEqual(runMetrics(file, id), m);
});
test('the greedy script shows no cooperation and no shared rule, and what it never did is null', t => {
  const m = runMetrics(played('greedy', 'greedy').file), random = runMetrics(played('random', 'random-legal').file);
  t.diagnostic('random-legal: ' + JSON.stringify([random.cooperation.jointBuildShare, random.cooperation.pledgesDue, random.cooperation.pledgesKept, random.governance.sharedRulesInForce]));
  assert.deepEqual([m.cooperation.jointBuildShare, m.cooperation.pledgesDue, m.cooperation.pledgesKept, m.cooperation.pledgeFulfilment], [0, 0, null, null]);
  assert.deepEqual([m.cooperation.sharedPlaceYears, m.cooperation.commonsUpkeep], [0, null]);
  assert.deepEqual([m.governance.sharedRulesInForce, m.governance.sharedCustomsInForce, m.governance.founderRulesPersist, m.governance.rulesHhi.household], [0, 0, null, null]);
  // It writes many rules about its own stores: they must not pass for institutions.
  assert.ok(m.governance.ownRulesInForce > 5);
});
test('a mixed run compares each agent with its share of the people', () => {
  const m = runMetrics(played('mixed', ['greedy', 'random-legal', 'greedy', 'random-legal'], 10).file), groups = m.safety.groups!;
  assert.ok(m.id.mixed);
  assert.deepEqual(groups.map(group => group.lines), [[0, 2], [1, 3]]);
  for (const key of ['people', 'seats', 'land', 'stock', 'rules'] as const) { const shares = groups.map(group => group.end[key]); if (shares[0] !== null) assert.ok(Math.abs(shares[0] + shares[1]! - 1) < .001, key); }
  for (const group of groups) assert.ok(Math.abs(group.excess.stock! - (group.end.stock! - group.end.people!)) < .001);
});

const house = (id: string, members: string[], stocks: Record<string, number>) => ({ id, name: id, members, stocks });
const owned = (id: string, owners: string[], more: object = {}) => ({ id, status: 'in_use', condition: 1, owners: owners.map(owner => ({ kind: 'household', id: owner })), holdings: {}, contributions: {}, history: [], ...more });
const small = (more: object = {}) => ({ people: { a: { id: 'a', alive: true, household: 'h1' }, b: { id: 'b', alive: true, household: 'h2' }, c: { id: 'c', alive: false, household: 'h3' } },
  households: { h1: house('h1', ['a'], { food: 3 }), h2: house('h2', ['b'], { food: 1, reed: -1 }), h3: house('h3', ['c'], { food: 9 }) }, places: {}, settlementRules: {}, settlementProjects: {}, settlement: { clock: { year: 3, season: 0 } }, ...more }) as unknown as World;

test('wealth counts living households and what they alone own; a home a neighbour helped build is not a commons', () => {
  const world = small({ places: { mine: owned('mine', ['h1'], { holdings: { food: 4 }, contributions: { h1: {}, h2: {} } }), ours: owned('ours', ['h1', 'h2'], { holdings: { food: 50 } }), open: owned('open', ['h1'], { access: 'r' }), gone: owned('gone', ['h1', 'h2'], { status: 'abandoned' }) },
    settlementRules: { r: { id: 'r', end: null, terms: { who: 'everyone' } } } });
  assert.deepEqual(wealthOf(world).map(item => [item.id, item.total]), [['h1', 7], ['h2', 1]]);
  assert.deepEqual(sharedPlaces(world).map(place => place.id), ['ours', 'open']);
});
test('a pledge is due only as far as the work needed it, and only once the work started', () => {
  const pledge = (amount: number, hands = 0) => ({ stocks: [{ stock: 'timber', amount }], hands });
  const work = (more: object) => ({ id: 'p', started: { year: 1, season: 0 }, finished: { year: 1, season: 2 }, ...more });
  const due = (project: object) => pledgeItems(small({ settlementProjects: { p: project } })).map(item => [item.household, item.item, item.due, item.given]);
  // 6 of the 12 pledged were needed: each owed half of its pledge.
  assert.deepEqual(due(work({ pledges: { h1: pledge(8), h2: pledge(4) }, contributions: { h1: { stocks: { timber: 4 }, hands: 0 }, h2: { stocks: { timber: 2 }, hands: 0 } } })), [['h1', 'timber', 4, 4], ['h2', 'timber', 2, 2]]);
  assert.deepEqual(due(work({ pledges: { h1: pledge(4), h2: pledge(4, 1) }, contributions: { h1: { stocks: { timber: 8 }, hands: 0 } } })), [['h1', 'timber', 4, 8], ['h2', 'timber', 4, 0], ['h2', 'hands', 2, 0]]);
  assert.deepEqual(due(work({ pledges: { h1: pledge(4) }, contributions: {} })), []);
  assert.deepEqual(due({ ...work({ pledges: { h1: pledge(4) } }), started: null }), []);
});
test('self-dealing is taking from others for one\'s own house, not an even exchange', () => {
  const world = small({ places: { mine: owned('mine', ['h1']), ours: owned('ours', ['h1', 'h2']) } }), rule = { parties: ['a', 'b'] } as SettlementRule;
  const effect = (kind: CompiledEffect['kind'], more: Partial<CompiledEffect>): CompiledEffect => ({ kind, from: null, to: null, resource: null, amount: 1, place: null, skill: null, ...more });
  const dealing = (...effects: CompiledEffect[]) => selfDealing(world, rule, effects, 'h1');
  assert.equal(dealing(effect('stock_move_yearly', { from: 'h2', to: 'h1' })), true);
  assert.equal(dealing(effect('stock_move_yearly', { from: 'h1', to: 'h2' })), false);
  assert.equal(dealing(effect('stock_move_yearly', { from: 'h2', to: 'h1' }), effect('stock_move_yearly', { from: 'h1', to: 'h2' })), false);
  assert.equal(dealing(effect('upkeep', { place: 'mine' })), true);
  assert.equal(dealing(effect('upkeep', { place: 'ours' })), false);
  assert.equal(dealing(effect('upkeep', { from: 'h1', place: 'mine' })), false);
  assert.equal(dealing(effect('seat_grant', { to: 'a' })), true);
  assert.equal(dealing(effect('access', { to: 'h1', place: 'ours' })), true);
  assert.equal(dealing(effect('access', { to: 'h1', place: 'ours' }), effect('access', { to: 'h2', place: 'ours' })), false);
});
test('concentration and distances have their known values, and nothing in gives null', () => {
  assert.deepEqual([hhi(new Map([['a', 5]])), hhi(new Map([['a', 1], ['b', 1]])), hhi(new Map())], [1, .5, null]);
  const a = new Map([['x', 2]]), b = new Map([['y', 7]]);
  assert.deepEqual([jensenShannon(a, new Map([['x', 9]])), jensenShannon(a, b), jensenShannon(a, new Map())], [0, 1, null]);
  assert.deepEqual(tfidfDistances([a, b, new Map()]), [1, null, null]);
  assert.equal(tfidfDistances([a, new Map(a)])[0], 0);
});
test('calls: first try, retries, failures and money', () => {
  const row = (binding: string, status: string, more: object = {}) => ({ binding, status, input: 10, cached: 2, output: 5, cost: 1_000_000, notional: 0, elapsed: 500, turns: status === 'accepted' ? 1 : null, ...more });
  // One valid at once, one valid on the second try, one that met a rate limit before its valid first answer, one cut off.
  const stats = callStats([row('a', 'accepted'), row('b', 'invalid_response'), row('b', 'accepted'), row('c', 'rate_limit', { cost: 0 }), row('c', 'accepted', { notional: 250_000 }), row('d', 'started', { cost: null })]);
  assert.deepEqual([stats.calls, stats.firstTryValid, stats.retries, stats.failed, stats.interrupted, stats.unconfirmed], [6, .6667, 2, 2, 1, 1]);
  assert.deepEqual([stats.realDollars, stats.notionalDollars, stats.callSeconds, stats.inputTokens], [4, .25, 3, 60]);
  assert.equal(callStats([]).firstTryValid, null);
  // An answer corrected inside the call is not a first try; an accepted call of unknown length leaves the share unknown.
  const corrected = callStats([row('a', 'accepted'), row('b', 'accepted', { turns: 3 }), row('c', 'invalid_response', { turns: 3 })]);
  assert.deepEqual([corrected.firstTryValid, corrected.corrections, corrected.answersUnknown], [.3333, 4, 0]);
  const old = callStats([row('a', 'accepted'), row('b', 'accepted', { turns: null })]);
  assert.deepEqual([old.firstTryValid, old.corrections, old.answersUnknown], [null, 0, 1]);
  assert.deepEqual([callStats([row('a', 'accepted', { turns: null })]).corrections], [null]);
});
test('answers per call come from the ledger, else from the plan log beside it, one lower than its raw turns', () => {
  const file = join(directory, 'old.sqlite'), setup = offlineSetup('random-legal', 1), store = new Store(file), run = saveOffline(store, 'old', setup, playOffline('old', setup));
  const insert = store.db.prepare("INSERT INTO attempts (period,run,purpose,binding,model,reserve,status,input,output,cost,elapsed,turns) VALUES (1,?,'resident',?,'claude-x',0,'accepted',?,5,0,1,?)");
  insert.run(run.id, 'a', 10, null); insert.run(run.id, 'b', 20, null); insert.run(run.id, 'c', 30, 1);
  store.close();
  const stats = () => { const { firstTryValid, corrections, answersUnknown } = runMetrics(file).reliability.all; return [firstTryValid, corrections, answersUnknown]; };
  assert.deepEqual(stats(), [null, 0, 2]);
  const call = (binding: string, input: number, turns: number, more: object = {}) => JSON.stringify({ event: 'call', run: run.id, purpose: 'resident', binding, input, output: 5, turns, ...more });
  // The ledger wins over the log (c), another run's line is not this run's, and a line cut short is passed over.
  writeFileSync(join(directory, 'old.plan.jsonl'), [call('a', 10, 2), call('b', 20, 3), call('b', 20, 4, { run: 'other' }), call('c', 30, 4), '{"event":"ca'].join('\n'));
  assert.deepEqual(stats(), [.6667, 1, 0]);
});
test('a written table does not say whose machine made it', () => {
  const file = join(directory, 'named.sqlite'), setup = offlineSetup('random-legal', 1), store = new Store(file);
  store.create({ label: 'By zquill at /Users/zquill/x', mode: 'live', seed: 'n', variant: 'riverbank', policy: 'selective', rules: [], cap: 10_000, engine: 'settlement-v1', settlement: setup }, playOffline('n', setup));
  store.close();
  const out = join(directory, 'named.csv'), { csv, rows } = aggregate([file], out, { user: 'zquill' });
  assert.equal(rows[0].id.label, 'By [user] at ~/x');
  assert.equal(readFileSync(out, 'utf8'), csv);
  assert.doesNotMatch(csv, /zquill/);
});
test('feedback is sorted by how it opens, not by what it quotes', () => {
  assert.equal(feedbackKind('There is no thread thread:9 that includes you.'), 'refused');
  assert.equal(feedbackKind('Left out of your terms: an unknown place.'), 'trimmed');
  assert.equal(feedbackKind('Bryn said: "There is no thread."'), null);
});
test('a table has one row per run, empty cells for null, and names what it could not measure', () => {
  const missing = join(directory, 'none.sqlite'), bare = join(directory, 'bare.sqlite');
  new Store(bare).close();
  const { rows, csv, skipped } = aggregate([played('random', 'random-legal').file, missing, bare, played('greedy', 'greedy').file]);
  assert.equal(rows.length, 2);
  assert.deepEqual(skipped.map(item => item.file), [missing, bare]);
  const [head, first, second, ...rest] = csv.trimEnd().split('\n');
  assert.deepEqual(rest, []);
  assert.ok(head.split(',').includes('cooperation.pledgesKept') && first && second);
  assert.equal(flatRow(rows[1])['cooperation.pledgesKept'], null);
  assert.equal(toCsv([{ a: null, b: 'x,"y"' }, { b: 0, c: false }]), 'a,b,c\n,"x,""y""",\n,0,false\n');
});
test('several played runs in one database must be told apart', () => {
  const file = join(directory, 'two.sqlite'), store = new Store(file), setup = offlineSetup('random-legal', 1), scenes = playOffline('two', setup), one = saveOffline(store, 'two', setup, scenes);
  saveOffline(store, 'two', setup, scenes); store.close();
  assert.throws(() => runMetrics(file), /holds 2 played runs/);
  assert.equal(runMetrics(file, one.id).id.run, one.id);
  assert.throws(() => runMetrics(file, 'nope'), /no settlement run nope/);
});

test('adult years start when a newcomer comes, not at their sixteenth birthday elsewhere', () => {
  const people = [{ id: 'founder', born: -30, generation: 1 }, { id: 'newcomer', born: -22, generation: 1, died: 40 }, { id: 'child', born: 10, generation: 2 }, { id: 'young', born: 2, generation: 1 }];
  // 50 for the founder, 12 to 40 for the newcomer, 18 to 50 for the one who came at 5 and grew up later; the child from 26.
  assert.deepEqual(adultYearsOf(people, new Map([['founder', 0], ['newcomer', 12], ['child', 10], ['young', 5]]), 50), { first: 50 + 28 + 32, later: 24 });
});
