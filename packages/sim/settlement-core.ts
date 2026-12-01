import type { World } from '../contracts/index.ts';
import { ruleVerbs } from '../contracts/settlement.ts';
import type { ActionTerms, ConsentRule, Constitution, ConstitutionScope, HistoryLine, Person, Place, SettlementInput, Thread, Wake } from '../contracts/settlement.ts';
import { Journal } from './journal.ts';
import { adultAge, constitutionRows, dayZeroConstitution, eraYears, historyCap, legacyRoleWords, majorityShare, seasonNames, wave13ProfileVersion } from './settlement-laws.ts';

// settlement-v1 shared helpers: lookups over the world, the scene context, and the small writes every module makes
// (history lines, feedback, wakes, memories). Shared by every stream: add helpers freely, but do not change the
// behaviour or signature of an existing one without telling the other streams (they all call these).

export const round2 = (value: number) => Math.round(value * 100) / 100;
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
/**
 * A18 (Plumbing, profile v11): a rule's wording as compared for "the same words again": lower case, curly quotes and
 * apostrophes straightened, punctuation and the articles a / an / the dropped, single spaces. Decides identity only (a
 * restated rule is reaffirmed, not changed), never what a rule says. Live century (v10): one place listed 7 "Access rule
 * changed" lines whose text differed only by "The" or a curly apostrophe.
 */
// PLUMBING A18: the normalization patterns (quotes, punctuation, articles).
export const wordingKey = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'").replace(/[\u201c\u201d]/g, '"')
  .replace(/[^a-z0-9' ]+/g, ' ').replace(/'/g, '').replace(/\b(a|an|the)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** A18: whether two wordings say the same words (see `wordingKey`). */
export const sameWording = (a: string, b: string) => wordingKey(a) === wordingKey(b);
export const seasonName = (season: number) => seasonNames[season];
export const eraOf = (year: number) => Math.floor(year / eraYears);
/** The register id of the succession world fact (G3). */
export const successionRuleId = 'rule:succession';
/** G3 (Law fallback): the reason a successor chosen by the engine-default succession rule carries (counted in `succeed`). */
export const successionDefaultReason = 'world default: oldest adult of the household';

export function slug(name: string) {
  // PLUMBING E21: person and household id slugs are cut to 30 characters (ids only; decides nothing).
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
/** The decision-making voice for a person under the constitution (see `voiceFor`). Kept for existing callers. */
export function voiceOf(world: World, person: string) {
  return voiceFor(world, person);
}
/**
 * PLUMBING (stable listing order; decides no outcome): seat holders in seat order, then other people who hold a voice
 * under the constitution, then everyone else, each group by id. Day 0 is the rules-3 seat order.
 */
export const order = (world: World, ids: Iterable<string>) => {
  const seatsInOrder = seatHolders(world);
  const rank = (id: string) => { const index = seatsInOrder.indexOf(id); return index >= 0 ? index : seatsInOrder.length + (voiceFor(world, id) === id ? 0 : 1); };
  return [...new Set(ids)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
};
export const ownersHouseholds = (place: Place) => place.owners.map(owner => owner.kind === 'household' ? owner.id : owner.id);
export function placeOwnerVoices(world: World, place: Place) {
  return place.owners.flatMap(owner => {
    const voice = owner.kind === 'household' ? householdVoice(world, owner.id) : voiceOf(world, owner.id);
    return voice ? [voice] : [];
  });
}
export const nameOf = (world: World, person: string) => world.people?.[person]?.name ?? person;
/**
 * Crash guards (plumbing; decide nothing): the person, household, place or zone an id names, or undefined when it does not
 * resolve. Ids come from the model (a name typed for an id, a household id in a person field, a place that never existed)
 * and from records that outlive what they name; a lookup that used to throw on such an id reads it as absent instead, so
 * recorded runs replay unchanged and no id can stop a run. Live v16/v17 centuries crashed on all of these.
 */
export const personOr = (world: World, id: string | null | undefined) => id ? world.people?.[id] : undefined;
export const householdOr = (world: World, id: string | null | undefined) => id ? world.households?.[id] : undefined;
export const placeOr = (world: World, id: string | null | undefined) => id ? world.places?.[id] : undefined;
export const zoneOr = (world: World, id: string | null | undefined) => id ? world.settlement?.zones[id] : undefined;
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
  const target = placeOr(draft, place);
  // Crash guard: a place that does not resolve has no history to write.
  if (!target) return;
  target.history = [...target.history, { ...when(draft), ...entry }].slice(-historyCap);
}
export function feedback(ctx: Ctx, person: string, text: string, links: string[] = []) {
  // Crash guard: nobody to tell when the person does not resolve.
  if (!personOr(w(ctx), person)) return;
  ctx.journal.emit({ category: 'failure', title: 'Feedback to ' + nameOf(w(ctx), person), detail: text, person, links }, draft => {
    const memory = draft.people![person].memory;
    // PLUMBING V5 (wave 13, profile v15): a repeated feedback text moves to the end instead of filling the short list twice
    // (live v14 run 1: 275 copies of one labour notice pushed every refusal out of view).
    if (Number(st(draft).profile?.version ?? 0) >= wave13ProfileVersion) memory.feedback = memory.feedback.filter(item => item.text !== text);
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
export function remember(person: Person | undefined, text: string) {
  // A record can name someone who no longer resolves (gone since the thread opened); there is no memory to keep then.
  if (!person) return;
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

// ---------------------------------------------------------------- fallback tallies (H3; Stream G's shape)

/**
 * Records one outcome of an inventory row's kind (inside a journal draft): `fired` when the labelled day-0 default
 * decided it because the agents were silent, `fired = false` when the agents decided it (so the share can be read).
 */
export function countFallback(world: World, row: string, fired = true) {
  const s = st(world);
  const tally = (s.fallbacks ??= {})[row] ??= { fired: 0, outcomes: 0, byYear: {} };
  const year = String(s.clock.year);
  const pair = (tally.byYear ??= {})[year] ??= [0, 0];
  tally.outcomes++; pair[1]++;
  if (fired) { tally.fired++; pair[0]++; }
}

// ---------------------------------------------------------------- the constitution (H1; Stream C)
// The decision procedure is data: `settlement.constitution`, absent until residents first change it (then the day-0
// Law default `dayZeroConstitution` applies). These are the only functions that read it; other streams call them and
// never re-implement who speaks, who must consent or what counts as agreement.

export const constitutionOf = (world: World): Constitution => st(world).constitution ?? dayZeroConstitution;
/** Whether a constitution field is still its labelled day-0 default (a Law fallback row). */
export const isDefault = (world: World, field: string) => constitutionOf(world).defaults.includes(field);
/** Counts one decision of a constitution field under its inventory row (inside a journal draft). */
export function countConstitution(draft: World, field: string) {
  const row = constitutionRows[field];
  if (row) countFallback(draft, row, isDefault(draft, field));
}
const livingAdults = (world: World, ids: string[]) => ids.map(id => world.people?.[id]).filter((person): person is Person => isAdult(world, person));
/** The eldest living adult of a household (by birth year, then id), or null. */
function eldestOf(world: World, household: string) {
  const adults = livingAdults(world, world.households?.[household]?.members ?? []).sort((a, b) => a.born - b.born || a.id.localeCompare(b.id));
  return adults[0]?.id ?? null;
}
/** Who speaks for a household under the constitution (null: no one; at day 0 a household without a seat has no voice). */
export function householdVoice(world: World, household: string): string | null {
  const c = constitutionOf(world);
  const seated = seatHolderOf(world, household);
  if (c.voice === 'seat' || seated) return seated;
  return eldestOf(world, household);
}
/**
 * K4: who answers for `person` under the constitution. seat (day 0): themselves if they hold a seat, otherwise their
 * household's seat holder; eldest: the same, but a household without a seat speaks through its eldest adult; self:
 * every adult speaks for themselves (a child through the household's voice).
 */
export function voiceFor(world: World, person: string): string | null {
  const record = world.people?.[person];
  if (!record) return null;
  if (record.seat) return person;
  if (constitutionOf(world).voice === 'self' && isAdult(world, record)) return person;
  return householdVoice(world, record.household);
}
/** Members of a constitution group (living), plus every seat holder when the group includes the seats. */
export function groupMembers(world: World, groupId: string | null) {
  const group = groupId ? constitutionOf(world).groups[groupId] : undefined;
  if (!group) return [];
  return [...new Set([...group.members.filter(id => world.people?.[id]?.alive), ...(group.seats ? seatHolders(world) : [])])];
}
/** The living holder of an office, or null. */
export function officeHolder(world: World, office: string | null) {
  const holder = office ? constitutionOf(world).offices[office]?.holder : null;
  return holder && world.people?.[holder]?.alive ? holder : null;
}
/** K1: whether the constitution lets this person take initiatives at all (pacing, such as the yearly review, is separate). */
export function canInitiate(world: World, person: string) {
  const record = world.people?.[person];
  if (!record?.alive) return false;
  const who = constitutionOf(world).initiate;
  switch (who.who) {
    case 'everyone': return true;
    case 'adults': return isAdult(world, record) || !!record.seat;
    case 'seats': return !!record.seat;
    case 'group': return groupMembers(world, who.group).includes(person);
  }
}
const legacyTerms = (terms: ActionTerms) => terms.seat === undefined && terms.heir === undefined;
const seatClaimOf = (terms: ActionTerms) => terms.verb === 'take_role' && (legacyTerms(terms) ? legacyRoleWords.seat.test(terms.object.toLowerCase()) : !!terms.seat);
/** A take_role that creates a seat (its `seat` id does not exist yet). */
const newSeatOf = (world: World, terms: ActionTerms) => seatClaimOf(terms) && !!terms.seat && !st(world).seats[terms.seat];
/**
 * What an action is about, for the constitution: a household with no voice asking for a new seat (petition, when
 * petitions are on), seats and succession (seats), rules, customs, agreements and social acts (rules), anything that
 * touches another household (shared), or only the proposer's own household (household).
 */
export function scopeOf(world: World, terms: ActionTerms | null, proposer: string): ConstitutionScope {
  if (!terms) return 'household';
  const record = world.people?.[proposer];
  if (newSeatOf(world, terms) && record && !householdVoice(world, record.household) && constitutionOf(world).petitions) return 'petition';
  if (terms.rule?.kind === 'succession' || seatClaimOf(terms)) return 'seats';
  if (ruleVerbs.includes(terms.verb)) return 'rules';
  const home = record?.household;
  const others = affectedVoices(world, proposer, terms).filter(id => world.people?.[id]?.household !== home);
  return others.length ? 'shared' : 'household';
}
/**
 * The voices an action touches (rows K3/O-side, the rules-3 party set without the household veto): named people's
 * voices, the owners of a place it names, households a rule names, other claimants of a zone it builds on or claims,
 * and every seat holder for a succession rule, a seat claim or a claim on an ownerless place.
 */
export function affectedVoices(world: World, proposer: string, terms: ActionTerms) {
  const parties = new Set<string>();
  for (const id of terms.people) { if (id === proposer) continue; const voice = voiceFor(world, id); if (voice) parties.add(voice); }
  if (terms.rule?.kind === 'succession' || seatClaimOf(terms) || (terms.verb === 'claim' && terms.place)) for (const holder of seatHolders(world)) parties.add(holder);
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (place) for (const voice of placeOwnerVoices(world, place)) parties.add(voice);
  if (terms.rule) for (const house of terms.rule.households) { const voice = householdVoice(world, house); if (voice) parties.add(voice); }
  const zone = terms.zone ? st(world).zones[terms.zone] : undefined;
  const home = world.people?.[proposer]?.household;
  if (zone && (terms.verb === 'build' || terms.verb === 'claim') && zone.claimedBy.length && home && !zone.claimedBy.includes(home)) {
    for (const house of zone.claimedBy) { const voice = householdVoice(world, house); if (voice) parties.add(voice); }
  }
  parties.delete(proposer);
  return [...parties];
}
/** Everyone a consent rule makes a decider (before the proposer is removed). `affected` gives the parties for `parties`. */
export function decidersOf(world: World, rule: ConsentRule, affected: () => string[]): string[] {
  const holder = rule.threshold === 'office' ? officeHolder(world, rule.office) : null;
  if (holder) return [holder];
  switch (rule.deciders) {
    case 'parties': return affected();
    case 'seats': return seatHolders(world);
    case 'households': return [...new Set(Object.values(world.households ?? {}).map(house => householdVoice(world, house.id)).filter((id): id is string => !!id))];
    case 'adults': return livingAdults(world, Object.keys(world.people ?? {})).map(person => person.id);
    case 'group': return groupMembers(world, rule.group);
  }
}
/**
 * Everyone whose consent an action needs under the constitution, ordered, the proposer excluded: the deciders of the
 * action's scope, plus (K2, while `initiate.householdConsent` is on) the proposer's own household voice when the
 * proposer is not it. Moving out without taking anything from the household is the mover's own affair.
 */
export function mustConsent(world: World, terms: ActionTerms, proposer: string): string[] {
  const c = constitutionOf(world);
  const scope = scopeOf(world, terms, proposer);
  const parties = new Set(decidersOf(world, c.consent[scope], () => affectedVoices(world, proposer, terms)));
  const record = world.people?.[proposer];
  const leaving = terms.verb === 'move_household' && !terms.offer;
  if (record && c.initiate.householdConsent && scope !== 'petition' && !leaving) {
    const own = voiceFor(world, proposer);
    if (own && own !== proposer) parties.add(own);
  }
  parties.delete(proposer);
  return order(world, parties);
}
/** The scope a thread decides (recorded on the thread, else read from its latest terms). */
export const threadScope = (world: World, thread: Thread): ConstitutionScope => thread.scope ?? scopeOf(world, thread.revisions.at(-1)?.terms ?? null, thread.proposer);
/** The consent rule a thread is decided by. A talk thread (no terms) needs everyone who answers. */
export function consentFor(world: World, thread: Thread): ConsentRule {
  if (!thread.revisions.at(-1)?.terms) return dayZeroConstitution.consent.household;
  return constitutionOf(world).consent[threadScope(world, thread)];
}
/** Whether this person's answer counts in this thread as one of its deciders. */
export function isDecider(world: World, thread: Thread, person: string) {
  const record = world.people?.[person];
  if (!record?.alive) return false;
  const rule = consentFor(world, thread);
  if (rule.deciders === 'parties' || (rule.threshold === 'office' && !officeHolder(world, rule.office))) return voiceFor(world, person) === person || (rule.deciders !== 'parties' && decidersOf(world, rule, () => []).includes(person));
  return decidersOf(world, rule, () => []).includes(person);
}
/**
 * The parties whose answers the thread counts: its deciders; under unanimity (day 0) also anyone who has answered and
 * callable extra voices. Under a majority, share or office only the deciders count (a proposer outside them does not vote).
 */
export function votersOf(world: World, thread: Thread) {
  const unanimity = declineStops(world, thread);
  return thread.parties.filter(id => {
    const person = world.people?.[id];
    if (!person?.alive) return false;
    return isDecider(world, thread, id) || (unanimity && (thread.responses[id] !== undefined || (isAdult(world, person) && voicesActive(world))));
  });
}
/**
 * K3, K5, K6, K7: whether a thread is decided under the constitution. all (day 0): agreed when every voter accepts,
 * refused when the latest proposer declines or, in a routine thread, anyone declines; majority / share: agreed once the
 * accepts pass the share of voters, refused once they no longer can; office: the office holder's answer decides.
 * The latest proposer declining their own terms always refuses.
 */
export function decides(world: World, thread: Thread): 'agreed' | 'refused' | 'open' {
  const rule = consentFor(world, thread);
  const voters = votersOf(world, thread);
  const latest = thread.revisions.at(-1)!;
  const answer = (id: string) => thread.responses[id];
  if (answer(latest.by) === 'decline') return 'refused';
  const holder = rule.threshold === 'office' ? officeHolder(world, rule.office) : null;
  if (holder) return answer(holder) === 'accept' ? 'agreed' : answer(holder) === 'decline' ? 'refused' : 'open';
  if (rule.threshold === 'all' || rule.threshold === 'office') {
    if (voters.every(id => answer(id) === 'accept')) return 'agreed';
    return thread.tier === 'routine' && Object.values(thread.responses).includes('decline') ? 'refused' : 'open';
  }
  const share = rule.threshold === 'share' ? rule.share ?? majorityShare : majorityShare;
  const accepts = voters.filter(id => answer(id) === 'accept').length, declines = voters.filter(id => answer(id) === 'decline').length;
  const passes = (count: number) => rule.threshold === 'majority' ? count > voters.length * share : count >= voters.length * share;
  if (voters.length && passes(accepts)) return 'agreed';
  return !passes(voters.length - declines) ? 'refused' : 'open';
}
/** Whether a single decline ends the thread's chance of agreement this round (only under unanimity). */
export const declineStops = (world: World, thread: Thread) => { const rule = consentFor(world, thread); return rule.threshold === 'all' || (rule.threshold === 'office' && !officeHolder(world, rule.office)); };
/** Counts the constitution fields that decided a thread's outcome (inside a journal draft): K3/K5/K6/K7 by scope, K4, K2. */
export function countDecision(draft: World, thread: Thread) {
  if (!thread.revisions.at(-1)?.terms) return;
  const scope = threadScope(draft, thread);
  countConstitution(draft, 'consent.' + scope);
  countConstitution(draft, 'voice');
  if (voiceFor(draft, thread.proposer) !== thread.proposer && scope !== 'petition') countConstitution(draft, 'initiate.householdConsent');
}
