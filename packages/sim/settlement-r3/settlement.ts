// FROZEN copy of packages/sim/settlement.ts as of rules '3' (commit 3e1e2eb). Replays saves recorded with settlement.versions.rules === '3'.
// Do not edit: any change alters the hashes of recorded rules '3' scenes. The live engine is packages/sim/settlement*.ts.
import { versions } from '../../contracts/index.ts';
import type { Scene, World } from '../../contracts/index.ts';
import { adultAge, eraYears, reopenLimitPerEra, roundCaps, seasonsPerYear, seatIds, settlementVersions, shareFraction, stocks } from './contracts.ts';
import type {
  ActionTerms, BudgetNote, CallResult, FounderProfile, ForkChange, Narration, HistoryLine, Household, Owner, Person, Place, ReopenCondition, Reply, ResidentTurn,
  SeatId, SettlementInput, SettlementProject, SettlementRule, SettlementSetup, SettlementState, Stock, Stocks, Thread, Tier, Wake, WorldRuling, WorldTurn, Zone,
} from './contracts.ts';
import { digest, seedNumber } from '../../scenarios/index.ts';
import { Journal, worldHash } from '../journal.ts';
import {
  adjustOdds, capacityFactor, damageChance, effectAmount, eventBudget, eventsPerTurn, guessArchetype, needsRuling, outcomeOf, roll, rulingKey, validateRuling,
} from './settlement-world.ts';
import { closeOutDying, yearEnd } from './settlement-people.ts';
import { consequentialPerSeason, nextGovernor } from './settlement-budget.ts';
import { terrainOf } from './settlement-terrain.ts';
import type { TerrainPreset } from './settlement-terrain.ts';

// settlement-v1: residents choose society-scale actions, a world agent rules on their physics,
// and conversations run in tiered threads separate from the season clock.

export const maxRoundsPerSeason = 6;
export const reviewEvery = (thrift: boolean) => thrift ? 4 : 2;
const seasonNames = ['spring', 'summer', 'autumn', 'winter'];
const forage = [.8, 1.3, 1.5, .4];
/** Food a household can keep before it spoils: two seasons per member plus a little. Surplus goes to stores it owns. */
export const keepLimit = (members: number) => members * 2 + 2;
const harvest = [.5, 1, 2, 0];
const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const seasonName = (season: number) => seasonNames[season];
export const eraOf = (year: number) => Math.floor(year / eraYears);
const zeros = (): Stocks => ({ food: 0, timber: 0, stone: 0, reeds: 0, clay: 0, tools: 0 });

export const defaultZones: Zone[] = terrainOf(undefined).zones;

// ---------------------------------------------------------------- setup

export function slug(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'person';
}
export function uniqueId(base: string, taken: Set<string>) {
  let id = base, index = 2;
  while (taken.has(id) || Object.hasOwn(Object.prototype, id)) id = base + '-' + index++;
  taken.add(id);
  return id;
}
export function newPerson(id: string, name: string, born: number, household: string, seat: SeatId | null, profile?: FounderProfile, generation = 1): Person {
  return {
    id, name, born, household, seat, parents: [], children: [], alive: true, died: null, roles: [], generation,
    values: profile?.values ?? [], temperament: profile?.temperament ?? '',
    skills: Object.fromEntries((profile?.skills ?? []).map(skill => [skill.name.toLowerCase(), { level: skill.level, teacher: null, year: 0 }])),
    memory: { relationships: {}, notes: [], openMatters: [], events: [], feedback: [], inbox: [], stances: {}, promises: [], handover: null },
  };
}
/** The world default for a seat whose holder dies with no living named heir. Residents may change it with a succession rule. */
export const successionDefaultText = 'When a seat holder dies with no living named heir, the seat passes to the oldest adult of their household (world default until residents decide otherwise).';
export const successionRuleId = 'rule:succession';
export const defaultFounders: FounderProfile[] = [
  { name: 'Ari', age: 31, values: ['security for the household'], temperament: 'careful planner', skills: [{ name: 'carpentry', level: 2 }], relationships: [], household: { name: "Ari's household", members: [{ name: 'Tam', age: 29 }] }, stocks: {} },
  { name: 'Bryn', age: 27, values: ['fair dealing'], temperament: 'blunt and loyal', skills: [{ name: 'masonry', level: 2 }], relationships: [], household: { name: "Bryn's household", members: [] }, stocks: {} },
  { name: 'Cato', age: 40, values: ['feeding his children'], temperament: 'stubborn', skills: [{ name: 'farming', level: 3 }], relationships: [], household: { name: "Cato's household", members: [{ name: 'Lio', age: 38 }, { name: 'Pell', age: 9 }] }, stocks: {} },
  { name: 'Dara', age: 35, values: ['independence'], temperament: 'curious and restless', skills: [{ name: 'herding', level: 2 }], relationships: [], household: { name: "Dara's household", members: [{ name: 'Ren', age: 12 }] }, stocks: {} },
];
export const defaultStocks: Stocks = { food: 8, timber: 6, stone: 2, reeds: 3, clay: 2, tools: 1 };

export function initialSettlement(seed: string, setup: SettlementSetup): World {
  const people: Record<string, Person> = {}, households: Record<string, Household> = {};
  const taken = new Set<string>(), houseIds = new Set<string>();
  const seats = {} as SettlementState['seats'];
  const founders = setup.founders.map((profile, index) => {
    const id = uniqueId(slug(profile.name), taken);
    const household = uniqueId('h-' + id, houseIds);
    return { profile, id, household, seat: seatIds[index] };
  });
  for (const { profile, id, household, seat } of founders) {
    people[id] = newPerson(id, profile.name, -profile.age, household, seat, profile);
    const members = [id];
    for (const member of profile.household.members) {
      const memberId = uniqueId(slug(member.name), taken);
      people[memberId] = newPerson(memberId, member.name, -member.age, household, null, undefined, member.age < adultAge ? 2 : 1);
      members.push(memberId);
    }
    households[household] = { id: household, name: profile.household.name, members, stocks: { ...defaultStocks, ...profile.stocks }, home: null,
      zone: '', unmet: 0, shortSeasons: 0 };
    seats[seat] = { id: seat, holder: id, heir: null, handover: null, history: [{ holder: id, from: 0, to: null, reason: 'founder' }] };
  }
  for (const { profile, id } of founders) {
    for (const relation of profile.relationships) {
      const other = founders.find(founder => founder.seat === relation.seat);
      if (other && other.id !== id) people[id].memory.relationships[other.id] = relation.score;
    }
  }
  const terrain: TerrainPreset = terrainOf(setup.terrain);
  for (const { household, seat } of founders) households[household].zone = terrain.homes[seatIds.indexOf(seat)];
  const settlement: SettlementState = {
    settings: { years: setup.years, hazard: setup.hazard, voices: setup.voices ?? true, script: setup.script ?? null, ...(setup.narrator ? { narrator: true } : {}) },
    versions: settlementVersions, modifiers: [],
    clock: { year: 0, season: 0 }, seats, zones: Object.fromEntries(terrain.zones.map(zone => [zone.id, structuredClone(zone)])),
    wakes: founders.map(founder => ({ person: founder.id, reason: 'The settlement is founded. Decide what your household will do first.', subject: null, cause: null, kind: 'founding' as const })),
    lastReview: 0, lastWorldTurn: -1, events: { budget: eventBudget(setup.hazard, setup.years), used: 0 }, roundsThisSeason: 0, thrift: false,
    counters: { rounds: 0, seasons: 0, residentTurns: 0, rulingsRequested: 0, rulingsFromTemplate: 0, worldTurns: 0, tooSmall: 0, rejectedRulings: 0 },
    voices: { used: 0, cap: Math.max(1, Math.round(100 * setup.years / 100)) }, exempt: { used: 0, cap: Math.max(2, Math.round(50 * setup.years / 100)) },
    decisions: { byEra: {}, byGeneration: {} }, demography: { births: 0, deaths: 0, departures: 0, successions: 0, comingOfAge: 0 },
  };
  const settlementRules: Record<string, SettlementRule> = { [successionRuleId]: { id: successionRuleId, kind: 'succession', text: successionDefaultText,
    terms: { kind: 'succession', who: 'owners', households: [], share: 'all' }, parties: [], places: [], zone: null, start: 0, end: null, thread: null, engineDefault: true,
    revisions: [{ year: 0, season: 0, thread: null, text: successionDefaultText }] } };
  const blank = { food: 0, water: 0, wood: 0, reeds: 0, clay: 0 };
  return {
    engine: 'settlement-v1', settlement, people, households, places: {}, threads: {}, settlementRules, settlementProjects: {}, settlementEvents: {}, rulingTemplates: {},
    seed, variant: 'riverbank', policy: 'selective', rules: [], ruleSet: digest({ settlementVersions, versions }).slice(0, 12), versions, minute: 0,
    horizon: setup.years * seasonsPerYear,
    // Legacy registers stay empty: settlement-v1 never uses the fixed four `Resident` actors.
    sites: {}, paths: [], actors: {} as World['actors'], lots: {}, messages: {}, projects: {}, agreements: {}, receipts: {}, decisions: {}, precedents: {},
    schedule: [], unavailable: [], weather: 'clear', blocked: [], opportunities: [],
    totals: { initial: { ...blank }, consumed: { ...blank }, lost: { ...blank }, built: { ...blank }, unmet: 0, labor: 0, travel: 0 },
  };
}

// ---------------------------------------------------------------- lookups

export const st = (world: World) => world.settlement!;
export const when = (world: World) => ({ year: st(world).clock.year, season: st(world).clock.season });
export const living = (world: World) => Object.values(world.people ?? {}).filter(person => person.alive);
export const seatHolders = (world: World) => seatIds.map(seat => st(world).seats[seat]?.holder).filter((id): id is string => !!id && !!world.people?.[id]?.alive);
export const ageOf = (world: World, person: Person) => st(world).clock.year - person.born;
export const isAdult = (world: World, person: Person | undefined) => !!person?.alive && ageOf(world, person) >= adultAge;
export const voicesActive = (world: World) => st(world).settings.voices && (st(world).voices?.used ?? 0) < (st(world).voices?.cap ?? 0);
export function seatHolderOf(world: World, household: string) {
  return seatHolders(world).find(id => world.people![id].household === household) ?? null;
}
/** The decision-making voice for a person: themselves if they hold a seat, otherwise their household's seat holder. */
export function voiceOf(world: World, person: string) {
  const record = world.people?.[person];
  if (!record) return null;
  return record.seat ? person : seatHolderOf(world, record.household);
}
export const order = (world: World, ids: Iterable<string>) => {
  const seatsInOrder = seatHolders(world);
  return [...new Set(ids)].sort((a, b) => {
    const ia = seatsInOrder.indexOf(a), ib = seatsInOrder.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
};
export const ownersHouseholds = (place: Place) => place.owners.map(owner => owner.kind === 'household' ? owner.id : owner.id);
export function placeOwnerVoices(world: World, place: Place) {
  return place.owners.flatMap(owner => {
    const voice = owner.kind === 'household' ? seatHolderOf(world, owner.id) : voiceOf(world, owner.id);
    return voice ? [voice] : [];
  });
}
export const nameOf = (world: World, person: string) => world.people?.[person]?.name ?? person;
export const householdName = (world: World, id: string) => world.households?.[id]?.name ?? id;
export function describeTerms(world: World, terms: ActionTerms | null) {
  if (!terms) return 'conversation';
  const people = terms.people.map(id => nameOf(world, id)).join(' and ');
  const where = terms.zone ? ' on the ' + (st(world).zones[terms.zone]?.name ?? terms.zone).toLowerCase() : '';
  const offer = terms.offer ? ', offering ' + terms.offer.share + ' of the ' + terms.offer.stock : '';
  const rule = terms.rule ? ' (' + describeRule(world, terms.rule) + ')' : '';
  return terms.verb.replaceAll('_', ' ') + ' · ' + terms.object + ' · ' + people + where + offer + rule;
}
export function describeRule(world: World, rule: NonNullable<ActionTerms['rule']>) {
  const who = rule.who === 'everyone' ? 'every household' : rule.who === 'owners' ? 'the owners' : rule.households.map(id => householdName(world, id)).join(', ') || 'no one';
  if (rule.kind === 'succession') return rule.who === 'owners' ? 'a seat with no living named heir passes to the oldest adult of the holder’s household'
    : rule.who === 'everyone' ? 'a seat with no living named heir stays empty until the other seat holders agree who takes it'
    : 'a seat with no living named heir passes to the oldest adult among ' + who;
  return rule.kind === 'access' ? who + ' may take ' + rule.share + ' of its stock each season'
    : rule.kind === 'sharing' ? who + ' deposit ' + rule.share + ' of their surplus here' : 'held by ' + who;
}

// ---------------------------------------------------------------- planning a scene

export type TurnRequest = { id: string; person: string; seat: SeatId | null; reasons: string[] };
export type RulingRequest = { id: string; key: string; projects: string[] };
export type SettlementPlan =
  | { kind: 'round'; turns: TurnRequest[]; worldTurn: null; rulings: [] }
  | { kind: 'season'; turns: []; rulings: RulingRequest[]; worldTurn: { id: string } | null; narration: { id: string; era: number } | null };

export function reviewDue(world: World) {
  const s = st(world);
  return s.clock.season === 0 && s.clock.year > 0 && s.clock.year % reviewEvery(s.thrift) === 0 && s.lastReview !== s.clock.year;
}
export function worldTurnDue(world: World) {
  const s = st(world), { year, season } = s.clock;
  return season === 0 && s.lastWorldTurn !== year && (year > 0 && year % 2 === 0 || year % eraYears === 0);
}
/** A thread gets at most one round per season. */
export const threadDue = (world: World, thread: Thread) => thread.lastRound !== world.minute;
/** A thread with terms on the table. A talk thread (no terms) never wakes anyone: its parties answer at their next call. */
export const hasTerms = (thread: Thread) => !!thread.revisions.at(-1)?.terms;
/**
 * Thrift mode: a routine thread closes on the proposer's terms with no call when a party's standing
 * stance on that kind of action already agrees.
 */
export function standingAccepts(world: World) {
  if (!st(world).thrift) return [];
  return Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && thread.tier === 'routine' && threadDue(world, thread)).flatMap(thread => {
    const verb = thread.revisions.at(-1)!.terms?.verb;
    return verb ? thread.awaiting.filter(person => world.people?.[person]?.memory.stances[verb] === 'agree').map(person => ({ thread: thread.id, person })) : [];
  });
}
/**
 * What a piece of business is worth to the pacing governor. Priority (contested threads, succession and coming of age,
 * crisis wakes) always gets a call; consequential and routine thread rounds, trigger wakes and strategic reviews are
 * rationed when the season's allowance runs short.
 */
export type BusinessClass = 'priority' | 'consequential' | 'routine' | 'trigger' | 'review';
export type BusinessItem = { person: string; reason: string; cls: BusinessClass; thread?: string; wake?: number };
/** Wakes that keep their call even when the era envelope is spent (and the founding turns). Damage counts only when an event caused it. */
export const crisisWake = (wake: Wake) => ['founding', 'succession', 'coming_of_age', 'shortage', 'denied'].includes(wake.kind ?? '') || (wake.kind === 'damage' && !!wake.cause);
/** All business before pacing: thread rounds that are due, wakes and a strategic review. */
export function businessItems(world: World): BusinessItem[] {
  const items: BusinessItem[] = [];
  const auto = new Set(standingAccepts(world).map(item => item.thread + '|' + item.person));
  for (const thread of Object.values(world.threads ?? {})) {
    if (thread.status !== 'open' || !hasTerms(thread) || !threadDue(world, thread)) continue;
    const cls: BusinessClass = thread.tier === 'contested' ? 'priority' : thread.tier === 'consequential' ? 'consequential' : 'routine';
    for (const person of thread.awaiting) if (!auto.has(thread.id + '|' + person)) items.push({ person, reason: 'Reply in thread ' + thread.id + ': ' + thread.topic, cls, thread: thread.id });
  }
  st(world).wakes.forEach((wake, index) => items.push({ person: wake.person, reason: wake.reason, cls: crisisWake(wake) ? 'priority' : 'trigger', wake: index }));
  if (reviewDue(world)) for (const person of seatHolders(world)) items.push({ person, reason: 'Strategic review for year ' + st(world).clock.year + '.', cls: 'review' });
  return items.filter(item => world.people?.[item.person]?.alive);
}
/**
 * The pacing governor. Within the season's allowance (allowance + carried bank - calls used) everything runs. When the
 * allowance runs short it sheds, in order: routine thread rounds (deferred to the next season), consequential rounds
 * beyond the per-season cap, strategic reviews off the four-year cadence, then trigger wakes (deferred). Priority
 * business always runs. An exhausted envelope keeps only priority business. Residents still decide what every turn
 * says and does; the governor only decides when turns happen.
 */
export function governBusiness(world: World) {
  const raw = businessItems(world);
  const g = st(world).governor;
  const calls = (items: BusinessItem[]) => new Set(items.filter(item => callable(world, item.person)).map(item => item.person)).size;
  let kept = raw;
  if (g && g.season === world.minute) {
    if (g.exhausted) kept = raw.filter(item => item.cls === 'priority');
    else {
      const available = Math.max(0, g.allowance + g.bank - g.used);
      const over = () => calls(kept) > available;
      if (over()) kept = kept.filter(item => item.cls !== 'routine');
      if (over()) {
        const room = Math.max(0, consequentialPerSeason - g.consequential);
        const threads = [...new Set(kept.filter(item => item.cls === 'consequential').map(item => item.thread!))];
        const overflow = new Set(threads.slice(room));
        kept = kept.filter(item => !(item.cls === 'consequential' && overflow.has(item.thread!)));
      }
      if (over() && st(world).clock.year % 4 !== 0) kept = kept.filter(item => item.cls !== 'review');
      if (over()) {
        const triggerOnly = order(world, kept.filter(item => item.cls === 'trigger').map(item => item.person)).filter(person => kept.every(item => item.person !== person || item.cls === 'trigger'));
        for (const person of triggerOnly.reverse()) { if (!over()) break; kept = kept.filter(item => item.person !== person); }
      }
    }
  }
  const called = new Set(kept.filter(item => callable(world, item.person)).map(item => item.person));
  // A called resident handles all of their business in one call: deferred items and talk threads ride along for free.
  const reasons = new Map<string, string[]>();
  const add = (person: string, reason: string) => {
    if (!reasons.has(person)) reasons.set(person, []);
    if (!reasons.get(person)!.includes(reason)) reasons.get(person)!.push(reason);
  };
  for (const item of raw) if (called.has(item.person)) add(item.person, item.reason);
  for (const thread of Object.values(world.threads ?? {})) {
    if (thread.status !== 'open' || hasTerms(thread) || !threadDue(world, thread)) continue;
    for (const person of thread.awaiting) if (called.has(person)) add(person, 'Reply in thread ' + thread.id + ': ' + thread.topic);
  }
  const keptSet = new Set(kept);
  const dropped = raw.filter(item => !keptSet.has(item));
  const consequential = [...new Set(raw.filter(item => item.cls === 'consequential' && called.has(item.person)).map(item => item.thread!))];
  return { reasons, raw, kept, dropped, called, consequential, reviewSkipped: raw.some(item => item.cls === 'review') && !kept.some(item => item.cls === 'review') };
}
/** Who has business this round, after pacing: called residents and every reason they are handling. */
export function pendingBusiness(world: World) {
  return governBusiness(world).reasons;
}
/** Coming of age: a person who just turned 16 gets one turn of their own (from the exempt allowance). */
export const comingOfAgeWake = (world: World, person: string) => st(world).wakes.some(item => item.person === person && item.kind === 'coming_of_age');
const exemptLeft = (world: World) => (st(world).exempt?.used ?? 0) < (st(world).exempt?.cap ?? 0);
/**
 * Who can be called. Seat holders always; other adults only as extra voices (a named party awaited in a thread,
 * behind the voices flag and its cap) or once when they come of age.
 */
export function callable(world: World, person: string) {
  const record = world.people?.[person];
  if (!record?.alive) return false;
  if (record.seat) return true;
  if (!isAdult(world, record)) return false;
  if (comingOfAgeWake(world, person) && exemptLeft(world)) return true;
  return voicesActive(world) && Object.values(world.threads ?? {}).some(thread => thread.status === 'open' && thread.awaiting.includes(person));
}
/** Open threads waiting only on people who cannot be called (dead, voices exhausted): a round with no calls settles them. */
export function staleThreads(world: World) {
  return Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && threadDue(world, thread) && thread.awaiting.length && !thread.awaiting.some(id => callable(world, id)));
}
/** A run is complete at its horizon once the last era's narration (if the run asks for one) is recorded. */
export const settlementComplete = (world: World) => world.minute >= world.horizon && !narrationDue(world);
export function prepareSettlement(world: World, number: number): SettlementPlan {
  const s = st(world);
  if (world.minute >= world.horizon) return { kind: 'season', turns: [], rulings: [], worldTurn: null, narration: narrationDue(world) };
  const business = pendingBusiness(world);
  // Seat holders speak for their households; other adults are called only as extra voices or when they come of age.
  const turns = order(world, [...business.keys()].filter(person => callable(world, person)))
    .map(person => ({ id: 's' + number + ':turn:' + person, person, seat: world.people![person].seat, reasons: business.get(person)! }));
  if ((turns.length || standingAccepts(world).length || staleThreads(world).length) && s.roundsThisSeason < maxRoundsPerSeason) return { kind: 'round', turns, worldTurn: null, rulings: [] };
  const keys = new Map<string, string[]>();
  for (const project of Object.values(world.settlementProjects ?? {})) {
    if (project.status !== 'awaiting_ruling' || world.rulingTemplates?.[project.key]) continue;
    keys.set(project.key, [...(keys.get(project.key) ?? []), project.id]);
  }
  return { kind: 'season', turns: [], rulings: [...keys].map(([key, projects]) => ({ id: 's' + number + ':ruling:' + digest(key).slice(0, 16), key, projects })),
    worldTurn: worldTurnDue(world) ? { id: 's' + number + ':world-turn' } : null, narration: narrationDue(world) };
}
/** The era narrator writes once per completed era, at the first season of the next era (or at the horizon), when the run asks for it. */
export function narrationDue(world: World): { id: string; era: number } | null {
  const s = st(world);
  if (!s.settings.narrator || s.clock.season !== 0 || s.clock.year === 0) return null;
  const atEnd = world.minute >= world.horizon;
  if (s.clock.year % eraYears !== 0 && !atEnd) return null;
  const era = s.clock.year % eraYears === 0 ? s.clock.year / eraYears - 1 : eraOf(s.clock.year);
  return s.narrations?.[era] ? null : { id: 'era:' + era + ':narration', era };
}

// ---------------------------------------------------------------- scene execution

/**
 * `useful` collects residents whose turn this round changed state beyond messages: in a thread (changed terms, an
 * agreement made) or elsewhere (an action taken, a rule or heir set). Thread wakes count only the thread kind.
 */
export type Ctx = { journal: Journal; frozen: World; number: number; input: SettlementInput; useful?: { thread: Set<string>; other: Set<string> } };
const markUseful = (ctx: Ctx, person: string, where: 'thread' | 'other' = 'other') => { ctx.useful?.[where].add(person); };
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/^\s*(a|an|the)\s+/, '').trim();
/** Two sets of terms are the same position: same verb, people, place, zone, offer and rule, and the same object wording. */
export function sameTerms(a: ActionTerms | null | undefined, b: ActionTerms | null | undefined) {
  if (!a || !b) return false;
  const key = (terms: ActionTerms) => JSON.stringify([terms.verb, words(terms.object), [...new Set(terms.people)].sort(), terms.zone, terms.place, terms.offer,
    terms.rule ? { ...terms.rule, households: [...terms.rule.households].sort() } : null]);
  return key(a) === key(b);
}
export const w = (ctx: Ctx) => ctx.journal.world;
export function line(draft: World, place: string, entry: Omit<HistoryLine, 'year' | 'season'>) {
  const target = draft.places![place];
  target.history = [...target.history, { ...when(draft), ...entry }].slice(-60);
}
export function feedback(ctx: Ctx, person: string, text: string, links: string[] = []) {
  ctx.journal.emit({ category: 'failure', title: 'Feedback to ' + nameOf(w(ctx), person), detail: text, person, links }, draft => {
    const memory = draft.people![person].memory;
    memory.feedback = [...memory.feedback, { ...when(draft), text }].slice(-6);
  });
}
export function wake(draft: World, person: string | null, reason: string, subject: string | null, cause: string | null, kind?: Wake['kind'], direct = false) {
  if (!person || !draft.people?.[person]?.alive) return;
  const voice = direct ? person : voiceOf(draft, person);
  if (!voice) return;
  const s = st(draft);
  if (s.wakes.some(item => item.person === voice && item.reason === reason)) return;
  s.wakes = [...s.wakes, { person: voice, reason, subject, cause, ...(kind ? { kind } : {}) }];
}
export function remember(person: Person, text: string) {
  person.memory.events = [...person.memory.events, text].slice(-10);
}

const tooSmallPattern = /\b(carry|fetch|gather(ing)?|walk|pick up|collect|basket|bucket|armful|one trip|today|tonight|this morning|this afternoon|step|steps|plank|nail)\b|\d/;
/** The five-year test: would anyone care about this choice five years later? */
export function tooSmall(terms: ActionTerms) {
  if (['set_rule', 'change_rule', 'form_agreement', 'amend_agreement', 'end_agreement', 'take_role', 'hand_over_role', 'refuse_role', 'teach', 'claim', 'found_custom', 'move_household', 'abandon'].includes(terms.verb)) return false;
  return tooSmallPattern.test(terms.object.toLowerCase());
}

function cleanTerms(world: World, person: string, terms: ActionTerms): { terms?: ActionTerms; problem?: string } {
  const people = [...new Set([person, ...terms.people])].filter(id => world.people?.[id]?.alive);
  const unknown = terms.people.filter(id => !world.people?.[id]?.alive);
  if (unknown.length) return { problem: 'Unknown or absent people: ' + unknown.join(', ') + '.' };
  if (terms.zone && !st(world).zones[terms.zone]) return { problem: 'Unknown zone ' + terms.zone + '.' };
  if (terms.place && !world.places?.[terms.place]) return { problem: 'Unknown place ' + terms.place + '.' };
  const succession = terms.rule?.kind === 'succession';
  if (succession && !['set_rule', 'change_rule'].includes(terms.verb)) return { problem: 'A succession rule is set with set_rule or change_rule.' };
  if (succession && terms.place) return { problem: 'A succession rule concerns the seats, not a place; leave the place empty.' };
  if (['repair', 'abandon', 'repurpose', 'set_rule', 'change_rule'].includes(terms.verb) && !terms.place && !succession) return { problem: 'Name the place this ' + terms.verb.replace('_', ' ') + ' concerns.' };
  if (['set_rule', 'change_rule'].includes(terms.verb) && !terms.rule) return { problem: 'Give the rule terms (who may use it and how much: some, most or all).' };
  if (terms.verb === 'build' && !terms.zone) return { problem: 'Name a zone for the build.' };
  if (terms.verb === 'claim' && !terms.zone && !terms.place) return { problem: 'Name the zone (or the ownerless place) being claimed.' };
  if (terms.verb === 'claim' && terms.place && !ownerless(world, world.places![terms.place])) return { problem: 'That place still has living owners; ask them instead of claiming it.' };
  if (terms.verb === 'move_household' && !terms.zone && !terms.rule?.households.length) return { problem: 'Name a zone to move to, or the household to join (rule households).' };
  if (terms.rule) for (const house of terms.rule.households) if (!world.households?.[house]) return { problem: 'Unknown household ' + house + '.' };
  return { terms: { ...terms, people } };
}
/** A place whose owners have all died or left: residents decide who takes it (claim with the place id). */
export function ownerless(world: World, place: Place | undefined) {
  if (!place || !place.owners.length) return !!place;
  return place.owners.every(item => item.kind === 'person' ? !world.people?.[item.id]?.alive
    : !(world.households?.[item.id]?.members ?? []).some(id => world.people?.[id]?.alive));
}
const seatClaim = (terms: ActionTerms) => terms.verb === 'take_role' && /\bseat\b/i.test(terms.object);
/** People whose consent the action needs, other than the proposer. */
export function affectedParties(world: World, person: string, terms: ActionTerms) {
  const parties = new Set<string>();
  const proposer = world.people![person];
  for (const id of terms.people) { if (id === person) continue; const voice = voiceOf(world, id); if (voice) parties.add(voice); }
  // Someone without a seat acts with their household's stocks and name, so its seat holder is asked (moving out is their own affair).
  if (!proposer.seat && terms.verb !== 'move_household') { const own = seatHolderOf(world, proposer.household); if (own) parties.add(own); }
  // Rules about the seats themselves, a claim on a vacant seat, or on an ownerless place concern every seat.
  if (terms.rule?.kind === 'succession' || seatClaim(terms) || (terms.verb === 'claim' && terms.place)) for (const holder of seatHolders(world)) parties.add(holder);
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (place) for (const voice of placeOwnerVoices(world, place)) parties.add(voice);
  if (terms.rule) for (const house of terms.rule.households) { const voice = seatHolderOf(world, house); if (voice) parties.add(voice); }
  const zone = terms.zone ? st(world).zones[terms.zone] : undefined;
  const home = world.people![person].household;
  if (zone && ['build', 'claim'].includes(terms.verb) && zone.claimedBy.length && !zone.claimedBy.includes(home)) {
    for (const house of zone.claimedBy) { const voice = seatHolderOf(world, house); if (voice) parties.add(voice); }
  }
  parties.delete(person);
  return order(world, parties);
}
export function initialTier(world: World, person: string, terms: ActionTerms | null, kind: Thread['kind']): Tier {
  if (!terms) return 'routine';
  if (kind === 'claim') return 'consequential';
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (terms.rule?.kind === 'succession' || seatClaim(terms)) return 'contested';
  if (place && (ownerless(world, place) || place.owners.some(owner => {
    const ownerPerson = owner.kind === 'person' ? world.people?.[owner.id] : undefined;
    return ownerPerson && !ownerPerson.alive;
  })) && ['set_rule', 'change_rule', 'claim', 'take_role', 'hand_over_role'].includes(terms.verb)) return 'contested';
  if (['take_role', 'hand_over_role'].includes(terms.verb) && /\b(seat|heir|succession|successor)\b/i.test(terms.object)) return 'contested';
  const shared = place && new Set(ownersHouseholds(place)).size > 1;
  if (['set_rule', 'change_rule'].includes(terms.verb) || shared || (place && !ownersHouseholds(place).includes(world.people![person].household))) return 'consequential';
  return 'routine';
}
const tierRank: Record<Tier, number> = { routine: 0, consequential: 1, contested: 2 };
const maxTier = (a: Tier, b: Tier) => tierRank[a] >= tierRank[b] ? a : b;
export function roundCap(thread: Thread, thrift: boolean) {
  return thrift && thread.tier === 'consequential' ? 2 : roundCaps[thread.tier];
}
function reopenConditions(thread: Thread, world: World): ReopenCondition[] {
  const conditions: ReopenCondition[] = [{ kind: 'raised' }];
  for (const place of thread.places) conditions.push({ kind: 'withdrawal_denied', place }, { kind: 'damage', place });
  for (const party of thread.parties) { const house = world.people?.[party]?.household; if (house) conditions.push({ kind: 'shortage', household: house }); }
  return conditions;
}
export function threadMessage(ctx: Ctx, thread: string, from: string, kind: Thread['recent'][number]['kind'], text: string) {
  const draftThread = w(ctx).threads![thread];
  const id = thread + ':m' + (draftThread.messageCount + 1);
  ctx.journal.emit({ category: 'message', title: nameOf(w(ctx), from) + ' · ' + kind, detail: text, person: from, subject: thread, links: [thread] }, draft => {
    const record = draft.threads![thread];
    record.messageCount++;
    record.recent = [...record.recent, { id, from, kind, text, ...when(draft), revision: record.revisions.at(-1)?.n ?? 0 }].slice(-12);
  });
}
/**
 * Extra voices: adults without a seat who are named in a consequential or contested thread get a say of their own
 * (behind the voices flag, capped per century). Otherwise their household's seat holder answers for them.
 */
export function extraVoices(world: World, terms: ActionTerms | null, tier: Tier, existing: string[]) {
  if (!terms || tier === 'routine' || !voicesActive(world)) return [];
  return terms.people.filter(id => !existing.includes(id) && !world.people?.[id]?.seat && isAdult(world, world.people?.[id]));
}
/** Parties whose answer the thread waits on: living seat holders, anyone who has answered, and callable extra voices. */
export function consenting(world: World, thread: Thread) {
  return thread.parties.filter(id => {
    const person = world.people?.[id];
    if (!person?.alive) return false;
    return !!person.seat || thread.responses[id] !== undefined || (isAdult(world, person) && voicesActive(world));
  });
}
export function openThread(ctx: Ctx, proposer: string, terms: ActionTerms | null, partiesIn: string[], kind: Thread['kind'], topic: string, text: string, claimants?: string[]) {
  const world = w(ctx);
  const id = 'thread:' + ctx.number + ':' + (Object.keys(world.threads ?? {}).filter(key => key.startsWith('thread:' + ctx.number + ':')).length + 1);
  const places = terms?.place ? [terms.place] : [];
  const tier = initialTier(world, proposer, terms, kind);
  const parties = [...partiesIn, ...extraVoices(world, terms, tier, [proposer, ...partiesIn])];
  ctx.journal.emit({ category: 'agreement', title: 'Thread opened: ' + topic, detail: describeTerms(world, terms) + ' (' + tier + ')', person: proposer, subject: id, links: [id, ...places] }, draft => {
    draft.threads![id] = {
      id, topic, kind, tier, status: 'open', proposer, parties: order(draft, [proposer, ...parties]), awaiting: parties,
      responses: { [proposer]: 'accept' }, revisions: [{ n: 1, by: proposer, terms, ...when(draft) }], rounds: 0,
      reopenings: { era: eraOf(st(draft).clock.year), count: 0 }, reopen: [], places, opened: when(draft), closed: null, charge: 0,
      recent: [], messageCount: 0, produced: {}, ...(claimants ? { claimants } : {}),
    };
    if (terms) draft.people![proposer].memory.stances[terms.verb] = 'agree';
  });
  threadMessage(ctx, id, proposer, 'open', text || describeTerms(world, terms));
  return id;
}

function applyTurn(ctx: Ctx, person: string, turn: ResidentTurn, presented: Map<string, Set<string>>, initiatives: { person: string; terms: ActionTerms }[], counters: Map<string, { person: string; terms: ActionTerms; text: string }>, mayInitiate = true) {
  const frozen = ctx.frozen;
  ctx.journal.emit({ category: 'decision', title: nameOf(frozen, person) + ' took a turn', detail: [
    turn.replies.length + ' replies', turn.initiative ? 'initiative: ' + describeTerms(frozen, turn.initiative) : 'no initiative',
    turn.messages.length + ' messages'].join(' · '), person }, draft => {
    const s = st(draft);
    s.counters.residentTurns++;
    const era = String(eraOf(s.clock.year)), generation = String(draft.people![person].generation ?? 1);
    const decisions = s.decisions ?? { byEra: {}, byGeneration: {} };
    s.decisions = { byEra: { ...decisions.byEra, [era]: (decisions.byEra[era] ?? 0) + 1 }, byGeneration: { ...decisions.byGeneration, [generation]: (decisions.byGeneration[generation] ?? 0) + 1 } };
    const memory = draft.people![person].memory;
    // The turn has read what was in the snapshot; messages delivered earlier in this same round wait for the next turn.
    const read = new Set(frozen.people![person].memory.inbox.map(item => JSON.stringify(item)));
    memory.inbox = memory.inbox.filter(item => !read.has(JSON.stringify(item)));
    memory.feedback = [];
  });
  for (const reply of turn.replies.slice(0, 8)) applyReply(ctx, person, reply, presented, counters);
  if (turn.initiative && !mayInitiate) feedback(ctx, person, 'You were asked as an extra voice in a thread; only seat holders (and someone just come of age) take initiatives.');
  else if (turn.initiative) initiatives.push({ person, terms: turn.initiative });
  const seat = w(ctx).people![person].seat;
  if (turn.handover && seat) {
    const handover = turn.handover;
    const heir = handover.heir && handover.heir !== person && w(ctx).people?.[handover.heir]?.alive ? handover.heir : null;
    ctx.journal.emit({ category: 'decision', title: 'Handover words from ' + nameOf(w(ctx), person), detail: handover.message || 'No message.', person, subject: seat, audience: [] }, draft => {
      st(draft).seats[seat].handover = { heir, message: handover.message, promises: handover.promises.slice(0, 4), year: st(draft).clock.year };
    });
    if (heir && heir !== st(w(ctx)).seats[seat].heir) { nameHeir(ctx, seat, heir, null); markUseful(ctx, person); }
  }
  for (const message of turn.messages.slice(0, 3)) {
    const to = message.to.filter(id => id !== person && w(ctx).people?.[id]?.alive);
    if (!to.length) { feedback(ctx, person, 'A message had no living recipient.'); continue; }
    if (message.topic) {
      const parties = order(w(ctx), to.map(id => voiceOf(w(ctx), id)).filter((id): id is string => !!id && id !== person));
      if (parties.length) openThread(ctx, person, null, parties, 'talk', message.topic, message.text);
    } else {
      ctx.journal.emit({ category: 'message', title: nameOf(w(ctx), person) + ' wrote to ' + to.map(id => nameOf(w(ctx), id)).join(', '), detail: message.text, person }, draft => {
        for (const id of to) draft.people![id].memory.inbox = [...draft.people![id].memory.inbox, { from: person, text: message.text, tone: 'neutral' as const, ...when(draft) }].slice(-6);
      });
    }
  }
  if (turn.social && turn.social.to !== person && w(ctx).people?.[turn.social.to]?.alive) {
    const social = turn.social;
    ctx.journal.emit({ category: 'message', title: 'Social message from ' + nameOf(w(ctx), person), detail: social.text + ' (' + social.tone + ')', person }, draft => {
      const recipient = draft.people![social.to];
      recipient.memory.inbox = [...recipient.memory.inbox, { from: person, text: social.text, tone: social.tone, ...when(draft) }].slice(-6);
      const delta = social.tone === 'warm' ? 1 : social.tone === 'cold' ? -1 : 0;
      recipient.memory.relationships[person] = clamp((recipient.memory.relationships[person] ?? 0) + delta, -5, 5);
    });
  }
  if (turn.note) {
    const note = turn.note;
    ctx.journal.emit({ category: 'decision', title: 'Private note', detail: note.kind + ': ' + note.text, person, audience: [] }, draft => {
      const memory = draft.people![person].memory;
      memory.notes = [...memory.notes, { ...note, year: st(draft).clock.year }].slice(-12);
    });
  }
}
function reopen(ctx: Ctx, threadId: string, reason: string, cause: string | null, raisedBy?: string) {
  const thread = w(ctx).threads![threadId];
  const era = eraOf(st(w(ctx)).clock.year);
  const count = thread.reopenings.era === era ? thread.reopenings.count : 0;
  if (count >= reopenLimitPerEra) return false;
  ctx.journal.emit({ category: 'agreement', title: 'Thread reopened: ' + thread.topic, detail: reason, subject: threadId, links: [threadId, ...thread.places], causes: cause ? [cause] : [] }, draft => {
    const record = draft.threads![threadId];
    record.status = 'open';
    record.rounds = 0;
    record.reopenings = { era, count: count + 1 };
    record.responses = raisedBy ? { [raisedBy]: 'accept' } : {};
    record.awaiting = consenting(draft, record).filter(id => id !== raisedBy);
    for (const party of record.parties) {
      const memory = draft.people?.[party]?.memory;
      if (memory) memory.openMatters = memory.openMatters.filter(id => id !== threadId);
    }
  });
  return true;
}
function applyReply(ctx: Ctx, person: string, reply: Reply, presented: Map<string, Set<string>>, counters: Map<string, { person: string; terms: ActionTerms; text: string }>) {
  const thread = w(ctx).threads?.[reply.thread];
  if (!thread || !thread.parties.includes(person)) { feedback(ctx, person, 'There is no thread ' + reply.thread + ' that includes you.'); return; }
  if (thread.status === 'agreed' || thread.status === 'refused') { feedback(ctx, person, 'Thread ' + thread.id + ' is already ' + thread.status + '. Start a new initiative instead.', [thread.id]); return; }
  if (thread.status === 'parked') {
    // Raising an open matter reopens it; the other parties answer next round.
    if (!reopen(ctx, thread.id, nameOf(w(ctx), person) + ' raised the open matter again.', null, person)) { feedback(ctx, person, 'Thread ' + thread.id + ' has been reopened too often this era.', [thread.id]); return; }
    threadMessage(ctx, thread.id, person, reply.kind, reply.text || reply.kind);
    if (reply.kind === 'counter' && reply.terms) {
      const cleaned = cleanTerms(w(ctx), person, reply.terms);
      if (cleaned.terms && !thread.revisions.some(revision => sameTerms(revision.terms, cleaned.terms))) {
        ctx.journal.emit({ category: 'agreement', title: 'New terms from ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), cleaned.terms), person, subject: thread.id, links: [thread.id] },
          draft => revise(draft, thread.id, person, cleaned.terms!));
        markUseful(ctx, person, 'thread');
      }
    }
    return;
  }
  threadMessage(ctx, thread.id, person, reply.kind, reply.text || reply.kind);
  if (reply.kind === 'counter') {
    if (!reply.terms) { feedback(ctx, person, 'A counter needs changed terms.', [thread.id]); return; }
    const cleaned = cleanTerms(w(ctx), person, reply.terms);
    if (!cleaned.terms) { feedback(ctx, person, 'The counter was not recorded: ' + cleaned.problem, [thread.id]); return; }
    if (sameTerms(thread.revisions.at(-1)!.terms, cleaned.terms)) {
      // Countering with the terms already on the table is agreeing to them.
      ctx.journal.emit({ category: 'agreement', title: nameOf(w(ctx), person) + ' accepts', detail: thread.topic + ' (a counter with the current terms)', person, subject: thread.id, links: [thread.id] }, draft => {
        draft.threads![thread.id].responses[person] = 'accept';
        draft.people![person].memory.stances[cleaned.terms!.verb] = 'agree';
      });
      return;
    }
    if (thread.revisions.some(revision => sameTerms(revision.terms, cleaned.terms))) {
      feedback(ctx, person, 'Those terms are already on the table in thread ' + thread.id + '; a counter needs changed terms, so yours is kept as a message.', [thread.id]);
      return;
    }
    if (counters.has(thread.id)) { feedback(ctx, person, 'Another counter reached thread ' + thread.id + ' first this round; yours is kept as a message.', [thread.id]); return; }
    counters.set(thread.id, { person, terms: cleaned.terms, text: reply.text });
    return;
  }
  if (reply.kind === 'accept' || reply.kind === 'decline') {
    const verb = thread.revisions.at(-1)?.terms?.verb;
    ctx.journal.emit({ category: 'agreement', title: nameOf(w(ctx), person) + (reply.kind === 'accept' ? ' accepts' : ' declines'), detail: thread.topic, person, subject: thread.id, links: [thread.id] }, draft => {
      draft.threads![thread.id].responses[person] = reply.kind;
      if (verb) draft.people![person].memory.stances[verb] = reply.kind === 'accept' ? 'agree' : 'oppose';
    });
  }
}

/** A counter: new revision by its author, who accepts it; every other party must answer it. Counters and new parties escalate. */
function revise(draft: World, threadId: string, by: string, terms: ActionTerms) {
  const thread = draft.threads![threadId];
  const added = terms.people.map(id => voiceOf(draft, id)).filter((id): id is string => !!id && !thread.parties.includes(id));
  const placeAdded = terms.place && !thread.places.includes(terms.place) ? [terms.place] : [];
  thread.revisions = [...thread.revisions, { n: thread.revisions.length + 1, by, terms, ...when(draft) }];
  const tier = maxTier(thread.tier, maxTier('consequential', initialTier(draft, by, terms, thread.kind)));
  added.push(...extraVoices(draft, terms, tier, [...thread.parties, ...added]));
  thread.parties = order(draft, [...thread.parties, ...added]);
  thread.places = [...thread.places, ...placeAdded];
  thread.responses = { [by]: 'accept' };
  thread.tier = tier;
  thread.awaiting = consenting(draft, thread).filter(id => id !== by);
}
/**
 * One round of a thread. Convergence: a thread earns another round only when this one changed its terms (a counter
 * with different terms, which may add a party). Saying something or repeating a position earns nothing. Parties who
 * have not yet been asked about the current terms still get their first answer; otherwise the thread settles or parks.
 */
function resolveThread(ctx: Ctx, threadId: string, presentedParties: Set<string>, counter: { person: string; terms: ActionTerms; text: string } | undefined, budget?: BudgetNote) {
  const before = w(ctx).threads![threadId];
  if (before.status !== 'open') return;
  const thrift = !!budget?.thrift;
  ctx.journal.emit({ category: 'agreement', title: 'Round ' + (before.rounds + 1) + ' of ' + before.topic, detail: presentedParties.size + ' parties had a turn.', subject: threadId, links: [threadId] }, draft => {
    const thread = draft.threads![threadId];
    thread.rounds++;
    thread.charge += presentedParties.size;
    thread.lastRound = draft.minute;
    if (counter) { revise(draft, threadId, counter.person, counter.terms); return; }
    const missing = consenting(draft, thread).filter(id => !thread.responses[id]);
    // Only parties not yet asked about these terms are still awaited; a party who answered has given their position.
    thread.awaiting = missing.filter(id => !presentedParties.has(id));
  });
  if (counter) markUseful(ctx, counter.person, 'thread');
  const thread = w(ctx).threads![threadId];
  const live = consenting(w(ctx), thread);
  const latest = thread.revisions.at(-1)!;
  if (!counter && live.every(id => thread.responses[id] === 'accept')) {
    if (latest.terms) for (const id of presentedParties) if (thread.responses[id] === 'accept') markUseful(ctx, id, 'thread');
    return closeThread(ctx, threadId, 'agreed');
  }
  if (!counter && (thread.responses[latest.by] === 'decline' || (thread.tier === 'routine' && Object.values(thread.responses).includes('decline')))) return closeThread(ctx, threadId, 'refused');
  const keepGoing = thread.rounds < roundCap(thread, thrift) && thread.awaiting.length > 0 && (!!counter || !Object.values(thread.responses).includes('decline'));
  if (!keepGoing) {
    if (thread.kind === 'talk' && !latest.terms) return closeThread(ctx, threadId, Object.values(thread.responses).includes('decline') ? 'parked' : 'agreed');
    return closeThread(ctx, threadId, 'parked');
  }
}
export function closeThread(ctx: Ctx, threadId: string, status: 'agreed' | 'refused' | 'parked') {
  const thread = w(ctx).threads![threadId];
  const conditions = status === 'parked' ? reopenConditions(thread, w(ctx)) : [];
  const disputed = thread.tier === 'contested' || thread.revisions.length > 1 || Object.values(thread.responses).includes('decline') || thread.reopenings.count > 0;
  const worthAMoment = thread.tier !== 'routine' || (status === 'agreed' && !!thread.revisions.at(-1)!.terms);
  ctx.journal.emit({ category: 'agreement', title: 'Thread ' + status + ': ' + thread.topic,
    ...(worthAMoment ? { moment: { kind: disputed ? 'dispute' as const : 'gathering' as const, record: threadId, people: thread.parties.map(id => ({ id, part: 'party' as const })) } } : {}),
    detail: status === 'parked' ? 'Left open after ' + thread.rounds + ' rounds. It reopens on: ' + [...new Set(conditions.map(item => item.kind.replace('_', ' ')))].join(', ') + '.' : 'After ' + thread.rounds + ' rounds.',
    subject: threadId, links: [threadId, ...thread.places] }, draft => {
    const record = draft.threads![threadId];
    record.status = status;
    record.awaiting = [];
    record.closed = when(draft);
    record.reopen = conditions;
    // Snapshots keep only what views need (the full transcript is rebuilt from the journal): a parked thread keeps the
    // messages its parties see when it comes back, a closed one its last word. This keeps a century's state small.
    record.recent = record.recent.slice(status === 'parked' ? -6 : -1);
    const latestTerms = record.revisions.at(-1)!.terms;
    for (const party of record.parties) {
      const memory = draft.people?.[party]?.memory;
      if (!memory) continue;
      memory.openMatters = status === 'parked' ? [...new Set([...memory.openMatters, threadId])] : memory.openMatters.filter(id => id !== threadId);
      // An agreement is a promise between its parties; keeping or breaking it moves trust.
      if (status === 'agreed' && latestTerms) memory.promises = [...(memory.promises ?? []), { to: record.parties.filter(id => id !== party), text: describeTerms(draft, latestTerms),
        thread: threadId, year: st(draft).clock.year, kept: null }].slice(-8);
    }
  });
  const latest = thread.revisions.at(-1)!;
  if (status === 'agreed' && latest.terms) execute(ctx, thread.proposer, latest.terms, threadId);
}

// ---------------------------------------------------------------- executing agreed actions

function owner(world: World, person: string): Owner { return { kind: 'household', id: world.people![person].household }; }
function placePosition(world: World, zoneId: string, index: number): [number, number] {
  const zone = st(world).zones[zoneId];
  const angle = index * 2.399963 + (seedNumber(world.seed + ':place:' + zoneId) % 628) / 100;
  const radius = 1.6 + 1.3 * Math.sqrt(index);
  return [round2(zone.center[0] + Math.cos(angle) * radius), round2(zone.center[1] + Math.sin(angle) * radius)];
}
function ruleText(world: World, terms: ActionTerms) {
  return terms.rule ? describeRule(world, terms.rule) : terms.object;
}
function execute(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const threads = thread ? [thread] : [];
  const links = [...threads];
  const placeId = terms.place;
  const people = terms.people;
  switch (terms.verb) {
    case 'build': case 'repair': case 'repurpose': case 'explore': case 'open_trade': case 'other': {
      const project = 'project:' + ctx.number + ':' + (Object.keys(world.settlementProjects ?? {}).filter(id => id.startsWith('project:' + ctx.number + ':')).length + 1);
      const key = rulingKey(world, terms);
      let place = placeId;
      if (terms.verb === 'build') {
        const zone = terms.zone!;
        const index = Object.values(world.places ?? {}).filter(item => item.zone === zone).length;
        place = 'place:' + ctx.number + ':' + (Object.keys(world.places ?? {}).filter(id => id.startsWith('place:' + ctx.number + ':')).length + 1);
        const archetype = guessArchetype(terms.object) ?? 'workshop';
        const newPlace: Place = {
          id: place, name: terms.object.replace(/^(a|an|the)\s+/i, '').replace(/^./, char => char.toUpperCase()), purpose: terms.object, archetype, zone,
          position: placePosition(world, zone, index), capacity: 0, condition: 0, status: 'planned', exposure: st(world).zones[zone].exposure,
          owners: [...new Map(people.map(id => [world.people![id].household, owner(world, id)])).values()], builders: [...people],
          maintainers: [], access: null, holdings: {}, yield: {}, built: null, project, history: [],
        };
        ctx.journal.emit({ category: 'work', title: 'Planned: ' + newPlace.name, detail: describeTerms(world, terms), person: sponsor, subject: place, links: [place, project, ...threads] }, draft => {
          draft.places![place!] = newPlace;
          line(draft, place!, { kind: 'planned', text: 'Planned by ' + people.map(id => nameOf(draft, id)).join(' and ') + (thread ? ' after a thread' : ' as a solo decision'), threads, project });
        });
        if (terms.rule) setRule(ctx, sponsor, { ...terms, place }, thread, 'set');
      }
      ctx.journal.emit({ category: 'work', title: 'Awaiting a world ruling: ' + terms.object, detail: 'Cache key ' + key, person: sponsor, subject: project, links: [project, ...(place ? [place] : []), ...threads] }, draft => {
        draft.settlementProjects![project] = { id: project, verb: terms.verb, object: terms.object, sponsor, people: [...people], terms, thread, status: 'awaiting_ruling', key,
          ruling: null, rejections: 0, place: place ?? null, remaining: 0, started: null, finished: null, roll: null, outcome: null };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, project, ...(place ? { place } : {}) };
      });
      return;
    }
    case 'abandon': {
      ctx.journal.emit({ category: 'work', title: 'Abandoned: ' + world.places![placeId!].name, detail: describeTerms(world, terms), person: sponsor, subject: placeId!, links: [placeId!, ...links],
        moment: { kind: 'abandon', record: placeId!, people: people.map(id => ({ id, part: 'party' as const })) } }, draft => {
        const target = draft.places![placeId!];
        target.status = 'abandoned';
        target.maintainers = target.maintainers.map(item => item.to === null ? { ...item, to: st(draft).clock.year } : item);
        line(draft, placeId!, { kind: 'abandoned', text: 'Abandoned by decision of ' + people.map(id => nameOf(draft, id)).join(' and '), threads });
      });
      return;
    }
    case 'set_rule': case 'change_rule': setRule(ctx, sponsor, terms, thread, terms.verb === 'set_rule' ? 'set' : 'change'); return;
    case 'form_agreement': case 'amend_agreement': case 'end_agreement': case 'found_custom': {
      const existing = Object.values(world.settlementRules ?? {}).find(rule => rule.kind !== 'access' && rule.end === null && rule.text === terms.object);
      const id = existing?.id ?? 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
      ctx.journal.emit({ category: 'agreement', title: (terms.verb === 'found_custom' ? 'Custom founded: ' : 'Agreement ' + terms.verb.split('_')[0] + 'ed: ') + terms.object, detail: describeTerms(world, terms), person: sponsor, subject: id, links: [id, ...links] }, draft => {
        const prior = draft.settlementRules![id];
        draft.settlementRules![id] = prior ? { ...prior, end: terms.verb === 'end_agreement' ? st(draft).clock.year : prior.end,
          revisions: [...prior.revisions, { ...when(draft), thread, text: terms.object }] } : {
          id, kind: terms.verb === 'found_custom' ? 'custom' : 'agreement', text: terms.object, terms: terms.rule, parties: [...people], places: placeId ? [placeId] : [], zone: terms.zone,
          start: st(draft).clock.year, end: terms.verb === 'end_agreement' ? st(draft).clock.year : null, thread, revisions: [{ ...when(draft), thread, text: terms.object }] };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
      });
      return;
    }
    case 'take_role': case 'hand_over_role': case 'refuse_role': {
      const role = terms.object.trim().toLowerCase();
      if (seatRole(ctx, sponsor, terms, thread)) return;
      const keeper = terms.verb === 'take_role' ? sponsor : terms.verb === 'hand_over_role' ? people.find(id => id !== sponsor) : undefined;
      if (placeId && keeper && /\b(maint\w*|upkeep|keep\w*|care\w*|tend\w*|steward\w*|warden)\b/.test(role)) takeUpkeep(ctx, placeId, keeper, thread);
      ctx.journal.emit({ category: 'agreement', title: nameOf(world, sponsor) + ' · ' + terms.verb.replaceAll('_', ' ') + ': ' + role, detail: describeTerms(world, terms), person: sponsor, links }, draft => {
        const gain = terms.verb === 'take_role' ? [sponsor] : terms.verb === 'hand_over_role' ? people.filter(id => id !== sponsor) : [];
        for (const id of gain) draft.people![id].roles = [...new Set([...draft.people![id].roles, role])];
        if (terms.verb !== 'take_role') draft.people![sponsor].roles = draft.people![sponsor].roles.filter(item => item !== role);
      });
      return;
    }
    case 'teach': {
      const skill = terms.object.trim().toLowerCase().replace(/^(how to|the)\s+/, '').slice(0, 40);
      const level = world.people![sponsor].skills[skill]?.level ?? 0;
      if (!level) { feedback(ctx, sponsor, 'You cannot teach ' + skill + ': you do not hold that skill.', links); return; }
      for (const learner of people.filter(id => id !== sponsor)) {
        ctx.journal.emit({ category: 'work', title: nameOf(world, learner) + ' learned ' + skill + ' from ' + nameOf(world, sponsor), detail: 'Year ' + st(world).clock.year, person: learner, links,
          moment: { kind: 'teaching', record: learner, people: [{ id: sponsor, part: 'speaker' }, { id: learner, part: 'subject' }] } }, draft => {
          const person = draft.people![learner];
          const current = person.skills[skill]?.level ?? 0;
          person.skills[skill] = { level: Math.max(current, level - 1, 1), teacher: sponsor, year: st(draft).clock.year };
          remember(person, 'Learned ' + skill + ' from ' + nameOf(draft, sponsor) + ' in year ' + st(draft).clock.year);
        });
      }
      return;
    }
    case 'move_household': moveHousehold(ctx, sponsor, terms, thread); return;
    case 'claim': {
      if (placeId) { claimPlace(ctx, sponsor, terms, thread); return; }
      const zone = terms.zone!;
      const houses = [...new Set(people.map(id => world.people![id].household))];
      const id = 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
      ctx.journal.emit({ category: 'agreement', title: 'Land claimed: ' + st(world).zones[zone].name, detail: describeTerms(world, terms), person: sponsor, subject: id, links: [id, ...links] }, draft => {
        st(draft).zones[zone].claimedBy = [...new Set([...st(draft).zones[zone].claimedBy, ...houses])];
        draft.settlementRules![id] = { id, kind: 'ownership', text: terms.object, terms: { kind: 'ownership', who: 'named', households: houses, share: 'all' }, parties: [...people],
          places: [], zone, start: st(draft).clock.year, end: null, thread, revisions: [{ ...when(draft), thread, text: terms.object }] };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
      });
      return;
    }
  }
}
function setRule(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null, mode: 'set' | 'change') {
  const world = w(ctx);
  if (terms.rule?.kind === 'succession') {
    const text = describeRule(world, terms.rule);
    ctx.journal.emit({ category: 'agreement', title: 'Succession rule ' + (mode === 'set' ? 'set' : 'changed'), detail: text, person: sponsor, subject: successionRuleId, links: [successionRuleId, ...(thread ? [thread] : [])] }, draft => {
      const prior = draft.settlementRules![successionRuleId];
      draft.settlementRules![successionRuleId] = { ...prior, terms: terms.rule, text, thread, engineDefault: false, parties: [...new Set([...prior.parties, ...terms.people])],
        revisions: [...prior.revisions, { ...when(draft), thread, text }] };
      if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: successionRuleId };
    });
    return;
  }
  const placeId = terms.place!;
  const place = world.places![placeId];
  const prior = place.access ? world.settlementRules?.[place.access] : undefined;
  const id = prior?.id ?? 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
  const text = ruleText(world, terms);
  const threads = thread ? [thread] : [];
  const changed = !!prior;
  ctx.journal.emit({ category: 'agreement', title: (changed ? 'Rule changed at ' : 'Rule set at ') + place.name, detail: text, person: sponsor, subject: id, links: [id, placeId, ...threads] }, draft => {
    const rule: SettlementRule = prior ? { ...draft.settlementRules![id], kind: terms.rule!.kind, terms: terms.rule, text,
      parties: [...new Set([...prior.parties, ...terms.people])], revisions: [...prior.revisions, { ...when(draft), thread, text }] } : {
      id, kind: terms.rule!.kind, text, terms: terms.rule, parties: [...terms.people], places: [placeId], zone: place.zone, start: st(draft).clock.year, end: null, thread,
      revisions: [{ ...when(draft), thread, text }] };
    draft.settlementRules![id] = rule;
    draft.places![placeId].access = id;
    const now = draft.minute;
    const shortage = Object.values(draft.households ?? {}).some(house => house.unmet > 0)
      || draft.places![placeId].history.some(entry => entry.kind === 'denied' && entry.year * seasonsPerYear + entry.season >= now - seasonsPerYear);
    line(draft, placeId, { kind: 'rule', text: (changed || mode === 'change' ? 'Access rule changed' : 'Access rule set') + ': ' + text + (changed && shortage ? ' (after a shortage)' : ''), threads, rule: id });
    if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
  });
}

const movingPeople = (world: World, sponsor: string, terms: ActionTerms) => [sponsor, ...terms.people.filter(id => id !== sponsor && world.people?.[id]?.alive && world.people[id].household === world.people![sponsor].household)];
/** Moving: a household changes zone, people join another household, or someone without a seat starts a household of their own. */
function moveHousehold(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const links = thread ? [thread] : [];
  const from = world.people![sponsor].household;
  const target = terms.rule?.households.find(id => id !== from && world.households?.[id]);
  const movers = movingPeople(world, sponsor, terms);
  if (target) {
    ctx.journal.emit({ category: 'work', title: movers.map(id => nameOf(world, id)).join(' and ') + ' joined ' + householdName(world, target), detail: describeTerms(world, terms), person: sponsor, links,
      moment: { kind: 'arrival', record: sponsor, people: movers.map(id => ({ id, part: 'newcomer' as const })) } }, draft => {
      for (const id of movers) {
        const old = draft.households![draft.people![id].household];
        old.members = old.members.filter(member => member !== id);
        draft.households![target].members = [...draft.households![target].members, id];
        draft.people![id].household = target;
        remember(draft.people![id], 'Joined ' + draft.households![target].name + ' in year ' + st(draft).clock.year);
      }
    });
    householdEmptied(ctx, from);
    return;
  }
  if (world.people![sponsor].seat || movers.length === world.households![from].members.filter(id => world.people![id]?.alive).length) {
    ctx.journal.emit({ category: 'work', title: householdName(world, from) + ' moved', detail: describeTerms(world, terms), person: sponsor, links }, draft => {
      draft.households![from].zone = terms.zone!;
    });
    return;
  }
  const house = uniqueId('h-' + sponsor, new Set(Object.keys(world.households ?? {})));
  ctx.journal.emit({ category: 'work', title: nameOf(world, sponsor) + ' started a household', detail: describeTerms(world, terms), person: sponsor, subject: house, links,
    moment: { kind: 'arrival', record: sponsor, people: movers.map(id => ({ id, part: 'newcomer' as const })) } }, draft => {
    draft.households![house] = { id: house, name: nameOf(draft, sponsor) + '’s household', members: [...movers], stocks: { ...zeros(), food: 2 }, home: null, zone: terms.zone!, unmet: 0, shortSeasons: 0 };
    for (const id of movers) {
      const old = draft.households![draft.people![id].household];
      old.members = old.members.filter(member => member !== id);
      draft.people![id].household = house;
    }
  });
}
/** A household with nobody left: its places have no living owners until residents claim them. */
export function householdEmptied(ctx: Ctx, house: string) {
  const world = w(ctx);
  const record = world.households?.[house];
  if (!record || record.members.some(id => world.people?.[id]?.alive)) return;
  const orphaned = Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned' && ownersHouseholds(place).includes(house) && ownerless(world, place));
  if (!orphaned.length) return;
  ctx.journal.emit({ category: 'world', title: record.name + ' has no one left', detail: orphaned.map(place => place.name).join(', ') + ' now have no living owner.', subject: house, links: orphaned.map(place => place.id) }, draft => {
    for (const place of orphaned) {
      const target = draft.places![place.id];
      target.maintainers = target.maintainers.map(item => item.to === null && item.by.id === house ? { ...item, to: st(draft).clock.year } : item);
      line(draft, place.id, { kind: 'lapsed', text: 'No one is left in ' + record.name + '; the place has no living owner', threads: [] });
      for (const holder of seatHolders(draft)) wake(draft, holder, place.name + ' has no living owner. Residents may claim it (claim with its place id).', place.id, null, 'inheritance');
    }
  });
}
function claimPlace(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const placeId = terms.place!;
  const houses = [...new Set(terms.people.map(id => world.people![id].household))];
  const id = 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
  ctx.journal.emit({ category: 'agreement', title: 'Claimed: ' + world.places![placeId].name, detail: describeTerms(world, terms), person: sponsor, subject: placeId, links: [placeId, id, ...(thread ? [thread] : [])] }, draft => {
    const place = draft.places![placeId];
    place.owners = houses.map(house => ({ kind: 'household' as const, id: house }));
    draft.settlementRules![id] = { id, kind: 'ownership', text: terms.object, terms: { kind: 'ownership', who: 'named', households: houses, share: 'all' }, parties: [...terms.people],
      places: [placeId], zone: place.zone, start: st(draft).clock.year, end: null, thread, revisions: [{ ...when(draft), thread, text: terms.object }] };
    line(draft, placeId, { kind: 'claimed', text: 'Claimed by ' + houses.map(house => householdName(draft, house)).join(' and '), threads: thread ? [thread] : [], rule: id });
    if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
  });
}
/** Taking on the upkeep of a place: the keeper's household maintains it under the agreement that gave the role. */
function takeUpkeep(ctx: Ctx, placeId: string, keeper: string, thread: string | null) {
  const world = w(ctx);
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, keeper) + ' keeps ' + world.places![placeId].name, detail: 'Upkeep responsibility', person: keeper, subject: placeId, links: [placeId, ...(thread ? [thread] : [])] }, draft => {
    const place = draft.places![placeId];
    const year = st(draft).clock.year;
    place.maintainers = [...place.maintainers.map(item => item.to === null ? { ...item, to: year } : item),
      { by: { kind: 'household' as const, id: draft.people![keeper].household }, agreement: thread, from: year, to: null, person: keeper }];
    line(draft, placeId, { kind: 'maintained', text: 'Upkeep taken on by ' + nameOf(draft, keeper), threads: thread ? [thread] : [] });
  });
}
/** Naming an heir, handing a seat over, refusing to be heir, or taking a vacant seat. Returns false for other roles. */
function seatRole(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const role = terms.object.toLowerCase();
  const heirWords = /\b(heir|successor|succession|inherit\w*)\b/.test(role), seatWords = /\bseat\b/.test(role);
  if (!heirWords && !seatWords) return false;
  const named = /seat-[1-4]/.exec(role)?.[0] as SeatId | undefined;
  const own = world.people![sponsor].seat;
  const other = terms.people.find(id => id !== sponsor && world.people?.[id]?.alive);
  if (terms.verb === 'refuse_role') {
    const seats = seatIds.filter(seat => st(world).seats[seat].heir === sponsor);
    if (!seats.length) return false;
    ctx.journal.emit({ category: 'agreement', title: nameOf(world, sponsor) + ' refused to be heir', detail: seats.join(', '), person: sponsor, links: thread ? [thread] : [] }, draft => {
      for (const seat of seats) { st(draft).seats[seat].heir = null; wake(draft, st(draft).seats[seat].holder, nameOf(draft, sponsor) + ' refused to be your heir.', seat, null, 'succession'); }
    });
    return true;
  }
  if (terms.verb === 'hand_over_role' && own && other) {
    if (heirWords) nameHeir(ctx, own, other, thread);
    else succeed(ctx, own, other, 'handed over by ' + nameOf(world, sponsor), thread);
    return true;
  }
  if (terms.verb === 'take_role' && seatWords) {
    const seat = named && !st(world).seats[named].holder ? named : seatIds.find(item => !st(world).seats[item].holder);
    const taker = own ? other : sponsor;
    if (!seat || !taker || world.people![taker].seat) { feedback(ctx, sponsor, 'There is no vacant seat to take (or the person already holds one).', thread ? [thread] : []); return true; }
    succeed(ctx, seat, taker, 'chosen by the residents', thread);
    return true;
  }
  return false;
}
export function nameHeir(ctx: Ctx, seat: SeatId, heir: string, thread: string | null) {
  const world = w(ctx);
  const holder = st(world).seats[seat].holder;
  if (heir === holder || !world.people?.[heir]?.alive) return;
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, heir) + ' named heir to ' + (holder ? nameOf(world, holder) : seat), detail: seat, person: holder ?? undefined, subject: seat, links: [heir, ...(thread ? [thread] : [])] }, draft => {
    st(draft).seats[seat].heir = heir;
    remember(draft.people![heir], 'Named heir to ' + seat + ' in year ' + st(draft).clock.year);
  });
}
/**
 * A seat passes to a new holder. The new holder inherits the outgoing holder's open and parked threads (and with them the
 * open matters), receives the handover words, and is woken to decide for themselves.
 */
export function succeed(ctx: Ctx, seat: SeatId, heir: string, reason: string, thread: string | null) {
  const world = w(ctx);
  const outgoing = st(world).seats[seat].holder;
  const handover = st(world).seats[seat].handover;
  const out = outgoing ? world.people![outgoing] : undefined;
  const handoverThread = outgoing ? 'thread:' + ctx.number + ':h-' + seat : null;
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, heir) + ' holds ' + seat, detail: (out ? 'After ' + out.name + ': ' : '') + reason, person: heir, subject: seat,
    links: [heir, ...(outgoing ? [outgoing] : []), ...(thread ? [thread] : []), ...(handoverThread ? [handoverThread] : [])],
    moment: { kind: 'succession', record: seat, people: [...(outgoing ? [{ id: outgoing, part: 'outgoing' as const }] : []), { id: heir, part: 'heir' as const }] } }, draft => {
    const s = st(draft);
    const year = s.clock.year;
    const record = s.seats[seat];
    record.history = [...record.history.map(item => item.to === null ? { ...item, to: year } : item), { holder: heir, from: year, to: null, reason }];
    record.holder = heir;
    record.heir = null;
    record.handover = null;
    if (outgoing && draft.people![outgoing]) draft.people![outgoing].seat = null;
    const next = draft.people![heir];
    const oldSeat = next.seat;
    if (oldSeat && oldSeat !== seat) s.seats[oldSeat].holder = null;
    next.seat = seat;
    s.demography = { births: 0, deaths: 0, departures: 0, successions: 0, comingOfAge: 0, ...s.demography };
    s.demography.successions++;
    if (out) {
      const matters = out.memory.openMatters;
      next.memory.openMatters = [...new Set([...next.memory.openMatters, ...matters])];
      next.memory.handover = { from: outgoing!, seat, year, message: handover?.message ?? '', promises: [...(handover?.promises ?? []), ...(out.memory.promises ?? []).filter(item => item.kept === null).map(item => item.text)].slice(0, 8),
        openMatters: matters, values: out.values };
      for (const item of Object.values(draft.threads ?? {})) {
        if (!['open', 'parked'].includes(item.status) || !item.parties.includes(outgoing!)) continue;
        item.parties = order(draft, [...new Set(item.parties.map(id => id === outgoing ? heir : id))]);
        item.awaiting = item.awaiting.map(id => id === outgoing ? heir : id).filter((id, index, all) => all.indexOf(id) === index);
        if (item.responses[outgoing!]) { item.responses[heir] = item.responses[outgoing!]; delete item.responses[outgoing!]; }
        if (item.proposer === outgoing) item.proposer = heir;
      }
      if (handoverThread && (handover?.message || matters.length)) {
        draft.threads![handoverThread] = { id: handoverThread, topic: 'Handover of ' + seat, kind: 'talk', tier: 'contested', status: 'agreed', proposer: outgoing!, parties: [outgoing!, heir], awaiting: [],
          responses: { [outgoing!]: 'accept', [heir]: 'accept' }, revisions: [{ n: 1, by: outgoing!, terms: null, ...when(draft) }], rounds: 1, reopenings: { era: eraOf(year), count: 0 }, reopen: [],
          places: [], opened: when(draft), closed: when(draft), charge: 0, recent: [], messageCount: 0, produced: {} };
      }
    }
    wake(draft, heir, 'You now hold ' + seat + (out ? ' after ' + out.name + '. Read their handover; the inherited places, rules and open matters are yours to decide on.' : '.'), seat, null, 'succession', true);
  });
  if (handoverThread && w(ctx).threads?.[handoverThread]) {
    const message = handover?.message || 'No words were left.';
    threadMessage(ctx, handoverThread, outgoing!, 'say', message + (out?.memory.openMatters.length ? ' Open matters: ' + out.memory.openMatters.join(', ') + '.' : ''));
  }
}
function detectConflicts(ctx: Ctx, initiatives: { person: string; terms: ActionTerms }[]) {
  const world = w(ctx);
  const byZone = new Map<string, { person: string; terms: ActionTerms }[]>();
  for (const item of initiatives) {
    if (!item.terms.zone || !['claim', 'build'].includes(item.terms.verb)) continue;
    byZone.set(item.terms.zone, [...(byZone.get(item.terms.zone) ?? []), item]);
  }
  const conflicted = new Set<{ person: string; terms: ActionTerms }>();
  for (const [zoneId, items] of byZone) {
    const houses = new Set(items.map(item => world.people![item.person].household));
    if (houses.size < 2) continue;
    const zone = st(world).zones[zoneId];
    const free = zone.slots - Object.values(world.places ?? {}).filter(place => place.zone === zoneId && place.status !== 'abandoned').length;
    const claims = items.filter(item => item.terms.verb === 'claim');
    const contestedClaims = claims.length >= 2 && new Set(claims.map(item => world.people![item.person].household)).size >= 2;
    if (!contestedClaims && free >= items.filter(item => item.terms.verb === 'build').length) continue;
    const ordered = items.slice().sort((a, b) => order(world, [a.person, b.person])[0] === a.person ? -1 : 1);
    const claimants = order(world, ordered.map(item => item.person));
    for (const item of ordered) { conflicted.add(item); markUseful(ctx, item.person); }
    const first = ordered[0];
    openThread(ctx, first.person, first.terms, claimants.filter(id => id !== first.person), 'claim', 'Competing claims on the ' + zone.name.toLowerCase(),
      'Conflicting claims: ' + ordered.map(item => nameOf(world, item.person) + ' wants to ' + describeTerms(world, item.terms)).join('; ') + '. The claimants must settle it.', claimants);
  }
  return initiatives.filter(item => !conflicted.has(item));
}
function applyInitiative(ctx: Ctx, person: string, raw: ActionTerms) {
  const cleaned = cleanTerms(w(ctx), person, raw);
  if (!cleaned.terms) { feedback(ctx, person, 'Your initiative was not taken up: ' + cleaned.problem); return; }
  const terms = cleaned.terms;
  const parties = affectedParties(w(ctx), person, terms);
  markUseful(ctx, person);
  if (!parties.length) {
    ctx.journal.emit({ category: 'decision', title: 'Solo decision by ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), terms), person }, () => undefined);
    execute(ctx, person, terms, null);
    return;
  }
  openThread(ctx, person, terms, parties, 'action', terms.verb.replaceAll('_', ' ') + ' ' + terms.object, describeTerms(w(ctx), terms));
}

/** Records what the governor deferred (once per thread or wake per season) and a skipped strategic review. */
function recordPacing(ctx: Ctx, governed: ReturnType<typeof governBusiness>) {
  const world = ctx.frozen, minute = world.minute;
  const threads = [...new Set(governed.dropped.filter(item => item.thread && !governed.called.has(item.person)).map(item => item.thread!))]
    .filter(id => world.threads![id].deferredAt !== minute);
  const wakes = [...new Set(governed.dropped.filter(item => item.wake !== undefined && !governed.called.has(item.person)).map(item => item.wake!))]
    .filter(index => st(world).wakes[index].deferredAt !== minute);
  const g = st(world).governor;
  if (!g || (!threads.length && !wakes.length && !governed.reviewSkipped)) return;
  ctx.journal.emit({ category: 'world', title: 'Pacing: turns deferred', detail: [threads.length ? threads.length + ' thread round' + (threads.length > 1 ? 's' : '') + ' deferred to next season' : '',
    wakes.length ? wakes.length + ' wake' + (wakes.length > 1 ? 's' : '') + ' deferred' : '', governed.reviewSkipped ? 'the strategic review moves to the four-year cadence' : ''].filter(Boolean).join('; ') + '.' }, draft => {
    const s = st(draft), gov = s.governor!;
    for (const id of threads) draft.threads![id].deferredAt = minute;
    s.wakes = s.wakes.map((wake, index) => wakes.includes(index) ? { ...wake, deferredAt: minute } : wake);
    s.governor = { ...gov, deferrals: gov.deferrals + threads.length + wakes.length, reviewsSkipped: gov.reviewsSkipped + (governed.reviewSkipped ? 1 : 0),
      rationedSeasons: gov.rationedSeasons + (gov.rationed ? 0 : 1), rationed: true };
    if (governed.reviewSkipped) s.lastReview = s.clock.year;
  });
}
function runRound(ctx: Ctx) {
  const plan = prepareSettlement(ctx.frozen, ctx.number);
  if (plan.kind !== 'round') throw new Error('The scene input is a round but no resident has business.');
  const governed = governBusiness(ctx.frozen);
  const called = new Set(plan.turns.map(turn => turn.person));
  const stale = new Set(staleThreads(ctx.frozen).map(thread => thread.id));
  const auto = new Set(standingAccepts(ctx.frozen).map(item => item.thread));
  // A thread has its round when a party it awaits is called (at most once a season), or when it can settle without a call.
  const presented = new Map<string, Set<string>>();
  for (const thread of Object.values(ctx.frozen.threads ?? {})) {
    if (thread.status !== 'open' || !thread.awaiting.length || !threadDue(ctx.frozen, thread)) continue;
    const parties = thread.awaiting.filter(id => called.has(id));
    if (parties.length || stale.has(thread.id) || auto.has(thread.id)) presented.set(thread.id, new Set(parties));
  }
  const initiatives: { person: string; terms: ActionTerms }[] = [];
  const counters = new Map<string, { person: string; terms: ActionTerms; text: string }>();
  ctx.useful = { thread: new Set(), other: new Set() };
  recordPacing(ctx, governed);
  const consequentialRounds = governed.consequential.filter(id => presented.has(id)).length;
  ctx.journal.emit({ category: 'world', title: 'Conversation round', detail: plan.turns.length + ' residents called from one frozen snapshot: ' + plan.turns.map(turn => nameOf(ctx.frozen, turn.person)).join(', ') + '.' }, draft => {
    const s = st(draft);
    s.counters.rounds++;
    s.roundsThisSeason++;
    if (reviewDue(ctx.frozen)) s.lastReview = s.clock.year;
    s.wakes = s.wakes.filter(item => !called.has(item.person));
    if (s.governor && s.governor.season === draft.minute) s.governor = { ...s.governor, used: s.governor.used + plan.turns.length, consequential: s.governor.consequential + consequentialRounds };
    for (const turn of plan.turns) {
      const person = ctx.frozen.people![turn.person];
      if (person.dying || (!person.seat && comingOfAgeWake(ctx.frozen, turn.person) && exemptLeft(ctx.frozen))) s.exempt = { cap: s.exempt?.cap ?? 0, used: (s.exempt?.used ?? 0) + 1 };
      else if (!person.seat) s.voices = { cap: s.voices?.cap ?? 0, used: (s.voices?.used ?? 0) + 1 };
    }
  });
  for (const item of standingAccepts(ctx.frozen)) {
    ctx.journal.emit({ category: 'agreement', title: nameOf(ctx.frozen, item.person) + ' accepts by standing stance', detail: 'Thrift mode: a routine thread closed on the proposer’s terms without a call.', person: item.person, subject: item.thread, links: [item.thread] }, draft => {
      draft.threads![item.thread].responses[item.person] = 'accept';
      st(draft).counters.autoAccepted = (st(draft).counters.autoAccepted ?? 0) + 1;
    });
  }
  const kindsFor = (person: string) => {
    const kinds = new Set<string>(st(ctx.frozen).wakes.filter(item => item.person === person).map(item => item.kind ?? 'other'));
    if (governed.raw.some(item => item.person === person && item.cls === 'review')) kinds.add('review');
    if ([...presented].some(([, parties]) => parties.has(person))) kinds.add('thread');
    return [...kinds];
  };
  for (const turn of plan.turns) {
    const result = ctx.input.turns[turn.id];
    if (!result?.value) {
      ctx.journal.emit({ category: 'failure', title: 'No decision from ' + nameOf(ctx.frozen, turn.person), detail: result?.error ?? 'The turn has no recorded result.', person: turn.person }, () => undefined);
      continue;
    }
    const record = ctx.frozen.people![turn.person];
    applyTurn(ctx, turn.person, result.value, presented, initiatives, counters, !!record.seat || comingOfAgeWake(ctx.frozen, turn.person));
  }
  const remaining = detectConflicts(ctx, initiatives);
  for (const item of remaining) {
    if (tooSmall(item.terms)) {
      ctx.journal.emit({ category: 'failure', title: 'Too small to matter', detail: describeTerms(w(ctx), item.terms), person: item.person }, draft => { st(draft).counters.tooSmall++; });
      feedback(ctx, item.person, '"' + item.terms.object + '" is too small to matter in five years; try a society-scale version (build, set a rule, form an agreement, teach, claim land).');
      continue;
    }
    applyInitiative(ctx, item.person, item.terms);
  }
  for (const [threadId, counter] of counters) if (!presented.has(threadId)) feedback(ctx, counter.person, 'Thread ' + threadId + ' has had its round this season; your counter is kept as a message and you can raise it again next season.', [threadId]);
  for (const [threadId, parties] of presented) resolveThread(ctx, threadId, parties, counters.get(threadId), ctx.input.budget);
  // Usefulness: a wake counts as useful only if the turn changed state beyond messages (terms, an agreement, an action, a rule).
  for (const turn of plan.turns) {
    const kinds = kindsFor(turn.person);
    const answered = !!ctx.input.turns[turn.id]?.value, useful = ctx.useful;
    const changedFor = (kind: string) => answered && (useful.thread.has(turn.person) || (kind !== 'thread' && useful.other.has(turn.person)));
    ctx.journal.emit({ category: 'world', title: 'Trigger tally', detail: kinds.map(kind => kind + (changedFor(kind) ? ' (changed state)' : ' (no change)')).join(', '), person: turn.person }, draft => {
      const tally = { ...(st(draft).triggers ?? {}) };
      for (const kind of kinds) tally[kind] = { wakes: (tally[kind]?.wakes ?? 0) + 1, changed: (tally[kind]?.changed ?? 0) + (changedFor(kind) ? 1 : 0) };
      st(draft).triggers = tally;
    });
  }
  ctx.useful = undefined;
  // A dying seat holder has had their last turn: now the seat passes on.
  closeOutDying(ctx, called);
}

// ---------------------------------------------------------------- seasons and the world agent

function applyRuling(ctx: Ctx, projectId: string, ruling: WorldRuling, source: 'provider' | 'scripted' | 'template') {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const people = project.people.map(id => world.people![id]).filter(Boolean);
  const place = project.place ? world.places![project.place] : undefined;
  const odds = adjustOdds(ruling, people, project.terms, place);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  if (!ruling.feasible) {
    ctx.journal.emit({ category: 'ruling', title: 'Ruled infeasible: ' + project.object, detail: ruling.reason, person: project.sponsor, subject: projectId, links }, draft => {
      const record = draft.settlementProjects![projectId];
      record.status = 'infeasible';
      record.ruling = { source, ruling, adjusted: odds };
      if (record.place && draft.places![record.place].status === 'planned') {
        draft.places![record.place].status = 'abandoned';
        line(draft, record.place, { kind: 'failed', text: 'Ruled infeasible: ' + ruling.reason, threads: record.thread ? [record.thread] : [], project: projectId });
      }
      for (const id of record.people) wake(draft, id, 'The world ruled "' + record.object + '" infeasible: ' + ruling.reason, projectId, null, 'infeasible');
    });
    return;
  }
  // Pay the cost from the participating households, offered stock first.
  const houses = [...new Set(people.map(person => person.household))];
  const available = (stock: Stock) => houses.reduce((sum, house) => {
    const own = world.households![house].stocks[stock];
    const offer = project.terms.offer;
    const sponsorHouse = world.people![project.sponsor].household;
    return sum + (offer && offer.stock === stock && house === sponsorHouse ? Math.floor(own * shareFraction[offer.share]) : own);
  }, 0);
  const short = ruling.cost.stocks.filter(item => available(item.stock) < item.amount);
  if (short.length) {
    ctx.journal.emit({ category: 'ruling', title: 'Stalled for want of ' + short.map(item => item.stock).join(', '), detail: project.object + ' needs ' + ruling.cost.stocks.map(item => item.amount + ' ' + item.stock).join(', ') + '.', person: project.sponsor, subject: projectId, links }, draft => {
      const record = draft.settlementProjects![projectId];
      record.status = 'stalled';
      record.ruling = { source, ruling, adjusted: odds };
      for (const id of record.people) wake(draft, id, 'Not enough ' + short.map(item => item.stock).join(' and ') + ' for "' + record.object + '".', projectId, null, 'stalled');
    });
    return;
  }
  ctx.journal.emit({ category: 'ruling', title: 'World ruling: ' + project.object, detail: ruling.seasons + ' seasons, ' + (ruling.cost.stocks.map(item => item.amount + ' ' + item.stock).join(', ') || 'no stock') + ', ' + ruling.cost.labor + ' labor; ' +
    odds.success + '% success, ' + odds.partial + '% partial, ' + odds.failure + '% failure (' + source + ')', person: project.sponsor, subject: projectId, links }, draft => {
    const record = draft.settlementProjects![projectId];
    for (const cost of ruling.cost.stocks) {
      let due = cost.amount;
      for (const house of houses) {
        const stock = draft.households![house].stocks;
        const take = Math.min(due, stock[cost.stock]);
        stock[cost.stock] = round2(stock[cost.stock] - take);
        due -= take;
      }
    }
    record.status = 'building';
    record.ruling = { source, ruling, adjusted: odds };
    record.remaining = ruling.seasons;
    record.started = when(draft);
    if (record.place) {
      const target = draft.places![record.place];
      if (target.status === 'planned') { target.status = 'building'; target.archetype = ruling.archetype; }
      line(draft, record.place, { kind: 'planned', text: 'World ruling: ' + ruling.seasons + ' seasons, ' + (ruling.cost.stocks.map(item => item.amount + ' ' + item.stock).join(', ') || 'no stock') +
        '; ' + odds.success + '% success, ' + odds.partial + '% partial, ' + odds.failure + '% failure', threads: record.thread ? [record.thread] : [], project: projectId, odds });
    }
  });
}
function resolveRulings(ctx: Ctx) {
  for (const project of Object.values(w(ctx).settlementProjects ?? {})) {
    if (project.status !== 'awaiting_ruling') continue;
    const template = w(ctx).rulingTemplates?.[project.key];
    if (template) {
      ctx.journal.emit({ category: 'ruling', title: 'Ruling from cached template', detail: project.key, subject: project.id, links: [project.id] }, draft => {
        draft.rulingTemplates![project.key].uses++;
        st(draft).counters.rulingsFromTemplate++;
      });
      applyRuling(ctx, project.id, template.ruling, 'template');
      continue;
    }
    const result = Object.entries(ctx.input.rulings).find(([key]) => key === project.key)?.[1];
    if (!result?.value) {
      if (result) ctx.journal.emit({ category: 'failure', title: 'No ruling for ' + project.object, detail: result.error ?? 'The world agent did not answer.', subject: project.id }, () => undefined);
      continue;
    }
    const problems = validateRuling(w(ctx), result.value);
    if (problems.length) {
      ctx.journal.emit({ category: 'failure', title: 'Ruling rejected by the physical-effects validator', detail: problems.join(' '), subject: project.id, links: [project.id] }, draft => {
        const record = draft.settlementProjects![project.id];
        record.rejections++;
        st(draft).counters.rejectedRulings++;
        if (record.rejections >= 2) {
          record.status = 'stalled';
          wake(draft, record.sponsor, 'The world could not rule on "' + record.object + '". Try a different version.', record.id, null, 'ruling');
        }
      });
      continue;
    }
    const ruling = result.value;
    ctx.journal.emit({ category: 'ruling', title: 'Ruling cached as a template', detail: project.key, subject: project.id, links: [project.id] }, draft => {
      st(draft).counters.rulingsRequested++;
      draft.rulingTemplates![project.key] = { key: project.key, ruling, source: result.source, year: st(draft).clock.year, uses: 0 };
    });
    applyRuling(ctx, project.id, ruling, result.source);
  }
}
function finishProject(ctx: Ctx, projectId: string) {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const { ruling, adjusted } = project.ruling!;
  const value = roll(world.seed, projectId);
  const outcome = project.forced ?? outcomeOf(adjusted, value);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  const scale = outcome === 'success' ? 1 : outcome === 'partial' ? .6 : 0;
  const momentKind = project.verb === 'repair' ? 'repair' as const : outcome === 'failure' && project.verb === 'build' ? 'abandon' as const : 'build' as const;
  ctx.journal.emit({ category: 'work', title: (outcome === 'success' ? 'Completed: ' : outcome === 'partial' ? 'Partly completed: ' : 'Failed: ') + project.object,
    detail: adjusted.success + '% success, rolled ' + outcome + ' (' + value + ')' + (project.forced ? ', fixed by a fork' : ''), person: project.sponsor, subject: projectId, links,
    snapshot: { kind: 'build', year: st(world).clock.year, practice: projectId },
    moment: { kind: momentKind, record: projectId, people: project.people.map(id => ({ id, part: 'builder' as const })) } }, draft => {
    const record = draft.settlementProjects![projectId];
    record.status = outcome === 'success' ? 'succeeded' : outcome === 'partial' ? 'partial' : 'failed';
    record.roll = value;
    record.outcome = outcome;
    record.finished = when(draft);
    const offer = record.terms.offer;
    const sponsorHouse = draft.people![record.sponsor].household;
    if (record.place) {
      const place = draft.places![record.place];
      const threads = record.thread ? [record.thread] : [];
      const odds = adjusted;
      if (outcome === 'failure') {
        if (record.verb === 'build') place.status = 'abandoned';
        line(draft, record.place, { kind: 'failed', text: record.verb + ' failed: ' + odds.success + '% success, rolled failure', threads, project: projectId, odds, rolled: outcome, roll: value });
      } else {
        const factor = offer ? capacityFactor[offer.share] : 1;
        if (record.verb === 'build' || record.verb === 'repurpose') {
          place.capacity = Math.round(ruling.capacity * factor * scale);
          place.condition = outcome === 'success' ? 1 : .6;
          place.archetype = ruling.archetype;
          place.status = record.verb === 'repurpose' ? 'repurposed' : 'in_use';
          if (record.verb === 'repurpose') { place.purpose = record.object; place.status = 'in_use'; }
          place.built ??= st(draft).clock.year;
          if (!place.maintainers.some(item => item.to === null)) {
            const houses = [...new Set(record.people.map(id => draft.people![id].household))];
            const maintainer = houses.includes(sponsorHouse) && houses.length > 1 ? houses.filter(house => house !== sponsorHouse) : houses;
            // The keeper is the builder from the maintaining household: their death lets upkeep lapse until someone takes it on.
            place.maintainers = [...place.maintainers, ...maintainer.slice(0, 1).map(house => ({ by: { kind: 'household' as const, id: house }, agreement: record.thread, from: st(draft).clock.year, to: null,
              person: record.people.find(id => draft.people![id]?.household === house) ?? null }))];
          }
        } else if (record.verb === 'repair') {
          place.condition = clamp(place.condition + (outcome === 'success' ? .6 : .3), 0, 1);
          if (place.status === 'damaged' && place.condition >= .4) place.status = 'in_use';
        }
        for (const effect of ruling.effects) {
          const amount = effectAmount(effect) * scale * (effect.kind === 'capacity' || effect.kind === 'storage' || effect.kind === 'yield' ? factor : 1);
          if (effect.kind === 'capacity') place.capacity = Math.round(amount);
          if (effect.kind === 'condition') place.condition = clamp(place.condition + amount / 100, 0, 1);
          if (effect.kind === 'yield' && effect.stock) place.yield = { ...place.yield, [effect.stock]: round2(amount) };
          if (effect.kind === 'storage' && effect.stock) { place.holdings = { [effect.stock]: place.holdings[effect.stock as Stock] ?? 0, ...place.holdings }; place.capacity = Math.round(amount); }
          if (effect.kind === 'stock' && effect.stock) draft.households![sponsorHouse].stocks[effect.stock as Stock] = round2(draft.households![sponsorHouse].stocks[effect.stock as Stock] + amount);
        }
        if (place.archetype === 'store' && !Object.keys(place.holdings).length) place.holdings = { food: 0 };
        if (place.archetype === 'store' && place.status === 'in_use') for (const house of ownersHouseholds(place)) {
          const record = draft.households![house];
          depositSurplus(draft, record, [place.id], record.members.filter(id => draft.people![id]?.alive).length);
        }
        if (place.archetype === 'field' && !Object.keys(place.yield).length) place.yield = { food: round2(Math.max(1, place.capacity / 2)) };
        const kind = record.verb === 'repair' ? 'repaired' as const : outcome === 'success' ? 'built' as const : 'partial' as const;
        line(draft, record.place, { kind, text: (record.verb === 'repair' ? 'Repaired' : 'Built') + ' by ' + record.people.map(id => draft.people![id].name).join(' and ') + ': ' + odds.success + '% success, rolled ' + outcome, threads, project: projectId, odds, rolled: outcome, roll: value });
      }
    } else if (outcome !== 'failure') {
      for (const effect of ruling.effects) if (effect.kind === 'stock' && effect.stock) {
        draft.households![sponsorHouse].stocks[effect.stock as Stock] = round2(draft.households![sponsorHouse].stocks[effect.stock as Stock] + effectAmount(effect) * scale);
      }
    }
    for (const id of record.people) {
      wake(draft, id, (outcome === 'failure' ? 'Failed: ' : 'Finished: ') + record.object + ' (' + outcome + ').', projectId, null, outcome === 'failure' ? 'failure' : 'completion');
      remember(draft.people![id], record.object + ': ' + outcome + ' in year ' + st(draft).clock.year);
    }
  });
}

function worldTurn(ctx: Ctx, result: CallResult<WorldTurn> | undefined) {
  ctx.journal.emit({ category: 'world', title: 'World turn', detail: result?.value?.note || result?.error || 'The world agent considered hazards and opportunities.' }, draft => {
    st(draft).lastWorldTurn = st(draft).clock.year;
    st(draft).counters.worldTurns++;
  });
  if (!result?.value) return;
  const s = st(w(ctx));
  let allowed = eventsPerTurn(s.settings.hazard);
  for (const event of result.value.events) {
    if (allowed <= 0 || st(w(ctx)).events.used >= st(w(ctx)).events.budget) {
      ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'Over the per-turn or per-run event budget.' }, () => undefined);
      continue;
    }
    if (event.zone && !s.zones[event.zone]) { ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'Unknown zone.' }, () => undefined); continue; }
    allowed--;
    applyEvent(ctx, event);
  }
}
function applyEvent(ctx: Ctx, event: WorldTurn['events'][number]) {
  const world = w(ctx);
  const id = 'event:' + st(world).clock.year + ':' + st(world).clock.season + ':' + (st(world).events.used + 1);
  const hazard = ['flood', 'blight', 'fire', 'drought', 'storm'].includes(event.kind);
  const candidates = Object.values(world.places ?? {}).filter(place => ['in_use', 'damaged', 'building'].includes(place.status) &&
    (event.zone ? place.zone === event.zone || (event.kind === 'flood' && place.exposure >= 2 && world.settlement!.zones[event.zone].exposure >= 2) : true));
  const results = hazard && ['flood', 'storm', 'fire'].includes(event.kind) ? candidates.map(place => {
    const chance = damageChance(event.kind, event.severity, place);
    const value = roll(world.seed, id + ':' + place.id);
    return { place: place.id, chance, roll: value, result: value < chance ? (place.condition < .3 ? 'destroyed' as const : 'damaged' as const) : 'survived' as const };
  }) : [];
  const affectedPeople = new Set<string>();
  const momentKind = event.kind === 'flood' ? 'flood' as const : event.kind === 'newcomers' ? 'arrival' as const : hazard && results.some(item => item.result !== 'survived') ? 'damage' as const : null;
  ctx.journal.emit({ category: 'world', title: event.kind.replace('_', ' ') + (event.zone ? ' on the ' + world.settlement!.zones[event.zone].name.toLowerCase() : ''), detail: event.text, subject: id, links: [id, ...results.map(item => item.place)],
    ...(momentKind ? { moment: { kind: momentKind, record: id } } : {}) }, draft => {
    const s = st(draft);
    s.events.used++;
    for (const item of results) {
      const place = draft.places![item.place];
      const owners = ownersHouseholds(place);
      for (const house of owners) for (const member of draft.households![house]?.members ?? []) affectedPeople.add(member);
      if (item.result === 'survived') {
        line(draft, item.place, { kind: 'survived', text: 'Survived the ' + event.kind + ' (' + item.chance + '% damage chance, rolled ' + item.roll + ')', threads: [], event: id });
        continue;
      }
      place.condition = round2(clamp(place.condition - (item.result === 'destroyed' ? 1 : .2 + .15 * event.severity), 0, 1));
      place.status = item.result === 'destroyed' ? 'abandoned' : 'damaged';
      for (const stock of Object.keys(place.holdings) as Stock[]) place.holdings[stock] = round2((place.holdings[stock] ?? 0) * (item.result === 'destroyed' ? 0 : .5));
      line(draft, item.place, { kind: 'damaged', text: (item.result === 'destroyed' ? 'Destroyed' : 'Damaged') + ' by the ' + event.kind + ' (' + item.chance + '% damage chance, rolled ' + item.roll + ')', threads: [], event: id });
      for (const voice of placeOwnerVoices(draft, place)) wake(draft, voice, place.name + ' was ' + item.result + ' by the ' + event.kind + '.', item.place, id, 'damage');
      // A flooded field takes part of the harvest kept beside it: all of it if the field is destroyed,
      // otherwise a third per point of severity (1 to 3). Split evenly across owner households.
      if (event.kind === 'flood' && place.archetype === 'field') {
        const share = item.result === 'destroyed' ? 1 : clamp(event.severity / 3, 0, 1);
        for (const house of ownersHouseholds(place)) {
          const home = draft.households![house];
          if (home) home.stocks.food = round2(home.stocks.food * (1 - share));
        }
      }
    }
    if (event.kind === 'flood') s.modifiers = [...s.modifiers, { kind: 'flood', zone: event.zone, factor: 0, until: s.counters.seasons + 1, event: id }];
    if (event.kind === 'blight') s.modifiers = [...s.modifiers, { kind: 'blight', zone: event.zone, factor: .3, until: s.counters.seasons + 2, event: id }];
    if (event.kind === 'drought') s.modifiers = [...s.modifiers, { kind: 'drought', zone: event.zone, factor: .5, until: s.counters.seasons + 4, event: id }];
    if (event.kind === 'rich_seam') for (const house of Object.values(draft.households!)) house.stocks.stone += 2 * event.severity;
    if (event.kind === 'trader') for (const house of Object.values(draft.households!)) house.stocks.tools += 1;
    if (event.kind === 'newcomers') {
      const house = 'h-newcomers-' + (Object.keys(draft.households!).length + 1);
      const members: string[] = [];
      for (let index = 0; index < 2 + event.severity; index++) {
        const person = house + '-' + (index + 1);
        draft.people![person] = newPerson(person, 'Newcomer ' + (index + 1), s.clock.year - 20 - index * 5, house, null);
        affectedPeople.add(person);
        members.push(person);
      }
      const zone = event.zone && s.zones[event.zone] ? event.zone : Object.values(s.zones).sort((a, b) => a.exposure - b.exposure || b.slots - a.slots)[0].id;
      draft.households![house] = { id: house, name: 'Newcomer household', members, stocks: { ...zeros(), food: 4 }, home: null, zone, unmet: 0, shortSeasons: 0 };
    }
    draft.settlementEvents![id] = { id, kind: event.kind, zone: event.zone, severity: event.severity, text: event.text, ...when(draft), places: results, people: [] };
  });
  ctx.journal.emit({ category: 'world', title: 'Event effects recorded', detail: results.map(item => item.place + ': ' + item.result).join(', ') || 'No place was exposed.', subject: id }, draft => {
    draft.settlementEvents![id].people = [...affectedPeople];
  });
}
function modifierFor(world: World, kind: string, zone: string) {
  return st(world).modifiers.filter(item => item.kind === kind && (item.zone === null || item.zone === zone) && item.until > st(world).counters.seasons)
    .reduce((factor, item) => factor * item.factor, 1);
}
function depositSurplus(draft: World, house: Household, stores: string[], members: number) {
  for (const id of stores) {
    const place = draft.places![id];
    if (!ownersHouseholds(place).includes(house.id) || !['in_use', 'damaged'].includes(place.status)) continue;
    const surplus = house.stocks.food - keepLimit(members);
    const room = place.capacity - (place.holdings.food ?? 0);
    const moved = round2(Math.max(0, Math.min(surplus, room)));
    if (moved > 0) { place.holdings.food = round2((place.holdings.food ?? 0) + moved); house.stocks.food = round2(house.stocks.food - moved); }
  }
  if (house.stocks.food > keepLimit(members)) house.stocks.food = keepLimit(members);
}
function canAccess(world: World, place: Place, house: string, need: number) {
  if (ownersHouseholds(place).includes(house)) return { allowed: true, limit: Infinity };
  const rule = place.access ? world.settlementRules?.[place.access] : undefined;
  if (!rule?.terms || rule.end !== null) return { allowed: false, limit: 0 };
  const terms = rule.terms;
  const included = terms.who === 'everyone' || (terms.who === 'named' && terms.households.includes(house));
  if (!included) return { allowed: false, limit: 0 };
  return { allowed: true, limit: Math.max(0, Math.floor((place.holdings.food ?? 0) * shareFraction[terms.share] * 100) / 100), need };
}
/** One season of routine life: production, consumption, deposits, withdrawals under the rules, building, wear and upkeep. */
function advanceSeason(ctx: Ctx) {
  const world = w(ctx);
  const { year, season } = st(world).clock;
  const stores = Object.values(world.places ?? {}).filter(place => place.archetype === 'store' && ['in_use', 'damaged'].includes(place.status));
  const denials: { place: string; house: string; amount: number }[] = [];
  const shortages: string[] = [];
  const brokenPromises: { place: string; house: string; thread: string }[] = [];
  const worn: string[] = [];
  ctx.journal.emit({ category: 'world', title: 'Season: ' + seasonName(season) + ' of year ' + year, detail: 'Routine work, harvest, upkeep and withdrawals under the agreed rules.' }, draft => {
    const s = st(draft);
    for (const house of Object.values(draft.households!)) {
      const members = house.members.filter(id => draft.people![id]?.alive).length;
      const floodHome = modifierFor(draft, 'flood', house.zone);
      let food = members * forage[season] * (floodHome === 0 ? .7 : 1) * modifierFor(draft, 'drought', house.zone);
      for (const place of Object.values(draft.places!)) {
        if (place.archetype !== 'field' || !['in_use', 'damaged'].includes(place.status) || !ownersHouseholds(place).includes(house.id)) continue;
        const yieldFood = (place.yield.food ?? 0) * harvest[season] * place.condition * (place.status === 'damaged' ? .3 : 1) *
          modifierFor(draft, 'flood', place.zone) * modifierFor(draft, 'blight', place.zone) * modifierFor(draft, 'drought', place.zone);
        food += yieldFood / ownersHouseholds(place).length;
      }
      house.stocks.food = round2(house.stocks.food + food - members);
      if (season === 3) house.stocks.timber = round2(house.stocks.timber + 1);
      // Food beyond what a household can keep goes into stores it owns, or spoils.
      depositSurplus(draft, house, stores.map(store => store.id), members);
      // Shortage: draw on stores under the agreed rules, first come first served (seat order).
      if (house.stocks.food < 0) {
        for (const store of stores) {
          if (house.stocks.food >= 0) break;
          const place = draft.places![store.id];
          const held = place.holdings.food ?? 0;
          if (held <= 0) continue;
          const need = -house.stocks.food;
          const access = canAccess(draft, place, house.id, need);
          const take = round2(Math.min(need, held, access.limit));
          if (take > 0) { place.holdings.food = round2(held - take); house.stocks.food = round2(house.stocks.food + take); }
          if (need - take > 0.001 && held - take > 0.001) denials.push({ place: place.id, house: house.id, amount: round2(need - take) });
        }
      }
      const wasShort = house.unmet > 0;
      house.unmet = house.stocks.food < 0 ? round2(-house.stocks.food) : 0;
      if (house.unmet > 0) { if (!wasShort) shortages.push(house.id); house.stocks.food = 0; house.shortSeasons = (house.shortSeasons ?? 0) + 1; }
    }
    // Building, wear and upkeep.
    for (const project of Object.values(draft.settlementProjects!)) if (project.status === 'building') project.remaining--;
    for (const place of Object.values(draft.places!)) {
      if (!['in_use', 'damaged'].includes(place.status)) continue;
      const maintainer = place.maintainers.find(item => item.to === null);
      const wear = .01 + .004 * place.exposure;
      let mended = 0;
      if (maintainer && season === 3) {
        const house = draft.households![maintainer.by.id];
        if (house && house.stocks.timber >= 1 && house.members.some(id => draft.people![id]?.alive)) { house.stocks.timber = round2(house.stocks.timber - 1); mended = .08; }
        else if (!place.history.some(item => item.kind === 'lapsed' && item.year === year)) {
          line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + (house?.name ?? 'the maintainer') + ' had no timber to spare', threads: maintainer.agreement ? [maintainer.agreement] : [] });
          if (maintainer.agreement && !ownersHouseholds(place).every(owner => owner === maintainer.by.id)) brokenPromises.push({ place: place.id, house: maintainer.by.id, thread: maintainer.agreement });
        }
      }
      place.condition = round2(clamp(place.condition - wear + mended, 0, 1));
      if (place.condition < .4 && place.status === 'in_use') {
        place.status = 'damaged';
        line(draft, place.id, { kind: 'damaged', text: 'Worn down to ' + Math.round(place.condition * 100) + '% condition', threads: [] });
        worn.push(place.id);
      }
    }
    s.modifiers = s.modifiers.filter(item => item.until > s.counters.seasons + 1);
  });
  for (const project of Object.values(w(ctx).settlementProjects ?? {})) if (project.status === 'building' && project.remaining <= 0) finishProject(ctx, project.id);
  for (const id of worn) ctx.journal.emit({ category: 'world', title: w(ctx).places![id].name + ' is worn down', detail: 'Condition ' + Math.round(w(ctx).places![id].condition * 100) + '%.', subject: id, links: [id],
    moment: { kind: 'damage', record: id } }, draft => {
    for (const voice of placeOwnerVoices(draft, draft.places![id])) wake(draft, voice, draft.places![id].name + ' has worn down to ' + Math.round(draft.places![id].condition * 100) + '% condition.', id, null, 'damage');
  });
  for (const broken of brokenPromises) {
    const place = w(ctx).places![broken.place];
    const keeper = seatHolderOf(w(ctx), broken.house);
    ctx.journal.emit({ category: 'failure', title: 'Broken promise: upkeep of ' + place.name, detail: householdName(w(ctx), broken.house) + ' did not keep up the place as agreed.', subject: broken.place, links: [broken.place, broken.thread] }, draft => {
      for (const voice of placeOwnerVoices(draft, draft.places![broken.place])) {
        wake(draft, voice, householdName(draft, broken.house) + ' broke its promise to keep up ' + place.name + '.', broken.place, broken.thread, 'broken_promise');
        if (keeper && voice !== keeper) draft.people![voice].memory.relationships[keeper] = clamp((draft.people![voice].memory.relationships[keeper] ?? 0) - 1, -5, 5);
      }
      if (keeper) {
        const memory = draft.people![keeper].memory;
        memory.promises = (memory.promises ?? []).map(item => item.thread === broken.thread && item.kept === null ? { ...item, kept: false } : item);
        wake(draft, keeper, 'Your household could not keep up ' + place.name + ' as it promised.', broken.place, broken.thread, 'broken_promise');
      }
    });
  }
  for (const denial of denials) {
    const place = w(ctx).places![denial.place], house = w(ctx).households![denial.house];
    const parked = Object.values(w(ctx).threads ?? {}).filter(thread => thread.status === 'parked' && thread.reopen.some(item => item.kind === 'withdrawal_denied' && item.place === denial.place)).map(thread => thread.id);
    const event = ctx.journal.emit({ category: 'failure', title: 'Withdrawal denied at ' + place.name, detail: house.name + ' needed ' + denial.amount + ' more food than the rule allows.', subject: denial.place, links: [denial.place, ...parked] }, draft => {
      line(draft, denial.place, { kind: 'denied', text: 'Withdrawal denied: ' + house.name + ' was short ' + denial.amount + ' food' + (parked.length ? '; the open matter reopens' : ''), threads: parked });
      wake(draft, seatHolderOf(draft, denial.house), 'Your household was denied ' + denial.amount + ' food at ' + place.name + '.', denial.place, null, 'denied');
      for (const voice of placeOwnerVoices(draft, draft.places![denial.place])) wake(draft, voice, house.name + ' was denied a withdrawal at ' + place.name + '.', denial.place, null, 'denied');
    });
    for (const thread of Object.values(w(ctx).threads ?? {})) {
      if (thread.status === 'parked' && thread.reopen.some(item => item.kind === 'withdrawal_denied' && item.place === denial.place)) reopen(ctx, thread.id, 'A withdrawal was denied at ' + place.name + '.', event.id);
    }
  }
  for (const house of shortages) {
    const event = ctx.journal.emit({ category: 'failure', title: 'Shortage: ' + householdName(w(ctx), house), detail: 'Short ' + w(ctx).households![house].unmet + ' food this season.', subject: house }, draft => {
      wake(draft, seatHolderOf(draft, house), 'Your household went short of food this season.', house, null, 'shortage');
    });
    for (const thread of Object.values(w(ctx).threads ?? {})) {
      if (thread.status === 'parked' && thread.reopen.some(item => item.kind === 'shortage' && item.household === house) && !thread.reopen.some(item => item.kind === 'withdrawal_denied')) reopen(ctx, thread.id, householdName(w(ctx), house) + ' went short.', event.id);
    }
  }
  for (const thread of Object.values(w(ctx).threads ?? {})) {
    if (thread.status !== 'parked') continue;
    const damaged = thread.reopen.find(item => item.kind === 'damage' && w(ctx).places?.[item.place]?.status === 'damaged' &&
      w(ctx).places![item.place].history.at(-1)?.kind === 'damaged' && w(ctx).places![item.place].history.at(-1)?.year === year && w(ctx).places![item.place].history.at(-1)?.season === season);
    if (damaged) reopen(ctx, thread.id, 'A place this matter concerns was damaged.', null);
  }
  ctx.journal.emit({ category: 'world', title: 'Season complete', detail: seasonName(season) + ' of year ' + year + ' ends.' }, draft => {
    const s = st(draft);
    s.counters.seasons++;
    s.roundsThisSeason = 0;
    s.clock = season === 3 ? { year: year + 1, season: 0 } : { year, season: season + 1 };
    draft.minute = s.clock.year * seasonsPerYear + s.clock.season;
  });
  // Births, coming of age, deaths and departures are engine rules, tied to food, housing and care, applied once a year.
  if (season === 3) yearEnd(ctx, year);
}
/** Seasons advance in batches: quiet seasons run on until someone has business or a model call is needed. */
export const maxBatchSeasons = 8;
function needsCall(world: World) {
  return Object.values(world.settlementProjects ?? {}).some(project => project.status === 'awaiting_ruling' && !world.rulingTemplates?.[project.key]);
}
function runSeason(ctx: Ctx) {
  ctx.journal.emit({ category: 'world', title: 'Season batch', detail: 'Routine seasons run without model calls until something needs a decision.' }, draft => {
    st(draft).counters.batches = (st(draft).counters.batches ?? 0) + 1;
  });
  recordPacing(ctx, governBusiness(ctx.frozen));
  const narration = narrationDue(ctx.frozen);
  if (narration) recordNarration(ctx, narration.era, ctx.input.narration);
  if (ctx.frozen.minute >= ctx.frozen.horizon) return;
  resolveRulings(ctx);
  if (worldTurnDue(ctx.frozen)) worldTurn(ctx, ctx.input.worldTurn);
  advanceSeason(ctx);
  for (let batch = 1; batch < maxBatchSeasons; batch++) {
    const world = w(ctx);
    if (world.minute >= world.horizon || worldTurnDue(world) || needsCall(world) || narrationDue(world)) break;
    // Any business (even business the governor would defer) ends the batch, so the next season is paced afresh.
    if (businessItems(world).some(item => callable(world, item.person)) || standingAccepts(world).length || staleThreads(world).length) break;
    resolveRulings(ctx);
    advanceSeason(ctx);
  }
}

/** The era narrator's text, kept only if every cited record exists (it may not invent events). */
function recordNarration(ctx: Ctx, era: number, result: CallResult<Narration> | undefined) {
  const value = result?.value;
  const world = w(ctx);
  const known = (id: string) => [world.places, world.threads, world.settlementRules, world.settlementProjects, world.settlementEvents, world.people, world.households].some(register => register?.[id])
    || (st(world).seats as Record<string, unknown>)[id] !== undefined;
  const missing = value?.cites.filter(id => !known(id)) ?? [];
  ctx.journal.emit({ category: 'world', title: value && !missing.length ? 'Era ' + era + ' narrated: ' + value.title : 'Era ' + era + ' has no narration',
    detail: !value ? result?.error ?? 'No narrator call for this era.' : missing.length ? 'The narration cited unknown records: ' + missing.join(', ') + '.' : value.summary.slice(0, 200) }, draft => {
    // Recorded either way so the era is not asked again.
    st(draft).narrations = { ...(st(draft).narrations ?? {}), [era]: value && !missing.length ? value : { title: '', summary: '', cites: [] } };
  });
}
/** Applies a fork-from-here change at the start of the fork's first scene. */
export function applyFork(ctx: Ctx, change: ForkChange) {
  const world = w(ctx);
  const title = 'Fork change: ' + (change.kind === 'founder' ? nameOf(world, change.person) + '’s traits' : change.kind === 'hazard' ? 'hazard ' + change.hazard
    : change.kind === 'outcome' ? change.project + ' will roll ' + change.outcome : change.thread + ' ' + change.status);
  if (change.kind === 'thread') {
    ctx.journal.emit({ category: 'world', title, detail: 'Changed by the player when forking.', subject: change.thread, links: [change.thread] }, () => undefined);
    const thread = world.threads?.[change.thread];
    if (!thread || !['open', 'parked'].includes(thread.status)) throw new Error('Thread ' + change.thread + ' is not open or parked here.');
    closeThread(ctx, change.thread, change.status);
    return;
  }
  ctx.journal.emit({ category: 'world', title, detail: 'Changed by the player when forking.', subject: change.kind === 'founder' ? change.person : change.kind === 'outcome' ? change.project : undefined }, draft => {
    const s = st(draft);
    if (change.kind === 'hazard') {
      s.settings.hazard = change.hazard;
      s.events.budget = Math.max(s.events.used, eventBudget(change.hazard, s.settings.years));
    } else if (change.kind === 'founder') {
      const person = draft.people?.[change.person];
      if (!person?.alive) throw new Error('No living person ' + change.person + '.');
      if (change.values) person.values = change.values;
      if (change.temperament !== undefined) person.temperament = change.temperament;
      if (change.skills) for (const skill of change.skills) {
        const name = skill.name.toLowerCase();
        if (skill.level === 0) delete person.skills[name];
        else person.skills[name] = { level: skill.level, teacher: person.skills[name]?.teacher ?? null, year: person.skills[name]?.year ?? s.clock.year };
      }
    } else {
      const project = draft.settlementProjects?.[change.project];
      if (!project || !['awaiting_ruling', 'building', 'stalled'].includes(project.status)) throw new Error('Project ' + change.project + ' has no roll left to fix.');
      project.forced = change.outcome;
    }
  });
}
/** The world a fork's first scene is planned from: the parent's state with the change applied. */
export function forkedWorld(previous: World, number: number, change: ForkChange) {
  const ctx: Ctx = { journal: new Journal(previous, number), frozen: previous, number, input: { kind: 'round', turns: {}, rulings: {} } };
  applyFork(ctx, change);
  return ctx.journal.world;
}
export function runSettlement(previous: World, number: number, input: SettlementInput): Scene {
  const journal = new Journal(previous, number);
  const ctx: Ctx = { journal, frozen: previous, number, input };
  if (input.fork) applyFork(ctx, input.fork);
  if (input.budget && input.budget.thrift !== st(journal.world).thrift) {
    journal.emit({ category: 'world', title: input.budget.thrift ? 'Thrift mode on' : 'Thrift mode off', detail: 'Era ' + input.budget.era + ' envelope ' + (input.budget.thrift ? 'is 80% spent.' : 'has room again.') }, draft => { st(draft).thrift = input.budget!.thrift; });
  }
  const governor = nextGovernor(st(journal.world).governor, input.budget, journal.world.minute);
  if (governor && governor !== st(journal.world).governor) {
    journal.emit({ category: 'world', title: 'Pacing allowance: ' + governor.allowance + ' resident call' + (governor.allowance === 1 ? '' : 's') + ' this season',
      detail: governor.exhausted ? 'The era envelope is spent: only contested, succession and crisis turns get calls.' : 'From era ' + input.budget!.era + '’s remaining dollars, plus ' + governor.bank + ' carried from last season.' }, draft => { st(draft).governor = governor; });
  }
  const plan = prepareSettlement(journal.world, number);
  if (input.kind !== plan.kind) throw new Error('Scene ' + number + ' input is a ' + input.kind + ' but the world expects a ' + plan.kind + '.');
  ctx.frozen = journal.world;
  if (input.kind === 'round') runRound(ctx);
  else runSeason(ctx);
  const world = journal.world;
  return { number, minute: world.minute, hash: worldHash(world), events: journal.events, state: world,
    input: { decisions: [], rulings: {}, routines: false, settlement: input } };
}

export type { Wake };
