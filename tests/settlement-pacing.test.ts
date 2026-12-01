import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, BudgetNote, ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, governBusiness, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { budgetConfig, nextGovernor, seasonAllowance } from '../packages/sim/settlement-budget.ts';
import { grainStoreSeed, grainStoreSetup } from '../packages/scenarios/grain-store.ts';
import { readable, runSettlementStudy } from './evals/settlement-study.ts';
import { sentinel } from './fixtures/responses.ts';
import { liveLikeUsage, settlementTransport } from './fixtures/settlement.ts';
import { chattyAgents, studyAgents } from './fixtures/settlement-study-agents.ts';

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
type Turns = Record<string, Partial<ResidentTurn>>;

/** Plays scenes one at a time with scripted turns; `budget` is the note a live server would record. */
function game(seed: string, profile?: { id: string; version: string }) {
  const scenes: Scene[] = [baseline(initialSettlement(seed, { years: 25, hazard: 'normal', founders: defaultFounders, ...(profile ? { profile } : {}) }))];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}, budget?: BudgetNote): ReturnType<typeof prepareSettlement> => {
    const previous = scenes.at(-1)!;
    const planned = budget ? { ...previous.state, settlement: { ...previous.state.settlement!, thrift: budget.thrift, governor: nextGovernor(previous.state.settlement!.governor, budget, previous.state.minute) } } : previous.state;
    const plan = prepareSettlement(planned, scenes.length);
    // Turns are meant for a round: quiet seasons pass until one comes.
    if (Object.keys(turns).length && plan.kind === 'season' && scenes.length < 200) { play({}, budget); return play(turns, budget); }
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    if (budget) input.budget = budget;
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return plan;
  };
  const thread = (topic: RegExp) => Object.values(world().threads!).find(item => topic.test(item.topic))!;
  return { scenes, world, play, thread };
}
const called = (plan: ReturnType<typeof prepareSettlement>) => plan.kind === 'round' ? plan.turns.map(turn => turn.person) : [];

test('a thread earns another round only when its terms change; a consequential thread may run another round in the same season (G5)', () => {
  const { play, world, thread, scenes } = game('converge');
  play({ ari: { initiative: terms({ verb: 'build', object: 'a shared kiln', people: ['ari', 'bryn', 'cato'], zone: 'clearing', rule: { kind: 'access', who: 'everyone', households: [], share: 'some' } }) } });
  const kiln = thread(/kiln/);
  assert.equal(kiln.tier, 'routine');
  // Bryn counters with changed terms; Cato only says something.
  const changed = terms({ verb: 'build', object: 'a large shared kiln', people: ['ari', 'bryn', 'cato'], zone: 'clearing' });
  play({ bryn: { replies: [{ thread: kiln.id, kind: 'counter', text: 'Bigger.', terms: changed }] }, cato: { replies: [{ thread: kiln.id, kind: 'say', text: 'Hmm.', terms: null }] } });
  assert.equal(world().threads![kiln.id].revisions.length, 2, 'a counter with different terms is a new revision');
  assert.equal(world().threads![kiln.id].status, 'open');
  assert.deepEqual(world().threads![kiln.id].awaiting, ['ari', 'cato']);
  // The counter escalated the thread to consequential, so its next round runs in the same season (G5: up to 3 a season).
  // Ari repeats his own earlier terms (a repeated position) and Cato says something again.
  const season = world().minute;
  const next = play({ ari: { replies: [{ thread: kiln.id, kind: 'counter', text: 'As I said.', terms: kiln.revisions[0].terms }] }, cato: { replies: [{ thread: kiln.id, kind: 'say', text: 'Still thinking.', terms: null }] } });
  assert.deepEqual(called(next).sort(), ['ari', 'cato']);
  assert.equal(world().minute, season, 'the second round ran in the same season');
  const after = world().threads![kiln.id];
  assert.equal(after.revisions.length, 2, 'repeating an earlier position is kept as a message, not a revision');
  assert.equal(after.status, 'parked', 'a round that changed no terms ends the thread (parked, reopenable)');
  assert.ok(scenes.at(-1)!.events.some(event => /already on the table/.test(event.detail ?? '')));
  // The usefulness tally counts Bryn's counter as a change and the say-only turns as none.
  const tally = world().settlement!.triggers!.thread;
  assert.equal(tally.wakes, 4);
  assert.equal(tally.changed, 1, 'only the counter that changed terms changed state');
  assert.equal(compareReplays(scenes).valid, true);
});

test('countering with the terms already on the table is agreeing to them', () => {
  const { play, world, thread } = game('same-terms');
  const well = terms({ verb: 'build', object: 'a well', people: ['ari', 'bryn'], zone: 'clearing' });
  play({ ari: { initiative: well } });
  play({ bryn: { replies: [{ thread: thread(/well/).id, kind: 'counter', text: 'Yes, a well.', terms: { ...well, object: 'A well!' } }] } });
  assert.equal(world().threads![thread(/well/).id].status, 'agreed');
  assert.equal(world().settlement!.triggers!.thread.changed, 1, 'an agreement made is a useful wake');
});

test('conversation threads and social messages wake nobody; their recipients answer at their next call', () => {
  const { play, world, thread } = game('talk');
  const first = play({ ari: { messages: [{ to: ['bryn'], topic: 'The winter', text: 'Shall we talk about the winter?' }], social: { to: 'cato', text: 'Thank you.', tone: 'warm' } } });
  assert.equal(called(first).length, 4, 'the founding round');
  const talk = thread(/winter/);
  assert.deepEqual(talk.awaiting, ['bryn']);
  assert.equal(world().people!.cato.memory.inbox.length, 1, 'the social message is in Cato’s inbox');
  const next = play();
  assert.equal(next.kind, 'season', 'neither the conversation thread nor the social message wakes anyone');
  // Bryn is next called for something else (her yearly review, G2) and answers the conversation in that call.
  let ride = play({ bryn: { replies: [{ thread: talk.id, kind: 'say', text: 'Yes, let us.', terms: null }] } });
  while (!called(ride).includes('bryn') && world().settlement!.clock.year < 3) ride = play({ bryn: { replies: [{ thread: talk.id, kind: 'say', text: 'Yes, let us.', terms: null }] } });
  assert.ok(world().settlement!.clock.year >= 1);
  assert.ok(called(ride).includes('bryn'));
  const reasons = ride.kind === 'round' ? ride.turns.find(turn => turn.person === 'bryn')!.reasons : [];
  assert.ok(reasons.some(reason => reason.includes(talk.id)), 'the conversation rides along with Bryn’s call');
  assert.equal(world().threads![talk.id].status, 'agreed', 'a conversation with no terms closes once answered');
});

test('the governor defers routine rounds first, caps consequential rounds, and keeps priority business when the envelope is spent', () => {
  // Recorded on profile v11, where a thread's first replies may come in the season it opened (from v12, G11 below).
  const { play, world, thread } = game('governor', { id: 'default', version: '11' });
  // Founding round: each seat proposes something to another.
  play({
    ari: { initiative: terms({ verb: 'build', object: 'a well', people: ['ari', 'bryn'], zone: 'clearing' }) },
    bryn: { initiative: terms({ verb: 'form_agreement', object: 'help at harvest', people: ['bryn', 'cato'] }) },
    cato: { initiative: terms({ verb: 'hand_over_role', object: 'heir to my seat', people: ['cato', 'dara'] }) },
  });
  assert.equal(thread(/well/).tier, 'routine');
  assert.equal(thread(/heir/).tier, 'contested');
  const at = world();
  const paced = (allowance: number, exhausted = false): World => ({ ...at, settlement: { ...at.settlement!, governor: nextGovernor(undefined, { thrift: false, era: 0, allowance, exhausted }, at.minute) } });
  // Plenty of allowance: everyone with business is called.
  assert.deepEqual([...governBusiness(paced(10)).called].sort(), ['bryn', 'cato', 'dara']);
  // One call: the routine well round is deferred, the contested succession keeps its call.
  const short = governBusiness(paced(1));
  assert.ok(short.called.has('dara'), 'the contested thread keeps priority');
  assert.ok(!short.called.has('bryn'), 'the routine round is deferred');
  assert.ok(short.dropped.some(item => item.thread === thread(/well/).id));
  // Exhausted envelope: only contested, succession and crisis turns.
  const thrifty = governBusiness(paced(5, true));
  assert.deepEqual([...thrifty.called], ['dara']);
  // Played through: the deferral is recorded once and the routine round runs next season.
  const budget: BudgetNote = { thrift: false, era: 0, allowance: 1 };
  const round = play({ dara: { replies: [{ thread: thread(/heir/).id, kind: 'accept', text: 'I will.', terms: null }] } }, budget);
  assert.deepEqual(called(round), ['dara']);
  assert.equal(world().settlement!.governor!.deferrals, 2, 'the well and harvest rounds were deferred');
  assert.equal(world().settlement!.governor!.rationedSeasons, 1);
  assert.equal(world().threads![thread(/heir/).id].status, 'agreed');
  assert.equal(play({}, budget).kind, 'season', 'the deferred rounds wait: the season advances');
  assert.equal(world().settlement!.governor!.deferrals, 2, 'a deferral is counted once per season');
  const roomy: BudgetNote = { thrift: false, era: 0, allowance: 8 };
  while (prepareSettlement(world(), 99).kind === 'season' && world().settlement!.clock.season === 0) play({}, roomy);
  const later = play({ bryn: { replies: [{ thread: thread(/well/).id, kind: 'accept', text: 'Yes.', terms: null }] } }, roomy);
  assert.ok(called(later).includes('bryn'), 'the deferred routine round runs in a later season');
  assert.equal(world().threads![thread(/well/).id].status, 'agreed');
});

test('G11 (wave 10): replies to a thread opened this season wait for the next season; contested threads settle within it', () => {
  const { play, world, thread, scenes } = game('fresh-threads');
  play({
    ari: { initiative: terms({ verb: 'build', object: 'a well', people: ['ari', 'bryn'], zone: 'clearing' }) },
    bryn: { initiative: terms({ verb: 'form_agreement', object: 'help at harvest', people: ['bryn', 'cato'] }) },
    cato: { initiative: terms({ verb: 'hand_over_role', object: 'heir to my seat', people: ['cato', 'dara'] }) },
  });
  const opened = world().minute;
  assert.equal(thread(/well/).tier, 'routine');
  assert.equal(thread(/heir/).tier, 'contested');
  assert.deepEqual([...governBusiness(world()).called], ['dara'], 'only the contested succession is asked in its opening season');
  const round = play({ dara: { replies: [{ thread: thread(/heir/).id, kind: 'accept', text: 'I will.', terms: null }] } });
  assert.deepEqual(called(round), ['dara']);
  assert.equal(world().threads![thread(/heir/).id].status, 'agreed');
  assert.equal(play().kind, 'season', 'no extra round for the fresh threads: the season advances');
  assert.equal(world().minute, opened + 1);
  const next = play({ bryn: { replies: [{ thread: thread(/well/).id, kind: 'accept', text: 'Yes.', terms: null }] }, cato: { replies: [{ thread: thread(/harvest/).id, kind: 'accept', text: 'Yes.', terms: null }] } });
  assert.deepEqual(called(next).sort(), ['bryn', 'cato'], 'both are answered in the next season’s first round');
  assert.equal(world().threads![thread(/well/).id].status, 'agreed');
  assert.equal(world().threads![thread(/harvest/).id].status, 'agreed');
  assert.equal(compareReplays(scenes).valid, true);
  // Older saves keep the rules they were recorded with: on v11 the fresh threads are due in their opening season.
  const old = game('fresh-threads', { id: 'default', version: '11' });
  old.play({ ari: { initiative: terms({ verb: 'build', object: 'a well', people: ['ari', 'bryn'], zone: 'clearing' }) } });
  assert.ok(governBusiness(old.world()).called.has('bryn'));
});

test('G2 (wave 10): standalone yearly reviews ride along with a round that happens anyway, else wait for the year’s last season', () => {
  const { play, world } = game('ride-along');
  play();
  // Quiet until year 1: every adult owes a review, and nothing else is on the table.
  while (world().settlement!.clock.year < 1) play();
  const clock = () => world().settlement!.clock;
  assert.equal(clock().season, 0);
  const owed = governBusiness(world());
  assert.ok(owed.raw.some(item => item.cls === 'people'), 'reviews are owed');
  assert.equal(owed.called.size, 0, 'reviews alone open no round before the year’s last season');
  assert.equal(prepareSettlement(world(), 99).kind, 'season');
  let plan = play();
  while (plan.kind === 'season' && clock().year === 1) plan = play();
  assert.equal(plan.kind, 'round', 'the reviews still owed are taken together');
  assert.equal(clock().season, 3, 'in the year’s last season');
  assert.ok(called(plan).length >= 4);
  // On v11 they open a round in the first season of the year.
  const old = game('ride-along', { id: 'default', version: '11' });
  old.play();
  while (old.world().settlement!.clock.year < 1) old.play();
  assert.ok(governBusiness(old.world()).called.size > 0);
});

test('the season allowance spreads the era’s remaining dollars over its remaining seasons, with one season of carry-over', () => {
  const config = budgetConfig(100);
  const first = seasonAllowance(config, {}, 0, 0, 400, 4_400);
  assert.equal(first.allowance, Math.floor(4_250_000 / 100 / 4_400), '$4.25 over 100 seasons at $0.0044 a call');
  assert.equal(first.exhausted, false);
  const spent = seasonAllowance(config, { 'era-0': { spend: 4_249_000, calls: 900 } }, 0, 50, 400, 4_400);
  assert.equal(spent.allowance, 0);
  assert.equal(spent.exhausted, true);
  const g1 = nextGovernor(undefined, { thrift: false, era: 0, allowance: 6 }, 0)!;
  assert.equal(nextGovernor(g1, { thrift: false, era: 0, allowance: 9 }, 0), g1, 'the allowance is fixed within a season');
  const g2 = nextGovernor({ ...g1, used: 2 }, { thrift: false, era: 0, allowance: 5 }, 1)!;
  assert.equal(g2.bank, 4, 'unused calls carry one season forward');
  const g3 = nextGovernor({ ...g2, used: 0 }, { thrift: false, era: 0, allowance: 3 }, 2)!;
  assert.equal(g3.bank, 3, 'the carry is capped at one season’s allowance');
  assert.equal(g3.seasons, 3);
});

test('a slow scene renews its lease while calls are in flight instead of pausing', async () => {
  // Server time runs eight times faster than real time, so a 1.5-second call takes 12 seconds of lease time.
  let start = Date.now(), fast = false;
  const transport = settlementTransport(undefined, { delay: 1_500 });
  const built = buildServer({ database: ':memory:', transport, fixtures: true, clock: () => fast ? start + (Date.now() - start) * 8 : Date.now() });
  try {
    await built.provider.connect(sentinel, false, 'connect');
    await built.provider.test('probe');
    start = Date.now(); fast = true;
    const run = built.simulation.create({ label: 'Slow', mode: 'live', seed: grainStoreSeed, variant: 'riverbank', policy: 'selective', rules: [], cap: 4000,
      engine: 'settlement-v1', settlement: { ...grainStoreSetup, spendCap: 25_000_000 } });
    const result = await built.simulation.step(run.id, randomUUID(), 1, 0, false);
    assert.equal(result.blocked, false, 'the founding round outlasted 10 seconds of lease time but was not paused');
    assert.equal(built.store.run(run.id)!.head, 1);
  } finally { await built.app.close(); }
});

test('the study runner resumes a run paused for lease reasons without resending paid calls, and ends only at the horizon', async () => {
  let offset = 0;
  // Every call jumps the server clock past the lease, faster than the lease can be renewed: scenes pause as "viewer".
  const fake = settlementTransport(studyAgents);
  const transport: typeof fetch = async (url, init) => { if (String(url).endsWith('/responses')) offset += 11_000; return fake(url, init); };
  const result = await runSettlementStudy({ seeds: ['lease'], years: 3, maxDollars: 2, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: false,
    transport, clock: () => Date.now() + offset });
  const run = result.runs[0];
  assert.equal(run.complete, true, 'the run reached its horizon');
  assert.equal(run.years, 3);
  assert.ok((run.resumed.viewer ?? 0) > 0, 'the run was paused for lease reasons and resumed: ' + JSON.stringify(run.resumed));
  assert.equal(run.verified, true);
  assert.equal(result.duplicateBindings, 0, 'no binding was sent twice');
});

test('the generation and late-cost gates report not measured when the runs did not reach the eras they compare', async () => {
  const result = await runSettlementStudy({ seeds: ['short'], years: 10, maxDollars: 2, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: false,
    transport: settlementTransport(chattyAgents, { usage: liveLikeUsage }) });
  assert.equal(result.gates.generation4.pass, null);
  assert.equal(result.gates.lateCallCost.pass, null);
  assert.match(readable(result), /NOT MEASURED generation4/);
  assert.match(readable(result), /NOT MEASURED lateCallCost/);
  assert.ok(result.runs[0].callsPerYear > 0);
});
