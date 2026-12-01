import type { Scene, World } from '../../packages/contracts/index.ts';
import type { ActionTerms, ProfileRef, ResidentTurn, WorldTurn } from '../../packages/contracts/settlement.ts';
import type { ScriptedAgents } from '../../packages/scenarios/grain-store.ts';
import { scriptedSettlementInput } from '../../packages/scenarios/grain-store.ts';
import { scenarios } from '../../packages/scenarios/settlement-scenarios.ts';
import { baseline, runScene } from '../../packages/sim/index.ts';
import { initialSettlement, settlementComplete } from '../../packages/sim/settlement.ts';
import type { residentView, worldTurnView } from '../../packages/sim/settlement-views.ts';
import { jointAgents, jointResident, studyWorldTurn } from './settlement-study-agents.ts';

// A careless stand-in for the model: the joint (chatty) resident, except that a seeded share of its answers put ids that
// do not resolve into every field that names a person, household, place, zone, thread, office or resource: names typed
// for ids ("Ari"), household ids where a person belongs (and person ids where a household belongs), people who have died
// or left, places and threads that never existed, zones written as places. Live centuries did all of these. The engine
// must refuse, drop or ignore each one, and never throw.

type View = ReturnType<typeof residentView>;
const hash = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 11);

/** Ids that do not resolve to a living person of the view: unknown, names for ids, households, the dead and gone. */
function badPeople(view: View, gone: string[]) {
  const others = view.others ?? [];
  return [
    'nobody-' + (hash(view.you.id) % 9),
    view.you.name,
    ...others.slice(0, 3).map(item => item.name),
    view.household.id,
    ...others.slice(0, 3).map(item => item.household),
    ...gone,
    'place:999:9',
  ].filter(id => /^[a-zA-Z0-9_:-]+$/.test(id));
}
function badPlaces(view: View) {
  return ['place:999:9', ...view.zones.slice(0, 2).map(zone => zone.id), view.household.id, view.you.id, 'camp'];
}
const pick = <T>(list: T[], salt: string) => list[hash(salt) % list.length];

function corruptTerms(view: View, terms: ActionTerms, salt: string, gone: string[]): ActionTerms {
  const people = badPeople(view, gone), places = badPlaces(view);
  const roll = (key: string) => hash(salt + key) % 10;
  const out: ActionTerms = { ...terms, people: [...terms.people] };
  if (roll('p') < 4) out.people = [...out.people, pick(people, salt + 'p1')].slice(0, 8);
  if (roll('q') < 1) out.people = [pick(people, salt + 'q1')];
  if (roll('l') < 3) out.place = pick(places, salt + 'l1');
  if (roll('z') < 1) out.zone = 'zone-nowhere';
  if (roll('k') < 4) out.keeper = pick(people, salt + 'k1');
  if (roll('h') < 3) out.heir = pick(people, salt + 'h1');
  if (roll('o') < 3) out.owners = [{ kind: 'person', id: pick(people, salt + 'o1') }, { kind: 'household', id: pick([...people, ...places], salt + 'o2') }];
  if (roll('s') < 2) out.shares = [{ household: pick(people, salt + 's1'), parts: 2 }, { household: view.household.id, parts: 1 }];
  if (roll('f') < 2) out.office = 'office-' + (hash(salt) % 4);
  if (roll('r') < 2 && out.rule) out.rule = { ...out.rule, households: [...out.rule.households, pick(people, salt + 'r1')] };
  return out;
}
/** Extra initiatives whose ids point nowhere: verbs that read a place, an heir, a keeper or a household. */
function wildInitiative(view: View, salt: string, gone: string[]): ActionTerms {
  const people = badPeople(view, gone), places = badPlaces(view);
  const me = view.you.id;
  const base = { zone: null, place: null, offer: null, rule: null } as const;
  const owned = view.places.find(item => item.owners.includes(view.household.id));
  const zone = view.zones.find(item => item.freeSlots > 0) ?? view.zones[0];
  const choices: ActionTerms[] = [
    { ...base, verb: 'claim', object: 'the old place', people: [me], place: pick([...places, ...(owned ? [owned.id] : [])], salt + 'c') },
    { ...base, verb: 'build', object: 'a shared shelter', people: [me, pick(people, salt + 'b')], zone: zone?.id ?? null, keeper: pick(people, salt + 'bk'), owners: [{ kind: 'household', id: pick(people, salt + 'bo') }] },
    { ...base, verb: 'claim', object: 'land on the ' + (zone?.name ?? 'flat'), people: [me, pick(people, salt + 'cz')], zone: zone?.id ?? null },
    { ...base, verb: 'hand_over_role', object: 'my seat', people: [me, pick(people, salt + 'ho')], heir: pick(people, salt + 'hh'), seat: view.you.seat ?? 'seat-1' },
    { ...base, verb: 'take_role', object: 'a seat', people: [me], seat: pick(['seat-1', 'seat-2', 'seat-9'], salt + 'tr'), heir: pick(people, salt + 'th') },
    { ...base, verb: 'repair', object: 'the shelter', people: [me], place: pick([...places, ...(owned ? [owned.id] : [])], salt + 'r') },
    { ...base, verb: 'move_household', object: 'join them', people: [me], rule: { kind: 'access', who: 'named', households: [pick(people, salt + 'mh')], share: 'some' } },
    { ...base, verb: 'teach', object: view.you.skills[0]?.name ?? 'farming', people: [me, pick(people, salt + 'te')] },
    { ...base, verb: 'set_rule', object: 'who keeps it', people: [me, pick(people, salt + 'sr')], place: owned?.id ?? pick(places, salt + 'sp'), keeper: pick(people, salt + 'sk'),
      rule: { kind: 'access', who: 'named', households: [view.household.id, pick(people, salt + 'srh')], share: 'some' } },
    { ...base, verb: 'repurpose', object: 'a workshop', people: [me], place: pick([...places, ...(owned ? [owned.id] : [])], salt + 'rp'), owners: [{ kind: 'person', id: pick(people, salt + 'rpo') }] },
    { ...base, verb: 'abandon', object: 'the place', people: [me, pick(people, salt + 'ab')], place: pick([...places, ...(owned ? [owned.id] : [])], salt + 'abp') },
    { ...base, verb: 'open_trade', object: 'an exchange', people: [me, pick(people, salt + 'ot')], offer: { stock: 'food', share: 'some' }, want: { stock: 'timber', share: 'some' } },
    { ...base, verb: 'form_agreement', object: 'help at harvest', people: [me, pick(people, salt + 'fa')], keeper: pick(people, salt + 'fak'), wording: 'We help each other at harvest.' },
  ];
  return pick(choices, salt + 'which');
}

/** The fuzzing resident. `gone` lists ids of people the caller knows have died or left (founders, by the time they go). */
export function fuzzResident(gone: () => string[], rate = 4): (view: View) => ResidentTurn {
  return (view: View) => {
    const turn = jointResident(view);
    const salt = 'fuzz:' + view.you.id + ':' + view.when.year + ':' + view.when.season;
    const roll = (key: string) => hash(salt + key) % 10;
    const dead = gone();
    const people = badPeople(view, dead);
    if (turn.initiative && roll('i') < rate) turn.initiative = corruptTerms(view, turn.initiative, salt + 'init', dead);
    if (roll('w') < rate) { turn.initiative = wildInitiative(view, salt + 'wild', dead); turn.why = null; }
    turn.replies = turn.replies.map((reply, index) => {
      if (roll('rep' + index) >= rate) return reply;
      const current = view.threads.find(item => item.id === reply.thread)?.current.terms;
      if (!current) return { ...reply, thread: roll('t' + index) < 3 ? 'thread:999:9' : reply.thread };
      return { ...reply, kind: 'counter' as const, text: 'With these people instead.', terms: corruptTerms(view, current, salt + 'reply' + index, dead) };
    });
    if (roll('x') < rate) turn.replies.push({ thread: pick(['thread:999:9', ...view.threads.map(item => item.id)], salt + 'xt'), kind: pick(['accept', 'counter', 'decline', 'say'] as const, salt + 'xk'),
      text: 'Count me in.', terms: roll('xx') < 5 ? wildInitiative(view, salt + 'xw', dead) : null, pledge: roll('xp') < 5 ? { stocks: [{ stock: pick(['food', 'nothing-here', 'timber'], salt + 'ps'), amount: 3 }], hands: 2 } : null });
    if (roll('pa') < rate) turn.partner = { with: pick(people, salt + 'pw'), text: 'Will you make a household with me?' };
    if (roll('ha') < rate) turn.handover = { heir: pick(people, salt + 'hw'), message: 'Keep the peace.', promises: ['keep the store full'] };
    if (roll('so') < rate) turn.social = { to: pick(people, salt + 'st'), text: 'Hello.', tone: 'warm' };
    if (roll('no') < rate) turn.note = { kind: 'grudge', text: 'They never paid me back.', about: pick(people, salt + 'na') };
    if (roll('me') < rate) turn.messages = [...turn.messages, { to: [pick(people, salt + 'mt')], text: 'Are you there?', topic: roll('mq') < 5 ? 'An old matter' : null }].slice(0, 3);
    if (roll('nm') < rate) turn.names = [{ child: pick(people, salt + 'nc'), name: 'Wren' }];
    if (roll('fo') < rate) turn.formation = { values: [{ text: 'patience', from: pick(people, salt + 'fv') }], temperament: { text: 'quiet', from: pick(people, salt + 'ft') },
      traits: [{ trait: 'stubborn', text: 'like a parent who is gone', from: pick(people, salt + 'ftr') }] };
    if (roll('la') < rate) turn.labour = [{ target: pick(['nothing-here', 'place:999:9', view.household.id, 'food'], salt + 'lt'), share: 'most' }];
    if (roll('pl') < rate) turn.pledge = { stocks: [{ stock: pick(['nothing-here', 'food', 'timber'], salt + 'pls'), amount: 5 }], hands: 3 };
    return turn;
  };
}
/** The study world, except that some events name a zone that does not exist. */
export function fuzzWorldTurn(view: ReturnType<typeof worldTurnView>): WorldTurn {
  const turn = studyWorldTurn(view);
  return { ...turn, events: turn.events.map((event, index) => index === 0 && event.zone ? { ...event, zone: 'zone-nowhere' } : event) };
}
export function fuzzAgents(gone: () => string[], rate = 4): ScriptedAgents {
  return { ...jointAgents, resident: fuzzResident(gone, rate), worldTurn: fuzzWorldTurn };
}

const setupOf = (scenario: string, years: number, profile?: ProfileRef) => ({ ...scenarios.find(item => item.id === scenario)!.setup, years, hazard: 'normal' as const, ...(profile ? { profile } : {}) });
/** Plays a settlement offline with the careless fuzzing residents (and a world that names zones that do not exist). */
export function fuzzRun(seed: string, scenario: string, years: number, profile?: ProfileRef, rate = 5): Scene[] {
  let gone: string[] = [];
  const agents = fuzzAgents(() => gone, rate);
  const scenes: Scene[] = [baseline(initialSettlement(seed, setupOf(scenario, years, profile)))];
  while (!settlementComplete(scenes.at(-1)!.state) && scenes.length <= years * 200) {
    const previous = scenes.at(-1)!.state;
    // The fuzzing residents also name people who have died or left.
    gone = Object.values(previous.people ?? {}).filter(person => !person.alive).map(person => person.id).slice(0, 6);
    const input = scriptedSettlementInput(previous, scenes.length, agents);
    scenes.push(runScene(previous, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  }
  return scenes;
}
/** Threads and projects whose recorded terms name a person id or keeper that is not in the world at all. */
export function unresolved(world: World) {
  const missing = (id: string | null | undefined) => !!id && !world.people?.[id];
  const threads = Object.values(world.threads ?? {}).filter(thread => thread.revisions.some(revision => revision.terms && (revision.terms.people.some(missing) || missing(revision.terms.keeper) || missing(revision.terms.heir))));
  const projects = Object.values(world.settlementProjects ?? {}).filter(project => project.people.some(missing));
  return { threads: threads.length, claims: threads.filter(thread => thread.kind === 'claim').length, projects: projects.length };
}
export const feedbackLines = (scenes: Scene[], pattern: RegExp) => scenes.flatMap(scene => scene.events).filter(event => event.title.startsWith('Feedback to ') && pattern.test(event.detail ?? '')).length;
