import type { Scene, World } from '../contracts/index.ts';
import type { ActionTerms, CallResult, ForkChange, FounderProfile, KindDraft, Narration, ResidentTurn, RuleCompile, SettlementInput, SettlementSetup, WorldRuling, WorldTurn } from '../contracts/settlement.ts';
import { baseline, runScene } from '../sim/index.ts';
import type { RulingRequest, TurnRequest } from '../sim/settlement.ts';
import { currentEngine, engineFor, engineForRules } from '../sim/settlement-engine.ts';
import type { residentView, narratorView, rulingView, worldTurnView } from '../sim/settlement-views.ts';
import type { compileView } from '../sim/settlement-compiler.ts';

// "One grain store, start to finish": a fixture scenario with edited founders. The resident and
// world agents below are deterministic stand-ins for the model. They read only the same bounded
// views the model would see, so the engine path is identical to a live run.

/**
 * The founders the rules '3' recording was made with (tests/fixtures/settlement-r3-saves.json). Ari's first value names
 * an object, which rules '4' no longer puts in front of a model; it stays here only so the frozen recording replays.
 */
export const grainStoreFoundersR3: FounderProfile[] = [
  { name: 'Ari', age: 34, values: ['a full store before winter', 'keeping promises'], temperament: 'careful planner, slow to trust', skills: [{ name: 'carpentry', level: 3 }],
    relationships: [{ seat: 'seat-2', score: 2, note: 'old friend' }], household: { name: "Ari's household", members: [{ name: 'Tam', age: 31 }] }, stocks: { timber: 10, food: 9 } },
  { name: 'Bryn', age: 29, values: ['fair shares for those who build'], temperament: 'blunt and loyal', skills: [{ name: 'masonry', level: 2 }],
    relationships: [{ seat: 'seat-1', score: 2 }], household: { name: "Bryn's household", members: [] }, stocks: { stone: 4, food: 7 } },
  { name: 'Cato', age: 41, values: ['feeding his children'], temperament: 'stubborn and proud', skills: [{ name: 'farming', level: 3 }],
    relationships: [{ seat: 'seat-4', score: -1, note: 'eyes the same meadow' }], household: { name: "Cato's household", members: [{ name: 'Lio', age: 39 }, { name: 'Pell', age: 9 }] }, stocks: { food: 7 } },
  // Edited founder: the default fourth seat (Dara) is replaced with Ilse, a herder with different values.
  { name: 'Ilse', age: 26, values: ['open grazing for all', 'independence'], temperament: 'restless and frank', skills: [{ name: 'herding', level: 3 }, { name: 'farming', level: 1 }],
    relationships: [{ seat: 'seat-3', score: -1 }], household: { name: "Ilse's household", members: [{ name: 'Ren', age: 17 }] }, stocks: { food: 8 } },
];
/** The current scenario's founders: the same people, with Ari's first value about the household rather than an object. */
export const grainStoreFounders: FounderProfile[] = grainStoreFoundersR3.map(founder => founder.name === 'Ari' ? { ...founder, values: ['no one in the household going hungry', 'keeping promises'] } : founder);
/**
 * The seed the scripted scenario is recorded on (store rolls success, the flood damages Cato's field). Wave 10 (profile
 * v12): `grain-1`, since G11 moves fresh-thread replies to the next season and with them scene numbers and rolls.
 */
export const grainStoreSeed = 'grain-1';
/** The seed the frozen rules '3' recording was made with (tests/fixtures/settlement-r3-saves.json). */
export const grainStoreSeedR3 = 'grain-14';
export const grainStoreSetup: SettlementSetup = { years: 8, hazard: 'normal', founders: grainStoreFounders, script: 'grain-store' };
/** The setup the rules '3' recording was made with. */
export const grainStoreSetupR3: SettlementSetup = { ...grainStoreSetup, founders: grainStoreFoundersR3 };

type View = ReturnType<typeof residentView>;
const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms =>
  ({ zone: null, place: null, offer: null, rule: null, ...patch });
const storeOf = (view: View) => view.places.find(place => place.archetype === 'store');
const isAccessThread = (thread: View['threads'][number]) => thread.current.terms?.verb === 'change_rule' || thread.current.terms?.verb === 'set_rule';
/** A rules '4' resident view (wave 2 replaced its `codex` with `kinds`; rules '3' views have neither `shortfalls` nor `kinds`). */
const rules4 = (view: View) => 'shortfalls' in view.household;
const afterDenial = (view: View) => view.why.some(reason => /denied/.test(reason)) || view.threads.some(thread => thread.recent.some(message => /denied|flood/i.test(message.text)));

export function grainStoreResident(view: View): ResidentTurn {
  const turn = empty();
  const me = view.you.id;
  const store = storeOf(view);
  const awaiting = view.threads.filter(thread => thread.awaitingYou);
  const accessRule = (households: string[]) => ({ kind: 'access' as const, who: 'named' as const, households, share: 'some' as const });
  if (me === 'ari') {
    if (view.when.year === 0 && !store && !view.threads.length) {
      turn.initiative = terms({ verb: 'build', object: 'a raised grain store', people: ['ari', 'bryn'], zone: 'high-ground', offer: { stock: 'timber', share: 'some' },
        rule: { kind: 'access', who: 'owners', households: [], share: 'most' } });
      // Rules '4' terms name the owners and the keeper explicitly (the rules '3' recording had none).
      if (rules4(view)) Object.assign(turn.initiative, { owners: [{ kind: 'household', id: 'h-ari' }, { kind: 'household', id: 'h-bryn' }], keeper: 'bryn' });
      turn.note = { kind: 'hope', text: 'A dry store on the high ground means no hungry winters.', about: null };
    }
    for (const thread of awaiting) {
      if (!isAccessThread(thread)) { turn.replies.push({ thread: thread.id, kind: 'accept', text: 'Agreed.', terms: null }); continue; }
      if (afterDenial(view)) turn.replies.push({ thread: thread.id, kind: 'accept', text: 'Your children went hungry beside a full store. Take some, and repay it from the next harvest.', terms: null });
      else if (!thread.recent.some(message => message.from === 'ari' && message.kind === 'counter')) turn.replies.push({ thread: thread.id, kind: 'counter',
        text: 'Some grain, if your household gives timber for the upkeep.', terms: terms({ verb: 'change_rule', object: 'the store opens to Cato\'s household for timber', people: ['cato', 'ari', 'bryn'],
          place: thread.current.terms!.place, offer: { stock: 'timber', share: 'some' }, rule: accessRule(['h-ari', 'h-bryn', 'h-cato']) }) });
      else turn.replies.push({ thread: thread.id, kind: 'say', text: 'We cannot agree yet. Let it rest until the harvest is in.', terms: null });
    }
  }
  if (me === 'bryn') {
    if (view.when.year === 0 && !view.threads.length && !store) turn.social = { to: 'ari', text: 'Glad we are building this together.', tone: 'warm' };
    for (const thread of awaiting) {
      if (!isAccessThread(thread)) { turn.replies.push({ thread: thread.id, kind: 'accept', text: 'I will lay the stone footing.', terms: null }); continue; }
      turn.replies.push(afterDenial(view)
        ? { thread: thread.id, kind: 'accept', text: 'A flood is no one\'s fault. Some, repaid at harvest.', terms: null }
        : { thread: thread.id, kind: 'decline', text: 'The grain belongs to those who built the store.', terms: null });
    }
  }
  if (me === 'cato') {
    const meadow = view.zones.find(zone => zone.id === 'river-meadow')!;
    const field = view.places.find(place => place.archetype === 'field' && place.owners.includes('h-cato'));
    for (const thread of awaiting) {
      if (thread.kind === 'claim') { turn.replies.push({ thread: thread.id, kind: 'accept', text: 'East half is enough for barley.', terms: null }); continue; }
      if (isAccessThread(thread)) {
        const reason = afterDenial(view) ? 'The flood took our barley. We were denied grain at the store.' : 'I will not trade timber for bread my children need.';
        turn.replies.push({ thread: thread.id, kind: 'counter', text: reason, terms: terms({ verb: 'change_rule',
          object: afterDenial(view) ? 'Cato\'s household may take some grain, repaid from the next harvest' : 'the store opens to Cato\'s household',
          people: ['cato'], place: thread.current.terms!.place, rule: accessRule(['h-ari', 'h-bryn', 'h-cato']) }) });
        continue;
      }
      turn.replies.push({ thread: thread.id, kind: 'accept', text: 'Fine.', terms: null });
    }
    // Rules '4' (H2, wave 2): once the barley field stands, Cato's household works it and cuts timber, trusting the barley to feed them.
    if (rules4(view) && field && field.status !== 'abandoned' && !(view.household as { labour?: unknown[] }).labour?.length)
      Object.assign(turn, { labour: [{ target: field.id, share: 'most' }, { target: 'food', share: 'most' }, { target: 'timber', share: 'all' }] });
    if (view.when.year === 0 && !meadow.claimedBy.length && !view.threads.length) turn.initiative = terms({ verb: 'claim', object: 'the river meadow for barley', people: ['cato'], zone: 'river-meadow' });
    else if (meadow.claimedBy.includes('h-cato') && !field && !view.projects.some(project => /field/.test(project.object))) turn.initiative = terms({ verb: 'build', object: 'a barley field', people: ['cato'], zone: 'river-meadow' });
    else if (store?.status === 'in_use' && view.when.year >= 2 && !store.owners.includes('h-cato') && !view.threads.some(isAccessThread) && !view.openMatters.length && !/Cato/.test(store.access ?? '')) {
      turn.initiative = terms({ verb: 'change_rule', object: 'let my household draw some grain from the raised store', people: ['cato'], place: store.id, rule: accessRule(['h-ari', 'h-bryn', 'h-cato']) });
    } else if (field?.status === 'damaged' && /Cato/.test(store?.access ?? '') && !view.projects.some(project => /repair/.test(project.object))) {
      turn.initiative = terms({ verb: 'repair', object: 'repair the flooded barley field', people: ['cato'], place: field.id });
    }
  }
  if (me === 'ilse') {
    const meadow = view.zones.find(zone => zone.id === 'river-meadow')!;
    for (const thread of awaiting) {
      if (thread.kind === 'claim' && thread.current.by !== 'ilse') turn.replies.push({ thread: thread.id, kind: 'counter', text: 'Split it: the west for my herd, the east for your barley.',
        terms: terms({ verb: 'claim', object: 'split the river meadow: west for Ilse, east for Cato', people: ['cato', 'ilse'], zone: 'river-meadow' }) });
      else turn.replies.push({ thread: thread.id, kind: 'accept', text: 'Agreed.', terms: null });
    }
    if (view.when.year === 0 && !meadow.claimedBy.length && !view.threads.length) {
      turn.initiative = terms({ verb: 'claim', object: 'the river meadow for grazing', people: ['ilse'], zone: 'river-meadow' });
      turn.social = { to: 'cato', text: 'The meadow is wide enough for two, if you will talk.', tone: 'neutral' };
    } else if (meadow.claimedBy.includes('h-ilse') && !view.places.some(place => place.archetype === 'field' && place.owners.includes('h-ilse')) && !view.projects.length) {
      turn.initiative = terms({ verb: 'build', object: 'a hay field', people: ['ilse'], zone: 'river-meadow' });
    }
  }
  return turn;
}

export const fixtureRulings: Record<string, WorldRuling> = {
  store: { feasible: true, reason: 'Timber and stone are at hand and the high ground drains well.', objectClass: 'store', archetype: 'store', seasons: 2,
    cost: { stocks: [{ stock: 'timber', amount: 2 }, { stock: 'stone', amount: 2 }], labor: 3 }, odds: { success: 62, partial: 28, failure: 10 }, capacity: 40,
    effects: [{ kind: 'storage', target: 'self', stock: 'food', amount: 40, seasons: null }], risks: [{ hazard: 'fire', note: 'Dry thatch.' }] },
  field: { feasible: true, reason: 'The meadow soil is rich but floods.', objectClass: 'field', archetype: 'field', seasons: 1,
    cost: { stocks: [{ stock: 'tools', amount: 1 }], labor: 2 }, odds: { success: 80, partial: 15, failure: 5 }, capacity: 6,
    effects: [{ kind: 'yield', target: 'self', stock: 'food', amount: 2.5, seasons: null }], risks: [{ hazard: 'flood', note: 'Low ground.' }] },
  repair: { feasible: true, reason: 'Silt can be cleared and the drains recut.', objectClass: 'field', archetype: 'field', seasons: 1,
    cost: { stocks: [], labor: 2 }, odds: { success: 70, partial: 20, failure: 10 }, capacity: 6, effects: [], risks: [{ hazard: 'flood', note: 'Still low ground.' }] },
};
/** The fixture world's codex entries (rules '4' rulings name a kind; the rules '3' recording had none, so they are added only for rules '4' views). */
export const fixtureKinds: Record<string, KindDraft> = {
  store: { id: 'store', name: 'Raised store', renderFamily: 'store', description: 'A dry raised store that keeps grain.', cost: [{ resource: 'timber', amount: 2 }, { resource: 'stone', amount: 2 }],
    labor: 3, seasons: 2, upkeep: [{ resource: 'timber', amount: 1 }], wear: .01, capacity: 40, holds: ['food'], preserves: .9, operators: 0, inputs: [], outputs: [], seasonal: null,
    relieves: ['food'], skills: ['carpentry', 'masonry'], vulnerability: [{ hazard: 'fire', factor: 1.5 }, { hazard: 'flood', factor: 1 }], repair: .6 },
  field: { id: 'field', name: 'Field', renderFamily: 'field', description: 'Tilled ground sown each spring.', cost: [{ resource: 'tools', amount: 1 }], labor: 2, seasons: 1,
    upkeep: [], wear: .004, capacity: 6, holds: [], preserves: 0, operators: 1, inputs: [], outputs: [{ resource: 'food', amount: 2.5 }], seasonal: [.5, 1, 2, 0],
    // Wave 3 (E27): a kind's skills also raise its workers' output; this fixture world names none for the field, so the
    // recorded story's harvests (and the shortage that reopens the access dispute) keep their numbers.
    relieves: ['food'], skills: [], vulnerability: [{ hazard: 'flood', factor: 1.2 }], repair: .6 },
};
const withKind = (ruling: WorldRuling, kind: string, v4: boolean): WorldRuling => v4 ? { ...ruling, kind: null, newKind: fixtureKinds[kind], newResources: null } : ruling;
// The fixture world tells a store from a field by the object's words, as a model would; the engine never does.
const storeWords = /\b(grain|granary|silo|store|storehouse|barn)\b/;
export function grainStoreRuling(view: ReturnType<typeof rulingView>): WorldRuling {
  const v4 = 'codex' in view;
  if (view.action.verb === 'repair') return v4 ? { ...fixtureRulings.repair, effects: [{ kind: 'condition', target: 'self', stock: null, amount: 60, seasons: null }] } : fixtureRulings.repair;
  return storeWords.test(view.action.object.toLowerCase()) ? withKind(fixtureRulings.store, 'store', v4) : withKind(fixtureRulings.field, 'field', v4);
}
export function grainStoreWorldTurn(view: ReturnType<typeof worldTurnView>): WorldTurn {
  if (view.year === 4 && view.eventsRemaining > 0) return { events: [{ kind: 'flood', zone: 'river-meadow', severity: 3, text: 'Spring melt sends the river over the meadow.',
    // Rules '4' events carry their own effects: the water reaches exposed places, ruins a season's food on the meadow and leaves little to gather anywhere for two seasons.
    ...('codex' in view ? { zone: null, reach: 'exposed' as const, damage: .3, effects: [{ kind: 'modifier' as const, resource: 'food', zone: 'river-meadow', amount: null, factor: 0, seasons: 1 },
      { kind: 'modifier' as const, resource: 'food', zone: null, amount: null, factor: .3, seasons: 2 }], arrivals: null } : {}) }], note: 'A wet spring.' };
  return { events: [], note: 'A quiet stretch.' };
}
export const quietResident = (_view: View): ResidentTurn => empty();
export const quietWorldTurn = (): WorldTurn => ({ events: [], note: 'A quiet stretch.' });
export function defaultRuling(view: ReturnType<typeof rulingView>): WorldRuling {
  const id = view.action.object.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'thing';
  const ruling: WorldRuling = { feasible: true, reason: 'A modest undertaking.', objectClass: id, archetype: view.target?.archetype ?? 'workshop', seasons: 2,
    cost: { stocks: [{ stock: 'timber', amount: 2 }], labor: 2 }, odds: { success: 60, partial: 30, failure: 10 }, capacity: 10, effects: [], risks: [] };
  // Rules '4' teaching rulings say the level a learner reaches (a `skill` effect).
  if ('codex' in view && view.action.verb === 'teach') return { ...ruling, cost: { stocks: [], labor: 1 }, effects: [{ kind: 'skill', target: null, stock: null, amount: 1, seasons: null }] };
  if (!('codex' in view) || !['build', 'repurpose'].includes(view.action.verb)) return ruling;
  return { ...ruling, kind: null, newResources: null, newKind: { id, name: view.action.object.slice(0, 60), renderFamily: ruling.archetype, description: '', cost: [{ resource: 'timber', amount: 2 }], labor: 2,
    seasons: 2, upkeep: [], wear: .01, capacity: 10, holds: [], preserves: 0, operators: 0, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [], vulnerability: [], repair: .5 } };
}

export type ScriptedAgents = {
  resident: (view: View) => ResidentTurn;
  ruling: (view: ReturnType<typeof rulingView>) => WorldRuling;
  worldTurn: (view: ReturnType<typeof worldTurnView>) => WorldTurn;
  narrator?: (view: ReturnType<typeof narratorView>) => Narration;
  /** The world's compiler for plain-language rules (rules '4'). Absent: every rule compiles to an empty form (a record only). */
  compile?: (view: ReturnType<typeof compileView>) => RuleCompile;
};
/** A script's compiled form for one rule: its own compiler, else an empty form. Scripted runs and the fake transport both use this. */
export const scriptedCompile = (agents: ScriptedAgents, view: ReturnType<typeof compileView>): RuleCompile =>
  agents.compile?.(view) ?? { who: '', what: '', amount: '', when: '', breach: '', effects: [], note: '' };
/** A fixture narrator: strings the era's top records together and cites them. */
export function fixtureNarrator(view: ReturnType<typeof narratorView>): Narration {
  const top = view.records.slice(0, 4);
  return { title: 'Years ' + view.from + ' to ' + view.to, summary: top.length ? top.map(item => item.text + '.').join(' ') : 'A quiet era.', cites: top.map(item => item.id) };
}
export const scripts: Record<NonNullable<SettlementSetup['script']>, ScriptedAgents> = {
  'grain-store': { resident: grainStoreResident, ruling: grainStoreRuling, worldTurn: grainStoreWorldTurn, narrator: fixtureNarrator },
  quiet: { resident: quietResident, ruling: defaultRuling, worldTurn: quietWorldTurn, narrator: fixtureNarrator },
};
const scripted = <T>(value: T): CallResult<T> => ({ value, attempts: [], source: 'scripted' });
/** Builds a scene input from scripted agents, reading the same views a live run would send. */
export function scriptedSettlementInput(previous: World, number: number, agents: ScriptedAgents, fork?: ForkChange): SettlementInput {
  // Plan and view through the engine the run was recorded with (a rules '3' save uses the frozen copy).
  const { forkedWorld, prepareSettlement, narratorView, residentView, rulingView, worldTurnView, compileRequests, compileView } = engineFor(previous);
  const world = fork ? forkedWorld(previous, number, fork) : previous;
  const plan = prepareSettlement(world, number);
  // Rule compilations ride along with any scene, exactly as the server sends them (rules '3' never has any).
  const compiles = compileRequests(world);
  const extra = { ...(fork ? { fork } : {}), ...(compiles.length ? { compilations: Object.fromEntries(compiles.map(request => [request.key, scripted(scriptedCompile(agents, compileView(world, request.rule)))])) } : {}) };
  if (plan.kind === 'season' && plan.narration) {
    const narration = agents.narrator ? scripted(agents.narrator(narratorView(world, plan.narration.era))) : { error: 'No narrator in this script.', attempts: [], source: 'scripted' as const };
    return { kind: 'season', turns: {}, rulings: Object.fromEntries(plan.rulings.map((request: RulingRequest) => [request.key, scripted(agents.ruling(rulingView(world, request)))])),
      ...(plan.worldTurn ? { worldTurn: scripted(agents.worldTurn(worldTurnView(world))) } : {}), narration, ...extra };
  }
  if (plan.kind === 'round') return { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map((turn: TurnRequest) => [turn.id, scripted(agents.resident(residentView(world, turn)))])), ...extra };
  return { kind: 'season', turns: {}, rulings: Object.fromEntries(plan.rulings.map((request: RulingRequest) => [request.key, scripted(agents.ruling(rulingView(world, request)))])),
    ...(plan.worldTurn ? { worldTurn: scripted(agents.worldTurn(worldTurnView(world))) } : {}), ...extra };
}
export type { Scene };

/** Plays a settlement offline with scripted agents until the horizon (or a scene limit). `rules` picks an older engine (tests of old saves). */
export function playScripted(seed: string, setup: SettlementSetup, agents: ScriptedAgents = scripts[setup.script ?? 'quiet'], limit = 4000, rules = currentEngine.rules): Scene[] {
  const engine = engineForRules(rules);
  const scenes = [baseline(engine.initialSettlement(seed, setup))];
  while (!engine.settlementComplete(scenes.at(-1)!.state) && scenes.length <= limit) {
    const previous = scenes.at(-1)!;
    const input = scriptedSettlementInput(previous.state, scenes.length, agents);
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  }
  return scenes;
}
