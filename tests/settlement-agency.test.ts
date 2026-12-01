import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import { behaviorProfileSchema, residentTurnSchema } from '../packages/contracts/settlement.ts';
import type { ActionTerms, BudgetNote, Person, ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { providerSchema } from '../packages/agency/provider.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, forkedWorld, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import type { Ctx } from '../packages/sim/settlement.ts';
import { die, formPerson, nameChildren, newPerson, shortfallSeasonEnd } from '../packages/sim/settlement-people.ts';
import { loadProfile, residentInstructionsFor } from '../packages/sim/settlement-profiles.ts';
import { nextGovernor } from '../packages/sim/settlement-budget.ts';
import { checkWhy, mayInitiate } from '../packages/sim/settlement-threads.ts';
import { residentView } from '../packages/sim/settlement-views.ts';

// Stream B (agency, prompts, people): neutral prompts, why-citations, everyone acts, faster disputes, no standing
// stance, heirs' inheritance review, households, naming, coming-of-age formation and relevance-ranked views.

const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
type Turns = Record<string, Partial<ResidentTurn> | ((world: World) => Partial<ResidentTurn>)>;

function game(seed: string, prepare?: (world: World) => void) {
  const start = initialSettlement(seed, { years: 25, hazard: 'calm', founders: defaultFounders });
  prepare?.(start);
  const scenes: Scene[] = [baseline(start)];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}, budget?: BudgetNote): ReturnType<typeof prepareSettlement> => {
    const previous = scenes.at(-1)!;
    const planned = budget ? { ...previous.state, settlement: { ...previous.state.settlement!, thrift: budget.thrift, governor: nextGovernor(previous.state.settlement!.governor, budget, previous.state.minute) } } : previous.state;
    const plan = prepareSettlement(planned, scenes.length);
    if (Object.keys(turns).length && plan.kind === 'season' && scenes.length < 300) { play({}, budget); return play(turns, budget); }
    const turnFor = (person: string) => { const entry = turns[person]; return typeof entry === 'function' ? entry(previous.state) : entry; };
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty(), ...turnFor(turn.person) }, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    if (budget) input.budget = budget;
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return plan;
  };
  const thread = (topic: RegExp) => Object.values(world().threads!).find(item => topic.test(item.topic))!;
  return { scenes, world, play, thread };
}
const called = (plan: ReturnType<typeof prepareSettlement>) => plan.kind === 'round' ? plan.turns.map(turn => turn.person) : [];
const ctxOf = (world: World): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input: { kind: 'round', turns: {}, rulings: {} } });
/** Adds a person born into a household with two parents (a child of the founders' generation). */
function addChild(world: World, id: string, age: number, parents: string[], household: string): Person {
  const year = world.settlement!.clock.year;
  const person = { ...newPerson(id, id[0].toUpperCase() + id.slice(1), year - age, household, null, undefined, 2), parents };
  world.people![id] = person;
  world.households![household].members.push(id);
  for (const parent of parents) world.people![parent].children.push(id);
  return person;
}

// ---------------------------------------------------------------- neutral prompts

/** Concrete things a settlement could build or make. None may appear in an instruction or engine feedback string. */
const concrete = /\b(granary|grain|store(house)?s?|barn|silo|house|hut|home|dwelling|field|farm|garden|orchard|well|cistern|wall|fence|palisade|gate|tower|workshop|forge|smithy|kiln|mill|oven|bakery|hall|shrine|temple|altar|dock|pier|boat|bridge|road|path|canal|ditch|dam|terrace|pen|corral|market|school|granaries)\b/i;
const examples = /\b(e\.g\.|for example|for instance|such as|like a)\b|build an? \w+|"[a-z ]+ an? [a-z ]+"/i;

test('no instruction or engine feedback string names a concrete object or an example action (A1, A2, A3)', () => {
  const directory = new URL('../packages/scenarios/profiles/', import.meta.url);
  const current = readdirSync(directory).filter(name => !name.includes('@'));
  assert.ok(current.length >= 1);
  for (const name of current) {
    const profile = behaviorProfileSchema.parse(JSON.parse(readFileSync(new URL(name, directory), 'utf8')));
    for (const [key, text] of Object.entries({ resident: profile.residentInstructions, ruling: profile.worldRulingInstructions, worldTurn: profile.worldTurnInstructions,
      narrator: profile.narratorInstructions, compiler: profile.compilerInstructions, ...profile.traitDescriptions })) {
      assert.doesNotMatch(text, concrete, name + ' ' + key);
      assert.doesNotMatch(text, examples, name + ' ' + key);
    }
    assert.doesNotMatch(profile.residentInstructions, /\bfour\b/i, 'the seat count is never written into the text (A3)');
    assert.doesNotMatch(profile.worldTurnInstructions, /quiet/i, 'the world turn has no quiet bias (W1)');
  }
  // The live seat count is written in at call time.
  const world = initialSettlement('seats', { years: 4, hazard: 'calm', founders: defaultFounders });
  const text = residentInstructionsFor(world);
  assert.match(text, /4 seats/);
  assert.doesNotMatch(text, /\{seats\}/);
  // Default founders' traits are descriptions with no objects either.
  for (const founder of defaultFounders) for (const description of Object.values(founder.traits ?? {})) assert.doesNotMatch(description, concrete);
  // M2 (wave 2): the engine judges no initiative too small (that is the world's ruling), and what it says carries no menu.
  const { play, world: now } = game('small-b');
  play({ ari: { initiative: terms({ verb: 'other', object: 'fetch water this morning', people: ['ari'] }) } });
  const ari = now().people!.ari;
  const said = [...ari.memory.feedback.map(item => item.text), ...now().settlement!.wakes.filter(item => item.person === 'ari').map(item => item.reason)].map(text => text.replace('fetch water this morning', ''));
  assert.ok(!said.some(text => /five years/.test(text)), 'no engine-side five-year verdict');
  assert.equal(now().settlement!.counters.tooSmall, 0);
  for (const text of said) { assert.doesNotMatch(text, concrete); assert.doesNotMatch(text, examples); assert.doesNotMatch(text, /\b(build|set a rule|form an agreement|teach|claim land)\b/); }
});

test('the resident turn schema is strict for the provider and carries why, partner, names, formation and the explicit terms fields', () => {
  const schema = providerSchema('resident_turn') as { required: string[]; properties: Record<string, { anyOf?: { properties?: Record<string, unknown>; required?: string[] }[] }> };
  for (const key of ['why', 'partner', 'names', 'formation', 'initiative']) assert.ok(schema.required.includes(key), key);
  const initiative = schema.properties.initiative.anyOf!.find(item => item.properties)!;
  for (const key of ['owners', 'keeper', 'shares', 'heir', 'seat', 'wording']) assert.ok(initiative.required!.includes(key), key);
  // Older recorded turns (without the new fields) still parse; missing fields read as null.
  const parsed = residentTurnSchema.parse({ ...empty(), initiative: terms({ verb: 'teach', object: 'farming', people: ['ari'] }) });
  assert.equal(parsed.why, null);
  assert.equal(parsed.initiative!.keeper, null);
});

// ---------------------------------------------------------------- why-citations

test('each initiative records the why it cites, checked against the resident’s own records', () => {
  const { play, world, thread } = game('why');
  play({
    ari: { initiative: terms({ verb: 'form_agreement', object: 'stand by each other through lean years', people: ['ari', 'bryn'] }),
      why: { text: 'A household needs friends it can count on.', cites: { kind: 'value', ref: 'a promise once made is kept' } } },
    cato: { initiative: terms({ verb: 'teach', object: 'farming', people: ['cato', 'lio'] }),
      why: { text: 'Because I said so.', cites: { kind: 'value', ref: 'love of the sea' } } },
    dara: { initiative: terms({ verb: 'explore', object: 'what lies past the ridge', people: ['dara'] }), why: { text: 'I want to see.', cites: { kind: 'trait', ref: 'risk' } } },
  });
  const pact = thread(/stand by each other/);
  assert.deepEqual(pact.why, { text: 'A household needs friends it can count on.', kind: 'value', ref: 'a promise once made is kept', valid: true });
  const agency = world().settlement!.agency!;
  assert.equal(agency.initiatives, 3);
  assert.equal(agency.cited, 2, 'the value Cato does not hold is recorded as not his');
  assert.deepEqual(agency.citedBy, { value: 1, trait: 1 });
  assert.equal(checkWhy(world(), 'bryn', { text: 'Ari and I go back.', cites: { kind: 'relationship', ref: 'ari' } }).valid, false, 'no recorded relationship yet');
  assert.equal(compareReplays(game('why').scenes).valid, true);
});

// ---------------------------------------------------------------- everyone acts (G2)

test('an adult without a seat gets a yearly review and takes an initiative of their own (G2)', () => {
  const { play, world, scenes } = game('people-line');
  play({});
  let tamCalled = false;
  for (let index = 0; index < 12 && !tamCalled; index++) {
    // A17 (v11): Tam holds no skill, so a teaching would be refused up front; an agreement with Lio opens a thread.
    const plan = play({ tam: { initiative: terms({ verb: 'form_agreement', object: 'share the river path', people: ['tam', 'lio'] }), why: { text: 'Lio asked me.', cites: { kind: 'memory', ref: 'nothing yet' } } } });
    tamCalled = called(plan).includes('tam');
  }
  assert.ok(tamCalled, 'Tam is called for a yearly review in year 1');
  assert.equal(world().settlement!.clock.year, 1);
  const opened = Object.values(world().threads!).find(item => item.proposer === 'tam');
  assert.ok(opened, 'Tam’s initiative opened a thread (Lio’s household seat and Tam’s own are asked)');
  assert.equal(world().people!.tam.agency?.initiated, 1);
  assert.equal(world().settlement!.agency!.seatless, 1);
  assert.equal(world().people!.tam.agency?.reviewed, 1);
  // A second initiative the same year is refused with feedback; the year is the limit, not the seat.
  assert.equal(mayInitiate(world(), 'tam'), false);
  assert.equal(mayInitiate(world(), 'ari'), true, 'a seat holder may take one in any turn');
  assert.equal(compareReplays(scenes).valid, true);
});

// ---------------------------------------------------------------- conversation speed (G5)

test('a contested thread runs three rounds and settles within one season (G5)', () => {
  const { play, world, thread } = game('afternoon');
  const rule = (who: 'owners' | 'everyone' | 'named', households: string[] = []) => terms({ verb: 'set_rule', object: 'who holds a seat when its holder dies', people: ['ari'], rule: { kind: 'succession', who, households, share: 'all' } });
  play({ ari: { initiative: rule('owners') } });
  const succession = thread(/who holds a seat/);
  assert.equal(succession.tier, 'contested');
  const minute = world().minute;
  const reply = (person: string) => (now: World) => {
    const current = now.threads![succession.id];
    const who = current.revisions.at(-1)!.terms!.rule!.who;
    if (!current.awaiting.includes(person)) return {};
    if (person === 'bryn' && who === 'owners') return { replies: [{ thread: succession.id, kind: 'counter' as const, text: 'All of us should decide.', terms: rule('everyone') }] };
    if (person === 'ari' && who === 'everyone') return { replies: [{ thread: succession.id, kind: 'counter' as const, text: 'Then name our two households.', terms: rule('named', ['h-ari', 'h-bryn']) }] };
    return { replies: [{ thread: succession.id, kind: 'accept' as const, text: 'Agreed.', terms: null }] };
  };
  const turns = { ari: reply('ari'), bryn: reply('bryn'), cato: reply('cato'), dara: reply('dara') };
  for (let round = 0; round < 3; round++) play(turns);
  const settled = world().threads![succession.id];
  assert.equal(settled.status, 'agreed');
  assert.equal(settled.rounds, 3);
  assert.equal(world().minute, minute, 'all three rounds ran in the same season');
  assert.deepEqual(settled.closed, settled.opened);
  assert.equal(world().settlementRules!['rule:succession'].terms!.who, 'named');
});

// ---------------------------------------------------------------- no standing stance (A12)

test('thrift may defer a thread but never consents for anyone: no standing stance (A12)', () => {
  const { play, world, thread } = game('stance');
  play({ ari: { initiative: terms({ verb: 'form_agreement', object: 'share the spring', people: ['ari', 'bryn'] }) },
    bryn: { initiative: terms({ verb: 'form_agreement', object: 'help at the harvest', people: ['bryn', 'cato'] }) } });
  // Bryn agreed to a form_agreement once (her own proposal); under rules 3 that became a standing yes.
  const spring = thread(/share the spring/);
  assert.ok(spring.awaiting.includes('bryn'));
  const thrift: BudgetNote = { thrift: true, era: 0, allowance: 0, exhausted: true };
  for (let index = 0; index < 6; index++) play({}, thrift);
  const after = world().threads![spring.id];
  assert.notEqual(after.responses.bryn, 'accept', 'nobody accepted on Bryn’s behalf');
  assert.equal(world().settlement!.counters.autoAccepted ?? 0, 0);
  assert.ok(['open', 'parked'].includes(after.status));
});

// ---------------------------------------------------------------- heirs

test('a death wakes the heirs for an inheritance review in their first year', () => {
  const start = initialSettlement('heirs', { years: 25, hazard: 'calm', founders: defaultFounders });
  addChild(start, 'mira', 20, ['cato', 'lio'], 'h-cato');
  const ctx = ctxOf(start);
  die(ctx, 'cato', 'illness');
  const world = ctx.journal.world;
  const wakes = world.settlement!.wakes.filter(item => item.kind === 'inheritance');
  assert.ok(wakes.some(item => item.person === 'mira'), 'the adult child reviews what Cato held');
  const holder = world.settlement!.seats['seat-3'].holder!;
  assert.ok(wakes.some(item => item.person === holder), 'the seat’s successor does too');
  assert.match(wakes[0].reason, /Inheritance review/);
  // The heir is callable without a seat, from the wake.
  const plan = prepareSettlement(world, 2);
  assert.equal(plan.kind, 'round');
  assert.ok(called(plan).includes('mira'));
});

// ---------------------------------------------------------------- people (P4, P7, P8)

test('a youth forms values, temperament and traits from parents and teachers at coming of age, with provenance (P8)', () => {
  // By the youth's own call: each value cites who it came from.
  const { play, world } = game('youth', start => {
    addChild(start, 'ivo', 16, ['ari', 'tam'], 'h-ari');
    start.settlement!.wakes.push({ person: 'ivo', reason: 'You came of age (16).', subject: 'ivo', cause: null, kind: 'coming_of_age' });
  });
  const plan = play({ ivo: { formation: { values: [{ text: 'a promise once made is kept', from: 'ari' }, { text: 'seeing far places', from: null }],
    temperament: { text: 'careful but curious', from: 'ari' }, traits: [{ trait: 'risk', text: 'weighs things like his father', from: 'ari' }] } } });
  assert.ok(called(plan).includes('ivo'));
  const ivo = world().people!.ivo;
  assert.deepEqual(ivo.values, ['a promise once made is kept', 'seeing far places']);
  assert.equal(ivo.agency?.formedBy, 'turn');
  assert.ok(ivo.influences!.some(item => item.from === 'ari' && item.what === 'value: a promise once made is kept'));
  assert.ok(ivo.influences!.some(item => item.from === 'ivo' && /seeing far places/.test(item.what)), 'a value of their own cites themselves');
  assert.equal(ivo.skills.carpentry?.level, 1, 'household skills pass by apprenticeship at level 1');
  assert.equal(ivo.skills.carpentry?.teacher, 'ari');
  // By the Law fallback when the youth says nothing: drawn from the parents, still with provenance.
  const start = initialSettlement('youth-law', { years: 25, hazard: 'calm', founders: defaultFounders });
  addChild(start, 'nell', 16, ['cato', 'lio'], 'h-cato');
  start.people!.lio.values = ['a quiet life'];
  const ctx = ctxOf(start);
  formPerson(ctx, 'nell', null);
  const nell = ctx.journal.world.people!.nell;
  assert.equal(nell.agency?.formedBy, 'law');
  assert.ok(nell.values.length > 0 && nell.values.every(value => ['his children will stand higher than he did', 'the old songs and rites of his family', 'a quiet life'].includes(value)));
  assert.ok(nell.influences!.filter(item => item.what.startsWith('value')).every(item => ['cato', 'lio'].includes(item.from)), 'values cite the parents');
  assert.equal(nell.temperament, 'stubborn and proud');
  assert.ok(Object.keys(nell.traits ?? {}).length >= 5, 'traits come from Cato');
  // The youth's view leads with who shaped them.
  const view = residentView(ctx.journal.world, { id: 'v', person: 'nell', seat: null, reasons: [] });
  assert.ok(view.you.shapedBy.some(item => item.id === 'cato'));
});

test('a household forms when two people both ask (P4), and parents name their child (P7)', () => {
  const { play, world } = game('pair', start => {
    // Pinned to profile v8: from v9 (P10) the Law makes Ari and Tam, founders sharing a household, a couple in the first year,
    // before Tam's turn comes; the v9 asks are covered in tests/settlement-v4-society.test.ts.
    start.settlement!.profile = { id: 'default', version: '8' };
    start.people!.oswin = { ...newPerson('oswin', 'Oswin', -30, 'h-bryn', null), agency: { formed: 0, formedBy: 'setup' } };
    start.households!['h-bryn'].members.push('oswin');
  });
  play({ tam: { partner: { with: 'oswin', text: 'Come live with us.' } } });
  for (let index = 0; index < 20 && !world().people!.tam.agency?.asked; index++) play({ tam: { partner: { with: 'oswin', text: 'Come live with us.' } } });
  assert.equal(world().people!.tam.agency?.asked, 'oswin');
  assert.ok(world().settlement!.wakes.some(item => item.person === 'oswin' && item.kind === 'partner'), 'Oswin is asked directly');
  const next = play({ oswin: { partner: { with: 'tam', text: 'Yes.' } } });
  assert.ok(called(next).includes('oswin'));
  assert.equal(world().people!.tam.agency?.partner, 'oswin');
  assert.equal(world().people!.oswin.household, 'h-ari', 'the second to ask moves in');
  assert.ok(world().households!['h-ari'].members.includes('oswin') && !world().households!['h-bryn'].members.includes('oswin'));
  // P7: naming a newborn.
  const base = initialSettlement('naming', { years: 25, hazard: 'calm', founders: defaultFounders });
  addChild(base, 'zo', 0, ['ari', 'tam'], 'h-ari');
  const ctx = ctxOf(base);
  nameChildren(ctx, 'ari', [{ child: 'zo', name: 'Wren' }]);
  assert.equal(ctx.journal.world.people!.zo.name, 'Wren');
  assert.equal(ctx.journal.world.people!.zo.agency?.namedBy, 'ari');
  nameChildren(ctx, 'tam', [{ child: 'zo', name: 'Other' }]);
  assert.equal(ctx.journal.world.people!.zo.name, 'Wren', 'a child is named once');
});

// ---------------------------------------------------------------- views (V1) and founder swap

test('the view leads with the person and ranks places by relevance, so founder-era places stay visible to heirs (V1)', () => {
  const start = initialSettlement('ranked', { years: 25, hazard: 'calm', founders: defaultFounders });
  const place = (id: string, owner: string, zone: string, built: number) => ({ id, name: id, purpose: id, archetype: 'workshop' as const, zone, position: [0, 0] as [number, number], capacity: 1, condition: 1,
    status: 'in_use' as const, exposure: 0, owners: [{ kind: 'household' as const, id: owner }], builders: [], maintainers: [], access: null, holdings: {}, yield: {}, built, project: null, history: [] });
  const zone = start.households!['h-ari'].zone;
  start.places!['place:old'] = { ...place('place:old', 'h-ari', zone, 0), builders: ['ari'] };
  for (let index = 0; index < 40; index++) start.places!['place:n' + index] = place('place:n' + index, 'h-bryn', 'far-' + index, 10);
  start.settlement!.clock.year = 30;
  addChild(start, 'heir', 20, ['ari', 'tam'], 'h-ari');
  const view = residentView(start, { id: 'v', person: 'heir', seat: null, reasons: [] });
  assert.ok(view.places.some(item => item.id === 'place:old'), 'the founder-era place the household owns is in view');
  assert.ok(view.inherited.places.some(item => item.id === 'place:old'));
  assert.ok(view.places.length <= 24);
  assert.deepEqual(Object.keys(view.you).slice(0, 10), ['id', 'name', 'age', 'household', 'seat', 'values', 'temperament', 'traits', 'shapedBy', 'memory']);
  assert.ok(Array.isArray(view.household.shortfalls));
  // H4 (wave 2): the kinds the person can see, never the whole codex digest.
  assert.ok(Array.isArray(view.kinds) && !('codex' in view));
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 40_000);
  const ari = residentView(start, { id: 'v', person: 'ari', seat: 'seat-1', reasons: [] });
  assert.ok(ari.you.traits.some(item => item.trait === 'risk' && item.about && /gamble/.test(item.you)), 'traits are descriptions with the profile’s heading');
});

test('a fork can swap a whole founder: name, values, traits and skills, with memories cleared', () => {
  const { play, world, scenes } = game('swap');
  play({ ari: { social: { to: 'bryn', text: 'Glad you are here.', tone: 'warm' } } });
  const forked = forkedWorld(world(), scenes.length, { kind: 'founder', person: 'bryn', replace: true, name: 'Hesk', values: ['power for my line'], temperament: 'cold and patient',
    traits: { leadership: 'means to rule' }, skills: [{ name: 'trading', level: 3 }] });
  const hesk = forked.people!.bryn;
  assert.equal(hesk.name, 'Hesk');
  assert.deepEqual(hesk.values, ['power for my line']);
  assert.deepEqual(hesk.traits, { leadership: 'means to rule' });
  assert.deepEqual(Object.keys(hesk.skills), ['trading']);
  assert.deepEqual(hesk.memory.relationships, {});
  assert.equal(hesk.memory.inbox.length, 0);
  assert.equal(hesk.seat, 'seat-2', 'the seat and household stay');
  assert.ok(loadProfile('default', '1').residentInstructions.length > 0, 'the archived profile version still loads');
});

test('a physical shortfall lasting two seasons wakes the household’s voice, once (G2)', () => {
  const start = initialSettlement('short', { years: 25, hazard: 'calm', founders: defaultFounders });
  const hungry = (world: World) => { const house = world.households!['h-cato']; house.stocks.food = 0; house.unmet = 3; house.shortSeasons = 2; };
  hungry(start);
  const first = ctxOf(start);
  shortfallSeasonEnd(first);
  const after1 = first.journal.world;
  assert.equal(after1.settlement!.agency!.streaks['h-cato'].food, 1);
  assert.ok(!after1.settlement!.wakes.some(item => item.kind === 'shortfall'), 'one short season wakes nobody');
  hungry(after1);
  const second = ctxOf(after1);
  shortfallSeasonEnd(second);
  const after2 = second.journal.world;
  const wakes = after2.settlement!.wakes.filter(item => item.kind === 'shortfall');
  assert.deepEqual(wakes.map(item => item.person), ['cato']);
  assert.doesNotMatch(wakes[0].reason, concrete, 'the wake states physical facts, no suggestions');
  const third = ctxOf(after2);
  shortfallSeasonEnd(third);
  assert.equal(third.journal.world.settlement!.wakes.filter(item => item.kind === 'shortfall').length, 1, 'a lasting shortfall wakes once, when it reaches two seasons');
});
