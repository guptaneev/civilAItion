import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { CompiledEffect, EconomyState, Resource, ResidentTurn, RuleCompile, SettlementInput, WorldTurn } from '../packages/contracts/settlement.ts';
import { verbs } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { st, w } from '../packages/sim/settlement-core.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { correctionStep, departure, repairNeededBelow, wave11ProfileVersion, wave12ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { breachWay, hungerFacts, kindDirectionProblem, placeLife, resourceDirectionProblem } from '../packages/sim/settlement-economy.ts';
import { applyCompilations } from '../packages/sim/settlement-compiler.ts';
import { repairProblem, rulingKey, rulingKind } from '../packages/sim/settlement-world.ts';
import { yearEnd } from '../packages/sim/settlement-people.ts';
import { residentView, worldTurnView } from '../packages/sim/settlement-views.ts';
import { anchoredPhrases, maskView, reusedPhrases, viewNames } from './evals/settlement-gates.ts';
import type { InitiativeText } from './evals/settlement-gates.ts';
import { exampleObjects, literalsOf } from './evals/settlement-lint.ts';

// Wave 12 (profile v14). Root causes found in the final live v13 centuries (scratchpad century3.sqlite; report century3.log):
// 1. Prompt anchor. The phrases run 1's residents reused ("real wear shows" ×111, "when real wear" ×94, "when wear shows" ×92
//    of 1,106 initiatives) are in no profile, view key or engine string. A resident coined them in a rule ("...put upkeep
//    ahead of other work when wear shows"); the compiler restated each rule in its own words (who / what / when / breach),
//    and that restatement went to every resident as engine text: in each view's `rules[].compiled`, in the message that put
//    the form to its parties ("What: may use wood and reed ... only when real wear shows"), and the feedback quoted the
//    rule's words back ("The world found nothing in "..."", 46 times). From v14 a compiled form is shown as what the engine
//    enforces, and feedback names a rule by id (V4). `anchoredPhrases` fails any phrase of model-facing text that residents
//    reuse in more than 2% of initiatives; the fixture is run 1's initiatives.
// 2. Repair treadmill. 339 of run 1's 524 repair initiatives (180 of run 2's 303) were refused by E34 as sound (at 80% or
//    more): residents never saw the threshold, and condition falls each season while upkeep mends it once a year. The
//    founding dwelling wore 0.08 a season (0.11 at exposure 1); the treadmill monitor asked twice and the world lowered it
//    to 0.03 by year 6, after which E22 (which counts projects, not refused proposals) never fired again. From v14 each
//    place's life shows the threshold and the year-end condition with and without upkeep (V3, E34).
// 3. One kind. Residents asked for nothing but shelter: run 1's 23 builds and run 2's 12 of 13 were shelters or dwellings;
//    the one store ("plain store on the high ground", run 2 year 67) was refused because its proposer had taken the year's
//    initiative. Rulings made new kinds when asked (Small Shelter, Basic shelter cluster). The test below pins that a new
//    purpose gets a new kind and is never folded into an existing one.
// 4. Run 2's collapse. A world correction for food per person below 0.25 set food regrowth to 0.045 (from 40; its reason
//    said "adjusted upward"); the pools emptied within a year, and all eleven departures for hunger came in years 38 to 50.
//    Before it, no household went short at a season's end in the sampled years. E38 declines a correction that moves the
//    resource against its breach or cuts it below half in one step; P5's hunger departures need the land to be unable to
//    feed the household, and the household's hunger numbers are in its view.

const v13 = { id: 'default', version: String(wave11ProfileVersion) };
const v14 = { id: 'default', version: String(wave12ProfileVersion) };
const root = new URL('../', import.meta.url);
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const stocks = { food: 30, timber: 40, stone: 10, reeds: 10, clay: 5, tools: 2 };
const setup = (profile?: { id: string; version: string }, seed = 'w12') => initialSettlement(seed, { years: 30, hazard: 'calm', founders: defaultFounders, startingStocks: stocks, ...(profile ? { profile } : {}) });
const ctxOf = (world: World, input: Ctx['input'] = { kind: 'season', turns: {}, rulings: {} }): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input });
const effect = (patch: Partial<CompiledEffect> & Pick<CompiledEffect, 'kind'>): CompiledEffect => ({ from: null, to: null, resource: null, amount: null, place: null, skill: null, ...patch });
const fixture = JSON.parse(readFileSync(new URL('fixtures/settlement-anchor-v13-run1.json', import.meta.url), 'utf8')) as { initiatives: number; texts: InitiativeText[] };

// ---------------------------------------------------------------- the profile

test('profile v14 is current; v13 is archived verbatim; v14 changes no instruction text', () => {
  assert.ok(Number(defaultProfileRef.version) >= wave12ProfileVersion, 'v14 or later is current (v15 from wave 13)');
  const head = execFileSync('git', ['show', '524b641:packages/scenarios/profiles/default.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '13');
  assert.equal(readFileSync(new URL('packages/scenarios/profiles/default@13.json', root), 'utf8'), head);
  const now = loadProfile('default', '14'), before = loadProfile('default', '13');
  for (const field of ['residentInstructions', 'worldRulingInstructions', 'worldTurnInstructions', 'narratorInstructions', 'compilerInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const)
    assert.deepEqual(now[field], before[field], field);
  assert.equal(setup(v13).settlement!.profile!.version, '13');
  assert.equal(setup(v14).settlement!.profile!.version, '14');
});

// ---------------------------------------------------------------- 1. anchored phrases

test('the recorded run reuses the wear phrases in more than 2% of initiatives, and no profile or engine string carries them', () => {
  assert.equal(fixture.texts.reduce((sum, item) => sum + (item.count ?? 1), 0), fixture.initiatives);
  const reused = reusedPhrases(fixture.texts);
  for (const phrase of ['real wear shows', 'when wear shows', 'when real wear']) assert.ok(reused.some(item => item.phrase === phrase), phrase + ' is reused: ' + JSON.stringify(reused.slice(0, 8)));
  // Everything a model is handed in the engine's own words: the current profile and every string literal of the files that build views, feedback and messages.
  const files = ['views', 'threads', 'actions', 'economy', 'people', 'world', 'needs', 'compiler', 'core', 'profiles'].map(name => 'packages/sim/settlement-' + name + '.ts').filter(file => existsSync(new URL(file, root)));
  const engine = files.flatMap(file => literalsOf(readFileSync(new URL(file, root), 'utf8')).map(item => item.text));
  const handed = [...strings(loadProfile('default', defaultProfileRef.version)), ...engine];
  assert.deepEqual(anchoredPhrases(handed, fixture.texts), [], 'no phrase of the profile or the engine strings is reused in more than 2% of initiatives');
  // The check catches a phrase the moment model-facing text carries it.
  assert.deepEqual(anchoredPhrases([...handed, 'Repair only when real wear shows.'], fixture.texts).map(item => item.phrase).sort(), ['only when real', 'real wear shows', 'when real wear']);
  assert.deepEqual(exampleObjects(handed.join(' '), verbs).filter(hit => /wear/.test(hit)), []);
});

/** A world with Bryn's rule in force whose compiled form restates it in the compiler's words, as run 1's rule:210:34 was. */
function ruled(profile?: { id: string; version: string }) {
  const world = setup(profile);
  const text = "At Bryn's dwelling we take wood and reed only for real wear, and Bryn keeps the plain watch.";
  world.settlementRules!['rule:210:34'] = { id: 'rule:210:34', kind: 'agreement', text, terms: null, parties: ['bryn', 'dara'], places: [], zone: null, start: 0, end: null, thread: null, revisions: [],
    compiled: { who: "Bryn's household and Dara's household", what: 'may use wood and reed only when real wear shows; Bryn speaks up when wear shows', amount: 'all needed',
      when: 'only when real wear shows', breach: 'the parties decide', effects: [effect({ kind: 'stock_move_yearly', from: 'h-bryn', to: 'h-dara', resource: 'timber', amount: 1 })], acceptedBy: ['bryn', 'dara'] } };
  return { world, text };
}
/** A view's field names as words ("subsistenceHands": "subsistence hands"): the model reads them too. */
const keys = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keys) : value && typeof value === 'object'
  ? Object.entries(value).flatMap(([key, item]) => [key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(), ...keys(item)]) : [];
/** The view's own words: its field names and every string in it except what residents wrote (rule texts), with names and ids masked as the echo gate masks them. */
const ownWords = (world: World, view: unknown, authored: string[]) => [...keys(view), ...strings(view).filter(text => !authored.includes(text)).map(text => maskView(text, viewNames(world)))];

test('V4 (v14): a resident view shows a rule\'s compiled form as what the engine enforces; v13 restated the words and anchored residents on them', () => {
  const now = ruled(), before = ruled(v13);
  const viewNow = residentView(now.world, { id: 'turn:ari', person: 'ari', reasons: [] } as never), viewBefore = residentView(before.world, { id: 'turn:ari', person: 'ari', reasons: [] } as never);
  const ruleNow = viewNow.rules.find(rule => rule.id === 'rule:210:34')!, ruleBefore = viewBefore.rules.find(rule => rule.id === 'rule:210:34')!;
  assert.equal(ruleNow.text, now.text, 'the residents\' own words are still in the view');
  assert.deepEqual(ruleNow.compiled, { enforces: ["Bryn's household gives 1 timber to Dara's household every year"], decidingChanges: null });
  assert.match(String(ruleBefore.compiled), /What: may use wood and reed only when real wear shows/);
  assert.deepEqual(anchoredPhrases(ownWords(now.world, viewNow, [now.text]), fixture.texts), []);
  const anchoredBefore = anchoredPhrases(ownWords(before.world, viewBefore, [before.text]), fixture.texts).map(item => item.phrase);
  assert.ok(anchoredBefore.includes('real wear shows'), 'v13\'s restatement hands residents the phrase');
  assert.ok(anchoredBefore.includes('hands to food'), 'and v13\'s field name handsToFoodFirst a phrase residents wrote back ("first hands to food")');
});

test('V4 (v14): the compiled form is put to its parties as what is enforced, and compile feedback names the rule by id', () => {
  const compileOf = (profile: { id: string; version: string } | undefined, effects: CompiledEffect[]) => {
    const world = setup(profile);
    const text = 'We put reed to the dwelling when wear shows.';
    world.settlementRules!['rule:z'] = { id: 'rule:z', kind: 'agreement', text, terms: null, parties: ['bryn', 'dara'], places: [], zone: null, start: 0, end: null, thread: null, revisions: [],
      compile: { status: 'pending', key: 'compile:rule:z:r0:a1', attempts: 0, text, sponsor: 'bryn', thread: null, revision: null, reason: null, requested: { year: 0, season: 0 }, accepted: null, proposal: null } };
    const answer: RuleCompile = { who: 'Bryn and Dara', what: 'put reed to the dwelling only when real wear shows', amount: 'what is needed', when: 'when wear shows', breach: 'the parties decide', effects, note: '' };
    const ctx = ctxOf(world, { kind: 'round', turns: {}, rulings: {}, compilations: { 'compile:rule:z:r0:a1': { value: answer, attempts: [], source: 'scripted' } } });
    applyCompilations(ctx);
    return w(ctx);
  };
  const move = [effect({ kind: 'stock_move_yearly', from: 'h-bryn', to: 'h-dara', resource: 'reeds', amount: 1 })];
  const shown = compileOf(undefined, move), older = compileOf(v13, move);
  const first = (world: World) => strings(Object.values(world.threads!)[0]);
  assert.ok(Object.keys(shown.threads!).length === 1 && Object.keys(older.threads!).length === 1, 'the form is put to the parties');
  assert.ok(!first(shown).some(text => /What: |only when real wear shows/.test(text)), 'v14: no restatement: ' + JSON.stringify(first(shown)));
  assert.ok(first(shown).some(text => /The world compiled rule:z\. The engine will enforce: Bryn's household gives 1 reeds to Dara's household every year\./.test(text)), JSON.stringify(first(shown)));
  assert.ok(first(older).some(text => /What: put reed to the dwelling only when real wear shows/.test(text)), 'v13 restated the words');
  // A wording that compiles to nothing: the sponsor is told by rule id on v14, with the words quoted on v13.
  const nothing = compileOf(undefined, []), nothingBefore = compileOf(v13, []);
  assert.ok(nothing.people!.bryn.memory.feedback.some(item => item.text === 'The world found nothing in rule:z for the settlement to enforce; it stands as a record of what was said.'));
  assert.ok(nothingBefore.people!.bryn.memory.feedback.some(item => item.text.includes('nothing in "We put reed to the dwelling when wear shows."')));
});

// ---------------------------------------------------------------- 2. the repair treadmill

test('E34 and V3 (v14): a place\'s life shows below what condition a repair is taken up, and its condition at the year\'s end with and without upkeep', () => {
  const world = setup(v14);
  const camp = Object.values(world.places!)[0];
  camp.condition = .88;
  world.settlement!.clock.season = 1;
  const kind = world.codexKinds![camp.kind!];
  kind.wear = .03;
  camp.exposure = 1;
  const life = placeLife(world, camp)!;
  // 0.03 a season at exposure 1 (E8's 0.4): 0.042 a season, 0.168 a year; three seasons left this year: 0.754 unpaid, 0.922 paid.
  assert.equal(life.repairTakenUpBelow, Math.round(repairNeededBelow * 100));
  assert.deepEqual(life.conditionAtYearEnd, { upkeepPaid: 92, upkeepUnpaid: 75 });
  const view = residentView(world, { id: 'turn:ari', person: 'ari', reasons: [] } as never);
  assert.deepEqual(view.places.find(place => place.id === camp.id)!.life, life);
  assert.match(repairProblem(world, camp.id)!, /stands at 88% condition; there is nothing to repair yet \(condition under which a repair opens: 80%\)\.$/);
  const older = setup(v13);
  const oldCamp = Object.values(older.places!)[0];
  oldCamp.condition = .88;
  assert.equal('repairTakenUpBelow' in placeLife(older, oldCamp)!, false);
  assert.match(repairProblem(older, oldCamp.id)!, /there is nothing to repair yet\.$/);
});

// ---------------------------------------------------------------- 4. corrections move the resource the way the breach asks (E38)

const lowFood: NonNullable<EconomyState['correction']> = { reason: 'food per person has been below 0.25 for 2 years (now 0.2).', metric: 'food per person', value: .2, requested: { year: 33, season: 2 }, kinds: [], trigger: 'bounds', resources: ['food'] };
const highFood: NonNullable<EconomyState['correction']> = { ...lowFood, reason: 'food per person has been above 40 for 2 years (now 55).', value: 55 };
const woodStall: NonNullable<EconomyState['correction']> = { reason: '5 of 6 stalled builds waited on timber.', metric: 'treadmill: waiting on timber', value: .83, requested: { year: 3, season: 2 }, kinds: [], trigger: 'treadmill', resources: ['timber'] };

test('E38: the run-2 correction (food regrowth 40 to 0.045 for food per person below its bound) is declined; raising is not; the reverse holds above the bound; no cut below half', () => {
  const world = setup();
  const food: Resource = { ...world.codexResources!.food, regrowth: 40, wild: [5, 5, 4, 3], spoilage: .02 };
  assert.equal(breachWay(lowFood), 'up');
  assert.equal(breachWay(highFood), 'down');
  assert.equal(breachWay(woodStall), null);
  assert.match(resourceDirectionProblem(world, food, { ...food, regrowth: .045 }, lowFood)!, /below its bound: a correction may raise wild food's regrowth or wild yield or lower its spoilage, never the reverse \(now regrowth 40/);
  assert.ok(resourceDirectionProblem(world, food, { ...food, spoilage: .1 }, lowFood));
  assert.ok(resourceDirectionProblem(world, food, { ...food, wild: [5, 5, 4, 2] }, lowFood));
  assert.equal(resourceDirectionProblem(world, food, { ...food, regrowth: 44, spoilage: .01 }, lowFood), null);
  assert.ok(resourceDirectionProblem(world, food, { ...food, regrowth: 44 }, highFood));
  assert.equal(resourceDirectionProblem(world, food, { ...food, regrowth: 30 }, highFood), null);
  assert.match(resourceDirectionProblem(world, food, { ...food, regrowth: 12 }, highFood)!, new RegExp('no less than ' + correctionStep.minFactor));
  const timber = world.codexResources!.timber;
  assert.ok(resourceDirectionProblem(world, timber, { ...timber, regrowth: timber.regrowth * .4 }, woodStall), 'a cut below half is declined under any request');
  assert.equal(resourceDirectionProblem(world, timber, { ...timber, regrowth: timber.regrowth * .6 }, woodStall), null);
  // A kind that makes food may not make less of it while food is short.
  const field = { ...Object.values(world.codexKinds!)[0], outputs: [{ resource: 'food', amount: 4 }] };
  assert.ok(kindDirectionProblem(world, field, { ...field, outputs: [{ resource: 'food', amount: 2 }] }, lowFood));
  assert.equal(kindDirectionProblem(world, field, { ...field, outputs: [{ resource: 'food', amount: 5 }] }, lowFood), null);
  // The world sees the rule with the request.
  world.settlement!.economy!.correction = lowFood;
  const view = worldTurnView(world).correction as { rule?: string; oneStepFloor?: number };
  assert.match(view.rule ?? '', /asks for more of its resources: a correction may raise regrowth or wild yield or lower spoilage, never the reverse/);
  assert.equal(view.oneStepFloor, correctionStep.minFactor);
  const older = setup(v13);
  older.settlement!.economy!.correction = lowFood;
  assert.equal('oneStepFloor' in (worldTurnView(older).correction ?? {}), false);
});

function game(profile: { id: string; version: string } | undefined, edit: (world: World) => void) {
  const first = setup(profile, 'w12-correction');
  edit(first);
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (worldTurn: WorldTurn) => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: empty, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: worldTurn, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  };
  return { scenes, world, play };
}

test('E38 (v14): played through a world turn, the run-2 correction is declined on v14 and applied on v13; replay verifies', () => {
  const collapse: WorldTurn = { events: [], note: 'Food.', corrections: [{ entry: 'resource', id: 'food', reason: 'Food regrowth is being adjusted upward.', outputs: null, inputs: null, upkeep: null, wear: null, capacity: null, regrowth: .045, wild: null, spoilage: null }] };
  for (const [profile, declined] of [[undefined, true], [v13, false]] as const) {
    const run = game(profile, world => { world.settlement!.economy!.correction = { ...lowFood, requested: { year: 0, season: 0 } }; });
    const before = run.world().codexResources!.food.regrowth;
    for (let guard = 0; guard < 12 && run.scenes.length < 3; guard++) run.play(collapse);
    const declinedEvent = run.scenes.flatMap(scene => scene.events).find(event => event.title === 'Correction declined: ' + run.world().codexResources!.food.name);
    assert.equal(!!declinedEvent, declined, 'v' + (profile?.version ?? '14'));
    assert.equal(run.world().codexResources!.food.regrowth, declined ? before : .045);
    if (declinedEvent) assert.match(declinedEvent.detail ?? '', /below its bound/);
    assert.equal(compareReplays(run.scenes).valid, true, 'replay verifies');
  }
});

// ---------------------------------------------------------------- 4. hunger as a last resort (P5)

/** Every household short for four seasons this year with no food in hand; `barren` empties the land's food too. */
function hungry(profile: { id: string; version: string } | undefined, seed: string, barren: boolean) {
  const world = setup(profile, seed);
  for (const house of Object.values(world.households!)) { house.shortSeasons = 4; house.stocks = { ...house.stocks, food: 0 }; }
  if (barren) {
    world.codexResources!.food.regrowth = 0;
    for (const pools of Object.values(world.settlement!.economy!.pools)) if (pools.food !== undefined) pools.food = 0;
  }
  return world;
}
const leftForHunger = (profile: { id: string; version: string } | undefined, barren: boolean) => {
  let left = 0;
  for (let index = 0; index < 30; index++) {
    const world = hungry(profile, 'w12-hunger-' + index, barren);
    const ctx = ctxOf(world);
    yearEnd(ctx, st(world).clock.year);
    left += Object.values(w(ctx).people!).filter(person => person.left !== null && person.left !== undefined).length;
  }
  return left;
};

test('P5 (v14): hunger drives people away only when the household holds no food and the land cannot feed it; v13 let it whenever three seasons were short', () => {
  assert.ok(leftForHunger(v13, false) > 0, 'v13: short seasons alone drove people away');
  assert.equal(leftForHunger(undefined, false), 0, 'v14: with food on the land, nobody leaves for hunger');
  assert.ok(leftForHunger(undefined, true) > 0, 'v14: when the land cannot feed them, hunger still drives people away');
  const fed = hungry(undefined, 'w12-facts', false), barren = hungry(undefined, 'w12-facts', true);
  const facts = hungerFacts(fed, fed.households!['h-cato']);
  assert.equal(facts.shortSeasonsThisYear, 4);
  assert.equal(facts.foodHeld, 0);
  assert.equal(facts.eatenPerSeason, 3);
  assert.ok(facts.everyHandOnFoodGathersNextSeason >= facts.eatenPerSeason, JSON.stringify(facts));
  assert.equal(facts.landCannotFeed, false);
  assert.equal(hungerFacts(barren, barren.households!['h-cato']).landCannotFeed, true);
  // The household sees its hunger as numbers, and the short seasons after which hunger may drive someone away.
  const view = residentView(fed, { id: 'turn:cato', person: 'cato', reasons: [] } as never).household as { hunger?: Record<string, number> };
  assert.deepEqual(view.hunger, { shortSeasonsThisYear: 4, foodHeld: 0, eatenPerSeason: 3, everyHandOnFoodGathersNextSeason: facts.everyHandOnFoodGathersNextSeason, leaveAfterShortSeasons: departure.hungerSeasons });
  assert.equal('hunger' in residentView(hungry(v13, 'w12-facts', false), { id: 'turn:cato', person: 'cato', reasons: [] } as never).household, false);
});

// ---------------------------------------------------------------- 3. a new purpose gets a new kind

test('a build for a purpose no kind describes gets the new kind its ruling writes beside an existing kind, under its own cache key', () => {
  const world = setup();
  const dwelling = Object.values(world.codexKinds!)[0];
  const pit = { ...structuredClone(dwelling), id: 'grain-pit', name: 'Grain pit', renderFamily: 'store', holds: ['food'], relieves: [] } as never;
  // The world names a new kind: it is the build's kind even though another kind stands (a stalled build of another kind is never resumed by it).
  assert.deepEqual(rulingKind(world, { kind: dwelling.id, newKind: pit, objectClass: 'store' } as never), { id: 'grain-pit', draft: pit });
  // Naming the existing kind, and only that, reuses it.
  assert.deepEqual(rulingKind(world, { kind: dwelling.id, newKind: null, objectClass: 'store' } as never), { id: dwelling.id, draft: null });
  // A store and a shelter on the same site are ruled separately (the cache is keyed by the residents' own words, never by kind).
  const zone = Object.keys(world.settlement!.zones)[0];
  const key = (object: string) => rulingKey(world, { verb: 'build', object, people: ['ari'], zone, place: null, offer: null, rule: null });
  assert.notEqual(key('a plain store on the high ground'), key('a shelter for our household'));
});
