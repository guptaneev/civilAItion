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

// ---------------------------------------------------------------- economy (Law E16)

/** E16 (Law, to be redefined by Stream A): tech tier = standing places / 4, capped at 3. Plan: tier from distinct render families and skills, not count. */
export const techTierPlaces = 4;
export const techTierMax = 3;

// ---------------------------------------------------------------- residents' coarse terms (Law A6, A7, A10, A11)

/** A6 (Law): residents speak in some / most / all, never numbers; a share is this fraction of a stock. Defined in contracts (provider schemas use the list). */
export { shareFraction };
/** A6 (Law): an offer of some / most / all of a stock scales a build's capacity. */
export const capacityFactor: Record<Share, number> = { some: .9, most: 1, all: 1.1 };
/** A7 (Law pre-filter): errand words (or any digit) mark an action too small for the five-year test. Plan: drop the digit test (Stream B). */
export const tooSmallPattern = /\b(carry|fetch|gather(ing)?|walk|pick up|collect|basket|bucket|armful|one trip|today|tonight|this morning|this afternoon|step|steps|plank|nail)\b|\d/;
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

/** G2 (Law, to be replaced by Stream B's yearly initiative for every adult): extra-voice turns for adults without a seat, 100 a century. */
export const voicesCap = (years: number) => Math.max(1, Math.round(100 * years / 100));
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
/** G6 (Law): a warm or cold social message moves trust by 1, and trust stays within -5..5. A broken upkeep promise also costs 1. */
export const trustStep = 1;
export const trustLimit = 5;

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
/** P5 (Law base): seatless adults up to 40 may leave after 3 short seasons (20% a year) or when crowded past housing + 2 (10%). */
export const departure = { maxAge: 40, hungerSeasons: 3, hungerChance: .2, crowdChance: .1, crowdMargin: 2 };
/** P1 / P5 (Law): a death cause reads hunger from 2 short seasons and old age from 60. */
export const causeAges = { hungerSeasons: 2, old: 60, child: 5 };

// ---------------------------------------------------------------- world events (Law W4, W5; Plumbing W7)

/** W5 (Law formula; Stream A adds per-kind vulnerability): damage chance = severity x exposure x 10 x (1.6 - condition), capped at 95. Fire exposure is 2, storms at least 1; drought and blight never damage places. */
export function damageChance(kind: string, severity: number, place: Place) {
  const exposure = kind === 'flood' ? place.exposure : kind === 'storm' ? Math.max(1, place.exposure) : kind === 'fire' ? 2 : 0;
  if (!exposure) return 0;
  return Math.max(0, Math.min(95, Math.round(severity * exposure * 10 * (1.6 - place.condition))));
}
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
/** Plumbing: a place keeps its last 60 history lines in state (the full history is in the journal). */
export const historyCap = 60;

// ---------------------------------------------------------------- views (Plumbing V1)

/** V1 (Plumbing; Stream B re-ranks by relevance): how many of each list a resident's view shows, so a view stays far under 40 KB. */
export const viewCaps = { places: 24, rules: 16, households: 16, members: 12, threads: 8, openMatters: 6, projects: 6, worldTurnPlaces: 30, recentEvents: 6 };
