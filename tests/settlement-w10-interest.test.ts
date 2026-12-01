import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { World } from '../packages/contracts/index.ts';
import type { CompiledEffect, KindDraft, ResidentTurn, RuleCompile, SettlementRule, WorldTurn } from '../packages/contracts/settlement.ts';
import { worldTurnProviderSchema, worldTurnSchema } from '../packages/contracts/settlement.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { st, w } from '../packages/sim/settlement-core.ts';
import { defaultFounders, initialSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { adultAge, seasonsPerYear, wave9ProfileVersion, wave10ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { allocateLabour, askableFindings, discoveryProblem, handsOf, isFortune, placeLife, runSeason, treadmillFindings } from '../packages/sim/settlement-economy.ts';
import { applyCompilations, validateCompile } from '../packages/sim/settlement-compiler.ts';
import { kindFromDraft } from '../packages/sim/settlement-world.ts';
import { yearEnd } from '../packages/sim/settlement-people.ts';
import { residentView, worldTurnView } from '../packages/sim/settlement-views.ts';

// Wave 10 (profile v12), W10-interest: root causes found in the final live centuries (scratchpad century2.sqlite, profile v11).
// - economySane: 40 of 41 uncorrected monitor breaches were treadmill requests about teaching ("teach healing", "teach
//   masonry"), which name no kind and no resource, so no correction could ever address them (E28).
// - treadmill: residents repaired places whose unpaid upkeep wore them below 40% within a year (wear 0.06 a season at
//   exposure 1, upkeep lapsed every year for want of reeds) and re-proposed repairs already under way; none of those
//   numbers was in their view.
// - institutionsMatter: 53 of 58 agreements compiled to nothing; the compiler could only move stock, seats, access and
//   teaching pace, and the sponsor never learned that a wording enforced nothing.
// - agencyGenerations: later generations initiated as often per call as founders but got a third of the calls; youths
//   came of age without a call once the 50 exempt turns were spent.
// - the world added no event after year 41 in one run: good fortune and hazards shared one budget.

const v11 = { id: 'default', version: String(wave9ProfileVersion) };
const stocks = { food: 60, timber: 40, stone: 10, reeds: 10, clay: 5, tools: 2 };
const setup = (profile?: { id: string; version: string }) => initialSettlement('w10-interest', { years: 30, hazard: 'normal', founders: defaultFounders, startingStocks: stocks, ...(profile ? { profile } : {}) });
const ctxOf = (world: World): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input: { kind: 'season', turns: {}, rulings: {} } });
const kind = (patch: Partial<KindDraft> & Pick<KindDraft, 'id' | 'name'>): KindDraft => ({ renderFamily: 'workshop', description: '', cost: [{ resource: 'timber', amount: 2 }], labor: 2, seasons: 1,
  upkeep: [{ resource: 'timber', amount: 1 }], wear: .005, capacity: 10, holds: [], preserves: 0, operators: 0, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [], vulnerability: [], repair: .5, ...patch });
const effect = (patch: Partial<CompiledEffect> & Pick<CompiledEffect, 'kind'>): CompiledEffect => ({ from: null, to: null, resource: null, amount: null, place: null, skill: null, ...patch });
const form = (effects: CompiledEffect[]): RuleCompile => ({ who: 'the parties', what: 'as agreed', amount: 'as agreed', when: 'as agreed', breach: 'the parties decide', effects, note: '' });

/** A standing workplace (a mill: two workers make food) and a store, both Ari's household's. */
function withPlaces(world: World) {
  world.codexKinds!.mill = kindFromDraft(kind({ id: 'mill', name: 'Mill', operators: 2, outputs: [{ resource: 'food', amount: 2 }], upkeep: [{ resource: 'timber', amount: 2 }] }), 'test');
  world.codexKinds!.shed = kindFromDraft(kind({ id: 'shed', name: 'Shed', renderFamily: 'store', holds: ['timber'], wear: .06, upkeep: [{ resource: 'reeds', amount: 1 }], repair: .35 }), 'test');
  const base = structuredClone(world.places!['place:camp:h-ari']);
  const place = (id: string, name: string, kindId: string) => ({ ...base, id, name, kind: kindId, status: 'in_use' as const, condition: 1, exposure: 1, project: null, history: [],
    owners: [{ kind: 'household' as const, id: 'h-ari' }], maintainers: [{ by: { kind: 'household' as const, id: 'h-ari' }, agreement: null, from: 0, to: null, person: null }], holdings: {} });
  world.places!['place:mill'] = place('place:mill', 'Mill', 'mill');
  world.places!['place:shed'] = place('place:shed', 'Shed', 'shed');
  return world;
}
function inForce(world: World, id: string, parties: string[], effects: CompiledEffect[]) {
  const rule: SettlementRule = { id, kind: 'agreement', text: 'As we agreed: ' + id, terms: null, parties, places: [], zone: null, start: 0, end: null, thread: null, revisions: [],
    compiled: { ...form(effects), acceptedBy: parties } };
  world.settlementRules![id] = rule;
}
/** Runs whole seasons until the clock reaches the year's last season, then runs it (the season upkeep is paid in). */
function untilUpkeep(world: World) {
  let ctx = ctxOf(world);
  while (st(w(ctx)).clock.season !== seasonsPerYear - 1) { runSeason(ctx); ctx = ctxOf(w(ctx)); }
  const before = structuredClone(w(ctx));
  runSeason(ctx);
  return { before, after: w(ctx) };
}

// ---------------------------------------------------------------- the profile

test('profile v12 is current; v11 is archived verbatim; v12 changes only the resident, world-turn and compiler instructions', () => {
  // Wave 11 moved the current profile to v13 (tests/settlement-w11-lean.test.ts); v12 stays archived as default@12.json.
  assert.ok(Number(defaultProfileRef.version) >= wave10ProfileVersion);
  assert.equal(setup({ id: 'default', version: '12' }).settlement!.profile!.version, '12');
  // v11 as it was current at the commit before wave 10 (df57f5a).
  const head = execFileSync('git', ['show', 'df57f5a:packages/scenarios/profiles/default.json'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(readFileSync(new URL('../packages/scenarios/profiles/default@11.json', import.meta.url), 'utf8'), head);
  const now = loadProfile('default', '12'), before = loadProfile('default', '11');
  for (const field of ['worldRulingInstructions', 'narratorInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const) assert.deepEqual(now[field], before[field], field);
  assert.match(now.residentInstructions, /enforces only what moves stock, commits a household's hands to a workplace, shares a place's upkeep/);
  assert.match(now.compilerInstructions, /^labour: /m);
  assert.match(now.compilerInstructions, /^upkeep: /m);
  assert.match(now.worldTurnInstructions, /`discovery`/);
  // No example objects in the new text: it names the mechanics, never something to build or agree.
  for (const field of ['residentInstructions', 'worldTurnInstructions', 'compilerInstructions'] as const) assert.doesNotMatch(now[field].replace(before[field], ''), /for example|e\.g\.|such as/i);
});

// ---------------------------------------------------------------- economySane: requests the world can answer

test('E22 (v12): a treadmill of teaching (no kind, no resource) asks the world nothing; v11 asked and could never be answered', () => {
  for (const [profile, asks] of [[v11, true], [undefined, false]] as const) {
    const world = setup(profile);
    const year = st(world).clock.year;
    st(world).economy!.initiatives = [];
    for (let index = 0; index < 8; index++) {
      const id = 'project:t:' + index;
      world.settlementProjects![id] = { id, verb: 'teach', object: 'healing', sponsor: 'ari', people: ['ari', 'bryn'], terms: { verb: 'teach', object: 'healing', people: ['ari', 'bryn'], zone: null, place: null, offer: null, rule: null },
        thread: null, status: 'succeeded', key: 'teach|healing', ruling: null, rejections: 0, place: null, remaining: 0, started: null, finished: null, roll: null, outcome: null };
      st(world).economy!.initiatives!.push({ project: id, year });
    }
    const found = treadmillFindings(world);
    assert.equal(found[0]?.metric, 'treadmill: teach healing');
    assert.deepEqual([found[0].kinds, found[0].resources], [[], []]);
    assert.equal(askableFindings(world).some(item => item.metric === 'treadmill: teach healing'), asks, profile ? 'v11' : 'v12');
  }
});

// ---------------------------------------------------------------- treadmill: what a place's life is, in the view

test('V3 (v12): each place in a resident view carries its life: wear without upkeep, years until worn, what a repair restores, a repair under way', () => {
  // Wave 12 (v14) adds the repair threshold and the year-end conditions (tests/settlement-w12-causes.test.ts); this is v12's and v13's life.
  const world = withPlaces(setup({ id: 'default', version: '13' }));
  const shed = world.places!['place:shed'];
  shed.condition = .64;
  shed.history.push({ year: st(world).clock.year - 1, season: 3, kind: 'lapsed', text: 'Upkeep lapsed', threads: [] });
  world.settlementProjects!['project:r'] = { id: 'project:r', verb: 'repair', object: 'repair the shed', sponsor: 'ari', people: ['ari'], terms: { verb: 'repair', object: 'repair the shed', people: ['ari'], zone: null, place: 'place:shed', offer: null, rule: null },
    thread: null, status: 'stalled', key: 'k', ruling: null, rejections: 0, place: 'place:shed', remaining: 1, started: null, finished: null, roll: null, outcome: null,
    stall: { reason: 'waiting on reeds', waitingOn: ['reeds'], since: { year: 0, season: 0 }, touched: { year: 0, season: 0 } } };
  const life = placeLife(world, shed)!;
  // 0.06 a season at exposure 1 (E8's exposure wear 0.4): 0.084 a season, 34% a year; 0.24 above the worn line lasts 0.71 years.
  assert.deepEqual(life, { conditionLostPerYearWithoutUpkeep: 34, upkeepPerYear: [{ resource: 'reeds', amount: 1 }], upkeepLapsedLastYear: true, yearsUntilWornWithoutUpkeep: .71,
    repairRestores: 35, repairUnderWay: { project: 'project:r', status: 'stalled', waitingOn: ['reeds'] } });
  const view = residentView(world, { id: 'turn:ari', person: 'ari', reasons: [] } as never);
  assert.deepEqual(view.places.find(place => place.id === 'place:shed')!.life, life);
  // The household's yearly upkeep of each resource sits beside the labour targets that gather it.
  const reeds = view.household.labourTargets.find(item => item.target === 'reeds') as { yourUpkeepPerYear?: number } | undefined;
  if (reeds) assert.ok((reeds.yourUpkeepPerYear ?? 0) >= 1);
  const old = residentView(withPlaces(setup(v11)), { id: 'turn:ari', person: 'ari', reasons: [] } as never);
  assert.equal('life' in old.places[0], false);
  assert.equal('stakes' in old, false);
});

// ---------------------------------------------------------------- institutions: hands and upkeep an agreement commits

test('O8, O9 (v12): labour and upkeep effects compile with their households and the place owners as parties; v11 refuses them', () => {
  for (const [profile, ok] of [[v11, false], [undefined, true]] as const) {
    const world = withPlaces(setup(profile));
    inForce(world, 'rule:x', ['bryn'], []);
    const rule = world.settlementRules!['rule:x'];
    const checked = validateCompile(world, rule, form([effect({ kind: 'labour', from: 'h-bryn', place: 'place:mill', amount: 1 }), effect({ kind: 'upkeep', from: null, place: 'place:shed', amount: .5 })]));
    assert.equal(checked.ok, ok, JSON.stringify(checked));
    if (checked.ok) assert.deepEqual([...checked.parties].sort(), ['ari', 'bryn']);
  }
  const world = withPlaces(setup());
  inForce(world, 'rule:y', ['bryn'], []);
  const rule = world.settlementRules!['rule:y'];
  const reason = (value: RuleCompile) => { const checked = validateCompile(world, rule, value); return checked.ok ? null : checked.reason; };
  assert.match(reason(form([effect({ kind: 'labour', place: 'place:shed', amount: 1 })]))!, /not a workplace/);
  assert.match(reason(form([effect({ kind: 'labour', place: 'place:mill', amount: 40 })]))!, /hands above 0/);
  assert.match(reason(form([effect({ kind: 'upkeep', place: 'place:shed', amount: 1.5 })]))!, /fraction above 0/);
});

test('O8, O9 (v12): hands a rule commits go to the workplace after food, each season, and the application is logged; a shortfall is a breach', () => {
  const world = withPlaces(setup());
  inForce(world, 'rule:hands', ['bryn', 'ari'], [effect({ kind: 'labour', from: 'h-bryn', place: 'place:mill', amount: 1 })]);
  const bryn = world.households!['h-bryn'];
  const plan = allocateLabour(world, bryn, handsOf(world, bryn));
  assert.equal(plan.places['place:mill'], 1);
  assert.deepEqual(plan.pledged, [{ rule: 'rule:hands', place: 'place:mill', hands: 1, given: 1 }]);
  const ctx = ctxOf(world);
  runSeason(ctx);
  const applied = w(ctx).settlementRules!['rule:hands'].applied!;
  assert.deepEqual(applied.map(item => [item.effect, item.from, item.place, item.amount, item.breach]), [['labour', 'h-bryn', 'place:mill', 1, false]]);
  // A household that has no hands beyond its food gives none: a breach that wakes the parties once.
  const hungry = withPlaces(setup());
  hungry.households!['h-bryn'].stocks.food = 0;
  inForce(hungry, 'rule:hands', ['bryn', 'ari'], [effect({ kind: 'labour', from: 'h-bryn', place: 'place:mill', amount: 12 })]);
  const owed = allocateLabour(hungry, hungry.households!['h-bryn'], handsOf(hungry, hungry.households!['h-bryn'])).pledged![0];
  assert.ok(owed.given < owed.hands);
  const hungryCtx = ctxOf(hungry);
  runSeason(hungryCtx);
  assert.equal(w(hungryCtx).settlementRules!['rule:hands'].applied!.at(-1)!.breach, true);
  assert.ok(st(w(hungryCtx)).wakes.some(item => item.kind === 'broken_promise' && item.subject === 'rule:hands'));
  // v11: the same rule in force commits nothing.
  const old = withPlaces(setup(v11));
  inForce(old, 'rule:hands', ['bryn', 'ari'], [effect({ kind: 'labour', from: 'h-bryn', place: 'place:mill', amount: 1 })]);
  assert.equal(allocateLabour(old, old.households!['h-bryn'], handsOf(old, old.households!['h-bryn'])).pledged, undefined);
});

test('O8, O9 (v12): a shared upkeep is paid by the named household and the runner pays the rest; the wear is mended by what was paid', () => {
  // v15: from v16 (E43) the runner's hands gather its missing reeds before the year's upkeep.
  const world = withPlaces(setup({ id: 'default', version: '15' }));
  world.households!['h-ari'].stocks.reeds = 0;
  world.households!['h-bryn'].stocks.reeds = 5;
  inForce(world, 'rule:upkeep', ['bryn', 'ari'], [effect({ kind: 'upkeep', from: 'h-bryn', place: 'place:shed', amount: .5 })]);
  const { after } = untilUpkeep(world);
  // Bryn's household paid its half (0.5 reeds); Ari's household held none of its half: a lapse, and half the year's wear is mended.
  assert.deepEqual(after.settlementRules!['rule:upkeep'].applied!.map(item => [item.effect, item.from, item.amount, item.breach]), [['upkeep', 'h-bryn', .5, false]]);
  const last = after.places!['place:shed'].history.at(-1)!;
  assert.match(last.text, /Upkeep lapsed: Ari's household lacked reeds; what was paid mended 50% of the year’s wear/);
});

test('O8, O9 (v12): a wording that compiles to nothing tells its sponsor so, as a fact', () => {
  // Wave 12 (v14) names the rule by its id instead (tests/settlement-w12-causes.test.ts).
  for (const [profile, told] of [[v11, false], [{ id: 'default', version: '13' }, true]] as const) {
    const world = setup(profile);
    world.settlementRules!['rule:z'] = { id: 'rule:z', kind: 'agreement', text: 'We speak plainly first.', terms: null, parties: ['ari'], places: [], zone: null, start: 0, end: null, thread: null, revisions: [],
      compile: { status: 'pending', key: 'compile:rule:z:r0:a1', attempts: 0, text: 'We speak plainly first.', sponsor: 'ari', thread: null, revision: null, reason: null, requested: { year: 0, season: 0 }, accepted: null, proposal: null } };
    const ctx: Ctx = { ...ctxOf(world), input: { kind: 'round', turns: {}, rulings: {}, compilations: { 'compile:rule:z:r0:a1': { value: form([]), attempts: [], source: 'scripted' } } } };
    applyCompilations(ctx);
    assert.equal(w(ctx).settlementRules!['rule:z'].compile!.status, 'empty');
    assert.equal(w(ctx).people!.ari.memory.feedback.some(item => /nothing in "We speak plainly first\." for the settlement to enforce/.test(item.text)), told);
  }
});

// ---------------------------------------------------------------- later generations: their own stakes and their call

test('V3 (v12): an adult without a seat sees their own stakes: seats they are heir to, what their household holds, its open matters', () => {
  const world = withPlaces(setup());
  const youth = Object.values(world.people!).find(person => person.household === 'h-ari' && !person.seat && st(world).clock.year - person.born >= adultAge)
    ?? (() => { const id = 'ari-young'; world.people![id] = { ...structuredClone(world.people!.ari), id, name: 'Ilo', born: st(world).clock.year - 17, seat: null, parents: ['ari'] }; world.households!['h-ari'].members.push(id); return world.people![id]; })();
  const seat = world.people!.ari.seat!;
  st(world).seats[seat].heir = youth.id;
  const view = residentView(world, { id: 'turn:' + youth.id, person: youth.id, reasons: [] } as never) as ReturnType<typeof residentView> & { stakes: { heirTo: { seat: string }[]; yourHouseholdHolds: { places: number; seats: string[] }; youMayStartAHousehold: boolean } };
  assert.deepEqual(view.stakes.heirTo.map(item => item.seat), [seat]);
  assert.ok(view.stakes.yourHouseholdHolds.places >= 2);
  assert.deepEqual(view.stakes.yourHouseholdHolds.seats, [seat]);
  assert.equal(view.stakes.youMayStartAHousehold, true);
});

test('G2 (v12): a youth comes of age with a call of their own after the exempt pool is spent; v11 gave none', () => {
  for (const [profile, called] of [[v11, false], [undefined, true]] as const) {
    const world = setup(profile);
    const id = 'ari-kid';
    world.people![id] = { ...structuredClone(world.people!.ari), id, name: 'Ilo', born: st(world).clock.year - adultAge, seat: null, parents: ['ari'], dying: false };
    world.households!['h-ari'].members.push(id);
    st(world).exempt = { cap: 2, used: 2 };
    const ctx = ctxOf(world);
    yearEnd(ctx, st(world).clock.year);
    assert.equal(st(w(ctx)).wakes.some(item => item.person === id && item.kind === 'coming_of_age'), called, profile ? 'v11' : 'v12');
  }
});

// ---------------------------------------------------------------- the world: good fortune, finds and exposure

const event = (patch: Partial<WorldTurn['events'][number]>): WorldTurn['events'][number] => ({ kind: 'storm', zone: null, severity: 1, text: 'Something happens.', reach: 'none', damage: null, effects: null, arrivals: null, trade: null, ...patch });

test('W7 (v12): good fortune (no damage, no loss) draws on its own allowance, so hazards and luck do not crowd each other out', () => {
  assert.equal(isFortune(event({ kind: 'traders', trade: { wants: ['timber'], offers: ['tools'], seasons: 2 } })), true);
  assert.equal(isFortune(event({ kind: 'good year', effects: [{ kind: 'modifier', resource: 'food', zone: null, amount: null, factor: 1.4, seasons: 2 }] })), true);
  assert.equal(isFortune(event({ kind: 'flood', reach: 'exposed', damage: .3 })), false);
  assert.equal(isFortune(event({ kind: 'calm', text: 'Nothing stirs.' })), false, 'an event that brings nothing is not fortune');
  assert.equal(isFortune(event({ kind: 'blight', effects: [{ kind: 'modifier', resource: 'food', zone: null, amount: null, factor: .5, seasons: 2 }] })), false);
  for (const [profile, fortune] of [[v11, 0], [undefined, 1]] as const) {
    const world = setup(profile);
    st(world).lastWorldTurn = -10;
    const ctx: Ctx = { ...ctxOf(world), input: { kind: 'season', turns: {}, rulings: {}, worldTurn: { value: { events: [event({ kind: 'traders', trade: { wants: ['timber'], offers: ['tools'], seasons: 2 } })], note: '' }, attempts: [], source: 'scripted' } } };
    runSeason(ctx);
    assert.equal(st(w(ctx)).events.fortuneUsed ?? 0, fortune);
    assert.equal(st(w(ctx)).events.used, 1 - fortune);
  }
  const view = worldTurnView(setup()) as ReturnType<typeof worldTurnView> & { fortune: { openThisEra: number }; zones: { standingPlaces: number; households: string[] }[] };
  assert.ok(view.fortune.openThisEra > 0);
  assert.ok(view.zones.some(zone => (zone.standingPlaces ?? 0) > 0 && (zone.households?.length ?? 0) > 0));
  assert.equal('fortune' in worldTurnView(setup(v11)), false);
});

test('W9 (v12): a find adds a land resource to the event zone within the land\'s bounds, and every voice learns who claims the zone', () => {
  const world = setup();
  const zone = Object.keys(st(world).zones)[0];
  const land = Object.values(world.codexResources!).filter(item => item.zones.length);
  const most = Math.max(...land.map(item => item.pool ?? 0));
  const find = { id: 'flint', name: 'Flint', description: 'A seam of flint.', regrowth: 0, pool: most, wild: [0, 0, 0, 0] as number[], spoilage: 0 };
  assert.equal(discoveryProblem(world, event({ kind: 'find', zone, discovery: find })), null);
  assert.match(discoveryProblem(world, event({ kind: 'find', zone, discovery: { ...find, pool: most + 50 } }))!, /holds at most/);
  assert.match(discoveryProblem(world, event({ kind: 'find', zone: null, discovery: find }))!, /needs a zone/);
  st(world).lastWorldTurn = -10;
  const ctx: Ctx = { ...ctxOf(world), input: { kind: 'season', turns: {}, rulings: {}, worldTurn: { value: { events: [event({ kind: 'find', zone, discovery: find })], note: '' }, attempts: [], source: 'scripted' } } };
  runSeason(ctx);
  const after = w(ctx);
  assert.deepEqual(after.codexResources!.flint.zones, [zone]);
  assert.ok(Object.values(after.codexRevisions ?? {}).some(item => item.entry.id === 'flint' && item.change === 'created'));
  assert.ok(st(after).wakes.some(item => /Flint was found on the /.test(item.reason)));
  // v11 ignores the field; recorded answers without it still parse, and the provider shape asks for it.
  const old = setup(v11);
  st(old).lastWorldTurn = -10;
  const oldCtx: Ctx = { ...ctxOf(old), input: { kind: 'season', turns: {}, rulings: {}, worldTurn: { value: { events: [event({ kind: 'find', zone, discovery: find })], note: '' }, attempts: [], source: 'scripted' } } };
  runSeason(oldCtx);
  assert.equal(w(oldCtx).codexResources!.flint, undefined);
  assert.ok(worldTurnSchema.safeParse({ events: [{ kind: 'storm', zone: null, severity: 1, text: 'Wind.' }], note: '' }).success);
  assert.ok('discovery' in worldTurnProviderSchema.shape.events.element.shape);
});

// Keep the type import used (ResidentTurn is the resident shape the views feed).
export type _Turn = ResidentTurn;
