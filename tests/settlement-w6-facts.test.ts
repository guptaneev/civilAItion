import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, CallResult, ResidentTurn, SettlementInput, SettlementProject, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { treadmillBounds, wave5ProfileVersion, wave6ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { treadmillFindings } from '../packages/sim/settlement-economy.ts';
import { householdShortfalls, stallResourceFacts, stalledNeeds } from '../packages/sim/settlement-needs.ts';
import { residentView, worldTurnView } from '../packages/sim/settlement-views.ts';

// Wave 6 (E32, profile v8). Live check 5: builds stalled for years "waiting on reeds" or stone while households set labour
// plans such as [timber most, food some] and hoarded timber (Cato held 90 timber and no reeds); nothing in their view
// connected the stall to where reeds grow, to their own hands, or to who held reeds. And 46 builds folded into stalled
// ones ("merged") hid the blocker from the treadmill monitor, so the world was never asked to revise reeds. In another
// run the world's founding regrowth fed the founders but not the population that grew past it, and the correction view
// said nothing about how many people the land now feeds. Facts only: nothing here names what to do or what to build.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const ruling = (patch: Partial<WorldRuling> = {}): WorldRuling => ({ feasible: true, reason: 'Within reach.', objectClass: 'thing', archetype: 'workshop',
  seasons: 1, cost: { stocks: [], labor: 1 }, odds: { success: 100, partial: 0, failure: 0 }, capacity: 0, effects: [], risks: [], kind: null, newKind: null, newResources: null, ...patch });
const rich = { food: 30, timber: 40, stone: 0, reeds: 10, clay: 5, tools: 2 };
const v7 = { id: 'default', version: String(wave5ProfileVersion) };

type Options = { worldTurn?: WorldTurn };
function game(seed: string, profile?: { id: string; version: string }, edit?: (world: World) => void) {
  const first = initialSettlement(seed, { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: rich, ...(profile ? { profile } : {}) });
  edit?.(first);
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (options: Options = {}): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: empty, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: options.worldTurn ?? { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return scenes.at(-1)!;
  };
  const until = (year: number, season = 0, options: Options = {}) => {
    while ((world().settlement!.clock.year < year || world().settlement!.clock.year === year && world().settlement!.clock.season < season) && scenes.length < 600) play(options);
  };
  return { scenes, world, play, until };
}
/** A project record, as the engine keeps it. */
const project = (id: string, patch: Partial<SettlementProject> & Pick<SettlementProject, 'sponsor' | 'object'>): SettlementProject => ({ id, verb: 'build', people: [patch.sponsor],
  terms: terms({ verb: 'build', object: patch.object, people: [patch.sponsor] }), thread: null, status: 'stalled', key: 'k:' + id, ruling: null, rejections: 0, place: null, remaining: 0,
  started: null, finished: null, roll: null, outcome: null, ...patch });
const stalledOnReeds = (id: string, sponsor: string, reeds: number) => project(id, { sponsor, object: 'a reed-roofed hall ' + id,
  ruling: { source: 'scripted', ruling: ruling({ cost: { stocks: [{ stock: 'reeds', amount: reeds }, { stock: 'timber', amount: 4 }], labor: 2 } }), adjusted: { success: 100, partial: 0, failure: 0 } },
  stall: { reason: 'waiting on reeds', waitingOn: ['reeds'], since: { year: 0, season: 0 }, touched: { year: 0, season: 0 } } });

// ---------------------------------------------------------------- the profile

test('profile v8 has the same text as v7, and both are archived verbatim (the change is versioned, the text is not)', () => {
  // Wave 7 moved the current profile to v9 (tests/settlement-v4-society.test.ts); v8 stays archived as default@8.json.
  assert.ok(Number(defaultProfileRef.version) >= wave6ProfileVersion);
  const now = loadProfile('default', String(wave6ProfileVersion)), before = loadProfile('default', String(wave5ProfileVersion));
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@7.json', import.meta.url), 'utf8')).version, '7');
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@8.json', import.meta.url), 'utf8')).version, '8');
  for (const field of ['residentInstructions', 'worldRulingInstructions', 'worldTurnInstructions'] as const) assert.equal(now[field], before[field], field);
});

// ---------------------------------------------------------------- 1. the household sees what connects its stall to labour and trade

/** As in live check 5: Cato's household holds 90 timber and no reeds, its plan is [timber most, food some], and its build waits on reeds; Dara's household holds reeds. */
const catoStalled = (world: World) => {
  const cato = world.households!['h-cato'];
  cato.stocks = { ...cato.stocks, timber: 90, reeds: 2 };
  cato.labour = [{ target: 'timber', share: 'most' }, { target: 'food', share: 'some' }];
  world.households!['h-dara'].stocks.reeds = 40;
  world.households!['h-bryn'].stocks.reeds = 5;
  world.households!['h-ari'].stocks.reeds = 0;
  world.settlementProjects!['project:hall'] = stalledOnReeds('project:hall', 'cato', 8);
  // Bryn's own stalled project needs all of Bryn's reeds, so Bryn holds none spare.
  world.settlementProjects!['project:bryn'] = stalledOnReeds('project:bryn', 'bryn', 6);
};

test('the household view gives each resource target what it holds and what its stalled projects need, and the stall line says where the missing resource grows, who gathers it and who holds it spare (v8)', () => {
  // Pinned to v9: from v10 E37 puts some of Cato's hands on reeds (tests/settlement-w8-agreed-work.test.ts).
  const { world } = game('stall-facts', { id: 'default', version: '9' }, catoStalled);
  assert.deepEqual(stalledNeeds(world(), 'h-cato'), { reeds: 8, timber: 4 });
  const view = residentView(world(), { id: 'v', person: 'cato', seat: 'seat-3', reasons: [] }).household;
  const reeds = view.labourTargets.find(item => item.target === 'reeds')! as { heldNow?: number; yourStalledProjectsNeed?: number; handsNow: number };
  assert.equal(reeds.heldNow, 2);
  assert.equal(reeds.yourStalledProjectsNeed, 8);
  assert.equal(reeds.handsNow, 0, 'none of its hands gather reeds under its plan');
  const timber = view.labourTargets.find(item => item.target === 'timber')! as { heldNow?: number; yourStalledProjectsNeed?: number };
  assert.equal(timber.heldNow, 90);
  assert.equal(timber.yourStalledProjectsNeed, 4);
  const [fact] = stallResourceFacts(world(), 'h-cato');
  assert.equal(fact.resource, 'reeds');
  assert.equal(fact.missing, 6);
  assert.equal(fact.gathering, 0);
  assert.ok(fact.zones.length > 0);
  assert.deepEqual(fact.spare.map(item => [item.household, item.spare]), [['h-dara', 40]], 'Dara holds reeds spare; Bryn needs his own');
  const zoneNames = fact.zones.map(zone => world().settlement!.zones[zone].name).join(', ');
  const line = householdShortfalls(world(), 'h-cato').find(item => item.kind === 'materials')!.detail;
  assert.ok(line.startsWith('1 stalled project: 1 waiting on reeds. '), line);
  assert.ok(line.includes('Waiting on 6 reeds (your stalled projects need 8, you hold 2); reeds: found at ' + zoneNames + '; 0 of your ' + fact.hands + ' hands gather reeds; held beyond their own projects\' needs by Dara\'s household (40).'), line);
  assert.doesNotMatch(JSON.stringify(view), /recommend|suggest|should|advice/i, 'facts only');
});

test('with no household holding it spare, and once its hands gather it, the stall line says so (v8)', () => {
  const { world } = game('stall-facts-2', undefined, world => {
    catoStalled(world);
    world.households!['h-dara'].stocks.reeds = 0;
    world.households!['h-cato'].labour = [{ target: 'reeds', share: 'all' }];
  });
  const [fact] = stallResourceFacts(world(), 'h-cato');
  assert.ok(fact.gathering > 0, 'its hands are on reeds now');
  assert.match(fact.text, /; [\d.]+ of your [\d.]+ hands gather reeds; no other household holds reeds beyond its own projects' needs\.$/);
});

test('runs recorded on profile v7 keep the v7 household view and stall line', () => {
  const { world } = game('stall-facts-v7', v7, catoStalled);
  const view = residentView(world(), { id: 'v', person: 'cato', seat: 'seat-3', reasons: [] }).household;
  assert.ok(!('heldNow' in view.labourTargets.find(item => item.target === 'reeds')!));
  assert.equal(householdShortfalls(world(), 'h-cato').find(item => item.kind === 'materials')!.detail, '1 stalled project: 1 waiting on reeds.');
  assert.ok(!('population' in worldTurnView(world())));
});

// ---------------------------------------------------------------- 2. the world sees the population it is correcting for

test('the world-turn view carries the population trend, and a food correction view sets the year\'s regrowth against what the people here eat (v8)', () => {
  const asking = (world: World) => {
    // Two births in the last years and one newcomer, as the population grows past the founding.
    world.settlement!.clock.year = 6;
    for (const [id, born] of [['kid-1', 3], ['kid-2', 5], ['kid-old', 0]] as const)
      world.people![id] = { ...structuredClone(world.people!.tam), id, name: id, born, parents: ['ari', 'tam'], children: [], seat: null };
    world.people!['h-arrivals-9-1'] = { ...structuredClone(world.people!.tam), id: 'h-arrivals-9-1', name: 'Oska', born: -24, parents: [], children: [], seat: null };
    world.people!.pell.alive = false;
    world.people!.pell.died = 4;
    world.settlement!.economy!.correction = { reason: 'food per person has been below .25 for 2 years (now .1).', metric: 'food per person', value: .1, requested: { year: 6, season: 0 }, kinds: [], trigger: 'bounds', resources: ['food'] };
  };
  const { world } = game('population', undefined, asking);
  const founding = Object.values(world().people!).filter(person => !person.parents.length && !person.id.startsWith('h-arrivals-')).length;
  const view = worldTurnView(world()) as ReturnType<typeof worldTurnView> & { population?: Record<string, number> };
  assert.deepEqual(view.population, { livingNow: Object.values(world().people!).filter(person => person.alive).length, atFounding: founding, newcomers: 1, recentYears: 5, birthsInRecentYears: 2, deathsInRecentYears: 1 });
  const food = view.correction!.facts[0] as Record<string, unknown>;
  const resource = world().codexResources!.food;
  assert.equal(food.regrowsPerYearAcrossLand, Math.round(resource.regrowth * resource.zones.length * 4 * 100) / 100);
  assert.equal(food.eatenPerYear, (food.people as number) * 4);
  assert.deepEqual(food.population, view.population);
});

// ---------------------------------------------------------------- 3. a resource blocking most stalled builds reaches the world (E22, E28)

/** Six builds in the window, each folded into a stalled build that still waits on reeds (as the 46 merged builds of live run 1e843c). */
const folded = (world: World) => {
  world.settlementProjects!['project:old'] = stalledOnReeds('project:old', 'ari', 30);
  for (let index = 1; index <= 6; index++) {
    const id = 'project:fold:' + index;
    world.settlementProjects![id] = project(id, { sponsor: 'ari', object: 'another hall ' + index, status: 'merged', resumes: 'project:old' });
    world.settlement!.economy!.initiatives = [...(world.settlement!.economy!.initiatives ?? []), { project: id, year: 0 }];
  }
};

test('builds folded into a stalled one count by what it waits on, so the monitor asks the world to revise reeds, and a regrowth and yield correction of reeds is applied (v8)', () => {
  const { world, until, play, scenes } = game('folded', undefined, folded);
  const findings = treadmillFindings(world());
  assert.deepEqual(findings.map(item => item.metric), [treadmillBounds.metric + 'waiting on reeds']);
  assert.deepEqual(findings[0].resources, ['reeds']);
  until(0, 3);
  const correction = world().settlement!.economy!.correction!;
  assert.equal(correction.trigger, 'treadmill');
  assert.deepEqual(correction.resources, ['reeds']);
  until(1, 0);
  const view = worldTurnView(world());
  assert.equal(view.correction?.facts[0].resource, 'reeds', 'the world sees the facts about reeds');
  const before = world().codexResources!.reeds;
  const revise: WorldTurn = { events: [], note: 'Reed beds.', corrections: [{ entry: 'resource', id: 'reeds', reason: 'The reed beds regrow and yield more than first written.',
    outputs: null, inputs: null, upkeep: null, wear: null, capacity: null, regrowth: before.regrowth + 4, wild: (before.wild ?? [0, 0, 0, 0]).map(value => value + 1), spoilage: null }] };
  while (world().settlement!.economy!.correction && scenes.length < 200) play({ worldTurn: revise });
  assert.equal(world().codexResources!.reeds.regrowth, before.regrowth + 4);
  assert.deepEqual(world().codexResources!.reeds.wild, (before.wild ?? [0, 0, 0, 0]).map(value => value + 1));
  const breach = world().settlement!.monitor!.breaches.find(item => item.metric === treadmillBounds.metric + 'waiting on reeds')!;
  assert.equal(breach.corrected, true);
  assert.deepEqual(breach.changed, ['rev:codexResources:reeds:2']);
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

test('a food stall correction may raise food regrowth too, and a correction of another resource is declined (E28, v8)', () => {
  const foodStall = (world: World) => {
    world.settlementProjects!['project:old'] = project('project:old', { sponsor: 'ari', object: 'a smokehouse',
      stall: { reason: 'waiting on food', waitingOn: ['food'], since: { year: 0, season: 0 }, touched: { year: 0, season: 0 } } });
    for (let index = 1; index <= 6; index++) {
      const id = 'project:fold:' + index;
      world.settlementProjects![id] = project(id, { sponsor: 'ari', object: 'another smokehouse ' + index, status: 'merged', resumes: 'project:old' });
      world.settlement!.economy!.initiatives = [...(world.settlement!.economy!.initiatives ?? []), { project: id, year: 0 }];
    }
  };
  const { world, until, play, scenes } = game('folded-food', undefined, foodStall);
  until(0, 3);
  assert.deepEqual(world().settlement!.economy!.correction!.resources, ['food']);
  until(1, 0);
  const regrowth = world().codexResources!.food.regrowth;
  const turn: WorldTurn = { events: [], note: 'Food.', corrections: [
    { entry: 'resource', id: 'timber', reason: 'Timber too.', outputs: null, inputs: null, upkeep: null, wear: null, capacity: null, regrowth: 9, wild: null, spoilage: null },
    { entry: 'resource', id: 'food', reason: 'Wild food regrows faster for the people here.', outputs: null, inputs: null, upkeep: null, wear: null, capacity: null, regrowth: regrowth + 3, wild: null, spoilage: null }] };
  while (world().settlement!.economy!.correction && scenes.length < 200) play({ worldTurn: turn });
  assert.equal(world().codexResources!.food.regrowth, regrowth + 3);
  assert.equal(world().codexResources!.timber.version, 1, 'timber is not what the request concerns');
  assert.ok(scenes.flatMap(scene => scene.events).some(event => event.title === 'Correction declined: timber'));
});

test('on profile v7 the folded builds stay hidden from the monitor (recorded runs replay unchanged)', () => {
  const { world } = game('folded-v7', v7, folded);
  assert.deepEqual(treadmillFindings(world()), []);
});

// ---------------------------------------------------------------- 4. an agreed project resumes once its materials are in hand (E33)

/** Ari's household agreed a repair of its camp that stalled waiting on 8 reeds; it holds none and now puts every hand on reeds. */
const repairOnReeds = (world: World) => {
  const camp = 'place:camp:h-ari';
  world.households!['h-ari'].stocks.reeds = 0;
  world.households!['h-ari'].labour = [{ target: 'reeds', share: 'all' }];
  world.settlementProjects!['project:mend'] = project('project:mend', { sponsor: 'ari', object: 'mend our camp', verb: 'repair', place: camp,
    terms: terms({ verb: 'repair', object: 'mend our camp', people: ['ari'], place: camp }),
    ruling: { source: 'scripted', ruling: ruling({ cost: { stocks: [{ stock: 'reeds', amount: 8 }], labor: 1 } }), adjusted: { success: 100, partial: 0, failure: 0 } },
    stall: { reason: 'waiting on reeds', waitingOn: ['reeds'], since: { year: 0, season: 0 }, touched: { year: 0, season: 0 } } });
};

test('a project stalled on reeds resumes by itself once its household has gathered the reeds, reusing its ruling (v8)', () => {
  const { world, play, scenes } = game('resume', undefined, repairOnReeds);
  for (let guard = 0; guard < 40 && world().settlementProjects!['project:mend'].status === 'stalled'; guard++) play();
  const mend = world().settlementProjects!['project:mend'];
  assert.notEqual(mend.status, 'stalled', 'it resumed');
  assert.equal(mend.stall, null);
  assert.equal(mend.ruling!.source, 'scripted', 'the same ruling: no new world call');
  assert.ok(scenes.flatMap(scene => scene.events).some(event => event.title === 'Resumed: mend our camp' && /^1 season, 8 reeds/.test(event.detail)), 'it paid the 8 reeds then (A18, v11: "1 season")');
  assert.ok(world().places!['place:camp:h-ari'].history.some(line => line.kind === 'resumed' && /^Resumed: materials now in hand; /.test(line.text)));
  assert.ok(!scenes.flatMap(scene => scene.events).some(event => event.title.startsWith('World ruling: mend')), 'no new ruling');
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

test('on profile v7 a stalled project waits for a new agreed build, however much its household holds', () => {
  const { world, play } = game('resume-v7', v7, repairOnReeds);
  for (let guard = 0; guard < 40 && world().settlementProjects!['project:mend'].status === 'stalled'; guard++) play();
  assert.ok(world().households!['h-ari'].stocks.reeds >= 8, 'the reeds were in hand');
  assert.equal(world().settlementProjects!['project:mend'].status, 'abandoned', 'it never resumed, and E19 gave it up');
  assert.ok(!world().places!['place:camp:h-ari'].history.some(line => line.kind === 'resumed'));
});
