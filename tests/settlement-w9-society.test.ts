import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, ResidentTurn, SettlementInput, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import { baseline, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { sameWording } from '../packages/sim/settlement-core.ts';
import { execute } from '../packages/sim/settlement-actions.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { eventAllowance, householdSplit, practice, wave8ProfileVersion, wave9ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { childName, formPerson, nameChildren, newPerson, practiceYearEnd, practise, practiseAtWork, splitCrowded, uniqueName } from '../packages/sim/settlement-people.ts';
import { shelterCapacity } from '../packages/sim/settlement-economy.ts';
import { teachingFacts } from '../packages/sim/settlement-threads.ts';
import { residentView, worldTurnView } from '../packages/sim/settlement-views.ts';

// Wave 9 (profile v11), from the play-test of the live century (docs/play-test-century.md, year 76): the world spent its
// whole event budget by year 41; 61 people lived in 3 households (one of 35) and no new household ever formed; no skill
// passed level 3 while 340 of 790 threads were teach; 14 names were duplicated and youths' values were left empty; and
// restated rule wordings each counted as a change.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const v10 = { id: 'default', version: String(wave8ProfileVersion) };
const quiet: WorldTurn = { events: [], note: '' };

/** Wave 10: these are the wave-9 rules' tests, so runs default to profile v11 (v12 adds a good-fortune allowance these storms would draw on). */
const v11 = { id: 'default', version: String(wave9ProfileVersion) };
function setup(seed: string, profile: { id: string; version: string } = v11, years = 30, hazard: 'calm' | 'normal' | 'harsh' = 'normal') {
  return initialSettlement(seed, { years, hazard, founders: defaultFounders, startingStocks: { food: 60, timber: 40, stone: 10, reeds: 10, clay: 5, tools: 2 }, ...(profile ? { profile } : {}) });
}
function game(world: World, worldTurn: (world: World) => WorldTurn = () => quiet) {
  const scenes: Scene[] = [baseline(world)];
  const now = () => scenes.at(-1)!.state;
  const play = () => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: empty, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: worldTurn(previous.state), attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  };
  const untilYear = (year: number) => { while (now().settlement!.clock.year < year && now().minute < now().horizon) play(); };
  return { scenes, now, play, untilYear };
}
/** A scene context over `world`, for calling one engine step directly (as forks do). */
const context = (world: World): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input: { kind: 'round', turns: {}, rulings: {} } });
const storm = (patch: Partial<WorldTurn['events'][number]> = {}): WorldTurn => ({ events: [{ kind: 'storm', zone: null, severity: 1, text: 'Wind.', reach: 'none', damage: null, effects: null, arrivals: null, trade: null, ...patch }], note: '' });

// ---------------------------------------------------------------- the profile

test('profile v11 is current, v10 is archived verbatim, and only the resident and world-turn instructions changed', () => {
  assert.ok(Number(defaultProfileRef.version) >= wave9ProfileVersion);
  assert.equal(setup('v11').settlement!.profile!.version, '11');
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@10.json', import.meta.url), 'utf8')).version, '10');
  const now = loadProfile('default', '11'), before = loadProfile('default', '10');
  for (const field of ['worldRulingInstructions', 'narratorInstructions', 'compilerInstructions', 'traitDescriptions'] as const) assert.deepEqual(now[field], before[field], field);
  assert.match(now.residentInstructions, /start a household of their own \(move_household with a zone\)/);
  assert.match(now.worldTurnInstructions, /paced across its eras/);
});

// ---------------------------------------------------------------- W7: the event budget paced across eras

test('W7: a century\'s 12 events open 3 an era, unused shares carry forward, and a short run gets its whole budget at once', () => {
  assert.deepEqual([0, 24, 25, 49, 50, 75, 99].map(year => eventAllowance(12, 100, year)), [3, 3, 6, 6, 9, 12, 12]);
  assert.deepEqual([0, 24].map(year => eventAllowance(3, 25, year)), [3, 3]);
  assert.deepEqual([0, 30, 60].map(year => eventAllowance(5, 75, year)), [2, 4, 5]);
});

test('W7 (v11): a world that proposes an event every turn spends it across the eras; on v10 it spends all 12 by year 22', () => {
  const years = (world: World) => Object.values(world.settlementEvents ?? {}).map(event => event.year).sort((a, b) => a - b);
  const paced = game(setup('pace', undefined, 60), () => storm());
  paced.untilYear(55);
  const by = (list: number[], year: number) => list.filter(item => item < year).length;
  const v11Years = years(paced.now());
  assert.ok(by(v11Years, 25) <= 3 && by(v11Years, 50) <= 6, v11Years.join(','));
  // 60 years: 3 eras of a 7-event budget (12 x 60 / 100): 3, 5, 7.
  assert.equal(paced.now().settlement!.events.budget, 7);
  assert.ok(v11Years.some(year => year >= 50), 'the third era still gets events: ' + v11Years.join(','));
  const view = worldTurnView(paced.now());
  assert.ok(view.eventPacing && view.eventPacing.runBudget === 7 && view.eventsRemaining === view.eventPacing.openThisEra);
  assert.ok(paced.scenes.some(scene => scene.events.some(event => /era.s share of the event budget is used/.test(event.detail ?? ''))));
  const flat = game(setup('pace', v10, 60), () => storm());
  flat.untilYear(30);
  assert.equal(by(years(flat.now()), 25), 7, 'v10 spends the whole budget at the first turns');
  assert.equal(worldTurnView(flat.now()).eventPacing, undefined);
});

test('W6/P15 (v11): newcomers arrive as their own household with names no living person bears, and can settle by their own move', () => {
  const g = game(setup('arrive'), world => world.settlement!.clock.year === 2 ? storm({ kind: 'newcomers', text: 'Three walk in from the hills.',
    arrivals: [{ name: 'Ari', age: 30, skills: [{ name: 'weaving', level: 2 }] }, { name: 'Ari', age: 6, skills: [] }, { name: 'Sefa', age: 28, skills: [] }] }) : quiet);
  g.untilYear(3);
  const world = g.now();
  const house = Object.values(world.households!).find(item => item.founded?.by === 'arrival')!;
  assert.ok(house, 'an arrival household');
  const names = house.members.map(id => world.people![id].name);
  assert.deepEqual(names, ['Ari II', 'Ari III', 'Sefa']);
  const living = Object.values(world.people!).filter(person => person.alive).map(person => person.name);
  assert.equal(new Set(living).size, living.length, 'names are unique among the living');
  const ctx = context(world);
  execute(ctx, house.members[0], terms({ verb: 'move_household', object: 'settle by the grove', people: [...house.members], zone: Object.keys(world.settlement!.zones)[0] }), null);
  assert.equal(ctx.journal.world.households![house.id].zone, Object.keys(world.settlement!.zones)[0], 'the newcomers settled where they chose');
});

// ---------------------------------------------------------------- P13: households form

/** Tam (Ari's household) and Lio (Cato's) are partners; Pell is Lio's child. */
const couple = (world: World) => {
  for (const [a, b] of [['tam', 'lio'], ['lio', 'tam']]) world.people![a].agency = { ...world.people![a].agency, partner: b, partnerBy: 'asked' };
  world.people!.pell.parents = ['lio'];
  world.people!.lio.children = ['pell'];
};

test('P13 (v11): an adult founds a household with a partner from another household and their young child; on v10 only the sponsor moves', () => {
  const zone = Object.keys(setup('x').settlement!.zones).at(-1)!;
  const move = terms({ verb: 'move_household', object: 'a household of our own', people: ['tam', 'lio', 'pell'], zone });
  const now = setup('found'); couple(now);
  const ctx = context(now);
  execute(ctx, 'tam', move, null);
  const world = ctx.journal.world;
  const house = world.households!['h-tam'];
  assert.deepEqual([...house.members].sort(), ['lio', 'pell', 'tam']);
  assert.deepEqual(house.founded, { year: 0, by: 'residents', from: 'h-ari' });
  assert.equal(house.zone, zone);
  assert.ok(!world.households!['h-cato'].members.includes('lio') && !world.households!['h-ari'].members.includes('tam'));
  assert.deepEqual(world.settlement!.fallbacks!.P13, { fired: 0, outcomes: 1, byYear: { 0: [0, 1] } });
  const old = setup('found', v10); couple(old);
  const before = context(old);
  execute(before, 'tam', move, null);
  assert.deepEqual(before.journal.world.households!['h-tam'].members, ['tam']);
  assert.equal(before.journal.world.households!['h-tam'].founded, undefined);
});

test('P13 (v11): the resident view shows each household\'s headcount and shelter', () => {
  const world = setup('facts');
  const view = residentView(world, { id: 's1:turn:cato', person: 'cato', seat: world.people!.cato.seat, reasons: [] });
  assert.equal(view.household.peopleHere, 3);
  assert.equal(view.household.pastShelterSince, null);
  assert.ok(view.households.every(item => typeof item.shelter === 'number'));
  assert.equal(view.households.find(item => item.id === 'h-cato')!.shelter, shelterCapacity(world, 'h-cato'));
  const old = setup('facts', v10);
  assert.equal(residentView(old, { id: 's1:turn:cato', person: 'cato', seat: old.people!.cato.seat, reasons: [] }).household.peopleHere, undefined);
});

/** Cato's household grown far past its shelter: Mira and Joss (partners, no seat) with their child Kel, and ten more. */
function crowded(profile?: { id: string; version: string }) {
  const world = setup('crowd', profile);
  const house = world.households!['h-cato'];
  const add = (id: string, born: number, patch: Partial<ReturnType<typeof newPerson>> = {}) => {
    world.people![id] = { ...newPerson(id, id[0].toUpperCase() + id.slice(1), born, 'h-cato', null, undefined, 2), ...patch };
    house.members = [...house.members, id];
  };
  add('mira', -22, { agency: { partner: 'joss', partnerBy: 'asked' } });
  add('joss', -23, { agency: { partner: 'mira', partnerBy: 'asked' } });
  add('kel', -2, { parents: ['mira', 'joss'] });
  for (let index = 0; index < 10; index++) add('kin' + index, -30 - index);
  return world;
}
const atYear = (world: World, year: number) => { world.settlement!.clock.year = year; return world; };

test('P13 (v11): a household past twice its shelter for five years splits along its youngest couple; a move out restarts the count; v10 never splits', () => {
  let world = crowded();
  const shelter = shelterCapacity(world, 'h-cato');
  assert.ok(world.households!['h-cato'].members.length > householdSplit.overShelter * shelter && world.households!['h-cato'].members.length >= householdSplit.minPeople);
  const step = (year: number) => { const ctx = context(atYear(structuredClone(world), year)); splitCrowded(ctx, year); world = ctx.journal.world; };
  step(0);
  assert.equal(world.households!['h-cato'].crowdedSince, 0);
  step(householdSplit.years - 1);
  assert.equal(Object.keys(world.households!).length, 4, 'not before five years');
  step(householdSplit.years);
  const split = Object.values(world.households!).find(item => item.founded?.by === 'law')!;
  assert.ok(split, 'a household split off');
  assert.deepEqual([...split.members].sort(), ['joss', 'kel', 'mira']);
  assert.equal(split.zone, world.households!['h-cato'].zone);
  assert.ok((split.stocks.food ?? 0) > 0, 'they took their per-head share of food');
  assert.equal(world.households!['h-cato'].crowdedSince, householdSplit.years, 'the count restarts');
  assert.equal(world.settlement!.fallbacks!.P13.fired, 1);
  assert.ok(world.settlement!.wakes.some(item => item.person === 'joss' && /household of your own/.test(item.reason)));
  // A resident leaving by their own move restarts the count.
  let moved = crowded();
  let ctx = context(moved); splitCrowded(ctx, 0); moved = ctx.journal.world;
  ctx = context(moved);
  execute(ctx, 'kin0', terms({ verb: 'move_household', object: 'join Bryn', people: ['kin0'], rule: { kind: 'access', who: 'named', households: ['h-bryn'], share: 'some' } }), null);
  assert.equal(ctx.journal.world.households!['h-cato'].crowdedSince, null);
  // v10: no split, no count.
  const old = crowded(v10);
  const before = context(atYear(old, 10)); splitCrowded(before, 10);
  assert.equal(before.journal.world.households!['h-cato'].crowdedSince, undefined);
});

// ---------------------------------------------------------------- P14: practice

test('P14 (v11): years of use raise a skill past the teacher\'s level, up to the cap; a holder works only where hands are put', () => {
  let world = setup('practice');
  world.people!.tam.skills = { masonry: { level: 1, teacher: 'bryn', year: 0 } };
  const kind = Object.values(world.codexKinds!)[0];
  world.codexKinds![kind.id] = { ...kind, skills: ['stone masonry'] };
  const place = Object.values(world.places!).find(item => item.kind === kind.id)!;
  const year = (y: number, hands: number) => {
    const draft = atYear(structuredClone(world), y);
    practiseAtWork(draft, draft.households!['h-ari'], { [place.id]: hands }, y);
    const ctx = context(draft); practiceYearEnd(ctx, y); world = ctx.journal.world;
  };
  year(0, 0);
  assert.equal(world.people!.tam.skills.masonry.practice, undefined, 'no hands, no practice');
  year(1, 1); year(1, 1);
  assert.equal(world.people!.tam.skills.masonry.practice, 1, 'once a year per skill');
  year(2, 1);
  assert.equal(world.people!.tam.skills.masonry.level, 2, 'two years at level 1 raise it to 2');
  for (let y = 3; y < 7; y++) year(y, 1);
  assert.equal(world.people!.tam.skills.masonry.level, 3, 'four years at level 2 raise it to 3, past Bryn (2)');
  assert.ok(world.people!.tam.memory.events.some(text => /practice raised my masonry to level 3/.test(text)));
  // Builders practise too, and nothing rises past the cap.
  world.people!.bryn.skills.masonry = { level: practice.cap, teacher: null, year: 0, practice: 99 };
  practise(world, 'bryn', ['masonry'], 8);
  const ctx = context(world); practiceYearEnd(ctx, 8);
  assert.equal(ctx.journal.world.people!.bryn.skills.masonry.level, practice.cap);
  // v10: no practice.
  const old = setup('practice', v10);
  old.people!.bryn.skills.masonry.practice = undefined;
  practise(old, 'bryn', ['masonry'], 1);
  assert.equal(old.people!.bryn.skills.masonry.practice, undefined);
});

// ---------------------------------------------------------------- A17: teaching that cannot raise a level

test('A17 (v11): a teaching that cannot raise a learner is refused with the fact, and a learner already being taught is left out', () => {
  const world = setup('teach');
  world.people!.tam.skills = { masonry: { level: 2, teacher: null, year: 0 } };
  world.people!.ren.skills = { masonry: { level: 1, teacher: 'bryn', year: 0 } };
  const teach = (people: string[]) => terms({ verb: 'teach', object: 'masonry', people: ['bryn', ...people] });
  const already = teachingFacts(world, 'bryn', teach(['tam']));
  assert.deepEqual(already.learners, []);
  assert.match(already.problem!, /Tam already holds masonry at level 2, and teaching from you \(level 2\) reaches level 2/);
  assert.deepEqual(teachingFacts(world, 'bryn', teach(['ren', 'tam'])).learners, ['ren'], 'Ren can still rise to 2');
  // The world ruled teaching masonry reaches level 1: Ren already holds it.
  world.rulingTemplates!['teach|masonry'] = { key: 'teach|masonry', ruling: { feasible: true, reason: '', objectClass: 'masonry', archetype: 'workshop', seasons: 2, cost: { stocks: [], labor: 1 },
    odds: { success: 80, partial: 10, failure: 10 }, capacity: 0, effects: [{ kind: 'skill', target: null, stock: null, amount: 1, seasons: null }], risks: [] } as WorldRuling, source: 'scripted', year: 0, uses: 0 };
  assert.match(teachingFacts(world, 'bryn', teach(['ren'])).problem!, /reaches level 1 \(the world.s ruling for masonry\)/);
  delete world.rulingTemplates!['teach|masonry'];
  // A teaching of masonry to Ren under way: a second one leaves Ren out.
  world.settlementProjects!['project:9:1'] = { id: 'project:9:1', verb: 'teach', object: 'masonry', sponsor: 'bryn', people: ['bryn', 'ren'], terms: teach(['ren']), thread: null, status: 'building', key: 'teach|masonry',
    ruling: null, rejections: 0, place: null, remaining: 1, started: null, finished: null, roll: null, outcome: null };
  assert.match(teachingFacts(world, 'bryn', teach(['ren'])).problem!, /Ren is already being taught masonry \(project:9:1\)/);
  assert.match(teachingFacts(world, 'dara', teach(['ren'])).problem!, /do not hold that skill/);
});

// ---------------------------------------------------------------- P15: names and values

test('P15 (v11): a name a living person bears takes the naming parent\'s family suffix, then a numeral; v10 keeps it as given', () => {
  const world = setup('names');
  assert.equal(uniqueName(world, 'Sefa', 'Bryn'), 'Sefa');
  assert.equal(uniqueName(world, 'Cato', 'Bryn'), 'Cato of Bryn');
  world.people!.x = { ...newPerson('x', 'Cato of Bryn', -20, 'h-bryn', null), alive: true };
  assert.equal(uniqueName(world, 'cato', 'Bryn'), 'Cato of Bryn II'.replace('Cato', 'cato'));
  const child = (profile?: { id: string; version: string }) => {
    const draft = setup('names', profile);
    draft.people!.baby = { ...newPerson('baby', 'Zolin', 0, 'h-bryn', null, undefined, 2), parents: ['bryn'] };
    draft.households!['h-bryn'].members.push('baby');
    const ctx = context(draft);
    nameChildren(ctx, 'bryn', [{ child: 'baby', name: 'Dara' }]);
    return ctx.journal.world;
  };
  const named = child();
  assert.equal(named.people!.baby.name, 'Dara of Bryn');
  assert.ok(named.people!.bryn.memory.feedback.some(item => /already called Dara; your child is called Dara of Bryn/.test(item.text)));
  assert.equal(child(v10).people!.baby.name, 'Dara');
});

test('P15 (v11): every youth comes of age with values: a formation without values draws them, the pool widens when parents hold none, and none repeats', () => {
  const youth = (profile?: { id: string; version: string }, parentValues = true) => {
    const world = setup('form', profile);
    world.people!.yara = { ...newPerson('yara', 'Yara', -16, 'h-bryn', null, undefined, 2), parents: ['bryn'] };
    world.households!['h-bryn'].members.push('yara');
    if (!parentValues) world.people!.bryn.values = [];
    return world;
  };
  const form = (world: World, formation: ResidentTurn['formation'] | null) => { const ctx = context(world); formPerson(ctx, 'yara', formation); return ctx.journal.world; };
  const temperOnly = { values: [], temperament: { text: 'quiet and stubborn', from: null }, traits: [] };
  const drawn = form(youth(), temperOnly);
  assert.ok(drawn.people!.yara.values.length > 0 && drawn.people!.yara.values.every(value => drawn.people!.bryn.values.includes(value)));
  assert.equal(drawn.people!.yara.temperament, 'quiet and stubborn');
  assert.equal(drawn.settlement!.fallbacks!.P8.fired, 1);
  assert.deepEqual(form(youth(v10), temperOnly).people!.yara.values, [], 'v10 left them empty');
  const wider = form(youth(undefined, false), null);
  assert.ok(wider.people!.yara.values.length > 0, 'parents with no values: the household and settlement adults shaped them');
  const repeated = form(youth(), { values: [{ text: 'fair dealing', from: 'bryn' }, { text: 'Fair dealing', from: null }, { text: 'quiet work', from: null }], temperament: null, traits: [] });
  assert.deepEqual(repeated.people!.yara.values, ['fair dealing', 'quiet work']);
});

test('P15 (v11): a provisional name no living person bears is drawn for each newborn', () => {
  const world = setup('births');
  const first = childName(world, 'h-bryn:3');
  world.people!.twin = { ...newPerson('twin', first, 0, 'h-bryn', null), alive: true };
  const second = childName(world, 'h-bryn:3');
  assert.notEqual(second.toLowerCase(), first.toLowerCase());
  const old = setup('births', v10);
  old.people!.twin = { ...newPerson('twin', first, 0, 'h-bryn', null), alive: true };
  assert.equal(childName(old, 'h-bryn:3'), first, 'v10 draws the same name again');
});

// ---------------------------------------------------------------- A18: restated wordings

test('A18 (v11): an access rule restated with a dropped "The" or a curly apostrophe is reaffirmed, not changed; v10 records a change', () => {
  assert.ok(sameWording('The households\' store is open to all.', 'households’ store is open to all'));
  assert.ok(!sameWording('The store is open to all.', 'The store is closed to all.'));
  const run = (profile?: { id: string; version: string }) => {
    const world = setup('reword', profile);
    const place = Object.values(world.places!).find(item => item.owners.some(owner => owner.id === 'h-cato'))!;
    const rule = { kind: 'access' as const, who: 'everyone' as const, households: [], share: 'some' as const };
    let ctx = context(world);
    execute(ctx, 'cato', { ...terms({ verb: 'set_rule', object: 'open store', people: ['cato'], place: place.id, rule }), wording: 'The households\' store is open to all.' }, null);
    ctx = context(ctx.journal.world);
    execute(ctx, 'cato', { ...terms({ verb: 'change_rule', object: 'open store', people: ['cato'], place: place.id, rule }), wording: 'households’ store is open to all' }, null);
    return { world: ctx.journal.world, place: place.id, titles: ctx.journal.events.map(event => event.title) };
  };
  const now = run();
  assert.ok(now.titles.some(title => title.startsWith('Rule reaffirmed at')));
  assert.equal(now.world.places![now.place].history.filter(line => line.kind === 'rule').length, 1);
  const old = run(v10);
  assert.equal(old.world.places![old.place].history.filter(line => line.kind === 'rule').length, 2);
});
