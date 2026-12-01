import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { World } from '../packages/contracts/index.ts';
import type { ActionTerms, KindDraft, ResidentTurn, SettlementInput, SettlementSetup, TerrainSpec, WorldRuling } from '../packages/contracts/settlement.ts';
import { verbs } from '../packages/contracts/settlement.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { w } from '../packages/sim/settlement-core.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { routineKeeping, wave14ProfileVersion, wornBelowCondition } from '../packages/sim/settlement-laws.ts';
import { allocateLabour, handsOf, keepingWork, placeLifeView, runSeason } from '../packages/sim/settlement-economy.ts';
import { namedTechniques } from '../packages/sim/settlement-techniques.ts';
import { runRound, teachingFacts } from '../packages/sim/settlement-threads.ts';
import { terrains } from '../packages/sim/settlement-terrain.ts';
import { repairProblem, validateKind, validateRuling } from '../packages/sim/settlement-world.ts';
import { residentView, rulingView } from '../packages/sim/settlement-views.ts';
import { shareFraction } from '../packages/contracts/settlement.ts';
import { fixtureFounding } from './fixtures/settlement.ts';
import { anchoredPhrases, phrases } from './evals/settlement-gates.ts';
import type { InitiativeText } from './evals/settlement-gates.ts';
import { exampleObjects, literalsOf } from './evals/settlement-lint.ts';

// Wave 14 (profile v16). Root causes found in the live v15 check (scratchpad v15.sqlite, runs 46aef9 and efa961; report v15.log):
// 1. The repair treadmill (run 46aef9: 268 of 443 initiatives were repairs, 251 "repair|place"; run efa961: "repair|camp" 15 of
//    28 in one window). The River house's upkeep (2 timber + 2 reed a year) and the workshop's took reed, and no household's
//    labour plan named reed (plans named timber and food; the day-0 default gathers only food): every household held 0 reed
//    from year 1, upkeep lapsed half paid every year, the four houses wore 11% a season to ruin by year 2, and the workshop
//    fell below 40% again and again. Of the repairs, 85 were of places in use at 40 to 80%, 91 of damaged places and 61 of
//    ruins. Keeping a house sound is the five-year test's own example of what is not a decision: from v16 the keeper's
//    hands gather the upkeep it owes (E43), a kept place wears at the year's upkeep (E44), and a repair of a place in use
//    above the damaged line is refused as routine (E34); the view shows keeping as routine (V6).
// 2. Echo. "must stay within" (22 initiatives) was never shown to a resident: Dara coined "repair to stay within what
//    households can actually bear" in a why (scene 40, year 4) and the phrase spread through thread messages and rule
//    wordings; the gate scored it as prompt echo because the world ruling instructions held "output per worker must stay
//    within the bounds". v16 words that sentence as data. "gathering and making", "making use of", "use of food" (one
//    initiative) were the feedback to a refused teaching repeating the resident's own object unquoted (V7 quotes it).
// 3. Techniques. `possibleHere` was in every resident view of run 46aef9 (six world-written techniques, early in the
//    household block), but nothing could make any of them: the one workshop residents asked for was ruled a kind with a
//    worker and per-season inputs and no outputs, and corrections later gave the River house and the workshop per-season
//    inputs (6 timber and 4 reed a season) with no outputs. From v16 such kinds are declined (E45), a kind with no outputs
//    takes nothing, a build that names a technique carries it in the ruling view and is ruled a kind that makes it (T8),
//    and `possibleHere` lists the kinds that make each product.

const v15 = { id: 'default', version: '15' };
const root = new URL('../', import.meta.url);
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
const preset = (() => { const { id: _id, ...spec } = terrains['river-bend']; return spec as TerrainSpec; })();
const founded = fixtureFounding(preset, 12) as TerrainSpec;
const setupOf = (profile = defaultProfileRef): SettlementSetup => ({ years: 20, hazard: 'calm', founders: defaultFounders, terrainSpec: founded, profile });
const ctxOf = (world: World, input: Ctx['input'] = { kind: 'season', turns: {}, rulings: {} }): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input });
const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });

/** A world whose Ari's household keeps its camp (upkeep 1 reeds a year, wear 5% a season) and holds no reeds, with food to spare and a plan that names only food. */
function keepingWorld(profile = defaultProfileRef, seed = 'w14') {
  const world = initialSettlement(seed, setupOf(profile));
  world.codexKinds!.camp = { ...world.codexKinds!.camp, upkeep: [{ resource: 'reeds', amount: 1 }], wear: .05 };
  for (const place of Object.values(world.places!)) place.exposure = 0;
  for (const house of Object.values(world.households!)) { house.labour = [{ target: 'food', share: 'all' }]; house.stocks.reeds = 0; house.stocks.food = 60; }
  const camp = Object.values(world.places!).find(place => place.owners.some(owner => owner.id === 'h-ari'))!;
  return { world, camp: camp.id };
}
/** Runs seasons until the clock reaches `year` (a run's batches may cover several seasons in one call). */
function untilYear(world: World, year: number, rulings: SettlementInput['rulings'] = {}) {
  let state = world;
  for (let guard = 0; guard < 40 && state.settlement!.clock.year < year; guard++) { const ctx = ctxOf(state, { kind: 'season', turns: {}, rulings }); runSeason(ctx); state = w(ctx); }
  return state;
}
/** One season (a batch may run more; the clock says how far it went). */
function oneSeason(world: World) { const ctx = ctxOf(world); runSeason(ctx); return w(ctx); }
/** One conversation round in which the named people take the given turns. */
function round(world: World, turns: Record<string, Partial<ResidentTurn>>, number = 900) {
  const state = structuredClone(world);
  state.settlement!.roundsThisSeason = 0;
  for (const person of Object.keys(turns)) state.settlement!.wakes.push({ person, reason: 'A test turn.', subject: null, cause: null, kind: 'review' });
  const plan = prepareSettlement(state, number);
  assert.equal(plan.kind, 'round');
  const input: SettlementInput = { kind: 'round', rulings: {}, turns: Object.fromEntries((plan.kind === 'round' ? plan.turns : []).map(turn => [turn.id, { value: { ...empty(), ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) };
  const ctx: Ctx = { journal: new Journal(state, number), frozen: state, number, input };
  runRound(ctx);
  return { world: ctx.journal.world, events: ctx.journal.events };
}

// ---------------------------------------------------------------- the profile

test('profile v16 is current; v15 is archived verbatim; v16 adds a keeping fact and words the output bound as data, with no example objects', () => {
  assert.ok(Number(defaultProfileRef.version) >= wave14ProfileVersion, 'v16 or later is current (v17 from wave 15)');
  const head = execFileSync('git', ['show', '37d94ee:packages/scenarios/profiles/default.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '15');
  assert.equal(readFileSync(new URL('packages/scenarios/profiles/default@15.json', root), 'utf8'), head);
  const now = loadProfile('default', '16'), before = loadProfile('default', '15');
  for (const field of ['worldTurnInstructions', 'narratorInstructions', 'compilerInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const)
    assert.deepEqual(now[field], before[field], field);
  assert.ok(now.residentInstructions.startsWith(before.residentInstructions), 'the resident instructions keep the v15 text and append to it');
  const added = now.residentInstructions.slice(before.residentInstructions.length);
  assert.deepEqual(exampleObjects(added, verbs), []);
  assert.doesNotMatch(added, /\b(e\.g\.|for example|such as|like a|should|consider)\b/i);
  assert.match(before.worldRulingInstructions, /must stay within/);
  assert.doesNotMatch(now.worldRulingInstructions, /must stay within/);
  assert.match(now.worldRulingInstructions, /namedTechniques/);
  assert.equal(initialSettlement('p', setupOf(v15)).settlement!.profile!.version, '15');
});

// ---------------------------------------------------------------- 2. echo

test('anchored phrases: run 46aef9 reused "must stay within" from the v15 profile\'s wording; nothing in v16 or the engine is reused', () => {
  const fixture = JSON.parse(readFileSync(new URL('fixtures/settlement-anchor-v15-run1.json', import.meta.url), 'utf8')) as { initiatives: number; texts: InitiativeText[] };
  assert.equal(fixture.texts.reduce((sum, item) => sum + (item.count ?? 1), 0), fixture.initiatives);
  const files = ['views', 'threads', 'actions', 'economy', 'people', 'world', 'needs', 'compiler', 'core', 'profiles', 'techniques', 'society-view'].map(name => 'packages/sim/settlement-' + name + '.ts').filter(file => existsSync(new URL(file, root)));
  const engine = files.flatMap(file => literalsOf(readFileSync(new URL(file, root), 'utf8')).map(item => item.text));
  assert.deepEqual(anchoredPhrases([...strings(loadProfile('default', '15')), ...engine], fixture.texts).map(item => item.phrase), ['must stay within']);
  assert.deepEqual(anchoredPhrases([...strings(loadProfile('default', '16')), ...engine], fixture.texts), []);
});

test('V7 (v16): a refused teaching quotes the resident\'s own object, so the echo gate does not count their words as engine text', () => {
  const object = 'gathering and making use of food and timber';
  const told = (profile: typeof v15) => teachingFacts(initialSettlement('v7', setupOf(profile)), 'ari', terms({ verb: 'teach', object, people: ['ari', 'tam'] })).problem!;
  assert.match(told(defaultProfileRef), /^You cannot teach "gathering and making use of food and tim[^"]*": you do not hold that skill\.$/);
  assert.match(told(v15), /^You cannot teach gathering and making/);
  // The gate removes quoted spans from feedback before cutting phrases.
  const unquote = (text: string) => text.replace(/"[^"]*"|“[^”]*”/g, ' ');
  assert.equal(phrases(unquote(told(defaultProfileRef))).has('gathering and making'), false);
  assert.equal(phrases(unquote(told(v15))).has('gathering and making'), true);
});

// ---------------------------------------------------------------- 1. routine keeping (E43, E44, E34, V6)

test('E43 (v16): a keeper that owes reeds and holds none puts a bounded share of its hands on reeds after food; v15 puts none', () => {
  const { world } = keepingWorld();
  const house = world.households!['h-ari'], hands = handsOf(world, house);
  const plan = allocateLabour(world, house, hands);
  assert.ok(plan.keeping?.length, JSON.stringify(plan));
  const keeping = plan.keeping!;
  assert.deepEqual(keeping.map(item => [item.resource, item.target, item.land]), [['reeds', 'reeds', true]]);
  const cap = (hands - (plan.subsistence ?? 0)) * shareFraction[routineKeeping.share];
  assert.ok(keeping[0].hands > 0 && keeping[0].hands <= cap + 1e-9, keeping[0].hands + ' within ' + cap);
  assert.ok((plan.resources.reeds ?? 0) >= keeping[0].hands);
  // Holding the year's upkeep: nothing to gather.
  const held = structuredClone(world);
  held.households!['h-ari'].stocks.reeds = 5;
  assert.deepEqual(keepingWork(held, held.households!['h-ari'], hands), []);
  assert.equal(allocateLabour(held, held.households!['h-ari'], hands).keeping, undefined);
  // A plan that already puts enough hands there is left as it is.
  const planned = structuredClone(world);
  planned.households!['h-ari'].labour = [{ target: 'reeds', share: 'some' }, { target: 'food', share: 'all' }];
  assert.equal(allocateLabour(planned, planned.households!['h-ari'], hands).keeping, undefined);
  // v15: no keeping hands.
  const older = keepingWorld(v15).world;
  assert.equal(allocateLabour(older, older.households!['h-ari'], hands).keeping, undefined);
  // The view says so, as numbers.
  const view = residentView(world, { id: 'turn:ari', person: 'ari', reasons: [] } as never) as unknown as { household: { handsToKeeping: { material: string; hands: number; at: string }[] } };
  assert.deepEqual(view.household.handsToKeeping, [{ material: 'reeds', hands: keeping[0].hands, at: 'reeds' }]);
  assert.equal('handsToKeeping' in (residentView(older, { id: 'turn:ari', person: 'ari', reasons: [] } as never).household as object), false);
});

test('E43, E44 (v16): over a year the keeper gathers its upkeep and its camp ends the year sound, holding its wear until the upkeep; v15 lapses and declines', () => {
  const now = keepingWorld();
  const mid = oneSeason(now.world);
  assert.ok(mid.settlement!.clock.season > 0 && mid.settlement!.clock.year === 0);
  assert.equal(mid.places![now.camp].condition, 1, 'no decline within the year while it is kept');
  assert.ok((mid.places![now.camp].wearDue ?? 0) > 0, 'the wear is held until the year\'s upkeep');
  assert.ok((mid.settlement as { fallbacks?: Record<string, { fired: number }> }).fallbacks!.E43.fired > 0, 'E43 is counted');
  const after = untilYear(now.world, 1);
  const camp = after.places![now.camp];
  assert.equal(camp.history.some(line => line.kind === 'lapsed' && line.year === 0), false, JSON.stringify(camp.history));
  assert.equal(camp.condition, 1);
  assert.equal(camp.wearDue, undefined);
  const before = keepingWorld(v15);
  const older = untilYear(before.world, 1).places![before.camp];
  assert.ok(older.history.some(line => line.kind === 'lapsed' && line.year === 0), 'v15: nobody gathered reeds, the upkeep lapsed');
  assert.ok(older.condition < 1);
});

test('E44 (v16): a place nobody living keeps wears every season', () => {
  const { world, camp } = keepingWorld();
  for (const id of world.households!['h-ari'].members) world.people![id].alive = false;
  const mid = oneSeason(world);
  assert.ok(mid.places![camp].condition < 1);
  assert.equal(mid.places![camp].wearDue, undefined);
});

test('E34 (v16): a repair of a place in use above the damaged line is refused as routine upkeep and uses the initiative; a damaged place or a ruin may be repaired', () => {
  const { world, camp } = keepingWorld();
  world.places![camp].condition = .6;
  assert.match(repairProblem(world, camp) ?? '', new RegExp('is at 60% condition, above the damaged line \\(' + Math.round(wornBelowCondition * 100) + '%\\); its keeping is routine upkeep, below the five-year test of an initiative\\.$'));
  const fix = terms({ verb: 'repair', object: 'mend our camp', people: ['ari'], place: camp });
  const refused = round(world, { ari: { initiative: fix } });
  assert.ok(!refused.events.some(event => event.title.startsWith('Awaiting a world ruling')));
  assert.equal(refused.world.people!.ari.agency?.initiated, 0, 'the refusal uses the year\'s initiative');
  assert.ok(refused.world.people!.ari.memory.feedback.some(item => /routine upkeep/.test(item.text)));
  // Damaged by an event (status damaged) at 70%: a repair opens.
  const hit = structuredClone(world);
  hit.places![camp].status = 'damaged'; hit.places![camp].condition = .7;
  assert.equal(repairProblem(hit, camp), null);
  // Worn below the line by lapsed keeping.
  const worn = structuredClone(world);
  worn.places![camp].status = 'damaged'; worn.places![camp].condition = wornBelowCondition - .05;
  assert.equal(repairProblem(worn, camp), null);
  // v15: the same place at 60% could be repaired.
  const older = keepingWorld(v15);
  older.world.places![older.camp].condition = .6;
  assert.equal(repairProblem(older.world, older.camp), null);
});

test('V6 (v16): a kept place\'s life shows its keeping as routine (hands on its upkeep, upkeep held or not), not as a decline', () => {
  const { world, camp } = keepingWorld();
  const life = placeLifeView(world, world.places![camp]) as Record<string, unknown> & { keeping: { handsOnUpkeepThisSeason: { resource: string; hands: number }[]; upkeepHeldForThisYear: boolean; conditionAtYearEnd: { upkeepPaid: number } } };
  assert.equal(life.keeper, 'h-ari');
  assert.equal(life.damagedLine, Math.round(wornBelowCondition * 100));
  assert.equal(life.repairPossibleNow, false);
  assert.equal(life.keeping.upkeepHeldForThisYear, false);
  assert.ok(life.keeping.handsOnUpkeepThisSeason[0].resource === 'reeds' && life.keeping.handsOnUpkeepThisSeason[0].hands > 0);
  assert.equal(life.keeping.conditionAtYearEnd.upkeepPaid, 100);
  for (const key of ['conditionLostPerYearWithoutUpkeep', 'yearsUntilWornWithoutUpkeep', 'conditionLostPerYear']) assert.equal(key in life, false, key);
  // Nobody living keeps it: the yearly loss is shown.
  for (const id of world.households!['h-ari'].members) world.people![id].alive = false;
  const unkept = placeLifeView(world, world.places![camp]) as Record<string, unknown>;
  assert.equal(unkept.keeper, null);
  assert.equal(unkept.conditionLostPerYear, 20);
  // v15 kept its own shape.
  const older = keepingWorld(v15);
  assert.ok('conditionLostPerYearWithoutUpkeep' in (placeLifeView(older.world, older.world.places![older.camp]) as object));
});

// ---------------------------------------------------------------- 3. techniques (E45, T8)

const flat: WorldRuling = { feasible: true, reason: 'ok', objectClass: 'x', archetype: 'workshop', seasons: 1, cost: { stocks: [], labor: 1 }, odds: { success: 100, partial: 0, failure: 0 }, capacity: 0, effects: [], risks: [], kind: null, newKind: null, newResources: null };
const kindDraft = (patch: Partial<KindDraft> & Pick<KindDraft, 'id'>): KindDraft => ({ name: patch.id, renderFamily: 'workshop', description: '', cost: [], labor: 1, seasons: 1, upkeep: [], wear: .01, capacity: 0, holds: [], preserves: 0,
  operators: 0, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [], vulnerability: [], repair: .5, ...patch });

test('E45 (v16): a kind that takes inputs or needs workers and makes nothing is declined, and a kind with no outputs takes nothing in the season engine', () => {
  const now = initialSettlement('e45', setupOf()), older = initialSettlement('e45', setupOf(v15));
  const workers = kindDraft({ id: 'shed', operators: 1 }), inputs = kindDraft({ id: 'house', inputs: [{ resource: 'timber', amount: 6 }] });
  assert.ok(validateKind(now, workers).some(item => /needs workers and makes nothing/.test(item)));
  assert.ok(validateKind(now, inputs).some(item => /takes inputs each season and makes nothing/.test(item)));
  assert.deepEqual(validateKind(older, workers), []);
  assert.deepEqual(validateKind(older, inputs), []);
  // Live run 46aef9's corrected River house: per-season inputs on a shelter. v15 drew them every season; v16 takes nothing.
  const drained = (world: World) => {
    world.codexKinds!.camp = { ...world.codexKinds!.camp, inputs: [{ resource: 'timber', amount: 2 }] };
    for (const house of Object.values(world.households!)) { house.labour = [{ target: 'food', share: 'all' }]; house.stocks.timber = 20; house.stocks.reeds = 10; }
    const after = oneSeason(world);
    return { timber: after.households!['h-ari'].stocks.timber, seasons: after.settlement!.counters.seasons - world.settlement!.counters.seasons };
  };
  const a = drained(now), b = drained(older);
  assert.equal(a.timber, 20);
  assert.equal(b.timber, 20 - 2 * b.seasons);
});

test('T8 (v16): a plain request for a place to make a known product is put to the world with the technique, ruled a kind that makes it, built and worked', () => {
  const world = initialSettlement('t8', setupOf());
  const clay = Object.values(world.codexTechniques!).find(item => item.product === 'clay-ware')!;
  assert.ok(clay, 'the fixture founding wrote a technique for clay');
  assert.deepEqual(namedTechniques(world, 'a workshop for clay ware').map(item => item.id), [clay.id]);
  assert.deepEqual(namedTechniques(world, 'a place where we make Worked Clay').map(item => item.id), [clay.id]);
  assert.deepEqual(namedTechniques(world, 'a shared workshop and storage place').map(item => item.id), []);
  // A resident asks in plain words.
  world.households!['h-ari'].stocks.clay = 30;
  const object = 'a workshop for clay ware';
  const asked = round(world, { ari: { initiative: terms({ verb: 'build', object, people: ['ari'], zone: 'clearing' }) } });
  const project = Object.values(asked.world.settlementProjects!).find(item => item.object === object)!;
  assert.equal(project.status, 'awaiting_ruling');
  const view = rulingView(asked.world, { id: 'r', key: project.key, projects: [project.id] }) as { namedTechniques?: { id: string; product: string }[] };
  assert.deepEqual(view.namedTechniques!.map(item => [item.id, item.product]), [[clay.id, 'clay-ware']]);
  // A kind that makes nothing of it is rejected with the fact; one that makes it passes.
  const hall = kindDraft({ id: 'clay-hall', capacity: 4, relieves: ['shelter'] });
  const workshop = kindDraft({ id: 'clay-workshop', operators: 1, inputs: [{ resource: 'clay', amount: 2 }], outputs: [{ resource: 'clay-ware', amount: 1 }] });
  assert.ok(validateRuling(asked.world, { ...flat, newKind: hall }, { verb: 'build', people: 1, object }).some(item => /names worked-clay \(makes clay-ware\); the kind ruled for it, clay-hall, makes none of clay-ware/.test(item)));
  assert.deepEqual(validateRuling(asked.world, { ...flat, newKind: workshop }, { verb: 'build', people: 1, object }), []);
  assert.deepEqual(validateRuling(initialSettlement('t8', setupOf(v15)), { ...flat, newKind: hall }, { verb: 'build', people: 1, object }), [], 'v15 never asked');
  // The world rules the workshop; it is built and the household's hands (the day-0 default works the places it runs) make clay ware.
  asked.world.households!['h-ari'].labour = undefined;
  const built = untilYear(asked.world, 2, { [project.key]: { value: { ...flat, newKind: workshop }, attempts: [], source: 'scripted' } });
  const place = built.places![built.settlementProjects![project.id].place!];
  assert.equal(place.kind, 'clay-workshop');
  const made = Object.values(place.produced ?? {}).reduce((sum, era) => sum + (era['clay-ware'] ?? 0), 0);
  assert.ok(made > 0, 'clay ware was made: ' + JSON.stringify(place.produced));
  const possible = (residentView(built, { id: 'turn:ari', person: 'ari', reasons: [] } as never).household as unknown as { possibleHere: { id: string; placesMakingIt: string[]; kindsMakingIt: string[] }[] }).possibleHere.find(item => item.id === clay.id)!;
  assert.deepEqual(possible.kindsMakingIt, ['clay-workshop']);
  assert.ok(possible.placesMakingIt.includes(place.id));
});
