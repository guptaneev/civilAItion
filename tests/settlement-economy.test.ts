import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, KindDraft, ResidentTurn, SettlementInput, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, newPerson, prepareSettlement } from '../packages/sim/settlement.ts';
import { codexDigest, householdShortfalls } from '../packages/sim/settlement-needs.ts';
import { roll, validateRuling } from '../packages/sim/settlement-world.ts';
import { terrainOf, validateTerrain } from '../packages/sim/settlement-terrain.ts';

// Stream A: the world codex drives the economy. Offline, with scripted world rulings: kinds produce every season with
// no further calls, the validator holds conservation and bounds, the cache is per kind but every build rolls, shelter is
// physical, stalled sites wait visibly, resume and are abandoned, and the monitor asks the world for corrections.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const kind = (patch: Partial<KindDraft> & Pick<KindDraft, 'id' | 'name'>): KindDraft => ({ renderFamily: 'workshop', description: '', cost: [{ resource: 'timber', amount: 2 }], labor: 2, seasons: 1,
  upkeep: [{ resource: 'timber', amount: 1 }], wear: .005, capacity: 10, holds: [], preserves: 0, operators: 1, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [],
  vulnerability: [], repair: .5, ...patch });
const ruling = (draft: KindDraft | null, patch: Partial<WorldRuling> = {}): WorldRuling => ({ feasible: true, reason: 'Within reach.', objectClass: draft?.id ?? 'thing', archetype: draft?.renderFamily ?? 'workshop',
  seasons: 1, cost: { stocks: [], labor: 2 }, odds: { success: 100, partial: 0, failure: 0 }, capacity: draft?.capacity ?? 0, effects: [], risks: [], kind: null, newKind: draft, newResources: null, ...patch });

const smokehouse = kind({ id: 'smokehouse', name: 'Smokehouse', holds: ['food'], preserves: .8, inputs: [{ resource: 'food', amount: 1 }, { resource: 'timber', amount: .5 }],
  outputs: [{ resource: 'food', amount: 2 }], relieves: ['food'], skills: ['carpentry'] });
const smithy = kind({ id: 'smithy', name: 'Smithy', cost: [{ resource: 'stone', amount: 2 }], inputs: [{ resource: 'stone', amount: .5 }, { resource: 'timber', amount: .5 }],
  outputs: [{ resource: 'tools', amount: .5 }], skills: ['masonry'] });
const rich = { food: 30, timber: 40, stone: 40, reeds: 10, clay: 5, tools: 2 };

type Turns = Record<string, Partial<ResidentTurn>>;
function game(seed: string, setup: Parameters<typeof initialSettlement>[1] = { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: rich }) {
  const scenes: Scene[] = [baseline(initialSettlement(seed, setup))];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}, options: { ruling?: (key: string) => WorldRuling | undefined; worldTurn?: WorldTurn; order?: 'reverse' } = {}): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    if (Object.keys(turns).length && plan.kind === 'season') { play({}, options); return play(turns, options); }
    let rulings = plan.kind === 'season' ? plan.rulings.flatMap(request => { const value = (options.ruling ?? (() => undefined))(request.key); return value ? [[request.key, { value, attempts: [] as number[], source: 'scripted' as const }] as [string, { value: WorldRuling; attempts: number[]; source: 'scripted' }]] : []; }) : [];
    if (options.order === 'reverse') rulings = rulings.reverse();
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(rulings), ...(plan.worldTurn ? { worldTurn: { value: options.worldTurn ?? { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    const { scene } = runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input });
    scenes.push(scene);
    return scene;
  };
  const until = (year: number, options: Parameters<typeof play>[1] = {}) => { while (world().settlement!.clock.year < year && scenes.length < 2000) play({}, options); };
  return { scenes, world, play, until };
}
const project = (world: World, sponsor: string, verb = 'build') => Object.values(world.settlementProjects!).filter(item => item.sponsor === sponsor && item.verb === verb).sort((a, b) => a.id.localeCompare(b.id));
const placeOf = (world: World, sponsor: string) => world.places![project(world, sponsor)[0].place!];

test('a smokehouse and a smithy written once by the world produce every season for ten years, with no further calls', () => {
  const { world, play, until, scenes } = game('produce');
  let calls = 0;
  const rulings = (key: string) => { calls++; return /smoke/.test(key) ? ruling(smokehouse) : ruling(smithy); };
  play({ ari: { initiative: terms({ verb: 'build', object: 'a smokehouse', people: ['ari'], zone: 'clearing' }) },
    bryn: { initiative: terms({ verb: 'build', object: 'a smithy', people: ['bryn'], zone: 'high-ground' }) } }, { ruling: rulings });
  until(10, { ruling: rulings });
  assert.equal(calls, 2, 'one world call per new kind');
  assert.deepEqual(Object.keys(world().codexKinds!).sort(), ['camp', 'smithy', 'smokehouse']);
  const smoke = placeOf(world(), 'ari'), smith = placeOf(world(), 'bryn');
  assert.equal(smoke.kind, 'smokehouse');
  assert.equal(smith.kind, 'smithy');
  assert.ok((smoke.produced?.['0']?.food ?? 0) > 20, 'the smokehouse made food: ' + JSON.stringify(smoke.produced));
  assert.ok((smith.produced?.['0']?.tools ?? 0) > 5, 'the smithy made tools: ' + JSON.stringify(smith.produced));
  assert.ok(world().households!['h-bryn'].stocks.tools > rich.tools, 'tools reached the smithy\'s owners');
  assert.equal(compareReplays(scenes).valid, true, 'the run replays from its recorded input');
  const digest = codexDigest(world());
  assert.deepEqual(digest.kinds.find(item => item.id === 'smithy')?.outputs, { tools: .5 });
});

test('the validator rejects free output, made resources from nothing, over-bound kinds and social effects', () => {
  const world = initialSettlement('validate', { years: 5, hazard: 'calm', founders: defaultFounders });
  const context = { verb: 'build' as const, people: 1 };
  assert.deepEqual(validateRuling(world, ruling(smokehouse), context), []);
  assert.match(validateRuling(world, ruling(kind({ id: 'spring', name: 'Spring', operators: 0, outputs: [{ resource: 'food', amount: 1 }] })), context).join(' '), /from nothing/);
  assert.match(validateRuling(world, ruling(kind({ id: 'forge', name: 'Forge', outputs: [{ resource: 'tools', amount: 1 }] })), context).join(' '), /no inputs/);
  assert.match(validateRuling(world, ruling(kind({ id: 'farm', name: 'Farm', outputs: [{ resource: 'food', amount: 30 }] })), context).join(' '), /at tier 0 the most is/);
  assert.match(validateRuling(world, ruling(kind({ id: 'barn', name: 'Barn', capacity: 200, holds: ['food'] })), context).join(' '), /cap/);
  assert.match(validateRuling(world, ruling(null), context).join(' '), /name an existing kind/);
  assert.match(validateRuling(world, ruling(smokehouse, { newResources: [{ id: 'iron', name: 'iron', description: '', zones: ['clearing'], regrowth: 1, pool: 10, wild: [1, 1, 1, 1], spoilage: 0 }] }), context).join(' '), /only made resources/);
  assert.match(validateRuling(world, ruling(null, { effects: [{ kind: 'stock', target: null, stock: 'food', amount: 50, seasons: null }] }), { verb: 'explore', people: 1 }).join(' '), /over the bound/);
  assert.match(validateRuling(world, ruling(smokehouse, { effects: [{ kind: 'set_access_rule', target: 'self', stock: null, amount: 1, seasons: null }] }), context).join(' '), /would change a rule/);
  // A made resource with inputs is fine.
  const ore = { id: 'charcoal', name: 'charcoal', description: '', zones: [], regrowth: 0, pool: 0, wild: [0, 0, 0, 0], spoilage: 0 };
  assert.deepEqual(validateRuling(world, ruling(kind({ id: 'kiln', name: 'Kiln', inputs: [{ resource: 'timber', amount: 2 }], outputs: [{ resource: 'charcoal', amount: 1 }] }), { newResources: [ore] }), context), []);
  assert.deepEqual(validateTerrain(terrainOf('open-plain')), []);
});

test('a cached kind reuses its numbers but every build rolls on its own, and one-off rulings are never cached', () => {
  const { world, play } = game('cache-kind');
  let calls = 0;
  const rulings = (key: string) => { calls++; return key.startsWith('once|') ? ruling(null, { effects: [{ kind: 'stock', target: null, stock: 'reeds', amount: 1, seasons: null }], odds: { success: 50, partial: 30, failure: 20 } }) : ruling(smokehouse, { odds: { success: 60, partial: 30, failure: 10 } }); };
  play({ ari: { initiative: terms({ verb: 'build', object: 'a smokehouse', people: ['ari'], zone: 'clearing' }) },
    cato: { initiative: terms({ verb: 'build', object: 'The Smokehouse', people: ['cato'], zone: 'terrace' }) },
    dara: { initiative: terms({ verb: 'explore', object: 'the reed beds', people: ['dara'], zone: 'riverbank' }) } }, { ruling: rulings });
  play({}, { ruling: rulings });
  const [ari] = project(world(), 'ari'), [cato] = project(world(), 'cato'), [dara] = project(world(), 'dara', 'explore');
  assert.equal(ari.key, cato.key, 'the same kind and text share a key');
  assert.equal(calls, 2);
  assert.equal(cato.ruling?.source, 'template');
  assert.notDeepEqual(ari.ruling!.adjusted, cato.ruling!.adjusted, 'carpentry moves Ari\'s odds, not Cato\'s');
  assert.notEqual(roll(world().seed, ari.id), roll(world().seed, cato.id), 'separate rolls');
  assert.equal(world().rulingTemplates![dara.key], undefined, 'a one-off stock effect is never cached');
  assert.equal(world().rulingTemplates![ari.key].kind, 'smokehouse');
});

test('crowding past the founding camp is a physical shortfall, and the camp itself wears without upkeep', () => {
  const base = initialSettlement('crowd', { years: 5, hazard: 'calm', founders: defaultFounders });
  const camp = Object.values(base.places!).find(place => place.id === 'place:camp:h-ari')!;
  assert.equal(camp.kind, 'camp');
  assert.deepEqual(householdShortfalls(base, 'h-ari'), [], 'two people fit the camp');
  const world = structuredClone(base);
  for (let index = 0; index < 5; index++) {
    const id = 'extra-' + index;
    world.people![id] = newPerson(id, 'Extra ' + index, -20, 'h-ari', null);
    world.households!['h-ari'].members.push(id);
  }
  const shortfalls = householdShortfalls(world, 'h-ari');
  const shelter = shortfalls.find(item => item.kind === 'shelter');
  assert.ok(shelter, JSON.stringify(shortfalls));
  assert.match(shelter.detail, /7 people, shelter for 5/);
  assert.ok(!/build|dwelling|house/i.test(shortfalls.map(item => item.detail).join(' ')), 'facts only, no suggestions');
  // No reeds, no upkeep: the camp wears down and shelters fewer. (v15: from v16 its keeper's hands gather the reeds, E43; tests/settlement-w14-keeping.test.ts.)
  const { world: later, until } = game('camp-wear', { years: 10, hazard: 'calm', founders: defaultFounders, startingStocks: { food: 10, timber: 0, stone: 0, reeds: 0, clay: 0, tools: 0 }, profile: { id: 'default', version: '15' } });
  until(4);
  const worn = later().places!['place:camp:h-ari'];
  assert.ok(worn.condition < 1 && worn.history.some(line => line.kind === 'lapsed'), worn.history.map(line => line.text).join('; '));
});

test('a stalled build waits on a named resource, resumes when its household builds the same kind again, and is abandoned after two untouched years', () => {
  const { world, play, until, scenes } = game('stall', { years: 8, hazard: 'calm', founders: defaultFounders, startingStocks: { food: 20, timber: 10, stone: 4, reeds: 4, clay: 2, tools: 1 } });
  const toolhouse = kind({ id: 'toolhouse', name: 'Toolhouse', cost: [{ resource: 'tools', amount: 4 }], inputs: [{ resource: 'timber', amount: 1 }], outputs: [{ resource: 'tools', amount: .2 }] });
  const rulings = () => ruling(toolhouse);
  play({ ari: { initiative: terms({ verb: 'build', object: 'a toolhouse', people: ['ari'], zone: 'clearing' }) } }, { ruling: rulings });
  play({}, { ruling: rulings });
  const [first] = project(world(), 'ari');
  assert.equal(world().settlementProjects![first.id].status, 'stalled');
  const site = world().places![first.place!];
  assert.equal(site.status, 'planned');
  assert.ok(site.history.some(line => line.kind === 'stalled' && /waiting on tools/.test(line.text)), 'the site says what it waits on');
  assert.ok(world().settlement!.wakes.some(item => item.person === 'ari' && item.kind === 'stalled' && /tools/.test(item.reason)));
  assert.ok(householdShortfalls(world(), 'h-ari').some(item => item.kind === 'materials' && /tools/.test(item.detail)));
  until(1, { ruling: rulings });
  play({ ari: { initiative: terms({ verb: 'build', object: 'a toolhouse', people: ['ari', 'tam'], zone: 'clearing' }) } }, { ruling: rulings });
  play({}, { ruling: rulings });
  const second = project(world(), 'ari').at(-1)!;
  assert.equal(second.status, 'merged');
  assert.equal(second.resumes, first.id);
  assert.equal(world().places![second.place!].status, 'abandoned', 'no second ghost site');
  const resumedAt = world().settlementProjects![first.id].stall!.touched;
  assert.ok(resumedAt.year >= 1, 'touched again');
  until(resumedAt.year + 3, { ruling: rulings });
  assert.equal(world().settlementProjects![first.id].status, 'abandoned');
  assert.equal(world().places![first.place!].status, 'abandoned');
  assert.ok(world().places![first.place!].history.some(line => line.kind === 'abandoned' && /untouched for 2 years/.test(line.text)));
  assert.equal(compareReplays(scenes).valid, true);
});

test('new codex entries from one scene apply in a fixed order, whatever order the input lists them in', () => {
  const run = (order?: 'reverse') => {
    const { world, play } = game('order');
    // E45 (v16): a kind that needs workers makes something; these two only differ in capacity, so they need none.
    const a = kind({ id: 'mill', name: 'Mill A', capacity: 8, operators: 0 }), b = kind({ id: 'mill', name: 'Mill B', capacity: 12, operators: 0 });
    const rulings = (key: string) => ruling(/water/.test(key) ? a : b);
    play({ ari: { initiative: terms({ verb: 'build', object: 'a water mill', people: ['ari'], zone: 'clearing' }) },
      bryn: { initiative: terms({ verb: 'build', object: 'a grinding mill', people: ['bryn'], zone: 'high-ground' }) } }, { ruling: rulings, order });
    play({}, { ruling: rulings, order });
    return world();
  };
  const forward = run(), backward = run('reverse');
  assert.equal(forward.codexKinds!.mill.name, backward.codexKinds!.mill.name);
  assert.deepEqual(forward.codexKinds, backward.codexKinds);
  assert.equal(Object.values(forward.codexRevisions!).filter(item => item.entry.id === 'mill').length, 1, 'one kind, one revision');
});

test('open world events carry their own effects within severity caps, newcomers are described by the world, and the monitor asks for a correction', () => {
  const { world, play, until } = game('events', { years: 12, hazard: 'harsh', founders: defaultFounders });
  until(2);
  const blight: WorldTurn = { note: '', events: [{ kind: 'locust swarm', zone: null, severity: 1, text: 'Locusts strip the grass.', reach: 'none', damage: null,
    effects: [{ kind: 'modifier', resource: 'food', zone: null, amount: null, factor: 0, seasons: 9 }, { kind: 'resource', resource: 'tools', zone: null, amount: 9, factor: null, seasons: null }],
    arrivals: [{ name: 'Oska', age: 30, skills: [{ name: 'smithing', level: 2 }] }, { name: 'Vey', age: 8, skills: [] }] }] };
  const tools = world().households!['h-ari'].stocks.tools;
  for (let guard = 0; guard < 20 && !Object.values(world().settlementEvents!).length; guard++) play({}, { worldTurn: blight });
  const event = Object.values(world().settlementEvents!).find(item => item.kind === 'locust swarm')!;
  assert.ok(event);
  const modifier = world().settlement!.modifiers.find(item => item.event === event.id);
  assert.ok(!modifier || (modifier.factor === .6 && modifier.until - world().settlement!.counters.seasons <= 2), 'capped at severity 1: ' + JSON.stringify(modifier));
  assert.equal(world().households!['h-ari'].stocks.tools, tools + 2, 'a gain capped at severity 1');
  const oska = Object.values(world().people!).find(person => person.name === 'Oska')!;
  assert.equal(oska.skills.smithing.level, 2);
  assert.equal(oska.seat, null);
  assert.ok(world().settlement!.wakes.some(item => item.kind === 'arrival'), 'the seats are asked about the newcomers');
  assert.ok(householdShortfalls(world(), oska.household).some(item => item.kind === 'shelter'), 'newcomers arrive without shelter');

  // The monitor: food per person far above its bound for two harvests asks the next world turn for a correction.
  const { world: fat, play: playFat, until: untilFat, scenes } = game('monitor', { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: { ...rich, food: 80 } });
  const stuffed = structuredClone(scenes.at(-1)!.state);
  for (const house of Object.values(stuffed.households!)) house.stocks.food = 400;
  scenes[scenes.length - 1] = { ...scenes.at(-1)!, state: stuffed };
  untilFat(3);
  const correction = fat().settlement!.economy!.correction;
  assert.ok(correction && /food per person/.test(correction.reason), JSON.stringify(fat().settlement!.monitor));
  const before = fat().codexResources!.food;
  let turns = 0;
  while (fat().settlement!.economy!.correction && turns++ < 20) playFat({}, { worldTurn: { events: [], note: 'A correction.', corrections: [{ entry: 'resource', id: 'food', reason: 'Wild food was too plentiful.',
    outputs: null, inputs: null, upkeep: null, wear: null, capacity: null, regrowth: 3, wild: [1, 1.2, 1.3, .4], spoilage: .2 }] } });
  const after = fat().codexResources!.food;
  assert.equal(after.version, before.version + 1);
  assert.equal(after.regrowth, 3);
  const revision = Object.values(fat().codexRevisions!).find(item => item.change === 'corrected' && item.entry.id === 'food')!;
  assert.ok(revision && revision.reason === 'Wild food was too plentiful.');
  assert.ok(fat().settlement!.monitor!.breaches.every(item => item.corrected), 'the breaches are marked corrected');
});
