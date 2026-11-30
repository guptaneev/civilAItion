import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, ConstitutionChange, Person, ResidentTurn, RuleCompile, SettlementInput } from '../packages/contracts/settlement.ts';
import { physicalVerbs } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { canInitiate, constitutionOf, decides, mustConsent, voiceFor } from '../packages/sim/settlement-core.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { amendConstitution, compileRequests } from '../packages/sim/settlement-compiler.ts';
import { die, successorFor } from '../packages/sim/settlement-people.ts';
import { dayZeroConstitution } from '../packages/sim/settlement-laws.ts';

// Stream C, wave 2 (H1, M4): the decision procedure is the residents' constitution. Offline: turns and compile answers
// are scripted.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const setup = { years: 25, hazard: 'calm' as const, founders: defaultFounders };
type Turns = Record<string, Partial<ResidentTurn>>;
type Compiler = (rule: string, world: World) => RuleCompile | undefined;
const change = (patch: Partial<ConstitutionChange>): ConstitutionChange =>
  ({ initiate: null, consent: null, voice: null, groups: null, offices: null, petitions: null, succession: null, ...patch });
const form = (constitution: ConstitutionChange | null): RuleCompile =>
  ({ who: 'everyone', what: 'how we decide', amount: '', when: 'from now on', breach: 'raised again', effects: [], note: '', constitution });
/** A world with the constitution already amended (as if residents had passed `patch` earlier). */
const amended = (world: World, patch: Partial<ConstitutionChange>) => {
  const next = structuredClone(world);
  next.settlement!.constitution = amendConstitution(constitutionOf(next), change(patch), { rule: null, thread: null, year: 0, season: 0, text: 'test' });
  return next;
};

function game(seed: string, compile: Compiler = () => undefined, prepare: (world: World) => World = world => world) {
  const scenes: Scene[] = [baseline(prepare(initialSettlement(seed, setup)))];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}): SettlementInput['kind'] => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    if (Object.keys(turns).length && plan.kind === 'season' && scenes.length < 300) { play({}); return play(turns); }
    const compilations = Object.fromEntries(compileRequests(previous.state).flatMap(request => {
      const value = compile(request.rule, previous.state);
      return value ? [[request.key, { value, attempts: [], source: 'scripted' as const }]] : [];
    }));
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])), compilations }
      : { kind: 'season', turns: {}, rulings: {}, compilations, ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return plan.kind;
  };
  const reply = (thread: string, kind: 'accept' | 'decline') => ({ replies: [{ thread, kind, text: kind, terms: null }] });
  return { scenes, world, play, reply };
}
const ruleWith = (world: World, text: string) => Object.values(world.settlementRules ?? {}).find(rule => rule.text === text);
const ctxOf = (world: World, number = 1): Ctx => ({ journal: new Journal(world, number), frozen: world, number, input: { kind: 'round', turns: {}, rulings: {} } });
/** Adds an arrival household (one adult, no seat) and wakes its member so they are called. */
function withNewcomers(world: World) {
  const next = structuredClone(world);
  const nia: Person = { ...structuredClone(next.people!.tam), id: 'nia', name: 'Nia', household: 'h-nia', seat: null, parents: [], children: [] };
  next.people!.nia = nia;
  next.households!['h-nia'] = { id: 'h-nia', name: 'Nia’s household', members: ['nia'], stocks: Object.fromEntries(Object.keys(next.codexResources ?? {}).map(id => [id, 0])), home: null, zone: 'clearing', unmet: 0, shortSeasons: 0 };
  next.settlement!.wakes = [...next.settlement!.wakes, { person: 'nia', reason: 'You have arrived.', subject: null, cause: null, kind: 'arrival' }];
  return next;
}
const wakeTam = (world: World) => { const next = structuredClone(world); next.settlement!.wakes = [...next.settlement!.wakes, { person: 'tam', reason: 'Your turn.', subject: null, cause: null, kind: 'review' }]; return next; };

test('day 0 is today’s procedure, labelled as defaults: household veto, unanimity, hereditary seats', () => {
  const world = initialSettlement('day0', setup);
  const c = constitutionOf(world);
  assert.equal(world.settlement!.constitution, undefined, 'no constitution is stored until residents change it');
  assert.equal(c, dayZeroConstitution);
  assert.ok(c.defaults.includes('consent.rules') && c.defaults.includes('initiate.householdConsent') && c.defaults.includes('succession'));
  assert.deepEqual(mustConsent(world, terms({ verb: 'build', object: 'a smokehouse', people: ['tam'], zone: 'clearing' }), 'tam'), ['ari'], 'the household voice must consent');
  assert.equal(voiceFor(world, 'tam'), 'ari');
  assert.equal(canInitiate(world, 'tam'), true);
  assert.equal(successorFor(world, 'seat-1', 'ari').person, 'tam', 'hereditary: the oldest adult of the household');
});

test('a majority-vote constitution passes a rule over one objector; the day-0 count stops firing', () => {
  const text = 'Every household keeps the riverbank path clear';
  const majority = { consent: [{ scope: 'rules' as const, rule: { deciders: 'seats' as const, group: null, threshold: 'majority' as const, share: null, office: null } }] };
  const { world, play, reply, scenes } = game('majority', () => undefined, start => amended(start, majority));
  play({ ari: { initiative: terms({ verb: 'found_custom', object: 'a clear path', people: ['ari'], wording: text }) } });
  const thread = Object.values(world().threads!).find(item => item.proposer === 'ari')!;
  assert.deepEqual([...thread.parties].sort(), ['ari', 'bryn', 'cato', 'dara'], 'the rules scope is decided by the seats');
  play({ bryn: reply(thread.id, 'accept'), cato: reply(thread.id, 'accept'), dara: reply(thread.id, 'decline') });
  assert.equal(world().threads![thread.id].status, 'agreed', 'three of four seats carry it over Dara');
  assert.ok(ruleWith(world(), text), 'the custom is recorded');
  const tally = world().settlement!.fallbacks!.K3;
  assert.ok(tally.outcomes >= 1);
  assert.equal(tally.fired, 0, 'residents set the rules threshold, so the default did not decide');
  assert.equal(compareReplays(scenes).valid, true);

  // The same objection under day 0 refuses a routine thread.
  const day0 = game('majority');
  day0.play({ ari: { initiative: terms({ verb: 'found_custom', object: 'a clear path', people: ['ari', 'dara'], wording: text }) } });
  const other = Object.values(day0.world().threads!).find(item => item.proposer === 'ari')!;
  day0.play({ dara: day0.reply(other.id, 'decline') });
  assert.equal(day0.world().threads![other.id].status, 'refused');
  assert.ok(day0.world().settlement!.fallbacks!.K3.fired >= 1, 'the day-0 unanimity default decided, and is counted');
});

test('a council is created by constitutional change, and then decides rules by majority', () => {
  const text = 'Ari, Bryn and Cato sit as a council that decides our rules by majority';
  const council = change({ groups: [{ id: 'council', name: 'Council', members: ['ari', 'bryn', 'cato'], seats: false }],
    consent: [{ scope: 'rules', rule: { deciders: 'group', group: 'council', threshold: 'majority', share: null, office: null } }] });
  const { world, play, reply, scenes } = game('council', rule => world().settlementRules![rule].text === text ? form(council) : undefined);
  play({ ari: { initiative: terms({ verb: 'found_custom', object: 'a council', people: ['ari'], wording: text }) } });
  while (ruleWith(world(), text)?.compile?.status === 'pending' && scenes.length < 40) play();
  const rule = ruleWith(world(), text)!;
  assert.equal(rule.compile?.status, 'shown');
  const thread = world().threads![rule.compile!.thread!];
  assert.equal(thread.scope, 'constitution');
  assert.deepEqual([...thread.awaiting].sort(), ['ari', 'bryn', 'cato', 'dara'], 'day 0: a constitutional change needs every seat holder');
  assert.equal(world().settlement!.constitution, undefined, 'nothing changes before it passes');
  for (let guard = 0; guard < 20 && world().threads![thread.id].status === 'open'; guard++)
    play({ ari: reply(thread.id, 'accept'), bryn: reply(thread.id, 'accept'), cato: reply(thread.id, 'accept'), dara: reply(thread.id, 'accept') });
  const c = world().settlement!.constitution!;
  assert.ok(c, 'the constitution changed');
  assert.deepEqual(c.groups.council.members, ['ari', 'bryn', 'cato']);
  assert.equal(c.consent.rules.deciders, 'group');
  assert.ok(!c.defaults.includes('consent.rules'), 'the rules scope is no longer a default');
  assert.equal(c.history.at(-1)!.rule, rule.id);
  assert.equal(ruleWith(world(), text)!.kind, 'constitution');
  assert.ok(world().settlement!.fallbacks!.K7.fired >= 1, 'the day-0 constitutional procedure decided it, and is counted');
  // The council now decides: Dara is not asked about a rule.
  assert.deepEqual(mustConsent(world(), terms({ verb: 'found_custom', object: 'a feast day', people: ['dara'], wording: 'a feast day' }), 'dara'), ['ari', 'bryn', 'cato']);
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

test('a constitutional change that fails its own threshold does not apply', () => {
  const text = 'Every adult speaks for themselves';
  const selfVoice = change({ voice: 'self' });
  const { world, play, reply, scenes } = game('failed', rule => world().settlementRules![rule].text === text ? form(selfVoice) : undefined);
  play({ ari: { initiative: terms({ verb: 'found_custom', object: 'every adult speaks', people: ['ari'], wording: text }) } });
  while (ruleWith(world(), text)?.compile?.status === 'pending' && scenes.length < 40) play();
  const rule = ruleWith(world(), text)!;
  const thread = rule.compile!.thread!;
  for (let guard = 0; guard < 20 && world().threads![thread].status === 'open'; guard++)
    play({ ari: reply(thread, 'accept'), bryn: reply(thread, 'accept'), cato: reply(thread, 'accept'), dara: reply(thread, 'decline') });
  assert.notEqual(world().threads![thread].status, 'agreed');
  assert.equal(world().settlement!.constitution, undefined, 'one seat holder declined under unanimity: the procedure is unchanged');
  assert.notEqual(ruleWith(world(), text)!.compile?.status, 'accepted');
  assert.equal(voiceFor(world(), 'tam'), 'ari');
  assert.equal(compareReplays(scenes).valid, true);
});

test('a newcomer household gains a voice by petition, without every seat holder agreeing', () => {
  const { world, play, reply, scenes } = game('petition', () => undefined, withNewcomers);
  assert.equal(voiceFor(world(), 'nia'), null, 'an arrival household has no voice at day 0');
  play({ nia: { initiative: terms({ verb: 'take_role', object: 'a voice for our household', people: ['nia'], seat: 'seat-nia', heir: null }) } });
  const thread = Object.values(world().threads!).find(item => item.proposer === 'nia')!;
  assert.ok(thread, 'the petition opened a thread');
  assert.equal(decides(world(), thread), 'open');
  assert.deepEqual([...thread.awaiting].sort(), ['ari', 'bryn', 'cato', 'dara']);
  for (let guard = 0; guard < 20 && world().threads![thread.id].status === 'open'; guard++)
    play({ ari: reply(thread.id, 'accept'), bryn: reply(thread.id, 'accept'), cato: reply(thread.id, 'decline'), dara: reply(thread.id, 'accept') });
  assert.equal(world().threads![thread.id].status, 'agreed', 'a majority of seat holders grants the petition over Cato');
  assert.equal(world().people!.nia.seat, 'seat-nia');
  assert.equal(voiceFor(world(), 'nia'), 'nia');
  const tally = world().settlement!.fallbacks!.K6;
  assert.ok(tally.fired >= 1, 'the day-0 petition default decided, and is counted');
  assert.equal(compareReplays(scenes).valid, true);
});

test('hereditary succession abolished in favour of election leaves the seat for the residents to fill', () => {
  const world = amended(initialSettlement('election', setup), { succession: { kind: 'election', office: null, text: 'the seat holders choose' } });
  world.settlement!.seats['seat-1'].heir = 'tam';
  const next = successorFor(world, 'seat-1', 'ari');
  assert.equal(next.person, null, 'no automatic heir under election');
  const ctx = ctxOf(world);
  die(ctx, 'ari', 'illness');
  const after = ctx.journal.world;
  assert.equal(after.settlement!.seats['seat-1'].holder, null);
  assert.equal(after.people!.tam.seat, null, 'the named heir does not inherit');
  assert.ok(after.settlement!.wakes.some(wake => wake.kind === 'succession' && wake.subject === 'seat-1'), 'the seat holders are woken to fill it');
  // Day 0 for contrast: the named heir inherits, and the G3 count is recorded as decided by the residents (a named heir).
  const day0 = initialSettlement('election', setup);
  day0.settlement!.seats['seat-1'].heir = 'tam';
  const ctx0 = ctxOf(day0);
  die(ctx0, 'ari', 'illness');
  assert.equal(ctx0.journal.world.settlement!.seats['seat-1'].holder, 'tam');
  assert.deepEqual([ctx0.journal.world.settlement!.fallbacks!.G3.fired, ctx0.journal.world.settlement!.fallbacks!.G3.outcomes], [0, 1]);
});

test('a non-seat adult initiates without their household head once the constitution allows it', () => {
  const free = { initiate: { who: 'adults' as const, group: null, householdConsent: false } };
  const build = terms({ verb: 'build', object: 'a smokehouse', people: ['tam'], zone: 'clearing' });
  assert.deepEqual(mustConsent(amended(initialSettlement('free', setup), free), build, 'tam'), []);
  const { world, play, scenes } = game('free', () => undefined, start => wakeTam(amended(start, free)));
  play({ tam: { initiative: build } });
  const project = Object.values(world().settlementProjects ?? {}).find(item => item.sponsor === 'tam');
  assert.ok(project, 'Tam’s build went ahead as a solo decision');
  assert.equal(project!.thread, null);
  assert.ok(!Object.values(world().threads ?? {}).some(item => item.proposer === 'tam'), 'no thread asked Ari');
  assert.equal(compareReplays(scenes).valid, true);
  // Seats-only initiative: Tam may not initiate at all.
  assert.equal(canInitiate(amended(initialSettlement('free', setup), { initiate: { who: 'seats', group: null, householdConsent: true } }), 'tam'), false);
});

test('`other` opens a thread and goes to the compiler, never to a world ruling', () => {
  assert.ok(!physicalVerbs.includes('other'));
  const text = 'We hold a council at the full moon to settle quarrels';
  const { world, play, reply, scenes } = game('other');
  const requested = world().settlement!.counters.rulingsRequested;
  play({ ari: { initiative: terms({ verb: 'other', object: 'hold a council', people: ['ari', 'bryn'], wording: text }) } });
  const thread = Object.values(world().threads!).find(item => item.proposer === 'ari')!;
  assert.ok(thread, 'the social act opened a thread');
  assert.equal(thread.awaiting.includes('bryn'), true);
  for (let guard = 0; guard < 10 && world().threads![thread.id].status === 'open'; guard++) play({ bryn: reply(thread.id, 'accept') });
  assert.equal(world().threads![thread.id].status, 'agreed');
  assert.ok(!Object.values(world().settlementProjects ?? {}).some(item => item.verb === 'other'), 'no project awaits a world ruling');
  assert.equal(world().settlement!.counters.rulingsRequested, requested);
  const rule = ruleWith(world(), text)!;
  assert.ok(rule, 'recorded as an agreement');
  assert.equal(rule.compile?.status, 'pending', 'the compiler reads it');
  assert.equal(compareReplays(scenes).valid, true);
});
