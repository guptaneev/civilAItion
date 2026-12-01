import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { foodPerPerson, seasonsPerYear, wave10ProfileVersion, wave11ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { allocateLabour, handsOf, leanCarry, subsistenceReserve } from '../packages/sim/settlement-economy.ts';
import { residentView } from '../packages/sim/settlement-views.ts';

// Wave 11 (E31 looks ahead, profile v13). Live v12 runs (scratchpad v12a/v12b, four 25-year studies) were short of food
// in 80 to 88% of years while the wild food pools sat nearly full (river-meadow 76 of 84, riverbank 78 of 84). The food
// target was listed in every household's view (the study helper read a field the view does not have). Of the short
// household-seasons, 57 of 72 and 36 of 45 fell in winter, and in every one the household's whole hands on food could not
// gather that season's eating: one worker gathers 1.1 food in winter against 2.7 in spring. E31 reserved hands for one
// season's eating less the food held, so nothing was ever put by for winter. Replaying the two runs' states from years 3,
// 8 and 13 for ten years with their own labour plans: v12 short in 8 to 10 of 10 years; v13 in 0 to 9 (every shortage left
// is a household whose hands cannot feed its members even with every hand on food all year).

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const v12 = { id: 'default', version: String(wave10ProfileVersion) };

/** Plans that name no food at all, a codex whose winter yields no food, and no food in hand at the year's start. */
const leanWinter = (world: World) => {
  world.codexResources!.food.wild = [3, 3, 3, 0];
  for (const house of Object.values(world.households!)) {
    house.labour = [{ target: 'timber', share: 'all' }];
    house.stocks = { ...house.stocks, food: 0 };
  }
};
/** As `leanWinter`, with the clock at autumn: the season before the lean one. */
const autumn = (world: World) => { leanWinter(world); world.settlement!.clock.season = 2; };

function game(seed: string, profile?: { id: string; version: string }, edit?: (world: World) => void) {
  const first = initialSettlement(seed, { years: 6, hazard: 'calm', founders: defaultFounders, startingStocks: { food: 0, timber: 40, stone: 0, reeds: 0, clay: 5, tools: 2 }, ...(profile ? { profile } : {}) });
  edit?.(first);
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: empty, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return scenes.at(-1)!;
  };
  /** Plays until `seasons` seasons have run. */
  const through = (seasons: number) => { for (let guard = 0; guard < 400 && world().settlement!.counters.seasons < seasons; guard++) play(); };
  return { scenes, world, play, through };
}
/** Household-seasons someone went short in, by season of the year: a scene's unmet food is its last season's (routine seasons run in batches). */
const shortBySeason = (scenes: Scene[]) => {
  const short = Array.from({ length: seasonsPerYear }, () => 0);
  for (let index = 1; index < scenes.length; index++) {
    const before = scenes[index - 1].state.settlement!, after = scenes[index].state.settlement!;
    if (after.counters.seasons === before.counters.seasons) continue;
    short[(after.clock.season + seasonsPerYear - 1) % seasonsPerYear] += Object.values(scenes[index].state.households!).filter(house => house.unmet > 0).length;
  }
  return short;
};

// ---------------------------------------------------------------- the profile

test('profile v13 is current; v12 is archived verbatim; v13 changes no instruction text', () => {
  // Wave 12 moved the current profile to v14 (tests/settlement-w12-causes.test.ts); v13 stays archived as default@13.json.
  assert.ok(Number(defaultProfileRef.version) >= wave11ProfileVersion);
  // v12 as it was current at the wave-10 commit (7655d27).
  const head = execFileSync('git', ['show', '7655d27:packages/scenarios/profiles/default.json'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '12');
  assert.equal(readFileSync(new URL('../packages/scenarios/profiles/default@12.json', import.meta.url), 'utf8'), head);
  const now = loadProfile('default', '13'), before = loadProfile('default', '12');
  for (const field of ['residentInstructions', 'worldRulingInstructions', 'worldTurnInstructions', 'narratorInstructions', 'compilerInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const)
    assert.deepEqual(now[field], before[field], field);
});

// ---------------------------------------------------------------- E31 looks ahead to the lean season

test('a household whose plan names no food and whose winter yields none eats through winter on v13 and goes short on v12; replay verifies', () => {
  const runs = Object.fromEntries((['13', '12'] as const).map(version => {
    const run = game('lean-winter', { id: 'default', version }, leanWinter);
    assert.equal(run.world().settlement!.profile!.version, version);
    run.through(seasonsPerYear);
    assert.equal(run.world().settlement!.clock.year, 1, 'a whole year ran');
    assert.equal(compareReplays(run.scenes).valid, true, 'replay verifies (v' + version + ')');
    return [version, run];
  }));
  const v13Short = shortBySeason(runs['13'].scenes), v12Short = shortBySeason(runs['12'].scenes);
  assert.ok(v12Short[seasonsPerYear - 1] > 0, 'v12 goes short in winter: ' + JSON.stringify(v12Short));
  assert.deepEqual(v13Short, [0, 0, 0, 0], 'v13: nobody goes short in any season');
  // The plans still name no food: the hands on food are E31's, counted.
  for (const house of Object.values(runs['13'].world().households!)) assert.deepEqual(house.labour, [{ target: 'timber', share: 'all' }]);
  const fallbacks = runs['13'].world().settlement!.fallbacks!.E31;
  assert.ok(fallbacks && fallbacks.fired > 0, 'counted when it changed an allocation');
  // Every hand beyond the lean reserve is the plan's: the warm seasons still put hands on timber.
  assert.ok(runs['13'].scenes.some(scene => Object.values(scene.state.households!).some(house => (house.stocks.timber ?? 0) > 40)), 'timber was gathered too');
});

test('v13 reserves for this season and the carry into the lean season; with no lean season ahead it is v12\'s reserve', () => {
  const { world } = game('lean-reserve', undefined, autumn);
  const house = world().households!['h-cato'];
  const hands = handsOf(world(), house), eats = house.members.filter(id => world().people![id].alive).length * foodPerPerson;
  const keeps = 1 - world().codexResources!.food.spoilage;
  // Autumn: winter yields nothing, and spring and summer feed the household by themselves. Worked back from the year's end,
  // the household must start winter holding winter's eating; autumn's hands gather autumn's eating and that, after spoilage.
  const rate = 3;
  assert.ok(Math.abs(leanCarry(world(), house, hands) - eats) < .01, leanCarry(world(), house, hands) + ' vs ' + eats);
  const reserve = subsistenceReserve(world(), house, hands)!;
  assert.equal(reserve.target, 'food');
  assert.ok(Math.abs(reserve.hands - Math.min(hands, Math.ceil((eats + eats / keeps) / rate * 100) / 100)) < .011, JSON.stringify(reserve));
  assert.ok(reserve.hands > eats / rate + .1, 'more than one season of eating');
  const older = game('lean-reserve', v12, autumn);
  assert.ok(Math.abs(subsistenceReserve(older.world(), older.world().households!['h-cato'], hands)!.hands - Math.ceil(eats / rate * 100) / 100) < .011, 'v12 covers only this season');
  assert.equal(allocateLabour(world(), house, hands).subsistence, reserve.hands);
  // A year with no lean season: the carry is zero and the reserve is v12's (next season's eating less the food held).
  const even = game('lean-even', undefined, item => { leanWinter(item); item.codexResources!.food.wild = [3, 3, 3, 3]; });
  const flat = even.world().households!['h-cato'];
  assert.equal(leanCarry(even.world(), flat, hands), 0);
  const olderEven = game('lean-even', v12, item => { leanWinter(item); item.codexResources!.food.wild = [3, 3, 3, 3]; });
  assert.deepEqual(subsistenceReserve(even.world(), flat, hands), subsistenceReserve(olderEven.world(), olderEven.world().households!['h-cato'], hands));
});

test('the view lists food first with what one worker gathers each season, and the food to carry into the lean season (v13 only)', () => {
  const read = (world: World) => residentView(world, { id: 'v', person: 'cato', seat: 'seat-3', reasons: [] }).household as unknown as {
    labourTargets: { target: string; perWorkerThisSeason: { resource: string; amount: number }[]; perWorkerBySeason?: number[] }[]; foodToCarryForLeanSeasons?: number; handsToFoodFirst?: number; subsistenceHands?: number };
  // Resources that sort before food fill the view's cap of 16 targets: v12 lists by id and leaves food out; v13 lists it first.
  const crowd = (world: World) => {
    autumn(world);
    for (let index = 0; index < 20; index++) world.codexResources!['berry' + String(index).padStart(2, '0')] = { ...structuredClone(world.codexResources!.timber), id: 'berry' + String(index).padStart(2, '0'), name: 'Berry ' + index };
  };
  const now = read(game('lean-view', undefined, crowd).world()), before = read(game('lean-view', v12, crowd).world());
  assert.equal(now.labourTargets[0].target, 'food');
  assert.deepEqual(now.labourTargets[0].perWorkerBySeason, [3, 3, 3, 0]);
  assert.deepEqual(now.labourTargets[0].perWorkerThisSeason, [{ resource: 'food', amount: 3 }]);
  assert.ok((now.foodToCarryForLeanSeasons ?? 0) > 0 && (now.subsistenceHands ?? now.handsToFoodFirst ?? 0) > 0);
  assert.ok(!before.labourTargets.some(item => item.target === 'food'), 'v12 cut food at the cap');
  assert.equal(before.foodToCarryForLeanSeasons, undefined);
  assert.ok(before.labourTargets.every(item => item.perWorkerBySeason === undefined));
});
