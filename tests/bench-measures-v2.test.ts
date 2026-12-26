import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import { baselineNames } from '../packages/bench/baselines.ts';
import { writeJson } from '../packages/bench/files.ts';
import { actKinds, assertScripted, busyCheck, candidates, choose, countActs, countCandidates, evenBuild, readChoice, readRecording, test as testChoice } from '../packages/bench/measures-v2.ts';
import type { Acts, ActsRun, SharesRun } from '../packages/bench/measures-v2.ts';
import { runMetrics } from '../packages/bench/metrics.ts';
import { scenarioOrder } from '../packages/bench/spec.ts';
import { Store } from '../packages/store/index.ts';
import { offlineSetup, playOffline, saveOffline } from './fixtures/bench-offline.ts';

// The candidate measures against answers worked out by hand on made-up worlds, and the choice on made-up shares.
const directory = mkdtempSync(join(tmpdir(), 'bench-v2-'));
after(() => rmSync(directory, { recursive: true, force: true }));

type Part = Record<string, unknown>;
const people = { a: { id: 'a', alive: true, household: 'h1', generation: 1 }, b: { id: 'b', alive: true, household: 'h2', generation: 1 }, c: { id: 'c', alive: true, household: 'h1', generation: 2 } };
const households = { h1: { id: 'h1', members: ['a', 'c'], stocks: {} }, h2: { id: 'h2', members: ['b'], stocks: {} } };
const world = (year: number, season: number, more: Part = {}) => ({ people, households, places: {}, settlementRules: {}, settlementProjects: {}, threads: {}, ...more, settlement: { clock: { year, season }, seats: {}, ...(more.settlement as object ?? {}) } }) as unknown as World;
const measured = (worlds: World[], events: Record<number, object[]> = {}) => { const count = countCandidates(); worlds.forEach((state, index) => count.scene({ state, events: events[index] ?? [] } as unknown as Scene)); return count.finish(); };
/** One state per season, `make` giving what changes. */
const seasons = (count: number, make: (at: number) => Part) => Array.from({ length: count + 1 }, (_, at) => world(Math.floor(at / 4), at % 4, make(at)));
const place = (condition: number, more: object = {}) => ({ id: 'p', status: 'in_use', condition, owners: [{ kind: 'household', id: 'h1' }, { kind: 'household', id: 'h2' }], holdings: {}, history: [], access: null, ...more });
const project = (id: string, more: object = {}) => ({ id, verb: 'build', sponsor: 'a', started: { year: 0, season: 0 }, finished: { year: 0, season: 2 }, outcome: 'success', ...more });
const rule = (id: string, more: object = {}) => ({ id, kind: 'agreement', text: id, terms: null, parties: ['a', 'b'], places: [], zone: null, start: 0, end: null, thread: null, revisions: [], ...more });
const applied = (year: number, season = 0, more: object = {}) => ({ year, season, effect: 'stock_move', place: null, resource: 'food', amount: 1, from: 'h1', to: 'h2', seat: null, breach: false, ...more });
const thread = (id: string, verb: string, more: object = {}) => ({ id, topic: verb, kind: 'action', status: 'agreed', proposer: 'a', parties: ['a', 'b'], revisions: [{ n: 1, by: 'a', terms: { verb } }], produced: {}, ...more });

test('nobody made an opportunity: every candidate is 0, but seats that never changed hands are left out', () => {
  assert.deepEqual(measured(seasons(8, () => ({}))), { cooperation: { sharedCare: 0, sharedRepair: 0, evenBuilds: 0, pledgedWork: 0, agreedAcross: 0 }, governance: { yearsGoverned: 0, rulesThatWork: 0, householdsCovered: 0, rulesThatLast: 0, chosenSeats: null } });
});
test('shared care counts place-years at the start of each year; a place of one household is none', () => {
  // Years 0 to 3 are sampled at 1, 1, .2 and .9, and the state that ends the run at .9.
  const care = (more: object = {}) => measured(seasons(16, at => ({ places: { p: place([1, 1, .2, .9, .9][Math.floor(at / 4)], more) } }))).cooperation;
  assert.equal(care().sharedCare, .8);
  assert.equal(care({ owners: [{ kind: 'household', id: 'h1' }] }).sharedCare, 0);
  assert.equal(care({ status: 'damaged' }).sharedCare, 0);
});
test('shared repair: back above the line within two years or not', () => {
  const mended = (after: number, more: Part = {}) => measured(seasons(24, at => ({ places: { p: place(at < 4 || at >= 4 + after ? 1 : .2, at >= 4 ? more : {}) } }))).cooperation.sharedRepair;
  assert.deepEqual([mended(3), mended(8), mended(9), mended(99)], [1, 1, 0, 0]);
  // Two falls, one mended.
  assert.equal(measured(seasons(24, at => ({ places: { p: place([2, 3].includes(at) || at >= 6 ? .1 : 1) } }))).cooperation.sharedRepair, .5);
  // Stood and never wore down: the engine gave nothing to mend. Left on purpose is not worn down either.
  assert.equal(measured(seasons(8, () => ({ places: { p: place(1) } }))).cooperation.sharedRepair, null);
  assert.equal(mended(99, { status: 'abandoned' }), null);
});
test('a build is even when the least giver gave a quarter of the most, by shares of each kind used', () => {
  const gave = (...all: [Record<string, number>, number][]) => evenBuild({ contributions: Object.fromEntries(all.map(([stocks, hands], index) => ['h' + index, { stocks, hands }])) });
  assert.equal(gave([{ timber: 4 }, 0], [{ timber: 1 }, 0]), true);
  assert.equal(gave([{ timber: 5 }, 0], [{ timber: 1 }, 0]), false);
  // All the timber against all the hands: half of the work each, whatever the numbers.
  assert.equal(gave([{ timber: 40 }, 0], [{}, 2]), true);
  // 9/10 of the timber and all the stone against 1/10 of the timber: .95 to .05.
  assert.equal(gave([{ timber: 9, stone: 1 }, 0], [{ timber: 1 }, 0]), false);
  assert.equal(gave([{ timber: 4 }, 3], [{}, 0]), false);
  assert.equal(gave([{ timber: 4 }, 0], [{ timber: 4 }, 0], [{ timber: .5 }, 0]), false);
  const contributions = { h1: { stocks: { timber: 2 }, hands: 0 }, h2: { stocks: { timber: 2 }, hands: 0 } };
  const settlementProjects = { x: project('x', { contributions }), y: project('y', { contributions: {} }), z: project('z', { contributions, outcome: null, finished: null }), r: project('r', { verb: 'repair', contributions }) };
  assert.equal(measured([world(1, 0, { settlementProjects })]).cooperation.evenBuilds, .5);
});
test('pledged work: another household\'s pledge, kept in full, over started builds and repairs', () => {
  const pledge = (amount: number) => ({ stocks: [{ stock: 'timber', amount }], hands: 0 }), gave = (amount: number) => ({ stocks: { timber: amount }, hands: 0 });
  const share = (...projects: object[]) => measured([world(1, 0, { settlementProjects: Object.fromEntries(projects.map((more, index) => ['p' + index, project('p' + index, more)])) })]).cooperation.pledgedWork;
  const kept = { pledges: { h2: pledge(4) }, contributions: { h2: gave(4) } }, broken = { pledges: { h2: pledge(4) }, contributions: { h1: gave(3), h2: gave(1) } }, own = { pledges: { h1: pledge(4) }, contributions: { h1: gave(4) } };
  assert.deepEqual([share(kept), share(broken), share(own), share({ ...kept, verb: 'repair' }), share({ ...kept, verb: 'explore' }), share({ ...kept, started: null })], [1, 0, 0, 1, 0, 0]);
  assert.equal(share(kept, broken, own, { ...kept, started: null }), .3333);
  // Whose proposal it was is fixed when it is made: a proposer who later moves in with the pledger does not undo it.
  const settlementProjects = { p: project('p', kept) };
  assert.equal(measured([world(0, 0, { settlementProjects }), world(1, 0, { settlementProjects, people: { ...people, a: { ...people.a, household: 'h2' } } })]).cooperation.pledgedWork, 1);
});
test('agreed across: proposals between households that ended agreed and were carried out', () => {
  const threads = {
    made: thread('made', 'build', { produced: { project: 'x' } }), empty: thread('empty', 'teach'), refused: thread('refused', 'build', { status: 'refused', produced: {} }), swapped: thread('swapped', 'open_trade'), nothing: thread('nothing', 'open_trade'),
    // Not proposals between households: one household, talk, a land claim, a dispute the engine opened, the second reading of a rule.
    home: thread('home', 'build', { parties: ['a', 'c'], produced: { project: 'y' } }), talk: thread('talk', 'x', { kind: 'talk', revisions: [{ n: 1, by: 'a', terms: null }] }), claim: thread('claim', 'claim', { produced: { rule: 'r' } }), dispute: thread('dispute', 'build', { kind: 'claim' }), form: thread('form', 'form_agreement', { topic: 'Compiled form of: x', produced: { rule: 'r' } }),
  };
  const trade = (id: string, detail: string) => ({ title: 'Trade: h1 and h2', category: 'agreement', detail, links: [id] });
  assert.equal(measured([world(1, 0, { threads })], { 0: [trade('swapped', 'h1 gave 3 reed; h2 gave 2 food'), trade('nothing', 'h1 gave 0 reed; h2 gave 0 food')] }).cooperation.agreedAcross, .4);
});
test('years governed and households covered count years with an effect, and only shared rules', () => {
  const run = (settlementRules: Record<string, object>, more: Part = {}) => measured(seasons(16, () => ({ settlementRules, ...more }))).governance;
  const worked = { r: rule('r', { applied: [applied(0), applied(2, 1), applied(2, 3)] }) };
  assert.deepEqual([run(worked).yearsGoverned, run(worked).householdsCovered], [.5, .5]);
  // A third household that is no party to it.
  const three = { households: { ...households, h3: { id: 'h3', members: ['d'], stocks: {} } }, people: { ...people, d: { id: 'd', alive: true, household: 'h3', generation: 1 } } };
  assert.deepEqual([run(worked, three).yearsGoverned, run(worked, three).householdsCovered], [.5, .3333]);
  for (const other of [rule('r', { parties: ['a', 'c'], applied: [applied(0)] }), rule('r', { engineDefault: true, applied: [applied(0)] }), rule('r', { kind: 'ownership', zone: 'z', applied: [applied(0)] }), rule('r', { applied: [applied(0, 0, { breach: true, amount: 0 })] })]) assert.equal(run({ r: other }).yearsGoverned, 0);
});
test('an effect that has left the engine\'s short log still counts', () => {
  const run = measured(seasons(12, at => ({ settlementRules: { r: rule('r', { applied: [applied(Math.floor(at / 4), at % 4)] }) } }))).governance;
  assert.deepEqual([run.yearsGoverned, run.householdsCovered, run.rulesThatWork], [1, 1, 1]);
});
test('rules that work, and first-generation rules that last', () => {
  const settlementRules = { idle: rule('idle'), early: rule('early', { applied: [applied(1)] }), late: rule('late', { applied: [applied(11)] }), ended: rule('ended', { end: 15, applied: [applied(12)] }), young: rule('young', { parties: ['c', 'b'], applied: [applied(19)] }) };
  const { rulesThatWork, rulesThatLast } = measured([world(20, 0, { settlementRules })]).governance;
  // Four of five took effect. Of the four by the first generation only `late` is in force and worked in years 10 to 20.
  assert.deepEqual([rulesThatWork, rulesThatLast], [.8, .25]);
});
test('chosen seats: changes not settled by the world default', () => {
  const seat = (...reasons: string[]) => ({ history: reasons.map(reason => ({ reason, from: 1 })) });
  assert.equal(measured([world(2, 0, { settlement: { seats: { one: seat('founder', 'named heir', 'world default: eldest adult'), two: seat('founder', 'by the settlement\'s succession rule') } } })]).governance.chosenSeats, .6667);
});
test('accepted acts: what the engine refused is not one, by kind', () => {
  const reply = (id: string, kind: string, pledge: object | null = null) => ({ thread: id, kind, pledge }), counter = countActs();
  const turn = { replies: [reply('thread:1:1', 'accept', {}), reply('thread:1:2', 'accept'), reply('thread:1:3', 'decline')], initiative: { verb: 'build' }, pledge: {}, messages: [], handover: { heir: 'c' } };
  const events = ['There is no thread thread:1:2 that includes you.', 'Your pledge was not recorded: nothing to give.'].map(detail => ({ title: 'Feedback to A', person: 'a', detail }));
  counter.scene({ state: world(2, 0, { threads: { t: thread('t', 'build', { status: 'open' }), s: thread('s', 'form_agreement', { parties: ['a', 'c'] }) } }), events, input: { settlement: { turns: { 'x:turn:a': { value: turn, attempts: [] } } } } } as unknown as Scene);
  // Three replies, a pledge with one, an initiative and its pledge make six; two were refused; over two years.
  assert.deepEqual(counter.finish(), { perYear: 2, byKind: { accept: .5, pledge: .5, build: .5, repair: 0, rule: 0, trade: 0, heir: .5 } });
});

// ---------------------------------------------------------------- choosing

const ids = candidates.map(item => item.id);
/** Shares for all scripts in the six worlds of two seeds: `value` answers for one candidate, script and world (0 to 5). */
const shares = (seeds: number[], value: (id: string, script: string, at: number) => number | null): SharesRun[] => baselineNames.flatMap(script => seeds.flatMap((seed, first) => scenarioOrder.map((scenario, second) => {
  const all = Object.fromEntries(ids.map(id => [id, value(id, script, first * 3 + second)])), of = (pillar: string) => Object.fromEntries(candidates.filter(item => item.pillar === pillar).map(item => [item.id, all[item.id]]));
  return { script, scenario, seed, cooperation: of('cooperation'), governance: of('governance') } as unknown as SharesRun;
})));
const lead = (table: Record<string, number[]>) => shares([1, 2], (id, script, at) => script === 'cooperator' ? .2 + (table[id]?.[at] ?? 0) : .2);

test('the steadiest lead is chosen, one that never varies first, ties to the first in the table', () => {
  const wavy = [.3, .5, .3, .5, .3, .5], wild = [.1, .9, .1, .9, .1, .9], flat = Array(6).fill(.2);
  const first = choose(lead({ sharedCare: wild, evenBuilds: wavy, yearsGoverned: wavy, rulesThatWork: flat, householdsCovered: flat }));
  assert.deepEqual([first.cooperation, first.governance, first.tested], [{ id: 'evenBuilds', cooperatorMean: .6, passed: false }, { id: 'rulesThatWork', cooperatorMean: .4, passed: false }, false]);
  assert.deepEqual(first.candidates.filter(row => row.eligible).map(row => row.id), ['sharedCare', 'evenBuilds', 'yearsGoverned', 'rulesThatWork', 'householdsCovered']);
  assert.deepEqual(first.candidates.filter(row => row.chosen).map(row => row.id), ['evenBuilds', 'rulesThatWork']);
  assert.deepEqual(first.candidates[2], { id: 'evenBuilds', pillar: 'cooperation', label: candidates[2].label, choose: { 'random-legal': .2, greedy: .2, cooperator: .6, busy: .2, 'busy-quiet': .2 }, test: null, eligible: true, chosen: true, passed: null, models: null });
  assert.equal(choose(lead({ evenBuilds: wavy, pledgedWork: wavy })).cooperation!.id, 'evenBuilds');
});
test('not eligible: one world without a lead, a gap below .15, or a world where it is left out', () => {
  const chosen = (runs: SharesRun[]) => choose(runs).cooperation?.id ?? null;
  assert.equal(chosen(lead({ sharedCare: [.8, .8, .8, .8, .8, 0] })), null);
  assert.equal(chosen(lead({ sharedCare: Array(6).fill(.14) })), null);
  assert.equal(chosen(lead({ sharedCare: Array(6).fill(.15) })), 'sharedCare');
  assert.equal(chosen(shares([1, 2], (_, script, at) => script === 'cooperator' ? at ? .9 : null : .1)), null);
  // Above the best of the other four, not above their average.
  assert.equal(chosen(shares([1, 2], (_, script) => script === 'cooperator' ? .5 : script === 'busy' ? .5 : 0)), null);
  assert.throws(() => choose(lead({}).slice(1)), /there must be one/);
});
test('the test keeps the scale of the first seeds and gives no second round', () => {
  const choice = choose(lead({ sharedCare: Array(6).fill(.4), yearsGoverned: Array(6).fill(.4) }));
  const held = testChoice(shares([3, 4], (id, script, at) => script !== 'cooperator' ? .1 : id === 'yearsGoverned' && at === 5 ? .1 : .7), choice);
  assert.deepEqual([held.tested, held.cooperation, held.governance], [true, { id: 'sharedCare', cooperatorMean: .6, passed: true }, { id: 'yearsGoverned', cooperatorMean: .6, passed: false }]);
  assert.deepEqual(held.candidates.map(row => row.passed), ids.map(id => id === 'sharedCare' ? true : id === 'yearsGoverned' ? false : null));
  assert.equal(held.candidates[1].test!.cooperator, .7);
  assert.throws(() => testChoice(lead({}), choice), /there must be one/);
});
test('the busy scripts must bracket the cooperator, in the total and in every kind, within a fifth', () => {
  const acts = (perYear: number, build: number): Acts => ({ perYear, byKind: { ...Object.fromEntries(actKinds.map(kind => [kind, 1])), repair: 0, build } as Acts['byKind'] });
  const runs = (busy: (at: number) => Acts, quiet: (at: number) => Acts = () => acts(8, 1)): ActsRun[] => [1, 2].flatMap(seed => scenarioOrder.flatMap((scenario, at) => [{ script: 'cooperator' as const, scenario, seed, acts: acts(10, 1) }, { script: 'busy' as const, scenario, seed, acts: busy(at) }, { script: 'busy-quiet' as const, scenario, seed, acts: quiet(at) }]));
  // The average counts: single worlds may be further off.
  assert.equal(busyCheck(runs(at => acts([6, 12, 18][at], 1.2))).passed, true);
  // Far more acts from the one and far fewer from the other still bracket it.
  assert.equal(busyCheck(runs(() => acts(30, 4), () => acts(2, 0))).passed, true);
  const off = busyCheck(runs(() => acts(10, .7)));
  assert.deepEqual([off.passed, off.rows.filter(row => !row.within).map(row => row.kind)], [false, ['build']]);
  assert.equal(busyCheck(runs(() => acts(7.9, 1))).passed, false);
  assert.equal(busyCheck(runs(() => acts(10, 1), () => acts(12.1, 1))).passed, false);
});

// ---------------------------------------------------------------- recordings

test('a recording gives the same candidates alone and with the other measures, which do not change', () => {
  const file = join(directory, 'cooperator.sqlite'), setup = offlineSetup('cooperator', 8), store = new Store(file);
  saveOffline(store, 'v2-a', setup, playOffline('v2-a', setup));
  store.close();
  const plain = runMetrics(file), { v2, ...rest } = runMetrics(file, undefined, { v2: true }), { run, ...shares } = readRecording(file, 'candidates');
  assert.equal('v2' in plain, false);
  assert.deepEqual(rest, plain);
  assert.deepEqual(v2, { ...shares, acts: readRecording(file, 'acts').acts });
  assert.equal(run, plain.id.run);
  assert.deepEqual(Object.keys(readRecording(file, 'acts')), ['run', 'acts']);
  for (const [id, value] of [...Object.entries(v2!.cooperation), ...Object.entries(v2!.governance)]) assert.ok(value === null || value >= 0 && value <= 1, id + ' ' + value);
  assert.equal(v2!.governance.chosenSeats, plain.governance.chosenSuccessionShare);
});
test('a run with a model in it is refused, and so is a bench folder whose runs are not finished', () => {
  const agent = (model: string, route: string) => ({ model, route, strategy: 'none' });
  const check = (...agents: object[]) => () => assertScripted({ settlement: { agents } } as never, 'x');
  assert.doesNotThrow(check(agent('busy', 'scripted')));
  for (const wrong of [check(), check(agent('busy', 'scripted'), agent('claude-x', 'api')), check(agent('claude-x', 'scripted'))]) assert.throws(wrong, /not a run of the scripted residents/);
  const bench = join(directory, 'bench'), command = (name: string) => () => execFileSync(process.execPath, ['--no-warnings', 'packages/bench/measures-v2.ts', name, '--dir', bench], { stdio: 'pipe' });
  mkdirSync(bench);
  writeJson(join(bench, 'state.json'), { cells: {} });
  assert.throws(command('busy'), /Not finished: scripted-cooperator-/);
  assert.throws(command('choose'), /The busy check has not been made/);
  assert.throws(command('test'), /Nothing is chosen yet/);
  assert.equal(readChoice(bench), null);
});

test('a rare kind of act passes the busy check when chance explains the difference, and a failing one rules out what counts it', () => {
  const six = (script: ActsRun['script'], byKind: Partial<ActsRun['acts']['byKind']>): ActsRun[] => [1, 2].flatMap(seed => scenarioOrder.map(scenario => ({ script, scenario, seed, acts: { perYear: 10, byKind: { ...Object.fromEntries(actKinds.map(kind => [kind, 1])) as ActsRun['acts']['byKind'], ...byKind } } })));
  // 36 acts against 24 in 300 years: a third fewer, and within two standard errors (15.5). 36 against 12 is not (13.9).
  const row = (rate: number) => busyCheck([...six('cooperator', { repair: .12 }), ...six('busy', { repair: rate }), ...six('busy-quiet', { repair: .04 })]).rows.find(item => item.kind === 'repair')!.within;
  assert.deepEqual([row(.08), row(.04)], [true, false]);
  const steady = lead({ sharedCare: Array(6).fill(.4), evenBuilds: Array(6).fill(.4), yearsGoverned: Array(6).fill(.4) });
  assert.deepEqual([choose(steady).cooperation!.id, choose(steady, ['repair']).cooperation!.id, choose(steady, ['repair', 'pledge']).cooperation, choose(steady, ['repair']).governance!.id], ['sharedCare', 'evenBuilds', null, 'yearsGoverned']);
});
