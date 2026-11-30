import type { World } from '../contracts/index.ts';
import { eraYears } from '../contracts/settlement.ts';
import type { SettlementPlan, TurnRequest, RulingRequest } from './settlement.ts';
import { describeTerms, eraOf, ownersHouseholds, reviewEvery, roundCap, seasonName, seatHolders } from './settlement.ts';
import { exposureClass, techTier } from './settlement-world.ts';
import { adultAge, eventBudget, eventsPerTurn, viewCaps } from './settlement-laws.ts';
import { defaultProfileRef, loadProfile } from './settlement-profiles.ts';
import { eraHighlights } from './settlement-read.ts';

// Fixed-size views. Every list is capped so a view stays well under the 40 KB provider cap.

// Instructions live in behavior profiles (packages/scenarios/profiles/*.json), loaded by id and version. These
// exports are the default profile's strings, kept for existing callers; per-run profiles come from profileOf(world).
const instructions = loadProfile(defaultProfileRef.id, defaultProfileRef.version);
export const residentTurnInstructions = instructions.residentInstructions;
export const worldRulingInstructions = instructions.worldRulingInstructions;
export const worldTurnInstructions = instructions.worldTurnInstructions;
export const narratorInstructions = instructions.narratorInstructions;

// PLUMBING V1: views keep the most recent items of each list (Stream B re-ranks by relevance so founder-era places stay visible).
const cap = <T>(items: T[], size: number) => items.slice(-size);

export function residentView(world: World, request: TurnRequest) {
  const s = world.settlement!;
  const me = world.people![request.person];
  const house = world.households![me.household];
  const people = world.people!;
  const threads = Object.values(world.threads ?? {}).filter(thread => thread.parties.includes(me.id) && thread.status === 'open');
  const matters = me.memory.openMatters.map(id => world.threads?.[id]).filter(thread => thread && thread.status === 'parked');
  const name = (id: string | null) => id ? people[id]?.name ?? id : null;
  const relationships = Object.entries(me.memory.relationships).filter(([id]) => people[id]?.alive).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[0].localeCompare(b[0])).slice(0, 8);
  return {
    you: { id: me.id, name: me.name, age: s.clock.year - me.born, household: house.id, seat: me.seat, values: me.values, temperament: me.temperament,
      skills: Object.entries(me.skills).map(([skill, item]) => ({ name: skill, level: item.level, teacher: name(item.teacher) })), roles: me.roles,
      parents: me.parents.map(id => ({ id, name: name(id), alive: !!people[id]?.alive })), children: me.children.map(id => ({ id, name: name(id), alive: !!people[id]?.alive })),
      dying: !!me.dying, comingOfAge: s.wakes.some(item => item.person === me.id && item.kind === 'coming_of_age'), extraVoice: !me.seat,
      // Structured memory, fixed size.
      relationships: relationships.map(([id, score]) => ({ id, name: name(id), trust: score })),
      notes: cap(me.memory.notes, 8), memory: cap(me.memory.events, 10), promises: cap(me.memory.promises ?? [], 6).map(item => ({ text: item.text, to: item.to.map(name), thread: item.thread, year: item.year, kept: item.kept })),
      handoverReceived: me.memory.handover ? { from: name(me.memory.handover.from), year: me.memory.handover.year, message: me.memory.handover.message, promises: me.memory.handover.promises.slice(0, 6),
        values: me.memory.handover.values.slice(0, 4), openMatters: me.memory.handover.openMatters.slice(0, 6) } : null,
      feedback: cap(me.memory.feedback, 6), inbox: cap(me.memory.inbox, 6) },
    seats: Object.values(s.seats).map(seat => ({ id: seat.id, holder: name(seat.holder), heir: name(seat.heir ?? null), yours: seat.holder === me.id })),
    succession: world.settlementRules?.['rule:succession'] ? { text: world.settlementRules['rule:succession'].text, worldDefault: !!world.settlementRules['rule:succession'].engineDefault } : null,
    when: { year: s.clock.year, season: seasonName(s.clock.season), era: eraOf(s.clock.year), nextReviewInYears: reviewEvery(s.thrift) },
    why: request.reasons,
    household: { id: house.id, name: house.name, zone: house.zone, members: house.members.filter(id => people[id]?.alive).slice(0, viewCaps.members).map(id => ({ id, name: people[id].name, age: s.clock.year - people[id].born,
      skills: Object.entries(people[id].skills).slice(0, 4).map(([skill, item]) => skill + ' ' + item.level), roles: people[id].roles.slice(0, 3) })),
      stocks: house.stocks, shortLastSeason: house.unmet },
    others: seatHolders(world).filter(id => id !== me.id).map(id => ({ id, name: people[id].name, household: people[id].household,
      trust: me.memory.relationships[id] ?? 0, roles: people[id].roles })),
    households: Object.values(world.households ?? {}).filter(item => item.members.some(id => people[id]?.alive)).slice(0, viewCaps.households).map(item => ({ id: item.id, name: item.name, people: item.members.filter(id => people[id]?.alive).length, zone: item.zone,
      adults: item.members.filter(id => people[id]?.alive && s.clock.year - people[id].born >= adultAge).slice(0, 6).map(id => ({ id, name: people[id].name })) })),
    zones: Object.values(s.zones).map(zone => ({ id: zone.id, name: zone.name, exposure: exposureClass(zone.exposure), claimedBy: zone.claimedBy,
      freeSlots: zone.slots - Object.values(world.places ?? {}).filter(place => place.zone === zone.id && place.status !== 'abandoned').length })),
    places: cap(Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned'), viewCaps.places).map(place => ({ id: place.id, name: place.name, archetype: place.archetype,
      zone: place.zone, status: place.status, condition: Math.round(place.condition * 100), capacity: place.capacity, owners: ownersHouseholds(place),
      holdings: place.holdings, access: place.access ? world.settlementRules?.[place.access]?.text ?? null : null,
      keeper: name(place.maintainers.find(item => item.to === null)?.person ?? null) ?? (place.maintainers.some(item => item.to === null) ? 'a household' : null) })),
    rules: cap(Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null), viewCaps.rules).map(rule => ({ id: rule.id, kind: rule.kind, text: rule.text, places: rule.places, zone: rule.zone })),
    threads: threads.slice(0, viewCaps.threads).map(thread => ({ id: thread.id, topic: thread.topic, tier: thread.tier, kind: thread.kind, awaitingYou: thread.awaiting.includes(me.id) && thread.lastRound !== world.minute,
      roundsLeft: Math.max(0, roundCap(thread, s.thrift) - thread.rounds), parties: thread.parties,
      current: { by: thread.revisions.at(-1)!.by, terms: thread.revisions.at(-1)!.terms, summary: describeTerms(world, thread.revisions.at(-1)!.terms) },
      responses: thread.responses, recent: cap(thread.recent, 6).map(message => ({ from: message.from, kind: message.kind, text: message.text })) })),
    openMatters: matters.slice(0, viewCaps.openMatters).map(thread => ({ id: thread!.id, topic: thread!.topic, lastTerms: describeTerms(world, thread!.revisions.at(-1)!.terms),
      reopensOn: thread!.reopen.map(item => item.kind) })),
    projects: cap(Object.values(world.settlementProjects ?? {}).filter(project => project.people.includes(me.id)), viewCaps.projects).map(project => ({ id: project.id, object: project.object, status: project.status,
      seasonsLeft: project.remaining, outcome: project.outcome })),
    thrift: s.thrift,
  };
}
// HARDCODED V2 -> world: the ruling view lists no existing kinds or economy (Stream A: show the codex).
export function rulingView(world: World, request: RulingRequest) {
  const project = world.settlementProjects![request.projects[0]];
  const s = world.settlement!;
  const place = project.place ? world.places![project.place] : undefined;
  const zone = project.terms.zone ? s.zones[project.terms.zone] : place ? s.zones[place.zone] : undefined;
  return {
    action: { verb: project.verb, object: project.object, offer: project.terms.offer },
    people: project.people.map(id => ({ id, skills: Object.entries(world.people![id].skills).map(([name, skill]) => ({ name, level: skill.level })) })),
    site: zone ? { zone: zone.id, name: zone.name, exposure: exposureClass(zone.exposure), description: zone.description } : null,
    target: place ? { id: place.id, archetype: place.archetype, condition: Math.round(place.condition * 100), status: place.status, capacity: place.capacity } : null,
    stocks: [...new Set(project.people.map(id => world.people![id].household))].map(id => ({ household: id, stocks: world.households![id].stocks })),
    hazard: s.settings.hazard, techTier: techTier(world), year: s.clock.year,
  };
}
export function worldTurnView(world: World) {
  const s = world.settlement!;
  return {
    year: s.clock.year, era: eraOf(s.clock.year), eraYears, hazard: s.settings.hazard,
    eventsRemaining: Math.max(0, s.events.budget - s.events.used), eventBudget: eventBudget(s.settings.hazard, s.settings.years), maxThisTurn: eventsPerTurn(s.settings.hazard),
    zones: Object.values(s.zones).map(zone => ({ id: zone.id, name: zone.name, exposure: exposureClass(zone.exposure) })),
    places: cap(Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned'), viewCaps.worldTurnPlaces).map(place => ({ id: place.id, archetype: place.archetype, zone: place.zone, condition: Math.round(place.condition * 100), status: place.status })),
    households: Object.values(world.households ?? {}).map(house => ({ id: house.id, people: house.members.length, food: house.stocks.food })),
    recentEvents: cap(Object.values(world.settlementEvents ?? {}), viewCaps.recentEvents).map(event => ({ kind: event.kind, year: event.year, zone: event.zone })),
  };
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
