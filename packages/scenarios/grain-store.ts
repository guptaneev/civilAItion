import type { Scene, World } from '../contracts/index.ts';
import type { ActionTerms, CallResult, ForkChange, FounderProfile, Narration, ResidentTurn, SettlementInput, SettlementSetup, WorldRuling, WorldTurn } from '../contracts/settlement.ts';
import { baseline, runScene } from '../sim/index.ts';
import type { RulingRequest, TurnRequest } from '../sim/settlement.ts';
import { currentEngine, engineFor, engineForRules } from '../sim/settlement-engine.ts';
import type { residentView, narratorView, rulingView, worldTurnView } from '../sim/settlement-views.ts';
import { objectClass } from '../sim/settlement-world.ts';

// "One grain store, start to finish": a fixture scenario with edited founders. The resident and
// world agents below are deterministic stand-ins for the model. They read only the same bounded
// views the model would see, so the engine path is identical to a live run.

export const grainStoreFounders: FounderProfile[] = [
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
/** The seed the scripted scenario is recorded on (store rolls success, the flood damages Cato's field). */
export const grainStoreSeed = 'grain-14';
export const grainStoreSetup: SettlementSetup = { years: 8, hazard: 'normal', founders: grainStoreFounders, script: 'grain-store' };

type View = ReturnType<typeof residentView>;
const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms =>
  ({ zone: null, place: null, offer: null, rule: null, ...patch });
const storeOf = (view: View) => view.places.find(place => place.archetype === 'store');
const isAccessThread = (thread: View['threads'][number]) => thread.current.terms?.verb === 'change_rule' || thread.current.terms?.verb === 'set_rule';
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
export function grainStoreRuling(view: ReturnType<typeof rulingView>): WorldRuling {
  if (view.action.verb === 'repair') return fixtureRulings.repair;
  return objectClass(view.action.object) === 'store' ? fixtureRulings.store : fixtureRulings.field;
}
export function grainStoreWorldTurn(view: ReturnType<typeof worldTurnView>): WorldTurn {
  if (view.year === 4 && view.eventsRemaining > 0) return { events: [{ kind: 'flood', zone: 'river-meadow', severity: 3, text: 'Spring melt sends the river over the meadow.' }], note: 'A wet spring.' };
  return { events: [], note: 'A quiet stretch.' };
}
export const quietResident = (_view: View): ResidentTurn => empty();
export const quietWorldTurn = (): WorldTurn => ({ events: [], note: 'A quiet stretch.' });
export function defaultRuling(view: ReturnType<typeof rulingView>): WorldRuling {
  return { feasible: true, reason: 'A modest undertaking.', objectClass: objectClass(view.action.object), archetype: view.target?.archetype ?? 'workshop', seasons: 2,
    cost: { stocks: [{ stock: 'timber', amount: 2 }], labor: 2 }, odds: { success: 60, partial: 30, failure: 10 }, capacity: 10, effects: [], risks: [] };
}

export type ScriptedAgents = {
  resident: (view: View) => ResidentTurn;
  ruling: (view: ReturnType<typeof rulingView>) => WorldRuling;
  worldTurn: (view: ReturnType<typeof worldTurnView>) => WorldTurn;
  narrator?: (view: ReturnType<typeof narratorView>) => Narration;
};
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
  const { forkedWorld, prepareSettlement, narratorView, residentView, rulingView, worldTurnView } = engineFor(previous);
  const world = fork ? forkedWorld(previous, number, fork) : previous;
  const plan = prepareSettlement(world, number);
  const extra = fork ? { fork } : {};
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
