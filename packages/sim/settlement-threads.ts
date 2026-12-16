import type { World } from '../contracts/index.ts';
import type { ActionTerms, AgencyState, BudgetNote, ConstitutionScope, Pledge, ReopenCondition, Reply, ResidentTurn, Thread, Tier, Wake, WhyRecord } from '../contracts/settlement.ts';
import { consequentialPerSeason } from './settlement-budget.ts';
import {
  clamp, describeTerms, eraOf, feedback, isAdult, markUseful, nameOf, order, outsidersHere, ownerless, ownersHouseholds, placeOwnerVoices, seatHolderOf, seatHolders, st, tradeCounterparty, voiceOf, voicesActive, w, wake, when,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import * as core from './settlement-core.ts';
import { canInitiate, mustConsent, voiceFor } from './settlement-core.ts';
import { claimOrder, execute, nameHeir } from './settlement-actions.ts';
import { askPartner, closeOutDying, formPerson, nameChildren, needsFormation, residentEffort, varietyOf } from './settlement-people.ts';
import {
  amendMatch, conflictHouseholds, eraYears, legacyRoleWords, maxRoundsPerSeason, memoryCaps, peopleReviewCap, reaffirmSimilarity, seasonsPerYear, turnCaps, reopenLimitPerEra, reviewEvery, roundCaps, threadRoundsPerSeason, thriftConsequentialRounds, tierRank,
  trustLimit, trustStep, wave3ProfileVersion, yearlyReview, yearlyReviewSeason, peopleLine,
} from './settlement-laws.ts';
import { prepareSettlement } from './settlement.ts';
import { effectAmount, repairProblem, skillOf, wave5Consistency, wave7, wave9, wave10, wave12, wave13, wave14, wave16, wave17 } from './settlement-world.ts';
import { openMatters } from './settlement-matters.ts';
import { actingOffice, cleanPledge, describePledge, pledgeProblem, pledgesSomething } from './settlement-society-view.ts';

// Stream B (agency): turns, replies, threads and their rounds, conflicts, and the pacing glue that decides who is
// called this round. Residents decide what every turn says and does; this module only records it and decides when
// a thread has run its course.

// ---------------------------------------------------------------- Stream C's constitution (wave 2)

// Stream C owns who speaks, who may initiate and who must consent (`voiceFor`, `canInitiate`, `mustConsent` in
// settlement-core.ts). Stream B calls them and never re-implements consent.
export { voiceFor };

// ---------------------------------------------------------------- who has business this round

export function reviewDue(world: World) {
  const s = st(world);
  return s.clock.season === 0 && s.clock.year > 0 && s.clock.year % reviewEvery(s.thrift) === 0 && s.lastReview !== s.clock.year;
}
/** A routine thread gets one round a season; consequential and contested threads may run up to three in one season (G5). */
// PLUMBING G5 (Stream B): rounds per season per thread come from settlement-laws.ts `threadRoundsPerSeason`.
export function threadDue(world: World, thread: Thread) {
  // PLUMBING G11 (wave 10, profile v12): replies to a thread opened this season wait for the next season's first round
  // (contested threads still settle within the season), so a fresh proposal no longer opens an extra round of its own.
  if (wave10(world) && thread.tier !== 'contested' && openedThisSeason(world, thread)) return false;
  if (thread.lastRound !== world.minute) return true;
  const used = thread.seasonRounds?.minute === world.minute ? thread.seasonRounds.count : 1;
  return used < threadRoundsPerSeason[thread.tier];
}
/** G11: whether a thread was opened in the current season. */
export const openedThisSeason = (world: World, thread: Thread) => { const clock = st(world).clock; return thread.opened.year === clock.year && thread.opened.season === clock.season; };
// PLUMBING A15 (wave 3): runs recorded from profile v5 on; older saves replay with the rules they were recorded with.
export const wave3 = (world: World) => Number(st(world).profile?.version ?? 0) >= wave3ProfileVersion;
/** A thread with terms on the table. A talk thread (no terms) never wakes anyone: its parties answer at their next call. */
export const hasTerms = (thread: Thread) => !!thread.revisions.at(-1)?.terms;
// A12 (removed): there is no standing stance. Nobody consents on anyone's behalf; under thrift the pacing governor may
// only defer a thread's round to a later season.

// ---------------------------------------------------------------- agency bookkeeping (Stream B)

export const emptyAgency = (years: number): AgencyState => ({ initiatives: 0, cited: 0, citedBy: {}, seatless: 0,
  reviews: { folded: 0, standalone: 0, cap: peopleReviewCap(years) }, streaks: {}, households: 0, formations: { turn: 0, law: 0 }, named: 0 });
/** The run's agency tallies, created on first write (rules '4' runs made before Stream B have none). */
export function agencyOf(draft: World): AgencyState {
  const s = st(draft);
  s.agency ??= emptyAgency(s.settings.years);
  return s.agency;
}
/** G2: whether a person's yearly review is due (an adult not yet called this year, from their review season on). */
export function reviewOwed(world: World, person: string) {
  const record = world.people?.[person];
  if (!record?.alive || !isAdult(world, record)) return false;
  const { year, season } = st(world).clock;
  // The founding year belongs to the founders' first decisions; yearly reviews start in year 1.
  return year > 0 && record.agency?.reviewed !== year && season >= yearlyReviewSeason;
}
/** G2: standalone review calls left on the people line (folded reviews are free). */
const peopleLeft = (world: World) => {
  const reviews = st(world).agency?.reviews;
  if (!reviews) return true;
  if (!wave10(world)) return reviews.standalone < reviews.cap;
  // G2 (wave 10, profile v12): the people line is a yearly rate that grows with the adults who hold no seat (`peopleLine`).
  const year = st(world).clock.year, used = reviews.year === year ? reviews.thisYear ?? 0 : 0;
  // LAW G2 (wave 10): the yearly people line grows with the adults who hold no seat.
  const seatless = Object.values(world.people ?? {}).filter(person => person.alive && !person.seat && isAdult(world, person)).length;
  return used < peopleLine(st(world).settings.years, reviews.cap, seatless);
};
/** G2: a seat holder may take an initiative in any turn; anyone else once a year. */
export function mayInitiate(world: World, person: string) {
  const record = world.people?.[person];
  if (!record?.alive || !canInitiate(world, person)) return false;
  if (record.seat) return true;
  // yearlyReview.initiativesPerYear is 1: the year of the last initiative is enough to count it.
  return isAdult(world, record) && (yearlyReview.initiativesPerYear > 0 && record.agency?.initiated !== st(world).clock.year || comingOfAgeWake(world, person));
}
/**
 * What a piece of business is worth to the pacing governor. Priority (contested threads, succession and coming of age,
 * crisis wakes) always gets a call; consequential and routine thread rounds, trigger wakes and strategic reviews are
 * rationed when the season's allowance runs short.
 */
export type BusinessClass = 'priority' | 'consequential' | 'routine' | 'trigger' | 'review' | 'people';
export type BusinessItem = { person: string; reason: string; cls: BusinessClass; thread?: string; wake?: number };
/** Wakes that keep their call even when the era envelope is spent (and the founding turns). Damage counts only when an event caused it. */
export const crisisWake = (wake: Wake) => ['founding', 'succession', 'coming_of_age', 'shortage', 'denied'].includes(wake.kind ?? '') || (wake.kind === 'damage' && !!wake.cause);
/** All business before pacing: thread rounds that are due, wakes and a strategic review. */
export function businessItems(world: World): BusinessItem[] {
  const items: BusinessItem[] = [];
  for (const thread of Object.values(world.threads ?? {})) {
    if (thread.status !== 'open' || !hasTerms(thread) || !threadDue(world, thread)) continue;
    const cls: BusinessClass = thread.tier === 'contested' ? 'priority' : thread.tier === 'consequential' ? 'consequential' : 'routine';
    for (const person of thread.awaiting) items.push({ person, reason: 'Reply in thread ' + thread.id + ': ' + thread.topic, cls, thread: thread.id });
  }
  st(world).wakes.forEach((wake, index) => items.push({ person: wake.person, reason: wake.reason, cls: crisisWake(wake) ? 'priority' : 'trigger', wake: index }));
  const strategic = reviewDue(world) ? seatHolders(world) : [];
  for (const person of strategic) items.push({ person, reason: 'Strategic review for year ' + st(world).clock.year + '.', cls: 'review' });
  // G2 (Law): every adult's yearly review. It rides along with any other call; alone it draws on the people line.
  const year = st(world).clock.year;
  for (const person of Object.values(world.people ?? {})) {
    if (strategic.includes(person.id) || !reviewOwed(world, person.id)) continue;
    const otherwise = items.some(item => item.person === person.id);
    if (otherwise || peopleLeft(world)) items.push({ person: person.id, reason: 'Yearly review for year ' + year + ': you may take one initiative of your own.', cls: 'people' });
  }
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
      // Standalone yearly reviews wait for a later season of the year (they stay owed until the person is called).
      // PLUMBING G12 (wave 17, profile v19): the year's last season keeps to its allowance too. Before, every review still
      // owed ran there whatever it cost: the 50-year Sonnet pilot made 30 to 42 calls a year from year 27, spent its last
      // envelope in year 41, and nobody was called in the eight years left.
      if (over() && (wave17(world) || st(world).clock.season < seasonsPerYear - 1)) {
        const alone = new Set(kept.filter(item => item.cls === 'people' && kept.every(other => other.person !== item.person || other.cls === 'people')).map(item => item.person));
        for (const person of shedOrder(world, alone)) { if (!over()) break; kept = kept.filter(item => item.person !== person); }
      }
      if (over() && st(world).clock.year % reviewEvery(true) !== 0) kept = kept.filter(item => item.cls !== 'review');
      if (over()) {
        const triggerOnly = order(world, kept.filter(item => item.cls === 'trigger').map(item => item.person)).filter(person => kept.every(item => item.person !== person || item.cls === 'trigger'));
        for (const person of triggerOnly.reverse()) { if (!over()) break; kept = kept.filter(item => item.person !== person); }
      }
    }
  }
  // G2 (wave 10, profile v12): standalone yearly reviews ride along with a round that happens anyway. A season whose only
  // business is reviews opens no round before the year's last season, where the reviews still owed are taken together.
  if (wave10(world) && st(world).clock.season < seasonsPerYear - 1 && kept.every(item => item.cls === 'people') && !staleThreads(world).length) kept = [];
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
  // PLUMBING G13 (wave 17, profile v19): facts that ride with a call already being made; they call nobody.
  if (wave17(world)) for (const person of called) for (const fact of openMatters(world, person, raw.some(item => item.person === person && (item.cls === 'people' || item.cls === 'review')))) add(person, fact);
  const keptSet = new Set(kept);
  const dropped = raw.filter(item => !keptSet.has(item));
  const consequential = [...new Set(raw.filter(item => item.cls === 'consequential' && called.has(item.person)).map(item => item.thread!))];
  return { reasons, raw, kept, dropped, called, consequential, reviewSkipped: raw.some(item => item.cls === 'review') && !kept.some(item => item.cls === 'review') };
}
/**
 * The order standalone reviews are shed in when the allowance runs short. Before profile v12: by the household order,
 * last first. From v12 (wave 10): those who initiated most recently go first (then those reviewed most recently), so the
 * people line rotates across adults instead of favouring the same voices.
 */
function shedOrder(world: World, people: Iterable<string>) {
  const ordered = order(world, people).reverse();
  if (!wave10(world)) return ordered;
  const recent = (id: string) => [world.people?.[id]?.agency?.initiated ?? -1, world.people?.[id]?.agency?.reviewed ?? -1] as const;
  return [...ordered].sort((a, b) => recent(b)[0] - recent(a)[0] || recent(b)[1] - recent(a)[1]);
}
/** Who has business this round, after pacing: called residents and every reason they are handling. */
export function pendingBusiness(world: World) {
  return governBusiness(world).reasons;
}
/** Coming of age: a person who just turned 16 gets one turn of their own (from the exempt allowance). */
export const comingOfAgeWake = (world: World, person: string) => st(world).wakes.some(item => item.person === person && item.kind === 'coming_of_age');
const exemptLeft = (world: World) => (st(world).exempt?.used ?? 0) < (st(world).exempt?.cap ?? 0);
/**
 * Who can be called. Seat holders always. Every other adult when something is theirs to answer: a wake addressed to them
 * (coming of age, a newborn to name, a household asked for, an inheritance, a re-ask), their yearly review (G2), or a
 * thread that awaits them as an extra voice (behind the voices flag and its cap).
 */
// LAW G2 (Stream B): every adult may be called once a year for their own review, besides wakes addressed to them.
export function callable(world: World, person: string) {
  const record = world.people?.[person];
  if (!record?.alive) return false;
  if (record.seat) return true;
  if (!isAdult(world, record)) return false;
  // Wave 10 (profile v12): once the exempt pool is spent, a coming of age is called from the people line.
  if (comingOfAgeWake(world, person)) return exemptLeft(world) || (wave10(world) && peopleLeft(world)) || st(world).wakes.some(item => item.person === person && item.kind !== 'coming_of_age');
  if (st(world).wakes.some(item => item.person === person)) return true;
  if (reviewOwed(world, person) && peopleLeft(world)) return true;
  // Stream C (H1): a thread awaiting someone the constitution makes a decider (a council member, an adult in an assembly)
  // calls them; other awaited adults only behind the voices flag.
  return Object.values(world.threads ?? {}).some(thread => thread.status === 'open' && thread.awaiting.includes(person) && (voicesActive(world) || core.isDecider(world, thread, person)));
}
/** Open threads waiting only on people who cannot be called (dead, voices exhausted): a round with no calls settles them. */
export function staleThreads(world: World) {
  return Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && threadDue(world, thread) && thread.awaiting.length && !thread.awaiting.some(id => callable(world, id)));
}

// ---------------------------------------------------------------- turns, replies and threads

// M2 (wave 2): there is no engine-side five-year test. Whether an action is too small is the world's ruling (an
// infeasible ruling with its reason reaches the sponsor as a wake), or nobody's.

/**
 * A17 (Plumbing, profile v11): the learners a teaching can still raise. Teaching reaches at most the teacher's level, and no
 * more than the world's ruling for that skill gives once it has ruled (P9). A learner who already holds the skill at that
 * level, or who is already being taught it (an open or parked teaching thread, or a teaching under way), is left out, with
 * the fact; when nobody is left the teaching is refused. Live century (v10): 340 of 790 threads were teach, and 46 people
 * held masonry 1 from teachers at level 2 whose teaching reached level 1.
 */
export function teachingFacts(world: World, teacher: string, terms: ActionTerms): { learners: string[]; problem: string | null; facts: string[] } {
  const skill = skillOf(terms.object);
  const level = world.people?.[teacher]?.skills[skill]?.level ?? 0;
  // PLUMBING V7 (wave 14, profile v16): the resident's own words are quoted, so they read as theirs and not as engine text.
  if (!level) return { learners: [], problem: 'You cannot teach ' + (wave14(world) ? '"' + skill + '"' : skill) + ': you do not hold that skill.', facts: [] };
  const ruled = world.rulingTemplates?.['teach|' + skill]?.ruling.effects.filter(effect => effect.kind === 'skill').map(effectAmount);
  const reach = Math.min(level, ruled?.length ? Math.max(...ruled) : level);
  // PLUMBING A17: a teaching of this skill to this learner still open (a thread awaiting answers or parked) or under way.
  const underWay = (learner: string) => Object.values(world.threads ?? {}).find(thread => ['open', 'parked'].includes(thread.status) && thread.revisions.at(-1)?.terms?.verb === 'teach'
      && skillOf(thread.revisions.at(-1)!.terms!.object) === skill && thread.revisions.at(-1)!.terms!.people.includes(learner) && thread.proposer !== learner)?.id
    ?? Object.values(world.settlementProjects ?? {}).find(project => project.verb === 'teach' && ['awaiting_ruling', 'building', 'stalled'].includes(project.status)
      && skillOf(project.object) === skill && project.people.includes(learner) && project.sponsor !== learner)?.id;
  const facts: string[] = [], learners: string[] = [];
  for (const id of terms.people.filter(item => item !== teacher)) {
    const held = world.people?.[id]?.skills[skill]?.level ?? 0;
    const open = underWay(id);
    if (held >= reach) facts.push(nameOf(world, id) + ' already holds ' + skill + ' at level ' + held + ', and teaching from you (level ' + level + ') reaches level ' + reach + (reach < level ? ' (the world\u2019s ruling for ' + skill + ')' : '') + '.');
    else if (open) facts.push(nameOf(world, id) + ' is already being taught ' + skill + ' (' + open + ').');
    else learners.push(id);
  }
  if (!terms.people.some(item => item !== teacher)) return { learners, problem: 'Name who learns ' + skill + '.', facts };
  return { learners, problem: learners.length ? null : facts.join(' '), facts };
}
/**
 * A19 (Plumbing, wave 16): what an id that does not resolve to a living person is, as a fact for whoever wrote it: someone
 * who has died or left, a household or a place named where a person belongs, or no one (with the id of a living person of
 * that name, when someone here bears it: models often write a name for an id).
 */
export function unresolvedFact(world: World, id: string) {
  const person = world.people?.[id];
  if (person) return person.name + ' (' + id + ') is no longer living here';
  if (world.households?.[id]) return id + ' is a household, not a person';
  if (world.places?.[id]) return id + ' is a place, not a person';
  const named = Object.values(world.people ?? {}).filter(item => item.alive && item.name.toLowerCase() === id.toLowerCase()).sort((a, b) => a.id.localeCompare(b.id))[0];
  return 'no one here has the id ' + id + (named ? ' (' + named.name + '\u2019s id is ' + named.id + ')' : '');
}
/**
 * A19, A20 (Plumbing, wave 16, profile v18): terms with every id that does not resolve left out, and a fact for each: people
 * not living here (`keep` is never left out: the proposer, or the sponsor at execution), a keeper or heir who is not a
 * living person (left empty, so the Law fallback applies), owners naming no household or person that exists, and output
 * shares naming no household. Place, zone and rule households are not dropped here: cleanTerms refuses those as before.
 * Live v16/v17 centuries: 12% of revisions named a household id or a name as keeper, and claims carried names for ids.
 */
export function dropUnresolved(world: World, keep: string, terms: ActionTerms): { terms: ActionTerms; facts: string[] } {
  const facts: string[] = [];
  const living = (id: string | null | undefined) => !!id && !!world.people?.[id]?.alive;
  const people = terms.people.filter(id => id === keep || living(id));
  for (const id of new Set(terms.people.filter(item => !people.includes(item)))) facts.push(unresolvedFact(world, id));
  const out: ActionTerms = { ...terms, people };
  for (const field of ['keeper', 'heir'] as const) {
    const id = terms[field];
    if (id && !living(id)) { out[field] = null; facts.push('the ' + field + ' you named: ' + unresolvedFact(world, id)); }
  }
  if (terms.owners?.length) {
    const exists = (owner: NonNullable<ActionTerms['owners']>[number]) => owner.kind === 'household' ? !!world.households?.[owner.id] : !!world.people?.[owner.id];
    const owners = terms.owners.filter(exists);
    for (const owner of terms.owners.filter(item => !exists(item))) facts.push('the owner ' + owner.id + ': ' + (owner.kind === 'household' ? 'no household here has that id' : unresolvedFact(world, owner.id)));
    out.owners = owners;
  }
  if (terms.shares?.length) {
    const shares = terms.shares.filter(item => !!world.households?.[item.household]);
    for (const item of terms.shares.filter(share => !world.households?.[share.household])) facts.push('the share for ' + item.household + ': no household here has that id');
    out.shares = shares;
  }
  return { terms: out, facts };
}
const leftOut = (facts: string[]) => 'Left out of your terms: ' + facts.join('; ') + '.';
function cleanTerms(world: World, person: string, termsIn: ActionTerms): { terms?: ActionTerms; problem?: string; dropped?: string[] } {
  // PLUMBING A19 (wave 16, profile v18): ids that do not resolve are left out with a fact instead of refusing the terms (people) or being carried unread (keeper, heir, owners, shares).
  const sanitized = wave16(world) ? dropUnresolved(world, person, termsIn) : null;
  const terms = sanitized?.terms ?? termsIn;
  const dropped = sanitized?.facts.length ? { dropped: sanitized.facts } : {};
  const people = [...new Set([person, ...terms.people])].filter(id => world.people?.[id]?.alive);
  const unknown = terms.people.filter(id => !world.people?.[id]?.alive);
  if (unknown.length) return { problem: 'Unknown or absent people: ' + unknown.join(', ') + '.' };
  if (terms.zone && !st(world).zones[terms.zone]) return { problem: 'Unknown zone ' + terms.zone + '.' };
  if (terms.place && !world.places?.[terms.place]) return { problem: 'Unknown place ' + terms.place + '.' };
  const succession = terms.rule?.kind === 'succession';
  if (succession && !['set_rule', 'change_rule'].includes(terms.verb)) return { problem: 'A succession rule is set with set_rule or change_rule.' };
  if (succession && terms.place) return { problem: 'A succession rule concerns the seats, not a place; leave the place empty.' };
  if (['repair', 'abandon', 'repurpose', 'set_rule', 'change_rule'].includes(terms.verb) && !terms.place && !succession) return { problem: 'Name the place this ' + terms.verb.replace('_', ' ') + ' concerns.' };
  // PLUMBING E30 (profile v7): a repair needs a place that has stood; a planned site or one that never stood has nothing to repair.
  if (terms.verb === 'repair' && terms.place && wave5Consistency(world) && (world.places![terms.place].built === null || world.places![terms.place].neverStood === true))
    return { problem: world.places![terms.place].name + ' (' + terms.place + ') has never stood, so there is nothing there to repair yet.' };
  // PLUMBING E34 (profile v9): a repair needs wear to mend, and one repair of a place at a time.
  const unrepairable = terms.verb === 'repair' && terms.place ? repairProblem(world, terms.place) : null;
  if (unrepairable) return { problem: unrepairable };
  if (['set_rule', 'change_rule'].includes(terms.verb) && !terms.rule) return { problem: 'Give the rule terms (who may use it and how much: some, most or all).' };
  if (terms.verb === 'build' && !terms.zone) return { problem: 'Name a zone for the build.' };
  if (terms.verb === 'claim' && !terms.zone && !terms.place) return { problem: 'Name the zone (or the ownerless place) being claimed.' };
  if (terms.verb === 'claim' && terms.place && !ownerless(world, world.places![terms.place])) return { problem: 'That place still has living owners; ask them instead of claiming it.' };
  if (terms.verb === 'move_household' && !terms.zone && !terms.rule?.households.length) return { problem: 'Name a zone to move to, or the household to join (rule households).' };
  if (terms.rule) for (const house of terms.rule.households) if (!world.households?.[house]) return { problem: 'Unknown household ' + house + '.' };
  for (const side of [terms.offer, terms.want]) if (side && !world.codexResources?.[side.stock]) return { problem: 'Unknown resource ' + side.stock + '.' };
  // E12 (residents): a trade needs someone to trade with: people of another household, or outsiders the world has brought.
  if (terms.verb === 'open_trade') {
    if (!terms.offer && !terms.want) return { problem: 'Say what your household gives (offer) and what it asks for in return (want).' };
    if (!tradeCounterparty(world, person, terms) && !outsidersHere(world, terms.zone).length) return { problem: 'There is no one to trade with: name people of another household, or wait until outsiders come.' };
  }
  return { terms: { ...terms, people }, ...dropped };
}
/**
 * A9 (residents): the explicit `seat` and `heir` fields say what a role action is about. Turns recorded before the fields
 * existed (both absent, not null) fall back to reading the object's wording, so old saves and scripts replay unchanged.
 */
const legacyTerms = (terms: ActionTerms) => terms.seat === undefined && terms.heir === undefined;
// Legacy terms only (both fields absent): the transitional `legacyRoleWords` in settlement-laws.ts (shared with Stream C).
const words_ = (terms: ActionTerms) => terms.object.toLowerCase();
const seatClaim = (terms: ActionTerms) => terms.verb === 'take_role' && (legacyTerms(terms) ? legacyRoleWords.seat.test(words_(terms)) : !!terms.seat);
const aboutSuccession = (terms: ActionTerms) => legacyTerms(terms) ? legacyRoleWords.seat.test(words_(terms)) || legacyRoleWords.heir.test(words_(terms)) : !!terms.seat || !!terms.heir;
/** People whose consent the action needs, other than the proposer. */
export function affectedParties(world: World, person: string, terms: ActionTerms) {
  return jointParties(world, person, terms).parties;
}
/**
 * J5 (Law, wave 13, profile v15): the parties of an initiative and the scope it is decided under. Before v15: the
 * constitution's own (`mustConsent`). From v15 the households the terms touch beyond the people they name are parties
 * too: households named as owners, in the output shares or as the keeper's, households that gave to the place it names,
 * and households its place's access rule names; their voices decide as any affected party does (the `shared` scope). An
 * initiative made in an office the proposer holds (`office`) is the whole settlement's: every household's voice is a
 * party, and a matter of the proposer's own household is decided under the `shared` scope.
 */
export function jointParties(world: World, person: string, terms: ActionTerms): { parties: string[]; scope: ConstitutionScope | null; office: string | null } {
  const base = mustConsent(world, terms, person);
  if (!wave13(world)) return { parties: base, scope: null, office: null };
  const home = world.people?.[person]?.household;
  const houses = new Set<string>();
  for (const owner of terms.owners ?? []) { const house = owner.kind === 'household' ? owner.id : world.people?.[owner.id]?.household; if (house) houses.add(house); }
  for (const item of terms.shares ?? []) houses.add(item.household);
  if (terms.keeper) { const house = world.people?.[terms.keeper]?.household; if (house) houses.add(house); }
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (place) {
    for (const house of Object.keys(place.contributions ?? {})) houses.add(house);
    const rule = place.access ? world.settlementRules?.[place.access] : undefined;
    // LAW J5: the households an access rule in force names are touched by what happens to its place.
    if (rule?.terms && rule.end === null && rule.terms.who === 'named') for (const house of rule.terms.households) houses.add(house);
  }
  // LAW J5 (wave 17, profile v19): amending or ending a rule named by its id touches the households it was made between, its makers living or not.
  const named = namedRule(world, terms);
  if (named) for (const house of [...named.parties.map(id => world.people?.[id]?.household), ...(named.terms?.households ?? [])]) if (house) houses.add(house);
  const office = actingOffice(world, person, terms.office);
  if (office) for (const house of Object.keys(world.households ?? {})) houses.add(house);
  const voices = [...houses].filter(house => house !== home && world.households?.[house]).map(house => core.householdVoice(world, house)).filter((id): id is string => !!id && id !== person);
  const added = voices.filter(id => !base.includes(id));
  const natural = core.scopeOf(world, terms, person);
  // LAW J5: a matter of the proposer's own household that touches other households (or is proposed in an office) is decided under the `shared` scope.
  const scope: ConstitutionScope | null = natural === 'household' && (added.length || office) ? 'shared' : null;
  const deciders = scope ? core.decidersOf(world, core.constitutionOf(world).consent.shared, () => [...new Set([...core.affectedVoices(world, person, terms), ...voices])]) : [];
  return { parties: order(world, [...base, ...voices, ...deciders].filter(id => id !== person)), scope, office };
}
// PLUMBING G4: thread tiers come from fixed rules (any party can escalate with a counter).
export function initialTier(world: World, person: string, terms: ActionTerms | null, kind: Thread['kind']): Tier {
  if (!terms) return 'routine';
  if (kind === 'claim') return 'consequential';
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (terms.rule?.kind === 'succession' || seatClaim(terms)) return 'contested';
  if (place && (ownerless(world, place) || place.owners.some(owner => {
    const ownerPerson = owner.kind === 'person' ? world.people?.[owner.id] : undefined;
    return ownerPerson && !ownerPerson.alive;
  })) && ['set_rule', 'change_rule', 'claim', 'take_role', 'hand_over_role'].includes(terms.verb)) return 'contested';
  if (['take_role', 'hand_over_role'].includes(terms.verb) && aboutSuccession(terms)) return 'contested';
  const shared = place && new Set(ownersHouseholds(place)).size > 1;
  if (['set_rule', 'change_rule'].includes(terms.verb) || shared || (place && !ownersHouseholds(place).includes(world.people![person].household))) return 'consequential';
  return 'routine';
}
const maxTier = (a: Tier, b: Tier) => tierRank[a] >= tierRank[b] ? a : b;
export function roundCap(thread: Thread, thrift: boolean) {
  return thrift && thread.tier === 'consequential' ? thriftConsequentialRounds : roundCaps[thread.tier];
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
    record.recent = [...record.recent, { id, from, kind, text, ...when(draft), revision: record.revisions.at(-1)?.n ?? 0 }].slice(-memoryCaps.threadRecent);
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
/**
 * Parties whose answer the thread waits on (Stream C, H1): the thread's deciders under the constitution (day 0: living
 * voices, i.e. seat holders), anyone who has answered, and callable extra voices. See `votersOf` in settlement-core.ts.
 */
export function consenting(world: World, thread: Thread) {
  return core.votersOf(world, thread);
}
export function openThread(ctx: Ctx, proposer: string, terms: ActionTerms | null, partiesIn: string[], kind: Thread['kind'], topic: string, text: string, claimants?: string[], why?: WhyRecord | null,
  joint?: { scope: ConstitutionScope | null; office: string | null }) {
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
      recent: [], messageCount: 0, produced: {}, ...(claimants ? { claimants } : {}), ...(why ? { why } : {}),
      ...(joint?.scope ? { scope: joint.scope } : {}), ...(joint?.office ? { office: joint.office } : {}),
    };
  });
  threadMessage(ctx, id, proposer, 'open', text || describeTerms(world, terms));
  return id;
}

type Initiative = { person: string; terms: ActionTerms; why: ResidentTurn['why']; pledge?: Pledge | null };
function applyTurn(ctx: Ctx, person: string, turn: ResidentTurn, presented: Map<string, Set<string>>, initiatives: Initiative[], counters: Map<string, { person: string; terms: ActionTerms; text: string }>, allowed = true) {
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
  for (const reply of turn.replies.slice(0, turnCaps.replies)) applyReply(ctx, person, reply, presented, counters);
  if (turn.initiative && !allowed) feedback(ctx, person, 'You have taken your initiative for this year; it can wait until next year.');
  else if (turn.initiative) initiatives.push({ person, terms: turn.initiative, why: turn.why ?? null, ...(turn.pledge ? { pledge: turn.pledge } : {}) });
  // People (P4, P7, P8): a household asked for, newborns named, and who a youth has become.
  if (turn.partner) askPartner(ctx, person, turn.partner);
  if (turn.names?.length) nameChildren(ctx, person, turn.names);
  if (needsFormation(ctx.frozen, person) && comingOfAgeWake(ctx.frozen, person)) formPerson(ctx, person, turn.formation ?? null);
  if (turn.labour) setLabour(ctx, person, turn.labour);
  const seat = w(ctx).people![person].seat;
  if (turn.handover && seat) {
    const handover = turn.handover;
    const heir = handover.heir && handover.heir !== person && w(ctx).people?.[handover.heir]?.alive ? handover.heir : null;
    ctx.journal.emit({ category: 'decision', title: 'Handover words from ' + nameOf(w(ctx), person), detail: handover.message || 'No message.', person, subject: seat, audience: [] }, draft => {
      st(draft).seats[seat].handover = { heir, message: handover.message, promises: handover.promises.slice(0, turnCaps.handoverPromises), year: st(draft).clock.year };
    });
    if (heir && heir !== st(w(ctx)).seats[seat].heir) { nameHeir(ctx, seat, heir, null); markUseful(ctx, person); }
  }
  for (const message of turn.messages.slice(0, turnCaps.messages)) {
    const to = message.to.filter(id => id !== person && w(ctx).people?.[id]?.alive);
    if (!to.length) { feedback(ctx, person, 'A message had no living recipient.'); continue; }
    const talk = message.topic ? talkThread(w(ctx), person, message.topic, order(w(ctx), to.map(id => voiceOf(w(ctx), id)).filter((id): id is string => !!id && id !== person))) : null;
    if (talk?.join) threadMessage(ctx, talk.join, person, 'say', message.text);
    else if (message.topic && !talk?.limited) {
      const parties = order(w(ctx), to.map(id => voiceOf(w(ctx), id)).filter((id): id is string => !!id && id !== person));
      if (parties.length) openThread(ctx, person, null, parties, 'talk', message.topic, message.text);
    } else {
      if (talk?.limited) feedback(ctx, person, 'Talk on "' + message.topic + '" has been opened ' + reopenLimitPerEra + ' times this era; your words were delivered as a message.');
      ctx.journal.emit({ category: 'message', title: nameOf(w(ctx), person) + ' wrote to ' + to.map(id => nameOf(w(ctx), id)).join(', '), detail: message.text, person }, draft => {
        for (const id of to) draft.people![id].memory.inbox = [...draft.people![id].memory.inbox, { from: person, text: message.text, tone: 'neutral' as const, ...when(draft) }].slice(-memoryCaps.inbox);
      });
    }
  }
  if (turn.social && turn.social.to !== person && w(ctx).people?.[turn.social.to]?.alive) {
    const social = turn.social;
    ctx.journal.emit({ category: 'message', title: 'Social message from ' + nameOf(w(ctx), person), detail: social.text + ' (' + social.tone + ')', person }, draft => {
      const recipient = draft.people![social.to];
      recipient.memory.inbox = [...recipient.memory.inbox, { from: person, text: social.text, tone: social.tone, ...when(draft) }].slice(-memoryCaps.inbox);
      const delta = social.tone === 'warm' ? trustStep : social.tone === 'cold' ? -trustStep : 0;
      recipient.memory.relationships[person] = clamp((recipient.memory.relationships[person] ?? 0) + delta, -trustLimit, trustLimit);
    });
  }
  if (turn.note) {
    const note = turn.note;
    ctx.journal.emit({ category: 'decision', title: 'Private note', detail: note.kind + ': ' + note.text, person, audience: [] }, draft => {
      const memory = draft.people![person].memory;
      memory.notes = [...memory.notes, { ...note, year: st(draft).clock.year }].slice(-memoryCaps.notes);
    });
  }
}
/**
 * H2 (wave 2): a resident sets their own household's labour plan when they hold its voice under the constitution
 * (`voiceFor`). An empty list clears the plan (the day-0 default applies again); unknown targets are kept as written and
 * dropped by the season engine. Anyone else's plan is recorded as feedback only.
 */
export function setLabour(ctx: Ctx, person: string, labour: NonNullable<ResidentTurn['labour']>) {
  const world = w(ctx);
  const house = world.people?.[person]?.household;
  if (!house || !world.households?.[house]) return;
  if (voiceFor(world, person) !== person) {
    // W13b (wave 13, profile v15): the fact is told once per person (live v14 run 1 repeated it 275 times).
    if (wave13(world) && world.people![person].agency?.labourTold) return;
    feedback(ctx, person, 'Your household\'s labour plan is set by the person who speaks for it; yours was not recorded.');
    if (wave13(world)) ctx.journal.emit({ category: 'decision', title: 'Labour plan not recorded', detail: nameOf(world, person) + ' does not speak for the household.', person, audience: [] }, draft => {
      draft.people![person].agency = { ...draft.people![person].agency, labourTold: true };
    });
    return;
  }
  const plan = labour.slice(0, turnCaps.labour).map(entry => ({ target: entry.target, share: entry.share }));
  const text = plan.length ? plan.map(entry => entry.share + ' on ' + entry.target).join(', ') : 'cleared';
  ctx.journal.emit({ category: 'decision', title: 'Labour plan for ' + (world.households[house].name ?? house), detail: text, person, subject: house }, draft => {
    const record = draft.households![house];
    if (plan.length) record.labour = plan; else delete record.labour;
  });
  markUseful(ctx, person);
}
export function reopen(ctx: Ctx, threadId: string, reason: string, cause: string | null, raisedBy?: string) {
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
  // J1 (wave 13): an accept or a counter may carry the replier's household's pledge (recorded before the answer, so it rides with it).
  if (reply.pledge && wave13(w(ctx))) {
    // LAW J1: a pledge goes with an answer that takes the work up (an accept or a counter).
    if (reply.kind === 'accept' || reply.kind === 'counter') recordPledge(ctx, person, thread.id, reply.pledge);
    else feedback(ctx, person, 'Your pledge was not recorded: a pledge goes with an accept or a counter.', [thread.id]);
  }
  if (thread.status === 'parked') {
    // Raising an open matter reopens it; the other parties answer next round.
    if (!reopen(ctx, thread.id, nameOf(w(ctx), person) + ' raised the open matter again.', null, person)) { feedback(ctx, person, 'Thread ' + thread.id + ' has been reopened too often this era.', [thread.id]); return; }
    threadMessage(ctx, thread.id, person, reply.kind, reply.text || reply.kind);
    if (reply.kind === 'counter' && reply.terms) {
      const cleaned = cleanTerms(w(ctx), person, reply.terms);
      if (cleaned.dropped) feedback(ctx, person, leftOut(cleaned.dropped), [thread.id]);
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
    if (cleaned.dropped) feedback(ctx, person, leftOut(cleaned.dropped), [thread.id]);
    if (sameTerms(thread.revisions.at(-1)!.terms, cleaned.terms)) {
      // Countering with the terms already on the table is agreeing to them.
      ctx.journal.emit({ category: 'agreement', title: nameOf(w(ctx), person) + ' accepts', detail: thread.topic + ' (a counter with the current terms)', person, subject: thread.id, links: [thread.id] }, draft => {
        draft.threads![thread.id].responses[person] = 'accept';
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
    ctx.journal.emit({ category: 'agreement', title: nameOf(w(ctx), person) + (reply.kind === 'accept' ? ' accepts' : ' declines'), detail: thread.topic, person, subject: thread.id, links: [thread.id] }, draft => {
      draft.threads![thread.id].responses[person] = reply.kind;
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
    thread.seasonRounds = { minute: draft.minute, count: thread.lastRound === draft.minute ? (thread.seasonRounds?.minute === draft.minute ? thread.seasonRounds.count : 1) + 1 : 1 };
    thread.lastRound = draft.minute;
    if (counter) { revise(draft, threadId, counter.person, counter.terms); return; }
    const missing = consenting(draft, thread).filter(id => !thread.responses[id]);
    // Only parties not yet asked about these terms are still awaited; a party who answered has given their position.
    thread.awaiting = missing.filter(id => !presentedParties.has(id));
    // H1/H3: the constitution fields that decide this thread are counted (fired while they are still the day-0 default).
    // LAW K3: count the constitution fields that decided this thread.
    if (core.decides(draft, thread) !== 'open') core.countDecision(draft, thread);
  });
  if (counter) markUseful(ctx, counter.person, 'thread');
  const thread = w(ctx).threads![threadId];
  const latest = thread.revisions.at(-1)!;
  // Stream C (H1): the constitution decides (day 0: unanimity of the voices, any decline refusing a routine thread).
  const decision = counter ? 'open' : core.decides(w(ctx), thread);
  // LAW K3: the constitution's decision closes the thread.
  if (decision === 'agreed') {
    if (latest.terms) for (const id of presentedParties) if (thread.responses[id] === 'accept') markUseful(ctx, id, 'thread');
    return closeThread(ctx, threadId, 'agreed');
  }
  // LAW K3: the constitution's decision closes the thread.
  if (decision === 'refused') return closeThread(ctx, threadId, 'refused');
  const keepGoing = thread.rounds < roundCap(thread, thrift) && thread.awaiting.length > 0 && (!!counter || !core.declineStops(w(ctx), thread) || !Object.values(thread.responses).includes('decline'));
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
    record.recent = record.recent.slice(status === 'parked' ? -memoryCaps.parkedRecent : -1);
    const latestTerms = record.revisions.at(-1)!.terms;
    for (const party of record.parties) {
      const memory = draft.people?.[party]?.memory;
      if (!memory) continue;
      memory.openMatters = status === 'parked' ? [...new Set([...memory.openMatters, threadId])] : memory.openMatters.filter(id => id !== threadId);
      // An agreement is a promise between its parties; keeping or breaking it moves trust.
      if (status === 'agreed' && latestTerms) memory.promises = [...(memory.promises ?? []), { to: record.parties.filter(id => id !== party), text: describeTerms(draft, latestTerms),
        thread: threadId, year: st(draft).clock.year, kept: null }].slice(-memoryCaps.promises);
    }
  });
  const latest = thread.revisions.at(-1)!;
  if (status === 'agreed' && latest.terms) execute(ctx, thread.proposer, latest.terms, threadId);
}const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/^\s*(a|an|the)\s+/, '').trim();
/** Two sets of terms are the same position: same verb, people, place, zone, offer and rule, and the same object wording. */
export function sameTerms(a: ActionTerms | null | undefined, b: ActionTerms | null | undefined) {
  if (!a || !b) return false;
  const key = (terms: ActionTerms) => JSON.stringify([terms.verb, words(terms.object), [...new Set(terms.people)].sort(), terms.zone, terms.place, terms.offer,
    terms.rule ? { ...terms.rule, households: [...terms.rule.households].sort() } : null]);
  return key(a) === key(b);
}

// ---------------------------------------------------------------- a conversation round

function detectConflicts(ctx: Ctx, initiatives: Initiative[]) {
  const world = w(ctx);
  // PLUMBING A19 (wave 16, profile v18): competing claims are opened on the claimants' cleaned terms; terms that cannot be
  // cleaned are no claim (the initiative is refused on its own). Before v18 the claim thread carried the raw terms (live
  // v16/v17: names for ids and a zone for a place, which crashed the claim and the build when the thread was agreed).
  const v18 = wave16(world);
  const cleaned = new Map<Initiative, { terms?: ActionTerms; dropped?: string[] }>(v18 ? initiatives.map(item => [item, cleanTerms(world, item.person, item.terms)]) : []);
  const termsOf = (item: Initiative) => v18 ? cleaned.get(item)?.terms : item.terms;
  const byZone = new Map<string, Initiative[]>();
  for (const item of initiatives) {
    const terms = termsOf(item);
    if (!terms?.zone || !['claim', 'build'].includes(terms.verb)) continue;
    byZone.set(terms.zone, [...(byZone.get(terms.zone) ?? []), item]);
  }
  const conflicted = new Set<Initiative>();
  for (const [zoneId, items] of byZone) {
    const houses = new Set(items.map(item => world.people![item.person].household));
    if (houses.size < conflictHouseholds) continue;
    const zone = st(world).zones[zoneId];
    // Crash guard: initiatives on a zone that does not exist are no conflict (each is refused as an unknown zone).
    if (!zone) continue;
    const free = zone.slots - Object.values(world.places ?? {}).filter(place => place.zone === zoneId && place.status !== 'abandoned').length;
    const claims = items.filter(item => termsOf(item)!.verb === 'claim');
    const contestedClaims = claims.length >= conflictHouseholds && new Set(claims.map(item => world.people![item.person].household)).size >= conflictHouseholds;
    if (!contestedClaims && free >= items.filter(item => termsOf(item)!.verb === 'build').length) continue;
    // G7 (Law, settlement-actions.ts `claimOrder`): competing claimants are ordered by the run's seed per zone, never by seat order.
    const claimants = claimOrder(world, items.map(item => item.person), zoneId);
    const ordered = items.slice().sort((a, b) => claimants.indexOf(a.person) - claimants.indexOf(b.person));
    for (const item of ordered) { conflicted.add(item); markUseful(ctx, item.person); }
    for (const item of ordered) { const dropped = cleaned.get(item)?.dropped; if (dropped) feedback(ctx, item.person, leftOut(dropped)); }
    const first = ordered[0];
    openThread(ctx, first.person, termsOf(first)!, claimants.filter(id => id !== first.person), 'claim', 'Competing claims on the ' + zone.name.toLowerCase(),
      'Conflicting claims: ' + ordered.map(item => nameOf(world, item.person) + ' wants to ' + describeTerms(world, termsOf(item)!)).join('; ') + '. The claimants must settle it.', claimants);
  }
  return initiatives.filter(item => !conflicted.has(item));
}
const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameText = (a: string, b: string) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
/**
 * Checks an initiative's `why` against the proposer's own records (plan section 4b): the cited value, trait, memory, note,
 * promise, handover or relationship must be theirs. The result is recorded; it never decides whether the action happens.
 */
export function checkWhy(world: World, person: string, why: ResidentTurn['why']): WhyRecord {
  if (!why) return { text: '', kind: null, ref: null, valid: false };
  const cites = why.cites;
  const me = world.people![person];
  if (!cites) return { text: why.text, kind: null, ref: null, valid: false };
  const ref = cites.ref;
  const memory = me.memory;
  const valid = cites.kind === 'value' ? me.values.some(value => sameText(value, ref))
    : cites.kind === 'temperament' ? !!me.temperament && (sameText(me.temperament, ref) || norm(ref) === 'temperament')
    : cites.kind === 'trait' ? Object.entries(me.traits ?? {}).some(([trait, text]) => sameText(trait, ref) || sameText(text, ref))
    : cites.kind === 'memory' ? memory.events.some(event => sameText(event, ref)) || memory.notes.some(note => sameText(note.text, ref))
    : cites.kind === 'note' ? memory.notes.some(note => sameText(note.text, ref))
    : cites.kind === 'promise' ? (memory.promises ?? []).some(item => sameText(item.text, ref)) || memory.notes.some(note => note.kind === 'promise' && sameText(note.text, ref))
      || (memory.handover?.promises ?? []).some(item => sameText(item, ref))
    : cites.kind === 'handover' ? !!memory.handover
    : cites.kind === 'relationship' ? ref !== person && (memory.relationships[ref] !== undefined || me.parents.includes(ref) || me.children.includes(ref) || me.agency?.partner === ref)
    : false;
  return { text: why.text, kind: cites.kind, ref, valid };
}
/** Content words of an agreement's text (lower case, no punctuation, no glue words, plural s dropped). */
// PLUMBING A15 (Stream W3-gates): words of two letters or fewer are glue; a trailing s on a longer word is a plural.
const contentWords = (text: string) => new Set(norm(text).split(' ').filter(word => word.length > 2 && !glueWords.has(word)).map(word => word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word));
// PLUMBING A15 (Stream W3-gates): glue words carry no terms, so they never make two agreements look alike or different.
const glueWords = new Set('the and for with our their his her its they them that this then than will may each other who what when from into onto about there here have has had not nor but shall should would could can are was were been being'.split(' '));
/**
 * A15 (Plumbing, wave 3): the agreement or custom in force that a proposed `form_agreement` or `found_custom` restates:
 * the same households are its parties, and at least `reaffirmSimilarity` of the content words are shared (Jaccard).
 * Null when none matches (or for runs recorded before profile v5).
 */
export function nearDuplicateRule(world: World, terms: ActionTerms) {
  // PLUMBING A15: only new agreements and customs can restate one in force; every other verb changes or ends a rule on purpose.
  if (!wave3(world) || !['form_agreement', 'found_custom'].includes(terms.verb)) return null;
  const houses = (people: string[]) => [...new Set(people.map(id => world.people?.[id]?.household).filter((id): id is string => !!id))].sort().join('|');
  const mine = houses(terms.people), words = contentWords(terms.wording ?? terms.object);
  if (!words.size) return null;
  let best: { rule: NonNullable<World['settlementRules']>[string]; similarity: number } | null = null;
  for (const rule of Object.values(world.settlementRules ?? {})) {
    // PLUMBING A15: agreements and customs in force, written by residents (never a world default).
    if (rule.end !== null || rule.engineDefault || !['agreement', 'custom'].includes(rule.kind) || houses(rule.parties) !== mine) continue;
    const theirs = contentWords(rule.text), shared = [...words].filter(word => theirs.has(word)).length;
    const similarity = shared / new Set([...words, ...theirs]).size;
    if (similarity >= reaffirmSimilarity && (!best || similarity > best.similarity)) best = { rule, similarity };
  }
  return best;
}
/** A15: records a restated agreement as reaffirming the one in force (plumbing: no new rule, no thread, nobody decides anything new). */
function reaffirm(ctx: Ctx, person: string, terms: ActionTerms, rule: NonNullable<World['settlementRules']>[string], similarity: number) {
  // PLUMBING A16: an amendment that restates its agreement is told as such (the wording differs, not the outcome).
  const amend = terms.verb === 'amend_agreement';
  // PLUMBING A15: the similarity is shown as a percentage in the journal line only.
  ctx.journal.emit({ category: 'agreement', title: 'Reaffirmed: ' + rule.text, detail: nameOf(w(ctx), person) + ' restated ' + rule.id + ' (' + Math.round(similarity * 100) + '% of the words in common' + (amend ? '' : ', the same households') + '); recorded as reaffirming it, not as ' + (amend ? 'an amendment.' : 'a new agreement.'),
    person, subject: rule.id, links: [rule.id, ...rule.places] }, draft => {
    const record = draft.settlementRules![rule.id];
    record.parties = [...new Set([...record.parties, ...terms.people])];
  });
  // V4 (profile v14): the agreement is named by its id; its words are in the resident's view.
  const named = wave12(w(ctx)) ? rule.id : '"' + rule.text + '" (' + rule.id + ')';
  // PLUMBING A15: the similarity is shown as a percentage in the feedback only.
  feedback(ctx, person, amend ? 'Your amendment says what ' + named + ' already says (' + Math.round(similarity * 100) + '% of the words in common). It was recorded as reaffirming that agreement; it is unchanged.'
    : 'Your proposal restates the agreement already in force between the same households, ' + named + '. It was recorded as reaffirming that agreement, not as a new one.', [rule.id]);
}
/**
 * A21 (Plumbing, wave 17, profile v19): the rule in force an `amend_agreement` or `end_agreement` names by its id in its
 * object. Views name every rule by id, but only its exact wording was matched, so ending one by id recorded a new, ended
 * rule and left the old one in force. Access rules are changed at their place (change_rule), as before.
 */
export function namedRule(world: World, terms: ActionTerms | null) {
  if (!wave17(world) || !terms) return null;
  // PLUMBING A21: the two verbs that concern an existing agreement.
  if (!['amend_agreement', 'end_agreement'].includes(terms.verb)) return null;
  // PLUMBING A21: an id may be followed by more of its own characters in another id, so whole words are compared, less quotes and stops around them.
  const said = terms.object.split(' ').map(word => word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, ''));
  // PLUMBING A21: a resident-made rule in force, other than an access rule.
  return Object.values(world.settlementRules ?? {}).find(rule => rule.end === null && !rule.engineDefault && rule.kind !== 'access' && said.includes(rule.id)) ?? null;
}
/**
 * A16 (Plumbing, profile v9): the agreement or custom in force an `amend_agreement` amends, with the share of content
 * words its wording has in common with it (Jaccard): the closest one on the place the terms name, else the closest
 * anywhere with at least `amendMatch` in common. Null for other verbs, when none matches, or before v9.
 */
export function amendTarget(world: World, terms: ActionTerms) {
  const named = namedRule(world, terms);
  // PLUMBING A21: an amendment naming its rule by id amends that rule; one that gives no new wording restates it (all its words in common).
  if (named && terms.verb === 'amend_agreement') {
    const words = contentWords(terms.wording ?? ''), theirs = contentWords(named.text);
    return { rule: named, similarity: words.size ? [...words].filter(word => theirs.has(word)).length / new Set([...words, ...theirs]).size : 1 };
  }
  // PLUMBING A16: only amendments, and only from profile v9.
  if (!wave7(world) || terms.verb !== 'amend_agreement') return null;
  const words = contentWords(terms.wording ?? terms.object);
  if (!words.size) return null;
  // PLUMBING A16: agreements and customs in force, written by residents.
  const scored = Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null && !rule.engineDefault && ['agreement', 'custom'].includes(rule.kind)).map(rule => {
    const theirs = contentWords(rule.text);
    return { rule, similarity: [...words].filter(word => theirs.has(word)).length / new Set([...words, ...theirs]).size };
  }).sort((a, b) => b.similarity - a.similarity || a.rule.id.localeCompare(b.rule.id));
  return scored.find(item => !!terms.place && item.rule.places.includes(terms.place)) ?? scored.find(item => item.similarity >= amendMatch) ?? null;
}
/** A16 (Plumbing, profile v9): why an agreement takes no new amendment thread now (amended to the era's limit, or an amendment of it is open), else null. */
export function amendBlocked(world: World, ruleId: string) {
  const rule = world.settlementRules![ruleId];
  const era = eraOf(st(world).clock.year);
  const amended = rule.revisions.filter(item => eraOf(item.year) === era).length - (eraOf(rule.start) === era ? 1 : 0);
  if (amended >= reopenLimitPerEra) return '"' + rule.text + '" (' + rule.id + ') has been amended ' + amended + ' times this era; it can be amended again from year ' + (era + 1) * eraYears + '.';
  // PLUMBING A16: an open thread whose current terms amend the same agreement.
  const open = Object.values(world.threads ?? {}).find(thread => thread.status === 'open' && (() => { const terms = thread.revisions.at(-1)?.terms; return !!terms && amendTarget(world, terms)?.rule.id === ruleId; })());
  return open ? 'An amendment of "' + rule.text + '" (' + rule.id + ') is already open in ' + open.id + '; reply there.' : null;
}
/**
 * A16 (Plumbing, profile v9): where a talk message with a topic goes. An open talk thread on the same topic (same words)
 * whose parties include the sender and every recipient takes it as a message (`join`); a topic opened `reopenLimitPerEra`
 * times this era opens no new thread (`limited`: delivered as a plain message). Null before v9 or when neither applies.
 */
function talkThread(world: World, person: string, topic: string, parties: string[]) {
  if (!wave7(world)) return null;
  const key = norm(topic), era = eraOf(st(world).clock.year);
  // PLUMBING A16: talk threads on the same topic, by their normalized words.
  const same = Object.values(world.threads ?? {}).filter(thread => thread.kind === 'talk' && norm(thread.topic) === key).sort((a, b) => a.id.localeCompare(b.id));
  // PLUMBING A16: an open talk thread among the same people.
  const open = same.find(thread => thread.status === 'open' && [person, ...parties].every(id => thread.parties.includes(id)));
  if (open) return { join: open.id, limited: false };
  return same.filter(thread => eraOf(thread.opened.year) === era).length >= reopenLimitPerEra ? { join: null, limited: true } : null;
}
function applyInitiative(ctx: Ctx, person: string, raw: ActionTerms, whyIn: ResidentTurn['why'], pledge?: Pledge | null) {
  const cleaned = cleanTerms(w(ctx), person, raw);
  if (!cleaned.terms) {
    feedback(ctx, person, 'Your initiative was not taken up: ' + cleaned.problem);
    // PLUMBING E34 (wave 13, profile v15): a repair refused as sound (or already under way) uses the year's initiative, as one taken up does.
    if (wave13(w(ctx)) && raw.verb === 'repair' && raw.place && w(ctx).places?.[raw.place] && repairProblem(w(ctx), raw.place)) {
      ctx.journal.emit({ category: 'decision', title: 'Initiative by ' + nameOf(w(ctx), person), detail: 'A repair refused: ' + cleaned.problem, person, audience: [] }, draft => {
        draft.people![person].agency = { ...draft.people![person].agency, initiated: st(draft).clock.year };
      });
    }
    return;
  }
  let terms = cleaned.terms;
  if (cleaned.dropped) feedback(ctx, person, leftOut(cleaned.dropped));
  // PLUMBING A17 (profile v11): teaching that cannot raise anyone's level is refused with the fact; a learner already being taught the skill is left out.
  if (terms.verb === 'teach' && wave9(w(ctx))) {
    const taught = teachingFacts(w(ctx), person, terms);
    if (taught.problem) { feedback(ctx, person, 'Your initiative was not taken up: ' + taught.problem); return; }
    if (taught.facts.length) feedback(ctx, person, 'Your teaching of ' + skillOf(terms.object) + ' leaves some out: ' + taught.facts.join(' '));
    terms = { ...terms, people: [person, ...taught.learners] };
  }
  const duplicate = nearDuplicateRule(w(ctx), terms);
  const why = checkWhy(w(ctx), person, whyIn);
  const seatless = !w(ctx).people![person].seat;
  ctx.journal.emit({ category: 'decision', title: 'Initiative by ' + nameOf(w(ctx), person), detail: (why.text ? 'Why: ' + why.text : 'No reason given') + (why.kind ? ' (cites ' + why.kind + (why.valid ? '' : ', not found in their records') + ')' : ''),
    person, audience: [] }, draft => {
    const agency = agencyOf(draft);
    agency.initiatives++;
    if (seatless) agency.seatless++;
    if (why.valid && why.kind) { agency.cited++; agency.citedBy = { ...agency.citedBy, [why.kind]: (agency.citedBy[why.kind] ?? 0) + 1 }; }
    const record = draft.people![person];
    record.agency = { ...record.agency, initiated: st(draft).clock.year };
  });
  if (duplicate) { reaffirm(ctx, person, terms, duplicate.rule, duplicate.similarity); return; }
  // PLUMBING A16 (profile v9): an amendment that restates the agreement it amends reaffirms it; one already amended to the era's limit, or under amendment, waits.
  const amending = amendTarget(w(ctx), terms);
  if (amending && amending.similarity >= reaffirmSimilarity) { reaffirm(ctx, person, terms, amending.rule, amending.similarity); return; }
  const blocked = amending ? amendBlocked(w(ctx), amending.rule.id) : null;
  if (blocked) { feedback(ctx, person, blocked, [amending!.rule.id]); return; }
  // J4 (wave 13): an office named in the terms counts only when the proposer holds it; otherwise the fact is told and the initiative is their own.
  if (wave13(w(ctx)) && terms.office && !actingOffice(w(ctx), person, terms.office)) {
    const holder = core.officeHolder(w(ctx), terms.office), known = core.constitutionOf(w(ctx)).offices[terms.office];
    feedback(ctx, person, known ? 'You do not hold the office ' + known.name + ' (' + terms.office + '; ' + (holder ? 'held by ' + nameOf(w(ctx), holder) : 'vacant') + '); your initiative was taken as your own.'
      : 'There is no office ' + terms.office + ' in the constitution; your initiative was taken as your own.');
    terms = { ...terms, office: null };
  }
  const joint = jointParties(w(ctx), person, terms);
  const parties = joint.parties;
  markUseful(ctx, person);
  if (!parties.length) {
    ctx.journal.emit({ category: 'decision', title: 'Solo decision by ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), terms) + (why.text ? ' · why: ' + why.text : ''), person }, () => undefined);
    execute(ctx, person, terms, null);
    return;
  }
  const opened = openThread(ctx, person, terms, parties, 'action', terms.verb.replaceAll('_', ' ') + ' ' + (namedRule(w(ctx), terms)?.text ?? terms.object), describeTerms(w(ctx), terms), undefined, why, joint);
  if (pledge) recordPledge(ctx, person, opened, pledge);
}
/**
 * J1 (Law, wave 13, profile v15): a household's pledge to the work in a thread it is party to: stocks paid when the work
 * starts and hands each season while it is built. Only the household's voice pledges; the latest pledge stands, and one
 * that gives nothing withdraws it. It commits only the pledging household, so nobody else's consent changes. Before v15
 * a pledge is not read.
 */
export function recordPledge(ctx: Ctx, person: string, threadId: string, raw: Pledge) {
  const world = w(ctx);
  if (!wave13(world)) return;
  const thread = world.threads?.[threadId];
  if (!thread) return;
  const problem = pledgeProblem(world, person, thread);
  if (problem) { feedback(ctx, person, 'Your pledge was not recorded: ' + problem, [threadId]); return; }
  const { pledge, unknown } = cleanPledge(world, raw);
  if (unknown.length) feedback(ctx, person, 'Your pledge left out unknown resources: ' + unknown.join(', ') + '.', [threadId]);
  const house = world.people![person].household;
  const gives = pledgesSomething(pledge);
  if (!gives && !thread.pledges?.[house]) return;
  ctx.journal.emit({ category: 'agreement', title: (gives ? 'Pledge from ' : 'Pledge withdrawn by ') + core.householdName(world, house), detail: thread.topic + ': ' + describePledge(pledge), person, subject: threadId, links: [threadId, ...thread.places] }, draft => {
    const record = draft.threads![threadId];
    const pledges = { ...record.pledges };
    if (gives) pledges[house] = { ...pledge, by: person, ...when(draft) }; else delete pledges[house];
    record.pledges = pledges;
  });
  markUseful(ctx, person, 'thread');
}
/** Records what the governor deferred (once per thread or wake per season) and a skipped strategic review. */
export function recordPacing(ctx: Ctx, governed: ReturnType<typeof governBusiness>) {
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
export function runRound(ctx: Ctx) {
  const plan = prepareSettlement(ctx.frozen, ctx.number);
  if (plan.kind !== 'round') throw new Error('The scene input is a round but no resident has business.');
  const governed = governBusiness(ctx.frozen);
  const called = new Set(plan.turns.map(turn => turn.person));
  const stale = new Set(staleThreads(ctx.frozen).map(thread => thread.id));
  // A thread has its round when a party it awaits is called (at most once a season), or when it can settle without a call.
  const presented = new Map<string, Set<string>>();
  for (const thread of Object.values(ctx.frozen.threads ?? {})) {
    if (thread.status !== 'open' || !thread.awaiting.length || !threadDue(ctx.frozen, thread)) continue;
    const parties = thread.awaiting.filter(id => called.has(id));
    if (parties.length || stale.has(thread.id)) presented.set(thread.id, new Set(parties));
  }
  const initiatives: Initiative[] = [];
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
    const agency = agencyOf(draft);
    const variety = !!varietyOf(ctx.frozen);
    for (const turn of plan.turns) {
      const person = ctx.frozen.people![turn.person];
      // L4: the effort this person's calls use is recorded at their first turn (runs whose profile has variety).
      if (variety && !person.agency?.style) draft.people![turn.person].agency = { ...draft.people![turn.person].agency, style: { effort: residentEffort(ctx.frozen, turn.person) } };
      const items = governed.raw.filter(item => item.person === turn.person);
      if (person.dying || (!person.seat && comingOfAgeWake(ctx.frozen, turn.person) && exemptLeft(ctx.frozen))) s.exempt = { cap: s.exempt?.cap ?? 0, used: (s.exempt?.used ?? 0) + 1 };
      else if (!person.seat && items.some(item => item.thread) && !items.some(item => item.wake !== undefined || item.cls === 'people')) s.voices = { cap: s.voices?.cap ?? 0, used: (s.voices?.used ?? 0) + 1 };
      // G2: any call counts as the person's yearly review; one with no other business is a standalone call on the people line.
      // Wave 10: a coming of age called from the people line (the exempt pool spent) is charged to it.
      const fromPeopleLine = wave10(ctx.frozen) && !person.seat && comingOfAgeWake(ctx.frozen, turn.person) && !exemptLeft(ctx.frozen)
        && !st(ctx.frozen).wakes.some(item => item.person === turn.person && item.kind !== 'coming_of_age');
      const charge = () => {
        agency.reviews.standalone++;
        if (wave10(ctx.frozen)) agency.reviews = { ...agency.reviews, year: s.clock.year, thisYear: (agency.reviews.year === s.clock.year ? agency.reviews.thisYear ?? 0 : 0) + 1 };
      };
      if (fromPeopleLine && !(reviewOwed(ctx.frozen, turn.person) || (isAdult(ctx.frozen, person) && person.agency?.reviewed !== s.clock.year))) charge();
      if (reviewOwed(ctx.frozen, turn.person) || (isAdult(ctx.frozen, person) && person.agency?.reviewed !== s.clock.year)) {
        if (fromPeopleLine || items.length && items.every(item => item.cls === 'people')) { charge(); } else agency.reviews.folded++;
        draft.people![turn.person].agency = { ...draft.people![turn.person].agency, reviewed: s.clock.year };
      }
    }
  });
  const kindsFor = (person: string) => {
    const kinds = new Set<string>(st(ctx.frozen).wakes.filter(item => item.person === person).map(item => item.kind ?? 'other'));
    if (governed.raw.some(item => item.person === person && (item.cls === 'review' || item.cls === 'people'))) kinds.add('review');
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
    applyTurn(ctx, turn.person, result.value, presented, initiatives, counters, !!record.seat || mayInitiate(ctx.frozen, turn.person));
  }
  const remaining = detectConflicts(ctx, initiatives);
  for (const item of remaining) applyInitiative(ctx, item.person, item.terms, item.why, item.pledge);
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