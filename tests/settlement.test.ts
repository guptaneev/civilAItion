import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene } from '../packages/contracts/index.ts';
import { residentTurnSchema, settlementSetupSchema } from '../packages/contracts/settlement.ts';
import type { ActionTerms, ResidentTurn, SettlementInput, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import { fixtureKinds, fixtureRulings, grainStoreSeed, grainStoreSetup, playScripted } from '../packages/scenarios/grain-store.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { placeHistory, threadTranscript } from '../packages/sim/settlement-history.ts';
import { residentView } from '../packages/sim/settlement-views.ts';
import { roll, validateRuling } from '../packages/sim/settlement-world.ts';

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const setup = { years: 25, hazard: 'normal' as const, founders: defaultFounders };
type Turns = Record<string, Partial<ResidentTurn>>;

function game(seed = 'unit') {
  const scenes: Scene[] = [baseline(initialSettlement(seed, setup))];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Turns = {}, options: { ruling?: (key: string) => WorldRuling | undefined; worldTurn?: WorldTurn; budget?: SettlementInput['budget'] } = {}): { plan: ReturnType<typeof prepareSettlement>; scene: Scene } => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    // Turns are meant for a round: a thread gets one round a season, so quiet seasons pass until the next round.
    if (Object.keys(turns).length && plan.kind === 'season' && scenes.length < 400) { play({}, options); return play(turns, options); }
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(plan.rulings.flatMap(request => { const value = (options.ruling ?? (() => fixtureRulings.store))(request.key); return value ? [[request.key, { value, attempts: [], source: 'scripted' as const }]] : []; })),
        ...(plan.worldTurn ? { worldTurn: { value: options.worldTurn ?? { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    if (options.budget) input.budget = options.budget;
    const { scene } = runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input });
    scenes.push(scene);
    return { plan, scene };
  };
  /** Advance through rounds with no business until the next season scene is done. */
  const season = (options: Parameters<typeof play>[1] = {}) => {
    for (let guard = 0; guard < 20; guard++) if (play({}, options).plan.kind === 'season') return;
    throw new Error('No season scene.');
  };
  const thread = (topic: RegExp) => Object.values(world().threads!).find(item => topic.test(item.topic))!;
  return { scenes, world, play, season, thread };
}

test('the grain-store fixture walks back from the store to the thread that built it and the thread that changed its rule', () => {
  assert.equal(grainStoreSetup.founders[3].name, 'Ilse', 'the scenario runs on edited founders');
  const scenes = playScripted(grainStoreSeed, grainStoreSetup);
  const world = scenes.at(-1)!.state;
  assert.equal(world.settlement!.clock.year, grainStoreSetup.years);
  assert.equal(compareReplays(scenes).valid, true);

  const store = Object.values(world.places!).find(place => place.archetype === 'store')!;
  assert.equal(store.status, 'in_use');
  assert.deepEqual(store.position.length, 2);
  assert.deepEqual(store.builders, ['ari', 'bryn']);
  assert.equal(store.maintainers[0].by.id, 'h-bryn');
  const history = placeHistory(world, store.id)!;
  const built = history.history.find(line => line.kind === 'built')!;
  assert.match(built.text, /\d+% success, rolled success/);
  assert.equal(built.rolled, 'success');
  assert.ok(built.odds && built.roll !== undefined);
  const buildThread = world.threads![built.threads[0]];
  assert.equal(buildThread.status, 'agreed');
  assert.equal(buildThread.tier, 'routine');
  assert.equal(buildThread.produced.place, store.id);

  const changed = history.history.find(line => line.kind === 'rule' && /changed/.test(line.text))!;
  assert.match(changed.text, /after a shortage/);
  const ruleThread = world.threads![changed.threads[0]];
  assert.notEqual(ruleThread.id, buildThread.id);
  assert.equal(ruleThread.status, 'agreed');
  assert.equal(ruleThread.tier, 'consequential');
  assert.equal(ruleThread.reopenings.count, 1, 'the access dispute parked and later reopened');
  const denied = history.history.find(line => line.kind === 'denied')!;
  assert.ok(denied.year === changed.year && denied.threads.includes(ruleThread.id), 'a denied withdrawal reopened the parked thread');
  assert.equal(history.rule?.terms?.households.includes('h-cato'), true);
  assert.deepEqual(history.threads.slice(0, 3).map(item => item.id).sort(), [buildThread.id, ruleThread.id].sort(), 'the explaining threads rank first');
  assert.ok(history.maintenance[0].text.startsWith('Maintained years 0 to present'));

  const transcript = threadTranscript(world, ruleThread.id, scenes.flatMap(scene => scene.events))!;
  assert.ok(transcript.messages.length > ruleThread.recent.length - 1);
  assert.ok(transcript.messages.some(message => message.kind === 'counter'));
  // Rules '4' (Stream A): who goes short first follows the codex economy, so the reply that cites the denial may come from either side.
  assert.ok(transcript.messages.some(message => /denied grain|hungry beside a full store/.test(message.text)));

  const claim = Object.values(world.threads!).find(thread => thread.kind === 'claim')!;
  assert.deepEqual(claim.parties, ['cato', 'ilse']);
  assert.equal(claim.status, 'agreed');
  assert.deepEqual(world.settlement!.zones['river-meadow'].claimedBy.sort(), ['h-cato', 'h-ilse']);

  const flood = Object.values(world.settlementEvents!).find(event => event.kind === 'flood')!;
  assert.equal(flood.year, 4);
  assert.ok(flood.places.some(item => item.result === 'damaged'));
  assert.ok(Object.values(world.places!).some(place => place.history.some(line => line.kind === 'survived')));
  assert.equal(world.settlement!.events.used, 1);
  // Rules '4' (E15): the cache is keyed by kind and object text, so the hay field and the barley field are each ruled once, and the world maps both to one codex kind.
  const fields = Object.values(world.settlementProjects!).filter(project => /field/.test(project.object) && project.verb === 'build');
  assert.ok(fields.length >= 2 && fields.every(project => project.kind === 'field'), 'both fields are the one field kind');
  assert.equal(Object.values(world.codexKinds!).filter(kind => kind.id === 'field').length, 1);
});

test('the validator only allows physical effects and rejects a ruling that edits an agreement', () => {
  const world = initialSettlement('validator', setup);
  assert.deepEqual(validateRuling(world, fixtureRulings.store), []);
  const editsAgreement = { ...fixtureRulings.store, effects: [{ kind: 'agreement', target: null, stock: null, amount: null, seasons: null }] };
  assert.match(validateRuling(world, editsAgreement).join(' '), /would change an agreement/);
  assert.match(validateRuling(world, { ...fixtureRulings.store, effects: [{ kind: 'set_access_rule', target: 'self', stock: null, amount: 1, seasons: null }] }).join(' '), /would change a rule/);
  assert.match(validateRuling(world, { ...fixtureRulings.store, effects: [{ kind: 'assign_role', target: null, stock: null, amount: null, seasons: null }] }).join(' '), /would change a role/);
  assert.match(validateRuling(world, { ...fixtureRulings.store, effects: [{ kind: 'condition', target: 'ari', stock: null, amount: 5, seasons: null }] }).join(' '), /targets a person/);
  assert.match(validateRuling(world, { ...fixtureRulings.store, effects: [{ kind: 'teleport', target: null, stock: null, amount: null, seasons: null }] }).join(' '), /not a physical effect/);
  assert.match(validateRuling(world, { ...fixtureRulings.store, odds: { success: 50, partial: 10, failure: 10 } }).join(' '), /sum to 100/);

  const { play, world: current } = game('validator');
  play({ ari: { initiative: terms({ verb: 'build', object: 'a granary', people: ['ari'], zone: 'clearing' }) } });
  const project = Object.values(current().settlementProjects!)[0];
  assert.equal(project.status, 'awaiting_ruling');
  play({}, { ruling: () => editsAgreement });
  // E29 (wave 4): the first validator rejection is a repair ask, counted, that does not count toward the stall.
  const repairing = current().settlementProjects![project.id];
  assert.equal(repairing.status, 'awaiting_ruling');
  assert.equal(repairing.rejections, 0);
  assert.equal(repairing.repairs, 1);
  assert.equal(current().settlement!.counters.rulingRepairs, 1);
  assert.match(repairing.rejected!.problems.join(' '), /would change an agreement/);
  play({}, { ruling: () => editsAgreement });
  const rejected = current().settlementProjects![project.id];
  assert.equal(rejected.status, 'awaiting_ruling');
  assert.equal(rejected.rejections, 1);
  assert.deepEqual(current().rulingTemplates, {}, 'a rejected ruling is never cached');
  play({}, { ruling: () => editsAgreement });
  assert.equal(current().settlementProjects![project.id].status, 'stalled');
  assert.match(current().settlementProjects![project.id].stall!.reason, /could not rule on it \(Effect "agreement" would change an agreement/);
  assert.ok(current().settlement!.wakes.some(item => item.person === 'ari' && /could not rule/.test(item.reason)));
});

test('the turn contract requires verb, object and people, and allows only some, most or all', () => {
  const action = terms({ verb: 'build', object: 'a raised grain store', people: ['ari'] });
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: action }).success, true);
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: { ...action, people: [] } }).success, false);
  const { verb: _verb, ...noVerb } = action;
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: noVerb }).success, false);
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: { ...action, object: '' } }).success, false);
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: { ...action, offer: { stock: 'timber', share: 'most' } } }).success, true);
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: { ...action, offer: { stock: 'timber', share: 'half' } } }).success, false);
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: { ...action, offer: { stock: 'timber', amount: 4 } } }).success, false);
  assert.equal(residentTurnSchema.safeParse({ ...empty, initiative: { ...action, steps: ['dig'] } }).success, false);
  assert.equal(residentTurnSchema.safeParse({ ...empty, messages: [{ to: ['bryn'], text: 'a', topic: null }, { to: ['bryn'], text: 'b', topic: null }, { to: ['bryn'], text: 'c', topic: null }, { to: ['bryn'], text: 'd', topic: null }] }).success, false);
  assert.equal(settlementSetupSchema.safeParse({ years: 25, hazard: 'normal', founders: defaultFounders.slice(0, 3) }).success, false);
});

test('the engine has no too-small test: every initiative goes ahead or to the world (M2), and a solo action skips consent', () => {
  const { play, world } = game('small');
  play({
    ari: { initiative: terms({ verb: 'build', object: 'a gathering hall with stone steps', people: ['ari'], zone: 'terrace' }) },
    cato: { initiative: terms({ verb: 'build', object: 'a barley field', people: ['cato'], zone: 'terrace' }) },
  });
  // M2: no errand-word pattern rejects an action; whether it is too small is the world's ruling (with a reason) or nobody's.
  assert.equal(world().settlement!.counters.tooSmall, 0);
  assert.ok(!world().people!.ari.memory.feedback.some(item => /five years/.test(item.text)));
  assert.deepEqual(Object.keys(world().threads!), [], 'the solo builds opened no thread');
  assert.deepEqual(Object.values(world().settlementProjects!).map(project => project.sponsor).sort(), ['ari', 'cato']);
});

test('routine threads close after one exchange; consequential threads cap at 3 rounds and park with reopen conditions', () => {
  const { play, world, thread } = game('tiers');
  play({ ari: { initiative: terms({ verb: 'build', object: 'a shared well', people: ['ari', 'bryn'], zone: 'clearing' }) },
    cato: { initiative: terms({ verb: 'build', object: 'a meeting hall', people: ['cato', 'dara'], zone: 'clearing' }) } });
  const well = thread(/well/), hall = thread(/hall/);
  assert.equal(well.tier, 'routine');
  play({ bryn: { replies: [{ thread: well.id, kind: 'decline', text: 'Not now.', terms: null }] },
    dara: { replies: [{ thread: hall.id, kind: 'counter', text: 'Smaller.', terms: terms({ verb: 'build', object: 'a small meeting hall', people: ['cato', 'dara'], zone: 'clearing' }) }] } });
  assert.equal(world().threads![well.id].status, 'refused');
  assert.equal(world().threads![well.id].rounds, 1);
  assert.equal(world().threads![hall.id].tier, 'consequential', 'a counter escalates the thread');
  play({ cato: { replies: [{ thread: hall.id, kind: 'counter', text: 'Bigger.', terms: terms({ verb: 'build', object: 'a long meeting hall', people: ['cato', 'dara'], zone: 'clearing' }) }] } });
  play({ dara: { replies: [{ thread: hall.id, kind: 'counter', text: 'Smaller again.', terms: terms({ verb: 'build', object: 'a round meeting hall', people: ['cato', 'dara'], zone: 'clearing' }) }] } });
  const parked = world().threads![hall.id];
  assert.equal(parked.rounds, 3);
  assert.equal(parked.status, 'parked');
  assert.ok(parked.reopen.some(item => item.kind === 'raised'));
  assert.ok(world().people!.cato.memory.openMatters.includes(hall.id) && world().people!.dara.memory.openMatters.includes(hall.id));
  assert.equal(parked.charge, 3, 'one turn charged per party per round');
  assert.deepEqual(residentView(world(), { id: 'x', person: 'dara', seat: 'seat-4', reasons: [] }).openMatters.map(item => item.id), [hall.id]);
  // Raising the open matter again reopens it.
  play({}, {});
  while (prepareSettlement(world(), 99).kind === 'season') play();
  play({ cato: { replies: [{ thread: hall.id, kind: 'say', text: 'Shall we try again?', terms: null }] } });
  assert.equal(world().threads![hall.id].status, 'open');
  assert.equal(world().threads![hall.id].reopenings.count, 1);
  assert.deepEqual(world().threads![hall.id].awaiting, ['dara'], 'the other party answers the raised matter next round');
  play({ dara: { replies: [{ thread: hall.id, kind: 'accept', text: 'Round it is.', terms: null }] } });
  assert.equal(world().threads![hall.id].status, 'agreed');
});

test('contested threads run up to 5 rounds only while terms keep changing; thrift caps consequential threads at 2', () => {
  const { play, world, thread } = game('contested');
  const heir = (object: string, by: string) => terms({ verb: 'hand_over_role', object, people: [by, by === 'ari' ? 'bryn' : 'ari'] });
  play({ ari: { initiative: heir('heir to the store seat', 'ari') }, cato: { initiative: heir('heir to the field seat', 'cato') } });
  const contested = thread(/store seat/), stalled = thread(/field seat/);
  assert.equal(contested.tier, 'contested');
  assert.equal(stalled.tier, 'contested');
  const sides = ['bryn', 'ari', 'bryn', 'ari', 'bryn'];
  for (const [index, person] of sides.entries()) {
    const turns: Turns = { [person]: { replies: [{ thread: contested.id, kind: 'counter', text: 'Revision ' + index, terms: heir('heir to the store seat, version ' + index, person) }] } };
    if (index === 0) turns.ari = { replies: [{ thread: stalled.id, kind: 'counter', text: 'No, mine.', terms: heir('heir to the field seat, shared', 'ari') }] };
    if (index === 1) turns.cato = { replies: [{ thread: stalled.id, kind: 'decline', text: 'No.', terms: null }] };
    play(turns);
    if (index < 4) assert.equal(world().threads![contested.id].status, 'open', 'round ' + (index + 1));
  }
  assert.equal(world().threads![contested.id].rounds, 5);
  assert.equal(world().threads![contested.id].status, 'parked');
  assert.equal(world().threads![stalled.id].rounds, 2);
  assert.equal(world().threads![stalled.id].status, 'parked', 'a contested round that changes no terms ends the thread');

  const thrifty = game('thrift');
  thrifty.play({ ari: { initiative: terms({ verb: 'build', object: 'a shared kiln', people: ['ari', 'bryn'], zone: 'clearing' }) } });
  const kiln = thrifty.thread(/kiln/);
  const budget = { thrift: true, era: 0 };
  thrifty.play({ bryn: { replies: [{ thread: kiln.id, kind: 'counter', text: 'Bigger.', terms: terms({ verb: 'build', object: 'a large shared kiln', people: ['ari', 'bryn'], zone: 'clearing' }) }] } }, { budget });
  thrifty.play({ ari: { replies: [{ thread: kiln.id, kind: 'counter', text: 'Smaller.', terms: terms({ verb: 'build', object: 'a small shared kiln', people: ['ari', 'bryn'], zone: 'clearing' }) }] } }, { budget });
  assert.equal(thrifty.world().threads![kiln.id].status, 'parked');
  assert.equal(thrifty.world().threads![kiln.id].rounds, 2);
});

test('rulings are cached as templates in run state and adjusted locally, and world turns respect event budgets', () => {
  const { play, world, season } = game('cache');
  // Rules '4' (E15): the cache key is the kind's object text; the world maps different wording to one codex kind.
  // M4 (wave 2): the key also carries the site's exposure and the tier, so the shared build is on the same kind of site.
  play({ ari: { initiative: terms({ verb: 'build', object: 'a raised grain store', people: ['ari'], zone: 'high-ground' }) },
    cato: { initiative: terms({ verb: 'build', object: 'A raised grain store!', people: ['cato'], zone: 'high-ground' }) },
    dara: { initiative: terms({ verb: 'build', object: 'a granary', people: ['dara'], zone: 'high-ground' }) } });
  let calls = 0;
  season({ ruling: () => { calls++; return { ...fixtureRulings.store, kind: null, newKind: fixtureKinds.store, newResources: null }; } });
  assert.equal(calls, 2, 'the same object text shares one ruling; new wording asks again');
  const projects = Object.values(world().settlementProjects!);
  const store = projects.find(project => project.sponsor === 'ari')!, again = projects.find(project => project.sponsor === 'cato')!, granary = projects.find(project => project.sponsor === 'dara')!;
  assert.equal(store.key, again.key);
  assert.notEqual(store.key, granary.key);
  assert.equal(store.ruling?.source, 'scripted');
  assert.equal(again.ruling?.source, 'template');
  assert.deepEqual([store.kind, again.kind, granary.kind], ['store', 'store', 'store'], 'one codex kind for all three');
  assert.notDeepEqual(store.ruling!.adjusted, again.ruling!.adjusted, 'the kind\'s skills change the adjusted odds');
  assert.notEqual(store.roll ?? roll(world().seed, store.id), roll(world().seed, again.id), 'each build rolls on its own');
  assert.equal(world().rulingTemplates![again.key].uses, 1);
  assert.equal(world().settlement!.counters.rulingsFromTemplate, 1);

  // A world turn under normal hazard applies at most one event, and the run budget is finite.
  const flood = { events: [
    { kind: 'flood' as const, zone: 'river-meadow', severity: 2, text: 'High water.' },
    { kind: 'trader' as const, zone: null, severity: 1, text: 'A trader arrives.' }], note: '' };
  while (world().settlement!.clock.year < 2) season({ worldTurn: flood });
  season({ worldTurn: flood });
  const events = Object.values(world().settlementEvents!);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'flood');
  assert.equal(world().settlement!.events.budget, 3, 'normal: 12 per century, scaled to 25 years');
});
