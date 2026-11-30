import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, Place, ResidentTurn, RuleCompile, SettlementInput } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { claimOrder, execute, ownershipFromTerms } from '../packages/sim/settlement-actions.ts';
import { applyCompiledRules, compileRequests, ruleAllows, validateCompile } from '../packages/sim/settlement-compiler.ts';

// Stream C: rules compiler, institutions, governance and ownership. Offline: compile answers are scripted.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const setup = { years: 25, hazard: 'calm' as const, founders: defaultFounders };
type Turns = Record<string, Partial<ResidentTurn>>;
type Compiler = (rule: string, world: World) => RuleCompile | undefined;
const form = (effects: RuleCompile['effects']): RuleCompile => ({ who: 'the parties', what: 'as agreed', amount: 'as agreed', when: 'as agreed', breach: 'the parties decide', effects, note: '' });
const effect = (patch: Partial<RuleCompile['effects'][number]> & Pick<RuleCompile['effects'][number], 'kind'>): RuleCompile['effects'][number] =>
  ({ from: null, to: null, resource: null, amount: null, place: null, skill: null, ...patch });

function game(seed: string, compile: Compiler = () => undefined) {
  const scenes: Scene[] = [baseline(initialSettlement(seed, setup))];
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
  const accept = (thread: string, ...people: string[]) => Object.fromEntries(people.map(person => [person, { replies: [{ thread, kind: 'accept' as const, text: 'Yes.', terms: null }] }]));
  return { scenes, world, play, accept };
}
const round = (value: number) => Math.round(value * 100) / 100;
const ctxOf = (world: World, number = 1): Ctx => ({ journal: new Journal(world, number), frozen: world, number, input: { kind: 'round', turns: {}, rulings: {} } });
const ruleWith = (world: World, text: string) => Object.values(world.settlementRules!).find(rule => rule.text === text)!;

test('a tithe moves stocks only after every party accepts the compiled form; a breach wakes the parties and changes no trust', () => {
  const text = 'Bryn’s household sends food to Ari’s household';
  const tithe = form([effect({ kind: 'stock_move_once', from: 'h-bryn', to: 'h-ari', resource: 'food', amount: 2 }),
    effect({ kind: 'stock_move', from: 'h-bryn', to: 'h-ari', resource: 'food', amount: 1 })]);
  const { scenes, world, play, accept } = game('tithe', rule => world().settlementRules![rule].text === text ? tithe : undefined);
  play({ ari: { initiative: terms({ verb: 'form_agreement', object: 'a tithe', people: ['ari', 'bryn'], wording: text }) } });
  const thread = Object.values(world().threads!).find(item => item.proposer === 'ari')!;
  play(accept(thread.id, 'bryn'));
  assert.equal(world().threads![thread.id].status, 'agreed');
  let rule = ruleWith(world(), text);
  assert.equal(rule.compile?.status, 'pending', 'an agreed agreement waits for the world to compile it');
  // Next scene carries the compile answer: the form is shown to the parties as a new revision of the same thread.
  while (ruleWith(world(), text).compile?.status === 'pending') play();
  rule = ruleWith(world(), text);
  assert.equal(rule.compile?.status, 'shown');
  assert.equal(rule.compiled ?? null, null, 'not in force before the parties accept');
  const shown = world().threads![thread.id];
  assert.equal(shown.status, 'open');
  assert.equal(shown.revisions.at(-1)!.n, rule.compile!.revision);
  assert.deepEqual([...shown.awaiting].sort(), ['ari', 'bryn'], 'every party, the proposer included, must accept the compiled form');
  assert.equal(rule.applied ?? undefined, undefined, 'nothing has moved while the form waits for the parties');
  // Both accept: the one-off move happens in that round.
  for (let guard = 0; guard < 20 && world().threads![thread.id].status === 'open'; guard++) play(accept(thread.id, 'ari', 'bryn'));
  rule = ruleWith(world(), text);
  assert.equal(rule.compile?.status, 'accepted');
  assert.deepEqual([...rule.compiled!.acceptedBy].sort(), ['ari', 'bryn']);
  const once = rule.applied!.find(item => item.effect === 'stock_move_once')!;
  assert.equal(once.amount, 2);
  assert.equal(once.breach, false);
  const last = scenes.at(-1)!;
  const prior = scenes.at(-2)!.state;
  if (last.state.settlement!.clock.season === prior.settlement!.clock.season && last.state.settlement!.clock.year === prior.settlement!.clock.year) {
    assert.equal(round(last.state.households!['h-bryn'].stocks.food), round(prior.households!['h-bryn'].stocks.food - 2));
    assert.equal(round(last.state.households!['h-ari'].stocks.food), round(prior.households!['h-ari'].stocks.food + 2));
  }
  for (let guard = 0; guard < 10 && play() !== 'season';);
  assert.ok(ruleWith(world(), text).applied!.some(item => item.effect === 'stock_move'), 'the season enforces the recurring move');
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');

  // The seasonal part: Stream A calls applyCompiledRules once a season.
  // (Seasons since acceptance have already run the recurring move; start from a known stock.)
  const stocked = structuredClone(world());
  stocked.households!['h-bryn'].stocks.food = 5;
  const ctx = ctxOf(stocked, scenes.length);
  const food = 5;
  applyCompiledRules(ctx);
  assert.equal(round(ctx.journal.world.households!['h-bryn'].stocks.food), round(food - 1));
  // A breach: Bryn's household cannot pay. It gives what it has, the parties are woken, and trust is untouched.
  const broke = structuredClone(ctx.journal.world);
  broke.households!['h-bryn'].stocks.food = 0.5;
  const trust = JSON.stringify(Object.values(broke.people!).map(person => person.memory.relationships));
  const breachCtx = ctxOf(broke, scenes.length + 1);
  applyCompiledRules(breachCtx);
  const after = breachCtx.journal.world;
  assert.equal(after.households!['h-bryn'].stocks.food, 0);
  assert.equal(ruleWith(after, text).applied!.at(-1)!.breach, true);
  assert.ok(after.settlement!.wakes.some(wake => wake.subject === rule.id && wake.kind === 'broken_promise'), 'the breach wakes the parties');
  assert.equal(JSON.stringify(Object.values(after.people!).map(person => person.memory.relationships)), trust, 'no automatic trust change');
});

test('a council rule grants a fifth seat once every seat holder accepts', () => {
  const text = 'Tam sits on a council seat';
  const council = form([effect({ kind: 'seat_grant', from: null, to: 'tam' })]);
  const { scenes, world, play } = game('council', rule => world().settlementRules![rule].text === text ? council : undefined);
  play({ ari: { initiative: terms({ verb: 'found_custom', object: 'a council', people: ['ari'], wording: text }) } });
  while (ruleWith(world(), text).compile?.status === 'pending' && scenes.length < 40) play();
  const rule = ruleWith(world(), text);
  assert.equal(rule.compile?.status, 'shown');
  const thread = world().threads![rule.compile!.thread!];
  assert.deepEqual([...thread.awaiting].sort(), ['ari', 'bryn', 'cato', 'dara'], 'a seat change needs every seat holder');
  assert.equal(Object.keys(world().settlement!.seats).length, 4);
  const yes = { replies: [{ thread: thread.id, kind: 'accept' as const, text: 'Agreed.', terms: null }] };
  for (let guard = 0; guard < 20 && world().threads![thread.id].status === 'open'; guard++) play({ ari: yes, bryn: yes, cato: yes, dara: yes });
  const seats = world().settlement!.seats;
  assert.equal(Object.keys(seats).length, 5);
  assert.equal(seats['seat-5'].holder, 'tam');
  assert.equal(world().people!.tam.seat, 'seat-5');
  assert.equal(ruleWith(world(), text).applied!.at(-1)!.effect, 'seat_grant');
  assert.equal(compareReplays(scenes).valid, true);
});

test('compiled effects on trust or relationships are rejected and nothing is put to the parties', () => {
  const text = 'We trust each other more';
  const bad = { ...form([]), effects: [{ kind: 'trust', from: 'ari', to: 'bryn', resource: null, amount: 1, place: null, skill: null }] } as unknown as RuleCompile;
  const { world, play, scenes } = game('trust', rule => world().settlementRules![rule].text === text ? bad : undefined);
  play({ ari: { initiative: terms({ verb: 'found_custom', object: 'trust', people: ['ari'], wording: text }) } });
  while (ruleWith(world(), text).compile?.status === 'pending' && scenes.length < 40) play();
  const rule = ruleWith(world(), text);
  assert.equal(rule.compile?.status, 'rejected');
  assert.match(rule.compile!.reason!, /trust/);
  assert.equal(rule.compiled ?? null, null);
  assert.ok(!Object.values(world().threads!).some(thread => thread.topic.startsWith('Compiled form')));
  const relationship = { ...form([]), effects: [{ kind: 'relationship', from: null, to: null, resource: null, amount: 2, place: null, skill: null }] } as unknown as RuleCompile;
  assert.equal(validateCompile(world(), rule, relationship).ok, false);
  assert.equal(validateCompile(world(), rule, form([effect({ kind: 'seat_grant', from: null, to: 'ari' })])).ok, false, 'a seat holder cannot be granted a second seat');
});

test('ownership, keeper and output shares come from the build terms, with the Law fallback when silent', () => {
  const world = initialSettlement('owners', setup);
  const build = terms({ verb: 'build', object: 'a mill', people: ['ari', 'bryn', 'cato'], zone: 'clearing' });
  const silent = ownershipFromTerms(world, { sponsor: 'ari', terms: build });
  assert.deepEqual(silent.owners, [{ kind: 'household', id: 'h-ari' }], 'silent terms: the sponsor’s household owns');
  assert.deepEqual(silent.keeper, { household: 'h-ari', person: 'ari' });
  assert.deepEqual(silent.shares, { 'h-ari': 1 });
  const named = ownershipFromTerms(world, { sponsor: 'ari', terms: { ...build, owners: [{ kind: 'household', id: 'h-bryn' }, { kind: 'household', id: 'h-cato' }], keeper: 'cato',
    shares: [{ household: 'h-bryn', parts: 1 }, { household: 'h-cato', parts: 3 }] } });
  assert.deepEqual(named.owners.map(item => item.id), ['h-bryn', 'h-cato']);
  assert.deepEqual(named.keeper, { household: 'h-cato', person: 'cato' });
  assert.deepEqual(named.shares, { 'h-bryn': .25, 'h-cato': .75 });
  const even = ownershipFromTerms(world, { sponsor: 'ari', terms: { ...build, owners: [{ kind: 'household', id: 'h-ari' }, { kind: 'household', id: 'h-dara' }] } });
  assert.deepEqual(even.shares, { 'h-ari': .5, 'h-dara': .5 });
  // A planned build records the owners from the terms.
  const ctx = ctxOf(world);
  execute(ctx, 'ari', { ...build, owners: [{ kind: 'household', id: 'h-cato' }] }, null);
  const place = Object.values(ctx.journal.world.places!).find(item => item.project)!;
  assert.deepEqual(place.owners, [{ kind: 'household', id: 'h-cato' }]);
});

test('claim order is seeded, not seat order', () => {
  const people = ['ari', 'bryn', 'cato', 'dara'];
  const orders = ['a', 'b', 'c', 'd', 'e', 'f'].map(seed => claimOrder(initialSettlement('claims-' + seed, setup), people, 'meadow').join(','));
  assert.equal(claimOrder(initialSettlement('claims-a', setup), people, 'meadow').join(','), orders[0], 'deterministic for a seed');
  assert.ok(orders.some(order => order !== people.join(',')), 'not always seat order');
  assert.ok(new Set(orders).size > 1, 'varies with the seed');
});

test('a rule set again with identical terms is reaffirmed, never recorded as changed', () => {
  const world = initialSettlement('noop', setup);
  const store: Place = { id: 'place:0:1', name: 'Store', purpose: 'a store', archetype: 'store', zone: Object.keys(world.settlement!.zones)[0], position: [0, 0], capacity: 20, condition: 1,
    status: 'in_use', exposure: 0, owners: [{ kind: 'household', id: 'h-ari' }], builders: ['ari'], maintainers: [], access: null, holdings: { food: 10 }, yield: {}, built: 0, project: null, history: [] };
  world.places![store.id] = store;
  const ctx = ctxOf(world);
  const rule = terms({ verb: 'set_rule', object: 'share the store', people: ['ari', 'bryn'], place: store.id, rule: { kind: 'access', who: 'named', households: ['h-bryn'], share: 'some' } });
  execute(ctx, 'ari', rule, null);
  execute(ctx, 'ari', { ...rule, verb: 'change_rule' }, null);
  const after = ctx.journal.world;
  const id = after.places![store.id].access!;
  assert.equal(after.settlementRules![id].revisions.length, 1);
  assert.equal(after.places![store.id].history.filter(line => line.kind === 'rule').length, 1);
  assert.ok(ctx.journal.events.some(event => /reaffirmed/.test(event.title)));
  assert.ok(!ctx.journal.events.some(event => /Rule changed/.test(event.title)));
  // The structured access rule still governs a non-owner; owners keep access.
  assert.deepEqual(ruleAllows(after, store.id, 'h-bryn', 'food'), { allowed: true, fraction: .25, rule: id });
  assert.equal(ruleAllows(after, store.id, 'h-ari', 'food').fraction, null);
  assert.equal(ruleAllows(after, store.id, 'h-cato', 'food').allowed, false);
  // Agreements: the same text again is reaffirmed too.
  execute(ctx, 'ari', terms({ verb: 'form_agreement', object: 'help at harvest', people: ['ari', 'bryn'] }), null);
  execute(ctx, 'ari', terms({ verb: 'amend_agreement', object: 'help at harvest', people: ['ari', 'bryn'] }), null);
  const agreement = ruleWith(ctx.journal.world, 'help at harvest');
  assert.equal(agreement.revisions.length, 1);
});

test('a contested thread every seat holder accepts creates a new seat; the hard cap holds', () => {
  const { scenes, world, play } = game('seat-thread');
  play({ ari: { initiative: terms({ verb: 'take_role', object: 'a council seat for Tam', people: ['ari', 'tam'], seat: 'seat-council', heir: null, keeper: null }) } });
  const thread = Object.values(world().threads!).find(item => item.proposer === 'ari')!;
  assert.equal(thread.tier, 'contested');
  const yes = { replies: [{ thread: thread.id, kind: 'accept' as const, text: 'Agreed.', terms: null }] };
  for (let guard = 0; guard < 20 && world().threads![thread.id].status === 'open'; guard++) play({ bryn: yes, cato: yes, dara: yes, tam: yes });
  assert.equal(world().threads![thread.id].status, 'agreed');
  assert.equal(world().settlement!.seats['seat-council']?.holder, 'tam');
  assert.equal(compareReplays(scenes).valid, true);
  // The cap: a compiled form that would pass 12 seats is rejected.
  const rule = Object.values(world().settlementRules!)[0];
  const many = form(Array.from({ length: 6 }, () => effect({ kind: 'seat_hold' })));
  const crowded = structuredClone(world());
  for (let index = 6; index <= 9; index++) crowded.settlement!.seats['seat-' + index] = { id: 'seat-' + index, holder: null, heir: null, handover: null, history: [] };
  assert.equal(validateCompile(crowded, rule, many).ok, false);
});
