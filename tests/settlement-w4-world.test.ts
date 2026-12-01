import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, CallResult, KindDraft, ResidentTurn, SettlementInput, WorldRuling } from '../packages/contracts/settlement.ts';
import { physicalEffectKinds, worldRulingProviderSchema, worldRulingSchema } from '../packages/contracts/settlement.ts';
import { providerSchema, shapeName } from '../packages/agency/provider.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { foodBalance, labourOptions } from '../packages/sim/settlement-needs.ts';
import { validateRuling } from '../packages/sim/settlement-world.ts';
import { residentView, rulingView } from '../packages/sim/settlement-views.ts';
import { loadProfile } from '../packages/sim/settlement-profiles.ts';
import { rejectionsToStall, rulingRepairs, wave4ProfileVersion } from '../packages/sim/settlement-laws.ts';

// Wave 4 (W4-world). Live check 3: the world's rulings failed validation (stock effects naming the household, effect kinds
// such as "shelter" or "place", kinds holding "people"), two rejections stalled the project, residents re-proposed the
// same shelters for years, no producing kind was ever written, and households living away from the food zones saw no
// food labour target at all. These tests hold the fixes: a provider shape that makes the valid ruling the easy one, a
// repair ask with the exact problems before a rejection counts (E29), producing kinds written on request, food facts
// residents can read, and never-built sites marked as such.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const kind = (patch: Partial<KindDraft> & Pick<KindDraft, 'id' | 'name'>): KindDraft => ({ renderFamily: 'workshop', description: '', cost: [{ resource: 'timber', amount: 2 }], labor: 2, seasons: 1,
  upkeep: [{ resource: 'timber', amount: 1 }], wear: .005, capacity: 10, holds: [], preserves: 0, operators: 0, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [],
  vulnerability: [], repair: .5, ...patch });
const ruling = (draft: KindDraft | null, patch: Partial<WorldRuling> = {}): WorldRuling => ({ feasible: true, reason: 'Within reach.', objectClass: draft?.id ?? 'thing', archetype: draft?.renderFamily ?? 'workshop',
  seasons: 1, cost: { stocks: [], labor: 2 }, odds: { success: 100, partial: 0, failure: 0 }, capacity: draft?.capacity ?? 0, effects: [], risks: [], kind: null, newKind: draft, newResources: null, ...patch });
const ok = (value: WorldRuling): CallResult<WorldRuling> => ({ value, attempts: [1], source: 'scripted' });
const rich = { food: 30, timber: 40, stone: 40, reeds: 10, clay: 5, tools: 2 };

type Turns = Record<string, Partial<ResidentTurn> & { labour?: { target: string; share: 'some' | 'most' | 'all' }[] | null }>;
type Options = { ruling?: (key: string, world: World) => CallResult<WorldRuling> | undefined };
function game(seed: string, profile?: { id: string; version: string }) {
  const first = initialSettlement(seed, { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: rich, ...(profile ? { profile } : {}) });
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}, options: Options = {}): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    if (Object.keys(turns).length && plan.kind === 'season') { play({}, options); return play(turns, options); }
    const rulings = plan.kind === 'season' ? plan.rulings.flatMap(request => { const result = options.ruling?.(request.key, previous.state); return result ? [[request.key, result] as const] : []; }) : [];
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] } as ResidentTurn, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(rulings), ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return scenes.at(-1)!;
  };
  /** Plays season scenes until no project awaits a ruling (or `limit` scenes), answering rulings with `answer`. */
  const settle = (answer: Options['ruling'], limit = 12) => {
    for (let index = 0; index < limit && Object.values(world().settlementProjects ?? {}).some(item => item.status === 'awaiting_ruling'); index++) play({}, { ruling: answer });
  };
  return { scenes, world, play, settle };
}
const projectOf = (world: World, sponsor: string) => Object.values(world.settlementProjects!).filter(item => item.sponsor === sponsor).sort((a, b) => a.id.localeCompare(b.id)).at(-1)!;
const pendingRequest = (world: World, sponsor: string) => {
  const project = projectOf(world, sponsor);
  return { id: 'probe', key: project.key, projects: [project.id] };
};

// ---------------------------------------------------------------- 1. the provider shape makes the valid ruling the easy one

test('the world-ruling provider shape offers only physical effect kinds and says what targets, holdings and costs may name', () => {
  assert.equal(shapeName('world_ruling'), 'civil_world_ruling_v5');
  const schema = JSON.stringify(providerSchema('world_ruling'));
  for (const effect of physicalEffectKinds) assert.ok(schema.includes('"' + effect + '"'), effect + ' is offered');
  assert.match(schema, /sponsor's household/, 'stock targets are described');
  assert.match(schema, /Never people/, 'holds names resources only');
  assert.match(schema, /work is `labor`, never a resource|Work is `labor`/, 'costs name resources, work is labor');
  const answer = ruling(null, { effects: [{ kind: 'shelter', target: null, stock: null, amount: 4, seasons: null }] });
  assert.equal(worldRulingProviderSchema.safeParse(answer).success, false, 'an effect kind the validator refuses cannot be written');
  assert.equal(worldRulingProviderSchema.safeParse({ ...answer, newTechniques: null, effects: [{ kind: 'stock', target: null, stock: 'food', amount: 2, seasons: null }] }).success, true);
  // Recorded answers (any effect kind, as older shapes allowed) still parse, so saves replay.
  assert.equal(worldRulingSchema.safeParse(answer).success, true);
});

test('profile v6 tells the world what the validator accepts, that a rejected answer comes back to repair, and that worked kinds make outputs; v5 is archived verbatim', () => {
  const v6 = loadProfile('default', String(wave4ProfileVersion)), v5 = loadProfile('default', '5');
  for (const phrase of [/capacity, condition, yield, storage, stock, duration, risk, skill/, /never people/, /work is `labor`/, /`rejected`/, /workers \(operators\) and per-season outputs/, /sponsor's household/])
    assert.match(v6.worldRulingInstructions, phrase);
  assert.doesNotMatch(v5.worldRulingInstructions, /`rejected`/);
  assert.equal(v6.residentInstructions, v5.residentInstructions, 'the resident text is unchanged');
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@5.json', import.meta.url), 'utf8')).version, '5');
});

test('a stock effect may deliver to the sponsor’s household (profile v6); other households and people stay refused, and v5 runs keep the old rule', () => {
  const { world, play } = game('stock-target');
  play({ dara: { initiative: terms({ verb: 'explore', object: 'the high ground', people: ['dara'], zone: 'high-ground' }) } });
  const toDara = ruling(null, { objectClass: 'explore', archetype: 'path', capacity: 0, effects: [{ kind: 'stock', target: 'h-dara', stock: 'stone', amount: 2, seasons: null }] });
  assert.deepEqual(validateRuling(world(), toDara, { verb: 'explore', people: 1, household: 'h-dara' }), []);
  const toAri = { ...toDara, effects: [{ kind: 'stock', target: 'h-ari', stock: 'stone', amount: 2, seasons: null }] };
  const problems = validateRuling(world(), toAri, { verb: 'explore', people: 1, household: 'h-dara' });
  assert.match(problems.join(' '), /targets a person or household.*may name the sponsor's household h-dara/);
  const old = initialSettlement('stock-target-v5', { years: 12, hazard: 'calm', founders: defaultFounders, profile: { id: 'default', version: '5' } });
  assert.deepEqual(validateRuling(old, toDara, { verb: 'explore', people: 1, household: 'h-dara' }), ['Effect "stock" targets a person or household; rulings act on places and stocks.'], 'recorded v5 runs replay with the v5 rule and wording');
  // The explore succeeds and its stone reaches Dara's household.
  const g = game('stock-target-2');
  g.play({ dara: { initiative: terms({ verb: 'explore', object: 'the high ground', people: ['dara'], zone: 'high-ground' }) } });
  const before = g.world().households!['h-dara'].stocks.stone ?? 0;
  g.settle(() => ok(toDara));
  for (let index = 0; index < 4 && projectOf(g.world(), 'dara').status === 'building'; index++) g.play();
  assert.equal(projectOf(g.world(), 'dara').status, 'succeeded');
  const finished = g.scenes.findIndex(scene => projectOf(scene.state, 'dara')?.status === 'succeeded');
  const stocks = (index: number) => g.scenes[index].state.households!['h-dara'].stocks.stone ?? 0;
  // With no labour plan nobody gathers stone, so the explore's effect is the whole change in the scene it finished.
  assert.equal(stocks(finished) - stocks(finished - 1), 2, 'the stone reached Dara’s household');
  assert.ok(stocks(finished) >= before + 2);
});

// ---------------------------------------------------------------- 2. a rejected ruling is repaired before it counts (E29)

test('a rejected ruling is re-asked once with its exact problems and answer in the view, and a repaired shelter is built (E29)', () => {
  const { world, play, scenes } = game('repair');
  play({ cato: { initiative: terms({ verb: 'build', object: 'a steadier shelter for our household', people: ['cato'], zone: 'terrace' }) } });
  // The live failure: people in `holds`, a shelter effect, and relieves shelter with the people in holds instead of capacity.
  const broken = ruling(kind({ id: 'steadier-shelter', name: 'Steadier shelter', renderFamily: 'dwelling', holds: ['people'], capacity: 0, relieves: ['shelter'] }),
    { effects: [{ kind: 'shelter', target: 'h-cato', stock: null, amount: 4, seasons: null }] });
  const views: ReturnType<typeof rulingView>[] = [];
  const answers = [broken, ruling(kind({ id: 'steadier-shelter', name: 'Steadier shelter', renderFamily: 'dwelling', capacity: 5, relieves: ['shelter'] }))];
  let asked = 0;
  const answer = (_key: string, current: World) => { views.push(rulingView(current, pendingRequest(current, 'cato'))); return ok(answers[Math.min(asked++, answers.length - 1)]); };
  play({}, { ruling: answer });
  const project = projectOf(world(), 'cato');
  assert.equal(project.status, 'awaiting_ruling', 'a first rejection does not count toward the stall');
  assert.equal(project.rejections, 0);
  assert.equal(project.repairs, rulingRepairs);
  assert.equal(world().settlement!.counters.rulingRepairs, 1, 'the repair ask is counted');
  const problems = project.rejected!.problems.join(' ');
  for (const pattern of [/holds unknown resource people; holds names codex resource ids only; people it shelters are its capacity/, /relieves shelter but shelters no one; set capacity/,
    /Effect kind "shelter" is not a physical effect; an effect kind is one of capacity, condition/, /targets a person or household/]) assert.match(problems, pattern);
  play({}, { ruling: answer });
  assert.equal(asked, 2, 'asked again in the next season scene');
  const shown = views[1];
  assert.deepEqual(shown.rejected?.problems, project.rejected!.problems, 'the second view carries the exact problems');
  assert.deepEqual(shown.rejected?.yourAnswer, broken, 'and the rejected answer');
  assert.deepEqual(shown.effectTargets, { self: project.place, household: 'h-cato', places: [project.place] });
  assert.equal(views[0].rejected, undefined, 'the first ask has nothing to repair');
  const built = projectOf(world(), 'cato');
  assert.equal(built.kind, 'steadier-shelter');
  assert.ok(['building', 'succeeded'].includes(built.status), built.status);
  assert.equal(world().codexKinds!['steadier-shelter'].capacity, 5);
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

test('a ruling still broken after the repair ask counts toward the stall, and the stall line says why', () => {
  const { world, play } = game('repair-fails');
  play({ cato: { initiative: terms({ verb: 'build', object: 'a windbreak', people: ['cato'], zone: 'terrace' }) } });
  const broken = ruling(kind({ id: 'windbreak', name: 'Windbreak', renderFamily: 'wall', capacity: 0, relieves: ['shelter'] }));
  let asked = 0;
  for (let index = 0; index < 10 && projectOf(world(), 'cato').status === 'awaiting_ruling'; index++) play({}, { ruling: () => { asked++; return ok(broken); } });
  const project = projectOf(world(), 'cato');
  assert.equal(asked, rulingRepairs + rejectionsToStall, 'one repair ask, then the counted rejections');
  assert.equal(project.status, 'stalled');
  assert.match(project.stall!.reason, /^the world could not rule on it \(Kind windbreak relieves shelter but shelters no one; set capacity/);
  assert.match(world().places![project.place!].history.at(-1)!.text, /shelters no one/, 'the site’s history says why');
});

test('runs recorded on profile v5 keep the wave-3 stall: two rejections, no repair ask, no problems in the view', () => {
  const { world, play } = game('repair-v5', { id: 'default', version: '5' });
  play({ cato: { initiative: terms({ verb: 'build', object: 'a windbreak', people: ['cato'], zone: 'terrace' }) } });
  const broken = ruling(kind({ id: 'windbreak', name: 'Windbreak', renderFamily: 'wall', capacity: 0, relieves: ['shelter'] }));
  let asked = 0;
  for (let index = 0; index < 10 && projectOf(world(), 'cato').status === 'awaiting_ruling'; index++) play({}, { ruling: () => { asked++; return ok(broken); } });
  assert.equal(asked, rejectionsToStall);
  const project = projectOf(world(), 'cato');
  assert.equal(project.stall!.reason, 'the world could not rule on it');
  assert.equal(project.rejected, undefined);
  assert.equal(world().settlement!.counters.rulingRepairs, undefined);
});

// ---------------------------------------------------------------- 2b. a field-like request yields a producing kind

test('a request for a worked food place yields a producing kind: validated, built, listed as work with its yield, and making food', () => {
  const { world, play, settle, scenes } = game('field');
  const view = (() => {
    play({ ari: { initiative: terms({ verb: 'build', object: 'a tilled field', people: ['ari'], zone: 'clearing' }) } });
    return rulingView(world(), pendingRequest(world(), 'ari'));
  })();
  // What the view gives the world to write it: the bounds per worker and the terrain baseline.
  assert.ok(view.bounds.outputPerWorker > view.codex.baseline.wildFoodPerWorker, 'a worked kind may out-produce gathering, within the bounds');
  const field = kind({ id: 'tilled-field', name: 'Tilled field', renderFamily: 'field', cost: [{ resource: 'timber', amount: 2 }], capacity: 0, operators: 2,
    outputs: [{ resource: 'food', amount: Math.floor(view.bounds.outputPerWorker * 2) }], seasonal: [.5, 1, 1.5, 0], relieves: ['food'], skills: ['farming'] });
  assert.deepEqual(validateRuling(world(), ruling(field), { verb: 'build', people: 1, household: 'h-ari' }), []);
  settle(() => ok(ruling(field)));
  for (let index = 0; index < 6 && projectOf(world(), 'ari').status === 'building'; index++) play();
  const project = projectOf(world(), 'ari');
  assert.equal(project.status, 'succeeded');
  const place = world().places![project.place!];
  assert.equal(place.kind, 'tilled-field');
  const work = labourOptions(world(), 'h-ari').find(item => item.target === place.id)!;
  assert.ok(work, 'the field is a labour target');
  assert.equal(work.workers, 2);
  play({ ari: { labour: [{ target: place.id, share: 'some' }, { target: 'food', share: 'all' }] } });
  while (world().settlement!.clock.season !== 1) play();
  assert.ok(foodBalance(world(), 'h-ari').produced > 0, 'the food facts count what the field makes');
  const before = Object.values(place.produced ?? {}).reduce((sum, item) => sum + (item.food ?? 0), 0);
  play();
  const after = Object.values(world().places![place.id].produced ?? {}).reduce((sum, item) => sum + (item.food ?? 0), 0);
  assert.ok(after > before, 'a season of work there makes food (' + before + ' -> ' + after + ')');
  assert.equal(compareReplays(scenes).valid, true);
});

// ---------------------------------------------------------------- 3. the resident sees its food plainly

test('a household living away from the food sees food as a labour target with its yield, its hands on each target, and how short it will fall', () => {
  // Profile v6: from v7 on, subsistence first (E31) puts hands on food before this plan; tests/settlement-w5-consistency.test.ts covers that.
  const { world } = game('food-view', { id: 'default', version: String(wave4ProfileVersion) });
  const draft = structuredClone(world());
  // As in live check 3: food grows only by the river; Cato's household lives on the terrace and puts its hands on timber.
  draft.codexResources!.food = { ...draft.codexResources!.food, zones: ['river-meadow', 'riverbank'] };
  for (const [zone, pools] of Object.entries(draft.settlement!.economy!.pools)) if (!['river-meadow', 'riverbank'].includes(zone)) delete pools.food;
  draft.households!['h-cato'] = { ...draft.households!['h-cato'], stocks: { ...draft.households!['h-cato'].stocks, food: 0 }, labour: [{ target: 'timber', share: 'most' }, { target: 'stone', share: 'some' }] };
  const options = labourOptions(draft, 'h-cato');
  const food = options.find(item => item.target === 'food');
  assert.ok(food, 'food is a target though it grows elsewhere');
  assert.deepEqual(food!.zones, ['river-meadow', 'riverbank']);
  assert.ok(food!.perWorker[0].amount > 0, 'with what one worker gathers there');
  const view = residentView(draft, { id: 'v', person: 'cato', seat: 'seat-3', reasons: [] }).household;
  const keys = Object.keys(view);
  assert.equal(keys[keys.indexOf('stocks') + 1], 'foodNextSeason', 'the food facts come right after the stocks');
  assert.equal(view.foodNextSeason.held, 0);
  assert.equal(view.foodNextSeason.gathered, 0);
  assert.equal(view.foodNextSeason.plan, 'yours');
  assert.equal(view.foodNextSeason.shortBy, view.foodNextSeason.eaten, 'it says plainly how short the household falls under its own plan');
  assert.equal(view.foodNextSeason.endsWith, 0);
  assert.ok(view.hands > 0);
  const timber = view.labourTargets.find(item => item.target === 'timber')!;
  assert.ok(timber.handsNow > 0 && view.labourTargets.find(item => item.target === 'food')!.handsNow === 0, 'and where its hands are now');
  assert.doesNotMatch(JSON.stringify(view), /recommend|suggest|should|advice/i);
});

// ---------------------------------------------------------------- 4. never-built sites

test('a planned site abandoned before work started is marked as never standing, with its reason in its history (v6 only)', () => {
  for (const [profile, marked] of [[undefined, true], [{ id: 'default', version: '5' }, false]] as const) {
    const { world, play, settle } = game('never-stood', profile);
    play({ bryn: { initiative: terms({ verb: 'build', object: 'a tower to the clouds', people: ['bryn'], zone: 'clearing' }) } });
    settle(() => ok(ruling(null, { feasible: false, reason: 'Nothing here can bear it.' })));
    const project = projectOf(world(), 'bryn');
    const place = world().places![project.place!];
    assert.equal(project.status, 'infeasible');
    assert.equal(place.status, 'abandoned');
    assert.equal(!!place.neverStood, marked);
    assert.match(place.history.at(-1)!.text, /Ruled infeasible: Nothing here can bear it/);
  }
});
