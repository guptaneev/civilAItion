import type { World } from '../contracts/index.ts';
import type { ActionTerms, HistoryLine, Person, Place, SettlementInput, Wake } from '../contracts/settlement.ts';
import { Journal } from './journal.ts';
import { adultAge, eraYears, historyCap, seasonNames } from './settlement-laws.ts';

// settlement-v1 shared helpers: lookups over the world, the scene context, and the small writes every module makes
// (history lines, feedback, wakes, memories). Shared by every stream: add helpers freely, but do not change the
// behaviour or signature of an existing one without telling the other streams (they all call these).

export const round2 = (value: number) => Math.round(value * 100) / 100;
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const seasonName = (season: number) => seasonNames[season];
export const eraOf = (year: number) => Math.floor(year / eraYears);
/** The register id of the succession world fact (G3). */
export const successionRuleId = 'rule:succession';

export function slug(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'person';
}
export function uniqueId(base: string, taken: Set<string>) {
  let id = base, index = 2;
  while (taken.has(id) || Object.hasOwn(Object.prototype, id)) id = base + '-' + index++;
  taken.add(id);
  return id;
}

// ---------------------------------------------------------------- lookups

export const st = (world: World) => world.settlement!;
export const when = (world: World) => ({ year: st(world).clock.year, season: st(world).clock.season });
export const living = (world: World) => Object.values(world.people ?? {}).filter(person => person.alive);
/**
 * Seat ids in seat order. Seat ids are open strings (`seat-N` at founding; Stream C may grant more): ordered by their
 * number, then by id. For the four founding seats this is seat-1..seat-4, the order every tie-break used under rules '3'.
 */
export const seatOrder = (world: World) => Object.keys(st(world).seats).sort((a, b) => seatNumber(a) - seatNumber(b) || a.localeCompare(b));
const seatNumber = (id: string) => { const match = /(\d+)$/.exec(id); return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER; };
export const seatHolders = (world: World) => seatOrder(world).map(seat => st(world).seats[seat]?.holder).filter((id): id is string => !!id && !!world.people?.[id]?.alive);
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
  const want = terms.want ? ', asking ' + terms.want.share + ' of the ' + terms.want.stock + ' in return' : '';
  const rule = terms.rule ? ' (' + describeRule(world, terms.rule) + ')' : '';
  return terms.verb.replaceAll('_', ' ') + ' · ' + terms.object + ' · ' + people + where + offer + want + rule;
}
export function describeRule(world: World, rule: NonNullable<ActionTerms['rule']>) {
  const who = rule.who === 'everyone' ? 'every household' : rule.who === 'owners' ? 'the owners' : rule.households.map(id => householdName(world, id)).join(', ') || 'no one';
  if (rule.kind === 'succession') return rule.who === 'owners' ? 'a seat with no living named heir passes to the oldest adult of the holder’s household'
    : rule.who === 'everyone' ? 'a seat with no living named heir stays empty until the other seat holders agree who takes it'
    : 'a seat with no living named heir passes to the oldest adult among ' + who;
  return rule.kind === 'access' ? who + ' may take ' + rule.share + ' of its stock each season'
    : rule.kind === 'sharing' ? who + ' deposit ' + rule.share + ' of their surplus here' : 'held by ' + who;
}
/** A place whose owners have all died or left: residents decide who takes it (claim with the place id). */
export function ownerless(world: World, place: Place | undefined) {
  if (!place || !place.owners.length) return !!place;
  return place.owners.every(item => item.kind === 'person' ? !world.people?.[item.id]?.alive
    : !(world.households?.[item.id]?.members ?? []).some(id => world.people?.[id]?.alive));
}

// ---------------------------------------------------------------- the scene context and shared writes

/**
 * `useful` collects residents whose turn this round changed state beyond messages: in a thread (changed terms, an
 * agreement made) or elsewhere (an action taken, a rule or heir set). Thread wakes count only the thread kind.
 */
export type Ctx = { journal: Journal; frozen: World; number: number; input: SettlementInput; useful?: { thread: Set<string>; other: Set<string> } };
export const markUseful = (ctx: Ctx, person: string, where: 'thread' | 'other' = 'other') => { ctx.useful?.[where].add(person); };
export const w = (ctx: Ctx) => ctx.journal.world;
export function line(draft: World, place: string, entry: Omit<HistoryLine, 'year' | 'season'>) {
  const target = draft.places![place];
  target.history = [...target.history, { ...when(draft), ...entry }].slice(-historyCap);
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

// ---------------------------------------------------------------- trade counterparties (E12)

/** E12: the household a trade is with: the first named person who lives in another household (null: none was named). */
export function tradeCounterparty(world: World, person: string, terms: ActionTerms): string | null {
  const home = world.people?.[person]?.household;
  for (const id of terms.people) {
    const house = world.people?.[id]?.alive ? world.people[id].household : undefined;
    if (house && house !== home && world.households?.[house]?.members.some(member => world.people?.[member]?.alive)) return house;
  }
  return null;
}
/** E12: outsiders a world event brought who are still here to trade (anywhere, or in the zone named). */
export function outsidersHere(world: World, zone: string | null) {
  const s = st(world);
  return (s.economy?.outsiders ?? []).filter(item => item.until > s.counters.seasons && (!item.zone || !zone || item.zone === zone));
}
