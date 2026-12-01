import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, KindEntry, ResidentTurn, SettlementInput, SettlementRule, SettlementSetup, WorldTurn } from '../packages/contracts/settlement.ts';
import { playScripted } from '../packages/scenarios/grain-store.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import type { Ctx } from '../packages/sim/settlement.ts';
import { execute } from '../packages/sim/settlement-actions.ts';
import { easesBurden, shelterCapacity } from '../packages/sim/settlement-economy.ts';
import { autoCouple, lawPartnering, reopenLimitPerEra, repairNeededBelow, wave7ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { couples, kin, pairSingles } from '../packages/sim/settlement-people.ts';
import { defaultProfileRef } from '../packages/sim/settlement-profiles.ts';
import { amendBlocked, amendTarget, runRound } from '../packages/sim/settlement-threads.ts';
import { peopleFacts, residentView, worldTurnView } from '../packages/sim/settlement-views.ts';
import { repairProblem } from '../packages/sim/settlement-world.ts';
import { chattyAgents } from './fixtures/settlement-study-agents.ts';

// Wave 7 (profile v9): the first live century ended with one household of two. These tests pin the fixes for what the
// data showed: couples never formed across households (and the Law paired founding children with the adults who raised
// them), crowding counted shelter that did not exist, one agreement's wording was amended 112 times (each a new rule),
// and repairs of sound places kept a repair treadmill going that the world's corrections made worse.

const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const riverbank = scenarios.find(item => item.id === 'riverbank')!.setup;
const ctxOf = (world: World, number = 900): Ctx => ({ journal: new Journal(world, number), frozen: world, number, input: { kind: 'season', turns: {}, rulings: {} } });
const titles = (events: { title: string }[]) => events.map(event => event.title);

/** One conversation round in which the named people take the given turns (each is woken so the round calls them). */
function round(world: World, turns: Record<string, Partial<ResidentTurn>>, number = 900) {
  const state = structuredClone(world);
  state.settlement!.roundsThisSeason = 0;
  for (const person of Object.keys(turns)) state.settlement!.wakes.push({ person, reason: 'A test turn.', subject: null, cause: null, kind: 'review' });
  const plan = prepareSettlement(state, number);
  assert.equal(plan.kind, 'round');
  const input: SettlementInput = { kind: 'round', rulings: {}, turns: Object.fromEntries((plan.kind === 'round' ? plan.turns : []).map(turn => [turn.id, { value: { ...empty(), ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) };
  const ctx: Ctx = { journal: new Journal(state, number), frozen: state, number, input };
  runRound(ctx);
  return { world: ctx.journal.world, events: ctx.journal.events };
}
/** A scripted game for the season engine (world turns can carry corrections). */
function game(seed: string, setup: SettlementSetup, edit?: (world: World) => void) {
  const first = initialSettlement(seed, setup);
  edit?.(first);
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (worldTurn?: WorldTurn) => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: empty(), attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: worldTurn ?? { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  };
  const until = (year: number, season = 0) => { while ((world().settlement!.clock.year < year || world().settlement!.clock.year === year && world().settlement!.clock.season < season) && scenes.length < 3000) play(); };
  return { scenes, world, play, until };
}

// ---------------------------------------------------------------- demography (P10, P11, P12)

test('new runs record profile v9 or later, the wave-7 switch', () => {
  // Wave 8 moved the current profile to v10 (tests/settlement-w8-agreed-work.test.ts); v9 stays archived as default@9.json.
  assert.ok(Number(defaultProfileRef.version) >= wave7ProfileVersion);
  assert.ok(Number(initialSettlement('v9', { years: 10, hazard: 'calm', founders: defaultFounders }).settlement!.profile!.version) >= wave7ProfileVersion);
});

test('the Law pairs single adults across households after some years, never close family, never a founding child with the household that raised them', () => {
  let world = initialSettlement('pairs', { ...riverbank, years: 60 });
  // The live century's founding: Nell (4) was raised in Ari's household, Pell (9) and Mira (6) in Cato's, Ren (12) in Dara's.
  const pairs: [string, string][] = [];
  for (let year = 0; year < 40; year++) {
    world.settlement!.clock.year = year;
    const ctx = ctxOf(world);
    pairSingles(ctx, year);
    for (const event of ctx.journal.events.filter(item => / make a household together$/.test(item.title))) pairs.push([event.person!, event.subject!]);
    world = ctx.journal.world;
  }
  const named = pairs.map(pair => pair.sort().join('+'));
  // Founding adults sharing a household (Ari and Tam, Bryn and Oswin, Cato and Lio, Dara and Joss) are a couple at once, as the day-0 auto-couple was.
  for (const couple of ['ari+tam', 'bryn+oswin', 'cato+lio', 'dara+joss']) assert.ok(named.includes(couple), couple + ' paired: ' + named.join(', '));
  for (const [a, b] of pairs) {
    assert.equal(kin(world, world.people![a], world.people![b]), false, a + ' and ' + b + ' are not close family');
    assert.ok(Math.abs(world.people![a].born - world.people![b].born) <= lawPartnering.maxGap, a + ' and ' + b + ' are close in age');
  }
  assert.ok(!named.some(pair => /nell/.test(pair) && /ari|tam/.test(pair)), 'Nell is never paired with the adults who raised her');
  assert.ok(!named.includes('mira+pell'), 'Pell and Mira, raised together, are never paired');
  // The founding children pair across households once they have been adults a few years.
  const cross = pairs.filter(([a, b]) => world.people![a].household === world.people![b].household && ['nell', 'pell', 'mira', 'ren'].some(id => id === a || id === b));
  assert.ok(cross.length >= 1, 'a founding child found a partner in another household: ' + named.join(', '));
  for (const [a, b] of cross) {
    const age = (id: string) => world.settlement!.clock.year - world.people![id].born;
    assert.ok(age(a) >= autoCouple.minAge && age(b) >= autoCouple.minAge);
    assert.equal(world.people![a].agency?.partnerBy, 'law');
  }
  const tally = world.settlement!.fallbacks!.P10;
  assert.equal(tally.fired, pairs.length, 'every Law pairing is counted as a fallback firing');
  // Each couple now has its own birth draw in the household it lives in.
  assert.ok(Object.keys(world.households!).some(house => couples(world, house).length > 0));
});

test('residents’ own asks come first: someone asked, or asking, is left to answer; a pair who chose each other is counted as not the Law', () => {
  const world = initialSettlement('asks', { ...riverbank, years: 60 });
  world.settlement!.clock.year = 20;
  world.people!.ren.agency = { ...world.people!.ren.agency, asked: 'mira' };
  const ctx = ctxOf(world);
  for (let year = 20; year < 30; year++) pairSingles(ctx, year);
  const paired = ctx.journal.events.filter(item => / make a household together$/.test(item.title)).flatMap(event => [event.person, event.subject]);
  assert.ok(!paired.includes('ren') && !paired.includes('mira'), 'Ren asked Mira: the Law leaves them to answer');
  const after = round(ctx.journal.world, { mira: { partner: { with: 'ren', text: 'Yes.' } } });
  assert.ok(titles(after.events).includes('Mira and Ren make a household together'));
  assert.equal(after.world.people!.ren.agency?.partnerBy, 'asked');
  assert.equal(after.world.settlement!.fallbacks!.P10.outcomes - after.world.settlement!.fallbacks!.P10.fired, 1, 'the chosen pair counts as an outcome the Law did not decide');
});

test('crowding counts shelter that exists: a shared shelter is split among its owners; births count a household crowded only past its shelter', () => {
  const world = initialSettlement('shelter', { years: 20, hazard: 'calm', founders: defaultFounders });
  const camp = world.places!['place:camp:h-ari'];
  const capacity = camp.capacity;
  camp.owners = [{ kind: 'household', id: 'h-ari' }, { kind: 'household', id: 'h-bryn' }];
  world.places!['place:camp:h-bryn'].status = 'abandoned';
  assert.equal(shelterCapacity(world, 'h-ari'), Math.floor(capacity / 2), 'half of the shared camp');
  assert.equal(shelterCapacity(world, 'h-bryn'), Math.floor(capacity / 2));
  const v8 = structuredClone(world);
  v8.settlement!.profile = { id: 'default', version: '8' };
  assert.equal(shelterCapacity(v8, 'h-bryn'), capacity, 'v8 runs count the whole camp for each owner, as recorded');
});

test('residents see who lives here as facts: children, adults, elders, couples and the single adults, with close family marked', () => {
  const world = initialSettlement('facts', { ...riverbank, years: 60 });
  world.settlement!.clock.year = 5;
  // Year 5: Nell 9, Mira 11 and Pell 14 are children; Ren (17) is an adult but not yet of child-bearing age.
  const facts = peopleFacts(world, 'ren');
  assert.equal(facts.children, 3);
  assert.equal(facts.adults, 9);
  assert.equal(facts.elders, 0);
  assert.equal(facts.youHaveAPartner, false);
  assert.ok(facts.single.some(item => item.id === 'dara' && item.closeFamily), 'Dara raised Ren: close family');
  assert.ok(facts.single.some(item => item.id === 'oswin' && !item.closeFamily), 'Oswin, of another household, is not');
  const view = residentView(world, { id: 's9:turn:ari', person: 'ari', seat: 'seat-1', reasons: ['test'] });
  assert.ok('people' in view && view.people, 'the view carries the people facts');
  assert.doesNotMatch(JSON.stringify(view.people), /should|must|consider/i, 'facts only');
  const v8 = structuredClone(world);
  v8.settlement!.profile = { id: 'default', version: '8' };
  assert.equal('people' in residentView(v8, { id: 's9:turn:ari', person: 'ari', seat: 'seat-1', reasons: ['test'] }), false);
});

test('a 100-year chatty run founded like the live century keeps a population (v9; the same runs on v8 died out)', () => {
  for (const seed of ['a', 'e']) {
    const scenes = playScripted(seed, { ...riverbank, years: 100, hazard: 'normal' }, chattyAgents, 100 * 200);
    const world = scenes.at(-1)!.state;
    assert.equal(world.settlement!.clock.year, 100);
    const alive = Object.values(world.people!).filter(person => person.alive).length;
    const demography = world.settlement!.demography!;
    assert.ok(alive >= 5, seed + ': people living at year 100: ' + alive + ' ' + JSON.stringify(demography));
    assert.ok(demography.births >= 20, seed + ': births over the century: ' + demography.births);
    assert.ok(world.settlement!.fallbacks!.P10.fired > 0, 'single adults were paired');
    for (const person of Object.values(world.people!).filter(item => item.parents.length === 2)) {
      const [a, b] = person.parents.map(id => world.people![id]);
      assert.equal(kin(world, a, b), false, person.id + '’s parents are not close family');
    }
  }
  // Pairing, births and moves replay exactly.
  assert.equal(compareReplays(playScripted('a', { ...riverbank, years: 30, hazard: 'normal' }, chattyAgents, 30 * 200)).valid, true);
});

// ---------------------------------------------------------------- amendments converge (A16)

const storeText = 'The shared store stays open to the four owner households for their needs, and Bryn keeps it up unless all four agree to change that.';
function withAgreement(version = '9') {
  const world = initialSettlement('amend', { years: 60, hazard: 'calm', founders: defaultFounders });
  world.settlement!.profile = { id: 'default', version };
  const rule: SettlementRule = { id: 'rule:1:1', kind: 'agreement', text: storeText, terms: null, parties: ['ari', 'bryn', 'cato', 'dara'], places: ['place:camp:h-bryn'], zone: null, start: 0, end: null, thread: null,
    revisions: [{ year: 0, season: 0, thread: null, text: storeText }] };
  world.settlementRules![rule.id] = rule;
  return world;
}
const amend = (wording: string) => terms({ verb: 'amend_agreement', object: 'shared store wording', people: ['ari', 'bryn', 'cato', 'dara'], place: 'place:camp:h-bryn', wording } as Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>);
const restated = 'The shared store stays open to the four owner households for their needs; Bryn keeps it up unless all four agree to change that, plainly.';
const changed = 'Keep the shared store open to every household in a bad winter, and say plainly that upkeep rotates among the owners.';

test('an amendment that restates the agreement reaffirms it: no thread, no new rule (A16)', () => {
  const world = withAgreement();
  assert.equal(amendTarget(world, amend(restated))?.rule.id, 'rule:1:1');
  const { world: after, events } = round(world, { ari: { initiative: amend(restated), why: null } });
  assert.ok(titles(events).some(title => title.startsWith('Reaffirmed: ')), titles(events).join(' | '));
  assert.ok(!titles(events).some(title => title.startsWith('Thread opened')));
  assert.equal(Object.keys(after.settlementRules!).length, Object.keys(world.settlementRules!).length);
  // Before v9 the same restatement opened a thread (the live loop).
  const old = round(withAgreement('8'), { ari: { initiative: amend(restated), why: null } });
  assert.ok(titles(old.events).some(title => title.startsWith('Thread opened: amend agreement')));
});

test('an agreed amendment revises the agreement it amends; past the era’s limit, or while one is open, no new amendment thread opens (A16)', () => {
  let world = withAgreement();
  // Carried out (as when its thread is agreed): the same rule takes the new wording, no second agreement appears.
  const wordings = [changed, 'The owners take turns keeping the store, a year each, starting with Cato.', 'Only food goes in the store; tools and stone stay at home.',
    'Any household that adds to the store in autumn may draw from it in spring.'];
  for (let index = 0; index < reopenLimitPerEra; index++) {
    const ctx = ctxOf(world, 900 + index);
    execute(ctx, 'ari', amend(wordings[index]), null);
    world = ctx.journal.world;
    assert.equal(Object.values(world.settlementRules!).filter(rule => rule.kind === 'agreement').length, 1, 'still one agreement');
  }
  const rule = world.settlementRules!['rule:1:1'];
  assert.equal(rule.revisions.length, 1 + reopenLimitPerEra);
  assert.match(amendBlocked(world, 'rule:1:1') ?? '', /amended 4 times this era/);
  const { events } = round(world, { ari: { initiative: amend('Let the store be shared by need alone, with no keeper named, and the owners meet each spring.'), why: null } });
  assert.ok(!titles(events).some(title => title.startsWith('Thread opened')), 'no fifth amendment thread this era');
  assert.ok(events.some(event => event.title.startsWith('Feedback to Ari') && /amended 4 times this era; it can be amended again from year 25/.test(event.detail)));
  // A fresh agreement with one amendment open: a second proposer is sent to that thread.
  const open = round(withAgreement(), { ari: { initiative: amend(changed), why: null } });
  assert.ok(titles(open.events).some(title => title.startsWith('Thread opened: amend agreement')));
  const second = round(open.world, { cato: { initiative: amend('Every household may draw on the store in winter, and the owners share its upkeep in turn each year.'), why: null } }, 901);
  assert.ok(!titles(second.events).some(title => title.startsWith('Thread opened: amend agreement')));
  assert.ok(second.events.some(event => /is already open in thread:900:/.test(event.detail)));
});

test('talk on one topic joins the open thread, and a topic reopened to the era’s limit is delivered as a message (A16)', () => {
  let world = withAgreement();
  const say = (text: string) => ({ messages: [{ to: ['bryn'], topic: 'shared store wording', text }] });
  let step = round(world, { ari: say('Plain words, please.') });
  assert.equal(titles(step.events).filter(title => title === 'Thread opened: shared store wording').length, 1);
  step = round(step.world, { ari: say('And lasting ones.') }, 901);
  assert.equal(titles(step.events).filter(title => title === 'Thread opened: shared store wording').length, 0, 'joined the open thread');
  world = step.world;
  // Close it and reopen the topic until the era's limit.
  for (let index = 0; index < reopenLimitPerEra + 1; index++) {
    for (const thread of Object.values(world.threads!)) if (thread.status === 'open') { thread.status = 'agreed'; thread.closed = { year: 0, season: 0 }; }
    step = round(world, { ari: say('Again ' + index + '.') }, 910 + index);
    world = step.world;
  }
  const opened = Object.values(world.threads!).filter(thread => thread.topic === 'shared store wording').length;
  assert.equal(opened, reopenLimitPerEra, 'at most ' + reopenLimitPerEra + ' threads on one topic an era');
  assert.ok(step.events.some(event => /opened 4 times this era; your words were delivered as a message/.test(event.detail)));
  assert.ok(step.events.some(event => event.title === 'Ari wrote to Bryn'));
});

// ---------------------------------------------------------------- the repair treadmill (E34, E35, E36)

test('a repair needs wear and one repair at a time: a sound place or a place already under repair takes no new repair (E34)', () => {
  // The v15 rule (wave 14 refuses any repair above the damaged line: tests/settlement-w14-keeping.test.ts).
  const world = initialSettlement('repairs', { years: 20, hazard: 'calm', founders: defaultFounders, profile: { id: 'default', version: '15' } });
  const camp = 'place:camp:h-ari';
  const fix = terms({ verb: 'repair', object: 'mend our camp', people: ['ari'], place: camp });
  assert.match(repairProblem(world, camp) ?? '', /stands at 100% condition; there is nothing to repair yet/);
  const sound = round(world, { ari: { initiative: fix, why: null } });
  assert.ok(!titles(sound.events).some(title => title.startsWith('Awaiting a world ruling')), 'no repair of a sound camp');
  world.places![camp].condition = repairNeededBelow - .2;
  const first = round(world, { ari: { initiative: fix, why: null } });
  assert.ok(titles(first.events).some(title => title.startsWith('Awaiting a world ruling')), titles(first.events).join(' | '));
  const second = round(first.world, { ari: { initiative: fix, why: null } }, 901);
  assert.ok(!titles(second.events).some(title => title.startsWith('Awaiting a world ruling')));
  assert.ok(second.events.some(event => /is already under way \(project:900:1, awaiting ruling\)/.test(event.detail)));
});

test('a repair-treadmill correction must ease the burden: raising wear is declined, lowering it applies, and a camp that holds zone ids can still be corrected (E35)', () => {
  const asking = (world: World) => {
    // The live century's founding camp: its kind "held" zone ids, so every correction of it was declined.
    world.codexKinds!.camp = { ...world.codexKinds!.camp, holds: ['clearing', 'terrace'], wear: .08 };
    for (const house of Object.values(world.households!)) house.stocks.reeds = 0;
    world.settlement!.monitor = { last: null, breaches: [{ year: 0, season: 2, metric: 'treadmill: repair Founding camp', value: .6, low: 0, high: .3, corrected: false }] };
    world.settlement!.economy!.correction = { reason: '"repair Founding camp" was 6 of 10 physical initiatives in the last 2 years.', metric: 'treadmill: repair Founding camp', value: .6,
      requested: { year: 0, season: 0 }, kinds: ['camp'], trigger: 'treadmill', resources: ['reeds'] };
  };
  const correction = (wear: number): WorldTurn => ({ events: [], note: 'Camp wear.', corrections: [{ entry: 'kind', id: 'camp', reason: 'Revisit how fast the camp wears.', outputs: null, inputs: null, upkeep: null, wear, capacity: null, regrowth: null, wild: null, spoilage: null }] });
  // v15: from v16 a kept camp holds its wear until the year's upkeep and its keeper gathers the reeds (E43, E44), so the wear numbers are compared on v15.
  const v15 = { id: 'default', version: '15' };
  const raised = game('treadmill-up', { years: 10, hazard: 'calm', founders: defaultFounders, profile: v15 }, asking);
  const view = worldTurnView(raised.world()).correction as unknown as { rule: string; places: { id: string; condition: number }[] };
  assert.match(view.rule, /lowering the wear or the upkeep/);
  assert.ok(view.places.some(place => place.id === 'place:camp:h-ari'), 'the world sees the camps it would correct');
  while (raised.world().settlement!.economy!.correction && raised.scenes.length < 50) raised.play(correction(.12));
  assert.equal(raised.world().codexKinds!.camp.wear, .08, 'raising wear on a repair treadmill is declined');
  assert.ok(raised.scenes.flatMap(scene => scene.events).some(event => event.title === 'Correction declined: Founding camp' && /raises its wear to 0.12/.test(event.detail)));
  const lowered = game('treadmill-down', { years: 10, hazard: 'calm', founders: defaultFounders, profile: v15 }, asking);
  while (lowered.world().settlement!.economy!.correction && lowered.scenes.length < 50) lowered.play(correction(.03));
  const camp = lowered.world().codexKinds!.camp;
  assert.equal(camp.wear, .03);
  assert.deepEqual(camp.holds, [], 'zone ids are dropped from what the camp holds');
  assert.ok(lowered.world().settlement!.monitor!.breaches[0].corrected);
  // Lower wear means less wear: the next year the camps lose less condition than under the old number.
  lowered.until(2, 0);
  raised.until(2, 0);
  assert.ok(lowered.world().places!['place:camp:h-ari'].condition > raised.world().places!['place:camp:h-ari'].condition);
  assert.equal(compareReplays(lowered.scenes).valid, true);
  // The check itself.
  const before = { wear: .05, upkeep: [{ resource: 'reeds', amount: 1 }], name: 'Hut' } as KindEntry;
  assert.equal(easesBurden(before, { ...before, upkeep: [{ resource: 'reeds', amount: .5 }] }), null);
  assert.match(easesBurden(before, { ...before, wear: .04, upkeep: [{ resource: 'reeds', amount: 2 }] }) ?? '', /raises its upkeep/);
  assert.match(easesBurden(before, before) ?? '', /lowers neither/);
});

test('upkeep paid in part mends in part (E36): a household short of some of the upkeep still slows the wear', () => {
  const stocked = (reeds: number) => (world: World) => { for (const house of Object.values(world.households!)) house.stocks.reeds = reeds; };
  // v15: from v16 the keeper's hands gather the missing reeds before the year's upkeep (E43).
  const setup: SettlementSetup = { years: 10, hazard: 'calm', founders: defaultFounders, profile: { id: 'default', version: '15' } };
  const none = game('upkeep', setup, stocked(0)), half = game('upkeep', setup, stocked(.5)), full = game('upkeep', setup, stocked(1));
  for (const item of [none, half, full]) item.until(1, 0);
  const condition = (item: typeof none) => item.world().places!['place:camp:h-ari'].condition;
  assert.ok(condition(none) < condition(half) && condition(half) < condition(full), [condition(none), condition(half), condition(full)].join(' < '));
  assert.ok(half.world().places!['place:camp:h-ari'].history.some(line => /lacked reeds; what it held was paid and mended \d+% of the year’s wear/.test(line.text)), JSON.stringify(half.world().places!['place:camp:h-ari'].history));
});
