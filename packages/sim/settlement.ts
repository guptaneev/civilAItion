import { versions } from '../contracts/index.ts';
import type { Scene, World } from '../contracts/index.ts';
import { seatIds, settlementVersions } from '../contracts/settlement.ts';
import type { CallResult, FounderProfile, ForkChange, Household, Narration, Person, SeatId, SettlementInput, SettlementRule, SettlementSetup, SettlementState, Zone } from '../contracts/settlement.ts';
import { digest } from '../scenarios/index.ts';
import { Journal, worldHash } from './journal.ts';
import { nextGovernor } from './settlement-budget.ts';
import { eraOf, nameOf, order, st, successionRuleId, uniqueId, slug, w } from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { correctionDue, foundEconomy, runSeason } from './settlement-economy.ts';
import { adultAge, eraYears, eventBudget, exemptCap, maxRoundsPerSeason, seasonsPerYear, successionDefaultText, voicesCap, wave7ProfileVersion, wave13ProfileVersion, worldTurnEveryYears } from './settlement-laws.ts';
import { newPerson } from './settlement-people.ts';
import { defaultProfileRef, loadProfile } from './settlement-profiles.ts';
import { closeThread, callable, emptyAgency, pendingBusiness, runRound, staleThreads } from './settlement-threads.ts';
import { applyCompilations } from './settlement-compiler.ts';
import { terrainForSetup, terrainOf, terrainZones } from './settlement-terrain.ts';

// settlement-v1: residents choose society-scale actions, a world agent rules on their physics,
// and conversations run in tiered threads separate from the season clock.
//
// Module map (each stream owns its files; see docs/hardcoded-rules.md and docs/plan-v3.md section 7):
// - settlement.ts (shared, orchestration): setup, scene planning, narration, forks, runSettlement, and re-exports.
// - settlement-core.ts (shared): lookups, the scene context, history lines, feedback, wakes, memories.
// - settlement-threads.ts (Stream B): turns, replies, threads, rounds, conflicts, pacing glue.
// - settlement-actions.ts (Stream C): executing agreed actions, rules, claims, moves, roles, seats, succession.
// - settlement-economy.ts (Stream A): rulings, projects, world turns, events, deposits and access, seasons.
// - settlement-laws.ts (shared, row by row): every Law and Plumbing constant, with its inventory row.
// Rules '3' saves replay through the frozen copy in settlement-r3/ (see settlement-engine.ts).

export const defaultZones: Zone[] = terrainZones(terrainOf(undefined));

// ---------------------------------------------------------------- setup

export const defaultFounders: FounderProfile[] = [
  // Stream B: each default founder has distinct behavior traits (descriptions, never numbers), so the four differ in how they act.
  // L1 (wave 2): their values span different parts of life (kinship, fairness, craft and learning, freedom, belief, beauty,
  // standing, the land itself), none of them about food or any object, and each speaks in a voice of their own (L4).
  { name: 'Ari', age: 31, values: ['a promise once made is kept', 'the dead are remembered by name'], temperament: 'careful and watchful', skills: [{ name: 'carpentry', level: 2 }], relationships: [], household: { name: "Ari's household", members: [{ name: 'Tam', age: 29 }] }, stocks: {},
    traits: { risk: 'would rather wait than gamble what the household has', trust: 'trusts slowly, after seeing people keep their word', tradition: 'keeps to what has worked before', leadership: 'leads when no one else will', generosity: 'shares once his own are safe',
      voice: 'few words, chosen slowly; says what he will do, never what he feels' } },
  { name: 'Bryn', age: 27, values: ['everyone who works has a say', 'a craft is worth mastering for its own sake'], temperament: 'blunt and loyal', skills: [{ name: 'masonry', level: 2 }], relationships: [], household: { name: "Bryn's household", members: [] }, stocks: {},
    traits: { risk: 'takes a fair risk if the terms are plain', trust: 'trusts openly until someone cheats her, then not at all', tradition: 'cares little for custom, much for fairness', leadership: 'speaks up for others rather than leading them', generosity: 'gives exactly what is owed, and expects the same',
      voice: 'direct and plain, argues with reasons, names unfairness out loud' } },
  { name: 'Cato', age: 40, values: ['his children will stand higher than he did', 'the old songs and rites of his family'], temperament: 'stubborn and proud', skills: [{ name: 'farming', level: 3 }], relationships: [], household: { name: "Cato's household", members: [{ name: 'Lio', age: 38 }, { name: 'Pell', age: 9 }] }, stocks: {},
    traits: { risk: 'risks much for his family\'s standing, little otherwise', trust: 'trusts his own household before anyone else', tradition: 'holds hard to how his family has always done things', leadership: 'wants a say in whatever touches his family', generosity: 'tight with what he has, warm to those who helped him',
      voice: 'formal and long-winded, quotes his elders, takes offence easily' } },
  { name: 'Dara', age: 35, values: ['no one should be bound to a place against their will', 'there is beauty worth making in ordinary days'], temperament: 'curious and restless', skills: [{ name: 'herding', level: 2 }], relationships: [], household: { name: "Dara's household", members: [{ name: 'Ren', age: 12 }] }, stocks: {},
    traits: { risk: 'drawn to the untried', trust: 'trusts newcomers as readily as neighbours', tradition: 'impatient with habits nobody can explain', leadership: 'would rather go her own way than lead or follow', generosity: 'gives freely and forgets she did',
      voice: 'quick and playful, asks questions, teases people she likes' } },
];

export function initialSettlement(seed: string, setup: SettlementSetup): World {
  const people: Record<string, Person> = {}, households: Record<string, Household> = {};
  const taken = new Set<string>(), houseIds = new Set<string>();
  const seats = {} as SettlementState['seats'];
  const founders = setup.founders.map((profile, index) => {
    const id = uniqueId(slug(profile.name), taken);
    const household = uniqueId('h-' + id, houseIds);
    return { profile, id, household, seat: seatIds[index] as SeatId, index };
  });
  for (const { profile, id, household, seat } of founders) {
    people[id] = newPerson(id, profile.name, -profile.age, household, seat, profile);
    const members = [id];
    for (const member of profile.household.members) {
      const memberId = uniqueId(slug(member.name), taken);
      people[memberId] = newPerson(memberId, member.name, -member.age, household, null, undefined, member.age < adultAge ? 2 : 1);
      members.push(memberId);
    }
    households[household] = { id: household, name: profile.household.name, members, stocks: {}, home: null,
      zone: '', unmet: 0, shortSeasons: 0 };
    seats[seat] = { id: seat, holder: id, heir: null, handover: null, history: [{ holder: id, from: 0, to: null, reason: 'founder' }] };
  }
  for (const { profile, id } of founders) {
    for (const relation of profile.relationships) {
      const other = founders.find(founder => founder.seat === relation.seat);
      if (other && other.id !== id) people[id].memory.relationships[other.id] = relation.score;
    }
  }
  // Stream A (W8, E6, P3): the terrain (a preset, or a world-described spec recorded in the setup) founds the economy.
  const terrain = terrainForSetup(setup);
  // The behavior profile must exist at the recorded version before the run starts.
  const profile = setup.profile ?? defaultProfileRef;
  loadProfile(profile.id, profile.version);
  // P10 (profile v9): everyone present at the founding records the household they belonged to (children raised there count it as kin).
  if (Number(profile.version) >= wave7ProfileVersion) for (const house of Object.values(households)) for (const id of house.members) people[id].origin = house.id;
  for (const { household, index } of founders) households[household].zone = terrain.homes[index];
  const settlement: SettlementState = {
    settings: { years: setup.years, hazard: setup.hazard, voices: setup.voices ?? true, script: setup.script ?? null, ...(setup.narrator ? { narrator: true } : {}) },
    versions: settlementVersions, profile: { id: profile.id, version: profile.version }, modifiers: [],
    clock: { year: 0, season: 0 }, seats, zones: Object.fromEntries(terrainZones(terrain).map(zone => [zone.id, zone])),
    wakes: founders.map(founder => ({ person: founder.id, reason: 'The settlement is founded. Decide what your household will do first.', subject: null, cause: null, kind: 'founding' as const })),
    lastReview: 0, lastWorldTurn: -1, events: { budget: eventBudget(setup.hazard, setup.years), used: 0 }, roundsThisSeason: 0, thrift: false,
    counters: { rounds: 0, seasons: 0, residentTurns: 0, rulingsRequested: 0, rulingsFromTemplate: 0, worldTurns: 0, tooSmall: 0, rejectedRulings: 0 },
    voices: { used: 0, cap: voicesCap(setup.years) }, exempt: { used: 0, cap: exemptCap(setup.years) },
    decisions: { byEra: {}, byGeneration: {} }, demography: { births: 0, deaths: 0, departures: 0, successions: 0, comingOfAge: 0 },
    agency: emptyAgency(setup.years),
  };
  const settlementRules: Record<string, SettlementRule> = { [successionRuleId]: { id: successionRuleId, kind: 'succession', text: successionDefaultText,
    terms: { kind: 'succession', who: 'owners', households: [], share: 'all' }, parties: [], places: [], zone: null, start: 0, end: null, thread: null, engineDefault: true,
    revisions: [{ year: 0, season: 0, thread: null, text: successionDefaultText }] } };
  const blank = { food: 0, water: 0, wood: 0, reeds: 0, clay: 0 };
  // The world codex starts with the six stocks as resources (Stream A writes kinds, techniques and new resources).
  // T1 (wave 13): runs from profile v15 take the techniques the world wrote at the founding.
  const founded = foundEconomy(terrain, households, Object.fromEntries(founders.map(({ profile, household }) => [household, profile.stocks])), setup.startingStocks, Number(profile.version) >= wave13ProfileVersion);
  settlement.economy = founded.economy;
  const codexResources = founded.codexResources;
  return {
    engine: 'settlement-v1', settlement, people, households, places: founded.places, threads: {}, settlementRules, settlementProjects: {}, settlementEvents: {}, rulingTemplates: {},
    codexResources, codexKinds: founded.codexKinds, codexTechniques: founded.codexTechniques, codexRevisions: founded.codexRevisions,
    seed, variant: 'riverbank', policy: 'selective', rules: [], ruleSet: digest({ settlementVersions, versions }).slice(0, 12), versions, minute: 0,
    horizon: setup.years * seasonsPerYear,
    // Legacy registers stay empty: settlement-v1 never uses the fixed four `Resident` actors.
    sites: {}, paths: [], actors: {} as World['actors'], lots: {}, messages: {}, projects: {}, agreements: {}, receipts: {}, decisions: {}, precedents: {},
    schedule: [], unavailable: [], weather: 'clear', blocked: [], opportunities: [],
    totals: { initial: { ...blank }, consumed: { ...blank }, lost: { ...blank }, built: { ...blank }, unmet: 0, labor: 0, travel: 0 },
  };
}

// ---------------------------------------------------------------- planning a scene

export type TurnRequest = { id: string; person: string; seat: SeatId | null; reasons: string[] };
export type RulingRequest = { id: string; key: string; projects: string[] };
export type SettlementPlan =
  | { kind: 'round'; turns: TurnRequest[]; worldTurn: null; rulings: [] }
  | { kind: 'season'; turns: []; rulings: RulingRequest[]; worldTurn: { id: string } | null; narration: { id: string; era: number } | null };

export function worldTurnDue(world: World) {
  const s = st(world), { year, season } = s.clock;
  // Stream A: the run monitor may ask for a correction turn (section 3b.4) at the next season 0.
  return season === 0 && (s.lastWorldTurn !== year && (year > 0 && year % worldTurnEveryYears === 0 || year % eraYears === 0) || correctionDue(world));
}
/** A run is complete at its horizon once the last era's narration (if the run asks for one) is recorded. */
export const settlementComplete = (world: World) => world.minute >= world.horizon && !narrationDue(world);
export function prepareSettlement(world: World, number: number): SettlementPlan {
  const s = st(world);
  if (world.minute >= world.horizon) return { kind: 'season', turns: [], rulings: [], worldTurn: null, narration: narrationDue(world) };
  const business = pendingBusiness(world);
  // Seat holders speak for their households; other adults are called only as extra voices or when they come of age.
  const turns = order(world, [...business.keys()].filter(person => callable(world, person)))
    .map(person => ({ id: 's' + number + ':turn:' + person, person, seat: world.people![person].seat, reasons: business.get(person)! }));
  if ((turns.length || staleThreads(world).length) && s.roundsThisSeason < maxRoundsPerSeason) return { kind: 'round', turns, worldTurn: null, rulings: [] };
  const keys = new Map<string, string[]>();
  for (const project of Object.values(world.settlementProjects ?? {})) {
    if (project.status !== 'awaiting_ruling' || world.rulingTemplates?.[project.key]) continue;
    keys.set(project.key, [...(keys.get(project.key) ?? []), project.id]);
  }
  return { kind: 'season', turns: [], rulings: [...keys].map(([key, projects]) => ({ id: 's' + number + ':ruling:' + digest(key).slice(0, 16), key, projects })),
    worldTurn: worldTurnDue(world) ? { id: 's' + number + ':world-turn' } : null, narration: narrationDue(world) };
}
/** The era narrator writes once per completed era, at the first season of the next era (or at the horizon), when the run asks for it. */
export function narrationDue(world: World): { id: string; era: number } | null {
  const s = st(world);
  if (!s.settings.narrator || s.clock.season !== 0 || s.clock.year === 0) return null;
  const atEnd = world.minute >= world.horizon;
  if (s.clock.year % eraYears !== 0 && !atEnd) return null;
  const era = s.clock.year % eraYears === 0 ? s.clock.year / eraYears - 1 : eraOf(s.clock.year);
  return s.narrations?.[era] ? null : { id: 'era:' + era + ':narration', era };
}

// ---------------------------------------------------------------- narration, forks and the scene entry point

/** The era narrator's text, kept only if every cited record exists (it may not invent events). */
export function recordNarration(ctx: Ctx, era: number, result: CallResult<Narration> | undefined) {
  const value = result?.value;
  const world = w(ctx);
  const known = (id: string) => [world.places, world.threads, world.settlementRules, world.settlementProjects, world.settlementEvents, world.people, world.households].some(register => register?.[id])
    || (st(world).seats as Record<string, unknown>)[id] !== undefined;
  const missing = value?.cites.filter(id => !known(id)) ?? [];
  ctx.journal.emit({ category: 'world', title: value && !missing.length ? 'Era ' + era + ' narrated: ' + value.title : 'Era ' + era + ' has no narration',
    detail: !value ? result?.error ?? 'No narrator call for this era.' : missing.length ? 'The narration cited unknown records: ' + missing.join(', ') + '.' : value.summary.slice(0, 200) }, draft => {
    // Recorded either way so the era is not asked again.
    st(draft).narrations = { ...(st(draft).narrations ?? {}), [era]: value && !missing.length ? value : { title: '', summary: '', cites: [] } };
  });
}
/** Applies a fork-from-here change at the start of the fork's first scene. */
export function applyFork(ctx: Ctx, change: ForkChange) {
  const world = w(ctx);
  const title = 'Fork change: ' + (change.kind === 'founder' ? (change.replace ? nameOf(world, change.person) + ' replaced by ' + (change.name ?? 'a new founder') : nameOf(world, change.person) + '’s traits') : change.kind === 'hazard' ? 'hazard ' + change.hazard
    : change.kind === 'outcome' ? change.project + ' will roll ' + change.outcome : change.thread + ' ' + change.status);
  if (change.kind === 'thread') {
    ctx.journal.emit({ category: 'world', title, detail: 'Changed by the player when forking.', subject: change.thread, links: [change.thread] }, () => undefined);
    const thread = world.threads?.[change.thread];
    if (!thread || !['open', 'parked'].includes(thread.status)) throw new Error('Thread ' + change.thread + ' is not open or parked here.');
    closeThread(ctx, change.thread, change.status);
    return;
  }
  ctx.journal.emit({ category: 'world', title, detail: 'Changed by the player when forking.', subject: change.kind === 'founder' ? change.person : change.kind === 'outcome' ? change.project : undefined }, draft => {
    const s = st(draft);
    if (change.kind === 'hazard') {
      s.settings.hazard = change.hazard;
      s.events.budget = Math.max(s.events.used, eventBudget(change.hazard, s.settings.years));
    } else if (change.kind === 'founder') {
      // Stream B: a trait edit changes the listed fields; a founder swap (`replace`) replaces the whole person in the same
      // place: name, values, temperament, traits and skills, with their memories, grudges and stances cleared. The seat,
      // household, family ties and threads stay (they belong to the place in society, not to the person).
      const person = draft.people?.[change.person];
      if (!person?.alive) throw new Error('No living person ' + change.person + '.');
      if (change.replace) {
        if (change.name) person.name = change.name;
        person.values = change.values ?? [];
        person.temperament = change.temperament ?? '';
        person.traits = Object.fromEntries(Object.entries(change.traits ?? {}).map(([trait, text]) => [trait.toLowerCase(), text]));
        person.skills = {};
        person.influences = [];
        person.agency = { ...person.agency, formed: s.clock.year, formedBy: 'setup' };
        person.memory = { ...person.memory, relationships: {}, notes: [], events: ['Took the place of the founder who was here before, in year ' + s.clock.year], feedback: [], inbox: [], stances: {}, promises: [], handover: null };
        for (const other of Object.values(draft.people ?? {})) if (other.id !== person.id && other.memory.relationships[person.id] !== undefined) other.memory.relationships[person.id] = 0;
      } else if (change.traits) person.traits = { ...(person.traits ?? {}), ...Object.fromEntries(Object.entries(change.traits).map(([trait, text]) => [trait.toLowerCase(), text])) };
      if (change.name) person.name = change.name;
      if (change.values) person.values = change.values;
      if (change.temperament !== undefined) person.temperament = change.temperament;
      if (change.skills) for (const skill of change.skills) {
        const name = skill.name.toLowerCase();
        if (skill.level === 0) delete person.skills[name];
        else person.skills[name] = { level: skill.level, teacher: person.skills[name]?.teacher ?? null, year: person.skills[name]?.year ?? s.clock.year };
      }
    } else {
      const project = draft.settlementProjects?.[change.project];
      if (!project || !['awaiting_ruling', 'building', 'stalled'].includes(project.status)) throw new Error('Project ' + change.project + ' has no roll left to fix.');
      project.forced = change.outcome;
    }
  });
}
/** The world a fork's first scene is planned from: the parent's state with the change applied. */
export function forkedWorld(previous: World, number: number, change: ForkChange) {
  const ctx: Ctx = { journal: new Journal(previous, number), frozen: previous, number, input: { kind: 'round', turns: {}, rulings: {} } };
  applyFork(ctx, change);
  return ctx.journal.world;
}
export function runSettlement(previous: World, number: number, input: SettlementInput): Scene {
  const journal = new Journal(previous, number);
  const ctx: Ctx = { journal, frozen: previous, number, input };
  if (input.fork) applyFork(ctx, input.fork);
  if (input.budget && input.budget.thrift !== st(journal.world).thrift) {
    journal.emit({ category: 'world', title: input.budget.thrift ? 'Thrift mode on' : 'Thrift mode off', detail: 'Era ' + input.budget.era + ' envelope ' + (input.budget.thrift ? 'is 80% spent.' : 'has room again.') }, draft => { st(draft).thrift = input.budget!.thrift; });
  }
  const governor = nextGovernor(st(journal.world).governor, input.budget, journal.world.minute);
  if (governor && governor !== st(journal.world).governor) {
    journal.emit({ category: 'world', title: 'Pacing allowance: ' + governor.allowance + ' resident call' + (governor.allowance === 1 ? '' : 's') + ' this season',
      detail: governor.exhausted ? 'The era envelope is spent: only contested, succession and crisis turns get calls.' : 'From era ' + input.budget!.era + '’s remaining dollars, plus ' + governor.bank + ' carried from last season.' }, draft => { st(draft).governor = governor; });
  }
  const plan = prepareSettlement(journal.world, number);
  if (input.kind !== plan.kind) throw new Error('Scene ' + number + ' input is a ' + input.kind + ' but the world expects a ' + plan.kind + '.');
  ctx.frozen = journal.world;
  if (input.kind === 'round') runRound(ctx);
  else runSeason(ctx);
  // Stream C: compile answers recorded in this scene apply after it (so they never change what the scene was planned as).
  applyCompilations(ctx);
  const world = journal.world;
  return { number, minute: world.minute, hash: worldHash(world), events: journal.events, state: world,
    input: { decisions: [], rulings: {}, routines: false, settlement: input } };
}

export type { Wake } from '../contracts/settlement.ts';

// ---------------------------------------------------------------- re-exports (external imports keep working)

export * from './settlement-core.ts';
export type { Ctx } from './settlement-core.ts';
export { businessItems, callable, closeThread, comingOfAgeWake, consenting, crisisWake, extraVoices, governBusiness, hasTerms, initialTier, openThread, pendingBusiness,
  reviewDue, roundCap, sameTerms, setLabour, staleThreads, threadDue, threadMessage, affectedParties } from './settlement-threads.ts';
export type { BusinessClass, BusinessItem } from './settlement-threads.ts';
export { execute, householdEmptied, nameHeir, succeed } from './settlement-actions.ts';
export { foundEconomy, shelterCapacity } from './settlement-economy.ts';
export { maxBatchSeasons, maxRoundsPerSeason, reviewEvery, successionDefaultText } from './settlement-laws.ts';
export { newPerson } from './settlement-people.ts';
