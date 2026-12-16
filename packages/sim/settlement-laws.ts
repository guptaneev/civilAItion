import { adultAge, eraYears, eventBudgets, reopenLimitPerEra, roundCaps, seasonsPerYear, shareFraction } from '../contracts/settlement.ts';
import type { Constitution, ConsentRule, HazardLevel, Share, Tier } from '../contracts/settlement.ts';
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
/**
 * E18 (Law, labelled day-0 default; residents replace it with a household labour plan, H2): a household with no plan puts
 * the workers its running places need on them and gathers food with the rest; any other resource is gathered only when
 * a plan names it. No gather-ahead cap. Counted in
 * `settlement.fallbacks.E18` every household-season (`settlement-economy.ts` `allocateLabour`).
 */
export const labourDefault = 'Until a household sets its own labour plan, its hands tend the places it runs and gather food with the rest; nothing else is gathered unless a plan names it.';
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
/**
 * E29 (Law, wave 4): before a validator rejection counts toward `rejectionsToStall`, the world is asked again this many
 * times with the exact problems and its rejected answer in the ruling view (the next season scene), so it can repair the
 * ruling. Each repair ask is counted in `settlement.counters.rulingRepairs`. Provider failures are not repairs (M5).
 */
export const rulingRepairs = 1;
/** E29 (Plumbing): a stall line quotes at most this many characters of the validator's problems. */
export const stallReasonCap = 200;
/** E17 (Law, physics only): an effect whose words name a social thing (an agreement, a rule, a role...) is refused. */
export const namesSocialThing = (words: string, word: string) => new RegExp('\\b' + word + 's?\\b').test(words.replace(/[_:-]/g, ' '));
/** E19 (Law, section 4): a stalled build untouched for this many years is abandoned. */
export const stallAbandonYears = 2;
/** E20 (Law, section 3b.4): sane bounds the monitor checks each year (food per person held in all stocks and places, and any resource per person); a breach held `monitorYears` years asks the world for a correction. */
export const monitorBounds = { foodPerPerson: { low: .25, high: 40 }, resourcePerPerson: { high: 300 }, monitorYears: 2 };
/**
 * E22 (Law, wave 2, the treadmill monitor): once a year the monitor looks back `years` years. If one verb on one kind (or
 * object) is more than `initiativeShare` of the initiatives taken (at least `minInitiatives` of them), or one resource
 * blocks more than `stalledShare` of the builds that stalled (at least `minStalled`), it asks the world for a physics
 * correction (regrowth, availability, upkeep, wear), never telling residents what to do. One request per metric per window.
 */
export const treadmillBounds = { years: 2, initiativeShare: .3, minInitiatives: 6, stalledShare: .5, minStalled: 4, metric: 'treadmill: ' };
/**
 * E23 (Law, wave 2): founding conditions are the world's (a world call at run creation writes resources, regrowth, the
 * founding camp and starting stocks, for presets too); a preset's numbers are a labelled fallback, counted in
 * `settlement.fallbacks.E23` when used. Whoever writes them, the camps' yearly upkeep of a resource may take at most
 * 1 / `foundingUpkeepCover` of its yearly regrowth.
 */
export const foundingUpkeepCover = 2;
/**
 * E26 (Law, wave 3, founding survivability): the land the founders arrive on is survivable with effort, the way real
 * places are. A world-written founding must let the founding population feed itself under the day-0 labour default (E18:
 * every worker gathers food) for a full year from its starting food: what the workers gather over the year (seasonal
 * yields, the zone pools and regrowth) must be at least `margin` times what everyone eats, and no season may end with
 * the food stock (after eating and spoilage) below zero. A founding that fails is refused with the reason and re-asked
 * up to three times (live runs showed the world needing more than one repair); then the preset's numbers apply (the counted E23 fallback). It never decides what anyone builds.
 */
export const foundingSurvival = { margin: 1.25, retries: 3 };
/**
 * E27 (Law, wave 3): a kind's `skills` (the world's) are the skills that help build it and work it. A running place's
 * output rises by `perLevel` for each level above 1 of the best such skill among the household that runs it, at most
 * `cap`; teaching the skill is how residents raise it. The bonus size is a law; which skills count is the world's.
 */
export const skillOutput = { perLevel: .1, cap: .3 };
/**
 * E28 (Law, wave 3): a monitor correction must address the breached metric: it may change only the resources the breach
 * concerns (food per person: food; X per person: X; a treadmill: the resources it names) or kinds that make, take, cost or
 * are named by it, and must change a number; otherwise it is declined with the reason. These are the fields a correction
 * of a kind may change; the breach records the revisions that addressed it.
 */
export const correctionFields = { kind: ['outputs', 'inputs', 'upkeep', 'wear', 'capacity'], resource: ['regrowth', 'wild', 'spoilage'] } as const;
/** E20 (Law): the monitor looks once a year, at the end of the harvest season (autumn), when stores should be fullest. */
export const monitorSeason = 2;
/** P1 (Law modifier fed by the codex): crowding past shelter raises mortality. (L3, wave 2: the fixed water and sickness relievers are gone; nothing computes those needs.) */
export const demographyModifiers = { crowdedMortality: 1.3 };
/** E20 (Law): how pressing a stalled build or a place short of inputs reads in a household's shortfalls (0 to 1). */
export const shortfallSeverity = { stalled: .5, lacking: .4 };
/** E21 (Plumbing): odds and condition shown as percentages; amounts rounded to hundredths; a tolerance for float comparisons; the longest object text the cache compares; founding camps ringed around a zone's centre. */
export const percentScale = 100;
export const percent = (value: number) => Math.round(value * percentScale);
export const floorHundredths = (value: number) => Math.floor(value * percentScale) / percentScale;
export const tolerance = 1e-3;
export const objectTextCap = 80;
export const campRing = { radius: 1.2, step: 2.4 };
/** V2 (Plumbing, M5 wave 2): a world view carries at most this many codex kinds with their numbers, most relevant first (the rest by id only), so it stays under the 40 KB provider cap at any codex size. */
export const worldViewKinds = 32;
/** V2 (Plumbing, M5): how a world view orders kinds (display only): named by the request, standing near or owned by those concerned, sharing a word (of at least `minWord` letters) with the object, then how many stand (counted up to `standingCap`). */
export const kindRank = { named: 1000, near: 100, owned: 100, word: 50, standingCap: 49, minWord: 3 };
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
// A6 part (removed, wave 2, L3): an offer no longer scales a build's capacity; the kind's capacity is the world's.
// A7 (removed, wave 2): no errand-word pattern. Whether an action is too small for the five-year test is the world's ruling.
/** A10 (Law part: the bonus size; which skills matter is world-owned): +4 success points per skill level above 1, capped at 12. */
export const skillBonusPerLevel = 4;
export const skillBonusCap = 12;
// A11 (removed, wave 2, L3): offering more of a stock no longer moves the odds; the world rules what a cost buys.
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
/**
 * G2 (Plumbing, for cost; wave 10, profile v12): the people line becomes a yearly rate: standalone review calls a year
 * (coming of age called from it once the exempt pool is spent included) up to the even pace of `peopleReviewCap`, or one
 * for every three adults without a seat when that is more. Live century2 (v11): the fixed 600 a century ran out (596 and
 * 549 used) while seatless adults grew to 45 to 60, so later generations got 0.3 to 1 call a year against the founders' 2.
 * From v12 standalone reviews also ride along with rounds that happen anyway (no round of their own before the year's last
 * season), so the extra calls add almost no wall clock; their dollars stay under the pacing governor.
 */
export const peopleLine = (years: number, cap: number, seatlessAdults: number) => Math.max(Math.ceil(cap / Math.max(1, years)), Math.ceil(seatlessAdults / 3));
/** G2 (Law): a physical shortfall that lasts this many seasons in a row wakes the household's voice. */
export const shortfallWakeSeasons = 2;
/** G2 / P8 (Plumbing): exempt turns (a dying holder's last turn, a youth's coming of age), 50 a century. */
export const exemptCap = (years: number) => Math.max(2, Math.round(50 * years / 100));
/** G3 (Law fallback, residents may override with a succession rule): the world default for a seat with no living named heir. */
export const successionDefaultText = 'When a seat holder dies with no living named heir, the seat passes to the oldest adult of their household (world default until residents decide otherwise).';
// ---------------------------------------------------------------- the day-0 constitution (Law fallback rows K1..K7, G3; Stream C)
// Residents change every field below by a compiled rule of kind `constitution` that passes under the `constitution`
// scope. Until they do, each field is a labelled day-0 default, listed in `Constitution.defaults`, and every decision it
// makes is counted with `countFallback` (settlement-core.ts) under its row.

const everyParty: ConsentRule = { deciders: 'parties', group: null, threshold: 'all', share: null, office: null };
const everySeat: ConsentRule = { deciders: 'seats', group: null, threshold: 'all', share: null, office: null };
/**
 * K1..K7 and G3 (Law fallbacks): the decision procedure before residents change it. K1 every adult may initiate; K2 an
 * initiative by someone who is not their household's voice needs that voice's consent; K3 own-household, shared and
 * rule decisions need every party's voice (any decline refuses a routine thread); K4 a household's seat holder speaks
 * for it; K5 seats need every seat holder; K6 a household with no voice may petition for a seat, granted by a majority
 * of seat holders (so arrivals are never locked out by one holder); K7 the constitution changes only with every seat
 * holder; G3 seats are hereditary (named heir, else the succession rule's default). Reason: this is the rules-3
 * procedure, kept only as the starting point the residents can rewrite.
 */
export const dayZeroConstitution: Constitution = {
  version: 0,
  initiate: { who: 'adults', group: null, householdConsent: true },
  consent: { household: everyParty, shared: everyParty, rules: everyParty, seats: everySeat, constitution: everySeat,
    petition: { deciders: 'seats', group: null, threshold: 'majority', share: null, office: null } },
  voice: 'seat',
  groups: {}, offices: {},
  petitions: true,
  succession: { kind: 'hereditary', office: null, text: successionDefaultText },
  defaults: ['initiate.who', 'initiate.householdConsent', 'consent.household', 'consent.shared', 'consent.rules', 'consent.seats', 'consent.petition', 'consent.constitution', 'voice', 'petitions', 'succession'],
  history: [],
};
/** K1..K7, G3 (Law): the inventory row that counts each day-0 field when it decides something. */
export const constitutionRows: Record<string, string> = {
  'initiate.who': 'K1', 'initiate.householdConsent': 'K2', 'consent.household': 'K3', 'consent.shared': 'K3', 'consent.rules': 'K3', voice: 'K4',
  'consent.seats': 'K5', 'consent.petition': 'K6', petitions: 'K6', 'consent.constitution': 'K7', succession: 'G3',
};
/** K3 (Law): a majority is more than this share of the deciders who count. */
export const majorityShare = 0.5;
/** G4 (Plumbing): thread tiers, ordered so a thread only escalates. */
export const tierRank: Record<Tier, number> = { routine: 0, consequential: 1, contested: 2 };
/** G5 (Plumbing): round caps per tier (1 / 3 / 5) and reopenings per era (4). Defined in contracts (the views and viewer show them). */
export { reopenLimitPerEra, roundCaps };
/**
 * G5 (Plumbing): conversation rounds per season scene before the season advances. Wave 2 (wall clock): 4, down from 6:
 * one round for the season's business plus up to three thread rounds (a contested thread still settles within the
 * season); what is left rides along with the next season's first round. Offline (chatty fake residents, 2 seeds x 25
 * years) this cut sequential call batches per century by about 22% and calls by 13%.
 */
export const maxRoundsPerSeason = 4;
/** G5 (Plumbing): thrift caps a consequential thread at 2 rounds. */
export const thriftConsequentialRounds = 2;
/** G5 (Plumbing): rounds a thread may run inside one season. Consequential and contested disputes settle "the same afternoon"; routine threads get one. */
export const threadRoundsPerSeason: Record<Tier, number> = { routine: 1, consequential: 3, contested: 3 };
/** A15 (Plumbing): runs recorded from this behavior-profile version on use the wave-3 reaffirmation, so older saves replay unchanged. */
export const wave3ProfileVersion = 5;
/**
 * E29 (Plumbing): runs recorded from this behavior-profile version on use the wave-4 world-ruling rules (repair asks,
 * stock effects that name the sponsor's household, the stall line naming the problems, never-built sites marked as
 * such), so older saves replay unchanged.
 */
export const wave4ProfileVersion = 6;
/**
 * E30 (Plumbing): runs recorded from this behavior-profile version on keep projects, places and their histories in
 * agreement (open projects close with an abandoned site, stalls are told on the site they concern, a repair that
 * restores a ruin brings it back into use, only a site's own build can abandon a planned site, a repair needs a place
 * that has stood, one "abandoned site" moment per site), so older saves replay unchanged.
 */
export const wave5ProfileVersion = 7;
/**
 * E32 (Plumbing): runs recorded from this behavior-profile version on show households the facts that connect a stalled
 * project to labour and trade (what each resource target holds and what the household's own stalled projects need of it;
 * for a missing resource, where it grows, how many of the household's hands gather it, and which households hold it
 * beyond their own projects' needs), show the world the population trend, and have E22's treadmill monitor count a build
 * folded into a stalled one by what the stalled one still waits on; E33: an agreed project stalled for materials resumes
 * once its builders hold the cost. Older saves replay unchanged.
 */
export const wave6ProfileVersion = 8;
/**
 * A16, E34, E35, E36, P10, P11, P12 (Plumbing, version switch): runs recorded from this behavior-profile version on use
 * the wave-7 rules (amendments converge on the agreement they amend, a repair needs wear and joins an open repair of the
 * same place, a repair-treadmill correction eases the burden, upkeep paid in part mends in part, single adults pair across
 * households, shelter that several households own is split among them, and views show the people facts), so older saves
 * replay unchanged.
 */
export const wave7ProfileVersion = 9;
/**
 * E37 (Plumbing, version switch): runs recorded from this behavior-profile version on have agreed work draw hands (a
 * household party to an agreed project stalled for materials puts a share of its hands left after subsistence on the
 * missing material), so older saves replay unchanged.
 */
export const wave8ProfileVersion = 10;
/**
 * W7, P13, P14, P15, A17, A18 (Plumbing, version switch): runs recorded from this behavior-profile version on use the
 * wave-9 rules (the event budget paced across eras, household founding facts and the crowded-household split, practice,
 * teaching that cannot raise a level is refused and identical teachings converge, unique names and values at coming of
 * age, rule wordings compared normalized), so older saves replay unchanged.
 */
export const wave9ProfileVersion = 11;
/**
 * Wave 10 (Plumbing, version switch): runs recorded from this behavior-profile version on use the wave-10 rules (pacing of
 * thread replies across seasons and merged resident calls for a faster live century, and the economy's wave-10 changes),
 * so older saves replay unchanged. Gate any behaviour change of wave 10 on `wave10(world)` in `settlement-world.ts`.
 */
export const wave10ProfileVersion = 12;
/**
 * Wave 11 (Plumbing, version switch): runs recorded from this behavior-profile version on use the wave-11 rules (E31 looks
 * ahead to the lean seasons: households gather and keep the food they will eat until gathering can feed them again), so
 * older saves replay unchanged. Gate any behaviour change of wave 11 on `wave11(world)` in `settlement-world.ts`.
 */
export const wave11ProfileVersion = 13;
/**
 * Wave 12 (Plumbing, version switch): runs recorded from this behavior-profile version on use the wave-12 rules (rules and
 * compiled forms shown to residents as data, not restated in words; place life and household hunger facts; E38's
 * corrections that move a resource the way its breach asks; P5's hunger departures only when the land cannot feed the
 * household), so older saves replay unchanged. Gate any behaviour change of wave 12 on `wave12(world)` in `settlement-world.ts`.
 */
export const wave12ProfileVersion = 14;
/**
 * Wave 13 (Plumbing, version switch): runs recorded from this behavior-profile version on use the wave-13 rules (world-written
 * techniques at founding, exploration and discovery, applied each season; repair and hunger facts; joint undertakings), so
 * older saves replay unchanged. Gate any behaviour change of wave 13 on `wave13(world)` in `settlement-world.ts`.
 */
export const wave13ProfileVersion = 15;
/**
 * Wave 14 (Plumbing, version switch): runs recorded from this behavior-profile version on use the wave-14 rules (routine
 * keeping: a keeper's hands gather its places' upkeep and kept places wear only at the year's upkeep; a repair is taken up
 * only for a damaged place or a ruin; kinds that take inputs or have workers make something; a request that names a
 * technique is put to the world with it), so older saves replay unchanged. Gate any behaviour change of wave 14 on
 * `wave14(world)` in `settlement-world.ts`.
 */
export const wave14ProfileVersion = 16;
/**
 * Wave 15 (Plumbing, version switch): runs recorded from this behavior-profile version on use the wave-15 people rules
 * (P2/P11 crowding for a birth past the same margin P5 reads, P16 room before leaving, P17 partners kept together, P10's
 * shorter wait), so older saves replay unchanged. Gate any behaviour change of wave 15 on `wave15(world)` in
 * `settlement-world.ts`.
 */
export const wave15ProfileVersion = 17;
/**
 * Wave 16 (Plumbing, version switch): runs recorded from this behavior-profile version on clean model-supplied ids at the
 * source (A19, A20): a resident's terms keep only people living here, a keeper and heir who are living people, owners and
 * output shares that name a household or person that exists, and each id left out is told to the proposer as a fact;
 * competing claims (G7) are opened on cleaned terms; an agreed thread is carried out with the people still here. Older
 * saves replay unchanged (they keep v17's refusals, and the crash guards read what they used to throw on as absent).
 * Gate any behaviour change of wave 16 on `wave16(world)` in `settlement-world.ts`.
 */
export const wave16ProfileVersion = 18;
/**
 * Wave 17 (Plumbing, version switch): runs recorded from this behavior-profile version on give residents more to act on
 * without more calls: G13 (a review states what is open in the recorded state; an heir, a new holder or a youth gets the
 * rules nobody living made), A21 (a rule may be named by its id), G12 (reviews stay inside the pacing allowance, so the
 * last years keep their calls), V8 (a view that would be refused as too large is shown with shorter lists). Older saves
 * replay unchanged. Gate any behaviour change of wave 17 on `wave17(world)` in `settlement-world.ts`.
 */
export const wave17ProfileVersion = 19;
/** G13 (Plumbing, wave 17; profile v19 on): how many rules, owed duties and names the facts riding with a call list, and how many characters of a wording they quote. */
export const matterCaps = { rules: 4, owed: 4, names: 4, text: 160 };
/**
 * V8 (Plumbing, wave 17; profile v19 on): a resident view longer than `bytes` is built again with every list cap scaled by
 * the next of `scales`, until it fits. The provider refuses an input over 40,000 bytes and the resident's turn is lost:
 * 1,768 of 8,664 resident turns of the five curated centuries were (none of the quiet Sonnet pilot's: what residents said
 * and agreed is what fills a view, so the loss fell on the residents who act most). No list is cut below `least` items, nor the open threads below `threads`.
 */
export const viewFit = { bytes: 38_000, scales: [.75, .5, .35, .25, .1], least: 2, threads: 4 };
/**
 * E43 (Law, wave 14; profile v16 on): routine keeping is execution of the decision of who keeps a place, not a decision.
 * Each season, after subsistence (E31) and agreed work (E37), a household that owes upkeep (E7, O9: the places it keeps and
 * its agreed shares of others') and holds less of an upkeep material than it owes for the year (beyond what it holds
 * toward its oldest agreed stalled project) puts hands on that material, at the target one worker makes most of it this
 * season: enough that what it holds after each season's spoilage covers the year's upkeep, spread over the seasons left in which
 * the land yields it, at most `share` (A6 some, 25%)
 * of the hands left after E31 and E37, never more than the plan without it already puts there. Live v15 run 46aef9: the
 * workshop's upkeep took reed no household gathered (labour plans named timber and food), it lapsed half paid every year,
 * fell to 37% and ruin, and 268 of 443 initiatives were repairs.
 */
export const routineKeeping: { share: Share } = { share: 'some' };
/**
 * E38 (Law, wave 12; profile v14 on): a correction asked for by a bounds breach moves the breached resource the way the
 * breach asks: below the low bound it may not lower the resource's regrowth or any season's wild yield, nor raise its
 * spoilage, nor lower what a kind makes of it; above the high bound the reverse. And no correction (any request) cuts a
 * resource's regrowth or a season's wild yield below `minFactor` of its current value in one step. Live v13 century
 * (run 2): asked to correct food per person below 0.25, the world wrote food regrowth 0.045 (from 40, its reason said
 * "adjusted upward"); the pools emptied within a year, eleven people left for hunger in years 38 to 50, and the corrections
 * after it stepped regrowth back up from 0.045 only by doubling.
 */
export const correctionStep = { minFactor: .5 };
/**
 * P13 (Law fallback, wave 9; profile v11 on): residents found households first (any adult without a seat may start one with
 * `move_household`, taking a partner from any household and their young children). Only when a household has held more
 * than `overShelter` times its shelter, and at least `minPeople` people, for `years` years in a row with nobody leaving it by
 * their own move, the Law splits it along one couple: the youngest couple of the household (neither holds a seat) and their
 * children under coming of age start a household of their own in the same zone, taking their per-head share of food (E6's
 * fallback). They may move back or anywhere else by their own move. Counted in `settlement.fallbacks.P13` (not fired: a
 * household residents founded themselves). Live century (v10): 61 people in 3 households, one of 35, and no new household
 * ever formed; partnering only moved people between the founding houses.
 */
export const householdSplit = { overShelter: 2, minPeople: 12, years: 5 };
/**
 * P14 (Law, wave 9; profile v11 on): skills grow with use. A person who in a year works at a place whose kind names a skill
 * they hold (the household's hands on that place, its most skilled holders first) or builds or repairs a place whose kind
 * names it (success or partial) practises it that year; after `yearsPerLevel` x the current level years of practice at that
 * level, the skill rises one level, up to `cap`. Teaching reaches at most the teacher's level (P9), so practice is how a
 * learner comes to surpass a teacher. Reason: craft deepens with years of use, more slowly the higher it is. Live century
 * (v10): no skill passed level 3 and children never surpassed the founders; 46 people held masonry 1.
 */
export const practice = { yearsPerLevel: 2, cap: 5 };
/**
 * P15 (Law, wave 9; profile v11 on): every name is unique among the living, and every youth comes of age with values. A
 * provisional name (P7) is redrawn up to `tries` times until no living person bears it (then numbered); a name parents give
 * that a living person already bears takes the family suffix "of <the parent who named the child>", and a newcomer's the
 * next numeral. A formation turn that names no values takes P8's draw for the values (counted as P8 fired), and the draw's
 * pool widens when it is empty: parents and the household that raised them, then teachers, then the household's adults,
 * then the settlement's adults; no value repeats. Live century (v10): 14 duplicated names among 61 people (two Kavers who
 * partnered, three Calcals) and a record that repeated a value.
 */
export const uniqueNames = { tries: 24, numerals: ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'] };
/**
 * E37 (Law, wave 8; profile v10 on): agreed work draws hands. After subsistence (E31) and before the household's own labour
 * plan places its remaining hands, a household that is party to an agreed project stalled for materials (oldest stall
 * first) puts this share (A6: some) of its remaining hands on the missing material it can work (a land resource, from the
 * first zone in its gather order where it is found, or a workplace it runs that makes it), never more than covers the
 * project's need; skipped when the plan already puts that many hands there. The residents agreed the build; carrying it
 * out is plumbing-like, as E33 is. It fires only while the household holds `householdBufferSeasons` of its members'
 * eating (it draws on food security, never on food), and upkeep (E36) may spend only stock beyond what the household's
 * oldest agreed stalled project needs. Counted in `settlement.fallbacks.E37` when it changes an allocation.
 */
export const agreedWorkShare: Share = 'some';
/**
 * P10 (Law fallback, wave 7; profile v9 on): when adults have chosen nobody, the Law pairs them. Each year, unrelated
 * single adults aged `autoCouple.minAge` to `autoCouple.maxAge` who have been adults without a partner for at least
 * `singleYears` years (age at least minAge + singleYears) and have no ask of their own pending pair, at most `maxGap`
 * years apart in age, each pair with a seeded `yearlyChance` a year; people of different households pair as readily as
 * people of one. Children present at the founding count as kin of the household that raised them. One joins the other's
 * household (a seat holder keeps theirs; else the one from the fuller household moves, the younger on a tie); two seat
 * holders are never paired. Residents' own asks (`partner` in the turn) come first. Counted in `settlement.fallbacks.P10`
 * (fired for a Law pairing, not fired for a pair who chose each other).
 */
export const lawPartnering = { singleYears: 3, maxGap: 12, yearlyChance: .5 };
/**
 * P10 (Law fallback, wave 15; profile v17 on): the wait before the Law pairs single adults across households is
 * `singleYears` year(s) as an adult of child-bearing age (age at least `autoCouple.minAge` + 1), down from 3. Residents'
 * own asks still come first: an ask pending, either way, keeps a person out of the pool. Live v16 centuries: every couple
 * of the terraced bank (10 of 10) and 6 of 7 of the divided founders were the Law's; the cross-household pool opened only at
 * 21, and youths crowded out of their homes left at 17, 20 and 24 (terraced bank) unpaired.
 */
export const lawPartneringV17 = { ...lawPartnering, singleYears: 1 };
/**
 * E34 (Plumbing, wave 7; profile v9 on): a repair needs wear to mend: a place at or above this condition has nothing to
 * repair yet (the term check says so with its condition), and a repair of a place that already has a repair under way
 * (awaiting its ruling, building or stalled) joins that one instead of opening a second (live century: 104 of 278 repairs
 * were asked of places at 90% or more, and 157 duplicated an open repair).
 */
export const repairNeededBelow = .8;
/**
 * A16 (Plumbing, wave 7; profile v9 on): an `amend_agreement` amends the agreement or custom in force it concerns: the
 * one on the place it names whose words are closest, else the closest anywhere with at least `amendMatch` of the content
 * words in common (Jaccard). An amendment whose words share at least `reaffirmSimilarity` with that agreement and that
 * changes none of its structured terms reaffirms it (no thread, no new rule); an agreement already amended
 * `reopenLimitPerEra` (4) times this era, or with an amendment thread open, takes no new amendment thread (feedback names
 * it). A talk message whose topic matches an open talk thread among the same people joins it; a topic opened
 * `reopenLimitPerEra` times this era is delivered as a plain message (live century: one store's wording was amended 112
 * times, each a new agreement).
 */
export const amendMatch = .3;
/** E32 (Plumbing, view caps): how many other households a stall line names as holding a missing resource spare, and the years of births the population trend counts. */
export const stallFacts = { spareHouseholds: 3, birthYears: 5 };
/**
 * E31 (Law, wave 5; profile v7 on): subsistence first. Before a household's labour plan (or the day-0 default) places its
 * hands, enough of them go to its best food target (wild food where it gathers, or a food-making place it runs) to cover
 * what its members eat over the next `subsistenceSeasons` season(s), less the food it already holds; the plan places the
 * rest. People feed their children before hauling reeds; every hand beyond that is still the residents' to place. Counted in
 * `settlement.fallbacks.E31` when it changes an allocation (the plan alone would have put fewer hands on food).
 */
export const subsistenceSeasons = 1;
/**
 * E31 (Law, wave 11; profile v13 on): how far subsistence looks ahead, in seasons (a year). Before the plan places its hands,
 * enough go to food that the household, with every hand on its best food target in each later season of this span (the
 * codex's seasonal yields, spoilage at home), eats every season of it: this season's eating plus the food it must carry
 * into the next season, less what it holds. Live v12 runs went short in 80 to 88% of years beside full wild food pools:
 * one season's cover left nothing put by for winter, when one worker gathers half or less of a summer's food.
 */
export const subsistenceHorizonSeasons = seasonsPerYear;
/**
 * A15 (Plumbing, wave 3): a proposed agreement or custom whose parties are the same households as one in force and whose
 * words mostly match it (at least this share of content words in common, Jaccard) is recorded as reaffirming that one,
 * not as a new rule. Live wave-3 runs wrote the same two-household land agreement four to six times over (0.6 to 0.9).
 */
export const reaffirmSimilarity = .6;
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
 * From profile v14 (wave 12) hunger is a last resort: it drives someone away only when the household also holds no food
 * (at home or in the places it owns) and every hand it has on its best food target would not gather this season's eating
 * (the land cannot feed it). Live v13 century: run 2's departures for hunger all came once the land's food was gone.
 */
export const departure = { maxAge: 40, hungerSeasons: 3, hungerChance: .2, crowdChance: .1, crowdMargin: 2, engagedFactor: .5 };
/** P4 (Law fallback): when nobody has chosen, an unrelated pair aged 18 to 45 sharing a household counts as a couple for births. Residents' own choice (both asking) comes first. */
export const autoCouple = { minAge: 18, maxAge: 45 };
/**
 * P2 / P11 (Law, wave 15; profile v17 on): a household is too crowded for a birth only when more people live in it than
 * its shelter holds plus P5's `departure.crowdMargin`, the same line at which people go for want of room (P5, P16); the
 * mortality modifier (P1) still reads crowding as more people than shelter. Live v16 centuries: 37 of the divided
 * founders' 43 couple-years and 45 of the terraced bank's 104 were crowded (a couple and two or three children in a camp
 * for 3 or 4, or a household whose camp had fallen to ruin), so their births ran at 35% of the base.
 */
export const birthCrowdMargin = departure.crowdMargin;
/**
 * P16 (Law, wave 15; profile v17 on): room before leaving. Someone P5's crowding would drive away (the same seeded draw)
 * moves in with the household of the settlement that has the most shelter to spare (its shelter less the people living
 * in it, at least `minSpare`; ties by household id) and leaves the settlement only when no household has room. Hunger
 * departures are unchanged. The person and the receiving household's voice are told; where to live afterwards stays
 * their own move. Live v16 terraced bank: Tobin's household lived 24 years in a ruined camp (shelter 0) and lost 4 young
 * adults to "no room at home" while Hale's and Sefa's camps had 2 or 3 places to spare.
 * P17 (Law, wave 15; profile v17 on): crowding never parts partners: a person whose partner lives in the same household is
 * not driven away or moved by crowding. Live v16 divided founders: all 4 crowding departures (aged 27 to 40) left a
 * partner of child-bearing age behind.
 */
export const lodging = { minSpare: 1 };
/**
 * P18 (Law fallback, wave 15; profile v17 on): partners from beyond. A settlement this small finds partners beyond itself.
 * Once a year, after the residents' own asks and P10's pairing, a single adult of child-bearing age (at least
 * `autoCouple.minAge` + `waitYears`, at most `autoCouple.maxAge`) with no ask of their own pending, and for whom the
 * settlement holds no possible partner (no single, unrelated adult of child-bearing age within P10's `maxGap` years), is
 * joined with a seeded `yearlyChance` by a partner from outside: a newcomer within `ageSpread` years of their age (kept to
 * child-bearing age) who comes to live in their household. The newcomer is told and has their own turn; where the two live
 * afterwards is their own move. Counted in `settlement.fallbacks.P18`. Live v16 centuries: of the fertile-age years adults
 * spent single, 82 of 139 (terraced bank) and 94 of 129 (divided founders) had no possible partner in the settlement;
 * Juno (33 at the founding) never had one, and the world, asked each turn what events happen, sent no newcomers in either.
 */
export const partnersBeyond = { waitYears: 2, yearlyChance: .25, ageSpread: 4 };
/** P7 (Law fallback): parents may name a newborn within this many years; a child still unnamed after it keeps the provisional name (counted as a fallback firing). */
export const namingWindowYears = 1;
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
/**
 * W7 (Plumbing, wave 9; profile v11 on): the run's event budget is paced across its eras. By the end of era e (from 0) of E
 * eras the world may have used at most ceil(budget x (e + 1) / E) events; what an era leaves unused carries forward to the
 * next. It decides no event, only when the budget opens. Live century (v10): all 12 events fell in years 0 to 41 and the
 * last 35 years had none.
 */
export function eventAllowance(budget: number, years: number, year: number) {
  const eras = Math.max(1, Math.ceil(years / eraYears));
  const era = Math.min(eras - 1, Math.floor(Math.max(0, year) / eraYears));
  return Math.min(budget, Math.ceil(budget * (era + 1) / eras));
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
  shortfalls: 6, influences: 8, shapedBy: 6, kinds: 24, labourTargets: 16,
  relationships: 8, knownAdults: 6, unpartnered: 8, handoverPromises: 6, handoverValues: 4, handoverMatters: 6, memberSkills: 4, memberRoles: 3, householdAdults: 6 };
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
export const turnCaps = { replies: 8, messages: 3, handoverPromises: 4, formationValues: 4, formationTraits: 6, labour: 8 };
/** P1, P2, P5 (Plumbing): seeded chances resolve in steps of 1/10000. */
export const chanceResolution = 10000;
/** G7 (Plumbing): a zone has a conflict only when claimants from this many households want it. */
export const conflictHouseholds = 2;

/** B2 (Plumbing): how many times a call whose connection dropped or timed out is retried before its turn is recorded as lost. Reason: a network outage should pause and retry, not play on without the residents' decisions. */
export const transientRetries = 3;
/**
 * T1 (Law, wave 13; profile v15 on): the bounds a world-written technique is checked against (settlement-techniques.ts
 * `techniqueProblems`). At most `founding` techniques at the founding and `perFind` from one exploration or one event;
 * a batch makes at most `yieldsPerInput` units of its product per unit of input (conservation: nothing from nothing);
 * one worker makes at most the kind bound (`kindBounds.outputMultiple` at the tier times the wild food yield) a season;
 * a yield effect multiplies one worker's work by at most 1 + `yieldGain`, and all yield effects on one resource together
 * by at most 1 + `stackGain`; spoilage, wear and the yearly chance of death fall to no less than `spoilageFloor`,
 * `wearFloor` and `healthFloor` of what they were; every effect but `feeds` uses up at least `minUse` of the product per
 * worker or household each season (a tool wears out, so making goods is a lasting need); a unit eaten as food (`feeds`)
 * gives at most the land-resource input that went into it.
 */
export const techniqueBounds = { founding: 8, perFind: 2, yieldsPerInput: 1, yieldGain: .5, stackGain: 1, spoilageFloor: .25, wearFloor: .5, healthFloor: .6, minUse: .05 };
/**
 * T8 (Law, wave 14; profile v16 on): a build or repurposing request names a technique when its words hold, as a whole
 * phrase, the technique's id or name or its product's id or name (plural folded); a one-word phrase counts only with at
 * least `wordMin` letters. The ruling view lists the named techniques (`namedTechniques`) and the kind ruled for the request
 * makes one of their products. Live v15 run 46aef9: six world-written techniques, none ever made; the one workshop asked
 * for was ruled a kind with workers and inputs and no outputs.
 */
export const techniqueNaming = { wordMin: 4 };
/**
 * E39 (Law, wave 13; profile v15 on): the founding check (E26) also asks that the land feed its people for good, not only
 * from full pools: across the food zones the food must regrow at least `regrowthMargin` times what the founders eat in a
 * year; the first year is fed with only `foodHands` of the founding workers on food (the rest keep camps and gather
 * materials); and the camp shelters the largest founding household. Live v14 run 1: wild food 8 a worker a year,
 * regrowth 56 a year against 48 eaten, a camp for 3 beside a household of 4: hungry 72% of years and a shelter shortfall
 * from day 0.
 */
export const foundingSteadyState = { regrowthMargin: 1.25, foodHands: .75 };
/**
 * E40 (Law, wave 13; profile v15 on): the run monitor (E20) also counts households that ended a season short of food:
 * when more than `shortShare` of household-seasons in a year went short, and that holds `monitorBounds.monitorYears`
 * years, the world is asked to correct the food physics (E38 keeps the correction moving food up). Live v14 run 1 was
 * short in 36 of 50 years while food per person at the autumn check sat just above E20's low bound.
 */
export const hungerMonitor = { shortShare: .25 };
/**
 * E41 (Plumbing, wave 13; profile v15 on): condition is kept to `conditionPlaces` decimal places (hundredths before):
 * the treadmill corrections of live v14 run 1 lowered wear to 0.003 a season, which rounding to hundredths swallowed, so
 * places froze below the repair threshold and stayed open to repair for 14 years.
 */
export const conditionPlaces = 4;
export const conditionRound = (value: number) => Math.round(value * 10 ** conditionPlaces) / 10 ** conditionPlaces;
