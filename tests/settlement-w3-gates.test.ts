import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, Person, ResidentTurn, SettlementInput, SettlementRule } from '../packages/contracts/settlement.ts';
import { maxParallel } from '../packages/agency/provider.ts';
import { settlementConcurrency } from '../apps/server/settlement.ts';
import { baseline, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { reaffirmSimilarity } from '../packages/sim/settlement-laws.ts';
import { nearDuplicateRule } from '../packages/sim/settlement-threads.ts';
import { residentEffort } from '../packages/sim/settlement-people.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { codexEchoes, duplicateAgreements, echo, failedGates, maskView, populationOf, promptCorpus, readablePopulation, references, societyGates, softFailures } from './evals/settlement-gates.ts';
import type { GateRun } from './evals/settlement-gates.ts';
import { expectedMax, latencyClass, latencyStats, quantile, readableWallClock, wallClock } from './evals/settlement-latency.ts';
import type { AttemptRow } from './evals/settlement-latency.ts';

// Wave 3 (W3-gates): wall-clock accounting, echo that counts only borrowed wording, duplicate agreements, and a
// population gate that makes a starving society obvious. All offline.

const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const rule = (id: string, text: string, parties: string[], patch: Partial<SettlementRule> = {}): SettlementRule =>
  ({ id, kind: 'agreement', text, terms: null, parties, places: [], zone: null, start: 1, end: null, thread: null, revisions: [], ...patch });
const clone = <T>(value: T): T => structuredClone(value);

// ---------------------------------------------------------------- latency and the wall clock

const call = (binding: string, seconds: number, status = 'accepted', purpose = 'resident'): AttemptRow => ({ purpose, binding, status, elapsed: seconds * 1000 });

test('latency classes split residents by recorded effort and world calls by shape; percentiles are per class', () => {
  const world = initialSettlement('latency', { years: 25, hazard: 'calm', founders: defaultFounders });
  world.people!.bryn.agency = { ...world.people!.bryn.agency, style: { effort: 'medium' } };
  assert.equal(latencyClass(call('s3:turn:ari', 1), world), 'resident:low', 'no recorded effort is low');
  assert.equal(latencyClass(call('s3:turn:bryn', 1), world), 'resident:medium');
  assert.equal(latencyClass(call('s4:ruling:abc', 1, 'accepted', 'world')), 'world:ruling');
  assert.equal(latencyClass(call('s4:world-turn', 1, 'accepted', 'world')), 'world:turn');
  assert.equal(latencyClass(call('compile:rule:3:2:r1:a1', 1, 'accepted', 'world')), 'world:compile');
  const stats = latencyStats([1, 2, 3, 4, 10].map((seconds, index) => call('s' + index + ':turn:ari', seconds)).concat([call('s9:turn:bryn', 20, 'timeout')]), world);
  assert.deepEqual(stats['resident:low'], { calls: 5, failed: 0, p50: 3, p90: 7.6, mean: 4, max: 10 });
  assert.equal(stats['resident:medium'].failed, 1);
  assert.equal(quantile([], .5), 0);
});

test('expected slowest call: one distribution gives its mean, more calls in a scene wait longer', () => {
  assert.equal(expectedMax([[2, 4]]), 3);
  assert.equal(expectedMax([[5], [3]]), 5);
  // Two fair draws from {1, 3}: the slower is 3 unless both are 1 (a quarter of the time).
  assert.equal(expectedMax([[1, 3], [1, 3]]), 2.5);
  assert.ok(expectedMax([[1, 2, 3], [1, 2, 3], [1, 2, 3]]) > expectedMax([[1, 2, 3]]));
});

test('the wall clock is the sum of each scene’s slowest call; all-low and target-rate projections replace the slow residents', () => {
  const world = initialSettlement('clock', { years: 25, hazard: 'calm', founders: defaultFounders });
  world.people!.cato.agency = { ...world.people!.cato.agency, style: { effort: 'medium' } };
  const rows: AttemptRow[] = [];
  for (let scene = 1; scene <= 40; scene += 2) {
    rows.push(call('s' + scene + ':turn:ari', 3), call('s' + scene + ':turn:bryn', 3), call('s' + scene + ':turn:cato', 12));
    rows.push(call('s' + (scene + 1) + ':world-turn', 4, 'accepted', 'world'));
  }
  // 20 round scenes waiting 12 s on the medium resident and 20 season scenes of 4 s, over 5 years.
  const value = wallClock(rows, 5, { world, seasons: 20, parallel: 8, targetResidentCalls: 15 });
  assert.equal(value.scenes.rounds, 20);
  assert.equal(value.scenes.callsPerRound, 3);
  assert.equal(value.scenes.maxCallsInFlight, 3);
  assert.equal(value.scenes.roundsPerSeason, 1);
  assert.equal(value.perCentury.measured, 106.7, '(20 × 12 s + 20 × 4 s) over 5 years');
  assert.equal(value.perCentury.projected, value.perCentury.measured, 'constant latencies project exactly');
  assert.equal(value.perCentury.allLow, 46.7, 'every resident at the low distribution: (20 × 3 s + 20 × 4 s) over 5 years');
  assert.equal(value.perCentury.atTarget, value.perCentury.allLow, 'a constant low latency does not grow with calls per round');
  assert.equal(value.classes['resident:medium'].p50, 12);
  // Past the provider's concurrency a scene waits for a second wave.
  const narrow = wallClock(rows, 5, { world, parallel: 2 });
  assert.ok(narrow.perCentury.projected > value.perCentury.projected);
  assert.match(readableWallClock(value).join('\n'), /resident:medium 20 calls p50 12 s.*per century: measured 106\.7, projected 106\.7, all residents low 46\.7/s);
});

test('settlement rounds may run 32 calls at once (wave 3: 16; wave 10: 32, shared by concurrent study runs), and the current profile runs residents at low effort', () => {
  assert.equal(maxParallel, 32);
  assert.equal(settlementConcurrency, maxParallel);
  assert.deepEqual(loadProfile(defaultProfileRef.id, defaultProfileRef.version).residentVariety?.efforts, ['low']);
  const world = initialSettlement('efforts', { years: 25, hazard: 'calm', founders: defaultFounders });
  for (const person of Object.keys(world.people!)) assert.equal(residentEffort(world, person), 'low');
});

// ---------------------------------------------------------------- echo: references are not borrowing

function echoWorld() {
  const world = clone(initialSettlement('echo', { years: 25, hazard: 'calm', founders: defaultFounders }));
  const camp = Object.values(world.places!).find(place => place.owners.some(owner => owner.id === 'h-cato'))!;
  world.codexKinds = { ...world.codexKinds, 'k-store': { ...Object.values(world.codexKinds!)[0], id: 'k-store', name: 'Winter food store', createdBy: 'project:1:1' } };
  world.places![camp.id] = { ...camp, name: 'Winter food store', kind: 'k-store' };
  return { world, store: camp.id };
}

test('naming a place or kind the initiative acts on, or one the household owns, is not codex echo; borrowing a kind nobody of yours has is', () => {
  const { world, store } = echoWorld();
  // Cato's household owns a winter food store: building another, repairing it or teaching about it refers to it.
  assert.deepEqual(codexEchoes(world, 'cato', terms({ verb: 'build', object: 'a second winter food store', people: ['cato'], zone: 'clearing' })), []);
  assert.deepEqual(codexEchoes(world, 'cato', terms({ verb: 'repair', object: 'the winter food store', people: ['cato'], place: store })), []);
  assert.ok(references(world, 'cato', terms({ verb: 'build', object: 'x', people: ['cato'] })).places.has(store), 'owned places are references');
  // Ari's household has none: naming it for a teach or an agreement about it acts on it; building one borrows the name.
  assert.deepEqual(codexEchoes(world, 'ari', terms({ verb: 'teach', object: 'keeping a winter food store', people: ['ari'] })), []);
  assert.deepEqual(codexEchoes(world, 'ari', terms({ verb: 'build', object: 'winter food store', people: ['ari'], zone: 'clearing' })), ['name:winter food', 'name:food store']);
  // A rule about a place the household uses is a reference too; another household's custom elsewhere is not.
  world.settlementRules = { ...world.settlementRules, r1: rule('r1', 'the meadow herds graze turn by turn', ['bryn'], { places: [store], terms: { kind: 'access', who: 'named', households: ['h-ari'], share: 'some' } }) };
  assert.deepEqual(codexEchoes(world, 'ari', terms({ verb: 'form_agreement', object: 'meadow herds graze turn by turn', people: ['ari'] })), []);
  assert.ok(codexEchoes(world, 'dara', terms({ verb: 'form_agreement', object: 'meadow herds graze turn by turn', people: ['dara'] })).some(hit => hit.startsWith('rule:')));
});

test('prompt echo counts the instructions’ and feedback’s own words, never names and ids that feedback repeats', () => {
  const { world } = echoWorld();
  // The live wave-3 case: feedback quoting a resident's own thread id built from their object.
  const masked = maskView('There is no thread msg:pell:cato:17:winter-food-store that includes you.', ['winter food store']);
  assert.doesNotMatch(masked, /winter food store/);
  assert.match(maskView('The Winter food store stands empty this season.', ['winter food store']), /stands empty this season/);
  world.people!.cato.memory.feedback = [{ year: 1, season: 0, text: 'There is no thread msg:cato:1:winter-food-store that includes you.' },
    { year: 1, season: 0, text: 'Winter food store needs mending before the frost settles in.' }];
  const corpus = promptCorpus(world, [], ['A scenario line about frost settles in early.']);
  const run = (objects: string[]): GateRun => {
    const scenes: Scene[] = [baseline(world)];
    for (const [index, object] of objects.entries()) {
      const turns = { ['s' + (index + 1) + ':turn:cato']: { value: { ...empty(), initiative: terms({ verb: 'repair', object, people: ['cato'] }) }, attempts: [], source: 'scripted' as const } };
      scenes.push({ ...scenes[0], number: index + 1, input: { decisions: [], rulings: {}, routines: false, settlement: { kind: 'round', turns, rulings: {} } as SettlementInput } });
    }
    return { label: 'echo', seed: 's', arm: 'baseline', world, scenes };
  };
  assert.ok(corpus.some(text => text.includes('frost settles in')), 'feedback wording stays in the corpus');
  assert.equal(echo(run(['the winter food store', 'winter food store'])).promptEchoed, 0, 'the place name from feedback is view data');
  assert.equal(echo(run(['before the frost settles'])).promptEchoed, 1, 'a phrase of the feedback itself is echo');
});

// ---------------------------------------------------------------- duplicate agreements

const grove = 'Joss and Dara will keep using the grove-edge together, and neither will bar the other from gathering timber or food there.';
const groveAgain = 'Joss and Dara keep using the grove-edge together, and neither bars the other from gathering timber or food there.';

test('the study measures agreements that restate an earlier one among the same households (soft gate)', () => {
  const world = clone(initialSettlement('dupes', { years: 25, hazard: 'calm', founders: defaultFounders }));
  world.settlementRules = { ...world.settlementRules,
    'rule:3:1': rule('rule:3:1', grove, ['ari', 'bryn']), 'rule:5:2': rule('rule:5:2', groveAgain, ['bryn', 'ari'], { start: 2 }),
    'rule:6:3': rule('rule:6:3', groveAgain, ['ari', 'cato'], { start: 3 }), 'rule:7:4': rule('rule:7:4', 'Each spring the households take turns at the ford.', ['ari', 'bryn'], { start: 4 }) };
  const value = duplicateAgreements(world);
  assert.equal(value.agreements, 4);
  assert.equal(value.duplicates, 1, 'the same text between other households, or other words between the same ones, is not a duplicate');
  assert.equal(value.examples[0].rule, 'rule:5:2');
  assert.equal(value.examples[0].of, 'rule:3:1');
  const gates = societyGates([{ label: 'dupes', seed: 's', arm: 'baseline', world }]);
  assert.equal(gates.duplicateAgreements.pass, false);
  assert.equal(gates.duplicateAgreements.severity, 'soft');
  assert.ok(softFailures(gates).includes('duplicateAgreements') && !failedGates(gates).includes('duplicateAgreements'));
});

function play(scenes: Scene[], turns: Record<string, Partial<ResidentTurn>>) {
  const previous = scenes.at(-1)!;
  const plan = prepareSettlement(previous.state, scenes.length);
  assert.equal(plan.kind, 'round');
  const input: SettlementInput = { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty(), ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) };
  scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  return scenes.at(-1)!;
}

test('a proposed agreement that restates one in force among the same households is recorded as reaffirming it (A15, plumbing)', () => {
  const start = clone(initialSettlement('reaffirm', { years: 25, hazard: 'calm', founders: defaultFounders }));
  start.settlementRules = { ...start.settlementRules, 'rule:0:9': rule('rule:0:9', grove, ['ari']) };
  const proposal = terms({ verb: 'form_agreement', object: 'the grove-edge', wording: groveAgain, people: ['bryn', 'ari'] });
  assert.equal(nearDuplicateRule(start, proposal), null, 'the parties must be the same households');
  start.settlementRules['rule:0:9'].parties = ['ari', 'bryn'];
  const match = nearDuplicateRule(start, proposal)!;
  assert.equal(match.rule.id, 'rule:0:9');
  assert.ok(match.similarity >= reaffirmSimilarity);
  assert.equal(nearDuplicateRule(start, { ...proposal, wording: 'Bryn may cut reeds at the ford in autumn.' }), null, 'different terms are a new agreement');
  assert.equal(nearDuplicateRule(start, { ...proposal, verb: 'amend_agreement' }), null, 'amending is a change on purpose');
  const older = { ...start, settlement: { ...start.settlement!, profile: { id: 'default', version: '4' } } };
  assert.equal(nearDuplicateRule(older, proposal), null, 'runs recorded before profile v5 replay without it');

  const scenes: Scene[] = [baseline(start)];
  const after = play(scenes, { bryn: { initiative: proposal, why: { text: 'We said so already.', cites: null } } });
  const rules = Object.values(after.state.settlementRules ?? {}).filter(item => !item.engineDefault);
  assert.equal(rules.length, 1, 'no new rule');
  assert.ok(!Object.values(after.state.threads ?? {}).some(thread => thread.revisions[0]?.terms?.verb === 'form_agreement'), 'no thread for a new agreement');
  assert.ok(after.events.some(event => event.title.startsWith('Reaffirmed: ') && event.subject === 'rule:0:9'), 'the journal records the reaffirmation');
  assert.ok(after.state.people!.bryn.memory.feedback.some(item => item.text.includes('rule:0:9') && /reaffirming/.test(item.text)), 'feedback names the agreement in force');
  assert.equal(after.state.people!.bryn.agency?.initiated, after.state.settlement!.clock.year, 'it was still the resident’s initiative for the year');
});

// ---------------------------------------------------------------- population

function demographyRun(label: string, living: number, years: number, patch: { deaths?: number; disaster?: number; food?: number } = {}): GateRun {
  const world = clone(initialSettlement('pop-' + label, { years: 25, hazard: 'calm', founders: defaultFounders }));
  const first = clone(world);
  const scenes: Scene[] = [baseline(first)];
  const people = Object.values(world.people!).sort((a, b) => a.id.localeCompare(b.id));
  const dead: Person[] = people.slice(living);
  const end = clone(world);
  end.settlement!.clock = { year: years, season: 0 };
  end.minute = years * 4;
  for (const person of dead) Object.assign(end.people![person.id], { alive: false, died: patch.disaster ?? years - 1 });
  for (const house of Object.values(end.households!)) house.stocks.food = patch.food ?? 0;
  if (patch.disaster !== undefined) end.settlementEvents = { e1: { id: 'e1', kind: 'flood', zone: null, severity: 3, text: 'The river rose.', year: patch.disaster, season: 1, places: [], people: [] } };
  const events = dead.map((person, index) => ({ id: 'd' + index, scene: 1, minute: (patch.disaster ?? years - 1) * 4 + 1, category: 'world', title: person.name + ' died', detail: 'hunger and illness, aged 30.', causes: [], change: {} }));
  scenes.push({ ...baseline(end), number: 1, minute: end.minute, events: events as unknown as Scene['events'] });
  return { label, seed: label, arm: 'baseline', world: end, scenes };
}

test('the population gate fails a demographic collapse (the economy failed, not the agents), unless a recorded disaster explains it', () => {
  const start = Object.keys(initialSettlement('pop-x', { years: 25, hazard: 'calm', founders: defaultFounders }).people!).length;
  const collapse = demographyRun('collapse', Math.floor(start * .25), 25);
  const value = populationOf(collapse);
  assert.equal(value.start, start);
  assert.equal(value.end, Math.floor(start * .25));
  assert.deepEqual(value.deaths, { 'hunger and illness': start - Math.floor(start * .25) });
  assert.equal(value.food[0].year, 0);
  const gates = societyGates([collapse]);
  assert.equal(gates.population.pass, false);
  assert.ok(failedGates(gates).includes('population'), 'a hard gate');
  assert.match(gates.population.note ?? '', /→ \d+ living \(\d+%\) by year 25/);
  // The same loss in a severity-3 disaster's year is explained.
  assert.equal(societyGates([demographyRun('flood', Math.floor(start * .25), 25, { disaster: 12 })]).population.pass, true);
  // A run that keeps its people passes; one too young to tell is not measured, unless it has already collapsed.
  assert.equal(societyGates([demographyRun('steady', start, 25, { food: 8 })]).population.pass, true);
  assert.equal(societyGates([demographyRun('young', start, 10)]).population.pass, null);
  assert.equal(societyGates([demographyRun('early', 2, 10)]).population.pass, false, 'a collapse before year 25 already fails');
});

test('the report’s first lines make a starving, collapsing society obvious', () => {
  const start = Object.keys(initialSettlement('pop-x', { years: 25, hazard: 'calm', founders: defaultFounders }).people!).length;
  const lines = readablePopulation(populationOf(demographyRun('collapse', 3, 25)), .97);
  assert.match(lines[0], new RegExp('^COLLAPSED, STARVING, HOUSEHOLDS EMPTIED: ' + start + ' → 3 living'));
  assert.match(lines[0], /short of food in 97% of years/);
  assert.match(lines[1], /^food per person \(household stocks, living\) y0 [\d.]+ \(\d+\), y5/);
  assert.match(lines[2], /^deaths: hunger and illness ×\d+; departures: none; households emptied: [1-9]/);
  assert.match(readablePopulation(populationOf(demographyRun('steady', start, 25, { food: 8 })), .1)[0], /^alive: /);
});
