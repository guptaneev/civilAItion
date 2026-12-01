import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { World } from '../packages/contracts/index.ts';
import type { ActionTerms, Pledge, ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { replySchema, residentTurnSchema, verbs } from '../packages/contracts/settlement.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { dayZeroConstitution, wave12ProfileVersion, wave13ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { ownershipFromTerms } from '../packages/sim/settlement-actions.ts';
import {
  jointAvailable, jointCompletionLine, jointHands, jointHandsForExtraSeason, jointSeasonsCap, payJointCost, recordJointHands, seasonsOfWork, settlementView,
} from '../packages/sim/settlement-society-view.ts';
import { jointParties, runRound } from '../packages/sim/settlement-threads.ts';
import { exampleObjects, literalsOf } from './evals/settlement-lint.ts';

// Wave 13b (profile v15): settlement-scale agency. The live v14 runs (final50, century3: four runs, 50 to 100 years) had
// no standing place owned by more than one household, and no record of what each household gave to anything. These tests
// pin joint undertakings (J1 pledges, J2 pooled cost and contributions, J3 pledged hands, J4 ownership of joint and office
// work, J5 parties to work on the commons) and the settlement block of the resident view (J6), each against v14.

const v14 = { id: 'default', version: String(wave12ProfileVersion) };
const stocks = { food: 60, timber: 40, stone: 10, reeds: 10, clay: 5, tools: 2 };
const setup = (profile?: { id: string; version: string }) => initialSettlement('w13b', { years: 30, hazard: 'calm', founders: defaultFounders, startingStocks: stocks, ...(profile ? { profile } : {}) });
const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const pledge = (timber: number, hands = 0): Pledge => ({ stocks: [{ stock: 'timber', amount: timber }], hands });
const feedbackOf = (world: World, person: string) => world.people![person].memory.feedback.map(item => item.text).join(' | ');

/** One conversation round in which the named people take the given turns, a season after the last (so threads opened earlier are due). */
function round(world: World, turns: Record<string, Partial<ResidentTurn>>, number = 900) {
  const state = structuredClone(world);
  const clock = state.settlement!.clock;
  if (number > 900) { clock.season = (clock.season + 1) % 4; if (clock.season === 0) clock.year++; state.minute++; }
  state.settlement!.roundsThisSeason = 0;
  for (const person of Object.keys(turns)) state.settlement!.wakes.push({ person, reason: 'A test turn.', subject: null, cause: null, kind: 'review' });
  const plan = prepareSettlement(state, number);
  assert.equal(plan.kind, 'round');
  const input: SettlementInput = { kind: 'round', rulings: {}, turns: Object.fromEntries((plan.kind === 'round' ? plan.turns : []).map(turn => [turn.id, { value: { ...empty(), ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) };
  const ctx: Ctx = { journal: new Journal(state, number), frozen: state, number, input };
  runRound(ctx);
  return { world: ctx.journal.world, events: ctx.journal.events };
}
const granary = terms({ verb: 'build', object: 'a granary we build together', people: ['ari', 'bryn'], zone: 'clearing' });
const threadOf = (world: World, object: string) => Object.values(world.threads!).find(thread => thread.revisions.at(-1)?.terms?.object === object)!;
const projectOf = (world: World, object: string) => Object.values(world.settlementProjects!).find(project => project.object === object)!;

// ---------------------------------------------------------------- the schema

test('the turn schema takes a pledge with an accept and with an initiative, and older turns parse with none', () => {
  assert.ok(Number(setup().settlement!.profile!.version) >= wave13ProfileVersion, 'v15 or later (v16 from wave 14)');
  const reply = replySchema.parse({ thread: 'thread:1:1', kind: 'accept', text: 'Yes.', terms: null, pledge: { stocks: [{ stock: 'timber', amount: 4 }], hands: 1 } });
  assert.deepEqual(reply.pledge, { stocks: [{ stock: 'timber', amount: 4 }], hands: 1 });
  assert.equal(replySchema.parse({ thread: 'thread:1:1', kind: 'accept', text: 'Yes.', terms: null }).pledge, null);
  const old = residentTurnSchema.parse({ ...empty(), initiative: { ...granary } });
  assert.equal(old.pledge, null);
  assert.equal(old.initiative!.office, null, 'older terms parse with no office');
  assert.deepEqual(residentTurnSchema.parse({ ...empty(), initiative: { ...granary, office: 'chief' }, pledge: pledge(6, 1) }).pledge, pledge(6, 1));
});

// ---------------------------------------------------------------- J1, J2, J4: a joint build end to end

test('J1/J2/J4: households pledge to a build, the cost is pooled in proportion, and those who gave own it and are named in its history', () => {
  const first = round(setup(), { ari: { initiative: granary, pledge: pledge(6, 1) } });
  const thread = threadOf(first.world, granary.object);
  assert.deepEqual(thread.parties, ['ari', 'bryn']);
  assert.deepEqual(Object.keys(thread.pledges ?? {}), ['h-ari']);
  const second = round(first.world, { bryn: { replies: [{ thread: thread.id, kind: 'accept', text: 'We give our share.', terms: null, pledge: pledge(4, 1) }] } }, 901);
  const agreed = second.world.threads![thread.id];
  assert.equal(agreed.status, 'agreed');
  assert.deepEqual(Object.keys(agreed.pledges!).sort(), ['h-ari', 'h-bryn']);
  assert.ok(second.events.some(event => event.title === 'Pledge from ' + second.world.households!['h-bryn'].name));
  const project = projectOf(second.world, granary.object);
  assert.deepEqual(Object.keys(project.pledges!).sort(), ['h-ari', 'h-bryn']);
  // J4: silent owners -> the households that pledged, with the sponsor's.
  assert.deepEqual(second.world.places![project.place!].owners, [{ kind: 'household', id: 'h-ari' }, { kind: 'household', id: 'h-bryn' }]);
  assert.deepEqual(Object.keys(ownershipFromTerms(second.world, project).shares!), ['h-ari', 'h-bryn']);
  // J2: each pledging household gives up to its pledge; 6 + 4 timber are on hand.
  assert.equal(jointAvailable(second.world, project.id, 'timber'), 10);
  assert.equal(jointAvailable(second.world, project.id, 'stone'), 20, 'a named household gives what it holds of a stock it did not pledge');
  const joined = structuredClone(second.world);
  joined.settlementProjects![project.id].pledges!['h-cato'] = { ...pledge(3), by: 'cato', year: 0, season: 0 };
  assert.equal(jointAvailable(joined, project.id, 'timber'), 13, 'a household that only pledged gives its pledge');
  assert.equal(jointAvailable(joined, project.id, 'stone'), 20, '...and none of what it did not pledge');
  const draft = structuredClone(second.world);
  assert.equal(payJointCost(draft, project.id, [{ stock: 'timber', amount: 5 }]), true);
  assert.equal(draft.households!['h-ari'].stocks.timber, 37);
  assert.equal(draft.households!['h-bryn'].stocks.timber, 38);
  assert.deepEqual(draft.settlementProjects![project.id].contributions, { 'h-ari': { stocks: { timber: 3 }, hands: 0 }, 'h-bryn': { stocks: { timber: 2 }, hands: 0 } });
  assert.deepEqual(draft.places![project.place!].contributions, draft.settlementProjects![project.id].contributions);
  assert.match(draft.places![project.place!].history.at(-1)!.text, /^Work begun with what .+ and .+ gave: .+ 3 timber; .+ 2 timber$/);
  recordJointHands(draft, 'h-ari', project.id, 1, 1);
  jointCompletionLine(draft, project.id);
  assert.match(draft.places![project.place!].history.at(-1)!.text, /^Built by .+ and .+; .+ gave 3 timber, 1 hand-seasons; .+ gave 2 timber$/);
});

test('J1: before profile v15 pledges are not read and the sponsor\'s household owns and pays as before', () => {
  const first = round(setup(v14), { ari: { initiative: granary, pledge: pledge(6, 1) } });
  const thread = threadOf(first.world, granary.object);
  assert.equal(thread.pledges, undefined);
  const second = round(first.world, { bryn: { replies: [{ thread: thread.id, kind: 'accept', text: 'Yes.', terms: null, pledge: pledge(4, 1) }] } }, 901);
  const project = projectOf(second.world, granary.object);
  assert.equal(project.pledges, undefined);
  assert.deepEqual(second.world.places![project.place!].owners, [{ kind: 'household', id: 'h-ari' }]);
  assert.equal(jointAvailable(second.world, project.id, 'timber'), null);
  assert.equal(payJointCost(structuredClone(second.world), project.id, [{ stock: 'timber', amount: 5 }]), false);
  assert.equal(seasonsOfWork(second.world, project.id), 1);
  assert.deepEqual(jointHands(second.world, 'h-ari'), []);
});

test('J1: only a household\'s voice pledges, only to work that is built, and only with an accept or a counter', () => {
  const first = round(setup(), { ari: { initiative: granary } });
  const thread = threadOf(first.world, granary.object);
  // tam is of Ari's household but does not speak for it (K4 day 0: the seat holder speaks).
  const world = structuredClone(first.world);
  world.threads![thread.id].parties.push('tam');
  const second = round(world, { tam: { replies: [{ thread: thread.id, kind: 'accept', text: 'Yes.', terms: null, pledge: pledge(2) }] },
    bryn: { replies: [{ thread: thread.id, kind: 'decline', text: 'No.', terms: null, pledge: pledge(2) }] } }, 901);
  assert.equal(second.world.threads![thread.id].pledges, undefined);
  assert.match(feedbackOf(second.world, 'tam'), /made by the person who speaks for it/);
  assert.match(feedbackOf(second.world, 'bryn'), /a pledge goes with an accept or a counter/);
  const teach = round(setup(), { ari: { initiative: terms({ verb: 'form_agreement', object: 'help at harvest', people: ['ari', 'bryn'] }), pledge: pledge(2) } });
  assert.match(feedbackOf(teach.world, 'ari'), /pledges go with a build, repair or repurpose/);
});

test('J1: a pledge with unknown resources keeps the known ones; a pledge of nothing withdraws it', () => {
  const first = round(setup(), { ari: { initiative: granary, pledge: { stocks: [{ stock: 'timber', amount: 3 }, { stock: 'moonstone', amount: 2 }], hands: 0 } } });
  const thread = threadOf(first.world, granary.object);
  assert.deepEqual(thread.pledges!['h-ari'].stocks, [{ stock: 'timber', amount: 3 }]);
  assert.match(feedbackOf(first.world, 'ari'), /unknown resources: moonstone/);
  const second = round(first.world, { bryn: { replies: [{ thread: thread.id, kind: 'counter', text: 'Bigger.', terms: { ...granary, object: 'a larger granary we build together' }, pledge: pledge(5) }] },
    ari: { replies: [{ thread: thread.id, kind: 'accept', text: 'Then not from us.', terms: null, pledge: { stocks: [], hands: 0 } }] } }, 901);
  assert.deepEqual(Object.keys(second.world.threads![thread.id].pledges!), ['h-bryn']);
});

// ---------------------------------------------------------------- J3: hands

test('J3: pledged hands go to work being built, and enough of them add a season of work', () => {
  const world = setup();
  const first = round(world, { ari: { initiative: granary, pledge: pledge(2, 1) } });
  const thread = threadOf(first.world, granary.object);
  const second = round(first.world, { bryn: { replies: [{ thread: thread.id, kind: 'accept', text: 'Yes.', terms: null, pledge: pledge(2, 1) }] } }, 901);
  const draft = structuredClone(second.world);
  const project = projectOf(draft, granary.object);
  assert.deepEqual(jointHands(draft, 'h-ari'), [], 'nothing until the work is being built');
  project.status = 'building';
  project.remaining = 3;
  assert.deepEqual(jointHands(draft, 'h-ari'), [{ project: project.id, place: project.place, hands: 1 }]);
  recordJointHands(draft, 'h-ari', project.id, 1, 1);
  assert.equal(seasonsOfWork(draft, project.id), 1);
  recordJointHands(draft, 'h-bryn', project.id, 1, 1);
  assert.equal(jointHandsForExtraSeason, 2);
  assert.equal(seasonsOfWork(draft, project.id), jointSeasonsCap);
  draft.minute++;
  assert.equal(seasonsOfWork(draft, project.id), 1, 'last season\'s hands do not count this season');
  assert.equal(project.contributions!['h-bryn'].hands, 1);
});

// ---------------------------------------------------------------- J5, J4: parties to the commons, office

test('J5: households named as owners become parties and the matter is decided under the shared scope (not before v15)', () => {
  const owned = terms({ verb: 'build', object: 'a drying rack for two households', people: ['ari'], zone: 'clearing', owners: [{ kind: 'household', id: 'h-ari' }, { kind: 'household', id: 'h-cato' }] });
  const now = jointParties(setup(), 'ari', owned);
  assert.deepEqual(now.parties, ['cato']);
  assert.equal(now.scope, 'shared');
  assert.deepEqual(jointParties(setup(v14), 'ari', owned).parties, []);
  const opened = round(setup(), { ari: { initiative: owned } });
  assert.equal(threadOf(opened.world, owned.object).scope, 'shared');
});

test('J4/J5: an office holder proposes for the whole settlement; every voice is a party and the constitution decides', () => {
  const withOffice = (consentShared?: typeof dayZeroConstitution.consent.shared) => {
    const world = setup();
    world.settlement!.constitution = { ...structuredClone(dayZeroConstitution), offices: { chief: { id: 'chief', name: 'Chief', holder: 'bryn' } },
      ...(consentShared ? { consent: { ...structuredClone(dayZeroConstitution.consent), shared: consentShared } } : {}) };
    return world;
  };
  const hall = terms({ verb: 'build', object: 'a hall for the settlement', people: ['bryn'], zone: 'clearing', office: 'chief' });
  // Under the day-0 rule every voice must accept, and one decline refuses.
  const opened = round(withOffice(), { bryn: { initiative: hall } });
  const thread = threadOf(opened.world, hall.object);
  assert.deepEqual(thread.parties, ['ari', 'bryn', 'cato', 'dara']);
  assert.equal(thread.office, 'chief');
  assert.equal(thread.scope, 'shared');
  const refused = round(opened.world, { ari: { replies: [{ thread: thread.id, kind: 'accept', text: 'Yes.', terms: null, pledge: pledge(3) }] }, cato: { replies: [{ thread: thread.id, kind: 'decline', text: 'No.', terms: null }] },
    dara: { replies: [{ thread: thread.id, kind: 'accept', text: 'Yes.', terms: null }] } }, 901);
  assert.equal(refused.world.threads![thread.id].status, 'refused');
  const agreed = round(opened.world, Object.fromEntries(['ari', 'cato', 'dara'].map(id => [id, { replies: [{ thread: thread.id, kind: 'accept' as const, text: 'Yes.', terms: null }] }])), 901);
  assert.equal(agreed.world.threads![thread.id].status, 'agreed');
  const project = projectOf(agreed.world, hall.object);
  assert.equal(project.office, 'chief');
  assert.deepEqual(agreed.world.places![project.place!].owners.map(owner => owner.id), ['h-ari', 'h-bryn', 'h-cato', 'h-dara'], 'silent owners: every household');
  // When the constitution gives the shared scope to the office, the holder's own word decides.
  const office = withOffice({ deciders: 'parties', group: null, threshold: 'office', share: null, office: 'chief' });
  const decided = round(round(office, { bryn: { initiative: hall } }).world, { ari: { replies: [] } }, 901);
  assert.equal(threadOf(decided.world, hall.object).status, 'agreed');
  // Someone who does not hold the office is told so, and the initiative is their own.
  const own = round(withOffice(), { ari: { initiative: { ...hall, people: ['ari'] } } });
  assert.match(feedbackOf(own.world, 'ari'), /You do not hold the office Chief \(chief; held by Bryn\)/);
  assert.equal(Object.values(own.world.threads ?? {}).some(item => item.revisions.at(-1)?.terms?.object === hall.object), false, 'a matter of their own household alone: a solo decision');
});

// ---------------------------------------------------------------- J6: the settlement block

test('J6: the settlement block shows households, shared places with what each gave, open joint threads and shared shortfalls, as data', () => {
  const first = round(setup(), { ari: { initiative: granary, pledge: pledge(6, 1) } });
  const world = structuredClone(first.world);
  world.households!['h-cato'].unmet = 2;
  world.households!['h-dara'].shortSeasons = 1;
  const view = settlementView(world, 'ari');
  assert.equal(view.population.living, 8);
  assert.equal(view.population.households, 4);
  assert.deepEqual(view.households.map(house => house.people), [2, 1, 3, 2]);
  assert.equal(view.openThreads.length, 1);
  assert.deepEqual(view.openThreads[0].pledged, [{ household: world.households!['h-ari'].name, stocks: [{ stock: 'timber', amount: 6 }], hands: 1 }]);
  assert.deepEqual(view.sharedShortfalls, [{ short: 'food', households: [world.households!['h-cato'].name, world.households!['h-dara'].name] }]);
  assert.deepEqual(view.offices, []);
  // No advice, no examples: the engine's own words in the block and its keys carry no example objects (topics are the residents').
  const source = readFileSync(new URL('../packages/sim/settlement-society-view.ts', import.meta.url), 'utf8');
  const keys = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keys) : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => [key, ...keys(item)]) : [];
  assert.deepEqual(exampleObjects([...literalsOf(source).map(item => item.text), ...keys(view)].join(' '), verbs), []);
});

// ---------------------------------------------------------------- repeated facts (W13 requests)

test('a labour plan from someone who does not speak for the household is told once (v15), every time before', () => {
  const plan = [{ target: 'food', share: 'some' as const }];
  const twice = (world: World) => round(round(world, { tam: { labour: plan } }).world, { tam: { labour: plan } }, 901).world;
  const told = (world: World) => round(world, { tam: { labour: plan } }, 902).world.people!.tam.memory.feedback.filter(item => /labour plan is set by the person who speaks for it/.test(item.text)).length;
  assert.equal(told(twice(setup())), 0);
  assert.equal(told(twice(setup(v14))), 1);
});

test('E34 (v15): a repair refused as sound uses the proposer\'s yearly initiative', () => {
  for (const [profile, uses] of [[undefined, true], [v14, false]] as const) {
    const world = round(setup(profile), { tam: { initiative: terms({ verb: 'repair', object: 'mend the camp', people: ['tam'], place: 'place:camp:h-ari' }) } }).world;
    assert.match(feedbackOf(world, 'tam'), /not taken up/);
    assert.equal(world.people!.tam.agency?.initiated === world.settlement!.clock.year, uses);
  }
});
