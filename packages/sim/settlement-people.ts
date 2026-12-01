import type { World } from '../contracts/index.ts';
import type { FounderProfile, Household, Influence, Person, ResidentEffort, ResidentTurn, SeatId } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import { householdEmptied, moverTakings, succeed } from './settlement-actions.ts';
import {
  ageOf, countFallback, feedback, householdName, isAdult, line, nameOf, order, ownersHouseholds, placeOwnerVoices, remember, round2, seatHolderOf, seatHolders, seatOrder, slug, st, successionRuleId, uniqueId, w, wake,
  constitutionOf, successionDefaultReason,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { adultAge, apprenticeLevel, autoCouple, birthCrowdMargin, lawPartnering, lawPartneringV17, lodging, partnersBeyond, namingWindowYears, birthChance, chanceResolution, memoryCaps, turnCaps, carerMaxAge, causeAges, departure, inheritance, mortality, shortfallWakeSeasons,
  householdSplit, practice, uniqueNames, workerShare } from './settlement-laws.ts';
import { demographyFor, householdShortfalls } from './settlement-needs.ts';
import { hungerFacts, shelterCapacity } from './settlement-economy.ts';
import { agencyOf, callable } from './settlement-threads.ts';
import { loadProfile } from './settlement-profiles.ts';
import { skillNamed, wave7, wave9, wave10, wave12, wave15 } from './settlement-world.ts';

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
const chance = (seed: string, key: string) => (seedNumber(seed + ':people:' + key) % chanceResolution) / chanceResolution;
/** P1 and P2 are laws (settlement-laws.ts); re-exported here for existing callers. */
export { birthChance, mortality };

/**
 * A new person. Founders carry their setup profile (values, temperament, traits, skills). Newborns start blank and form at
 * coming of age from their parents' and teachers' recorded influence (P8, `formPerson`); newcomers are described by the world.
 */
export function newPerson(id: string, name: string, born: number, household: string, seat: SeatId | null, profile?: FounderProfile, generation = 1): Person {
  return {
    id, name, born, household, seat, parents: [], children: [], alive: true, died: null, roles: [], generation,
    values: profile?.values ?? [], temperament: profile?.temperament ?? '',
    ...(profile ? { traits: Object.fromEntries(Object.entries(profile.traits ?? {}).map(([trait, text]) => [trait.toLowerCase(), text])), agency: { formed: 0, formedBy: 'setup' as const } } : {}),
    skills: Object.fromEntries((profile?.skills ?? []).map(skill => [skill.name.toLowerCase(), { level: skill.level, teacher: null, year: 0 }])),
    memory: { relationships: {}, notes: [], openMatters: [], events: [], feedback: [], inbox: [], stances: {}, promises: [], handover: null },
  };
}

/**
 * L4 (wave 2): the reasoning effort a person's calls use. Recorded on the person (`agency.style`) at their first turn;
 * until then drawn by the run seed and their id from the run profile's `residentVariety.efforts`. Runs whose profile
 * has no variety (v3 and earlier, and runs that predate profiles) use low for everyone, as before.
 */
// PLUMBING A14 (Stream B, L4): the effort choices are profile data; the draw is seeded, so replay is exact.
export function residentEffort(world: World, person: string): ResidentEffort {
  const recorded = world.people?.[person]?.agency?.style?.effort;
  if (recorded) return recorded;
  const efforts = varietyOf(world)?.efforts;
  return efforts?.length ? efforts[seedNumber(world.seed + ':style:' + person) % efforts.length] : 'low';
}
/** The run profile's per-person variety, or null (no profile recorded, or a profile without it). */
export function varietyOf(world: World) {
  const ref = world.settlement?.profile;
  return ref ? loadProfile(ref.id, ref.version).residentVariety ?? null : null;
}

/** P3 (world): room for people is the shelter the household's places give (Stream A's codex: kinds that relieve shelter, the founding camp among them). */
export const housing = (world: World, house: string) => shelterCapacity(world, house);

// LAW P7 (fallback): a newborn's provisional name from 24 syllables; parents name the child on the birth wake (`nameChildren`).
const syllables = ['ar', 'be', 'cal', 'da', 'el', 'fen', 'ga', 'hal', 'is', 'jo', 'ka', 'lin', 'ma', 'nor', 'os', 'pe', 'ra', 'sel', 'ta', 'ul', 'ver', 'wen', 'yr', 'zo'];
export function childName(world: World, key: string) {
  const draw = (salt: string) => {
    const a = seedNumber(world.seed + ':name:' + salt), b = seedNumber(world.seed + ':name2:' + salt);
    const name = syllables[a % syllables.length] + syllables[b % syllables.length] + (a % 3 === 0 ? 'n' : '');
    return name[0].toUpperCase() + name.slice(1);
  };
  if (!wave9(world)) return draw(key);
  // LAW P15 (profile v11): the provisional name is redrawn until no living person bears it, then numbered.
  for (let attempt = 0; attempt < uniqueNames.tries; attempt++) { const name = draw(attempt ? key + ':' + attempt : key); if (!nameTaken(world, name)) return name; }
  return uniqueName(world, draw(key), null);
}
/** P15: whether a living person (other than `except`) bears this name (compared without case or surrounding space). */
export const nameTaken = (world: World, name: string, except?: string) =>
  Object.values(world.people ?? {}).some(person => person.alive && person.id !== except && person.name.trim().toLowerCase() === name.trim().toLowerCase());
/** P15 (Law, profile v11): a name no living person bears: as given, else with the family suffix ("of <suffix>"), else the next numeral. */
export function uniqueName(world: World, name: string, suffix: string | null, except?: string) {
  if (!nameTaken(world, name, except)) return name;
  const family = suffix ? name + ' of ' + suffix : null;
  if (family && !nameTaken(world, family, except)) return family;
  const base = family ?? name;
  for (const numeral of uniqueNames.numerals) if (!nameTaken(world, base + ' ' + numeral, except)) return base + ' ' + numeral;
  // LAW P15: past the numerals, the next count (the list starts at II, so it follows from its length plus two).
  let count = uniqueNames.numerals.length + 2;
  while (nameTaken(world, base + ' ' + count, except)) count++;
  return base + ' ' + count;
}
const related = (world: World, a: Person, b: Person) => a.parents.includes(b.id) || b.parents.includes(a.id) || a.parents.some(id => b.parents.includes(id));
const partnerOf = (world: World, person: Person) => { const id = person.agency?.partner; return id && world.people?.[id]?.alive ? world.people[id] : null; };
/** P10 (wave 7): a child present at the founding has no recorded parents; the household that raised them is their kin. */
const foundingChild = (person: Person) => !person.parents.length && (person.generation ?? 1) > 1;
/**
 * Close family: a parent, a child or a sibling (a shared parent). From profile v9 (P10), a child present at the founding
 * also counts as kin of everyone who belonged to the same household at the founding (`origin`).
 */
// LAW P10: founding children are kin of their founding household (they have no recorded parents).
export const kin = (world: World, a: Person, b: Person) => related(world, a, b)
  || wave7(world) && (foundingChild(a) || foundingChild(b)) && !!a.origin && a.origin === b.origin;
/**
 * The couples of a household for births, oldest first. Before profile v9 at most one (P4: a chosen pair, else the Law's
 * auto-couple of unrelated adults sharing the household). From v9 (P10) every recorded partnership whose two partners live
 * in the household and are of child-bearing age; the Law pairs single adults beforehand (`pairSingles`).
 */
export function couples(world: World, house: string): [Person, Person][] {
  if (wave7(world)) {
    const fertile = (person: Person | undefined): person is Person => !!person?.alive && ageOf(world, person) >= autoCouple.minAge && ageOf(world, person) <= autoCouple.maxAge;
    const adults = world.households![house].members.map(id => world.people![id]).filter(fertile).sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
    const out: [Person, Person][] = [];
    for (const person of adults) {
      const partner = partnerOf(world, person);
      // PLUMBING P10: each pair once, by its older partner.
      if (partner && adults.includes(partner) && !out.some(pair => pair.includes(partner))) out.push([person, partner]);
    }
    return out;
  }
  const pair = coupleV8(world, house);
  return pair ? [pair] : [];
}
/**
 * The couple of a household for births before profile v9. Residents' own choice comes first (P4: two people who both asked
 * to make a household together); the Law fallback pairs unrelated adults of child-bearing age who have chosen nobody.
 */
// LAW P4 (fallback): when nobody has chosen, an unrelated pair aged 18 to 45 sharing a household is a couple.
function coupleV8(world: World, house: string): [Person, Person] | null {
  const adults = (world.households![house].members.map(id => world.people![id]).filter(person => person?.alive && ageOf(world, person) >= autoCouple.minAge && ageOf(world, person) <= autoCouple.maxAge))
    .sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  for (const person of adults) { const partner = partnerOf(world, person); if (partner && adults.includes(partner)) return [person, partner]; }
  const free = adults.filter(person => !partnerOf(world, person));
  for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) if (!related(world, free[i], free[j])) return [free[i], free[j]];
  return null;
}

/** Who holds a seat next: the living named heir, else the succession rule (by default the oldest adult of the holder's household). */
export function successorFor(world: World, seat: SeatId, outgoing: string | null): { person: string | null; reason: string } {
  // Stream C (H1): the constitution says how a vacant seat is filled. Only `hereditary` (day 0, row G3) names a successor
  // here; election, appointment and vacancy leave the seat empty for the residents (the `seats` scope, or the office holder).
  const succession = constitutionOf(world).succession;
  if (succession.kind !== 'hereditary') return { person: null, reason: succession.kind + ' under the constitution' + (succession.text ? ': ' + succession.text : '') };
  const record = st(world).seats[seat];
  const heir = record.heir ? world.people?.[record.heir] : undefined;
  if (heir && isAdult(world, heir) && !heir.seat) return { person: heir.id, reason: 'named heir' };
  const rule = world.settlementRules?.[successionRuleId];
  const who = rule && rule.end === null ? rule.terms?.who ?? 'owners' : 'everyone';
  const households = who === 'owners' ? (outgoing ? [world.people![outgoing].household] : []) : who === 'named' ? rule?.terms?.households ?? [] : [];
  const candidates = households.flatMap(house => world.households?.[house]?.members ?? []).map(id => world.people![id])
    .filter(person => person && person.id !== outgoing && isAdult(world, person) && !person.seat).sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  // LAW G3: the engine-default succession rule is the labelled day-0 fallback (counted in `succeed` by this reason).
  const reason = rule?.engineDefault ? successionDefaultReason : 'by the settlement’s succession rule (' + rule?.id + ')';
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
  inheritanceReview(ctx, id, departure);
  if (seat) {
    const next = successorFor(w(ctx), seat, id);
    if (next.person) { succeed(ctx, seat, next.person, next.reason, null); inheritanceWake(ctx, next.person, id, departure); }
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

/**
 * LAW P2: whether a household is crowded for a birth. Before v9 a household at its shelter's capacity (or past it)
 * counted; from v9 (P11) only one where more people live than its standing shelter holds, the same crowding that raises
 * P1's mortality; from v17 (wave 15) only one past its shelter plus P5's margin (`birthCrowdMargin`).
 */
export function crowdedForBirth(world: World, house: string) {
  const living = world.households![house].members.filter(id => world.people![id]?.alive).length;
  // LAW P2/P11 (wave 15, profile v17): crowded for a birth only past the shelter plus P5's margin.
  if (wave15(world)) return living > housing(world, house) + birthCrowdMargin;
  return wave7(world) ? demographyFor(world, house).crowded : demographyFor(world, house).crowded || living >= housing(world, house);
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
      // LAW G2 (wave 10, profile v12): a youth comes of age with a call of their own even once the exempt pool is spent (that
      // call then rides the people line); live v11 study-1 spent its 50 exempt turns on 75 births and later youths got none.
      if (!person.seat && ((s.exempt?.used ?? 0) < (s.exempt?.cap ?? 0) || wave10(draft))) wake(draft, person.id, 'You came of age (16). Decide for yourself what you will do: where to live, what to learn, what to take on.', person.id, null, 'coming_of_age', true);
      remember(draft.people![person.id], 'Came of age in year ' + st(draft).clock.year);
    });
  }
  // P8 (Law fallback): an adult who never formed (no coming-of-age call, or it formed nothing) forms from parents and teachers.
  for (const person of Object.values(w(ctx).people ?? {}).filter(item => item.alive).sort((a, b) => a.id.localeCompare(b.id))) {
    if (needsFormation(w(ctx), person.id) && !st(w(ctx)).wakes.some(item => item.person === person.id && item.kind === 'coming_of_age')) formPerson(ctx, person.id, null);
  }
  // Deaths.
  for (const person of Object.values(w(ctx).people ?? {}).filter(item => item.alive).sort((a, b) => a.id.localeCompare(b.id))) {
    const world = w(ctx);
    if (!world.people![person.id].alive) continue;
    const house = world.households![person.household];
    const age = ageOf(world, person);
    const carers = house.members.filter(id => id !== person.id && world.people![id]?.alive && ageOf(world, world.people![id]) >= adultAge && ageOf(world, world.people![id]) < carerMaxAge).length;
    // P1: the Law base, times Stream A's codex modifiers (crowding, and places that relieve shelter, water or sickness).
    if (chance(seed, 'death:' + person.id + ':' + year) >= mortality(age, house.shortSeasons ?? 0, carers === 0) * demographyFor(world, house.id).mortality) continue;
    const s = st(world);
    if (person.seat && (s.exempt?.used ?? 0) < (s.exempt?.cap ?? 0)) {
      ctx.journal.emit({ category: 'world', title: person.name + ' is failing', detail: causeOf(world, person), person: person.id, subject: person.id }, draft => {
        draft.people![person.id].dying = true;
        wake(draft, person.id, 'Your strength is failing; this is your last turn. Hand over: name your heir if you wish and say what the next holder of your seat should know.', person.seat, null, 'succession', true);
      });
    } else die(ctx, person.id, causeOf(world, person));
  }
  // P7 (fallback tally): children who passed the naming window this year unnamed keep their provisional name.
  const unnamed = Object.values(w(ctx).people ?? {}).filter(person => person.alive && person.parents.length && !person.agency?.namedBy && ageOf(w(ctx), person) === namingWindowYears + 1).map(person => person.id).sort();
  if (unnamed.length) ctx.journal.emit({ category: 'world', title: 'Provisional names kept', detail: unnamed.map(id => nameOf(w(ctx), id)).join(', ') + ' were never named by a parent.', audience: [] }, draft => {
    for (const _ of unnamed) countFallback(draft, 'P7', true);
  });
  // P10 (profile v9): single adults who chose nobody are paired by the Law before births.
  pairSingles(ctx, year);
  // P13 (profile v11): a household far past its shelter for years, that nobody left by their own move, splits along a couple.
  splitCrowded(ctx, year);
  // P14 (profile v11): a year of practice raises a skill once its years at that level are reached.
  practiceYearEnd(ctx, year);
  // Births: a couple sharing a household, with food and room.
  for (const house of Object.values(w(ctx).households ?? {}).sort((a, b) => a.id.localeCompare(b.id))) for (const [index, pair] of couples(w(ctx), house.id).entries()) {
    const world = w(ctx);
    const v9 = wave7(world);
    const crowded = crowdedForBirth(world, house.id);
    // PLUMBING P10: from v9 each couple of a household has its own draw; before, the household's one couple used the household key.
    const key = 'birth:' + house.id + ':' + year + (v9 && index > 0 ? ':' + pair[0].id : '');
    if (chance(seed, key) >= birthChance(world.households![house.id].shortSeasons ?? 0, crowded)) continue;
    const name = childName(world, house.id + ':' + year);
    const id = uniqueId(slug(name), new Set(Object.keys(world.people ?? {})));
    const generation = 1 + Math.max(...pair.map(parent => parent.generation ?? 1));
    // P4: before v9 a pair is chosen when they asked each other; from v9 every pair is a recorded partnership, and the Law's own pairing is the fallback.
    const chosen = partnerOf(world, pair[0])?.id === pair[1].id && (!v9 || pair[0].agency?.partnerBy !== 'law');
    ctx.journal.emit({ category: 'world', title: name + ' was born', detail: 'To ' + pair.map(parent => parent.name).join(' and ') + ', ' + house.name + '.', person: id, subject: id, links: [id, ...pair.map(parent => parent.id)],
      moment: { kind: 'birth', record: id, people: [{ id, part: 'subject' }, ...pair.map(parent => ({ id: parent.id, part: 'party' as const }))] } }, draft => {
      const s = st(draft);
      // P4 (fallback tally): a birth to a couple who chose each other, or to the Law's auto-couple.
      countFallback(draft, 'P4', !chosen);
      draft.people![id] = { ...newPerson(id, name, year, house.id, null, undefined, generation), parents: pair.map(parent => parent.id) };
      draft.households![house.id].members = [...draft.households![house.id].members, id];
      for (const parent of pair) {
        draft.people![parent.id].children = [...draft.people![parent.id].children, id];
        remember(draft.people![parent.id], name + ' was born in year ' + year);
      }
      tally(draft, 'births');
      // P7: the parents name the child. One parent is asked (a seat holder first); the provisional name stays if neither does.
      const asked = order(draft, pair.map(parent => parent.id))[0];
      wake(draft, asked, 'Your child was born (' + id + ', called ' + name + ' for now). You may name the child.', id, null, 'birth', true);
    });
  }
  // Departures: hunger or crowding drives young adults without a seat away.
  for (const house of Object.values(w(ctx).households ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    const world = w(ctx);
    const living = house.members.filter(id => world.people![id]?.alive);
    const crowded = living.length > housing(world, house.id) + departure.crowdMargin;
    const short = house.shortSeasons ?? 0;
    // LAW P5 (profile v14): hunger drives people away only as a last resort: the household holds no food and every hand on food would not feed it.
    const hungry = short >= departure.hungerSeasons && (!wave12(world) || hungerFacts(world, house).landCannotFeed);
    if (!hungry && !crowded) continue;
    for (const id of living) {
      const person = w(ctx).people![id];
      const age = ageOf(w(ctx), person);
      if (person.seat || age < adultAge || age > departure.maxAge) continue;
      const v17 = wave15(w(ctx));
      // LAW P17 (wave 15, profile v17): crowding never parts partners who live in the same household.
      if (v17 && !hungry && partnerOf(w(ctx), person)?.household === person.household) continue;
      // P5: a role, or an initiative this year, ties a person to the place.
      const engaged = person.roles.length > 0 || person.agency?.initiated === year;
      const base = hungry ? departure.hungerChance : departure.crowdChance;
      if (chance(seed, 'leave:' + id + ':' + year) >= base * (engaged ? departure.engagedFactor : 1)) continue;
      // LAW P16 (wave 15, profile v17): room before leaving: crowding moves the person to the household with the most room to spare.
      const host = v17 && !hungry ? roomElsewhere(w(ctx), person.household) : null;
      if (host) lodge(ctx, id, host);
      else die(ctx, id, hungry ? 'hunger' : 'no room at home', true);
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

// ---------------------------------------------------------------- inheritance, households, names and formation (Stream B)

/** Places and rules a person held, in short: what an heir reviews. */
function holdings(world: World, id: string) {
  const person = world.people![id];
  const places = Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned' && (place.builders.includes(id)
    || place.maintainers.some(item => item.person === id) || place.owners.some(owner => owner.id === id || owner.id === person.household)));
  const rules = Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null && rule.parties.includes(id));
  return { places, rules };
}
/** Wakes one heir for their inheritance review (G2: in their first year as heir). */
function inheritanceWake(ctx: Ctx, heir: string, from: string, departure: boolean) {
  const world = w(ctx);
  if (!world.people?.[heir]?.alive) return;
  const { places, rules } = holdings(world, from);
  const held = [places.length ? places.length + ' place' + (places.length > 1 ? 's' : '') : '', rules.length ? rules.length + ' rule' + (rules.length > 1 ? 's' : '') : ''].filter(Boolean).join(' and ');
  ctx.journal.emit({ category: 'world', title: 'Inheritance review for ' + nameOf(world, heir), detail: 'After ' + nameOf(world, from) + (departure ? ' left' : ' died') + (held ? ': ' + held + '.' : '.'), person: heir, subject: heir, links: [from, ...places.map(place => place.id)] }, draft => {
    wake(draft, heir, 'Inheritance review: ' + nameOf(draft, from) + (departure ? ' has left' : ' has died') + '. What they held' + (held ? ' (' + held + ')' : '') + ' is yours and your household’s to decide on.', from, null, 'inheritance', true);
  });
}
/** The adult children in the household inherit; each gets a review in their first year (the seat's successor is woken separately). */
function inheritanceReview(ctx: Ctx, id: string, departure: boolean) {
  const world = w(ctx);
  const person = world.people![id];
  const heirs = person.children.filter(child => isAdult(world, world.people?.[child]) && world.people![child].household === person.household);
  for (const heir of order(world, heirs)) inheritanceWake(ctx, heir, id, departure);
}

/**
 * P4: making a household together is the residents' choice. A person asks; when the other has asked them too, they become
 * partners, and if they live apart one moves in with the other (a seat holder keeps their household; otherwise the one
 * who asked second moves to the first).
 */
export function askPartner(ctx: Ctx, person: string, ask: NonNullable<ResidentTurn['partner']>) {
  const world = w(ctx);
  const me = world.people![person], other = world.people?.[ask.with];
  if (!other?.alive || other.id === person || !isAdult(world, other)) { feedback(ctx, person, 'There is no living adult ' + ask.with + ' to make a household with.'); return; }
  if (kin(world, me, other)) { feedback(ctx, person, nameOf(world, other.id) + ' is close family.'); return; }
  if (partnerOf(world, me) || partnerOf(world, other)) { feedback(ctx, person, (partnerOf(world, me) ? 'You already have' : nameOf(world, other.id) + ' already has') + ' a partner.'); return; }
  if (other.agency?.asked !== person) {
    ctx.journal.emit({ category: 'message', title: me.name + ' asks ' + other.name + ' to make a household together', detail: ask.text || 'No words.', person, subject: other.id, links: [other.id] }, draft => {
      draft.people![person].agency = { ...draft.people![person].agency, asked: other.id };
      wake(draft, other.id, me.name + ' (' + person + ') asks you to make a household together' + (ask.text ? ': ' + ask.text : '.'), person, null, 'partner', true);
    });
    return;
  }
  const mover = me.household === other.household ? null : me.seat && other.seat ? null : me.seat ? other : other.seat ? me : me;
  const host = mover ? (mover.id === me.id ? other : me) : null;
  const from = mover?.household ?? null;
  ctx.journal.emit({ category: 'agreement', title: me.name + ' and ' + other.name + ' make a household together', detail: mover ? mover.name + ' moves into ' + householdName(world, host!.household) + '.' : 'They stay where they live.',
    person, subject: other.id, links: [person, other.id], moment: { kind: 'gathering', record: other.id, people: [{ id: person, part: 'party' }, { id: other.id, part: 'party' }] } }, draft => {
    const v9 = wave7(draft);
    for (const [a, b] of [[person, other.id], [other.id, person]]) draft.people![a].agency = { ...draft.people![a].agency, partner: b, asked: null, ...(v9 ? { partnerBy: 'asked' as const } : {}) };
    // P10 (fallback tally, profile v9): a pair who chose each other; the Law did not pair them.
    if (v9) countFallback(draft, 'P10', false);
    remember(draft.people![person], 'Made a household with ' + other.name + ' in year ' + st(draft).clock.year);
    remember(draft.people![other.id], 'Made a household with ' + me.name + ' in year ' + st(draft).clock.year);
    agencyOf(draft).households++;
    if (mover && host) {
      draft.households![mover.household].members = draft.households![mover.household].members.filter(id => id !== mover.id);
      draft.households![host.household].members = [...draft.households![host.household].members, mover.id];
      draft.people![mover.id].household = host.household;
    }
  });
  if (from) householdEmptied(ctx, from);
}

/**
 * P10 (Law fallback, profile v9 on): once a year, before births, single adults who have chosen nobody pair (see
 * `lawPartnering`). Residents' own asks come first: someone who has asked, or been asked by, a living single adult is left
 * to answer. One partner joins the other's household (a seat holder keeps theirs; else the one from the fuller household,
 * the younger on a tie); two seat holders are never paired.
 */
export function pairSingles(ctx: Ctx, year: number) {
  const world = w(ctx);
  if (!wave7(world)) return;
  const people = Object.values(world.people ?? {});
  const pending = (person: Person) => {
    const asked = person.agency?.asked ? world.people?.[person.agency.asked] : undefined;
    return !!asked?.alive && !partnerOf(world, asked) || people.some(other => other.alive && other.agency?.asked === person.id && !partnerOf(world, other));
  };
  // LAW P10: single adults who have been adults unpartnered for `singleYears`, below the child-bearing limit, with no ask of their own pending.
  // LAW P10 (wave 15, profile v17): a shorter wait (`lawPartneringV17`).
  const wait = wave15(world) ? lawPartneringV17.singleYears : lawPartnering.singleYears;
  const pool = people.filter(person => person.alive && !partnerOf(world, person) && ageOf(world, person) >= autoCouple.minAge + wait
    && ageOf(world, person) <= autoCouple.maxAge && !pending(person)).sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  const taken = new Set<string>();
  const match = (a: Person, other: Person) => other.id !== a.id && !taken.has(other.id) && !kin(world, a, other) && Math.abs(a.born - other.born) <= lawPartnering.maxGap && !(a.seat && other.seat);
  // LAW P10: within one household, unrelated adults who chose nobody are a couple at once (the P4 auto-couple, made explicit); no wait and no draw.
  const home = people.filter(person => person.alive && !partnerOf(world, person) && ageOf(world, person) >= autoCouple.minAge && ageOf(world, person) <= autoCouple.maxAge && !pending(person))
    .sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  const pairs: [Person, Person][] = [];
  for (const a of home) {
    if (taken.has(a.id)) continue;
    const b = home.find(other => other.household === a.household && match(a, other));
    if (b) { taken.add(a.id); taken.add(b.id); pairs.push([a, b]); }
  }
  for (const a of pool) {
    if (taken.has(a.id) || chance(world.seed, 'pair:' + a.id + ':' + year) >= lawPartnering.yearlyChance) continue;
    // LAW P10: not close family, at most `maxGap` years apart, not two seat holders; the nearest in age, then the most trusted, then by id.
    const b = pool.filter(other => match(a, other))
      .sort((x, y) => Math.abs(x.born - a.born) - Math.abs(y.born - a.born) || (a.memory.relationships[y.id] ?? 0) - (a.memory.relationships[x.id] ?? 0) || x.id.localeCompare(y.id))[0];
    if (b) { taken.add(a.id); taken.add(b.id); pairs.push([a, b]); }
  }
  for (const [a, b] of pairs) {
    const room = (person: Person) => housing(w(ctx), person.household) - w(ctx).households![person.household].members.filter(id => w(ctx).people![id]?.alive).length;
    // LAW P10: who moves: nobody within one household; a seat holder keeps theirs; else into the household with more room to spare (shelter less people), the younger moving on a tie.
    const mover = a.household === b.household ? null : a.seat ? b : b.seat ? a : room(a) !== room(b) ? (room(a) > room(b) ? b : a) : (a.born > b.born || a.born === b.born && a.id > b.id ? a : b);
    const host = mover ? (mover.id === a.id ? b : a) : null;
    const from = mover?.household ?? null;
    ctx.journal.emit({ category: 'world', title: a.name + ' and ' + b.name + ' make a household together', detail: 'Neither had chosen a partner; the settlement’s custom pairs single adults (Law fallback).' + (mover ? ' ' + mover.name + ' moves into ' + householdName(w(ctx), host!.household) + '.' : ''),
      person: a.id, subject: b.id, links: [a.id, b.id], moment: { kind: 'gathering', record: b.id, people: [{ id: a.id, part: 'party' }, { id: b.id, part: 'party' }] } }, draft => {
      for (const [one, other] of [[a.id, b.id], [b.id, a.id]]) draft.people![one].agency = { ...draft.people![one].agency, partner: other, asked: null, partnerBy: 'law' };
      remember(draft.people![a.id], 'Made a household with ' + b.name + ' in year ' + year);
      remember(draft.people![b.id], 'Made a household with ' + a.name + ' in year ' + year);
      countFallback(draft, 'P10', true);
      if (mover && host) {
        draft.households![mover.household].members = draft.households![mover.household].members.filter(id => id !== mover.id);
        draft.households![host.household].members = [...draft.households![host.household].members, mover.id];
        draft.people![mover.id].household = host.household;
      }
    });
    if (from) householdEmptied(ctx, from);
  }
  if (wave15(w(ctx))) partnerFromBeyond(ctx, year);
}

/** P18 (Law fallback, wave 15, profile v17): a single adult with no possible partner here may be joined by one from beyond the settlement (`partnersBeyond`). */
function partnerFromBeyond(ctx: Ctx, year: number) {
  const world = w(ctx);
  const people = Object.values(world.people ?? {});
  const fertile = (person: Person) => person.alive && ageOf(world, person) >= autoCouple.minAge && ageOf(world, person) <= autoCouple.maxAge;
  const single = (person: Person) => fertile(person) && !partnerOf(world, person);
  const pending = (person: Person) => !!person.agency?.asked && !!world.people?.[person.agency.asked]?.alive || people.some(other => other.alive && other.agency?.asked === person.id);
  // LAW P18: waited `waitYears` as an adult of child-bearing age, no ask pending, and nobody here they could pair with (P10's terms).
  const waiting = people.filter(person => single(person) && ageOf(world, person) >= autoCouple.minAge + partnersBeyond.waitYears && !pending(person)
    && !people.some(other => other.id !== person.id && single(other) && !kin(world, person, other) && Math.abs(other.born - person.born) <= lawPartnering.maxGap))
    .sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  for (const person of waiting) {
    if (chance(world.seed, 'beyond:' + person.id + ':' + year) >= partnersBeyond.yearlyChance) continue;
    const now = w(ctx);
    const spread = partnersBeyond.ageSpread;
    // LAW P18: the newcomer's age is drawn within `ageSpread` years either side of the person's, kept to child-bearing age.
    const age = Math.min(autoCouple.maxAge, Math.max(autoCouple.minAge, ageOf(now, person) + seedNumber(now.seed + ':beyond-age:' + person.id + ':' + year) % (2 * spread + 1) - spread));
    const name = childName(now, 'beyond:' + person.id + ':' + year);
    const id = uniqueId(slug(name), new Set(Object.keys(now.people ?? {})));
    const house = person.household;
    ctx.journal.emit({ category: 'world', title: name + ' came from beyond the settlement to make a household with ' + person.name, detail: 'Aged ' + age + '; nobody here was free to partner ' + person.name + ' (Law fallback). ' + name + ' lives in ' + householdName(now, house) + '.',
      person: id, subject: id, links: [id, person.id, house], moment: { kind: 'arrival', record: id, people: [{ id, part: 'newcomer' }, { id: person.id, part: 'party' }] } }, draft => {
      draft.people![id] = { ...newPerson(id, name, year - age, house, null), agency: { partner: person.id, asked: null, partnerBy: 'law' } };
      draft.households![house].members = [...draft.households![house].members, id];
      draft.people![person.id].agency = { ...draft.people![person.id].agency, partner: id, asked: null, partnerBy: 'law' };
      remember(draft.people![person.id], 'Made a household with ' + name + ', who came from beyond the settlement, in year ' + year);
      remember(draft.people![id], 'Came from beyond the settlement to make a household with ' + person.name + ' in year ' + year);
      countFallback(draft, 'P18', true);
      wake(draft, id, 'You came from beyond the settlement to make a household with ' + person.name + ' (' + person.id + '), in ' + draft.households![house].name + '. Decide for yourself what you will do here.', person.id, null, 'arrival', true);
      wake(draft, seatHolderOf(draft, house), name + ' came from beyond the settlement to make a household with ' + person.name + ' and lives in your household.', id, null, 'arrival');
    });
  }
}

/**
 * P16 (Law, wave 15, profile v17): the household of the settlement, other than `from`, with the most shelter to spare
 * (its shelter less the people living in it, at least `lodging.minSpare`), ties by id; null when none has room.
 */
export function roomElsewhere(world: World, from: string) {
  const spare = (id: string) => housing(world, id) - world.households![id].members.filter(member => world.people![member]?.alive).length;
  return Object.keys(world.households ?? {}).filter(id => id !== from && world.households![id].members.some(member => world.people![member]?.alive) && spare(id) >= lodging.minSpare)
    .sort((a, b) => spare(b) - spare(a) || a.localeCompare(b))[0] ?? null;
}
/** P16: a person crowded out of their household moves in with `host`; they and the host's voice are told. Where they live afterwards is their own move. */
function lodge(ctx: Ctx, id: string, host: string) {
  const world = w(ctx);
  const person = world.people![id];
  const from = person.household;
  const people = (house: string) => world.households![house].members.filter(member => world.people![member]?.alive).length;
  ctx.journal.emit({ category: 'world', title: person.name + ' moved in with ' + householdName(world, host), detail: 'No room at home: ' + householdName(world, from) + ' has ' + people(from) + ' people and shelter for ' + housing(world, from)
    + '; ' + householdName(world, host) + ' has ' + people(host) + ' and shelter for ' + housing(world, host) + '.', person: id, subject: id, links: [id, from, host] }, draft => {
    draft.households![from].members = draft.households![from].members.filter(member => member !== id);
    draft.households![host].members = [...draft.households![host].members, id];
    draft.people![id].household = host;
    remember(draft.people![id], 'Moved in with ' + draft.households![host].name + ' in year ' + st(draft).clock.year + ': no room at home');
    wake(draft, id, 'There was no room in ' + draft.households![from].name + '; you moved in with ' + draft.households![host].name + ', which had room.', host, null, 'arrival', true);
    wake(draft, seatHolderOf(draft, host), draft.people![id].name + ' moved in with your household: there was no room in ' + draft.households![from].name + '.', id, null, 'arrival');
  });
}

/** P7: a parent names a newborn child (once, within its first year). */
export function nameChildren(ctx: Ctx, person: string, names: NonNullable<ResidentTurn['names']>) {
  for (const item of names) {
    const world = w(ctx);
    const child = world.people?.[item.child];
    if (!child?.alive || !child.parents.includes(person) || ageOf(world, child) > namingWindowYears || child.agency?.namedBy) { feedback(ctx, person, 'You cannot name ' + item.child + ' now.'); continue; }
    // LAW P15 (profile v11): a name a living person already bears takes the naming parent's family suffix.
    const given = wave9(world) ? uniqueName(world, item.name.trim(), nameOf(world, person), child.id) : item.name;
    if (given !== item.name) feedback(ctx, person, 'Someone living here is already called ' + item.name + '; your child is called ' + given + '.', [child.id]);
    ctx.journal.emit({ category: 'world', title: nameOf(world, person) + ' named their child ' + given, detail: 'Called ' + child.name + ' until now.', person, subject: child.id, links: [child.id] }, draft => {
      const record = draft.people![child.id];
      record.name = given;
      record.agency = { ...record.agency, namedBy: person };
      agencyOf(draft).named++;
      countFallback(draft, 'P7', false);
    });
  }
}

/** Who shaped a person: their parents and the people who taught them a skill (recorded influence for P8). */
export function shapersOf(world: World, id: string) {
  const person = world.people![id];
  const teachers = Object.values(person.skills).map(skill => skill.teacher).filter((teacher): teacher is string => !!teacher && teacher !== id && !person.parents.includes(teacher));
  // Someone with no recorded parents (a child present at the founding) was raised by the household's adults.
  const raisers = person.parents.length ? [] : (world.households?.[person.household]?.members ?? [])
    .filter(member => member !== id && !teachers.includes(member) && world.people?.[member] && isAdult(world, world.people[member]) && world.people[member].born < person.born);
  return [...person.parents.map(parent => ({ id: parent, relation: 'parent' as const })), ...raisers.map(member => ({ id: member, relation: 'household' as const })),
    ...[...new Set(teachers)].map(teacher => ({ id: teacher, relation: 'teacher' as const }))]
    .filter(item => world.people?.[item.id]);
}
/** A person who has come of age and not yet formed their values, temperament and traits. */
export function needsFormation(world: World, id: string) {
  const person = world.people?.[id];
  // Born here or a child at the founding (generation 2 and later); adults present at the founding are already formed.
  return !!person?.alive && isAdult(world, person) && person.agency?.formed === undefined && (person.parents.length > 0 || (person.generation ?? 1) > 1);
}
/**
 * P8: who a youth becomes at coming of age. From their own coming-of-age turn when they said (each value, temperament
 * and trait citing a parent or teacher, or their own), else by the Law fallback: seeded draws from their parents (and a
 * value from a teacher). Either way the provenance goes into `influences`, and household skills pass by apprenticeship.
 */
export function formPerson(ctx: Ctx, id: string, formation: ResidentTurn['formation'] | null) {
  const world = w(ctx);
  const person = world.people![id];
  const year = st(world).clock.year;
  const shapers = shapersOf(world, id);
  const known = new Set(shapers.map(item => item.id));
  const influences: Influence[] = [];
  const source = (from: string | null | undefined) => from && known.has(from) ? from : id;
  let values: string[] = [], temperament = '', traits: Record<string, string> = {};
  const how: 'turn' | 'law' = formation && (formation.values.length || formation.temperament || formation.traits.length) ? 'turn' : 'law';
  const v11 = wave9(world);
  // LAW P15 (profile v11): no value repeats within a person.
  const fresh = (text: string) => !v11 || !values.some(item => item.trim().toLowerCase() === text.trim().toLowerCase());
  if (formation && how === 'turn') {
    for (const item of formation.values.slice(0, turnCaps.formationValues)) { if (!fresh(item.text)) continue; values.push(item.text); influences.push({ from: source(item.from), what: 'value: ' + item.text, year }); }
    if (formation.temperament) { temperament = formation.temperament.text; influences.push({ from: source(formation.temperament.from), what: 'temperament: ' + temperament, year }); }
    for (const item of formation.traits.slice(0, turnCaps.formationTraits)) { traits[item.trait.toLowerCase()] = item.text; influences.push({ from: source(item.from), what: 'trait ' + item.trait.toLowerCase() + ': ' + item.text, year }); }
  }
  // LAW P15 (profile v11): a formation turn that names no values takes P8's draw for them.
  const drawValues = how === 'law' || v11 && !values.length;
  if (drawValues) {
    // LAW P8 (fallback): seeded draws from the parents, plus one value from a teacher.
    const draw = (key: string, size: number) => size ? seedNumber(world.seed + ':form:' + id + ':' + key) % size : 0;
    const parents = shapers.filter(item => item.relation !== 'teacher').map(item => world.people![item.id]);
    let pool = parents.flatMap(parent => parent.values.map(value => ({ value, from: parent.id })));
    // LAW P15 (profile v11): an empty pool widens: teachers, then the household's adults, then the settlement's adults.
    if (v11) for (const wider of [shapers.filter(item => item.relation === 'teacher').map(item => world.people![item.id]),
      (world.households?.[person.household]?.members ?? []).map(member => world.people![member]).filter(member => member && member.id !== id && isAdult(world, member)),
      Object.values(world.people ?? {}).filter(other => other.alive && other.id !== id && isAdult(world, other)).sort((a, b) => a.id.localeCompare(b.id))]) {
      if (pool.length) break;
      pool = wider.flatMap(other => other.values.map(value => ({ value, from: other.id })));
    }
    const seen = new Set<string>(values.map(item => item.toLowerCase()));
    for (let index = 0; pool.length && values.length < inheritance.values && index < pool.length + inheritance.values; index++) {
      const pick = pool[draw('value:' + index, pool.length)];
      if (seen.has(pick.value.toLowerCase())) continue;
      seen.add(pick.value.toLowerCase());
      values.push(pick.value);
      influences.push({ from: pick.from, what: 'value: ' + pick.value, year });
    }
    for (const teacher of shapers.filter(item => item.relation === 'teacher').slice(0, inheritance.teacherValues)) {
      const value = world.people![teacher.id].values.find(item => !seen.has(item.toLowerCase()));
      if (value) { values.push(value); seen.add(value.toLowerCase()); influences.push({ from: teacher.id, what: 'value: ' + value, year }); }
    }
  }
  if (how === 'law') {
    const draw = (key: string, size: number) => size ? seedNumber(world.seed + ':form:' + id + ':' + key) % size : 0;
    const parents = shapers.filter(item => item.relation !== 'teacher').map(item => world.people![item.id]);
    const tempered = parents.filter(parent => parent.temperament);
    if (tempered.length) { const parent = tempered[draw('temperament', tempered.length)]; temperament = parent.temperament; influences.push({ from: parent.id, what: 'temperament: ' + temperament, year }); }
    const names = [...new Set(parents.flatMap(parent => Object.keys(parent.traits ?? {})))].sort();
    for (const trait of names) {
      const holders = parents.filter(parent => parent.traits?.[trait]);
      const parent = holders[draw('trait:' + trait, holders.length)];
      traits[trait] = parent.traits![trait];
      influences.push({ from: parent.id, what: 'trait ' + trait + ': ' + traits[trait], year });
    }
  }
  // P8 (Law): household skills pass by apprenticeship, from the household adult who holds each at the highest level (parents first).
  const household = world.households?.[person.household]?.members.map(member => world.people![member]).filter(member => member && member.id !== id && isAdult(world, member)) ?? [];
  const skills: Record<string, { level: number; teacher: string; year: number }> = {};
  for (const member of household.sort((a, b) => Number(person.parents.includes(b.id)) - Number(person.parents.includes(a.id)) || a.id.localeCompare(b.id))) {
    for (const [skill, held] of Object.entries(member.skills)) {
      if (person.skills[skill] || skills[skill] || held.level < apprenticeLevel) continue;
      skills[skill] = { level: apprenticeLevel, teacher: member.id, year };
      influences.push({ from: member.id, what: 'apprenticed in ' + skill, year });
    }
  }
  const provenance = [...new Map(influences.map(item => [item.from, item])).keys()].map(from => {
    const what = influences.filter(item => item.from === from).map(item => item.what.split(':')[0]);
    return [...new Set(what)].join(', ') + (from === id ? ' of their own' : ' from ' + nameOf(world, from));
  }).join('; ');
  ctx.journal.emit({ category: 'world', title: person.name + ' has become their own person', detail: provenance || 'Nothing passed on.', person: id, subject: id, links: [...new Set(influences.map(item => item.from))] }, draft => {
    const record = draft.people![id];
    if (values.length) record.values = values;
    if (temperament) record.temperament = temperament;
    record.traits = { ...(record.traits ?? {}), ...traits };
    record.skills = { ...skills, ...record.skills };
    record.influences = [...(record.influences ?? []), ...influences].slice(-memoryCaps.influences);
    record.agency = { ...record.agency, formed: st(draft).clock.year, formedBy: how };
    agencyOf(draft).formations[how]++;
    countFallback(draft, 'P8', drawValues);
  });
}

/**
 * G2: once a season, each household's physical shortfalls (Stream A's `householdShortfalls`) are counted in a row; a
 * shortfall lasting `shortfallWakeSeasons` seasons wakes the household's voice (its seat holder, else its oldest adult).
 * Stream A calls this at the end of every season.
 */
export function shortfallSeasonEnd(ctx: Ctx) {
  const world = w(ctx);
  const before = st(world).agency?.streaks ?? {};
  const streaks: Record<string, Record<string, number>> = {};
  const woken: { house: string; voice: string; text: string }[] = [];
  for (const house of Object.values(world.households ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    const living = house.members.filter(id => world.people?.[id]?.alive);
    if (!living.length) continue;
    const found = householdShortfalls(world, house.id);
    if (!found.length) continue;
    streaks[house.id] = {};
    for (const item of found) streaks[house.id][item.kind] = (before[house.id]?.[item.kind] ?? 0) + 1;
    const due = found.filter(item => streaks[house.id][item.kind] === shortfallWakeSeasons);
    if (!due.length) continue;
    const voice = seatHolderOf(world, house.id) ?? living.map(id => world.people![id]).filter(person => isAdult(world, person)).sort((a, b) => a.born - b.born || a.id.localeCompare(b.id))[0]?.id;
    if (voice) woken.push({ house: house.id, voice, text: due.map(item => item.kind + ', ' + item.detail).join('; ') });
  }
  if (JSON.stringify(streaks) === JSON.stringify(before) && !woken.length) return;
  ctx.journal.emit({ category: 'world', title: woken.length ? 'Lasting shortfalls' : 'Shortfalls tallied', detail: woken.map(item => householdName(world, item.house) + ': ' + item.text).join(' | ') || 'Season tally.' }, draft => {
    agencyOf(draft).streaks = streaks;
    for (const item of woken) wake(draft, item.voice, 'Your household has gone short for ' + shortfallWakeSeasons + ' seasons in a row: ' + item.text + '.', item.house, null, 'shortfall', true);
  });
}

// ---------------------------------------------------------------- practice (P14) and the crowded-household split (P13), wave 9

/** P14 (Law, profile v11): `person` practised this year every skill of theirs a kind names (credited once a year per skill). */
export function practise(draft: World, personId: string, kindSkills: string[], year: number) {
  const person = draft.people?.[personId];
  if (!person?.alive || !kindSkills.length || !wave9(draft)) return;
  for (const [name, skill] of Object.entries(person.skills)) {
    if (!skillNamed(name, kindSkills) || skill.practiced === year) continue;
    person.skills[name] = { ...skill, practice: (skill.practice ?? 0) + 1, practiced: year };
  }
}
/**
 * P14 (Law, profile v11): the hands a household puts on a place whose kind names skills practise them: for each such place,
 * as many of the household's working adults who hold one of its skills as it has hands there (rounded up), most skilled first.
 */
export function practiseAtWork(draft: World, house: Household, places: Record<string, number>, year: number) {
  for (const [placeId, hands] of Object.entries(places).sort(([a], [b]) => a.localeCompare(b))) {
    const place = draft.places?.[placeId];
    const kind = place?.kind ? draft.codexKinds?.[place.kind] : undefined;
    const skills = kind?.skills ?? [];
    if (!skills.length || hands <= 0) continue;
    const level = (person: Person) => Math.max(0, ...Object.entries(person.skills).filter(([name]) => skillNamed(name, skills)).map(([, skill]) => skill.level));
    const holders = house.members.map(id => draft.people![id]).filter(person => person?.alive && isAdult(draft, person) && workerShare(ageOf(draft, person)) > 0 && level(person) > 0)
      .sort((a, b) => level(b) - level(a) || a.id.localeCompare(b.id));
    for (const person of holders.slice(0, Math.ceil(hands))) practise(draft, person.id, skills, year);
  }
}
/** P14 (Law, profile v11): once a year, a skill practised `practice.yearsPerLevel` x its level years at that level rises a level (up to the cap). */
export function practiceYearEnd(ctx: Ctx, year: number) {
  const world = w(ctx);
  if (!wave9(world)) return;
  const rises = Object.values(world.people ?? {}).filter(person => person.alive).sort((a, b) => a.id.localeCompare(b.id))
    .flatMap(person => Object.entries(person.skills).filter(([, skill]) => skill.level < practice.cap && (skill.practice ?? 0) >= practice.yearsPerLevel * skill.level)
      .map(([name, skill]) => ({ person: person.id, name, level: skill.level + 1 })));
  if (!rises.length) return;
  ctx.journal.emit({ category: 'world', title: 'Practice raised ' + rises.length + ' skill' + (rises.length === 1 ? '' : 's'),
    detail: rises.map(item => nameOf(world, item.person) + ': ' + item.name + ' ' + item.level).join(', ') + ' (years of use at work, building and repair).', links: [...new Set(rises.map(item => item.person))] }, draft => {
    for (const item of rises) {
      const person = draft.people![item.person];
      person.skills[item.name] = { ...person.skills[item.name], level: item.level, practice: 0 };
      remember(person, 'Years of practice raised my ' + item.name + ' to level ' + item.level + ' in year ' + year);
    }
  });
}
/** P13: the youngest couple of a household who could found one of their own (both adults living there, neither holding a seat), or null. */
function splittingCouple(world: World, house: string): [Person, Person] | null {
  // LAW P13: a couple who could found a household of their own: adults living here, neither holding a seat.
  const adults = world.households![house].members.map(id => world.people![id]).filter(person => person?.alive && isAdult(world, person) && !person.seat);
  const pairs: [Person, Person][] = [];
  for (const person of adults) {
    const partner = partnerOf(world, person);
    if (partner && adults.includes(partner) && !pairs.some(pair => pair.includes(person))) pairs.push(person.born <= partner.born ? [person, partner] : [partner, person]);
  }
  // LAW P13: the youngest couple (by its elder partner), then by id.
  return pairs.sort((a, b) => b[0].born - a[0].born || a[0].id.localeCompare(b[0].id))[0] ?? null;
}
/**
 * P13 (Law fallback, profile v11): once a year, a household that has held more than `householdSplit.overShelter` times its
 * shelter (and at least `minPeople` people) for `years` years, with nobody leaving it by their own move, splits along its
 * youngest couple: they and their children under coming of age start a household in the same zone, taking their per-head
 * share of food (E6's fallback). The clock restarts for the old household.
 */
export function splitCrowded(ctx: Ctx, year: number) {
  if (!wave9(w(ctx))) return;
  for (const id of Object.keys(w(ctx).households ?? {}).sort()) {
    const world = w(ctx);
    const house = world.households![id];
    const living = house.members.filter(member => world.people![member]?.alive);
    const shelter = housing(world, id);
    // LAW P13: past the bound: more than `overShelter` times the household's shelter, and at least `minPeople` people.
    const over = living.length >= householdSplit.minPeople && living.length > householdSplit.overShelter * shelter;
    const since = house.crowdedSince ?? null;
    if (!over || since === null) {
      if (over !== (since !== null)) ctx.journal.emit({ category: 'world', title: house.name + (over ? ' is past its shelter' : ' is within its shelter again'),
        detail: living.length + ' people, shelter for ' + shelter + '.', subject: id, audience: [] }, draft => { draft.households![id].crowdedSince = over ? year : null; });
      continue;
    }
    if (year - since < householdSplit.years) continue;
    const couple = splittingCouple(world, id);
    if (!couple) continue;
    const children = living.map(member => world.people![member]).filter(person => !isAdult(world, person) && person.parents.some(parent => couple.some(partner => partner.id === parent)));
    const movers = [...couple.map(person => person.id), ...children.map(person => person.id).sort()];
    const takings = moverTakings(world, id, movers, { verb: 'move_household', object: 'a household of their own', people: movers, zone: house.zone || null, place: null, offer: null, rule: null });
    const newId = uniqueId('h-' + couple[0].id, new Set(Object.keys(world.households ?? {})));
    const name = couple[0].name + '\u2019s household';
    const told = living.length + ' people had lived in ' + house.name + ' for ' + (year - since) + ' years with shelter for ' + shelter;
    ctx.journal.emit({ category: 'world', title: couple.map(person => person.name).join(' and ') + ' started a household of their own',
      detail: told + '; by the settlement\u2019s custom (Law fallback) its youngest couple started a household in the same zone, taking ' +
        (Object.entries(takings).filter(([, amount]) => amount > 0).map(([stock, amount]) => amount + ' ' + stock).join(', ') || 'nothing') + '.',
      person: couple[0].id, subject: newId, links: [id, ...movers], moment: { kind: 'arrival', record: couple[0].id, people: movers.map(member => ({ id: member, part: 'newcomer' as const })) } }, draft => {
      const stocks = Object.fromEntries(Object.keys(draft.codexResources ?? {}).sort().map(stock => [stock, 0]));
      draft.households![newId] = { id: newId, name, members: [...movers], stocks, home: null, zone: house.zone, unmet: 0, shortSeasons: 0, founded: { year, by: 'law', from: id }, crowdedSince: null };
      const old = draft.households![id];
      old.members = old.members.filter(member => !movers.includes(member));
      old.crowdedSince = year;
      for (const [stock, amount] of Object.entries(takings)) { old.stocks[stock] = round2((old.stocks[stock] ?? 0) - amount); draft.households![newId].stocks[stock] = amount; }
      for (const member of movers) {
        draft.people![member].household = newId;
        remember(draft.people![member], 'Started ' + name + ' in year ' + year + ', when ' + old.name + ' had grown past its shelter');
      }
      countFallback(draft, 'P13', true);
      wake(draft, couple[0].id, told + '. By the settlement\u2019s custom you and ' + couple[1].name + ' now keep a household of your own (' + newId + ') in the same zone. It has no shelter of its own yet. You may move back or elsewhere (move_household).', newId, null, 'inheritance', true);
    });
  }
}
