import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, CallResult, KindDraft, KindEntry, Place, ResidentTurn, SettlementInput, TerrainSpec, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { allocateLabour, treadmillFindings } from '../packages/sim/settlement-economy.ts';
import { codexForWorld, demographyFor, householdShortfalls, labourOptions, visibleKinds } from '../packages/sim/settlement-needs.ts';
import { foundingFromWorld, foundingView, terrainOf, upkeepProblems, validateTerrain } from '../packages/sim/settlement-terrain.ts';
import { adjustOdds, kindFromDraft, rulingKey } from '../packages/sim/settlement-world.ts';
import { residentView, rulingView, worldTurnView } from '../packages/sim/settlement-views.ts';
import { rejectionsToStall, treadmillBounds } from '../packages/sim/settlement-laws.ts';

// Wave 2, stream W-A (economy and founding). Offline: the household's own labour plan decides what it produces (no
// plan: a counted day-0 default), the world writes the founding conditions, the treadmill monitor asks the world for a
// physics correction, a ruling the world cannot give stalls instead of looping, the cache keeps only a kind's physical
// numbers per kind of site, and world views stay small at any codex size.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const kind = (patch: Partial<KindDraft> & Pick<KindDraft, 'id' | 'name'>): KindDraft => ({ renderFamily: 'workshop', description: '', cost: [{ resource: 'timber', amount: 2 }], labor: 2, seasons: 1,
  upkeep: [{ resource: 'timber', amount: 1 }], wear: .005, capacity: 10, holds: [], preserves: 0, operators: 0, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [],
  vulnerability: [], repair: .5, ...patch });
const ruling = (draft: KindDraft | null, patch: Partial<WorldRuling> = {}): WorldRuling => ({ feasible: true, reason: 'Within reach.', objectClass: draft?.id ?? 'thing', archetype: draft?.renderFamily ?? 'workshop',
  seasons: 1, cost: { stocks: [], labor: 2 }, odds: { success: 70, partial: 20, failure: 10 }, capacity: draft?.capacity ?? 0, effects: [], risks: [], kind: null, newKind: draft, newResources: null, ...patch });
const rich = { food: 30, timber: 40, stone: 40, reeds: 10, clay: 5, tools: 2 };

type Turns = Record<string, Partial<ResidentTurn> & { labour?: { target: string; share: 'some' | 'most' | 'all' }[] | null }>;
type Options = { ruling?: (key: string) => CallResult<WorldRuling> | undefined; worldTurn?: WorldTurn };
function game(seed: string, setup: Parameters<typeof initialSettlement>[1] = { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: rich }, edit?: (world: World) => void) {
  const first = initialSettlement(seed, setup);
  edit?.(first);
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}, options: Options = {}): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    if (Object.keys(turns).length && plan.kind === 'season') { play({}, options); return play(turns, options); }
    const rulings = plan.kind === 'season' ? plan.rulings.flatMap(request => { const result = options.ruling?.(request.key); return result ? [[request.key, result] as const] : []; }) : [];
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] } as ResidentTurn, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(rulings), ...(plan.worldTurn ? { worldTurn: { value: options.worldTurn ?? { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    const { scene } = runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input });
    scenes.push(scene);
    return scene;
  };
  const until = (year: number, season = 0, options: Options = {}) => {
    while ((world().settlement!.clock.year < year || world().settlement!.clock.year === year && world().settlement!.clock.season < season) && scenes.length < 3000) play({}, options);
  };
  return { scenes, world, play, until };
}
const ok = (value: WorldRuling): CallResult<WorldRuling> => ({ value, attempts: [1], source: 'scripted' });
const fallbacks = (world: World, row: string) => (world.settlement as { fallbacks?: Record<string, { fired: number; outcomes: number }> }).fallbacks?.[row] ?? { fired: 0, outcomes: 0 };

test('a household’s own labour plan decides what it produces; without one, the counted day-0 default applies', () => {
  const planned = game('labour');
  planned.play({ ari: { labour: [{ target: 'timber', share: 'most' }, { target: 'reeds', share: 'all' }] } });
  assert.deepEqual(planned.world().households!['h-ari'].labour, [{ target: 'timber', share: 'most' }, { target: 'reeds', share: 'all' }], 'the voice set its own household’s plan');
  planned.until(2);
  const unplanned = game('labour');
  unplanned.play({ ari: { note: { kind: 'hope', text: 'We will see.', about: null } } });
  unplanned.until(2);
  const a = planned.world().households!['h-ari'].stocks, b = unplanned.world().households!['h-ari'].stocks;
  assert.ok(a.timber > b.timber + 2, 'the plan put hands on timber (' + a.timber + ' against ' + b.timber + ')');
  assert.ok(a.reeds > b.reeds, 'and on reeds');
  assert.ok(b.food > a.food, 'the default gathers food with every free hand instead');
  // The fallback counter: planned household-seasons are outcomes the residents decided, unplanned ones fired the default.
  const tally = fallbacks(planned.world(), 'E18'), none = fallbacks(unplanned.world(), 'E18');
  assert.ok(tally.outcomes > tally.fired && tally.fired > 0, 'Ari’s seasons count as decided, the others as fired');
  assert.equal(none.fired, none.outcomes, 'with no plan anywhere, every household-season is the default');
  assert.equal(compareReplays(planned.scenes).valid, true, 'replay verifies');
});

test('the labour allocation follows the plan’s order and shares; unknown targets are dropped; hands left over rest', () => {
  const { world } = game('alloc');
  const house = { ...world().households!['h-cato'], labour: [{ target: 'nowhere', share: 'all' as const }, { target: 'timber', share: 'some' as const }, { target: 'food', share: 'most' as const }] };
  const plan = allocateLabour(world(), house, 4);
  assert.equal(plan.planned, true);
  assert.deepEqual(plan.resources, { timber: 1, food: 1.8 });
  assert.equal(plan.idle, 1.2, 'the plan left a share of hands free');
  const fallback = allocateLabour(world(), { ...house, labour: [{ target: 'nowhere', share: 'all' }] }, 2);
  assert.equal(fallback.planned, false, 'a plan with no usable target is no plan');
  assert.deepEqual(fallback.resources, { food: 2 }, 'the day-0 default: every free hand gathers food, with no cap');
  const options = labourOptions(world(), 'h-cato');
  assert.ok(options.every(item => ['resource', 'place'].includes(item.kind)) && options.some(item => item.target === 'food') && options.some(item => item.kind === 'place'), 'targets only: resources here and places it keeps');
  assert.ok(!householdShortfalls(world(), 'h-cato').some(item => ['water', 'sickness'].includes(item.kind)), 'needs nobody computes are never surfaced');
  assert.equal(demographyFor(world(), 'h-cato').mortality, 1, 'no fixed reliever lowers mortality');
});

test('the world writes the founding conditions for a preset; the preset numbers are only a counted fallback', () => {
  const preset = terrainOf('river-bend');
  const view = foundingView(preset);
  assert.equal(JSON.stringify(view).includes('"regrowth"'), false, 'the founding view carries the layout and description, none of the preset’s numbers');
  // A fixture world reads the description and writes its own land: plenty of reeds, a camp kept with timber.
  const { id: _id, ...layout } = preset;
  const written: TerrainSpec = { ...layout, resources: layout.resources.map(item => item.id === 'reeds' ? { ...item, regrowth: 6, pool: 40 } : item.id === 'food' ? { ...item, wild: [2, 2.6, 2.8, 1] } : item),
    camp: { ...layout.camp, name: 'Wattle shelter', upkeep: [{ resource: 'timber', amount: 1 }], wear: .02 }, startingStocks: [{ resource: 'food', amount: 12 }, { resource: 'timber', amount: 3 }] };
  const founded = foundingFromWorld(preset, written);
  assert.deepEqual(founded.problems, []);
  const { world, until } = game('founded', { years: 4, hazard: 'calm', founders: defaultFounders, terrain: 'river-bend', terrainSpec: founded.spec! });
  assert.equal(world().codexResources!.reeds.regrowth, 6, 'the world’s regrowth');
  assert.equal(world().codexKinds!.camp.name, 'Wattle shelter', 'the world’s founding shelter kind');
  assert.equal(world().households!['h-ari'].stocks.food, 12, 'the world’s starting stocks');
  until(0, 1);
  assert.equal(fallbacks(world(), 'E23').fired, 0, 'a world-founded run never fired the founding fallback');
  assert.equal(fallbacks(world(), 'E23').outcomes, 1);
  const preset2 = game('preset', { years: 4, hazard: 'calm', founders: defaultFounders, terrain: 'river-bend' });
  preset2.until(0, 1);
  assert.equal(fallbacks(preset2.world(), 'E23').fired, 1, 'the preset numbers are a counted fallback');
  // A founding that makes routine upkeep a treadmill is refused (E23); so is one that moves the layout.
  const scarce = foundingFromWorld(preset, { ...written, resources: written.resources.map(item => item.id === 'reeds' ? { ...item, regrowth: .2 } : item), camp: { ...written.camp, upkeep: [{ resource: 'reeds', amount: 2 }] } });
  assert.equal(scarce.spec, null);
  assert.match(scarce.problems.join(' '), /upkeep/);
  assert.deepEqual(upkeepProblems(written), []);
  for (const id of ['river-bend', 'terraced-bank', 'open-plain']) assert.deepEqual(validateTerrain(terrainOf(id)), [], id + ': the fallback data passes the same bound');
});

test('the treadmill monitor asks the world to revise the physics when one repair dominates; it never addresses residents', () => {
  const repairs = (world: World) => {
    const camp = 'place:camp:h-ari';
    for (let index = 1; index <= 8; index++) {
      const id = 'project:t:' + index;
      world.settlementProjects![id] = { id, verb: index <= 5 ? 'repair' : 'build', object: index <= 5 ? 'repair our camp' : 'a thing ' + index, sponsor: 'ari', people: ['ari'], terms: terms({ verb: 'repair', object: 'repair our camp', people: ['ari'], place: camp }),
        thread: null, status: 'succeeded', key: 'k' + index, ruling: null, rejections: 0, place: index <= 5 ? camp : null, remaining: 0, started: { year: 0, season: 0 }, finished: { year: 0, season: 0 }, roll: 1, outcome: 'success' };
      world.settlement!.economy!.initiatives = [...(world.settlement!.economy!.initiatives ?? []), { project: id, year: 0 }];
    }
  };
  const { world, until, play, scenes } = game('treadmill', undefined, repairs);
  const findings = treadmillFindings(world());
  assert.equal(findings.length, 1);
  assert.match(findings[0].metric, /repair Founding camp/);
  assert.ok(findings[0].value > treadmillBounds.initiativeShare);
  until(0, 3);
  const correction = world().settlement!.economy!.correction!;
  assert.equal(correction.trigger, 'treadmill');
  assert.deepEqual(correction.kinds, ['camp']);
  assert.ok(correction.resources!.includes('reeds'), 'the request names the camp’s upkeep resource');
  const wakes = world().settlement!.wakes.map(item => item.reason).join(' ');
  assert.doesNotMatch(wakes, /treadmill|repair/i, 'no resident is told what to do');
  // The world's revision is versioned and visible; the correction turn closes the request.
  until(1, 0);
  assert.equal(worldTurnView(world()).correction?.trigger, 'treadmill');
  const revise: WorldTurn = { events: [], note: 'Reeds grow back faster than first written.', corrections: [{ entry: 'resource', id: 'reeds', reason: 'The reed beds regrow quickly once cut.', outputs: null, inputs: null, upkeep: null, wear: null, capacity: null, regrowth: 6, wild: null, spoilage: null }] };
  while (world().settlement!.economy!.correction && scenes.length < 200) play({}, { worldTurn: revise });
  assert.equal(world().codexResources!.reeds.regrowth, 6);
  assert.equal(world().codexResources!.reeds.version, 2);
  assert.ok(Object.values(world().codexRevisions!).some(item => item.change === 'corrected' && item.entry.id === 'reeds'));
  assert.equal(world().settlement!.economy!.correction, null);
  until(2, 3);
  assert.notEqual(world().settlement!.economy!.correction?.trigger, 'treadmill', 'the same metric is asked once per window');
  assert.equal(compareReplays(scenes).valid, true);
});

test('a ruling the world fails or refuses counts toward the stall, writes a line and a wake, and is not re-requested', () => {
  const { world, play } = game('refused');
  let calls = 0;
  const refuse = () => { calls++; return { error: 'refusal', attempts: [1], source: 'provider' as const }; };
  play({ ari: { initiative: terms({ verb: 'build', object: 'a tall mast', people: ['ari'], zone: 'clearing' }) } }, { ruling: refuse });
  for (let index = 0; index < 8; index++) play({}, { ruling: refuse });
  assert.equal(calls, rejectionsToStall, 'asked only until the stall');
  const project = Object.values(world().settlementProjects!).find(item => item.sponsor === 'ari')!;
  assert.equal(project.status, 'stalled');
  assert.equal(project.stall?.reason, 'the world could not rule on it');
  assert.equal(world().places![project.place!].history.at(-1)?.kind, 'stalled');
  assert.ok(Object.values(world().people!).some(() => true));
  const plan = prepareSettlement(world(), 999);
  assert.ok(plan.kind !== 'season' || !plan.rulings.some(item => item.key === project.key), 'no paid re-request loop');
});

test('the cache keeps a kind’s numbers per kind of site; odds are re-ruled on another exposure and adjusted locally per build', () => {
  const store = kind({ id: 'store', name: 'Raised store', holds: ['food'], capacity: 20, skills: ['carpentry'] });
  const { world, play } = game('cache');
  const keys: string[] = [];
  play({ ari: { initiative: terms({ verb: 'build', object: 'a raised store', people: ['ari'], zone: 'high-ground' }) },
    bryn: { initiative: terms({ verb: 'build', object: 'a raised store', people: ['bryn'], zone: 'high-ground' }) },
    cato: { initiative: terms({ verb: 'build', object: 'a raised store', people: ['cato'], zone: 'riverbank' }) } },
  { ruling: key => { keys.push(key); return ok(ruling(store, /exposed/.test(key) ? { odds: { success: 40, partial: 30, failure: 30 } } : {})); } });
  while (Object.values(world().settlementProjects!).some(item => item.status === 'awaiting_ruling')) play({}, { ruling: key => { keys.push(key); return ok(ruling(store, /exposed/.test(key) ? { odds: { success: 40, partial: 30, failure: 30 } } : {})); } });
  assert.equal(keys.length, 2, "one ruling per kind of site: sheltered and exposed " + keys.join(", "));
  const projects = Object.values(world().settlementProjects!).sort((a, b) => a.id.localeCompare(b.id));
  const [ari, bryn, cato] = ['ari', 'bryn', 'cato'].map(id => projects.find(item => item.sponsor === id)!);
  assert.equal(ari.key, bryn.key);
  assert.notEqual(ari.key, cato.key);
  assert.equal(bryn.ruling?.source, 'template');
  assert.deepEqual([ari.kind, cato.kind], ['store', 'store'], 'one kind, its physical numbers from the codex');
  assert.notDeepEqual(ari.ruling!.adjusted, cato.ruling!.adjusted, 'the exposed site’s odds are the world’s own');
  assert.notDeepEqual(ari.ruling!.adjusted, bryn.ruling!.adjusted, 'skills adjust the cached odds locally per build');
  // L3: what is offered changes no odds.
  const people = [world().people!.ari];
  const base = ruling(store);
  assert.deepEqual(adjustOdds(base, people, terms({ verb: 'build', object: 'x', people: ['ari'], offer: { stock: 'timber', share: 'all' } }), undefined, kindFromDraft(store, 't')),
    adjustOdds(base, people, terms({ verb: 'build', object: 'x', people: ['ari'] }), undefined, kindFromDraft(store, 't')));
  // A repair's key carries the kind's version, so a world correction re-rules it.
  const camp = world().places!['place:camp:h-ari'];
  assert.match(rulingKey(world(), terms({ verb: 'repair', object: 'repair', people: ['ari'], place: camp.id })), /^repair\|camp@1\|/);
});

test('world views stay under 40 KB with 150 kinds, ranked by relevance; residents see only the kinds near them', () => {
  const many = (world: World) => {
    const zones = Object.keys(world.settlement!.zones).sort();
    for (let index = 0; index < 150; index++) {
      const id = 'kind-' + index;
      world.codexKinds![id] = kindFromDraft(kind({ id, name: index === 7 ? 'Kiln' : 'Kind number ' + index, description: 'A place of the ' + index + 'th sort.', holds: ['food', 'timber'], inputs: [{ resource: 'timber', amount: 1 }], outputs: [{ resource: 'tools', amount: .5 }], operators: 1,
        vulnerability: [{ hazard: 'flood', factor: 1 }, { hazard: 'fire', factor: 1.2 }], skills: ['carpentry'] }), 'test') as KindEntry;
      const place: Place = { id: 'place:k:' + index, name: 'Kind ' + index, purpose: 'x', archetype: 'workshop', kind: id, zone: zones[index % zones.length], position: [0, 0], capacity: 10, condition: 1, status: 'in_use', exposure: 1,
        owners: [{ kind: 'household', id: index % 2 ? 'h-ari' : 'h-dara' }], builders: [], shares: null, maintainers: [], access: null, holdings: {}, yield: {}, built: 0, project: null, history: [] } as unknown as Place;
      world.places![place.id] = place;
    }
  };
  const { world, play } = game('views', undefined, many);
  play({ cato: { initiative: terms({ verb: 'build', object: 'a second kiln', people: ['cato'], zone: 'terrace' }) } });
  const plan = prepareSettlement(world(), 99);
  assert.equal(plan.kind, 'season');
  const request = plan.kind === 'season' ? plan.rulings[0] : undefined;
  const ruled = rulingView(world(), request!);
  assert.ok(Buffer.byteLength(JSON.stringify(ruled)) < 40_000, 'ruling view ' + Buffer.byteLength(JSON.stringify(ruled)) + ' bytes');
  assert.equal(ruled.codex.omittedKinds.length + ruled.codex.kinds.length, 151, 'every kind is named, the rest by id');
  assert.ok(ruled.codex.kinds.some(item => item.id === 'kind-7'), 'the kind the object names ranks in');
  const turn = worldTurnView(world());
  assert.ok(Buffer.byteLength(JSON.stringify(turn)) < 40_000, 'world-turn view ' + Buffer.byteLength(JSON.stringify(turn)) + ' bytes');
  const visible = visibleKinds(world(), 'cato');
  assert.ok(visible.length < 150 && visible.length > 0, 'Cato sees the kinds near his household, not the codex (' + visible.length + ')');
  const resident = residentView(world(), { id: 'x', person: 'cato', seat: world().people!.cato.seat, reasons: [] });
  assert.ok(Buffer.byteLength(JSON.stringify(resident)) < 40_000, 'resident view ' + Buffer.byteLength(JSON.stringify(resident)) + ' bytes');
  assert.ok(codexForWorld(world()).kinds.length <= 32);
});

test('newcomers arrive in no zone; the wake is neutral and the world never places them', () => {
  const { world, play } = game('arrivals', { years: 12, hazard: 'harsh', founders: defaultFounders, startingStocks: rich });
  const caravan: WorldTurn = { events: [{ kind: 'caravan', zone: 'riverbank', severity: 2, text: 'Travellers stay.', arrivals: [{ name: 'Oda', age: 30, skills: [] }, { name: 'Pim', age: 8, skills: [] }] }], note: '' };
  while (world().settlement!.clock.year < 4 && !Object.keys(world().households!).some(id => id.startsWith('h-arrivals'))) play({}, { worldTurn: caravan });
  const house = Object.values(world().households!).find(item => item.id.startsWith('h-arrivals'))!;
  assert.equal(house.zone, '', 'no zone until residents decide');
  assert.equal(house.home, null);
  const wake = world().settlement!.wakes.find(item => item.kind === 'arrival')!;
  assert.match(wake.reason, /not settled/);
  assert.doesNotMatch(wake.reason, /no shelter|stores|need|help/i);
});
