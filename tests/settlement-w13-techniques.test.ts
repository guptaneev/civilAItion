import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { World } from '../packages/contracts/index.ts';
import type { KindDraft, SettlementSetup, TechniqueDraft, TerrainSpec } from '../packages/contracts/settlement.ts';
import { verbs } from '../packages/contracts/settlement.ts';
import { compareReplays } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { feedback, w } from '../packages/sim/settlement-core.ts';
import { defaultFounders, initialSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { foundingSteadyState, repairNeededBelow, techniqueBounds, wave13ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { breachWay, hungerMetric, placeLife, placeLifeView, runSeason } from '../packages/sim/settlement-economy.ts';
import { demographyFor } from '../packages/sim/settlement-needs.ts';
import { healthFactor, kindTechniqueProblems, techniqueProblems } from '../packages/sim/settlement-techniques.ts';
import type { TechniqueContext } from '../packages/sim/settlement-techniques.ts';
import { foundingFromWorld, survivalProblems, terrains, validateTerrain } from '../packages/sim/settlement-terrain.ts';
import { validateKind, validateRuling } from '../packages/sim/settlement-world.ts';
import { residentView, rulingView } from '../packages/sim/settlement-views.ts';
import { playScripted } from '../packages/scenarios/grain-store.ts';
import { fixtureFounding, fixtureTechniques } from './fixtures/settlement.ts';
import { studyAgents } from './fixtures/settlement-study-agents.ts';
import { exampleObjects } from './evals/settlement-lint.ts';
import { techniqueEcho } from './evals/settlement-gates.ts';

// Wave 13 (profile v15). Root causes found in the live v14 check (scratchpad final50.sqlite, two runs x 50 years):
// 1. One or two building kinds. Every world-written resource was raw (food, wood, reed, stone); no kind had outputs or
//    workers in either run, no ruling ever made a made resource, and residents asked only for shelters and stores (36 of
//    539 initiatives in run 1 were builds, all dwellings, shelters or granaries). Nothing on the land could be made into
//    anything, so nothing gave a workshop, a kiln or a boat a payoff. From v15 the world writes techniques (what the land's
//    materials can become, and what holding the product changes), the engine applies them each season, and residents see
//    them as numbers (T1 to T7).
// 2. The repair loop (run 1: 230 repair initiatives, 129 at 80% condition or more, all refused by E34). The views at those
//    refusals held the resident's own notes and promises about the dwelling (119 of 129), a shelter shortfall from day 0
//    (77 of 129: a camp for 3 beside a household of 4), and `life` figures for a year without upkeep (52 of 129 below 80%)
//    while the keeper held the upkeep; refusal feedback was pushed out of the six-entry list by 275 copies of one notice;
//    rounding froze conditions below 80% once corrections cut wear to 0.003. From v15: E39 (camp for the largest
//    household), V3 (`repairPossibleNow`, figures without upkeep only when it is not held), V5 (no repeated feedback),
//    E41 (finer condition), E42 (unkept places), E22 (no wear corrections for material stalls).
// 3. Hunger in run 1 (short 72% of years): wild food 8 a worker a year and regrowth 56 a year against 48 eaten passed E26,
//    which assumed every hand on food from full pools; the monitor never asked because autumn food per person sat above
//    0.25. From v15: E39 (steady-state founding check) and E40 (hungry seasons are a monitor breach).

const v14 = { id: 'default', version: '14' };
/** Wave 14 (v16) makes keeping routine (E43, E44) and refuses repairs above the damaged line; the v15 rules are pinned where tested. */
const v15 = { id: 'default', version: '15' };
const root = new URL('../', import.meta.url);
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
const preset = (() => { const { id: _id, ...spec } = terrains['river-bend']; return spec as TerrainSpec; })();
const founded = fixtureFounding(preset, 12) as TerrainSpec;
const setupOf = (profile = defaultProfileRef, spec: TerrainSpec = founded): SettlementSetup => ({ years: 20, hazard: 'calm', founders: defaultFounders, terrainSpec: spec, profile });
const ctxOf = (world: World): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input: { kind: 'season', turns: {}, rulings: {} } });
const context = (patch: Partial<TechniqueContext> = {}): TechniqueContext => ({ land: new Map([['food', true], ['timber', true], ['clay', true], ['tools', false]]), zones: new Set(['ford']), techniques: new Set(), baseline: 3, tier: 0, cap: techniqueBounds.founding, ...patch });
const technique = (patch: Partial<TechniqueDraft> = {}): TechniqueDraft => ({ id: 'potting', name: 'Potting', description: '', product: { id: 'pots', name: 'Pots', description: '', spoilage: 0 },
  inputs: [{ resource: 'clay', amount: 3 }, { resource: 'timber', amount: 1 }], yields: 2, perWorker: 2, madeAt: 'workshop', skills: ['pottery'], effects: [{ kind: 'spoilage', resource: 'food', zone: null, factor: .5, use: .2 }], ...patch });

// ---------------------------------------------------------------- the profile

test('profile v15 is current; v14 is archived verbatim; v15 adds technique facts and limits in form only, with no example objects', () => {
  assert.ok(Number(defaultProfileRef.version) >= wave13ProfileVersion, 'v15 or later is current (v16 from wave 14)');
  const head = execFileSync('git', ['show', 'bebd275:packages/scenarios/profiles/default.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '14');
  assert.equal(readFileSync(new URL('packages/scenarios/profiles/default@14.json', root), 'utf8'), head);
  const now = loadProfile('default', '15'), before = loadProfile('default', '14');
  for (const field of ['residentInstructions', 'worldRulingInstructions', 'worldTurnInstructions', 'foundingInstructions', 'terrainInstructions'] as const) {
    assert.ok(now[field]!.startsWith(before[field]!), field + ' keeps the v14 text and appends to it');
    const added = now[field]!.slice(before[field]!.length);
    assert.deepEqual(exampleObjects(added, verbs), [], field + ' names no example object');
    assert.doesNotMatch(added, /\b(e\.g\.|for example|such as|like a|should|consider)\b/i, field + ' gives no example or advice');
  }
  assert.equal(initialSettlement('p', setupOf(v14)).settlement!.profile!.version, '14');
});

// ---------------------------------------------------------------- 1. techniques: the founding writes them; bounds (T1)

test('T1: a v15 founding records the techniques the world wrote and adds their products as made resources; v14 ignores them', () => {
  const { spec, problems } = foundingFromWorld(terrains['river-bend'], { ...founded }, defaultFounders, true);
  assert.deepEqual(problems, []);
  assert.deepEqual(spec!.techniques!.map(item => item.id), fixtureTechniques(preset).map(item => item.id));
  const older = foundingFromWorld(terrains['river-bend'], { ...founded }, defaultFounders, false);
  assert.equal(older.spec!.techniques, undefined, 'a v14 founding never records them');
  const world = initialSettlement('t1', setupOf(defaultProfileRef, spec!));
  assert.deepEqual(Object.keys(world.codexTechniques!).sort(), spec!.techniques!.map(item => item.id).sort());
  for (const item of spec!.techniques!) {
    assert.equal(world.codexResources![item.product.id].zones.length, 0, item.product.id + ' is a made resource');
    assert.ok(world.codexRevisions!['rev:codexTechniques:' + item.id + ':1']);
    assert.equal(world.households!['h-ari'].stocks[item.product.id] ?? 0, 0);
  }
  assert.deepEqual(initialSettlement('t1', setupOf(v14, spec!)).codexTechniques, {}, 'a v14 run founded on the same land has none');
  // What a resident sees: facts about the land, with numbers.
  const view = residentView(world, { id: 'turn:ari', person: 'ari', reasons: [] } as never);
  const possible = (view.household as { possibleHere: { id: string; makes: string; batch: unknown; oneWorkerMakesPerSeason: number; effects: { kind: string; perWorkerNow?: number; perWorkerWithIt?: number }[] }[] }).possibleHere;
  assert.equal(possible.length, spec!.techniques!.length);
  const tools = possible.find(item => item.effects.some(effect => effect.kind === 'yield'))!;
  const effect = tools.effects.find(item => item.kind === 'yield')!;
  assert.ok(effect.perWorkerNow! > 0 && Math.abs(effect.perWorkerWithIt! - effect.perWorkerNow! * 1.3) < .02, JSON.stringify(effect));
  assert.equal('possibleHere' in residentView(initialSettlement('t1', setupOf(v14, spec!)), { id: 'turn:ari', person: 'ari', reasons: [] } as never).household, false);
});

test('T1: the validator holds techniques to conservation and the bounds', () => {
  assert.deepEqual(techniqueProblems([technique()], context()), []);
  const problem = (patch: Partial<TechniqueDraft>, pattern: RegExp, ctx = context()) => assert.ok(techniqueProblems([technique(patch)], ctx).some(item => pattern.test(item)), JSON.stringify(techniqueProblems([technique(patch)], ctx)));
  problem({ yields: 5 }, /yields 5 from 4 units of input; at most 4/);
  problem({ inputs: [] }, /has no inputs/);
  problem({ inputs: [{ resource: 'obsidian', amount: 2 }] }, /unknown input obsidian/);
  problem({ product: { id: 'clay', name: 'Clay', description: '', spoilage: 0 } }, /is a land resource/);
  problem({ product: { id: 'food', name: 'Food', description: '', spoilage: 0 } }, /makes food/);
  problem({ perWorker: 9 }, /one worker makes 9 a season; at tier 0 the most is 6/);
  problem({ effects: [{ kind: 'yield', resource: 'food', zone: null, factor: 2, use: .1 }] }, /factor 2 is outside above 1 to 1.5/);
  problem({ effects: [{ kind: 'yield', resource: 'food', zone: null, factor: 1.2, use: 0 }] }, /uses 0 a season; at least 0.05/);
  problem({ effects: [{ kind: 'spoilage', resource: 'food', zone: null, factor: .1, use: .2 }] }, /factor 0.1 is outside 0.25 to below 1/);
  problem({ effects: [{ kind: 'wear', resource: null, zone: null, factor: 1.2, use: .2 }] }, /wear effect factor 1.2/);
  problem({ effects: [{ kind: 'health', resource: null, zone: null, factor: .3, use: .2 }] }, /health effect factor 0.3/);
  problem({ effects: [{ kind: 'yield', resource: 'food', zone: 'nowhere', factor: 1.2, use: .1 }] }, /unknown zone nowhere/);
  problem({ effects: [] }, /changes nothing/);
  // A made food gives at most the land-resource input of its batch: 2 units feeding 2 each is 4 > 4? no: 3 clay + 1 timber = 4 is the bound.
  problem({ effects: [{ kind: 'feeds', resource: null, zone: null, factor: 2.5, use: 0 }] }, /feeding 2.5 each is more than the 4 units/);
  assert.ok(techniqueProblems(Array.from({ length: 3 }, (_, index) => technique({ id: 'p' + index, product: { id: 'pots' + index, name: 'Pots', description: '', spoilage: 0 } })), context({ cap: 2 })).some(item => /At most 2 techniques/.test(item)));
  // A chain: one technique's product may be another's input in the same batch.
  assert.deepEqual(techniqueProblems([technique(), technique({ id: 'glaze', product: { id: 'glazed', name: 'Glazed', description: '', spoilage: 0 }, inputs: [{ resource: 'pots', amount: 2 }], yields: 1 })], context()), []);
  // The founding check reads them too.
  assert.ok(validateTerrain({ ...founded, techniques: [technique({ yields: 40, inputs: [{ resource: 'clay', amount: 1 }] })] }).some(item => /yields 40/.test(item)));
});

test('T1: a kind that makes a technique\'s product keeps to its numbers; an exploration\'s techniques are checked like any', () => {
  const world = initialSettlement('t1k', setupOf());
  const tech = Object.values(world.codexTechniques!).find(item => item.effects?.some(effect => effect.kind === 'yield'))!;
  const kind: KindDraft = { id: 'smithy', name: 'Smithy', renderFamily: 'workshop', description: '', cost: [], labor: 2, seasons: 2, upkeep: [], wear: .01, capacity: 0, holds: [], preserves: 0,
    operators: 1, inputs: [{ resource: tech.inputs![0].resource, amount: 2 }], outputs: [{ resource: tech.product!, amount: 1 }], seasonal: null, relieves: [], skills: [], vulnerability: [], repair: .5 };
  assert.deepEqual(kindTechniqueProblems(world, kind), []);
  assert.ok(kindTechniqueProblems(world, { ...kind, inputs: [{ resource: tech.inputs![0].resource, amount: 1 }] }).some(item => /takes 2 .*its inputs give 1/.test(item)));
  assert.ok(kindTechniqueProblems(world, { ...kind, outputs: [{ resource: tech.product!, amount: 3 }], inputs: [{ resource: tech.inputs![0].resource, amount: 6 }] }).some(item => /at most 1/.test(item)));
  assert.ok(validateKind(world, { ...kind, inputs: [] }).length > 0);
  const flat = { feasible: true, reason: 'ok', objectClass: 'x', archetype: 'workshop' as const, seasons: 1, cost: { stocks: [], labor: 1 }, odds: { success: 60, partial: 30, failure: 10 }, capacity: 0, effects: [], risks: [] };
  assert.deepEqual(validateRuling(world, { ...flat, newTechniques: [technique({ inputs: [{ resource: 'clay', amount: 3 }] })] }, { verb: 'explore', people: 1 }), []);
  assert.ok(validateRuling(world, { ...flat, newTechniques: [technique({ yields: 9, inputs: [{ resource: 'clay', amount: 3 }] })] }, { verb: 'explore', people: 1 }).some(item => /yields 9/.test(item)));
  assert.deepEqual(validateRuling(initialSettlement('t1k', setupOf(v14)), { ...flat, newTechniques: [technique({ yields: 9 })] }, { verb: 'explore', people: 1 }), [], 'v14 ignores them');
});

// ---------------------------------------------------------------- 2. the payoff is real in the season engine (T2 to T6)

/** One season with every household's hands on food; `stock` is what Ari's household holds first. */
function season(stock: Record<string, number>, profile = defaultProfileRef) {
  const world = initialSettlement('t2', setupOf(profile));
  for (const house of Object.values(world.households!)) house.labour = [{ target: 'food', share: 'all' }];
  Object.assign(world.households!['h-ari'].stocks, stock);
  const ctx = ctxOf(world);
  runSeason(ctx);
  return w(ctx);
}
test('T2: tools a household holds raise its food gathering by the technique\'s factor, and are used up', () => {
  const world = initialSettlement('t2', setupOf());
  const tools = Object.values(world.codexTechniques!).find(item => item.effects?.some(effect => effect.kind === 'yield' && effect.resource === 'food'))!;
  const without = season({}), withTools = season({ [tools.product!]: 10 });
  const hands = 2; // Ari, 31, and Tam, an adult: both work.
  const gainedWithout = without.households!['h-ari'].stocks.food, gainedWith = withTools.households!['h-ari'].stocks.food;
  assert.ok(gainedWith > gainedWithout, 'more food with tools: ' + gainedWith + ' vs ' + gainedWithout);
  const cover = withTools.households!['h-ari'].techniques![tools.id];
  assert.equal(cover.cover, 1);
  assert.ok(Math.abs(withTools.households!['h-ari'].stocks[tools.product!] - (10 - cover.used)) < .01 && cover.used > 0 && cover.used <= hands * .1 + .01, JSON.stringify(cover));
  // Other households (no tools) gather the same either way.
  assert.equal(withTools.households!['h-bryn'].stocks.food, without.households!['h-bryn'].stocks.food);
  // v14: the same stock does nothing.
  assert.equal(season({ [tools.product!]: 10 }, v14).households!['h-ari'].stocks[tools.product!] ?? 10, 10);
});
test('T3, T5, T6: held pots slow spoilage, remedies lower mortality, made food is eaten when food runs out', () => {
  const world = initialSettlement('t3', setupOf());
  const by = (kind: string) => Object.values(world.codexTechniques!).find(item => item.effects?.some(effect => effect.kind === kind))!;
  const pots = by('spoilage'), remedy = by('health'), dried = by('feeds');
  const keep = season({ food: 40, [pots.product!]: 5 }), lose = season({ food: 40 });
  assert.ok(keep.households!['h-ari'].stocks.food > lose.households!['h-ari'].stocks.food, 'less food spoiled');
  const healthy = season({ [remedy.product!]: 5 });
  assert.equal(healthFactor(healthy, 'h-ari'), .8);
  assert.ok(Math.abs(demographyFor(healthy, 'h-ari').mortality / demographyFor(healthy, 'h-bryn').mortality - .8) < 1e-9);
  // A household with no food and no hands on it eats its dried food instead of going short.
  const hungry = initialSettlement('t6', setupOf());
  const ari = hungry.households!['h-ari'];
  ari.labour = [{ target: 'timber', share: 'all' }];
  ari.stocks.food = 0; ari.stocks[dried.product!] = 10;
  const ctx = ctxOf(hungry);
  runSeason(ctx);
  const after = w(ctx).households!['h-ari'];
  assert.ok(after.stocks[dried.product!] < 10 && after.unmet === 0, JSON.stringify({ dried: after.stocks[dried.product!], unmet: after.unmet }));
});
test('T2: a place built for a technique makes its product from its inputs with the hands on it, and the product reaches the owners', () => {
  const scenes = playScripted('w13-play', { ...setupOf(), years: 8 }, studyAgents, 2000);
  const world = scenes.at(-1)!.state;
  const products = new Set(Object.values(world.codexTechniques!).map(item => item.product));
  const made = Object.values(world.places!).flatMap(place => Object.values(place.produced ?? {}).flatMap(era => Object.entries(era))).filter(([resource, amount]) => products.has(resource) && (amount ?? 0) > 0);
  assert.ok(made.length > 0, 'some product was made');
  assert.ok(Object.values(world.places!).some(place => place.kind && world.codexKinds![place.kind].outputs.some(item => products.has(item.resource))), 'a workplace for a technique stands');
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

// ---------------------------------------------------------------- 3. outsiders' prices (T7)

test('T7: where outsiders state a price, a trade brings no more than it gives for what is given up', () => {
  const world = initialSettlement('t7', setupOf());
  const flat = { feasible: true, reason: 'ok', objectClass: 'x', archetype: 'workshop' as const, seasons: 1, cost: { stocks: [], labor: 1 }, odds: { success: 60, partial: 30, failure: 10 }, capacity: 0, risks: [] };
  const trade = { wants: ['timber-ware'], offers: ['food'], prices: [{ want: 'timber-ware', offer: 'food', per: 3 }] };
  const effects = (gain: number) => [{ kind: 'stock', target: null, stock: 'food', amount: gain, seasons: null }, { kind: 'stock', target: null, stock: 'timber-ware', amount: -2, seasons: null }];
  assert.deepEqual(validateRuling(world, { ...flat, effects: effects(6) }, { verb: 'open_trade', people: 1, trade }), []);
  assert.ok(validateRuling(world, { ...flat, effects: effects(8) }, { verb: 'open_trade', people: 1, trade }).some(item => /give 6 food for what this trade gives up; it brings 8/.test(item)));
});

// ---------------------------------------------------------------- 4. the repair loop and hunger

test('V3, E34 (v15): a place\'s life says whether a repair is taken up now, and leaves out a year without upkeep when the keeper holds it', () => {
  const world = initialSettlement('v3', setupOf(v15));
  const camp = Object.values(world.places!)[0];
  camp.condition = .9;
  const keeper = world.households![camp.owners[0].id];
  for (const item of world.codexKinds![camp.kind!].upkeep) keeper.stocks[item.resource] = item.amount + 5;
  const life = placeLifeView(world, camp)! as Record<string, unknown>;
  assert.equal(life.repairPossibleNow, false);
  assert.equal(life.upkeepHeldForThisYear, true);
  assert.equal('conditionLostPerYearWithoutUpkeep' in life, false);
  assert.equal('yearsUntilWornWithoutUpkeep' in life, false);
  assert.deepEqual(Object.keys(life.conditionAtYearEnd as object), ['upkeepPaid']);
  for (const item of world.codexKinds![camp.kind!].upkeep) keeper.stocks[item.resource] = 0;
  camp.condition = repairNeededBelow - .05;
  const lacking = placeLifeView(world, camp)! as Record<string, unknown>;
  assert.equal(lacking.repairPossibleNow, true);
  assert.equal(lacking.upkeepHeldForThisYear, false);
  assert.ok('conditionLostPerYearWithoutUpkeep' in lacking && 'upkeepUnpaid' in (lacking.conditionAtYearEnd as object));
  assert.deepEqual(placeLife(world, camp), lacking, 'the full life when the upkeep is not held');
});
test('V5 (v15): a repeated feedback text moves to the end instead of filling the list; v14 kept every copy', () => {
  const feed = (profile: typeof v14) => {
    const world = initialSettlement('v5', setupOf(profile));
    const ctx = ctxOf(world);
    feedback(ctx, 'ari', 'Refused: nothing to repair yet.');
    for (let index = 0; index < 8; index++) feedback(ctx, 'ari', 'Your household\'s labour plan is set by the person who speaks for it.');
    return w(ctx).people!.ari.memory.feedback.map(item => item.text);
  };
  assert.deepEqual(feed(defaultProfileRef), ['Refused: nothing to repair yet.', 'Your household\'s labour plan is set by the person who speaks for it.']);
  assert.equal(feed(v14).length, 6);
  assert.ok(!feed(v14).includes('Refused: nothing to repair yet.'), 'v14: the refusal was pushed out');
});
test('E41, E42 (v15): a small wear is kept, not rounded away; a place nobody living keeps wears with no lapse line', () => {
  const world = initialSettlement('e41', setupOf(v15));
  const camp = Object.values(world.places!)[0];
  world.codexKinds![camp.kind!].wear = .003;
  camp.condition = .79;
  camp.exposure = 0;
  const ctx = ctxOf(world);
  runSeason(ctx);
  assert.ok(Math.abs(w(ctx).places![camp.id].condition - .787) < 1e-6, String(w(ctx).places![camp.id].condition));
  const older = initialSettlement('e41', setupOf(v14));
  const oldCamp = Object.values(older.places!)[0];
  older.codexKinds![oldCamp.kind!].wear = .003; oldCamp.condition = .79; oldCamp.exposure = 0;
  const oldCtx = ctxOf(older);
  runSeason(oldCtx);
  assert.equal(w(oldCtx).places![oldCamp.id].condition, .79, 'v14 rounded it away');
  // E42: every member of the keeping household dead; at the year's end its place lapses silently.
  const empty = initialSettlement('e42', setupOf(v15));
  const place = Object.values(empty.places!)[0];
  const house = empty.households![place.owners[0].id];
  for (const id of house.members) empty.people![id].alive = false;
  empty.settlement!.clock.season = 3;
  const endCtx = ctxOf(empty);
  runSeason(endCtx);
  assert.ok(!w(endCtx).places![place.id].history.some(line => line.kind === 'lapsed'), 'no lapse line for a household with no one living');
});
test('E39 (v15): run 1\'s founding is refused (thin regrowth, a camp too small); the v14 check let it through', () => {
  const run1: TerrainSpec = { ...preset, resources: preset.resources.map(item => item.id === 'food' ? { ...item, wild: [3, 2.5, 1.5, 1], regrowth: 7, pool: 96, zones: item.zones.slice(0, 2), spoilage: .15 } : item),
    camp: { ...preset.camp, capacity: 3 }, startingStocks: [{ resource: 'food', amount: 4 }] };
  const founders = defaultFounders.map(founder => ({ ...founder, household: { ...founder.household, members: [...founder.household.members, { name: 'Ida', age: 20 }].slice(0, 3) } }));
  const before = survivalProblems(run1, founders, false), now = survivalProblems(run1, founders, true);
  assert.ok(!before.some(item => /regrows/.test(item)), JSON.stringify(before));
  assert.ok(now.some(item => /regrows \d+ a year across its zones/.test(item)), JSON.stringify(now));
  assert.ok(now.some(item => /The camp shelters 3, and the largest founding household has \d people/.test(item)), JSON.stringify(now));
  assert.ok(foundingSteadyState.foodHands < 1);
});
test('E40 (v15): hungry seasons are a breach that asks for more food', () => {
  assert.equal(breachWay({ reason: 'x', metric: hungerMetric, value: .5, requested: { year: 4, season: 2 }, kinds: [], trigger: 'bounds', resources: ['food'] }), 'up');
  // The tally: a season in which every household went short is counted for the year.
  const world = initialSettlement('e40', setupOf());
  for (const house of Object.values(world.households!)) { house.stocks.food = 0; house.labour = [{ target: 'timber', share: 'all' }]; }
  world.codexResources!.food.wild = [0, 0, 0, 0];
  const ctx = ctxOf(world);
  runSeason(ctx);
  const tally = w(ctx).settlement!.economy!.hunger!['0'];
  assert.ok(tally.of >= 4 && tally.short >= 1, JSON.stringify(tally));
});

// ---------------------------------------------------------------- the echo check

test('the echo check: naming a technique is counted, and a collapse of initiatives onto technique names fails it', () => {
  const names = ['Worked clay', 'clay-ware'];
  const varied = Array.from({ length: 40 }, (_, index) => ({ verb: index % 4 ? 'build' : 'teach', object: ['a kiln for worked clay', 'a longhouse', 'a ford path', 'a shared granary', 'farming', 'a boat'][index % 6] }));
  const pass = techniqueEcho(varied, names);
  assert.equal(pass.pass, true, JSON.stringify(pass));
  assert.ok(pass.naming > 0);
  const collapsed = Array.from({ length: 40 }, (_, index) => ({ verb: 'build', object: index % 10 ? 'a place for worked clay' : 'a longhouse' }));
  assert.equal(techniqueEcho(collapsed, names).pass, false);
  // The ruling view of an exploration carries the bounds of what it may make known.
  const world = initialSettlement('echo', setupOf());
  world.settlementProjects = { 'project:1:1': { id: 'project:1:1', verb: 'explore', object: 'the far bank', sponsor: 'ari', people: ['ari'], terms: { verb: 'explore', object: 'the far bank', people: ['ari'], zone: null, place: null, offer: null, rule: null }, status: 'awaiting_ruling', key: 'once|explore|0|far bank', place: null, rejections: 0, remaining: 0 } as never };
  const view = rulingView(world, { id: 'r', key: 'once|explore|0|far bank', projects: ['project:1:1'] }) as { techniqueLimits?: { most: number } };
  assert.equal(view.techniqueLimits!.most, techniqueBounds.perFind);
  assert.ok(strings(view).length > 0);
});
