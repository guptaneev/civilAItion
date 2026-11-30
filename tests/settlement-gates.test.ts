import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, Constitution, FallbackTally, Household, KindEntry, Person, Place, ResidentTurn, SettlementRule, Thread } from '../packages/contracts/settlement.ts';
import { detectBeats } from '../packages/sim/settlement-beats.ts';
import { codexEchoes, failedGates, fallbackShares, phrases, silentStalls, societyGates, splitThreads, targetCluster, treadmill } from './evals/settlement-gates.ts';
import type { Gate, GateRun } from './evals/settlement-gates.ts';

// Stream G: the section 8.3 society gates must FAIL hollow runs (last night's grain-store century) and PASS a healthy one.
// Built from records only, so these tests do not depend on the engine.

// ---------------------------------------------------------------- tiny world builder

const memory = (): Person['memory'] => ({ relationships: {}, notes: [], openMatters: [], events: [], feedback: [], inbox: [], stances: {}, promises: [] });
function person(id: string, household: string, patch: Partial<Person> = {}): Person {
  return { id, name: id[0].toUpperCase() + id.slice(1), born: -30, household, seat: null, parents: [], children: [], alive: true, died: null, roles: [], values: ['keeping promises'], temperament: 'steady',
    generation: 1, skills: {}, memory: memory(), ...patch };
}
const stocks = () => ({ food: 6, timber: 3, stone: 1, reeds: 1, clay: 1, tools: 1 });
function place(id: string, patch: Partial<Place> & { kind?: string; produced?: Record<string, Record<string, number>> } = {}): Place {
  return { id, name: id, purpose: '', archetype: 'store', zone: 'z1', position: [0, 0], capacity: 10, condition: 1, status: 'in_use', exposure: 0, owners: [{ kind: 'household', id: 'h1' }], builders: ['ari'],
    maintainers: [], access: null, holdings: {}, yield: {}, built: 5, project: 'p-' + id, history: [{ year: 4, season: 0, kind: 'planned', text: 'Planned', threads: [] }, { year: 5, season: 0, kind: 'built', text: 'Built', threads: [] }], ...patch } as Place;
}
const terms = (verb: ActionTerms['verb'], object: string, people: string[], patch: Partial<ActionTerms> = {}): ActionTerms => ({ verb, object, people, zone: null, place: null, offer: null, rule: null, ...patch });
function thread(id: string, proposer: string, t: ActionTerms, year: number, patch: Partial<Thread> = {}): Thread {
  return { id, topic: t.object, kind: 'action', tier: 'routine', status: 'agreed', proposer, parties: t.people, awaiting: [], responses: { [proposer]: 'accept' }, revisions: [{ n: 1, by: proposer, terms: t, year, season: 0 }],
    rounds: 1, reopenings: { era: 0, count: 0 }, reopen: [], places: [], opened: { year, season: 0 }, closed: { year, season: 1 }, charge: 0, recent: [], messageCount: 1, produced: {}, ...patch };
}
function kind(id: string, renderFamily: KindEntry['renderFamily'], relieves: KindEntry['relieves'], outputs: string[], holds: string[] = [], inputs: string[] = []): KindEntry {
  return { id, name: id, renderFamily, cost: [], labor: 1, seasons: 1, upkeep: [], wear: 0, capacity: 5, holds, inputs: inputs.map(resource => ({ resource, amount: 1 })), outputs: outputs.map(resource => ({ resource, amount: 1 })),
    relieves, vulnerability: {}, createdBy: 'thread-' + id, version: 1 };
}
type Spec = { year: number; people: Person[]; households: Household[]; places: Place[]; threads: Thread[]; rules?: SettlementRule[]; kinds?: KindEntry[]; triggers?: Record<string, { wakes: number; changed: number }>;
  monitor?: unknown; seats?: Record<string, { id: string; holder: string | null; history: { holder: string; from: number; to: number | null; reason: string }[] }>; profile?: { id: string; version: string } };
function world(spec: Spec): World {
  const s = { clock: { year: spec.year, season: 0 }, seats: spec.seats ?? {}, zones: { z1: { id: 'z1', name: 'Meadow', center: [0, 0], exposure: 0, slots: 9, description: '', claimedBy: [] } }, triggers: spec.triggers ?? {},
    counters: {}, settings: { years: 100 }, ...(spec.profile ? { profile: spec.profile } : {}), ...(spec.monitor ? { monitor: spec.monitor } : {}) };
  const projects = Object.fromEntries(spec.places.filter(item => item.project).map(item => [item.project!, { id: item.project!, sponsor: item.builders[0] ?? 'ari', object: item.name, started: item.status === 'planned' ? null : { year: item.built ?? 0, season: 0 }, place: item.id }]));
  return { minute: spec.year * 4, settlement: s, people: Object.fromEntries(spec.people.map(item => [item.id, item])), households: Object.fromEntries(spec.households.map(item => [item.id, item])),
    places: Object.fromEntries(spec.places.map(item => [item.id, item])), threads: Object.fromEntries(spec.threads.map(item => [item.id, item])), settlementRules: Object.fromEntries((spec.rules ?? []).map(item => [item.id, item])),
    settlementProjects: projects, settlementEvents: {}, codexKinds: Object.fromEntries((spec.kinds ?? []).map(item => [item.id, item])), codexRevisions: {} } as unknown as World;
}
const household = (id: string, members: string[]): Household => ({ id, name: id, members, stocks: stocks(), home: null, zone: 'z1', unmet: 0 });

// ---------------------------------------------------------------- the hollow world: last night's century

/** Year 50, eleven grain stores (nine ghost plans at 0%), every initiative a grain store echoed from the prompt, only seat holders acting. */
export function hollowWorld(seed = 1): World {
  const people = ['ari', 'bryn', 'cato', 'dara'].map((id, index) => person(id, 'h' + (index + 1), { seat: 'seat-' + (index + 1) }));
  const kids = ['eli', 'fen', 'gus'].map((id, index) => person(id, 'h' + (index + 1), { born: 10, generation: 2, parents: [people[index].id] }));
  const names = ['Raised grain store', 'Terrace grain store', 'Raised grain store by the river', 'Second raised grain store', 'Raised grain store on high ground', 'Raised grain store (east)',
    'Raised grain store (west)', 'Stone raised grain store', 'Reed raised grain store', 'Big raised grain store', 'Small raised grain store'];
  const places = names.map((name, index) => place('store-' + index, { name, holdings: { food: 5 }, ...(index >= 2 ? { status: 'planned', built: null, condition: 0, history: [{ year: 3 + index, season: 0, kind: 'planned', text: 'Planned', threads: [] }] } : {}) }));
  const threads: Thread[] = [];
  for (let index = 0; index < 40; index++) {
    const proposer = people[index % 4].id;
    threads.push(thread('t' + seed + '-' + index, proposer, terms(index % 3 ? 'build' : 'repair', (index % 3 ? 'a raised grain store ' : 'the raised grain store ') + (index % 5 ? 'by the river' : ''), [proposer]), 1 + Math.floor(index / 5)));
  }
  return world({ year: 50, people: [...people, ...kids], households: [1, 2, 3, 4].map(index => household('h' + index, [people[index - 1].id, ...(kids[index - 1] ? [kids[index - 1].id] : [])])),
    places, threads, triggers: { review: { wakes: 200, changed: 30 } } });
}

test('the gates FAIL a hollow year-50 world: one kind, one verb, prompt echo, ghost plans', () => {
  const runs: GateRun[] = [1, 2, 3].map(seed => ({ label: 'hollow ' + seed, seed: 's' + seed, arm: 'baseline', world: hollowWorld(seed) }));
  const gates: Record<string, Gate> = societyGates(runs);
  for (const name of ['diversity', 'treadmill', 'noPromptEcho', 'noEcho', 'noSilentStalls', 'residentProduction', 'agencyChanges', 'agencyGenerations', 'institutionsMatter', 'politics', 'divergence', 'economySane', 'citesOwnValues', 'distinctMixes'])
    assert.equal(gates[name].pass, false, name + ' should FAIL a hollow world: ' + JSON.stringify(gates[name]).slice(0, 300));
  assert.ok(failedGates(gates).length >= 10);
  assert.match(gates.noPromptEcho.note ?? '', /raised grain store/, 'the echo report names the anchored phrase');
  assert.equal(silentStalls(runs[0].world).length, 9);
});

test('naming variants cannot game the place-variety measure: eleven differently named stores are one kind', () => {
  const gates: Record<string, Gate> = societyGates([{ label: 'hollow', seed: 's', arm: 'baseline', world: hollowWorld() }]);
  assert.equal(gates.placeVariety.severity, 'soft', 'world-written kinds are a soft measure (M6)');
  const value = (gates.placeVariety.value as { value: { kinds: number; families: number } }[])[0].value;
  assert.equal(value.kinds, 1);
  assert.equal(value.families, 1);
  // Even with codex kinds, three "kinds" that relieve the same shortfall with the same inputs and outputs count once.
  const w = hollowWorld();
  w.codexKinds = { a: kind('a', 'store', ['food'], [], ['food']), b: kind('b', 'store', ['food'], [], ['food']), c: kind('c', 'store', ['food'], [], ['food']) };
  Object.values(w.places!).forEach((item, index) => Object.assign(item, { kind: 'abc'[index % 3] }));
  const again = (societyGates([{ label: 'variants', seed: 's', arm: 'baseline', world: w }]).placeVariety.value as { value: { kinds: number } }[])[0].value;
  assert.equal(again.kinds, 1);
});

test('NOT MEASURED only when the run did not reach the era; early runs still fail what they can show', () => {
  const young = hollowWorld();
  young.settlement!.clock.year = 12;
  const gates: Record<string, Gate> = societyGates([{ label: 'young', seed: 's', arm: 'baseline', world: young }]);
  assert.equal(gates.placeVariety.pass, null);
  assert.match(gates.placeVariety.note ?? '', /not measured/);
  assert.equal(gates.diversity.pass, false, "residents' choices are measured once there are enough initiatives, at any age");
  assert.equal(gates.treadmill.pass, false, 'a treadmill fails at any age');
  assert.equal(gates.residentProduction.pass, null);
  assert.equal(gates.noSilentStalls.pass, false, 'ghost plans fail at any age');
  assert.equal(gates.noPromptEcho.pass, false, 'echo fails at any age');
});

// ---------------------------------------------------------------- a healthy world

/** Healthy societies of two styles: one with crafts, and a pastoral, governance-minded one that makes nothing but food. */
function healthyWorld(seed: number, style: 'crafts' | 'pastoral' = 'crafts'): World {
  const pastoral = [
    kind('k-tent-' + seed, 'dwelling', ['shelter'], []),
    kind('k-pasture-' + seed, 'field', ['food'], ['food']),
    kind('k-spring-' + seed, 'water', ['water'], ['water']),
    kind('k-moot-' + seed, 'hall', [], []),
    kind('k-cairn-' + seed, 'shrine', [], []),
    kind('k-fold-' + seed, 'field', ['food'], ['food'], ['food']),
    // Each seed's herders keep their own fodder (held, not produced).
    kind('k-byre-' + seed, 'store', [], [], ['fodder-' + seed]),
  ];
  const crafts = [
    kind('k-house-' + seed, 'dwelling', ['shelter'], []),
    kind('k-field-' + seed, 'field', ['food'], ['food']),
    // Each seed's society invents different crafts.
    kind('k-kiln-' + seed, 'workshop', ['materials'], ['pots-' + seed], [], ['clay']),
    kind('k-loom-' + seed, 'workshop', ['wear'], ['cloth-' + seed], [], ['reeds']),
    kind('k-well-' + seed, 'water', ['water'], ['water']),
    kind('k-smithy-' + seed, 'workshop', ['materials'], ['blades-' + seed], [], ['stone']),
    kind('k-shrine-' + seed, 'shrine', [], []),
    kind('k-hall-' + seed, 'hall', ['sickness'], []),
  ].slice(0, 6 + seed % 3);
  const kinds = style === 'pastoral' ? pastoral.filter((_, index) => index < 4 || index === 6 || (index + seed) % 2 === 0) : crafts;
  const temperaments = ['bold and restless', 'careful planner', 'generous host', 'proud loner'];
  const founders = ['ari', 'bryn', 'cato', 'dara'].map((id, index) => person(id, 'h' + (index + 1), { seat: 'seat-' + (index + 1), values: ['value ' + id + ' ' + seed], temperament: temperaments[index], alive: index !== 3, died: index === 3 ? 30 : null }));
  const kids = ['eli', 'fen', 'gus', 'hana'].map((id, index) => person(id, 'h' + (index + 1), { born: 5, generation: 2, parents: [founders[index].id], values: ['value ' + id], temperament: temperaments[(index + 1) % 4] }));
  kids[0].name = 'Ari';
  const leavers = ['ivo', 'jun', 'kai'].map(id => person(id, 'h4', { alive: false, left: 40, generation: 2, born: 10 }));
  const people = [...founders, ...kids, ...leavers];
  const places: Place[] = [];
  kinds.forEach((entry, index) => {
    for (let copy = 0; copy < 2; copy++) places.push(place('pl-' + entry.id + '-' + copy, { kind: entry.id, archetype: entry.renderFamily, built: 10 + index, holdings: {},
      history: [{ year: 9 + index, season: 0, kind: 'planned', text: 'Planned', threads: [] }, { year: 10 + index, season: 0, kind: 'built', text: 'Built', threads: [] }],
      owners: [{ kind: 'household', id: 'h' + ((index + copy) % 4 + 1) }], builders: [founders[(index + copy) % 4].id], maintainers: entry.renderFamily === 'shrine' ? [{ by: { kind: 'household', id: 'h1' }, agreement: null, from: 20, to: null }] : [],
      produced: { '1': Object.fromEntries(entry.outputs.map(output => [output.resource, 4])) } }));
  });
  // Initiatives: every adult acts, each with their own mix and a why that cites their own values.
  const verbs: ActionTerms['verb'][] = style === 'pastoral' ? ['explore', 'set_rule', 'form_agreement', 'found_custom', 'take_role', 'teach', 'claim', 'change_rule', 'build']
    : ['build', 'teach', 'form_agreement', 'set_rule', 'found_custom', 'open_trade', 'take_role', 'explore', 'repair'];
  // What residents say they are doing, in their own words: many different targets, never one repeated.
  const targets = ['the far pasture', 'a winter grazing round', 'the herd count', 'lambing help', 'the spring path', 'a moot for disputes', 'the boundary cairns', 'shearing turns', 'a guide for newcomers',
    'the dry-season wells', 'a feast for the returning herders', 'the old fold', 'tally sticks', 'the river crossing', 'a watch on the ridge', 'the sick ewes'];
  const threads: Thread[] = [];
  const scenes: Scene[] = [];
  const adults = [...founders.slice(0, 3), ...kids];
  let n = 0;
  for (let year = 1; year < 55; year++) {
    const turns: Record<string, { value: ResidentTurn & { why: unknown }; attempts: number[]; source: 'scripted' }> = {};
    for (const [index, who] of adults.entries()) {
      if (who.generation === 2 && year < 21) continue;
      const verb = style === 'pastoral' ? verbs[(index * 3 + year % 3 + seed) % verbs.length] : verbs[(index * 3 + year + seed) % verbs.length];
      const target = places[(index * 5 + year) % places.length];
      const object = style === 'pastoral' ? targets[(n * 7 + seed) % targets.length] : 'plan ' + n + ' of ' + who.id;
      const t = terms(verb, object, [who.id, adults[(index + 1) % adults.length].id], verb === 'build' || verb === 'repair' ? { place: target.id } : {});
      turns['s' + year + ':turn:' + who.id] = { value: { replies: [], initiative: t, messages: [], social: null, note: null, handover: null, why: { text: 'because', cites: { kind: 'value', ref: who.values[0] } } }, attempts: [], source: 'scripted' };
      // Households disagree now and then: every seventh initiative is declined by someone from another household.
      const other = adults.find(item => item.household !== who.household && t.people.includes(item.id)) ?? adults.find(item => item.household !== who.household)!;
      const responses = n % 7 === 0 ? { [who.id]: 'accept' as const, [other.id]: 'decline' as const } : { [who.id]: 'accept' as const };
      threads.push(thread('t' + seed + '-' + n++, who.id, t, year, { produced: verb === 'build' ? { place: target.id } : {}, parties: t.people, responses, status: n % 7 === 1 ? 'refused' : 'agreed' }));
    }
    const state = world({ year, people, households: [], places: [], threads: [] });
    scenes.push({ number: year * 2 - 1, minute: year * 4, hash: '', state, events: [], input: { decisions: [], rulings: {}, routines: false } });
    scenes.push({ number: year * 2, minute: year * 4, hash: '', state, events: [], input: { decisions: [], rulings: {}, routines: false, settlement: { kind: 'round', turns, rulings: {} } } } as unknown as Scene);
  }
  const rules = [{ id: 'rule-tithe-' + seed, kind: (['custom', 'agreement', 'sharing'] as const)[seed % 3], text: 'A share of each harvest to the hall', engineDefault: false, terms: null, parties: ['dara'], places: [], zone: null, start: 20, end: null, thread: null, revisions: [],
    compiled: { who: '', what: '', amount: '', when: '', breach: '', effects: [{ kind: 'stock_move', from: 'h1', to: 'h2', resource: 'food', amount: 1, every: 'year' }], acceptedBy: ['dara'] },
    compile: { status: 'accepted' }, applied: [{ year: 30, season: 0, effect: 'stock_move', amount: 1 }] },
  { id: 'rule-council-' + seed, kind: 'role', text: 'A council of elders', engineDefault: false, terms: null, parties: ['ari'], places: [], zone: null, start: 25, end: null, thread: null, revisions: [],
    compiled: { who: '', what: '', amount: '', when: '', breach: '', effects: [{ kind: 'seat_grant', seat: 'seat-5', to: 'eli' }], acceptedBy: ['ari'] }, compile: { status: 'accepted' }, applied: [{ year: 26, season: 0, effect: 'seat_grant', amount: null }] },
  { id: 'rule-teach-' + seed, kind: seed === 3 ? 'custom' : 'access', text: 'Apprentices learn at the kiln', engineDefault: false, terms: null, parties: ['bryn'], places: [], zone: null, start: 22, end: null, thread: null, revisions: [],
    compiled: { who: '', what: '', amount: '', when: '', breach: '', effects: [{ kind: seed === 3 ? 'teaching_speed' : 'access', skill: null, factor: 2 }], acceptedBy: ['bryn'] } }] as unknown as SettlementRule[];
  const w = world({ year: 55, people, households: [1, 2, 3, 4].map(index => household('h' + index, people.filter(item => item.household === 'h' + index).map(item => item.id))), places, threads, rules, kinds,
    triggers: { review: { wakes: 100, changed: 70 }, thread: { wakes: 80, changed: 50 } }, monitor: { breaches: [{ year: 12, metric: 'food per person', value: 9, low: 1, high: 8, corrected: true }] }, profile: { id: 'healthy-test', version: '1' } });
  w.settlement!.seats = { 'seat-1': { id: 'seat-1', holder: 'ari', history: [{ holder: 'ari', from: 0, to: null, reason: 'founding' }] }, 'seat-5': { id: 'seat-5', holder: 'eli', history: [{ holder: 'eli', from: 26, to: null, reason: 'granted' }] } };
  for (const scene of scenes) scene.state = { ...w, settlement: { ...w.settlement!, clock: { year: scene.minute / 4, season: 0 } } } as World;
  scenes.push({ number: scenes.length + 1, minute: 220, hash: '', state: w, events: [], input: { decisions: [], rulings: {}, routines: false } });
  return Object.assign(w, { scenesForTest: scenes });
}
// Same top shortfall for every household each year, so temperaments can be compared.
const shortfalls = (_world: World, _household: string) => [{ kind: 'food' as const, detail: 'thin harvest', severity: 1 }];

test('a synthetic healthy society passes every hard gate', () => {
  const runs: GateRun[] = [1, 2, 3].map(seed => { const w = healthyWorld(seed) as World & { scenesForTest: Scene[] }; return { label: 'healthy ' + seed, seed: 's' + seed, arm: 'baseline', world: w, scenes: w.scenesForTest }; });
  const gates: Record<string, Gate> = societyGates(runs, { shortfalls });
  const failed = failedGates(gates);
  assert.deepEqual(failed, [], failed.map(name => name + ': ' + JSON.stringify(gates[name]).slice(0, 400)).join('\n'));
  for (const name of ['diversity', 'treadmill', 'placeVariety', 'residentProduction', 'noSilentStalls', 'agencyChanges', 'agencyGenerations', 'institutionsMatter', 'politics', 'divergence', 'economySane', 'distinctMixes', 'citesOwnValues', 'temperamentMatters', 'noPromptEcho', 'noEcho', 'beats'])
    assert.equal(gates[name].pass, true, name + ': ' + JSON.stringify(gates[name]).slice(0, 400));
});

test('a society is not hollow just because one stream is: each gate flips on its own evidence', () => {
  const w = healthyWorld(1) as World & { scenesForTest: Scene[] };
  const run = (world: World, scenes?: Scene[]): GateRun[] => [{ label: 'one', seed: 's1', arm: 'baseline', world, scenes }];
  // A monitor breach nobody corrected fails the economy gate.
  (w.settlement as unknown as { monitor: { breaches: { corrected: boolean }[] } }).monitor.breaches[0].corrected = false;
  assert.equal(societyGates(run(w, w.scenesForTest), { shortfalls }).economySane.pass, false);
  // A rule that was compiled but never fired does not make institutions matter.
  for (const rule of Object.values(w.settlementRules!)) (rule as unknown as { applied: unknown[] }).applied = [];
  assert.equal(societyGates(run(w, w.scenesForTest), { shortfalls }).institutionsMatter.pass, false);
  // Citing a value the resident does not hold is not a citation.
  for (const scene of w.scenesForTest) for (const turn of Object.values(scene.input.settlement?.turns ?? {})) (turn.value as unknown as { why: { cites: { ref: string } } }).why.cites.ref = 'somebody else entirely';
  assert.equal(societyGates(run(w, w.scenesForTest), { shortfalls }).citesOwnValues.pass, false);
});

test('a place planned for more than two years needs a stall line', () => {
  const w = hollowWorld();
  for (const item of Object.values(w.places!)) if (item.status === 'planned') item.history.push({ year: item.history[0].year + 1, season: 0, kind: 'stalled' as never, text: 'Short of stone', threads: [] });
  assert.equal(silentStalls(w).length, 0);
});

test('phrase matching ignores stopword glue but catches content phrases', () => {
  assert.deepEqual([...phrases('build a raised grain store')], ['build a raised', 'a raised grain', 'raised grain store']);
  assert.equal(phrases('one of the').size, 0);
});

// ---------------------------------------------------------------- beats

test('detectBeats finds politics, culture, economy, memory and survival beats and links records', () => {
  const w = healthyWorld(1);
  const beats = detectBeats(w);
  const kinds = new Set(beats.map(item => item.kind));
  for (const kind of ['new_kind', 'named_after_founder', 'place_kept_for_meaning', 'schism', 'governance_invented', 'custom_outlives_founders']) assert.ok(kinds.has(kind), kind + ' in ' + [...kinds].join(', '));
  for (const item of beats) { assert.ok(item.records.length > 0, item.id); assert.ok(item.category); }
  assert.equal(new Set(beats.map(item => item.id)).size, beats.length, 'beat ids are unique');
  assert.deepEqual(detectBeats(w), beats, 'pure and deterministic');
});

test('a faction is households that side together in split threads, and a hollow world has no political beats', () => {
  const people = ['ari', 'bryn', 'cato', 'dara'].map((id, index) => person(id, 'h' + (index + 1)));
  const threads = [0, 1, 2, 3].map(index => thread('f' + index, 'ari', terms('set_rule', 'x' + index, ['ari', 'bryn', 'cato']), 5 + index, { responses: { ari: 'accept', bryn: 'accept', cato: 'decline' } }));
  const w = world({ year: 10, people, households: [1, 2, 3, 4].map(index => household('h' + index, [people[index - 1].id])), places: [], threads });
  const factions = detectBeats(w).filter(item => item.kind === 'faction');
  assert.equal(factions.length, 1);
  assert.deepEqual(factions[0].records.filter(id => id.startsWith('h')), ['h1', 'h2']);
  assert.equal(detectBeats(hollowWorld()).filter(item => item.category === 'politics').length, 0);
});

/** Every module a file reaches through relative imports (static and dynamic), as absolute file URLs. */
function reachable(entry: URL) {
  const seen = new Set<string>(), queue = [entry.href];
  while (queue.length) {
    const href = queue.pop()!;
    if (seen.has(href)) continue;
    seen.add(href);
    let text = '';
    try { text = readFileSync(new URL(href), 'utf8'); } catch { continue; }
    for (const match of text.matchAll(/(?:from|import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) queue.push(new URL(match[1], href).href);
  }
  return seen;
}
test('beat text never reaches a prompt: no view or prompt builder reaches settlement-beats, even indirectly', () => {
  const beats = new URL('../packages/sim/settlement-beats.ts', import.meta.url).href;
  // The modules that build what a model sees: views, the provider that sends them, profiles, and the scripted inputs.
  const builders = ['../packages/sim/settlement-views.ts', '../packages/sim/settlement-profiles.ts', '../packages/agency/provider.ts', '../packages/sim/settlement-r3/settlement-views.ts']
    .map(path => new URL(path, import.meta.url));
  for (const builder of builders) assert.ok(!reachable(builder).has(beats), builder.pathname + ' reaches settlement-beats');
  // The engine itself never imports beats either (beats are never stored in run state).
  const engine = new URL('../packages/sim/settlement.ts', import.meta.url);
  assert.ok(!reachable(engine).has(beats), 'the settlement engine reaches settlement-beats');
  // Sanity: the check does see real imports.
  assert.ok(reachable(new URL('./evals/settlement-gates.ts', import.meta.url)).has(beats));
});

// ---------------------------------------------------------------- wave 2 (M6, H3, H4): the failures we actually saw live

/**
 * The wave-1 live run in miniature: the founding camp needs reeds, so residents repair camps over and over; the world
 * coins one "proper household camp" and everyone builds that; one household's succession custom is copied by the rest
 * in near-identical words; nobody opposes anybody.
 */
export function campTreadmillWorld(seed = 1): World {
  const people = ['ari', 'bryn', 'cato', 'dara'].map((id, index) => person(id, 'h' + (index + 1), { seat: 'seat-' + (index + 1), values: ['shelter for ' + id] }));
  const households = [1, 2, 3, 4].map(index => ({ ...household('h' + index, [people[index - 1].id]), name: people[index - 1].name + "'s household" }));
  const camp = kind('camp', 'dwelling', ['shelter'], []), proper = kind('household-camp', 'dwelling', ['shelter'], []);
  camp.name = 'Founding camp'; camp.createdBy = 'founding'; proper.name = 'Proper household camp';
  const places = people.map((who, index) => place('camp-' + index, { name: 'Founding camp of ' + who.name + "'s household", kind: 'camp', archetype: 'dwelling', project: null, owners: [{ kind: 'household', id: 'h' + (index + 1) }] } as Parameters<typeof place>[1]));
  const custom = 'When a seat holder thinks their line may not be clear, they say who should follow them and leave a clear handover on record';
  const rules = [{ id: 'rule-handover', kind: 'custom', text: custom, engineDefault: false, terms: null, parties: ['ari'], places: [], zone: null, start: 2, end: null, thread: null, revisions: [] }] as unknown as SettlementRule[];
  const threads: Thread[] = [];
  let n = 0;
  for (let year = 1; year <= 20; year++) for (const season of [0, 2]) for (const [index, who] of people.entries()) {
    const roll = (year * 4 + season + index + seed) % 10;
    const t = roll < 6 ? terms('repair', roll % 2 ? 'our household camp' : 'founding camp of ' + who.name + "'s household", [who.id], { place: 'camp-' + index })
      : roll < 8 ? terms('build', 'proper household camp', [who.id], { zone: 'z1' })
      : roll < 9 ? terms('found_custom', 'clear handover for seats', [who.id], { wording: 'When a seat holder thinks their line may be unclear, they say who should follow them and leave a clear handover on record' })
      : terms('open_trade', 'reeds for the camp', [who.id]);
    threads.push(thread('w' + seed + '-' + n++, who.id, t, year, { opened: { year, season } }));
  }
  const w = world({ year: 24, people, households, places, threads, rules, kinds: [camp, proper], triggers: { review: { wakes: 100, changed: 80 } } });
  return w;
}

test('the wave-1 camp treadmill FAILS the treadmill, choice-diversity and echo gates, for those reasons', () => {
  const runs: GateRun[] = [1, 2].map(seed => ({ label: 'camps ' + seed, seed: 's' + seed, arm: 'baseline', world: campTreadmillWorld(seed) }));
  const gates: Record<string, Gate> = societyGates(runs);
  assert.equal(gates.treadmill.pass, false);
  assert.match(gates.treadmill.note ?? '', /repair\|camp/, 'the treadmill report names the cluster: ' + gates.treadmill.note);
  assert.equal(gates.diversity.pass, false);
  assert.equal(gates.noEcho.pass, false);
  assert.match(gates.noEcho.note ?? '', /name:household camp|rule:/, 'codex echo names the coined kind or the copied custom: ' + gates.noEcho.note);
  assert.equal(gates.politics.pass, false, 'nobody opposed anybody');
  for (const name of ['treadmill', 'diversity', 'noEcho', 'politics']) assert.ok(failedGates(gates).includes(name), name + ' is a hard failure');
  // Repairing an existing place by its name is a reference, not echo; building the coined kind by its name is.
  const repairs = treadmill(runs[0]);
  assert.ok(repairs && repairs.worst && repairs.worst.share > .3);
});

test('a pastoral, governance-minded society with no crafts passes every hard gate', () => {
  const runs: GateRun[] = [1, 2, 3].map(seed => { const w = healthyWorld(seed, 'pastoral') as World & { scenesForTest: Scene[] }; return { label: 'pastoral ' + seed, seed: 's' + seed, arm: 'baseline', world: w, scenes: w.scenesForTest }; });
  const gates: Record<string, Gate> = societyGates(runs, { shortfalls });
  const failed = failedGates(gates);
  assert.deepEqual(failed, [], failed.map(name => name + ': ' + JSON.stringify(gates[name]).slice(0, 400)).join('\n'));
  assert.equal(gates.residentProduction.severity, 'soft', 'production is scenario-dependent');
  assert.notEqual(gates.residentProduction.pass, true, 'it makes fewer than three non-food outputs, and that is only a soft note');
  for (const name of ['diversity', 'treadmill', 'politics', 'institutionsMatter', 'noPromptEcho', 'noEcho']) assert.equal(gates[name].pass, true, name + ': ' + JSON.stringify(gates[name]).slice(0, 300));
});

test('target clusters ignore names, possessives and colour words, so a treadmill cannot hide behind rewording', () => {
  const w = campTreadmillWorld();
  const cluster = (verb: ActionTerms['verb'], object: string) => targetCluster(w, terms(verb, object, ['ari']));
  assert.equal(cluster('repair', 'our household camp'), 'repair|camp');
  assert.equal(cluster('repair', "Founding camp of Ari's household"), 'repair|camp');
  assert.equal(cluster('repair', 'the sturdy household camp'), 'repair|camp');
  assert.equal(cluster('open_trade', 'reeds for timber'), 'open_trade|reed');
  assert.notEqual(cluster('build', 'a gathering hall'), cluster('build', 'stone steps'));
});

test('politics needs opposition between households, across seeds', () => {
  const quiet: GateRun[] = [1, 2].map(seed => ({ label: 'quiet ' + seed, seed: 's' + seed, arm: 'baseline', world: campTreadmillWorld(seed) }));
  assert.equal(societyGates(quiet).politics.pass, false);
  // Two households declining each other's initiatives twice is opposition.
  const split = campTreadmillWorld(1);
  Object.values(split.threads!).slice(0, 2).forEach(item => { item.responses = { [item.proposer]: 'accept', [item.proposer === 'bryn' ? 'cato' : 'bryn']: 'decline' }; });
  assert.equal(splitThreads(split).length, 2);
  assert.equal(societyGates([{ label: 'split', seed: 's1', arm: 'baseline', world: split }, quiet[1]]).politics.pass, true, 'one of two seeds is half');
  // A decline from the proposer's own household is not opposition between households.
  const own = campTreadmillWorld(1);
  own.people!.eve = person('eve', 'h1');
  Object.values(own.threads!).filter(item => item.proposer === 'ari').slice(0, 3).forEach(item => { item.responses = { ari: 'accept', eve: 'decline' }; });
  assert.equal(splitThreads(own).length, 0);
});

test('institutions matter only with two distinct compiled institutions with effects, or a constitutional change', () => {
  const w = healthyWorld(1);
  const rules = w.settlementRules!;
  const only = (ids: string[]) => { for (const [id, rule] of Object.entries(rules)) if (!ids.includes(id)) (rule as unknown as { applied: unknown[] }).applied = []; };
  only(['rule-tithe-1']);
  const one = societyGates([{ label: 'one', seed: 's', arm: 'baseline', world: w }], { shortfalls });
  assert.equal(one.institutionsMatter.pass, false, 'a single tithe is not enough');
  (w.settlement as unknown as { constitution: Partial<Constitution> }).constitution = { version: 2, defaults: [], history: [{ version: 2, rule: 'rule-council-1', thread: null, year: 30, season: 0, text: 'decisions by majority of households' }] };
  assert.equal(societyGates([{ label: 'changed', seed: 's', arm: 'baseline', world: w }], { shortfalls }).institutionsMatter.pass, true, 'one constitutional change is');
});

test('governance_invented needs a new seat, a seat institution or a constitutional change, never a bare take_role', () => {
  const w = campTreadmillWorld();
  w.threads!.role = thread('role', 'ari', terms('take_role', 'keeper of the reeds', ['ari']), 5);
  assert.equal(detectBeats(w).filter(item => item.kind === 'governance_invented').length, 0);
  (w.settlement as unknown as { constitution: Partial<Constitution> }).constitution = { version: 2, defaults: [], history: [{ version: 2, rule: 'rule-x', thread: 'role', year: 9, season: 0, text: 'a majority of households decides shared matters' }] };
  assert.equal(detectBeats(w).filter(item => item.kind === 'governance_invented').length, 1);
});

test('power_concentration is not produced by defaults alone', () => {
  const w = campTreadmillWorld();
  // Every seat is still held by its founder and every place is a founding camp: nothing anyone decided is concentrated.
  w.settlement!.seats = Object.fromEntries(['seat-1', 'seat-2', 'seat-3', 'seat-4'].map((id, index) => [id, { id, holder: ['ari', 'ari', 'ari', 'dara'][index], history: [{ holder: 'ari', from: 0, to: null, reason: index < 3 ? 'founder' : 'world default: oldest adult of the household' }] }]));
  for (const id of ['ari', 'bryn', 'cato']) w.people![id].household = 'h1';
  assert.equal(detectBeats(w).filter(item => item.kind === 'power_concentration').length, 0);
  w.settlement!.seats['seat-2'].history.push({ holder: 'ari', from: 10, to: null, reason: 'chosen by the residents' });
  assert.equal(detectBeats(w).filter(item => item.kind === 'power_concentration').length, 1);
});

test('reform is political only when another household declined it', () => {
  const w = campTreadmillWorld();
  w.people!.eli = person('eli', 'h2', { generation: 2, born: 0, parents: ['bryn'] });
  const rule = w.settlementRules!['rule-handover'];
  rule.revisions = [{ year: 2, season: 0, thread: null, text: rule.text }, { year: 20, season: 0, thread: 'change', text: 'changed' }] as never;
  w.threads!.change = thread('change', 'eli', terms('change_rule', 'handover', ['eli']), 20);
  const kinds = () => detectBeats(w).filter(item => item.records.includes('change') && item.category !== 'unusual').map(item => item.kind);
  assert.deepEqual(kinds(), ['amendment']);
  w.threads!.change.responses = { eli: 'accept', cato: 'decline' };
  assert.deepEqual(kinds(), ['reform']);
});

test('fallback shares are reported per row, and a default deciding most outcomes is a soft failure', () => {
  const w = campTreadmillWorld();
  (w.settlement as unknown as { fallbacks: Record<string, FallbackTally> }).fallbacks = { E18: { fired: 80, outcomes: 80 }, O1: { fired: 2, outcomes: 20 } };
  const gates: Record<string, Gate> = societyGates([{ label: 'f', seed: 's', arm: 'baseline', world: w }]);
  assert.equal(gates.fallbacks.severity, 'soft');
  assert.equal(gates.fallbacks.pass, false);
  assert.match(gates.fallbacks.note ?? '', /E18 100% \(no agent-decided outcomes reported\)/);
  assert.doesNotMatch(gates.fallbacks.note ?? '', /O1/);
  assert.deepEqual(fallbackShares(w)?.O1, { fired: 2, outcomes: 20, share: .1, agentsReported: true });
  assert.ok(!failedGates(gates).includes('fallbacks'), 'soft gates never fail the run');
});

test('codex echo counts coined names and other people\'s customs, but not naming a place being repaired or a household', () => {
  const w = campTreadmillWorld();
  assert.deepEqual(codexEchoes(w, 'bryn', terms('build', 'a proper household camp', ['bryn'])), ['name:proper household', 'name:household camp']);
  assert.deepEqual(codexEchoes(w, 'bryn', terms('repair', 'our proper household camp', ['bryn'], { place: 'camp-1' })), []);
  assert.ok(codexEchoes(w, 'bryn', terms('found_custom', 'handover', ['bryn'], { wording: 'they say who should follow them' })).some(hit => hit.startsWith('rule:')));
  assert.deepEqual(codexEchoes(w, 'ari', terms('found_custom', 'handover', ['ari'], { wording: 'they say who should follow them' })), [], 'reusing your own custom is not echo');
  assert.deepEqual(codexEchoes(w, 'bryn', terms('form_agreement', "Cato's household and Dara's household", ['bryn'])), []);
});
