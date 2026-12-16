import type { World } from '../contracts/index.ts';
import { eraYears } from '../contracts/settlement.ts';
import type { SettlementPlan, TurnRequest, RulingRequest } from './settlement.ts';
import { describeTerms, eraOf, outsidersHere, round2, ownersHouseholds, reviewEvery, roundCap, seasonName, seatHolderOf, seatHolders, threadDue } from './settlement.ts';
import type { Place, SettlementRule } from '../contracts/settlement.ts';
import { mayInitiate, voiceFor } from './settlement-threads.ts';
import { kin, needsFormation, shapersOf } from './settlement-people.ts';
import { codexDigest, codexForWorld, foodBalance, gatherYield, householdShortfalls, labourOptions, stalledNeeds, techniqueLimits, visibleKinds } from './settlement-needs.ts';
import { namedTechniques, techniqueFacts } from './settlement-techniques.ts';
import { settlementView } from './settlement-society-view.ts';
import { describeCompiled, enforcedForm, procedureView } from './settlement-compiler.ts';
import { baselineYield, exposureClass, techTier, wave4Rulings, wave5Consistency, wave6Facts, wave7, wave8, wave9, wave10, wave11, wave12, wave13, wave14, wave17 } from './settlement-world.ts';
import { allocateLabour, breachWay, correctionResources, economyTotals, hungerFacts, eventCeiling, placeLifeView, fortuneCeiling, gatherRate, handsOf, householdUpkeep, isStanding, leanCarry, placeLife, regrown, repairTreadmill, shelterCapacity, wildBySeason } from './settlement-economy.ts';
import { adultAge, eventBudget, foodPerPerson, foodResource, labourDefault, eventsPerTurn, kindBounds, relevanceWeights, seasonsPerYear, autoCouple, causeAges, severityCaps, stallFacts, treadmillBounds, viewCaps, viewFit, correctionStep, departure, techniqueBounds } from './settlement-laws.ts';
import { defaultProfileRef, loadProfile, profileOf, verbOrder } from './settlement-profiles.ts';
import { eraHighlights } from './settlement-read.ts';
import type { LabourOption } from '../contracts/settlement.ts';

/** Wave 11 (Plumbing view order, profile v13): the land food target first, then the rest in labourOptions' order. */
const foodFirst = (options: LabourOption[]) => [...options.filter(item => item.kind === 'resource' && item.target === foodResource), ...options.filter(item => !(item.kind === 'resource' && item.target === foodResource))];

// Fixed-size views. Every list is capped so a view stays well under the 40 KB provider cap.

// Instructions live in behavior profiles (packages/scenarios/profiles/*.json), loaded by id and version. These
// exports are the default profile's strings, kept for existing callers; per-run profiles come from profileOf(world).
const instructions = loadProfile(defaultProfileRef.id, defaultProfileRef.version);
export const residentTurnInstructions = instructions.residentInstructions;
export const worldRulingInstructions = instructions.worldRulingInstructions;
export const worldTurnInstructions = instructions.worldTurnInstructions;
export const narratorInstructions = instructions.narratorInstructions;

type ViewCaps = typeof viewCaps;
// PLUMBING V1: lists that are not ranked keep their most recent items.
const newest = <T>(items: T[], size: number) => items.slice(-size);
const cap = newest;
/** V1 (Plumbing): keep the most relevant items (by score, ties oldest first) so founder-era places stay in an heir's view. */
const ranked = <T>(items: T[], score: (item: T) => number, size: number) =>
  items.map((item, index) => ({ item, index, score: score(item) })).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, size).sort((a, b) => a.index - b.index).map(entry => entry.item);

/**
 * What one resident sees. It leads with who they are (values, temperament, traits as descriptions, memories, grudges,
 * promises, who shaped them), then their household's own state (stocks, shelter, shortfalls, labour plan and the targets
 * a plan may name), the kinds of place they know of, what they inherited, and their open matters. Places and rules are
 * ranked by relevance to them, not recency (V1).
 *
 * Wave 2 (H4, M3): no list here is a menu. The kinds are only those the person can see (`visibleKinds`: near them or
 * used by their household), never the whole codex; labour targets are plain ids in a fixed order with no advice; the
 * verbs come in a per-call seeded order (`verbOrder`).
 */
export function residentView(world: World, request: TurnRequest) {
  const full = residentViewWith(world, request, viewCaps, 1);
  // PLUMBING V8 (wave 17, profile v19): a view the provider would refuse is shown with shorter lists instead of losing the turn.
  if (!wave17(world) || fits(full)) return full;
  let view = full;
  // PLUMBING V8: the first scale that fits.
  for (const scale of viewFit.scales) {
    const caps = Object.fromEntries(Object.entries(viewCaps).map(([list, size]) => [list, shorter(size, scale)])) as typeof viewCaps;
    view = residentViewWith(world, request, { ...caps, threads: Math.max(viewFit.threads, caps.threads) }, scale);
    if (fits(view)) break;
  }
  return view;
}
// PLUMBING V8: the size the provider measures (UTF-8 bytes of the JSON), and a list cap scaled but never below the least.
const fits = (view: unknown) => new TextEncoder().encode(JSON.stringify(view)).length <= viewFit.bytes;
const shorter = (size: number, scale: number) => scale < 1 ? Math.min(size, Math.max(viewFit.least, Math.round(size * scale))) : size;
/** The resident view with the given list caps; `scale` shortens the memory and message lists that have no named cap (V8). */
function residentViewWith(world: World, request: TurnRequest, viewCaps: ViewCaps, scale: number) {
  // PLUMBING V8: the memory and message lists below have no named cap, so their sizes are scaled here.
  const cap = <T>(items: T[], size: number) => newest(items, shorter(size, scale));
  const s = world.settlement!;
  const me = world.people![request.person];
  const house = world.households![me.household];
  const people = world.people!;
  const profile = profileOf(world);
  const involved = Object.values(world.threads ?? {}).filter(thread => thread.parties.includes(me.id) && thread.status === 'open');
  // PLUMBING V8 (wave 17, profile v19): threads awaiting this person come first, so the cap never hides a question put to them.
  const asks = (thread: typeof involved[number]) => thread.awaiting.includes(me.id) && threadDue(world, thread);
  const threads = wave17(world) ? [...involved.filter(asks), ...involved.filter(thread => !asks(thread))] : involved;
  const matters = me.memory.openMatters.map(id => world.threads?.[id]).filter(thread => thread && thread.status === 'parked');
  const name = (id: string | null) => id ? people[id]?.name ?? id : null;
  const relationships = Object.entries(me.memory.relationships).filter(([id]) => people[id]?.alive).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[0].localeCompare(b[0])).slice(0, viewCaps.relationships);
  const comingOfAge = s.wakes.some(item => item.person === me.id && item.kind === 'coming_of_age');
  // Relevance (V1): owned, inherited, kept, used, nearby.
  const predecessors = new Set([...me.parents, ...(me.memory.handover ? [me.memory.handover.from] : [])]);
  const cameOfAge = me.born + adultAge;
  const mine = (place: Place) => place.owners.some(owner => owner.id === house.id || owner.id === me.id);
  const inherited = (place: Place) => mine(place) && (place.builders.some(id => predecessors.has(id)) || (place.built !== null && place.built < cameOfAge && place.builders.every(id => id !== me.id)));
  const kept = (place: Place) => place.maintainers.some(item => item.to === null && (item.person === me.id || item.by.id === house.id));
  const usable = (place: Place) => { const rule = place.access ? world.settlementRules?.[place.access] : undefined; return !!rule?.terms && (rule.terms.who === 'everyone' || rule.terms.households.includes(house.id)); };
  const placeScore = (place: Place) => (mine(place) ? relevanceWeights.owned : 0) + (inherited(place) ? relevanceWeights.inherited : 0) + (kept(place) ? relevanceWeights.kept : 0)
    + (usable(place) ? relevanceWeights.used : 0) + (place.zone === house.zone ? relevanceWeights.nearby : 0);
  const places = Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned');
  const relevantPlaces = new Set(places.filter(place => placeScore(place) >= relevanceWeights.kept).map(place => place.id));
  const ruleScore = (rule: SettlementRule) => (rule.engineDefault ? relevanceWeights.owned * 2 : 0) + (rule.places.some(id => relevantPlaces.has(id)) ? relevanceWeights.owned : 0)
    + (rule.parties.some(id => predecessors.has(id)) ? relevanceWeights.inherited : 0) + (rule.parties.includes(me.id) ? relevanceWeights.kept : 0)
    + (rule.terms && (rule.terms.who === 'everyone' || rule.terms.households.includes(house.id)) ? relevanceWeights.used : 0) + (rule.zone === house.zone ? relevanceWeights.nearby : 0);
  const shortfalls = householdShortfalls(world, house.id).slice(0, viewCaps.shortfalls);
  const shapers = (comingOfAge || needsFormation(world, me.id)) ? shapersOf(world, me.id).slice(0, viewCaps.shapedBy).map(item => {
    const person = people[item.id];
    return { id: item.id, name: person.name, relation: item.relation, alive: person.alive, values: person.values, temperament: person.temperament,
      traits: Object.entries(person.traits ?? {}).map(([trait, text]) => ({ trait, text })) };
  }) : [];
  const partner = me.agency?.partner ?? null;
  const plan = allocateLabour(world, house, handsOf(world, house));
  const needs = wave6Facts(world) ? stalledNeeds(world, house.id) : null;
  const upkeep = wave10(world) ? householdUpkeep(world, house.id) : null;
  // H4: the kinds this person knows of, most relevant first (their household's own places, then nearby), capped (V1).
  const ownKinds = new Set(places.filter(place => mine(place) || kept(place) || usable(place)).map(place => place.kind));
  const kinds = ranked(visibleKinds(world, me.id), kind => ownKinds.has(kind.id) ? 1 : 0, viewCaps.kinds);
  const knownAdults = Object.values(people).filter(person => person.alive && person.id !== me.id && !person.seat && s.clock.year - person.born >= adultAge
    && (me.memory.relationships[person.id] !== undefined || person.id === partner || person.agency?.asked === me.id || person.household === house.id)).slice(0, viewCaps.knownAdults);
  return {
    you: { id: me.id, name: me.name, age: s.clock.year - me.born, household: house.id, seat: me.seat,
      // Who you are, first.
      values: me.values, temperament: me.temperament,
      traits: Object.entries(me.traits ?? {}).map(([trait, text]) => ({ trait, about: profile.traitDescriptions[trait] ?? null, you: text })),
      shapedBy: newest(me.influences ?? [], viewCaps.influences).map(item => ({ from: item.from === me.id ? 'yourself' : name(item.from), id: item.from, what: item.what, year: item.year })),
      memory: cap(me.memory.events, 10), notes: cap(me.memory.notes, 8),
      grudges: me.memory.notes.filter(note => note.kind === 'grudge').slice(-4).map(note => ({ text: note.text, about: name(note.about), year: note.year })),
      promises: cap(me.memory.promises ?? [], 6).map(item => ({ text: item.text, to: item.to.map(name), thread: item.thread, year: item.year, kept: item.kept })),
      handoverReceived: me.memory.handover ? { from: name(me.memory.handover.from), year: me.memory.handover.year, message: me.memory.handover.message, promises: me.memory.handover.promises.slice(0, viewCaps.handoverPromises),
        values: me.memory.handover.values.slice(0, viewCaps.handoverValues), openMatters: me.memory.handover.openMatters.slice(0, viewCaps.handoverMatters) } : null,
      relationships: relationships.map(([id, score]) => ({ id, name: name(id), trust: score })),
      partner: partner ? { id: partner, name: name(partner) } : null, askedYou: Object.values(people).filter(person => person.alive && person.agency?.asked === me.id).map(person => ({ id: person.id, name: person.name })),
      skills: Object.entries(me.skills).map(([skill, item]) => ({ name: skill, level: item.level, teacher: name(item.teacher) })), roles: me.roles,
      parents: me.parents.map(id => ({ id, name: name(id), alive: !!people[id]?.alive })),
      children: me.children.map(id => ({ id, name: name(id), alive: !!people[id]?.alive, age: s.clock.year - (people[id]?.born ?? s.clock.year), named: !!people[id]?.agency?.namedBy })),
      dying: !!me.dying, comingOfAge, extraVoice: !me.seat,
      /** Whether you may take an initiative in this turn (seat holders: any turn; others: once a year). */
      mayInitiate: mayInitiate(world, me.id),
      /** At coming of age: the people who shaped you, for your formation. */
      toForm: shapers.length ? { shapers: shapers } : null,
      feedback: cap(me.memory.feedback, 6), inbox: cap(me.memory.inbox, 6) },
    household: { id: house.id, name: house.name, zone: house.zone, members: house.members.filter(id => people[id]?.alive).slice(0, viewCaps.members).map(id => ({ id, name: people[id].name, age: s.clock.year - people[id].born,
      skills: Object.entries(people[id].skills).slice(0, viewCaps.memberSkills).map(([skill, item]) => skill + ' ' + item.level), roles: people[id].roles.slice(0, viewCaps.memberRoles) })),
      stocks: house.stocks,
      /** Wave 3/4 (Stream A): the household's food for the coming season, as facts: held now, gathered and made under the plan in force (yours or the default), eaten, spoiled, the change, what is left at the season's end and how far short it falls. */
      foodNextSeason: (({ season: _season, ...balance }) => balance)(foodBalance(world, house.id)),
      shortLastSeason: house.unmet, shelter: shelterCapacity(world, house.id),
      /** P5 (wave 12, profile v14): the household's hunger as numbers, and after how many short seasons in a year hunger may drive someone away (only when it holds no food and every hand on food would not feed it). */
      ...(wave12(world) ? { hunger: (({ landCannotFeed: _cannot, ...facts }) => ({ ...facts, leaveAfterShortSeasons: departure.hungerSeasons }))(hungerFacts(world, house)) } : {}),
      /** P13 (wave 9, profile v11): how many people live in your household (the members list is capped), against its shelter, and since when it has held more than the custom's bound (null: not past it). */
      ...(wave9(world) ? { peopleHere: house.members.filter(id => people[id]?.alive).length, pastShelterSince: house.crowdedSince ?? null,
        founded: house.founded ? { year: house.founded.year, by: house.founded.by, from: house.founded.from ? world.households?.[house.founded.from]?.name ?? house.founded.from : null } : null } : {}),
      /** Physical facts about your household (no suggestions). */
      shortfalls,
      /** H2: who speaks for the household (sets its labour plan), the plan in force (null: none set), and the targets a plan may name. */
      voice: name(voiceFor(world, me.id)), youSpeakForIt: voiceFor(world, me.id) === me.id,
      labour: house.labour ?? null, withoutAPlan: house.labour?.length ? null : labourDefault,
      /** Wave 3 (Stream A): plan entries that are not work (their hands go to the default), and each target with what one worker there yields this season. */
      labourNotWork: house.labourDropped ?? [],
      /** Wave 4: the household's workers this season (adults 1, the young and old less), and how many the plan in force puts on each target. */
      hands: round2(handsOf(world, house)),
      /** Wave 5 (E31, profile v7): hands that go to food before the plan places the rest this season (enough to cover next season's eating, less the food held). */
      // V4 (wave 12, profile v14): named `subsistenceHands`; v13's key ("hands to food first") was echoed as "first hands to" in run 1's wordings.
      ...(wave5Consistency(world) ? (wave12(world) ? { subsistenceHands: plan.subsistence ?? 0 } : { handsToFoodFirst: plan.subsistence ?? 0 }) : {}),
      /** Wave 11 (E31, profile v13): the food the household must hold when next season starts to eat through the lean seasons of the coming year with every hand on food; handsToFoodFirst gathers it. */
      ...(wave11(world) ? { foodToCarryForLeanSeasons: leanCarry(world, house, handsOf(world, house)) } : {}),
      /** Wave 8 (E37, profile v10): hands working this season toward an agreed project stalled for materials, before the plan places the rest: the project, what it waits on, and where those hands go. */
      ...(wave8(world) ? { handsToAgreedProjects: plan.agreed ? { hands: plan.agreed.hands, project: world.settlementProjects![plan.agreed.project].object, waitingOn: plan.agreed.resource,
        work: plan.agreed.land ? 'gathering ' + (world.codexResources?.[plan.agreed.target]?.name ?? plan.agreed.target) : 'working ' + (world.places?.[plan.agreed.target]?.name ?? plan.agreed.target) + ' (' + plan.agreed.target + ')' } : null } : {}),
      // Wave 11 (profile v13): food is listed first, so the view's cap never leaves it out.
      labourTargets: (wave11(world) ? foodFirst(labourOptions(world, house.id)) : labourOptions(world, house.id)).slice(0, viewCaps.labourTargets).map(item => ({ target: item.target, name: item.name, perWorkerThisSeason: item.perWorker,
        /** Wave 11 (E31, profile v13): what one worker gathers of food in each season, spring to winter. */
        ...(wave11(world) && item.kind === 'resource' && item.target === foodResource ? { perWorkerBySeason: wildBySeason(world, house, foodResource) } : {}),
        handsNow: round2((plan.resources[item.target] ?? 0) + (plan.places[item.target] ?? 0)),
        ...(item.kind === 'resource' ? { leftInLand: item.left, regrowsPerSeason: item.regrows, zones: item.zones,
          /** E32 (wave 6, profile v8): what the household holds of it now, and what its own stalled projects need of it in all. */
          ...(needs ? { heldNow: round2(house.stocks[item.target] ?? 0), yourStalledProjectsNeed: needs[item.target] ?? 0 } : {}),
          /** V3 (wave 10, profile v12): what your household's places (and upkeep shares it agreed) take of it a year in upkeep. */
          ...(upkeep ? { yourUpkeepPerYear: upkeep[item.target] ?? 0 } : {}) } : { workers: item.workers, takesPerSeason: item.takes }) })),
      /** V3 (wave 10, profile v12): hands rules in force commit your household to workplaces this season (owed, and given after food). */
      ...(wave10(world) ? { handsPledged: (plan.pledged ?? []).map(item => ({ rule: item.rule, place: item.place, owed: item.hands, given: item.given })) } : {}),
      /** J3 (wave 13, profile v15): hands your household pledged to joint undertakings being built (owed, and given after food). */
      ...(wave13(world) ? { handsToJointWork: (plan.joint ?? []).map(item => ({ project: item.project, owed: item.hands, given: item.given })) } : {}),
      /** E43 (wave 14, profile v16): hands routine keeping puts this season on upkeep materials the household owes for the year and does not hold, and where they go. */
      ...(wave14(world) ? { handsToKeeping: (plan.keeping ?? []).map(item => ({ material: item.resource, hands: item.hands, at: item.target })) } : {}),
      /** T1 to T6 (wave 13, profile v15): what is known to be possible on this land, with its numbers (facts, no advice). */
      ...(wave13(world) ? { possibleHere: techniqueFacts(world, house, { gather: resource => gatherYield(world, house.id, resource, 1), spoilage: resource => world.codexResources?.[resource]?.spoilage ?? 0 })
        // V6 (wave 14, profile v16): the kinds of the codex that make each product (none until a build is ruled one).
        .map(item => wave14(world) ? { ...item, kindsMakingIt: Object.values(world.codexKinds ?? {}).filter(kind => kind.outputs.some(output => output.resource === item.makes)).map(kind => kind.id).sort() } : item) } : {}) },
    /** H4: the kinds of place you know of (near you or used by your household), with their numbers. */
    kinds,
    resources: codexDigest(world).resources,
    /** M3: the verbs, in an order drawn for this call from the run seed (no order of importance). */
    verbs: verbOrder(world, request.id),
    /** E12: outsiders the world brought who are here to trade now: what they want and offer, and for how many more seasons. */
    outsiders: outsidersHere(world, null).map(item => ({ zone: item.zone, wants: item.wants, offers: item.offers, seasonsLeft: item.until - s.counters.seasons,
      /** T7 (wave 13, profile v15): units of an offered resource they give for each unit of a wanted one. */
      ...(wave13(world) && item.prices?.length ? { prices: item.prices } : {}) })),
    inherited: { places: places.filter(inherited).slice(0, viewCaps.places / 2).map(place => ({ id: place.id, name: place.name, builders: place.builders.map(name), built: place.built })),
      rules: Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null && !rule.engineDefault && rule.parties.some(id => predecessors.has(id))).slice(0, viewCaps.rules / 2).map(rule => ({ id: rule.id, text: rule.text })) },
    seats: Object.values(s.seats).map(seat => ({ id: seat.id, holder: name(seat.holder), heir: name(seat.heir ?? null), yours: seat.holder === me.id })),
    seatCount: Object.keys(s.seats).length,
    /** K (Stream C): how the settlement decides right now, as data (who speaks, who may initiate, whose consent counts). */
    procedure: (({ defaults: _defaults, ...rest }) => rest)(procedureView(world)),
    succession: world.settlementRules?.['rule:succession'] ? { text: world.settlementRules['rule:succession'].text, worldDefault: !!world.settlementRules['rule:succession'].engineDefault } : null,
    when: { year: s.clock.year, season: seasonName(s.clock.season), era: eraOf(s.clock.year), nextReviewInYears: reviewEvery(s.thrift) },
    why: request.reasons,
    others: [...seatHolders(world).filter(id => id !== me.id).map(id => ({ id, name: people[id].name, household: people[id].household, seat: people[id].seat,
      trust: me.memory.relationships[id] ?? 0, roles: people[id].roles })),
      ...knownAdults.map(person => ({ id: person.id, name: person.name, household: person.household, seat: null, trust: me.memory.relationships[person.id] ?? 0, roles: person.roles }))],
    households: ranked(Object.values(world.households ?? {}).filter(item => item.members.some(id => people[id]?.alive)),
      item => (item.id === house.id ? 2 : 0) + (seatHolderOf(world, item.id) ? 1 : 0), viewCaps.households).map(item => ({ id: item.id, name: item.name, people: item.members.filter(id => people[id]?.alive).length, zone: item.zone,
      /** P13 (wave 9, profile v11): the household's shelter (people it can house), as a fact beside its headcount. */
      ...(wave9(world) ? { shelter: shelterCapacity(world, item.id) } : {}),
      adults: item.members.filter(id => people[id]?.alive && s.clock.year - people[id].born >= adultAge).slice(0, viewCaps.householdAdults).map(id => ({ id, name: people[id].name })) })),
    /** P12 (wave 7, profile v9): who lives here, as facts: children, adults, elders, couples, and the single adults of child-bearing age (no advice). */
    ...(wave7(world) ? { people: peopleFacts(world, me.id) } : {}),
    zones: Object.values(s.zones).map(zone => ({ id: zone.id, name: zone.name, exposure: exposureClass(zone.exposure), claimedBy: zone.claimedBy,
      freeSlots: zone.slots - Object.values(world.places ?? {}).filter(place => place.zone === zone.id && place.status !== 'abandoned').length })),
    places: ranked(places, placeScore, viewCaps.places).map(place => ({ id: place.id, name: place.name, archetype: place.archetype,
      zone: place.zone, status: place.status, condition: Math.round(place.condition * 100), capacity: place.capacity, owners: ownersHouseholds(place),
      holdings: place.holdings, access: place.access ? world.settlementRules?.[place.access]?.text ?? null : null,
      keeper: name(place.maintainers.find(item => item.to === null)?.person ?? null) ?? (place.maintainers.some(item => item.to === null) ? 'a household' : null),
      yours: mine(place), inherited: inherited(place),
      /** V3 (wave 10, profile v12): the place's life as facts (wear without upkeep, upkeep, years until worn, what a repair restores, a repair under way). */
      ...(wave10(world) ? { life: wave13(world) ? placeLifeView(world, place) : placeLife(world, place) } : {}) })),
    rules: ranked(Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null), ruleScore, viewCaps.rules).map(rule => ({ id: rule.id, kind: rule.kind, text: rule.text, places: rule.places, zone: rule.zone,
      // Stream C: the compiled form in force, and a proposed one awaiting its parties' acceptance.
      // V4 (wave 12, profile v14): as data (what the engine enforces), not the compiler's restatement of the words.
      compiled: rule.compiled ? (wave12(world) ? enforcedForm(world, rule.compiled) : describeCompiled(world, rule.compiled)) : null,
      proposed: rule.compile?.proposal && (rule.parties.includes(me.id) || rule.compile.sponsor === me.id) ? (wave12(world) ? enforcedForm(world, rule.compile.proposal) : describeCompiled(world, rule.compile.proposal)) : null })),
    threads: threads.slice(0, viewCaps.threads).map(thread => ({ id: thread.id, topic: thread.topic, tier: thread.tier, kind: thread.kind, awaitingYou: thread.awaiting.includes(me.id) && threadDue(world, thread),
      roundsLeft: Math.max(0, roundCap(thread, s.thrift) - thread.rounds), parties: thread.parties,
      current: { by: thread.revisions.at(-1)!.by, terms: thread.revisions.at(-1)!.terms, summary: describeTerms(world, thread.revisions.at(-1)!.terms) },
      why: thread.why?.text || null,
      responses: thread.responses, recent: cap(thread.recent, 6).map(message => ({ from: message.from, kind: message.kind, text: message.text })) })),
    openMatters: matters.slice(0, viewCaps.openMatters).map(thread => ({ id: thread!.id, topic: thread!.topic, lastTerms: describeTerms(world, thread!.revisions.at(-1)!.terms),
      reopensOn: thread!.reopen.map(item => item.kind) })),
    projects: newest(Object.values(world.settlementProjects ?? {}).filter(project => project.people.includes(me.id)), viewCaps.projects).map(project => ({ id: project.id, object: project.object, status: project.status,
      seasonsLeft: project.remaining, outcome: project.outcome })),
    /** V3 (wave 10, profile v12): what is yours to inherit, carry or start, as facts (no advice). */
    ...(wave10(world) ? { stakes: stakesOf(world, me.id) } : {}),
    // PLUMBING J6 (wave 13, profile v15): the settlement as a whole, as neutral data (population, households, shared places, open settlement-wide matters, builds, shared shortfalls).
    ...(wave13(world) ? { settlement: settlementView(world, me.id, viewCaps.places) } : {}),
    thrift: s.thrift,
  };
}
// Stream A (V2): the ruling and world-turn views carry the codex (every kind and resource with its numbers), the terrain
// baseline the bounds are measured against, and the tier, so the world can reuse a kind or extend the codex.
export function rulingView(world: World, request: RulingRequest) {
  const project = world.settlementProjects![request.projects[0]];
  const s = world.settlement!;
  const place = project.place ? world.places?.[project.place] : undefined;
  const zone = project.terms.zone ? s.zones[project.terms.zone] : place ? s.zones[place.zone] : undefined;
  const tier = techTier(world);
  return {
    action: { verb: project.verb, object: project.object, offer: project.terms.offer, want: project.terms.want ?? null },
    /** E12: for a trade, the outsiders here to trade (what they want and offer); the exchange may only bring what they offer and give up what they want. */
    outsiders: project.verb === 'open_trade' ? outsidersHere(world, project.terms.zone).map(item => ({ wants: item.wants, offers: item.offers, ...(wave13(world) && item.prices?.length ? { prices: item.prices } : {}) })) : null,
    // Crash guard: a recorded project can name people who no longer resolve (or never did); they bring no skills.
    people: project.people.filter(id => world.people?.[id]).map(id => ({ id, skills: Object.entries(world.people![id].skills).map(([name, skill]) => ({ name, level: skill.level })) })),
    site: zone ? { zone: zone.id, name: zone.name, exposure: exposureClass(zone.exposure), description: zone.description } : null,
    target: place ? { id: place.id, archetype: place.archetype, kind: place.kind ?? null, condition: Math.round(place.condition * 100), status: place.status, capacity: place.capacity } : null,
    stocks: [...new Set(project.people.map(id => world.people?.[id]?.household).filter((id): id is string => !!id && !!world.households?.[id]))].map(id => ({ household: id, stocks: world.households![id].stocks })),
    /** E29 (wave 4): what an effect may target: "self" (or null) is this action's place; a stock effect goes to the sponsor's household. */
    effectTargets: wave4Rulings(world) ? { self: place?.id ?? null, household: world.people![project.sponsor]?.household ?? null, places: place ? [place.id] : [] } : undefined,
    /** E29 (wave 4): the world's previous answer for this action was rejected; these are the validator's exact problems with it. Repair them. */
    rejected: wave4Rulings(world) && project.rejected ? { problems: project.rejected.problems, yourAnswer: project.rejected.answer } : undefined,
    hazard: s.settings.hazard, techTier: tier, year: s.clock.year,
    codex: codexForWorld(world, { kinds: place?.kind ? [place.kind] : [], zones: zone ? [zone.id] : [], households: [...new Set(project.people.map(id => world.people?.[id]?.household).filter((id): id is string => !!id))], object: project.object }),
    bounds: { outputPerWorker: round2(kindBounds.outputMultiple[tier] * baselineYield(world)), capacity: kindBounds.capacityCap[tier], maxWorkers: kindBounds.maxOperators,
      oneOffGainPerPerson: round2(kindBounds.stockEffectMultiple[tier] * baselineYield(world)), cached: !project.key.startsWith('once|') },
    /** T1 (wave 13, profile v15): for an exploration, the bounds of what it may make known (`newTechniques`). */
    // LAW T1: an exploration may make techniques known; its view carries their bounds.
    ...(wave13(world) && project.verb === 'explore' ? { techniqueLimits: techniqueLimits(world, techniqueBounds.perFind) } : {}),
    /** T8 (wave 14, profile v16): the techniques of the codex this request names; a kind ruled for it makes one of their products. */
    // LAW T8: only a build or a repurposing is ruled a kind.
    ...(wave14(world) && (project.verb === 'build' || project.verb === 'repurpose') ? { namedTechniques: namedTechniques(world, project.object).map(item => ({ id: item.id, product: item.product, inputs: item.inputs, yields: item.yields, perWorker: item.perWorker, madeAt: item.madeAt })) } : {}),
  };
}
export function worldTurnView(world: World) {
  const s = world.settlement!;
  const correction = s.economy?.correction ?? null;
  return {
    year: s.clock.year, era: eraOf(s.clock.year), eraYears, hazard: s.settings.hazard,
    eventsRemaining: Math.max(0, eventCeiling(world) - s.events.used), eventBudget: eventBudget(s.settings.hazard, s.settings.years), maxThisTurn: eventsPerTurn(s.settings.hazard),
    /** W7 (wave 9, profile v11): the run's event budget is paced across its eras; `eventsRemaining` is what this era may still use (an era's unused share carries forward). */
    ...(wave9(world) ? { eventPacing: { runBudget: s.events.budget, usedSoFar: s.events.used, leftInRun: Math.max(0, s.events.budget - s.events.used), openThisEra: Math.max(0, eventCeiling(world) - s.events.used),
      eraEndsAfterYear: (eraOf(s.clock.year) + 1) * eraYears - 1, runEndsAfterYear: s.settings.years - 1 } } : {}),
    severityCaps,
    /** W7 (wave 10, profile v12): good fortune (no damage, no loss) has its own allowance, paced like the hazard budget. */
    ...(wave10(world) ? { fortune: { openThisEra: Math.max(0, fortuneCeiling(world) - (s.events.fortuneUsed ?? 0)), usedSoFar: s.events.fortuneUsed ?? 0 },
      yearsSinceLastEvent: (() => { const last = Object.values(world.settlementEvents ?? {}).reduce((most, event) => Math.max(most, event.year), -1); return last < 0 ? null : s.clock.year - last; })(),
      eventKindsSoFar: [...new Set(Object.values(world.settlementEvents ?? {}).map(event => event.kind))].slice(-viewCaps.recentEvents) } : {}),
    zones: Object.values(s.zones).map(zone => ({ id: zone.id, name: zone.name, exposure: exposureClass(zone.exposure), pools: s.economy?.pools[zone.id] ?? {},
      /** W (wave 10, profile v12): what stands and lives in the zone, as facts: what a hazard there would reach. */
      ...(wave10(world) ? { standingPlaces: Object.values(world.places ?? {}).filter(place => place.zone === zone.id && isStanding(place)).length,
        households: Object.values(world.households ?? {}).filter(house => house.zone === zone.id && house.members.some(id => world.people?.[id]?.alive)).map(house => house.id),
        claimedBy: zone.claimedBy, landResources: Object.values(world.codexResources ?? {}).filter(item => item.zones.includes(zone.id)).map(item => item.id) } : {}) })),
    places: cap(Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned'), viewCaps.worldTurnPlaces).map(place => ({ id: place.id, archetype: place.archetype, kind: place.kind ?? null, zone: place.zone, condition: Math.round(place.condition * 100), status: place.status })),
    households: Object.values(world.households ?? {}).filter(house => house.members.some(id => world.people?.[id]?.alive)).map(house => ({ id: house.id, zone: house.zone,
      people: house.members.filter(id => world.people?.[id]?.alive).length, food: house.stocks.food ?? 0, shelter: shelterCapacity(world, house.id) })),
    recentEvents: cap(Object.values(world.settlementEvents ?? {}), viewCaps.recentEvents).map(event => ({ kind: event.kind, year: event.year, zone: event.zone })),
    codex: codexForWorld(world, { kinds: correction ? [...correction.kinds, ...producersOf(world, correctionResources(world, correction))] : [] }),
    /** T1, T7 (wave 13, profile v15): the bounds an event's technique is held to, and what households hold of each made resource. */
    ...(wave13(world) ? { techniqueLimits: techniqueLimits(world, techniqueBounds.perFind),
      madeHeld: Object.fromEntries(Object.values(world.codexResources ?? {}).filter(item => !item.zones.length).map(item => [item.id, round2(Object.values(world.households ?? {}).reduce((sum, house) => sum + Math.max(0, house.stocks[item.id] ?? 0), 0))])) } : {}),
    economy: { ...economyTotals(world), monitor: s.monitor?.last ?? null },
    /** E32 (wave 6, profile v8): how many people the land now feeds against the founding, so a correction scales to the people actually here. */
    ...(wave6Facts(world) ? { population: populationTrend(world) } : {}),
    // Section 3b.4: when the run monitor asks, the world may revise the numbers of a kind or resource (null: no correction asked).
    // E28 (wave 3): the request carries the facts about the breached metric's resources, and only those may be revised.
    correction: correction ? { ...correction, resources: correctionResources(world, correction), facts: correctionFacts(world, correctionResources(world, correction)),
      // E35 (profile v9): the law a repair-treadmill correction is held to, and the named kinds' places as facts (condition, upkeep paid or not).
      ...(wave7(world) && repairTreadmill(correction) ? { rule: 'A repair treadmill is corrected by lowering the wear or the upkeep of the kinds it names; a correction that raises either is declined.', places: repairFacts(world, correction.kinds) } : {}),
      // E38 (wave 12, profile v14): no correction cuts a regrowth or a season's wild yield below this share of what it is, in one step.
      ...(wave12(world) ? { oneStepFloor: correctionStep.minFactor } : {}),
      // E38 (wave 12, profile v14): the law a bounds correction is held to.
      ...(wave12(world) && breachWay(correction) ? { rule: 'This request asks for ' + (breachWay(correction) === 'up' ? 'more' : 'less') + ' of its resources: a correction may ' + (breachWay(correction) === 'up' ? 'raise regrowth or wild yield or lower spoilage' : 'lower regrowth or wild yield or raise spoilage')
        + ', never the reverse, and never cuts a regrowth or a season\'s wild yield below ' + correctionStep.minFactor + ' of what it is in one step; any other is declined.' } : {}) } : null,
  };
}
/**
 * P12 (Plumbing, profile v9): the settlement's people as plain facts: how many children (under coming of age), adults and
 * elders (from `causeAges.old`) live here, how many couples, and the single adults of child-bearing age (P10's ages),
 * each with age, household and whether they are your close family; at most `viewCaps.unpartnered`, nearest your age first.
 */
export function peopleFacts(world: World, me: string) {
  const year = world.settlement!.clock.year, self = world.people![me];
  const living = Object.values(world.people ?? {}).filter(person => person.alive);
  const age = (id: string) => year - world.people![id].born;
  const partnered = (id: string) => { const partner = world.people![id].agency?.partner; return !!partner && !!world.people?.[partner]?.alive; };
  const single = living.filter(person => person.id !== me && age(person.id) >= autoCouple.minAge && age(person.id) <= autoCouple.maxAge && !partnered(person.id))
    .sort((a, b) => Math.abs(a.born - self.born) - Math.abs(b.born - self.born) || a.id.localeCompare(b.id));
  // PLUMBING P12: each couple counted once (both partners are living people).
  return { children: living.filter(person => age(person.id) < adultAge).length, adults: living.filter(person => age(person.id) >= adultAge && age(person.id) < causeAges.old).length,
    elders: living.filter(person => age(person.id) >= causeAges.old).length, couples: living.filter(person => partnered(person.id)).length / 2,
    youHaveAPartner: partnered(me), singleAdultsOfChildBearingAge: single.length,
    single: single.slice(0, viewCaps.unpartnered).map(person => ({ id: person.id, name: person.name, age: age(person.id), household: world.households?.[person.household]?.name ?? person.household,
      seat: person.seat, closeFamily: kin(world, self, person) })) };
}
/**
 * V3 (Plumbing, wave 10, profile v12): a person's own stakes as facts: the seats they are named heir to, what their household
 * holds (standing places, seats, stores of each resource), matters their household left open (parked threads with a
 * member as a party, not only their own), and whether they may start a household of their own (an adult without a seat).
 * Live v11 centuries: later generations initiated as often per call as founders but saw only the founders' business.
 */
export function stakesOf(world: World, me: string) {
  const person = world.people![me], s = world.settlement!;
  const house = world.households![person.household];
  const members = new Set(house.members);
  const own = Object.values(world.places ?? {}).filter(place => isStanding(place) && ownersHouseholds(place).includes(house.id));
  // PLUMBING V3: a person's own stakes, as facts.
  const open = Object.values(world.threads ?? {}).filter(thread => thread.status === 'parked' && thread.parties.some(id => members.has(id)) && !thread.parties.includes(me))
    .sort((a, b) => b.opened.year - a.opened.year || a.id.localeCompare(b.id)).slice(0, viewCaps.openMatters);
  // PLUMBING V3: a person's own stakes, as facts.
  return { heirTo: Object.values(s.seats).filter(seat => seat.heir === me).map(seat => ({ seat: seat.id, holder: seat.holder ? world.people?.[seat.holder]?.name ?? seat.holder : null })),
    // PLUMBING V3: a person's own stakes, as facts.
    yourHouseholdHolds: { places: own.length, seats: Object.values(s.seats).filter(seat => seat.holder && members.has(seat.holder)).map(seat => seat.id),
      placesYouHelpedBuild: own.filter(place => place.builders.includes(me)).length },
    openMattersOfYourHousehold: open.map(thread => ({ id: thread.id, topic: thread.topic, since: thread.opened.year, parties: thread.parties.map(id => world.people?.[id]?.name ?? id) })),
    youMayStartAHousehold: s.clock.year - person.born >= adultAge && !person.seat };
}
/** E35 (profile v9): the standing places of the named kinds, with their condition and whether their last upkeep was paid, as facts. */
function repairFacts(world: World, kinds: string[]) {
  return Object.values(world.places ?? {}).filter(place => place.kind && kinds.includes(place.kind) && isStanding(place)).slice(0, viewCaps.worldTurnPlaces).map(place => ({
    id: place.id, kind: place.kind, condition: Math.round(place.condition * 100), wearPerSeason: world.codexKinds?.[place.kind!]?.wear ?? 0,
    upkeepLapsedInLastYears: place.history.filter(entry => entry.kind === 'lapsed' && entry.year > (world.settlement?.clock.year ?? 0) - treadmillBounds.years).length,
    // V3 (wave 10, profile v12): the place's life (what a year without upkeep costs it, what a repair restores) and what its keeping household holds of its upkeep.
    ...(wave10(world) ? (() => { const life = placeLife(world, place)!; const keeper = place.maintainers.find(item => item.to === null)?.by.id ?? ownersHouseholds(place)[0];
      return { conditionLostPerYearWithoutUpkeep: life.conditionLostPerYearWithoutUpkeep, yearsUntilWornWithoutUpkeep: life.yearsUntilWornWithoutUpkeep, repairRestores: life.repairRestores,
        keeperHolds: Object.fromEntries(life.upkeepPerYear.map(item => [item.resource, round2(world.households?.[keeper ?? '']?.stocks[item.resource] ?? 0)])) }; })() : {}) }));
}
/**
 * E32 (wave 6, profile v8): the population trend as facts: living now, the people present at the founding (founders and
 * their households: not born here, not newcomers the world brought), newcomers, births in the last
 * `stallFacts.birthYears` years, and deaths in them.
 */
export function populationTrend(world: World) {
  const people = Object.values(world.people ?? {});
  const year = world.settlement?.clock.year ?? 0, from = year - stallFacts.birthYears + 1;
  // PLUMBING E32: newcomers' ids start with their arrival household's id (settlement-economy.ts applyEvent).
  const arrived = (id: string) => id.startsWith('h-arrivals-');
  const founding = people.filter(person => !person.parents.length && !arrived(person.id)).length;
  return { livingNow: people.filter(person => person.alive).length, atFounding: founding, newcomers: people.filter(person => arrived(person.id)).length,
    recentYears: stallFacts.birthYears, birthsInRecentYears: people.filter(person => person.parents.length > 0 && person.born >= from).length,
    deathsInRecentYears: people.filter(person => person.died !== null && person.died >= from).length };
}
/** Kinds whose places make any of `resources`. */
const producersOf = (world: World, resources: string[]) => Object.values(world.codexKinds ?? {}).filter(kind => kind.outputs.some(item => resources.includes(item.resource))).map(kind => kind.id).sort();
/**
 * E28 (wave 3): what the world needs to judge a correction of the breached metric, as facts: for each resource it
 * concerns, every zone that holds it (the pool after this season's regrowth, its most, its regrowth, what one worker
 * gathers there each season), the hands households put on gathering it, the kinds that make or take it (with how many
 * places of each stand), and for food what everyone eats a season.
 */
function correctionFacts(world: World, resources: string[]) {
  const houses = Object.values(world.households ?? {}).filter(house => house.members.some(id => world.people?.[id]?.alive));
  const plans = houses.map(house => allocateLabour(world, house, handsOf(world, house)));
  const people = houses.reduce((sum, house) => sum + house.members.filter(id => world.people?.[id]?.alive).length, 0);
  return resources.flatMap(id => {
    const resource = world.codexResources?.[id];
    if (!resource) return [];
    const standing = (kind: string) => Object.values(world.places ?? {}).filter(place => place.kind === kind && isStanding(place)).length;
    return [{ resource: id, regrowthPerZoneSeason: resource.regrowth, mostPerZone: resource.pool ?? 0, perWorkerBySeason: resource.wild ?? [], spoilage: resource.spoilage,
      zones: resource.zones.map(zone => ({ zone, pool: regrown(world, resource, zone), perWorkerThisSeason: round2(gatherRate(world, resource, zone)), households: houses.filter(house => house.zone === zone).length })),
      handsGathering: round2(plans.reduce((sum, plan) => sum + (plan.resources[id] ?? 0), 0)),
      hands: round2(houses.reduce((sum, house) => sum + handsOf(world, house), 0)),
      ...(id === foodResource ? { people, eatenPerSeason: people * foodPerPerson,
        // E32 (profile v8): the year's regrowth across the land against what the people here now eat in a year.
        ...(wave6Facts(world) ? { regrowsPerYearAcrossLand: round2(resource.regrowth * resource.zones.length * seasonsPerYear), eatenPerYear: people * foodPerPerson * seasonsPerYear, population: populationTrend(world) } : {}) } : {}),
      kindsMaking: Object.values(world.codexKinds ?? {}).filter(kind => kind.outputs.some(item => item.resource === id)).map(kind => ({ id: kind.id, standing: standing(kind.id) })),
      kindsTaking: Object.values(world.codexKinds ?? {}).filter(kind => [...kind.inputs, ...kind.upkeep].some(item => item.resource === id)).map(kind => ({ id: kind.id, standing: standing(kind.id) })) }];
  });
}
export type { SettlementPlan };

/** The era narrator's view: the era's top records, assembled locally, with their ids. */
export function narratorView(world: World, era: number) {
  const { highlights, counts } = eraHighlights(world, era);
  const s = world.settlement!;
  return { era, from: era * eraYears, to: Math.min((era + 1) * eraYears, s.settings.years) - 1, counts,
    records: highlights.map(item => ({ id: item.record, kind: item.kind, year: item.year, text: item.text, decidedByResidents: item.decided })),
    seats: Object.values(s.seats).map(seat => ({ id: seat.id, holders: seat.history.filter(entry => entry.to === null || entry.to >= era * eraYears).map(entry => world.people?.[entry.holder]?.name ?? entry.holder) })) };
}
