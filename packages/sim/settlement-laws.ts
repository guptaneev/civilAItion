import { adultAge, eraYears, eventBudgets, reopenLimitPerEra, roundCaps, seasonsPerYear, shareFraction } from '../contracts/settlement.ts';
import type { HazardLevel, Share, Tier } from '../contracts/settlement.ts';
import type { Place } from '../contracts/settlement.ts';

// The settlement's fixed rules: every constant that docs/plan-v3.md section 2 classifies as **Law** (a deliberate,
// fixed rule of the world) or **Plumbing** (clock, budget or replay mechanics that decide no social or physical
// outcome). Each has its inventory row id and a one-line reason; docs/hardcoded-rules.md mirrors this file.
// Constants the plan gives to the world or the residents do NOT belong here: they stay where they are, tagged
// `// HARDCODED <row> -> world|residents`, until streams A, B and C remove them (grep for "HARDCODED").
//
// Editing rules for parallel streams: edit only rows your stream owns, with Edit (never rewrite the file), and keep
// the row id in the comment. The dollar envelopes and governor (section 2h) live in settlement-budget.ts.

// ---------------------------------------------------------------- clock (Plumbing P6)

/** P6 (Plumbing): four seasons a year, 25-year eras and coming of age at 16. Defined in contracts because the viewer reads them. */
export { adultAge, eraYears, seasonsPerYear };
/** P6 (Plumbing): season names for titles and views. */
export const seasonNames = ['spring', 'summer', 'autumn', 'winter'];

// ---------------------------------------------------------------- economy (Stream A: Law E16 to E20, O5, E11 fallback; Plumbing E21)
// Every number the world writes (yields, regrowth, spoilage, costs, upkeep, wear, capacity, vulnerability) lives in the
// codex. These are the fixed rules that apply the codex and keep it honest.

/** E16 (Law): tier counts variety reached, not building count: distinct render families standing plus distinct skills at `techSkillLevel` or above, every `techTierVariety` steps a tier, capped at 3. Copies of one kind never raise it. */
export const techTierVariety = 4;
export const techSkillLevel = 3;
export const techTierMax = 3;
export const techTierOf = (families: number, skills: number) => Math.min(techTierMax, Math.floor(Math.max(0, families - 1 + skills) / techTierVariety));
/** E18 (Law, bodies and labor): people eat the codex resource `food`, one unit per person per season; the 'food' shortfall is about it. */
export const foodResource = 'food';
export const foodShortfall = 'food' as const;
export const foodPerPerson = 1;
/** E18 (Law, labor): how much of a worker each person is: adults 1, youths from 10 and elders from 70 half. */
export const workerShare = (age: number) => age < 10 ? 0 : age < 16 || age >= 70 ? .5 : 1;
/** E18 (Law, routine gathering): workers first gather enough food for this season plus `gatherAheadSeasons` more, then split evenly across the other land resources they can reach. */
export const gatherAheadSeasons = 1;
/**
 * E6 (Law fallback; the movers' terms decide first): people who leave a household take what their move terms name (`offer`:
 * some / most / all of one resource the old household holds). Only when the terms name nothing do they take their
 * per-head share of these resources, and nothing else.
 */
export const moveFallbackResources = [foodResource];
/** E11 (Law fallback until residents' terms say who deposits): owners keep `householdBufferSeasons` of food at home and put the rest in their own places that hold it. */
export const householdBufferSeasons = 2;
/** E10 (Law): a damaged place produces at this fraction and shelters at `damagedShelter`; a place below `wornBelowCondition` is marked damaged. */
export const damagedOutput = .3;
export const damagedShelter = .5;
export const wornBelowCondition = .4;
/** E8 (Law part; the per-kind wear is the world's): exposure adds this share of the kind's wear per exposure step. */
export const exposureWear = .4;
/** E9 (Law): a partial build reaches 60% of its kind's capacity and condition; a partial repair restores half of what a full one would. */
export const outcomeScale = { success: 1, partial: .6, failure: 0 };
export const partialRepair = .5;
/** E17 (Law): conservation and bounds for a world-written kind (section 3b.1): output per season at most `outputMultiple[tier]` times the terrain's wild yield per worker for each worker (plus its inputs), capacity at most `capacityCap[tier]`; a one-off stock effect at most `stockEffectMultiple[tier]` x baseline x people. */
export const kindBounds = { outputMultiple: [2, 3, 4, 5], capacityCap: [40, 80, 140, 200], stockEffectMultiple: [3, 4, 5, 6], maxOperators: 12 };
/** E17 (Law): a ruling the validator rejects this many times stalls its project. */
export const rejectionsToStall = 2;
/** E17 (Law, physics only): an effect whose words name a social thing (an agreement, a rule, a role...) is refused. */
export const namesSocialThing = (words: string, word: string) => new RegExp('\\b' + word + 's?\\b').test(words.replace(/[_:-]/g, ' '));
/** E19 (Law, section 4): a stalled build untouched for this many years is abandoned. */
export const stallAbandonYears = 2;
/** E20 (Law, section 3b.4): sane bounds the monitor checks each year (food per person held in all stocks and places, and any resource per person); a breach held `monitorYears` years asks the world for a correction. */
export const monitorBounds = { foodPerPerson: { low: .25, high: 40 }, resourcePerPerson: { high: 300 }, monitorYears: 2 };
/** E20 (Law): the monitor looks once a year, at the end of the harvest season (autumn), when stores should be fullest. */
export const monitorSeason = 2;
/** P1 (Law modifiers fed by the codex): crowding past shelter raises mortality, each relieved water or sickness shortfall lowers it. */
export const demographyModifiers = { crowdedMortality: 1.3, reliefMortality: .85, relievers: ['water', 'sickness'] as const };
/** E20 (Law): how pressing a stalled build or a place short of inputs reads in a household's shortfalls (0 to 1). */
export const shortfallSeverity = { stalled: .5, lacking: .4 };
/** E21 (Plumbing): odds and condition shown as percentages; amounts rounded to hundredths; a tolerance for float comparisons; the longest object text the cache compares; founding camps ringed around a zone's centre. */
export const percentScale = 100;
export const percent = (value: number) => Math.round(value * percentScale);
export const floorHundredths = (value: number) => Math.floor(value * percentScale) / percentScale;
export const tolerance = 1e-3;
export const objectTextCap = 80;
export const campRing = { radius: 1.2, step: 2.4 };
/** E21 (Plumbing): the season whose end closes the year (upkeep, the monitor, year-end demography). */
export const lastSeason = seasonsPerYear - 1;
/** O5 (Law): shortage withdrawals and shared gathering go in a rotation seeded by the season, never fixed household order. */
export function seededRotation<T>(items: T[], offset: number) {
  if (!items.length) return items;
  const start = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

// ---------------------------------------------------------------- residents' coarse terms (Law A6, A7, A10, A11)

/** A6 (Law): residents speak in some / most / all, never numbers; a share is this fraction of a stock. Defined in contracts (provider schemas use the list). */
export { shareFraction };
/** A6 (Law): an offer of some / most / all of a stock scales a build's capacity. */
export const capacityFactor: Record<Share, number> = { some: .9, most: 1, all: 1.1 };
/** A7 (Law pre-filter): errand words mark an action too small for the five-year test (the digit test is gone; the world may also rule an action too small). Never shown to a model. */
export const tooSmallPattern = /\b(carry|fetch|gather(ing)?|walk|pick up|collect|basket|bucket|armful|one trip|today|tonight|this morning|this afternoon|step|steps|plank|nail)\b/;
/** A7 (Law): social verbs are never too small; the test applies to physical objects only. */
export const tooSmallExemptVerbs = ['set_rule', 'change_rule', 'form_agreement', 'amend_agreement', 'end_agreement', 'take_role', 'hand_over_role', 'refuse_role', 'teach', 'claim', 'found_custom', 'move_household', 'abandon'];
/** A10 (Law part: the bonus size; which skills matter is world-owned): +4 success points per skill level above 1, capped at 12. */
export const skillBonusPerLevel = 4;
export const skillBonusCap = 12;
/** A11 (Law): offering more of a stock moves 0 / 2 / 4 points into success. */
export const offerBonus: Record<Share, number> = { some: 0, most: 2, all: 4 };
/** E9-adjacent (Law): a repair loses up to 10 success points for poor condition. */
export const repairConditionPenalty = 10;

// ---------------------------------------------------------------- governance (Law G2, G3, G6; Plumbing G4, G5)

/** G2 (Plumbing, for cost): thread replies by adults without a seat (extra voices), 100 a century. Their yearly review is separate (below). */
export const voicesCap = (years: number) => Math.max(1, Math.round(100 * years / 100));
/**
 * G2 (Law): every adult gets a yearly review, a call in which they may take one initiative. Any call a person gets in a
 * year counts as their review (it rides along for free); a person not called by their review season gets a call of
 * their own from the "people" budget line. Seat holders take initiatives in any turn, as before.
 */
export const yearlyReview = { initiativesPerYear: 1 };
/**
 * G2 (Plumbing): yearly reviews fall due in the first season of the year, together with the strategic reviews and the
 * world turn, so they share one round (calls in a round run in parallel) instead of adding a round each. Reviews the
 * governor defers roll on to later seasons of the same year.
 */
export const yearlyReviewSeason = 0;
/** G2 (Plumbing, for cost): standalone yearly-review calls from the people line, 600 a century (about 6 a year); folded reviews are free. */
export const peopleReviewCap = (years: number) => Math.max(4, Math.round(600 * years / 100));
/** G2 (Law): a physical shortfall that lasts this many seasons in a row wakes the household's voice. */
export const shortfallWakeSeasons = 2;
/** A2 (Plumbing): after a too-small initiative the engine re-asks once a season, with the household's own shortfalls (never examples). */
export const repromptPerSeason = 1;
/** G2 / P8 (Plumbing): exempt turns (a dying holder's last turn, a youth's coming of age), 50 a century. */
export const exemptCap = (years: number) => Math.max(2, Math.round(50 * years / 100));
/** G3 (Law fallback, residents may override with a succession rule): the world default for a seat with no living named heir. */
export const successionDefaultText = 'When a seat holder dies with no living named heir, the seat passes to the oldest adult of their household (world default until residents decide otherwise).';
/** G4 (Plumbing): thread tiers, ordered so a thread only escalates. */
export const tierRank: Record<Tier, number> = { routine: 0, consequential: 1, contested: 2 };
/** G5 (Plumbing): round caps per tier (1 / 3 / 5) and reopenings per era (4). Defined in contracts (the views and viewer show them). */
export { reopenLimitPerEra, roundCaps };
/** G5 (Plumbing): conversation rounds per season scene before the season advances. */
export const maxRoundsPerSeason = 6;
/** G5 (Plumbing): thrift caps a consequential thread at 2 rounds. */
export const thriftConsequentialRounds = 2;
/** G5 (Plumbing): rounds a thread may run inside one season. Consequential and contested disputes settle "the same afternoon"; routine threads get one. */
export const threadRoundsPerSeason: Record<Tier, number> = { routine: 1, consequential: 3, contested: 3 };
/** G6 (Law): a warm or cold social message moves trust by 1, and trust stays within -5..5. A broken upkeep promise also costs 1. */
export const trustStep = 1;
export const trustLimit = 5;

// ---------------------------------------------------------------- rules, institutions and seats (Stream C: Law O1, O2, O4, G7; Plumbing G1, A13)

/** G1 (Plumbing, for cost): residents may create seats by a contested thread or a compiled governance rule, up to 12 seats in all. */
export const seatCap = 12;
/** Plumbing: a rule's compile request is retried once after a failed world call, then recorded as failed. */
export const compileAttempts = 2;
/** Plumbing: each rule keeps its last 24 applications of compiled effects in state; the journal keeps them all. */
export const appliedLogCap = 24;
/** A4 (Plumbing): the provider's size limits on action terms (object text, people) and a thread topic quoting a rule; longer text is cut, never refused. */
export const termsLimits = { object: 160, people: 8, topic: 60 };
/** Plumbing: stock amounts below this are rounding noise, so a source that falls short by less has paid in full. */
export const stockEpsilon = .001;
/** Plumbing: a successor's handover carries at most 8 promises, so a view stays small. */
export const handoverPromiseCap = 8;
/** Plumbing: where a new place is drawn in its zone (a golden-angle spiral around the zone centre, seeded per zone); layout only, no outcome. */
export const placeLayout = { angle: 2.399963, offsets: 628, offsetScale: 100, radius: 1.6, step: 1.3 };
/** E14 (Plumbing, render only): the family a planned site is drawn as until its world ruling names the kind (applyRuling overwrites it). */
export const plannedRenderFamily = 'workshop' as const;
/** Law (P9 modifier by residents): a compiled teaching-speed factor must lie in 0.5..2; it divides the seasons the world ruled teaching a skill takes (at least one). */
export const teachingSpeedRange = { min: .5, max: 2 };
/** A4 (Plumbing): a taught skill's name is cut to the schema's 40 characters (skills are names, compared in lower case). */
export const skillNameCap = 40;
/**
 * A8, A9 (Plumbing, replay of old terms only): only when terms predate the explicit keeper / heir / seat fields (the
 * fields are absent, not null) are keeping, heir and seat roles read from the role's words. A live rules '4' turn always
 * carries the fields (the provider schema fills absent ones with null), so it never reaches these words; only scripted
 * terms written before the fields do. Remove once no script or recorded rules '4' turn lacks them.
 */
export const legacyRoleWords = { keeper: /\b(maint\w*|upkeep|keep\w*|care\w*|tend\w*|steward\w*|warden)\b/, heir: /\b(heir|successor|succession|inherit\w*)\b/,
  seat: /\bseat\b/, seatId: /seat-[a-z0-9]+(?:-[a-z0-9]+)*/ };
/** Law (O1, O2, O6 fallbacks; the rule lives in settlement-actions.ts `ownershipFromTerms`): silent build terms -> the sponsor's household owns, the sponsor keeps, output splits evenly. */
export const ownershipFallback = 'When the build terms name no owners, keeper or shares, the sponsor’s household owns the place, the sponsor keeps it, and its output is split evenly among the owners.';

// ---------------------------------------------------------------- people (Law P1, P2, P5)

/** P1 (Law base; codex places that relieve shortfalls may lower it later): yearly chance of death by age, raised by hunger and by having no carer. */
export function mortality(age: number, shortSeasons: number, alone: boolean) {
  const base = age < 1 ? .03 : age < 5 ? .01 : age < 50 ? .004 : age < 60 ? .012 : age < 70 ? .03 : age < 80 ? .08 : .2;
  const hunger = 1 + (age < 5 || age >= 60 ? .6 : .3) * Math.min(4, shortSeasons);
  const care = alone && (age < 10 || age >= 70) ? 1.5 : 1;
  return Math.min(.9, base * hunger * care);
}
/** P1 (Law): carers are adults under 70. */
export const carerMaxAge = 70;
/** P2 (Law base with codex modifiers later): 25% a year per couple, times 0.3 to 0.7 with hunger, times 0.35 when crowded. */
export const birthChance = (shortSeasons: number, crowded: boolean) => .25 * (shortSeasons >= 2 ? .3 : shortSeasons === 1 ? .7 : 1) * (crowded ? .35 : 1);
/**
 * P5 (Law base): seatless adults up to 40 may leave after 3 short seasons (20% a year) or when crowded past housing + 2 (10%).
 * Someone with a role, or who took an initiative this year, is tied to the place: their chance is halved (`engagedFactor`).
 */
export const departure = { maxAge: 40, hungerSeasons: 3, hungerChance: .2, crowdChance: .1, crowdMargin: 2, engagedFactor: .5 };
/** P4 (Law fallback): when nobody has chosen, an unrelated pair aged 18 to 45 sharing a household counts as a couple for births. Residents' own choice (both asking) comes first. */
export const autoCouple = { minAge: 18, maxAge: 45 };
/**
 * P8 (Law fallback, when the youth's coming-of-age call does not happen or forms nothing): values, temperament and traits
 * come from the parents (and a teacher), picked by seeded draw, with provenance. At most this many values.
 */
export const inheritance = { values: 3, teacherValues: 1 };
/** P8 (Law): household skills pass by apprenticeship at coming of age, at this level (teacher: the household adult who holds it). */
export const apprenticeLevel = 1;
/** P1 / P5 (Law): a death cause reads hunger from 2 short seasons and old age from 60. */
export const causeAges = { hungerSeasons: 2, old: 60, child: 5 };

// ---------------------------------------------------------------- world events (Law W4, W5; Plumbing W7)

/** W5 (Law formula; the event's reach and size and each kind's vulnerability are the world's): damage chance = severity x reach x 10 x (1.6 - condition) x vulnerability, capped at 95. Reach: a place's exposure ('exposed'), at least 1 ('all'), or 0 ('none'). */
export function damageChance(reach: 'exposed' | 'all' | 'none', severity: number, place: Place, vulnerability = 1) {
  const exposure = reach === 'exposed' ? place.exposure : reach === 'all' ? Math.max(1, place.exposure) : 0;
  if (!exposure || vulnerability <= 0) return 0;
  return Math.max(0, Math.min(95, Math.round(severity * exposure * 10 * (1.6 - place.condition) * vulnerability)));
}
/** W2 (Law: severity caps; effects inside them are the world's): by severity 1 / 2 / 3, the most condition a hit takes, the lowest modifier factor and its longest run, the most a household gains or the largest fraction it loses, and the most newcomers. */
export const severityCaps = { damage: [0, .35, .5, .65], factor: [1, .6, .3, 0], maxFactor: 2, seasons: [0, 2, 4, 6], gain: [0, 2, 4, 6], loss: [0, .25, .5, .75], arrivals: [0, 3, 4, 6] };
/** W4 (Law part: the threshold; the damage size is world-owned): a place hit below 30% condition is destroyed. */
export const destroyBelowCondition = .3;
/** W7 (Plumbing, the player's hazard setting): events per century, calm 5 / normal 12 / harsh 25, scaled to the horizon. */
export function eventBudget(hazard: HazardLevel, years: number) {
  return Math.max(1, Math.round(eventBudgets[hazard] * years / 100));
}
/** W7 (Plumbing): events per world turn, 2 when harsh. */
export const eventsPerTurn = (hazard: HazardLevel) => hazard === 'harsh' ? 2 : 1;

// ---------------------------------------------------------------- scheduling (Plumbing)

/** Plumbing: strategic reviews every 2 years, every 4 under thrift. */
export const reviewEvery = (thrift: boolean) => thrift ? 4 : 2;
/** Plumbing: world turns every 2 years, plus era boundaries. */
export const worldTurnEveryYears = 2;
/** Plumbing: quiet seasons batch into one scene, at most 8. */
export const maxBatchSeasons = 8;
/** V1 (Plumbing): a place keeps its last 60 history lines in state so saves and views stay small; the full history is in the journal, and nothing reads a trimmed line to decide an outcome. */
export const historyCap = 60;

// ---------------------------------------------------------------- views (Plumbing V1)

/** V1 (Plumbing; Stream B re-ranks by relevance): how many of each list a resident's view shows, so a view stays far under 40 KB. */
export const viewCaps = { places: 24, rules: 16, households: 16, members: 12, threads: 8, openMatters: 6, projects: 6, worldTurnPlaces: 30, recentEvents: 6,
  shortfalls: 6, influences: 8, shapedBy: 6 };
/**
 * V1 (Plumbing): relevance order for the lists a resident sees, highest first. A place the person's household owns, one
 * they inherited (built before them or by the person they took over from), one they keep, one their household may use,
 * one in their zone; ties keep the oldest first so founder-era places stay in view. Rules rank the same way by the places
 * and households they name.
 */
export const relevanceWeights = { owned: 16, inherited: 8, kept: 4, used: 2, nearby: 1 };
/** V1 (Plumbing): how much of each memory a person keeps in state (the journal keeps everything), so state stays small. */
export const memoryCaps = { inbox: 6, notes: 12, promises: 8, threadRecent: 12, parkedRecent: 6, influences: 16 };
/** A4 (Plumbing): how much of one resident turn the engine reads (the turn schema caps the same). */
export const turnCaps = { replies: 8, messages: 3, handoverPromises: 4, formationValues: 4, formationTraits: 6 };
/** P1, P2, P5 (Plumbing): seeded chances resolve in steps of 1/10000. */
export const chanceResolution = 10000;
/** G7 (Plumbing): a zone has a conflict only when claimants from this many households want it. */
export const conflictHouseholds = 2;
