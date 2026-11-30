import { versions } from '../contracts/index.ts';
import type { Scene, World } from '../contracts/index.ts';
import { eraYears, reopenLimitPerEra, roundCaps, seasonsPerYear, seatIds, settlementVersions, shareFraction, stocks } from '../contracts/settlement.ts';
import type {
  ActionTerms, BudgetNote, CallResult, FounderProfile, HistoryLine, Household, Owner, Person, Place, ReopenCondition, Reply, ResidentTurn,
  SeatId, SettlementInput, SettlementProject, SettlementRule, SettlementSetup, SettlementState, Stock, Stocks, Thread, Tier, Wake, WorldRuling, WorldTurn, Zone,
} from '../contracts/settlement.ts';
import { digest, seedNumber } from '../scenarios/index.ts';
import { Journal, worldHash } from './journal.ts';
import {
  adjustOdds, capacityFactor, damageChance, effectAmount, eventBudget, eventsPerTurn, guessArchetype, needsRuling, outcomeOf, roll, rulingKey, validateRuling,
} from './settlement-world.ts';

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

export const defaultZones: Zone[] = [
  { id: 'high-ground', name: 'High ground', center: [7, -12], exposure: 0, slots: 4, description: 'Dry ground above the river bend.', claimedBy: [] },
  { id: 'clearing', name: 'Clearing', center: [0, 0], exposure: 1, slots: 6, description: 'Level open ground at the centre of the bend.', claimedBy: [] },
  { id: 'terrace', name: 'Terrace', center: [-8, -9], exposure: 1, slots: 3, description: 'A low step of firm ground below the ridge.', claimedBy: [] },
  { id: 'grove-edge', name: 'Grove edge', center: [16, -3], exposure: 1, slots: 3, description: 'The edge of the timber grove.', claimedBy: [] },
  { id: 'river-meadow', name: 'River meadow', center: [-11, 7], exposure: 3, slots: 4, description: 'Rich, flat soil that the river reaches in a flood.', claimedBy: [] },
  { id: 'riverbank', name: 'Riverbank', center: [12, 10], exposure: 3, slots: 3, description: 'The landing and reed beds beside the water.', claimedBy: [] },
];
const homeZones = ['clearing', 'clearing', 'terrace', 'grove-edge'];

// ---------------------------------------------------------------- setup

function slug(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'person';
}
function uniqueId(base: string, taken: Set<string>) {
  let id = base, index = 2;
  while (taken.has(id) || Object.hasOwn(Object.prototype, id)) id = base + '-' + index++;
  taken.add(id);
  return id;
}
function newPerson(id: string, name: string, born: number, household: string, seat: SeatId | null, profile?: FounderProfile): Person {
  return {
    id, name, born, household, seat, parents: [], children: [], alive: true, died: null, roles: [],
    values: profile?.values ?? [], temperament: profile?.temperament ?? '',
    skills: Object.fromEntries((profile?.skills ?? []).map(skill => [skill.name.toLowerCase(), { level: skill.level, teacher: null, year: 0 }])),
    memory: { relationships: {}, notes: [], openMatters: [], events: [], feedback: [], inbox: [], stances: {} },
  };
}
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
      people[memberId] = newPerson(memberId, member.name, -member.age, household, null);
      members.push(memberId);
    }
    households[household] = { id: household, name: profile.household.name, members, stocks: { ...defaultStocks, ...profile.stocks }, home: null,
      zone: homeZones[seatIds.indexOf(seat)], unmet: 0 };
    seats[seat] = { id: seat, holder: id, history: [{ holder: id, from: 0, to: null, reason: 'founder' }] };
  }
  for (const { profile, id } of founders) {
    for (const relation of profile.relationships) {
      const other = founders.find(founder => founder.seat === relation.seat);
      if (other && other.id !== id) people[id].memory.relationships[other.id] = relation.score;
    }
  }
  const settlement: SettlementState = {
    settings: { years: setup.years, hazard: setup.hazard, voices: setup.voices ?? true, script: setup.script ?? null },
    versions: settlementVersions, modifiers: [],
    clock: { year: 0, season: 0 }, seats, zones: Object.fromEntries(defaultZones.map(zone => [zone.id, structuredClone(zone)])),
    wakes: founders.map(founder => ({ person: founder.id, reason: 'The settlement is founded. Decide what your household will do first.', subject: null, cause: null, kind: 'founding' as const })),
    lastReview: 0, lastWorldTurn: -1, events: { budget: eventBudget(setup.hazard, setup.years), used: 0 }, roundsThisSeason: 0, thrift: false,
    counters: { rounds: 0, seasons: 0, residentTurns: 0, rulingsRequested: 0, rulingsFromTemplate: 0, worldTurns: 0, tooSmall: 0, rejectedRulings: 0 },
  };
  const blank = { food: 0, water: 0, wood: 0, reeds: 0, clay: 0 };
  return {
    engine: 'settlement-v1', settlement, people, households, places: {}, threads: {}, settlementRules: {}, settlementProjects: {}, settlementEvents: {}, rulingTemplates: {},
    seed, variant: 'riverbank', policy: 'selective', rules: [], ruleSet: digest({ settlementVersions, versions }).slice(0, 12), versions, minute: 0,
    horizon: setup.years * seasonsPerYear,
    // Legacy registers stay empty: settlement-v1 never uses the fixed four `Resident` actors.
    sites: {}, paths: [], actors: {} as World['actors'], lots: {}, messages: {}, projects: {}, agreements: {}, receipts: {}, decisions: {}, precedents: {},
    schedule: [], unavailable: [], weather: 'clear', blocked: [], opportunities: [],
    totals: { initial: { ...blank }, consumed: { ...blank }, lost: { ...blank }, built: { ...blank }, unmet: 0, labor: 0, travel: 0 },
  };
}

// ---------------------------------------------------------------- lookups

const st = (world: World) => world.settlement!;
export const when = (world: World) => ({ year: st(world).clock.year, season: st(world).clock.season });
export const living = (world: World) => Object.values(world.people ?? {}).filter(person => person.alive);
export const seatHolders = (world: World) => seatIds.map(seat => st(world).seats[seat]?.holder).filter((id): id is string => !!id && !!world.people?.[id]?.alive);
export function seatHolderOf(world: World, household: string) {
  return seatHolders(world).find(id => world.people![id].household === household) ?? null;
}
/** The decision-making voice for a person: themselves if they hold a seat, otherwise their household's seat holder. */
export function voiceOf(world: World, person: string) {
  const record = world.people?.[person];
  if (!record) return null;
  return record.seat ? person : seatHolderOf(world, record.household);
}
const order = (world: World, ids: Iterable<string>) => {
  const seatsInOrder = seatHolders(world);
  return [...new Set(ids)].sort((a, b) => {
    const ia = seatsInOrder.indexOf(a), ib = seatsInOrder.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
};
export const ownersHouseholds = (place: Place) => place.owners.map(owner => owner.kind === 'household' ? owner.id : owner.id);
function placeOwnerVoices(world: World, place: Place) {
  return place.owners.flatMap(owner => {
    const voice = owner.kind === 'household' ? seatHolderOf(world, owner.id) : voiceOf(world, owner.id);
    return voice ? [voice] : [];
  });
}
const nameOf = (world: World, person: string) => world.people?.[person]?.name ?? person;
const householdName = (world: World, id: string) => world.households?.[id]?.name ?? id;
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
  return rule.kind === 'access' ? who + ' may take ' + rule.share + ' of its stock each season'
    : rule.kind === 'sharing' ? who + ' deposit ' + rule.share + ' of their surplus here' : 'held by ' + who;
}

// ---------------------------------------------------------------- planning a scene

export type TurnRequest = { id: string; person: string; seat: SeatId | null; reasons: string[] };
export type RulingRequest = { id: string; key: string; projects: string[] };
export type SettlementPlan =
  | { kind: 'round'; turns: TurnRequest[]; worldTurn: null; rulings: [] }
  | { kind: 'season'; turns: []; rulings: RulingRequest[]; worldTurn: { id: string } | null };

export function reviewDue(world: World) {
  const s = st(world);
  return s.clock.season === 0 && s.clock.year > 0 && s.clock.year % reviewEvery(s.thrift) === 0 && s.lastReview !== s.clock.year;
}
export function worldTurnDue(world: World) {
  const s = st(world), { year, season } = s.clock;
  return season === 0 && s.lastWorldTurn !== year && (year > 0 && year % 2 === 0 || year % eraYears === 0);
}
/**
 * Thrift mode: a routine thread closes on the proposer's terms with no call when a party's standing
 * stance on that kind of action already agrees.
 */
export function standingAccepts(world: World) {
  if (!st(world).thrift) return [];
  return Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && thread.tier === 'routine').flatMap(thread => {
    const verb = thread.revisions.at(-1)!.terms?.verb;
    return verb ? thread.awaiting.filter(person => world.people?.[person]?.memory.stances[verb] === 'agree').map(person => ({ thread: thread.id, person })) : [];
  });
}
/** Who has business this round: parties awaited by an open thread, woken people, and seats at a strategic review. */
export function pendingBusiness(world: World) {
  const reasons = new Map<string, string[]>();
  const add = (person: string, reason: string) => {
    if (!world.people?.[person]?.alive) return;
    if (!reasons.has(person)) reasons.set(person, []);
    if (!reasons.get(person)!.includes(reason)) reasons.get(person)!.push(reason);
  };
  const auto = new Set(standingAccepts(world).map(item => item.thread + '|' + item.person));
  for (const thread of Object.values(world.threads ?? {})) if (thread.status === 'open') for (const person of thread.awaiting) {
    if (!auto.has(thread.id + '|' + person)) add(person, 'Reply in thread ' + thread.id + ': ' + thread.topic);
  }
  for (const wake of st(world).wakes) add(wake.person, wake.reason);
  if (reviewDue(world)) for (const person of seatHolders(world)) add(person, 'Strategic review for year ' + st(world).clock.year + '.');
  return reasons;
}
export function prepareSettlement(world: World, number: number): SettlementPlan {
  const s = st(world);
  const business = pendingBusiness(world);
  // Only seat holders get turns until extra voices (phase 4); a household's seat answers for its members.
  const turns = order(world, [...business.keys()].filter(person => world.people![person].seat))
    .map(person => ({ id: 's' + number + ':turn:' + person, person, seat: world.people![person].seat, reasons: business.get(person)! }));
  if ((turns.length || standingAccepts(world).length) && s.roundsThisSeason < maxRoundsPerSeason) return { kind: 'round', turns, worldTurn: null, rulings: [] };
  const keys = new Map<string, string[]>();
  for (const project of Object.values(world.settlementProjects ?? {})) {
    if (project.status !== 'awaiting_ruling' || world.rulingTemplates?.[project.key]) continue;
    keys.set(project.key, [...(keys.get(project.key) ?? []), project.id]);
  }
  return { kind: 'season', turns: [], rulings: [...keys].map(([key, projects]) => ({ id: 's' + number + ':ruling:' + digest(key).slice(0, 16), key, projects })),
    worldTurn: worldTurnDue(world) ? { id: 's' + number + ':world-turn' } : null };
}

// ---------------------------------------------------------------- scene execution

type Ctx = { journal: Journal; frozen: World; number: number; input: SettlementInput };
const w = (ctx: Ctx) => ctx.journal.world;
function line(draft: World, place: string, entry: Omit<HistoryLine, 'year' | 'season'>) {
  const target = draft.places![place];
  target.history = [...target.history, { ...when(draft), ...entry }].slice(-60);
}
function feedback(ctx: Ctx, person: string, text: string, links: string[] = []) {
  ctx.journal.emit({ category: 'failure', title: 'Feedback to ' + nameOf(w(ctx), person), detail: text, person, links }, draft => {
    const memory = draft.people![person].memory;
    memory.feedback = [...memory.feedback, { ...when(draft), text }].slice(-6);
  });
}
function wake(draft: World, person: string | null, reason: string, subject: string | null, cause: string | null, kind?: Wake['kind']) {
  if (!person || !draft.people?.[person]?.alive) return;
  const voice = voiceOf(draft, person);
  if (!voice) return;
  const s = st(draft);
  if (s.wakes.some(item => item.person === voice && item.reason === reason)) return;
  s.wakes = [...s.wakes, { person: voice, reason, subject, cause, ...(kind ? { kind } : {}) }];
}
function remember(person: Person, text: string) {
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
  if (['repair', 'abandon', 'repurpose', 'set_rule', 'change_rule'].includes(terms.verb) && !terms.place) return { problem: 'Name the place this ' + terms.verb.replace('_', ' ') + ' concerns.' };
  if (['set_rule', 'change_rule'].includes(terms.verb) && !terms.rule) return { problem: 'Give the rule terms (who may use it and how much: some, most or all).' };
  if (terms.verb === 'build' && !terms.zone) return { problem: 'Name a zone for the build.' };
  if (terms.verb === 'claim' && !terms.zone) return { problem: 'Name the zone being claimed.' };
  if (terms.rule) for (const house of terms.rule.households) if (!world.households?.[house]) return { problem: 'Unknown household ' + house + '.' };
  return { terms: { ...terms, people } };
}
/** People whose consent the action needs, other than the proposer. */
export function affectedParties(world: World, person: string, terms: ActionTerms) {
  const parties = new Set<string>();
  for (const id of terms.people) { const voice = voiceOf(world, id); if (voice) parties.add(voice); }
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (place) for (const voice of placeOwnerVoices(world, place)) parties.add(voice);
  if (terms.rule) for (const house of terms.rule.households) { const voice = seatHolderOf(world, house); if (voice) parties.add(voice); }
  const zone = terms.zone ? st(world).zones[terms.zone] : undefined;
  const home = world.people![person].household;
  if (zone && ['build', 'claim'].includes(terms.verb) && zone.claimedBy.length && !zone.claimedBy.includes(home)) {
    for (const house of zone.claimedBy) { const voice = seatHolderOf(world, house); if (voice) parties.add(voice); }
  }
  parties.delete(voiceOf(world, person) ?? person);
  return order(world, parties);
}
export function initialTier(world: World, person: string, terms: ActionTerms | null, kind: Thread['kind']): Tier {
  if (!terms) return 'routine';
  if (kind === 'claim') return 'consequential';
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (place && place.owners.some(owner => {
    const ownerPerson = owner.kind === 'person' ? world.people?.[owner.id] : undefined;
    return ownerPerson && !ownerPerson.alive;
  }) && ['set_rule', 'change_rule', 'claim', 'take_role', 'hand_over_role'].includes(terms.verb)) return 'contested';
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
function threadMessage(ctx: Ctx, thread: string, from: string, kind: Thread['recent'][number]['kind'], text: string) {
  const draftThread = w(ctx).threads![thread];
  const id = thread + ':m' + (draftThread.messageCount + 1);
  ctx.journal.emit({ category: 'message', title: nameOf(w(ctx), from) + ' · ' + kind, detail: text, person: from, subject: thread, links: [thread] }, draft => {
    const record = draft.threads![thread];
    record.messageCount++;
    record.recent = [...record.recent, { id, from, kind, text, ...when(draft), revision: record.revisions.at(-1)?.n ?? 0 }].slice(-12);
  });
}
function openThread(ctx: Ctx, proposer: string, terms: ActionTerms | null, parties: string[], kind: Thread['kind'], topic: string, text: string, claimants?: string[]) {
  const world = w(ctx);
  const id = 'thread:' + ctx.number + ':' + (Object.keys(world.threads ?? {}).filter(key => key.startsWith('thread:' + ctx.number + ':')).length + 1);
  const places = terms?.place ? [terms.place] : [];
  const tier = initialTier(world, proposer, terms, kind);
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

function applyTurn(ctx: Ctx, person: string, turn: ResidentTurn, presented: Map<string, Set<string>>, initiatives: { person: string; terms: ActionTerms }[], counters: Map<string, { person: string; terms: ActionTerms; text: string }>) {
  const frozen = ctx.frozen;
  ctx.journal.emit({ category: 'decision', title: nameOf(frozen, person) + ' took a turn', detail: [
    turn.replies.length + ' replies', turn.initiative ? 'initiative: ' + describeTerms(frozen, turn.initiative) : 'no initiative',
    turn.messages.length + ' messages'].join(' · '), person }, draft => {
    st(draft).counters.residentTurns++;
    const memory = draft.people![person].memory;
    memory.inbox = [];
    memory.feedback = [];
  });
  for (const reply of turn.replies.slice(0, 8)) applyReply(ctx, person, reply, presented, counters);
  if (turn.initiative) initiatives.push({ person, terms: turn.initiative });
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
    record.awaiting = record.parties.filter(id => draft.people?.[id]?.alive && id !== raisedBy);
    record.responses = raisedBy ? { [raisedBy]: 'accept' } : {};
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
      if (cleaned.terms) ctx.journal.emit({ category: 'agreement', title: 'New terms from ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), cleaned.terms), person, subject: thread.id, links: [thread.id] },
        draft => revise(draft, thread.id, person, cleaned.terms!));
    }
    return;
  }
  threadMessage(ctx, thread.id, person, reply.kind, reply.text || reply.kind);
  if (reply.kind === 'counter') {
    if (!reply.terms) { feedback(ctx, person, 'A counter needs changed terms.', [thread.id]); return; }
    const cleaned = cleanTerms(w(ctx), person, reply.terms);
    if (!cleaned.terms) { feedback(ctx, person, 'The counter was not recorded: ' + cleaned.problem, [thread.id]); return; }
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
  thread.parties = order(draft, [...thread.parties, ...added]);
  thread.places = [...thread.places, ...placeAdded];
  thread.responses = { [by]: 'accept' };
  thread.awaiting = thread.parties.filter(id => id !== by && draft.people?.[id]?.alive);
  thread.tier = maxTier(thread.tier, maxTier('consequential', initialTier(draft, by, terms, thread.kind)));
}
function resolveThread(ctx: Ctx, threadId: string, presentedParties: Set<string>, counter: { person: string; terms: ActionTerms; text: string } | undefined, budget?: BudgetNote) {
  const before = w(ctx).threads![threadId];
  if (before.status !== 'open') return;
  const thrift = !!budget?.thrift;
  let changed = false, termsChanged = false;
  ctx.journal.emit({ category: 'agreement', title: 'Round ' + (before.rounds + 1) + ' of ' + before.topic, detail: presentedParties.size + ' parties had a turn.', subject: threadId, links: [threadId] }, draft => {
    const thread = draft.threads![threadId];
    thread.rounds++;
    thread.charge += presentedParties.size;
    if (counter) {
      revise(draft, threadId, counter.person, counter.terms);
      changed = termsChanged = true;
      return;
    }
    const responses = thread.responses;
    const missing = thread.parties.filter(id => draft.people?.[id]?.alive && !responses[id]);
    changed = [...presentedParties].some(id => responses[id] === 'accept' || responses[id] === 'decline');
    thread.awaiting = missing.filter(id => !presentedParties.has(id));
    const author = thread.revisions.at(-1)!.by;
    if (Object.values(responses).includes('decline') && !presentedParties.has(author) && responses[author] !== 'decline') thread.awaiting = order(draft, [...thread.awaiting, author]);
  });
  const thread = w(ctx).threads![threadId];
  const live = thread.parties.filter(id => w(ctx).people?.[id]?.alive);
  const latest = thread.revisions.at(-1)!;
  if (!counter && live.every(id => thread.responses[id] === 'accept')) return closeThread(ctx, threadId, 'agreed');
  if (!counter && (thread.responses[latest.by] === 'decline' || (thread.tier === 'routine' && Object.values(thread.responses).includes('decline')))) return closeThread(ctx, threadId, 'refused');
  const keepGoing = (thread.tier === 'contested' ? termsChanged : changed) && thread.rounds < roundCap(thread, thrift) && thread.awaiting.length > 0;
  if (!keepGoing) {
    if (thread.kind === 'talk' && !latest.terms) return closeThread(ctx, threadId, Object.values(thread.responses).includes('decline') ? 'parked' : 'agreed');
    return closeThread(ctx, threadId, 'parked');
  }
}
function closeThread(ctx: Ctx, threadId: string, status: 'agreed' | 'refused' | 'parked') {
  const thread = w(ctx).threads![threadId];
  const conditions = status === 'parked' ? reopenConditions(thread, w(ctx)) : [];
  ctx.journal.emit({ category: 'agreement', title: 'Thread ' + status + ': ' + thread.topic,
    detail: status === 'parked' ? 'Left open after ' + thread.rounds + ' rounds. It reopens on: ' + [...new Set(conditions.map(item => item.kind.replace('_', ' ')))].join(', ') + '.' : 'After ' + thread.rounds + ' rounds.',
    subject: threadId, links: [threadId, ...thread.places] }, draft => {
    const record = draft.threads![threadId];
    record.status = status;
    record.awaiting = [];
    record.closed = when(draft);
    record.reopen = conditions;
    for (const party of record.parties) {
      const memory = draft.people?.[party]?.memory;
      if (!memory) continue;
      memory.openMatters = status === 'parked' ? [...new Set([...memory.openMatters, threadId])] : memory.openMatters.filter(id => id !== threadId);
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
      ctx.journal.emit({ category: 'work', title: 'Abandoned: ' + world.places![placeId!].name, detail: describeTerms(world, terms), person: sponsor, subject: placeId!, links: [placeId!, ...links] }, draft => {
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
        ctx.journal.emit({ category: 'work', title: nameOf(world, learner) + ' learned ' + skill + ' from ' + nameOf(world, sponsor), detail: 'Year ' + st(world).clock.year, person: learner, links }, draft => {
          const person = draft.people![learner];
          const current = person.skills[skill]?.level ?? 0;
          person.skills[skill] = { level: Math.max(current, level - 1, 1), teacher: sponsor, year: st(draft).clock.year };
          remember(person, 'Learned ' + skill + ' from ' + nameOf(draft, sponsor) + ' in year ' + st(draft).clock.year);
        });
      }
      return;
    }
    case 'move_household': {
      if (!terms.zone) { feedback(ctx, sponsor, 'Name the zone to move to.', links); return; }
      ctx.journal.emit({ category: 'work', title: householdName(world, world.people![sponsor].household) + ' moved', detail: describeTerms(world, terms), person: sponsor, links }, draft => {
        draft.households![draft.people![sponsor].household].zone = terms.zone!;
      });
      return;
    }
    case 'claim': {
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
    const shortage = Object.values(draft.households ?? {}).some(house => house.unmet > 0);
    line(draft, placeId, { kind: 'rule', text: (changed || mode === 'change' ? 'Access rule changed' : 'Access rule set') + ': ' + text + (changed && shortage ? ' (after a shortage)' : ''), threads, rule: id });
    if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
  });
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
    for (const item of ordered) conflicted.add(item);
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
  if (!parties.length) {
    ctx.journal.emit({ category: 'decision', title: 'Solo decision by ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), terms), person }, () => undefined);
    execute(ctx, person, terms, null);
    return;
  }
  openThread(ctx, person, terms, parties, 'action', terms.verb.replaceAll('_', ' ') + ' ' + terms.object, describeTerms(w(ctx), terms));
}

function runRound(ctx: Ctx) {
  const plan = prepareSettlement(ctx.frozen, ctx.number);
  if (plan.kind !== 'round') throw new Error('The scene input is a round but no resident has business.');
  const presented = new Map<string, Set<string>>();
  for (const thread of Object.values(ctx.frozen.threads ?? {})) if (thread.status === 'open' && thread.awaiting.length) presented.set(thread.id, new Set(thread.awaiting));
  const initiatives: { person: string; terms: ActionTerms }[] = [];
  const counters = new Map<string, { person: string; terms: ActionTerms; text: string }>();
  ctx.journal.emit({ category: 'world', title: 'Conversation round', detail: plan.turns.length + ' residents called from one frozen snapshot: ' + plan.turns.map(turn => nameOf(ctx.frozen, turn.person)).join(', ') + '.' }, draft => {
    const s = st(draft);
    s.counters.rounds++;
    s.roundsThisSeason++;
    if (reviewDue(ctx.frozen)) s.lastReview = s.clock.year;
    const called = new Set(plan.turns.map(turn => turn.person));
    s.wakes = s.wakes.filter(item => !called.has(item.person));
  });
  for (const item of standingAccepts(ctx.frozen)) {
    ctx.journal.emit({ category: 'agreement', title: nameOf(ctx.frozen, item.person) + ' accepts by standing stance', detail: 'Thrift mode: a routine thread closed on the proposer’s terms without a call.', person: item.person, subject: item.thread, links: [item.thread] }, draft => {
      draft.threads![item.thread].responses[item.person] = 'accept';
      st(draft).counters.autoAccepted = (st(draft).counters.autoAccepted ?? 0) + 1;
    });
  }
  const kindsFor = (person: string) => {
    const kinds = new Set<string>(st(ctx.frozen).wakes.filter(item => item.person === person).map(item => item.kind ?? 'other'));
    if (reviewDue(ctx.frozen)) kinds.add('review');
    if (Object.values(ctx.frozen.threads ?? {}).some(thread => thread.status === 'open' && thread.awaiting.includes(person))) kinds.add('thread');
    return [...kinds];
  };
  for (const turn of plan.turns) {
    const result = ctx.input.turns[turn.id];
    const value = result?.value;
    const changed = !!value && (value.initiative !== null || value.messages.length > 0 || value.replies.some(reply => reply.kind !== 'say'));
    const kinds = kindsFor(turn.person);
    ctx.journal.emit({ category: 'world', title: 'Trigger tally', detail: kinds.join(', ') + (changed ? ' (changed state)' : ' (no change)'), person: turn.person }, draft => {
      const tally = { ...(st(draft).triggers ?? {}) };
      for (const kind of kinds) tally[kind] = { wakes: (tally[kind]?.wakes ?? 0) + 1, changed: (tally[kind]?.changed ?? 0) + (changed ? 1 : 0) };
      st(draft).triggers = tally;
    });
    if (!result?.value) {
      ctx.journal.emit({ category: 'failure', title: 'No decision from ' + nameOf(ctx.frozen, turn.person), detail: result?.error ?? 'The turn has no recorded result.', person: turn.person }, () => undefined);
      continue;
    }
    applyTurn(ctx, turn.person, result.value, presented, initiatives, counters);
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
  for (const [threadId, parties] of presented) resolveThread(ctx, threadId, parties, counters.get(threadId), ctx.input.budget);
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
  const outcome = outcomeOf(adjusted, value);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  const scale = outcome === 'success' ? 1 : outcome === 'partial' ? .6 : 0;
  ctx.journal.emit({ category: 'work', title: (outcome === 'success' ? 'Completed: ' : outcome === 'partial' ? 'Partly completed: ' : 'Failed: ') + project.object,
    detail: adjusted.success + '% success, rolled ' + outcome + ' (' + value + ')', person: project.sponsor, subject: projectId, links,
    snapshot: { kind: 'build', year: st(world).clock.year, practice: projectId } }, draft => {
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
            place.maintainers = [...place.maintainers, ...maintainer.slice(0, 1).map(house => ({ by: { kind: 'household' as const, id: house }, agreement: record.thread, from: st(draft).clock.year, to: null }))];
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
  ctx.journal.emit({ category: 'world', title: event.kind.replace('_', ' ') + (event.zone ? ' on the ' + world.settlement!.zones[event.zone].name.toLowerCase() : ''), detail: event.text, subject: id, links: [id, ...results.map(item => item.place)] }, draft => {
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
        members.push(person);
      }
      draft.households![house] = { id: house, name: 'Newcomer household', members, stocks: { ...zeros(), food: 4 }, home: null, zone: 'clearing', unmet: 0 };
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
      if (house.unmet > 0) { if (!wasShort) shortages.push(house.id); house.stocks.food = 0; }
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
        else if (!place.history.some(item => item.kind === 'lapsed' && item.year === year)) line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + (house?.name ?? 'the maintainer') + ' had no timber to spare', threads: [] });
      }
      place.condition = round2(clamp(place.condition - wear + mended, 0, 1));
      if (place.condition < .4 && place.status === 'in_use') {
        place.status = 'damaged';
        line(draft, place.id, { kind: 'damaged', text: 'Worn down to ' + Math.round(place.condition * 100) + '% condition', threads: [] });
      }
    }
    s.modifiers = s.modifiers.filter(item => item.until > s.counters.seasons + 1);
  });
  for (const project of Object.values(w(ctx).settlementProjects ?? {})) if (project.status === 'building' && project.remaining <= 0) finishProject(ctx, project.id);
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
  resolveRulings(ctx);
  if (worldTurnDue(ctx.frozen)) worldTurn(ctx, ctx.input.worldTurn);
  advanceSeason(ctx);
  for (let batch = 1; batch < maxBatchSeasons; batch++) {
    const world = w(ctx);
    if (world.minute >= world.horizon || worldTurnDue(world) || needsCall(world)) break;
    if ([...pendingBusiness(world).keys()].some(person => world.people![person].seat) || standingAccepts(world).length) break;
    resolveRulings(ctx);
    advanceSeason(ctx);
  }
}

export function runSettlement(previous: World, number: number, input: SettlementInput): Scene {
  const journal = new Journal(previous, number);
  const ctx: Ctx = { journal, frozen: previous, number, input };
  if (input.budget && input.budget.thrift !== st(previous).thrift) {
    journal.emit({ category: 'world', title: input.budget.thrift ? 'Thrift mode on' : 'Thrift mode off', detail: 'Era ' + input.budget.era + ' envelope ' + (input.budget.thrift ? 'is 80% spent.' : 'has room again.') }, draft => { st(draft).thrift = input.budget!.thrift; });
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
