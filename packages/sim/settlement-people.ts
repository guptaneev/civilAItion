import type { World } from '../contracts/index.ts';
import type { FounderProfile, Person, SeatId } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import { householdEmptied, succeed } from './settlement-actions.ts';
import {
  ageOf, householdName, isAdult, line, nameOf, placeOwnerVoices, remember, seatHolderOf, seatHolders, seatOrder, slug, st, successionRuleId, uniqueId, w, wake,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { adultAge, birthChance, carerMaxAge, causeAges, departure, mortality } from './settlement-laws.ts';
import { callable } from './settlement-threads.ts';

// People and generations. Births, coming of age, deaths and departures are engine rules tied to food,
// housing and care: demography, not social structure. Who inherits a seat, who keeps a place, who teaches
// whom and who joins which household are resident decisions; the only default is the succession world fact
// (rule:succession), which residents may change.

type Tally = 'births' | 'deaths' | 'departures' | 'successions' | 'comingOfAge';
export function tally(world: World, key: Tally) {
  const s = st(world);
  s.demography = { births: 0, deaths: 0, departures: 0, successions: 0, comingOfAge: 0, ...s.demography };
  s.demography[key]++;
}
const chance = (seed: string, key: string) => (seedNumber(seed + ':people:' + key) % 10000) / 10000;
/** P1 and P2 are laws (settlement-laws.ts); re-exported here for existing callers. */
export { birthChance, mortality };

export function newPerson(id: string, name: string, born: number, household: string, seat: SeatId | null, profile?: FounderProfile, generation = 1): Person {
  // HARDCODED P8 -> residents: newborns and newcomers start blank (no values, temperament or skills); Stream B forms them from parents and teachers.
  return {
    id, name, born, household, seat, parents: [], children: [], alive: true, died: null, roles: [], generation,
    values: profile?.values ?? [], temperament: profile?.temperament ?? '',
    skills: Object.fromEntries((profile?.skills ?? []).map(skill => [skill.name.toLowerCase(), { level: skill.level, teacher: null, year: 0 }])),
    memory: { relationships: {}, notes: [], openMatters: [], events: [], feedback: [], inbox: [], stances: {}, promises: [], handover: null },
  };
}

// HARDCODED P3 -> world: 5 free camp places per household, each dwelling counted at 2 to 8 (half when damaged).
/** Room for people: the camp shelter every household starts with (about five), plus the dwellings it owns. */
export function housing(world: World, house: string) {
  const dwellings = Object.values(world.places ?? {}).filter(place => place.archetype === 'dwelling' && ['in_use', 'damaged'].includes(place.status) &&
    place.owners.some(owner => owner.kind === 'household' && owner.id === house));
  return 5 + dwellings.reduce((sum, place) => sum + Math.min(8, Math.max(2, place.capacity)) * (place.status === 'damaged' ? .5 : 1), 0);
}

// HARDCODED P7 -> residents: children are named from 24 syllables (Stream B: parents name them on the birth wake).
const syllables = ['ar', 'be', 'cal', 'da', 'el', 'fen', 'ga', 'hal', 'is', 'jo', 'ka', 'lin', 'ma', 'nor', 'os', 'pe', 'ra', 'sel', 'ta', 'ul', 'ver', 'wen', 'yr', 'zo'];
function childName(world: World, key: string) {
  const a = seedNumber(world.seed + ':name:' + key), b = seedNumber(world.seed + ':name2:' + key);
  const name = syllables[a % syllables.length] + syllables[b % syllables.length] + (a % 3 === 0 ? 'n' : '');
  return name[0].toUpperCase() + name.slice(1);
}
const related = (world: World, a: Person, b: Person) => a.parents.includes(b.id) || b.parents.includes(a.id) || a.parents.some(id => b.parents.includes(id));
// HARDCODED P4 -> residents: couples form automatically from unrelated adults aged 18 to 45 in one household.
/** A pair of unrelated adults of child-bearing age sharing a household. Who lives with whom is the residents' choice. */
function couple(world: World, house: string): [Person, Person] | null {
  const adults = (world.households![house].members.map(id => world.people![id]).filter(person => person?.alive && ageOf(world, person) >= 18 && ageOf(world, person) <= 45))
    .sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  for (let i = 0; i < adults.length; i++) for (let j = i + 1; j < adults.length; j++) if (!related(world, adults[i], adults[j])) return [adults[i], adults[j]];
  return null;
}

/** Who holds a seat next: the living named heir, else the succession rule (by default the oldest adult of the holder's household). */
export function successorFor(world: World, seat: SeatId, outgoing: string | null): { person: string | null; reason: string } {
  const record = st(world).seats[seat];
  const heir = record.heir ? world.people?.[record.heir] : undefined;
  if (heir && isAdult(world, heir) && !heir.seat) return { person: heir.id, reason: 'named heir' };
  const rule = world.settlementRules?.[successionRuleId];
  const who = rule && rule.end === null ? rule.terms?.who ?? 'owners' : 'everyone';
  const households = who === 'owners' ? (outgoing ? [world.people![outgoing].household] : []) : who === 'named' ? rule?.terms?.households ?? [] : [];
  const candidates = households.flatMap(house => world.households?.[house]?.members ?? []).map(id => world.people![id])
    .filter(person => person && person.id !== outgoing && isAdult(world, person) && !person.seat).sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  const reason = rule?.engineDefault ? 'world default: oldest adult of the household' : 'by the settlement’s succession rule (' + rule?.id + ')';
  return { person: candidates[0]?.id ?? null, reason };
}

/** A death (or a departure): roles, upkeep, threads and seats are let go, and the people affected are woken. */
export function die(ctx: Ctx, id: string, cause: string, departure = false) {
  const world = w(ctx);
  const person = world.people![id];
  if (!person?.alive) return;
  const year = st(world).clock.year;
  const kept = Object.values(world.places ?? {}).filter(place => place.maintainers.some(item => item.to === null && item.person === id) && place.status !== 'abandoned');
  ctx.journal.emit({ category: 'world', title: departure ? person.name + ' left the settlement' : person.name + ' died', detail: cause + ', aged ' + ageOf(world, person) + '.', person: id, subject: id,
    links: [id, ...kept.map(place => place.id)], moment: { kind: departure ? 'departure' : 'death', record: id, people: [{ id, part: 'subject' }] } }, draft => {
    const s = st(draft);
    const record = draft.people![id];
    record.alive = false;
    record.dying = false;
    if (departure) record.left = year; else record.died = year;
    tally(draft, departure ? 'departures' : 'deaths');
    s.wakes = s.wakes.filter(item => item.person !== id);
    for (const thread of Object.values(draft.threads ?? {})) if (thread.awaiting.includes(id)) thread.awaiting = thread.awaiting.filter(item => item !== id);
    for (const seat of seatOrder(draft)) if (s.seats[seat].heir === id) {
      s.seats[seat].heir = null;
      wake(draft, s.seats[seat].holder, 'Your named heir ' + record.name + (departure ? ' left' : ' died') + '.', seat, null, 'succession');
    }
    for (const place of kept) {
      const target = draft.places![place.id];
      target.maintainers = target.maintainers.map(item => item.to === null && item.person === id ? { ...item, to: year } : item);
      line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + record.name + ', who kept it, ' + (departure ? 'left' : 'died'), threads: [] });
      for (const voice of placeOwnerVoices(draft, target)) wake(draft, voice, 'Nobody keeps ' + target.name + ' now that ' + record.name + (departure ? ' has gone.' : ' has died.'), place.id, null, 'maintainer_death');
      wake(draft, seatHolderOf(draft, record.household), 'Nobody keeps ' + target.name + ' now that ' + record.name + (departure ? ' has gone.' : ' has died.'), place.id, null, 'maintainer_death');
    }
    if (!record.seat) wake(draft, seatHolderOf(draft, record.household), record.name + (departure ? ' left the settlement (' : ' died (') + cause + ').', id, null, 'death');
  });
  const seat = world.people![id].seat;
  if (seat) {
    const next = successorFor(w(ctx), seat, id);
    if (next.person) succeed(ctx, seat, next.person, next.reason, null);
    else ctx.journal.emit({ category: 'agreement', title: seat + ' is empty', detail: 'No heir or successor under the succession rule. The residents decide who takes it.', subject: seat, links: [id],
      moment: { kind: 'succession', record: seat, people: [{ id, part: 'outgoing' }] } }, draft => {
      const record = st(draft).seats[seat];
      record.history = record.history.map(item => item.to === null ? { ...item, to: year } : item);
      record.holder = null;
      record.heir = null;
      draft.people![id].seat = null;
      for (const holder of seatHolders(draft)) wake(draft, holder, seat + ' is empty after ' + nameOf(draft, id) + '. Agree who takes it (take_role "' + seat + '" naming the person).', seat, null, 'succession');
    });
  }
  householdEmptied(ctx, world.people![id].household);
}

/** A dying seat holder who has had their last turn dies at the end of that round. */
export function closeOutDying(ctx: Ctx, called: Set<string>) {
  for (const person of Object.values(w(ctx).people ?? {})) if (person.alive && person.dying && called.has(person.id)) die(ctx, person.id, causeOf(w(ctx), person));
}
function causeOf(world: World, person: Person) {
  const age = ageOf(world, person), short = world.households?.[person.household]?.shortSeasons ?? 0;
  return short >= causeAges.hungerSeasons ? 'hunger and illness' : age >= causeAges.old ? 'old age' : age < causeAges.child ? 'a childhood illness' : 'illness';
}

/** Once a year: coming of age, deaths, births and departures. */
export function yearEnd(ctx: Ctx, year: number) {
  const seed = w(ctx).seed;
  for (const person of Object.values(w(ctx).people ?? {})) if (person.alive && person.dying) die(ctx, person.id, causeOf(w(ctx), person));
  // Coming of age.
  for (const person of Object.values(w(ctx).people ?? {}).filter(item => item.alive && ageOf(w(ctx), item) === adultAge)) {
    ctx.journal.emit({ category: 'world', title: person.name + ' came of age', detail: householdName(w(ctx), person.household), person: person.id, subject: person.id }, draft => {
      const s = st(draft);
      tally(draft, 'comingOfAge');
      wake(draft, seatHolderOf(draft, person.household), person.name + ' came of age (16) in your household.', person.id, null, 'coming_of_age');
      if (!person.seat && (s.exempt?.used ?? 0) < (s.exempt?.cap ?? 0)) wake(draft, person.id, 'You came of age (16). Decide for yourself what you will do: where to live, what to learn, what to take on.', person.id, null, 'coming_of_age', true);
      remember(draft.people![person.id], 'Came of age in year ' + st(draft).clock.year);
    });
  }
  // Deaths.
  for (const person of Object.values(w(ctx).people ?? {}).filter(item => item.alive).sort((a, b) => a.id.localeCompare(b.id))) {
    const world = w(ctx);
    if (!world.people![person.id].alive) continue;
    const house = world.households![person.household];
    const age = ageOf(world, person);
    const carers = house.members.filter(id => id !== person.id && world.people![id]?.alive && ageOf(world, world.people![id]) >= adultAge && ageOf(world, world.people![id]) < carerMaxAge).length;
    if (chance(seed, 'death:' + person.id + ':' + year) >= mortality(age, house.shortSeasons ?? 0, carers === 0)) continue;
    const s = st(world);
    if (person.seat && (s.exempt?.used ?? 0) < (s.exempt?.cap ?? 0)) {
      ctx.journal.emit({ category: 'world', title: person.name + ' is failing', detail: causeOf(world, person), person: person.id, subject: person.id }, draft => {
        draft.people![person.id].dying = true;
        wake(draft, person.id, 'Your strength is failing; this is your last turn. Hand over: name your heir if you wish and say what the next holder of your seat should know.', person.seat, null, 'succession', true);
      });
    } else die(ctx, person.id, causeOf(world, person));
  }
  // Births: a couple sharing a household, with food and room.
  for (const house of Object.values(w(ctx).households ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    const world = w(ctx);
    const pair = couple(world, house.id);
    if (!pair) continue;
    const living = house.members.filter(id => world.people![id]?.alive).length;
    if (chance(seed, 'birth:' + house.id + ':' + year) >= birthChance(house.shortSeasons ?? 0, living >= housing(world, house.id))) continue;
    const name = childName(world, house.id + ':' + year);
    const id = uniqueId(slug(name), new Set(Object.keys(world.people ?? {})));
    const generation = 1 + Math.max(...pair.map(parent => parent.generation ?? 1));
    ctx.journal.emit({ category: 'world', title: name + ' was born', detail: 'To ' + pair.map(parent => parent.name).join(' and ') + ', ' + house.name + '.', person: id, subject: id, links: [id, ...pair.map(parent => parent.id)],
      moment: { kind: 'birth', record: id, people: [{ id, part: 'subject' }, ...pair.map(parent => ({ id: parent.id, part: 'party' as const }))] } }, draft => {
      const s = st(draft);
      draft.people![id] = { ...newPerson(id, name, year, house.id, null, undefined, generation), parents: pair.map(parent => parent.id) };
      draft.households![house.id].members = [...draft.households![house.id].members, id];
      for (const parent of pair) {
        draft.people![parent.id].children = [...draft.people![parent.id].children, id];
        remember(draft.people![parent.id], name + ' was born in year ' + year);
      }
      tally(draft, 'births');
    });
  }
  // Departures: hunger or crowding drives young adults without a seat away.
  for (const house of Object.values(w(ctx).households ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    const world = w(ctx);
    const living = house.members.filter(id => world.people![id]?.alive);
    const crowded = living.length > housing(world, house.id) + departure.crowdMargin;
    const short = house.shortSeasons ?? 0;
    if (short < departure.hungerSeasons && !crowded) continue;
    for (const id of living) {
      const person = w(ctx).people![id];
      const age = ageOf(w(ctx), person);
      if (person.seat || age < adultAge || age > departure.maxAge) continue;
      if (chance(seed, 'leave:' + id + ':' + year) < (short >= departure.hungerSeasons ? departure.hungerChance : departure.crowdChance)) die(ctx, id, short >= departure.hungerSeasons ? 'hunger' : 'no room at home', true);
    }
  }
  if (Object.values(w(ctx).households ?? {}).some(house => house.shortSeasons && house.members.some(id => w(ctx).people![id]?.alive))) {
    ctx.journal.emit({ category: 'world', title: 'A year with shortage', detail: 'Year ' + year + ': at least one household went short.' }, draft => {
      st(draft).counters.shortYears = (st(draft).counters.shortYears ?? 0) + 1;
    });
  }
  const world = w(ctx);
  const stale = st(world).wakes.some(item => item.kind === 'coming_of_age' && !world.people![item.person]?.seat && !callable(world, item.person));
  if (stale || Object.values(world.households ?? {}).some(house => house.shortSeasons)) ctx.journal.emit({ category: 'world', title: 'Year ' + year + ' tallied', detail: 'Short seasons reset for the new year.' }, draft => {
    for (const house of Object.values(draft.households ?? {})) house.shortSeasons = 0;
    const s = st(draft);
    s.wakes = s.wakes.filter(item => item.kind !== 'coming_of_age' || draft.people![item.person]?.seat || callable(draft, item.person));
  });
}
