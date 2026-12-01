import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import { founderProfileSchema } from '../packages/contracts/settlement.ts';
import type { ActionTerms, FounderProfile, ResidentTurn, SettlementSetup } from '../packages/contracts/settlement.ts';
import { grainStoreSeed, grainStoreSetup, playScripted, scriptedSettlementInput, scripts } from '../packages/scenarios/grain-store.ts';
import type { ScriptedAgents } from '../packages/scenarios/grain-store.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, prepareSettlement } from '../packages/sim/settlement.ts';
import type { Ctx } from '../packages/sim/settlement.ts';
import { die, mortality } from '../packages/sim/settlement-people.ts';
import { residentView } from '../packages/sim/settlement-views.ts';
import { isFoundingPlace, placesAt } from '../packages/sim/settlement-history.ts';
import { eraHighlights } from '../packages/sim/settlement-read.ts';

type View = ReturnType<typeof residentView>;
const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const agents = (resident: (view: View) => ResidentTurn): ScriptedAgents => ({ ...scripts.quiet, resident });
const acceptAll = (view: View, turn = empty()) => { for (const thread of view.threads.filter(item => item.awaitingYou)) turn.replies.push({ thread: thread.id, kind: 'accept', text: 'Yes.', terms: null }); return turn; };
const founders = (patch: Record<number, Partial<FounderProfile>>) => defaultFounders.map((profile, index) => ({ ...profile, ...patch[index] }));
const last = (scenes: Scene[]) => scenes.at(-1)!.state;

test('a quiet century has births, coming of age, deaths and successions, replays exactly and verifies quickly', () => {
  const setup: SettlementSetup = { ...scenarios[0].setup, script: 'quiet' };
  const scenes = playScripted('people-1', setup, scripts.quiet);
  const world = last(scenes);
  const demography = world.settlement!.demography!;
  assert.ok(demography.births > 0 && demography.deaths > 0 && demography.comingOfAge > 0 && demography.successions > 0, JSON.stringify(demography));
  // From v17 (P18) a partner from beyond the settlement may arrive after the founding with no parents here.
  const fromBeyond = (person: { parents: string[]; generation?: number }) => !person.parents.length && (person.generation ?? 1) === 1;
  const born = Object.values(world.people!).filter(person => person.born > 0 && !fromBeyond(person));
  assert.ok(born.every(person => person.parents.length === 2 && (person.generation ?? 1) >= 2), 'births have two parents and a later generation');
  assert.ok(born.every(person => person.parents.every(parent => world.people![parent].children.includes(person.id))));
  const started = Date.now();
  assert.equal(compareReplays(scenes).valid, true);
  assert.ok(Date.now() - started < 30_000, 'verifying a century takes under 30 seconds');
  for (const seat of Object.values(world.settlement!.seats)) for (const entry of seat.history.slice(1)) assert.match(entry.reason, /named heir|world default|succession rule|handed|chosen/);
  assert.ok(world.settlementRules!['rule:succession'].engineDefault, 'the succession default is a recorded world fact');
  assert.ok(world.settlement!.exempt!.used <= world.settlement!.exempt!.cap);
});

test('mortality rises with age, hunger and having no one to care for you', () => {
  assert.ok(mortality(30, 0, false) < mortality(65, 0, false));
  assert.ok(mortality(65, 0, false) < mortality(65, 3, false));
  assert.ok(mortality(75, 0, false) < mortality(75, 0, true));
  assert.ok(mortality(2, 2, false) > mortality(2, 0, false));
});

test('a dying holder hands over in one call; the named heir inherits the seat, the parked thread and the open matter', () => {
  const resident = (view: View) => {
    const turn = empty();
    if (view.you.id === 'ari') {
      if (view.when.year === 0 && !view.threads.length && !view.openMatters.length) turn.initiative = terms({ verb: 'form_agreement', object: 'share the spring well with Bryn', people: ['ari', 'bryn'] });
      for (const thread of view.threads.filter(item => item.awaitingYou)) turn.replies.push({ thread: thread.id, kind: 'say', text: 'Let us leave it for now.', terms: null });
      turn.handover = { heir: 'tam', message: 'Keep the well shared, whatever Bryn says.', promises: ['Bryn may draw water in a dry year'] };
    } else if (view.you.id === 'bryn') {
      for (const thread of view.threads.filter(item => item.awaitingYou)) turn.replies.push({ thread: thread.id, kind: 'counter', text: 'Only if I keep it.', terms: terms({ verb: 'form_agreement', object: 'Bryn keeps the spring well', people: ['ari', 'bryn'] }) });
    } else return acceptAll(view, turn);
    return turn;
  };
  const setup: SettlementSetup = { years: 40, hazard: 'calm', founders: founders({ 0: { age: 78 }, 1: { household: { name: "Bryn's household", members: [{ name: 'Oswin', age: 30 }] } } }) };
  const scenes = playScripted('heir-1', setup, agents(resident));
  const world = last(scenes);
  const seat = world.settlement!.seats['seat-1'];
  const handed = seat.history.find(entry => entry.holder === 'tam');
  assert.ok(handed, 'Tam took seat-1: ' + JSON.stringify(seat.history));
  assert.equal(handed!.reason, 'named heir');
  assert.equal(world.people!.ari.alive, false);
  assert.equal(world.people!.tam.memory.handover!.message, 'Keep the well shared, whatever Bryn says.');
  const well = Object.values(world.threads!).find(thread => /spring well/.test(thread.topic))!;
  // Profile v18 (A19): Bryn's counter after Ari's death still names Ari; it is taken without Ari, and the heir answers it,
  // so the thread may be agreed between Bryn and Tam. Before v18 the counter was refused and the thread stayed parked.
  assert.ok(['parked', 'open', 'agreed'].includes(well.status), well.status);
  assert.equal(well.revisions.at(-1)!.terms!.people.includes('ari'), false, 'no revision after Ari\u2019s death names Ari');
  assert.ok(well.parties.includes('tam') && !well.parties.includes('ari'), 'the heir inherits the parked thread');
  assert.ok(Object.values(world.threads!).some(thread => thread.topic === 'Handover of seat-1' && thread.parties.includes('tam')));
  const dyingTurn = scenes.find(scene => Object.keys(scene.input.settlement?.turns ?? {}).some(id => id.endsWith(':ari')) && scene.state.people!.ari.alive === false);
  assert.ok(dyingTurn, 'Ari had a last turn in the round where Ari died');
  assert.equal(compareReplays(scenes).valid, true);
});

test('residents can replace the succession default; an empty seat waits until they agree who takes it', () => {
  const resident = (view: View) => {
    const turn = acceptAll(view);
    const empty = view.seats.find(seat => seat.holder === null);
    if (view.you.id === 'ari' && view.when.year === 0 && !view.threads.length && view.succession?.worldDefault)
      turn.initiative = terms({ verb: 'set_rule', object: 'the seats choose together', people: ['ari'], rule: { kind: 'succession', who: 'everyone', households: [], share: 'all' } });
    if (view.you.id === 'ari' && empty && !view.threads.some(thread => /seat/.test(thread.topic))) turn.initiative = terms({ verb: 'take_role', object: 'take ' + empty.id, people: ['ari', 'oswin'] });
    return turn;
  };
  const setup: SettlementSetup = { years: 40, hazard: 'calm', founders: founders({ 1: { age: 79, household: { name: "Bryn's household", members: [{ name: 'Oswin', age: 30 }] } } }) };
  const scenes = playScripted('council-1', setup, agents(resident));
  const world = last(scenes);
  const rule = world.settlementRules!['rule:succession'];
  assert.equal(rule.engineDefault, false);
  assert.equal(rule.terms!.who, 'everyone');
  assert.ok(rule.thread, 'the rule traces to the thread that changed it');
  assert.equal(world.threads![rule.thread!].tier, 'contested');
  const seat = world.settlement!.seats['seat-2'];
  assert.equal(world.people!.bryn.alive, false, 'Bryn died within the horizon');
  const vacancy = scenes.findIndex(scene => scene.state.settlement!.seats['seat-2'].holder === null);
  assert.ok(vacancy > 0, 'the seat stood empty under the residents’ rule although Oswin is an adult');
  assert.equal(seat.holder, 'oswin');
  assert.equal(seat.history.at(-1)!.reason, 'chosen by the residents');
});

test('coming of age gives one turn of their own: a youth can start a household', () => {
  const resident = (view: View) => {
    const turn = acceptAll(view);
    if (view.you.comingOfAge && view.you.extraVoice) turn.initiative = terms({ verb: 'move_household', object: 'a home of my own on the terrace', people: [view.you.id], zone: 'terrace' });
    return turn;
  };
  const setup: SettlementSetup = { years: 4, hazard: 'calm', founders: founders({ 2: { household: { name: "Cato's household", members: [{ name: 'Lio', age: 38 }, { name: 'Pell', age: 15 }] } } }) };
  const scenes = playScripted('youth-1', setup, agents(resident));
  const world = last(scenes);
  assert.notEqual(world.people!.pell.household, 'h-cato');
  // The household Pell founded (from v17, P10's shorter wait may pair Pell at 19 and move them on by year 4).
  const house = Object.values(world.households!).find(item => item.founded?.from === 'h-cato' && item.founded.by !== 'law')!;
  assert.equal(house.zone, 'terrace');
  assert.deepEqual(scenes.find(scene => scene.state.households![house.id])!.state.households![house.id].members, ['pell']);
  assert.ok(world.settlement!.exempt!.used >= 1);
  assert.ok(scenes.some(scene => Object.keys(scene.input.settlement?.turns ?? {}).some(id => id.endsWith(':pell'))));
});

test('extra voices: an adult named in a contested thread gets a turn, counted against the cap; without the flag the seat answers', () => {
  const run = (voices: boolean) => {
    let lioTurns = 0;
    const resident = (view: View) => {
      if (view.you.id === 'lio') lioTurns++;
      const turn = acceptAll(view);
      if (view.you.id === 'ari' && view.when.year === 0 && !view.threads.length && view.succession?.worldDefault)
        turn.initiative = terms({ verb: 'set_rule', object: 'heirs come from the households that farm', people: ['ari', 'lio'], rule: { kind: 'succession', who: 'named', households: ['h-cato'], share: 'all' } });
      return turn;
    };
    // One year: from year 1 Lio also has a yearly review of his own (G2), which is not an extra-voice turn.
    const scenes = playScripted('voices-1', { years: 1, hazard: 'calm', founders: defaultFounders, voices }, agents(resident));
    return { lioTurns, world: last(scenes) };
  };
  const on = run(true), off = run(false);
  assert.equal(on.lioTurns, 1);
  assert.equal(on.world.settlement!.voices!.used, 1);
  assert.equal(off.lioTurns, 0);
  for (const world of [on.world, off.world]) assert.equal(world.settlementRules!['rule:succession'].terms!.who, 'named', 'the rule passed either way');
});

function ctxOf(world: World, number: number): Ctx { return { journal: new Journal(world, number), frozen: world, number, input: { kind: 'season', turns: {}, rulings: {} } }; }

test('a keeper’s death lets upkeep lapse and wakes the owners; failing upkeep wakes the parties without declaring a broken promise', () => {
  const scenes = playScripted(grainStoreSeed, grainStoreSetup);
  const world = last(scenes);
  const store = Object.values(world.places!).find(place => place.archetype === 'store')!;
  const keeper = store.maintainers.find(item => item.to === null)!;
  assert.equal(keeper.person, 'bryn', 'the builder from the maintaining household keeps the store');
  const ctx = ctxOf(world, scenes.length);
  die(ctx, 'bryn', 'a test');
  const after = ctx.journal.world;
  assert.ok(after.places![store.id].history.some(item => item.kind === 'lapsed' && /Bryn, who kept it, died/.test(item.text)));
  assert.equal(after.places![store.id].maintainers.every(item => item.to !== null), true);
  assert.ok(after.settlement!.wakes.some(item => item.person === 'ari' && item.kind === 'maintainer_death'));
  assert.ok(ctx.journal.events.some(event => event.moment?.kind === 'death' && event.moment.record === 'bryn'));
  // Broken promise: the maintaining household runs out of timber in winter.
  let state: World = structuredClone(world);
  state.households!['h-bryn'].stocks.timber = 0;
  // A second place Bryn's household agreed to keep, for Ari's household: one timber a winter cannot cover both.
  state.places!['place:test:1'] = { ...structuredClone(store), id: 'place:test:1', name: 'Drying shed', owners: [{ kind: 'household', id: 'h-ari' }], history: [] };
  const run: Scene[] = [{ ...scenes.at(-1)!, state }];
  state.horizon = state.minute + 8;
  while (run.at(-1)!.state.minute < state.horizon && run.length < 40) {
    const previous = run.at(-1)!;
    const input = scriptedSettlementInput(previous.state, previous.number + 1, scripts.quiet);
    run.push(runScene(previous.state, previous.number + 1, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  }
  // Rules '4' (O3, Stream A): an upkeep shortfall wakes the parties; whether a promise was broken is theirs to say. No automatic trust change.
  const short = run.flatMap(scene => scene.events).find(event => /Upkeep short/.test(event.title));
  assert.ok(short, 'the lapse under the build agreement is recorded');
  assert.ok(!run.flatMap(scene => scene.events).some(event => /Broken promise/.test(event.title)), 'the engine never declares the promise broken');
  assert.ok(run.some(scene => scene.state.settlement!.triggers?.upkeep || scene.state.settlement!.wakes.some(item => item.kind === 'upkeep')));
});

test('starter scenarios are starting conditions only and validate', () => {
  for (const scenario of scenarios) {
    for (const profile of scenario.setup.founders) founderProfileSchema.parse(profile);
    assert.equal(scenario.setup.script, undefined, 'no scripted agents');
    assert.ok(scenario.setup.terrain);
    const world = playScripted('s-' + scenario.id, { ...scenario.setup, years: 1, script: 'quiet' }, scripts.quiet).at(-1)!.state;
    // Rules '4' (P3): each household starts with its founding camp, the terrain's shelter kind that wears without upkeep.
    // A camp is a founding condition, not a resident build: camps are allowed, and nothing else stands at the start.
    const places = Object.values(world.places!);
    assert.deepEqual(places.map(place => place.id).sort(), Object.keys(world.households!).map(house => 'place:camp:' + house).sort(), 'one founding camp per household');
    for (const place of places) {
      assert.equal(place.kind, 'camp');
      assert.ok(isFoundingPlace(place), 'no project and no builders: no resident decided it');
      assert.match(place.history[0].text, /founding condition/);
    }
    assert.ok(placesAt(world).every(place => place.founding), 'the viewer labels every camp a founding condition');
    assert.equal(eraHighlights(world, 0).counts.built, 0, 'era summaries never count a founding camp as built');
    assert.equal(Object.values(world.settlementRules!).filter(rule => !rule.engineDefault).length, 0, 'no rule is pre-set');
  }
  const divided = scenarios.find(item => item.id === 'divided-founders')!.setup.founders;
  assert.ok(divided.some(profile => profile.values.some(value => /common/.test(value))) && divided.some(profile => profile.values.some(value => /yours/.test(value))));
  const plan = prepareSettlement(playScripted('plan', { ...scenarios[1].setup, years: 1, script: 'quiet' }, scripts.quiet)[0].state, 1);
  assert.equal(plan.kind, 'round');
});
