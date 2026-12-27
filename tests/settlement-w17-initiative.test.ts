import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, ResidentTurn, SettlementInput, SettlementProject, SettlementRule } from '../packages/contracts/settlement.ts';
import { verbs } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, governBusiness, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { viewFit, wave17ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { openMatters, rulesOfTheGone } from '../packages/sim/settlement-matters.ts';
import { newPerson } from '../packages/sim/settlement-people.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { affectedParties, namedRule } from '../packages/sim/settlement-threads.ts';
import { residentView } from '../packages/sim/settlement-views.ts';
import { anchoredPhrases } from './evals/settlement-gates.ts';
import type { InitiativeText } from './evals/settlement-gates.ts';
import { exampleObjects, literalsOf } from './evals/settlement-lint.ts';
import { fuzzRun } from './fixtures/settlement-fuzz-agents.ts';

// Wave 17 (profile v19): residents have more to act on, without more calls. Evidence, read only from the pilots and the
// curated centuries: the 50-year Sonnet pilot's bare yearly reviews led to an initiative or a message 39 times in 193 when
// the view showed a shortfall and once in 517 when it did not; its calls ran out in year 41; curated runs lost 1,768 of
// 8,664 resident turns to views over the provider's cap; nothing told an heir which rules nobody living had made.

const root = new URL('../', import.meta.url);
const v18 = { id: 'default', version: '18' };
const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
/** A settlement in spring of `year`, with every founder last called the year before. */
function village(year = 10, profile = defaultProfileRef): World {
  const world = structuredClone(initialSettlement('w17', { years: 50, hazard: 'calm', founders: defaultFounders, profile }));
  world.settlement!.clock = { year, season: 0 };
  world.minute = year * 4;
  world.settlement!.wakes = [];
  world.settlement!.lastReview = year;
  for (const person of Object.values(world.people!)) person.agency = { ...person.agency, reviewed: year - 1 };
  return world;
}
const rule = (world: World, id: string, parties: string[], text: string, patch: Partial<SettlementRule> = {}) => {
  world.settlementRules![id] = { id, kind: 'agreement', text, terms: null, parties, places: [], zone: null, start: 2, end: null, thread: null, revisions: [], ...patch };
};
const bury = (world: World, id: string, year: number) => { Object.assign(world.people![id], { alive: false, died: year, seat: null }); };
const reasonsOf = (world: World, person: string) => governBusiness(world).reasons.get(person) ?? [];

test('profile v19 is current; v18 is archived verbatim; only the ruling instructions change', () => {
  assert.equal(defaultProfileRef.version, String(wave17ProfileVersion));
  const head = execFileSync('git', ['show', 'ed4aa36:packages/scenarios/profiles/default.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '18');
  assert.equal(readFileSync(new URL('packages/scenarios/profiles/default@18.json', root), 'utf8'), head);
  const now = loadProfile('default', '19'), before = loadProfile('default', '18');
  for (const field of ['residentInstructions', 'worldTurnInstructions', 'narratorInstructions', 'compilerInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const)
    assert.deepEqual(now[field], before[field], field + ' is unchanged');
  const added = 'Stock the household does not hold yet never makes an action infeasible: state the cost, and the engine keeps the work waiting until it can be paid. ';
  assert.equal(now.worldRulingInstructions.replace(added, ''), before.worldRulingInstructions);
});

test('G13: an heir, a new holder and a youth get the rules nobody living made, by id and text; others do not', () => {
  const world = village();
  rule(world, 'rule:3:1', ['ari'], 'The low ground lies fallow every third year.');
  rule(world, 'rule:3:2', ['ari', 'bryn'], 'Bryn is still here.');
  rule(world, 'rule:3:3', ['ari'], 'Ended already.', { end: 5 });
  rule(world, 'rule:3:4', ['ari'], 'A claim of ground.', { kind: 'ownership' });
  world.people!.heir = { ...newPerson('heir', 'Heir', -20, 'h-ari', null, undefined, 2), parents: ['ari'], agency: { reviewed: 10 } };
  world.households!['h-ari'].members.push('heir');
  bury(world, 'ari', 10);
  assert.deepEqual(rulesOfTheGone(world, 'h-ari').map(item => item.id), ['rule:3:1']);
  assert.deepEqual(rulesOfTheGone(world, 'h-cato'), [], 'a rule that does not bind the household is not theirs');
  const about = (person: string) => reasonsOf(world, person).filter(reason => reason.startsWith('rule:'));
  world.settlement!.wakes = [{ person: 'heir', reason: 'Inheritance review.', subject: 'ari', cause: null, kind: 'inheritance' }];
  assert.deepEqual(about('heir'), ['rule:3:1 (agreement, year 2, Ari): "The low ground lies fallow every third year."']);
  world.settlement!.wakes = [{ person: 'heir', reason: 'You came of age (16).', subject: 'heir', cause: null, kind: 'coming_of_age' }];
  assert.equal(about('heir').length, 1);
  world.settlement!.wakes = [{ person: 'heir', reason: 'A place was finished.', subject: null, cause: null, kind: 'completion' }];
  assert.equal(about('heir').length, 0, 'an ordinary call does not bring them up');
  world.people!.heir.seat = 'seat-1';
  world.people!.heir.agency = { reviewed: 9 };
  world.settlement!.seats['seat-1'] = { ...world.settlement!.seats['seat-1'], holder: 'heir', history: [{ holder: 'heir', from: 10, to: null, reason: 'named heir' }] };
  assert.equal(about('heir').length, 1, 'a new holder');
});

test('G13: a pledge that is due or was not met is told to the household that made it and the one it was made to', () => {
  const world = village();
  const project = { id: 'project:4:1', verb: 'build', object: 'a roof over the well', sponsor: 'bryn', people: ['bryn'], terms: terms({ verb: 'build', object: 'a roof over the well', people: ['bryn'] }), thread: null, status: 'stalled', key: 'k', ruling: null,
    rejections: 0, place: null, remaining: 0, started: null, finished: null, roll: null, outcome: null, stall: { reason: 'waiting on timber', waitingOn: ['timber'], since: { year: 8, season: 1 }, touched: { year: 8, season: 1 } },
    pledges: { 'h-ari': { stocks: [{ stock: 'timber', amount: 6 }], hands: 1, by: 'ari', year: 8, season: 1 } } } as SettlementProject;
  world.settlementProjects = { [project.id]: project };
  const told = (person: string) => openMatters(world, person, true).filter(line => line.includes('pledged'));
  assert.match(told('ari')[0], /pledged 6 timber, 1 hands a season in year 8 \(Ari\) to "a roof over the well" \(project:4:1\): due, and the work waits on timber; given so far: nothing\./);
  assert.deepEqual(told('bryn'), told('ari'), 'both households are told the same fact');
  assert.deepEqual(told('cato'), []);
  assert.deepEqual(openMatters(world, 'ari', false), [], 'only a review carries it');
  project.status = 'awaiting_ruling'; project.stall = null;
  assert.deepEqual(told('ari'), [], 'nothing is due before the work can start');
  project.status = 'building'; project.started = { year: 9, season: 0 };
  assert.match(told('ari')[0], /over 4 seasons of building it gave 0 of 4 hand-seasons/);
  project.contributions = { 'h-ari': { stocks: {}, hands: 4 } };
  assert.deepEqual(told('ari'), [], 'a pledge met is not brought up');
  project.status = 'abandoned'; project.finished = { year: 9, season: 2 };
  assert.match(told('ari')[0], /given up in year 9/);
  world.settlement!.clock.year = 11;
  for (const id of ['ari', 'bryn']) world.people![id].agency!.reviewed = 10;
  assert.deepEqual(told('ari'), [], 'given-up work is told once');
});

test('G13: an enforced agreement is told when it falls due and while it is unmet, and not after it is met', () => {
  const world = village();
  rule(world, 'rule:5:1', ['ari', 'bryn'], 'Food for care.', { compiled: { who: '', what: '', amount: '', when: '', breach: '', acceptedBy: ['ari', 'bryn'],
    effects: [{ kind: 'stock_move_yearly', from: 'h-ari', to: 'h-bryn', resource: 'food', amount: 5, place: null, skill: null }] } as unknown as SettlementRule['compiled'] });
  const entry = { season: 0, effect: 'stock_move_yearly' as const, place: null, resource: 'food', from: 'h-ari', to: 'h-bryn', seat: null };
  const told = (person: string) => openMatters(world, person, true).filter(line => line.startsWith('rule:5:1'));
  assert.equal(told('ari').length, 1);
  assert.match(told('bryn')[0], /due this year: .* gives 5 food to .* every year/);
  assert.deepEqual(told('cato'), []);
  world.settlementRules!['rule:5:1'].applied = [{ ...entry, year: 9, amount: 2, breach: true }];
  assert.match(told('bryn')[0], /not met in full when last due \(year 9\); .* gave 2 food\./);
  world.settlementRules!['rule:5:1'].applied!.push({ ...entry, year: 10, amount: 5, breach: false });
  assert.equal(told('bryn').length, 1, 'met since');
});

test('G13: the facts ride with calls that happen anyway, and a v18 run has none of them', () => {
  const extra = (profile: typeof v18) => {
    const world = village(10, profile);
    rule(world, 'rule:3:1', ['ari'], 'The low ground lies fallow every third year.');
    world.people!.nell = { ...newPerson('nell', 'Nell', -30, 'h-cato', null), alive: false, died: 10 };
    // Reviews open a round of their own only in the year's last season.
    world.settlement!.clock.season = 3; world.minute = 43;
    return governBusiness(world);
  };
  const before = extra(v18), after = extra(defaultProfileRef);
  assert.deepEqual([...after.called], [...before.called], 'nobody is called for them');
  assert.ok([...before.reasons.values()].flat().every(reason => /review for year 10/.test(reason)));
  assert.ok([...after.reasons.values()].flat().some(reason => /^Since year 9: died: Nell/.test(reason)));
});

test('G12: the last season of a year keeps to its allowance (v18 called everyone still owed a review)', () => {
  const calls = (profile: typeof v18) => {
    const world = village(10, profile);
    world.settlement!.clock.season = 3; world.minute = 43;
    world.settlement!.governor = { season: 43, allowance: 3, bank: 0, used: 0, consequential: 0, exhausted: false, seasons: 1, allowanceTotal: 3, allowanceMin: 3, allowanceMax: 3, deferrals: 0, thriftSeasons: 0, rationedSeasons: 0, exhaustedSeasons: 0, reviewsSkipped: 0, rationed: false };
    world.settlement!.agency = { ...world.settlement!.agency!, reviews: { folded: 0, standalone: 0, cap: 300 } };
    return governBusiness(world).called.size;
  };
  assert.ok(calls(v18) > 3, 'v18: ' + calls(v18));
  assert.equal(calls(defaultProfileRef), 3);
});

test('V8: a view the provider would refuse is shown with shorter lists, and keeps the threads that await the person', () => {
  const crowded = (profile: typeof v18) => {
    const world = village(10, profile);
    for (let index = 1; index <= 12; index++) world.threads!['thread:9:' + index] = { id: 'thread:9:' + index, topic: 'matter ' + index, kind: 'action', tier: 'routine', status: 'open', proposer: index > 10 ? 'bryn' : 'ari', parties: ['ari', 'bryn'], awaiting: index > 10 ? ['ari'] : ['bryn'],
      responses: {}, revisions: [{ n: 1, by: 'bryn', terms: terms({ verb: 'other', object: 'x'.repeat(200), people: ['ari', 'bryn'] }), year: 9, season: 1 }], rounds: 0, reopenings: { era: 0, count: 0 }, reopen: [], places: [], opened: { year: 9, season: 1 }, closed: null, charge: 0,
      recent: Array.from({ length: 6 }, (_, n) => ({ id: 'm' + n, from: 'bryn', kind: 'say' as const, text: 'é'.repeat(400), year: 9, season: 1, revision: 1 })), messageCount: 6, produced: {} };
    return residentView(world, { id: 's1:turn:ari', person: 'ari', seat: 'seat-1', reasons: ['Yearly review for year 10.'] });
  };
  const size = (view: unknown) => Buffer.byteLength(JSON.stringify(view));
  const before = crowded(v18), after = crowded(defaultProfileRef);
  assert.ok(size(before) > 40_000, 'v18 is over the cap: ' + size(before));
  assert.ok(size(after) <= viewFit.bytes, String(size(after)));
  assert.equal(before.threads.filter(thread => thread.awaitingYou).length, 0, 'v18 hid the questions put to Ari behind older threads');
  assert.equal(after.threads.filter(thread => thread.awaitingYou).length, 2);
  // A view that fits is the same as it was.
  const small = village(), request = { id: 's1:turn:cato', person: 'cato', seat: 'seat-3' as const, reasons: [] };
  assert.deepEqual(residentView(small, request), residentView({ ...small, settlement: { ...small.settlement!, profile: v18 } }, request));
});

test('A21: a rule is ended by its id, with the households it was made between as parties; v18 left it in force', () => {
  const end = (profile: typeof v18) => {
    const world = village(10, profile);
    rule(world, 'rule:3:1', ['ari'], 'The low ground lies fallow every third year.');
    rule(world, 'rule:3:12', ['ari'], 'Another rule.');
    world.settlement!.wakes = [{ person: 'ari', reason: 'A matter came up.', subject: null, cause: null, kind: 'completion' }];
    const first: Scene = baseline(world);
    const plan = prepareSettlement(world, 1);
    assert.equal(plan.kind, 'round');
    const input: SettlementInput = { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: turn.person === 'ari' ? { ...empty, initiative: terms({ verb: 'end_agreement', object: 'rule:3:12', people: ['ari'] }) } : empty, attempts: [], source: 'scripted' as const }])) };
    const scene = runScene(world, 1, { decisions: [], rulings: {}, routines: false, settlement: input }).scene;
    assert.equal(compareReplays([first, scene]).valid, true);
    return scene.state.settlementRules!;
  };
  const before = end(v18), after = end(defaultProfileRef);
  assert.equal(before['rule:3:12'].end, null);
  assert.equal(after['rule:3:12'].end, 10);
  assert.equal(after['rule:3:12'].text, 'Another rule.');
  assert.equal(after['rule:3:1'].end, null, 'an id that begins with another is not confused with it');
  assert.equal(Object.keys(after).length, Object.keys(before).length - 1, 'no new, already ended rule is recorded');
  const world = village();
  rule(world, 'rule:3:1', ['ari', 'bryn'], 'Between two households.');
  const ending = terms({ verb: 'end_agreement', object: 'the agreement (rule:3:1).', people: ['ari'] });
  assert.equal(namedRule(world, ending)?.id, 'rule:3:1');
  assert.ok(affectedParties(world, 'ari', ending).includes('bryn'), 'the other household has its say');
});

test('a v19 run replays exactly; a v18 run is what the engine before wave 17 recorded', () => {
  const now = fuzzRun('s4-id', 'riverbank', 25);
  assert.equal(now.at(-1)!.state.settlement!.profile!.version, '19');
  assert.equal(compareReplays(now).valid, true);
  assert.equal(now.at(-1)!.hash, fuzzRun('s4-id', 'riverbank', 25).at(-1)!.hash);
  // Recorded on commit ed4aa36, before wave 17 (the same fixture and seed).
  assert.equal(fuzzRun('s4-id', 'riverbank', 25, v18).at(-1)!.hash, 'dc15d56b5d47a3c328a4aadacefac4fea51cca111cb1994025556d249d63f5fa');
});

test('the facts hold no example object, no phrase residents have reused, and no advice', () => {
  const texts = literalsOf(readFileSync(new URL('packages/sim/settlement-matters.ts', root), 'utf8')).map(literal => literal.text);
  assert.deepEqual(texts.flatMap(text => exampleObjects(text, verbs)), []);
  for (const name of ['settlement-anchor-v13-run1.json', 'settlement-anchor-v15-run1.json']) {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8')) as { texts: InitiativeText[] };
    assert.deepEqual(anchoredPhrases(texts, fixture.texts), []);
  }
  for (const text of texts) assert.doesNotMatch(text, /\b(you may|you can|could|should|consider|decide|keep, change|ought|must)\b/i, text);
});
