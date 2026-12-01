import type { World } from '../contracts/index.ts';
import { momentKinds } from '../contracts/settlement.ts';
import type {
  TechniqueDraft, CallResult, Correction, EconomyState, Household, KindDraft, KindEntry, MomentKind, Person, Place, Resource, ResourceDraft, SettlementProject, Stocks, TerrainSpec, WorldRuling, WorldTurn,
} from '../contracts/settlement.ts';
import { initialResources } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import { ageOf, clamp, eraOf, feedback, householdName, householdVoice, line, nameOf, outsidersHere, ownersHouseholds, placeOwnerVoices, remember, round2, seasonName, seatHolderOf, seatHolders, st, w, wake, when } from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import * as core from './settlement-core.ts';
import {
  campRing, damagedOutput, damagedShelter, destroyBelowCondition, eventAllowance, eventsPerTurn, exposureWear, floorHundredths, foodPerPerson, foodResource, householdBufferSeasons,
  labourDefault, lastSeason, maxBatchSeasons, monitorBounds, monitorSeason, outcomeScale, partialRepair, percent, percentScale, rejectionsToStall, rulingRepairs, stallReasonCap, seasonsPerYear, correctionStep, repairNeededBelow, seededRotation, severityCaps, shareFraction, stallAbandonYears, tolerance, treadmillBounds,
  workerShare, wornBelowCondition, skillOutput, correctionFields, wave3ProfileVersion, subsistenceSeasons, subsistenceHorizonSeasons, agreedWorkShare, techniqueBounds, conditionRound, hungerMonitor, routineKeeping,
} from './settlement-laws.ts';
import { ownershipFromTerms } from './settlement-actions.ts';
import { applyCompiledRules, pledgedHands, recordApplied, ruleAllows, teachingFactor, upkeepShares } from './settlement-compiler.ts';
import { newPerson, practise, practiseAtWork, shortfallSeasonEnd, uniqueName, yearEnd } from './settlement-people.ts';
import { businessItems, callable, governBusiness, recordPacing, reopen, staleThreads } from './settlement-threads.ts';
import { adjustOdds, bestSkill, damageChance, effectAmount, isCachedKey, kindFromDraft, normalizeObject, outcomeOf, repairProblem, roll, rulingKind, skillOf, validateKind, validateRuling, wave4Rulings, wave5Consistency, wave6Facts, wave7, wave8, wave9, wave10, wave11, wave12, wave13, wave14, baselineYield, techTier } from './settlement-world.ts';
import { narrationDue, recordNarration, worldTurnDue } from './settlement.ts';
import type { TechniqueUse } from './settlement-techniques.ts';
import { jointAvailable, jointCompletionLine, jointHands, payJointCost, recordJointHands, seasonsOfWork } from './settlement-society-view.ts';
import { householdFactor, madeFoods, spoilageFactor, techniqueContext, techniqueProblems, techniqueRecords, yieldBoost } from './settlement-techniques.ts';

// Stream A (codex and economy). The world writes the economy once per new thing (resources, kinds, event effects);
// this module applies it every season without a call: places run on their kind's inputs and outputs, households
// gather from zone pools that deplete and regrow, resources spoil, upkeep and wear follow each kind, shelter comes
// from places that relieve it. Rulings are cached by kind; stalled builds wait visibly, resume, or are abandoned. A
// run monitor asks the world for a correction when the economy leaves sane bounds.

/**
 * H3 (wave 2): records that a Law fallback decided an outcome (`fired`) or that the agents' own choice did. Uses
 * `countFallback` from settlement-core.ts (W-C) when present; until then writes the same `settlement.fallbacks` tally.
 */
export function countFallbackOn(draft: World, row: string, fired = true) {
  const shared = (core as unknown as { countFallback?: (world: World, row: string, fired?: boolean) => void }).countFallback;
  if (shared) return shared(draft, row, fired);
  const s = st(draft) as ReturnType<typeof st> & { fallbacks?: Record<string, { fired: number; outcomes: number; byYear?: Record<string, [number, number]> }> };
  const tally = (s.fallbacks ??= {})[row] ??= { fired: 0, outcomes: 0, byYear: {} };
  const year = String(s.clock.year);
  const was = tally.byYear?.[year] ?? [0, 0];
  tally.fired += fired ? 1 : 0;
  tally.outcomes += 1;
  tally.byYear = { ...tally.byYear, [year]: [was[0] + (fired ? 1 : 0), was[1] + 1] };
}

// ---------------------------------------------------------------- codex helpers

export const kindOf = (world: World, place: Place): KindEntry | undefined => place.kind ? world.codexKinds?.[place.kind] : undefined;
export const isStanding = (place: Place) => place.status === 'in_use' || place.status === 'damaged';

// ---------------------------------------------------------------- E30: projects, places and histories agree (wave 5, profile v7)

/** E30: the stall line a site carries: a planned site's own build says "Stalled", any other project names its verb. */
const stallText = (draft: World, project: SettlementProject, reason: string) =>
  // PLUMBING E30: a planned site is waiting on its own build; a standing place or ruin is waiting on the work named.
  draft.places?.[project.place!]?.status === 'planned' ? 'Stalled: ' + reason : project.verb.charAt(0).toUpperCase() + project.verb.slice(1).replace(/_/g, ' ') + ' stalled: ' + reason;
/** E30: whether a site's stall gets a history line (planned sites always; every site from profile v7). */
// PLUMBING E30: older saves wrote stall lines on planned sites only.
const linesStall = (draft: World, project: SettlementProject) => !!project.place && (draft.places?.[project.place]?.status === 'planned' || wave5Consistency(draft));
/**
 * E30: an open project that can no longer go ahead because its site was abandoned: one stalled (stalled work never resumes
 * on an abandoned site), or one still awaiting its ruling on a site that never stood. A repair awaiting its ruling on a
 * ruin stays open: if it succeeds it restores the ruin.
 */
// PLUMBING E30: which open projects close with an abandoned site.
const closesWithSite = (project: SettlementProject, place: Place | undefined) => !!place && place.status === 'abandoned' &&
  (project.status === 'stalled' || (project.status === 'awaiting_ruling' && (place.built === null || place.neverStood === true)));
/** E30: closes the open projects on an abandoned site (status abandoned), each with a line on the site. */
function closeOnSite(draft: World, placeId: string, except: string | null) {
  const place = draft.places![placeId];
  for (const project of Object.values(draft.settlementProjects ?? {}).filter(item => item.place === placeId && item.id !== except && closesWithSite(item, place)).sort((a, b) => a.id.localeCompare(b.id))) {
    project.status = 'abandoned';
    line(draft, placeId, { kind: 'failed', text: 'Closed with the site: "' + project.object + '" can no longer go ahead', threads: project.thread ? [project.thread] : [], project: project.id });
  }
}
/** E30 (profile v7): every season, open projects on sites abandoned for any reason (ruin, decision, a disaster, a failed or infeasible build) are closed. */
function closeOrphanedProjects(ctx: Ctx) {
  if (!wave5Consistency(w(ctx))) return;
  const world = w(ctx);
  const sites = [...new Set(Object.values(world.settlementProjects ?? {}).filter(project => project.place && closesWithSite(project, world.places?.[project.place])).map(project => project.place!))].sort();
  for (const site of sites) {
    const projects = Object.values(world.settlementProjects ?? {}).filter(project => project.place === site && closesWithSite(project, world.places![site])).map(project => project.id).sort();
    ctx.journal.emit({ category: 'work', title: 'Closed with an abandoned site: ' + world.places![site].name, detail: projects.join(', ') + ' can no longer go ahead.', subject: site, links: [site, ...projects] }, draft => closeOnSite(draft, site, null));
  }
}
const living = (world: World, house: Household) => house.members.filter(id => world.people?.[id]?.alive);
const amountOf = (stocks: Partial<Stocks>, id: string) => stocks[id] ?? 0;
const add = (stocks: Partial<Stocks>, id: string, amount: number) => { stocks[id] = round2(amountOf(stocks, id) + amount); };
const codexResourceIds = (world: World) => Object.keys(world.codexResources ?? {}).sort();
const landResources = (world: World) => Object.values(world.codexResources ?? {}).filter(item => item.zones.length).sort((a, b) => a.id.localeCompare(b.id));

/**
 * Shelter a household has (P3): its standing places whose kind relieves shelter, at their capacity (less when damaged).
 * From profile v9 (P11) a place several households own shelters each of them its share (split evenly), so shelter that
 * exists is counted once.
 */
export function shelterCapacity(world: World, house: string) {
  const places = Object.values(world.places ?? {}).filter(place => isStanding(place) && ownersHouseholds(place).includes(house) && kindOf(world, place)?.relieves.includes('shelter'));
  // LAW P11: shared shelter is split among its owners (each owner once), the total rounded down.
  if (wave7(world)) return Math.floor(round2(places.reduce((sum, place) => sum + place.capacity * (place.status === 'damaged' ? damagedShelter : 1) / new Set(ownersHouseholds(place)).size, 0)));
  return places.reduce((sum, place) => sum + Math.floor(place.capacity * (place.status === 'damaged' ? damagedShelter : 1)), 0);
}

/** Adds codex entries in a fixed order (resources, then kinds, each by id), recording a revision for each. */
function addToCodex(ctx: Ctx, resources: { draft: ResourceDraft; by: string }[], kinds: { draft: KindDraft; by: string }[]) {
  const seenResources = new Set<string>(), seenKinds = new Set<string>();
  const newResources = resources.sort((a, b) => a.draft.id.localeCompare(b.draft.id) || a.by.localeCompare(b.by)).filter(item => !seenResources.has(item.draft.id) && seenResources.add(item.draft.id) && !w(ctx).codexResources?.[item.draft.id]);
  const newKinds = kinds.sort((a, b) => a.draft.id.localeCompare(b.draft.id) || a.by.localeCompare(b.by)).filter(item => !seenKinds.has(item.draft.id) && seenKinds.add(item.draft.id) && !w(ctx).codexKinds?.[item.draft.id]);
  for (const item of newResources) ctx.journal.emit({ category: 'world', title: 'New resource: ' + item.draft.name, detail: item.draft.description, subject: 'resource:' + item.draft.id, links: [item.by] }, draft => {
    draft.codexResources![item.draft.id] = { ...initialResources([item.draft])[0], createdBy: item.by };
    revision(draft, 'codexResources', item.draft.id, 1, 'created', item.by, 'Made resource named in a ruling.');
  });
  for (const item of newKinds) ctx.journal.emit({ category: 'world', title: 'New kind: ' + item.draft.name, detail: describeKind(kindFromDraft(item.draft, item.by)), subject: 'kind:' + item.draft.id, links: [item.by] }, draft => {
    draft.codexKinds![item.draft.id] = kindFromDraft(item.draft, item.by);
    revision(draft, 'codexKinds', item.draft.id, 1, 'created', item.by, 'Written by the world for ' + item.by + '.');
  });
}
function revision(draft: World, register: 'codexResources' | 'codexKinds' | 'codexTechniques', id: string, version: number, change: 'created' | 'corrected', by: string, reason: string, before?: unknown) {
  const key = 'rev:' + register + ':' + id + ':' + version;
  draft.codexRevisions = draft.codexRevisions ?? {};
  draft.codexRevisions[key] = { id: key, entry: { register, id }, version, change, by, reason, ...when(draft), ...(before === undefined ? {} : { before }) };
  return key;
}
/**
 * T1 (wave 13, profile v15): techniques the world made known (an exploration, a find), checked before this call, added to
 * the codex in id order with their products as made resources; every voice is told, as a fact, what is now known here.
 */
export function addTechniques(draft: World, drafts: TechniqueDraft[], by: string, reason: string) {
  for (const item of [...drafts].sort((a, b) => a.id.localeCompare(b.id))) {
    if (draft.codexTechniques?.[item.id]) continue;
    const { technique, resource } = techniqueRecords(item, by, draft);
    draft.codexTechniques = { ...(draft.codexTechniques ?? {}), [item.id]: technique };
    revision(draft, 'codexTechniques', item.id, 1, 'created', by, reason);
    if (resource) { draft.codexResources![resource.id] = resource; revision(draft, 'codexResources', resource.id, 1, 'created', by, 'Made by ' + item.name + '.'); }
  }
}
const listAmounts = (items: { resource: string; amount: number }[]) => items.map(item => item.amount + ' ' + item.resource).join(', ') || 'nothing';
export function describeKind(kind: KindEntry) {
  return kind.name + ' (' + kind.renderFamily + '): costs ' + listAmounts(kind.cost) + ', ' + kind.seasons + ' seasons; each season takes ' + listAmounts(kind.inputs) +
    ' and makes ' + listAmounts(kind.outputs) + (kind.operators ? ' with ' + kind.operators + ' workers' : '') + '; holds ' + (kind.holds.join(', ') || 'nothing') + ' up to ' + kind.capacity +
    '; upkeep ' + listAmounts(kind.upkeep) + ' a year; wear ' + kind.wear + ' a season; relieves ' + (kind.relieves.join(', ') || 'nothing') + '.';
}

// ---------------------------------------------------------------- founding (E1, E4, E6, P3, W8)

/**
 * The economy a run is founded with, from its terrain: codex resources, the founding camp kind, one camp per household
 * in its home zone (P3: shelter that wears), full zone pools, and starting stocks (scenario value, else the terrain's;
 * each founder's own stocks win).
 */
export function foundEconomy(spec: TerrainSpec, households: Record<string, Household>, founderStocks: Record<string, Partial<Stocks>>, scenarioStocks?: Record<string, number>, withTechniques = false) {
  const resources = initialResources(spec.resources);
  // T1 (wave 13, profile v15): what the world wrote the land's materials can become, and their products as made resources.
  const written = withTechniques ? (spec.techniques ?? []).map(item => techniqueRecords(item, 'founding')) : [];
  for (const item of written) if (item.resource && !resources.some(entry => entry.id === item.resource!.id)) resources.push(item.resource);
  const codexTechniques = Object.fromEntries(written.map(item => [item.technique.id, item.technique]));
  const codexResources = Object.fromEntries(resources.map(item => [item.id, item]));
  const camp = kindFromDraft(spec.camp, 'founding');
  const codexKinds = { [camp.id]: camp };
  const at = { year: 0, season: 0 };
  const codexRevisions = Object.fromEntries([
    ...resources.map(item => ['rev:codexResources:' + item.id + ':1', { id: 'rev:codexResources:' + item.id + ':1', entry: { register: 'codexResources' as const, id: item.id }, version: 1, change: 'created' as const, by: 'founding', reason: 'Terrain: ' + spec.name + '.', ...at }]),
    ['rev:codexKinds:' + camp.id + ':1', { id: 'rev:codexKinds:' + camp.id + ':1', entry: { register: 'codexKinds' as const, id: camp.id }, version: 1, change: 'created' as const, by: 'founding', reason: 'The founding camp of ' + spec.name + '.', ...at }],
    ...written.map(item => ['rev:codexTechniques:' + item.technique.id + ':1', { id: 'rev:codexTechniques:' + item.technique.id + ':1', entry: { register: 'codexTechniques' as const, id: item.technique.id }, version: 1, change: 'created' as const, by: 'founding', reason: 'Known on ' + spec.name + ' at the founding.', ...at }]),
  ]);
  const base = Object.fromEntries(resources.map(item => [item.id, 0]));
  const start = scenarioStocks ?? Object.fromEntries(spec.startingStocks.map(item => [item.resource, item.amount]));
  const places: Record<string, Place> = {};
  for (const house of Object.values(households).sort((a, b) => a.id.localeCompare(b.id))) {
    // E1: resources are the terrain's; a scenario's or founder's stock of a resource this terrain does not have is dropped.
    const known = (items: Partial<Stocks>) => Object.fromEntries(Object.entries(items).filter(([id]) => id in base));
    house.stocks = { ...base, ...known(start), ...known(founderStocks[house.id] ?? {}) } as Stocks;
    const zone = spec.zones.find(item => item.id === house.zone)!;
    const id = 'place:camp:' + house.id;
    const index = Object.keys(places).filter(key => places[key].zone === zone.id).length;
    places[id] = { id, name: camp.name + ' of ' + house.name, purpose: camp.description ?? camp.name, archetype: camp.renderFamily, kind: camp.id, zone: zone.id,
      position: [round2(zone.center[0] + campRing.radius * Math.cos(index * campRing.step)), round2(zone.center[1] + campRing.radius * Math.sin(index * campRing.step))], capacity: camp.capacity, condition: 1, status: 'in_use',
      exposure: zone.exposure, owners: [{ kind: 'household', id: house.id }], builders: [], shares: { [house.id]: 1 },
      maintainers: [{ by: { kind: 'household', id: house.id }, agreement: null, from: 0, to: null, person: null }],
      access: null, holdings: {}, yield: {}, built: 0, project: null, history: [{ year: 0, season: 0, kind: 'built', text: 'A founding condition: standing at the founding, before any decision', threads: [] }] };
    house.home = id;
  }
  const pools: EconomyState['pools'] = Object.fromEntries(spec.zones.map(zone => [zone.id, Object.fromEntries(resources.filter(item => item.zones.includes(zone.id)).map(item => [item.id, item.pool ?? 0]))]));
  // E23: a preset (it carries its id) is fallback data; a recorded terrain spec was written by the world.
  const founding = { source: 'id' in spec ? 'preset' as const : 'world' as const, counted: false };
  return { codexResources, codexKinds, codexTechniques, codexRevisions, places, economy: { pools, correction: null, rotation: 0, founding } satisfies EconomyState };
}

// ---------------------------------------------------------------- rulings and projects (E9 to E15)

const housesOf = (world: World, people: string[]) => [...new Set(people.map(id => world.people![id]?.household).filter(Boolean))];
export function costOf(world: World, ruling: WorldRuling, kindId: string | null, verb: string) {
  const kind = kindId ? world.codexKinds?.[kindId] : undefined;
  return kind && (verb === 'build' || verb === 'repurpose') ? kind.cost.map(item => ({ stock: item.resource, amount: item.amount })) : ruling.cost.stocks.map(item => ({ stock: item.stock as string, amount: item.amount }));
}
/** Stocks the builders' households can put in (the sponsor's offer limits what the sponsor's household gives of that stock). */
function available(world: World, projectId: string, stock: string) {
  // LAW J2 (wave 13): what households pledged to a joint undertaking is what it can draw on.
  const pooled = jointAvailable(world, projectId, stock);
  if (pooled !== null) return pooled;
  const project = world.settlementProjects![projectId];
  const sponsorHouse = world.people?.[project.sponsor]?.household;
  return housesOf(world, project.people).reduce((sum, house) => {
    const own = amountOf(world.households![house].stocks, stock);
    const offer = project.terms.offer;
    return sum + (offer && offer.stock === stock && house === sponsorHouse ? Math.floor(own * shareFraction[offer.share]) : own);
  }, 0);
}
/** Pays a project's cost and starts it, or stalls it with the reason recorded on the site (section 4). */
function startProject(ctx: Ctx, projectId: string, links: string[], resumedBecause?: string) {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const { ruling, adjusted: odds } = project.ruling!;
  const cost = costOf(world, ruling, project.kind ?? null, project.verb);
  const short = cost.filter(item => available(world, projectId, item.stock) < item.amount).map(item => item.stock);
  if (short.length) {
    const reason = 'waiting on ' + short.join(' and ');
    ctx.journal.emit({ category: 'ruling', title: 'Stalled, ' + reason + ': ' + project.object, detail: project.object + ' needs ' + cost.map(item => item.amount + ' ' + item.stock).join(', ') + '.', person: project.sponsor, subject: projectId, links }, draft => {
      const record = draft.settlementProjects![projectId];
      const now = when(draft);
      record.status = 'stalled';
      record.stall = { reason, waitingOn: short, since: record.stall?.since ?? now, touched: now };
      if (linesStall(draft, record)) line(draft, record.place!, { kind: 'stalled', text: stallText(draft, record, reason), threads: record.thread ? [record.thread] : [], project: projectId });
      wake(draft, record.sponsor, '"' + record.object + '" is stalled, ' + reason + '.', projectId, null, 'stalled');
      for (const id of record.people) if (id !== record.sponsor) wake(draft, id, '"' + record.object + '" is stalled, ' + reason + '.', projectId, null, 'stalled');
    });
    return;
  }
  const ruled = (project.kind && (project.verb === 'build' || project.verb === 'repurpose') ? world.codexKinds?.[project.kind]?.seasons : undefined) ?? ruling.seasons;
  // P9: a compiled teaching-speed rule (a school) divides the seasons the world ruled teaching takes.
  const learner = project.verb === 'teach' ? project.people.find(id => id !== project.sponsor) : undefined;
  const seasons = learner ? Math.max(1, Math.round(ruled / teachingFactor(world, project.sponsor, learner, skillOf(project.object)))) : ruled;
  // PLUMBING A18 (profile v11): "1 season", not "1 seasons" (text only).
  const seasonsText = seasons + (seasons === 1 && wave9(world) ? ' season' : ' seasons');
  ctx.journal.emit({ category: 'ruling', title: (project.stall ? 'Resumed: ' : 'World ruling: ') + project.object, detail: seasonsText + ', ' + (cost.map(item => item.amount + ' ' + item.stock).join(', ') || 'no stock') + ', ' + ruling.cost.labor + ' labor; ' +
    odds.success + '% success, ' + odds.partial + '% partial, ' + odds.failure + '% failure (' + project.ruling!.source + ')', person: project.sponsor, subject: projectId, links }, draft => {
    const record = draft.settlementProjects![projectId];
    const houses = housesOf(draft, record.people);
    // LAW J2 (wave 13): a joint undertaking is paid from its pledges first (recorded per household); else the builders' households in order.
    if (!payJointCost(draft, projectId, cost)) for (const item of cost) {
      let due = item.amount;
      for (const house of houses) {
        const stocks = draft.households![house].stocks;
        const take = Math.min(due, amountOf(stocks, item.stock));
        stocks[item.stock] = round2(amountOf(stocks, item.stock) - take);
        due -= take;
      }
    }
    const resumed = !!record.stall;
    record.status = 'building';
    record.remaining = seasons;
    record.started = when(draft);
    record.stall = null;
    // Crash guard: a site that does not resolve gets no status or line.
    if (record.place && draft.places?.[record.place]) {
      const target = draft.places![record.place];
      if (target.status === 'planned') {
        target.status = 'building';
        const kind = record.kind ? draft.codexKinds?.[record.kind] : undefined;
        if (kind) target.archetype = kind.renderFamily;
        else target.archetype = record.ruling!.ruling.archetype;
      }
      line(draft, record.place, { kind: resumed ? 'resumed' : 'planned', text: (resumed ? 'Resumed: ' + (resumedBecause ? resumedBecause + '; ' : '') : 'World ruling: ') + seasonsText + ', ' + (cost.map(item => item.amount + ' ' + item.stock).join(', ') || 'no stock') +
        '; ' + odds.success + '% success, ' + odds.partial + '% partial, ' + odds.failure + '% failure', threads: record.thread ? [record.thread] : [], project: projectId, odds });
    }
  });
}
// PLUMBING E33 (and E37): only stalled projects waiting on materials, with a ruling to reuse, on a site not abandoned.
const waitsOnMaterials = (world: World, project: SettlementProject) => project.status === 'stalled' && !!project.ruling && (project.stall?.waitingOn.length ?? 0) > 0
  && (!project.place || world.places?.[project.place]?.status !== 'abandoned');
/**
 * E33 (Plumbing, wave 6, profile v8): an agreed project that stalled for materials resumes by itself at the start of a
 * season once the households that build it (its people's households, within the sponsor's offer) hold its whole cost: the
 * residents already agreed it, and holding the stock carries out that decision. It reuses its ruling (no new world call),
 * pays the cost then, and its site gets a "Resumed: materials now in hand" line. A new build of the same kind still
 * folds into it (section 4). A stall the world could not rule on waits on nothing in hand and is left as it is.
 */
function resumeInHand(ctx: Ctx) {
  if (!wave6Facts(w(ctx))) return;
  const stalled = Object.values(w(ctx).settlementProjects ?? {}).filter(project => waitsOnMaterials(w(ctx), project)).map(project => project.id).sort();
  for (const id of stalled) {
    const world = w(ctx);
    const project = world.settlementProjects![id];
    const cost = costOf(world, project.ruling!.ruling, project.kind ?? null, project.verb);
    if (cost.some(item => available(world, id, item.stock) < item.amount)) continue;
    startProject(ctx, id, [id, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])], 'materials now in hand');
  }
}
/**
 * Plumbing (state size): once a ruling's kind is in the codex, projects and the cache keep the ruling with a reference to
 * that kind instead of its full entry (the codex holds it, with its revisions). The recorded scene input keeps the full answer.
 */
const compact = (ruling: WorldRuling, kindId: string | null): WorldRuling => kindId && (ruling.newKind || ruling.newResources) ? { ...ruling, kind: kindId, newKind: null, newResources: null } : ruling;
function applyRuling(ctx: Ctx, projectId: string, ruling: WorldRuling, source: 'provider' | 'scripted' | 'template', kindId: string | null) {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const people = project.people.map(id => world.people![id]).filter(Boolean) as Person[];
  const place = project.place ? world.places?.[project.place] : undefined;
  const kind = kindId ? world.codexKinds?.[kindId] : place ? kindOf(world, place) : undefined;
  const odds = adjustOdds(ruling, people, project.terms, place, kind);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  if (!ruling.feasible) {
    ctx.journal.emit({ category: 'ruling', title: 'Ruled infeasible: ' + project.object, detail: ruling.reason, person: project.sponsor, subject: projectId, links }, draft => {
      const record = draft.settlementProjects![projectId];
      record.status = 'infeasible';
      record.ruling = { source, ruling: compact(ruling, kindId), adjusted: odds };
      // PLUMBING E30 (profile v7): only the site's own build abandons a planned site; any other infeasible project leaves the site as it is, with a line.
      const own = !wave5Consistency(draft) || (!!record.place && draft.places?.[record.place]?.project === projectId);
      if (record.place && draft.places?.[record.place]?.status === 'planned' && own) {
        draft.places![record.place].status = 'abandoned';
        if (wave4Rulings(draft)) draft.places![record.place].neverStood = true;
        line(draft, record.place, { kind: 'failed', text: 'Ruled infeasible: ' + ruling.reason, threads: record.thread ? [record.thread] : [], project: projectId });
      } else if (record.place && wave5Consistency(draft)) line(draft, record.place, { kind: 'failed', text: 'Ruled infeasible: ' + ruling.reason, threads: record.thread ? [record.thread] : [], project: projectId });
      for (const id of record.people) wake(draft, id, 'The world ruled "' + record.object + '" infeasible: ' + ruling.reason, projectId, null, 'infeasible');
    });
    return;
  }
  // Section 4: a new build of a kind its household already has stalled resumes the stalled one instead.
  const sponsorHouse = world.people?.[project.sponsor]?.household;
  const stalled = project.verb === 'build' && kindId && sponsorHouse ? Object.values(world.settlementProjects ?? {}).filter(item => item.id !== projectId && item.status === 'stalled' && item.verb === 'build' &&
    item.kind === kindId && world.people![item.sponsor]?.household === sponsorHouse).sort((a, b) => a.id.localeCompare(b.id))[0] : undefined;
  if (stalled) {
    ctx.journal.emit({ category: 'work', title: 'Resuming ' + stalled.object, detail: project.object + ' is the same kind as the stalled site; work resumes there.', person: project.sponsor, subject: stalled.id, links: [stalled.id, ...links] }, draft => {
      const record = draft.settlementProjects![projectId];
      record.status = 'merged';
      record.resumes = stalled.id;
      record.kind = kindId!;
      record.ruling = { source, ruling: compact(ruling, kindId), adjusted: odds };
      const old = draft.settlementProjects![stalled.id];
      old.people = [...new Set([...old.people, ...record.people])];
      old.stall = { ...old.stall!, touched: when(draft) };
      if (record.place && draft.places?.[record.place]?.status === 'planned') {
        draft.places![record.place].status = 'abandoned';
        if (wave4Rulings(draft)) draft.places![record.place].neverStood = true;
        line(draft, record.place, { kind: 'abandoned', text: 'Folded into the stalled site ' + (old.place ? draft.places?.[old.place]?.name ?? old.place : old.object), threads: record.thread ? [record.thread] : [], project: projectId });
      }
      if (record.thread && old.place) draft.threads![record.thread].produced = { ...draft.threads![record.thread].produced, project: stalled.id, place: old.place };
    });
    startProject(ctx, stalled.id, [stalled.id, ...(stalled.place ? [stalled.place] : [])]);
    return;
  }
  ctx.journal.emit({ category: 'ruling', title: 'Ruled: ' + project.object, detail: kind ? describeKind(kind) : ruling.reason, person: project.sponsor, subject: projectId, links }, draft => {
    const record = draft.settlementProjects![projectId];
    record.ruling = { source, ruling: compact(ruling, kindId), adjusted: odds };
    if (kindId) record.kind = kindId;
  });
  startProject(ctx, projectId, links);
}
/**
 * E17 / M5: a ruling that was refused, failed or rejected; projects on its key stall at `rejectionsToStall` (a line on the
 * site and a wake). E29 (wave 4, runs from profile v6): a validator rejection (`rejected`: its problems and the answer)
 * is first re-asked `rulingRepairs` times with those problems in the ruling view, counted, before it counts toward the
 * stall; the stall line then names the last problems, so the site's history says why.
 */
function rejectRuling(ctx: Ctx, project: { id: string; key: string }, title: string, detail: string, rejected?: { problems: string[]; answer: WorldRuling }) {
  const wave4 = wave4Rulings(w(ctx));
  const first = w(ctx).settlementProjects![project.id];
  const repair = wave4 && !!rejected && (first.repairs ?? 0) < rulingRepairs;
  ctx.journal.emit({ category: 'failure', title: repair ? title + '; asking the world to repair it' : title, detail, subject: project.id, links: [project.id] }, draft => {
    for (const item of Object.values(draft.settlementProjects!).filter(other => other.key === project.key && other.status === 'awaiting_ruling').sort((a, b) => a.id.localeCompare(b.id))) {
      if (wave4) item.rejected = rejected ? { problems: [...rejected.problems], answer: rejected.answer, scene: ctx.number } : null;
      if (repair) { item.repairs = (item.repairs ?? 0) + 1; continue; }
      item.rejections++;
      if (item.rejections < rejectionsToStall) continue;
      item.status = 'stalled';
      const why = wave4 && rejected ? ' (' + rejected.problems.join(' ').slice(0, stallReasonCap) + ')' : wave4 ? ' (' + detail.slice(0, stallReasonCap) + ')' : '';
      item.stall = { reason: 'the world could not rule on it' + why, waitingOn: [], since: when(draft), touched: when(draft) };
      if (linesStall(draft, item)) line(draft, item.place!, { kind: 'stalled', text: stallText(draft, item, 'the world could not rule on it' + why), threads: item.thread ? [item.thread] : [], project: item.id });
      wake(draft, item.sponsor, 'The world could not rule on "' + item.object + '".', item.id, null, 'ruling');
    }
    st(draft).counters.rejectedRulings++;
    if (repair) st(draft).counters.rulingRepairs = (st(draft).counters.rulingRepairs ?? 0) + 1;
  });
}
function resolveRulings(ctx: Ctx) {
  const pending = Object.values(w(ctx).settlementProjects ?? {}).filter(project => project.status === 'awaiting_ruling').sort((a, b) => a.id.localeCompare(b.id));
  if (!pending.length) return;
  // E22: the treadmill monitor counts each physical initiative once, in the year it first awaited a ruling.
  const logged = new Set((st(w(ctx)).economy?.initiatives ?? []).map(item => item.project));
  const fresh_ = pending.filter(project => !logged.has(project.id));
  if (fresh_.length) ctx.journal.emit({ category: 'world', title: 'Initiatives logged', detail: fresh_.map(item => item.id).join(', ') }, draft => {
    const economy = st(draft).economy!;
    economy.initiatives = [...(economy.initiatives ?? []), ...fresh_.map(item => ({ project: item.id, year: st(draft).clock.year }))];
  });
  // Pass 1: validate fresh rulings (in project order), then add every new codex entry in a fixed order (by id).
  const fresh = new Map<string, { result: CallResult<WorldRuling>; ruling: WorldRuling }>();
  const resources: { draft: ResourceDraft; by: string }[] = [], kinds: { draft: KindDraft; by: string }[] = [];
  for (const project of pending) {
    if (w(ctx).rulingTemplates?.[project.key] || fresh.has(project.key)) continue;
    const result = ctx.input.rulings[project.key];
    if (!result?.value) {
      // M5 (wave 2): a provider failure or refusal counts like a rejection, so a ruling the world cannot give stalls
      // after `rejectionsToStall` tries with a line and a wake instead of being re-requested (and paid for) every scene.
      if (result) rejectRuling(ctx, project, 'No ruling for ' + project.object, result.error ?? 'The world agent did not answer.');
      continue;
    }
    // E12: a trade with outsiders is checked against what the outsiders here want and offer.
    const visitors = project.verb === 'open_trade' ? outsidersHere(w(ctx), project.terms.zone) : [];
    const trade = visitors.length ? { wants: [...new Set(visitors.flatMap(item => item.wants))], offers: [...new Set(visitors.flatMap(item => item.offers))],
      ...(visitors.some(item => item.prices?.length) ? { prices: visitors.flatMap(item => item.prices ?? []) } : {}) } : undefined;
    const household = w(ctx).people![project.sponsor]?.household;
    const problems = validateRuling(w(ctx), result.value, { verb: project.verb, people: project.people.length, ...(trade ? { trade } : {}), ...(household ? { household } : {}), object: project.object });
    if (problems.length) {
      rejectRuling(ctx, project, 'Ruling rejected by the validator', problems.join(' '), { problems, answer: result.value });
      continue;
    }
    fresh.set(project.key, { result, ruling: result.value });
    // LAW T1 (wave 13, profile v15): an exploration ruled feasible makes its techniques known (checked with the ruling above).
    if (result.value.feasible && project.verb === 'explore' && wave13(w(ctx)) && result.value.newTechniques?.length) {
      const drafts = result.value.newTechniques;
      ctx.journal.emit({ category: 'world', title: 'Known from exploring: ' + drafts.map(item => item.name).join(', '), detail: project.object, subject: project.id, links: [project.id] }, draft => {
        addTechniques(draft, drafts, project.id, 'Made known by exploring: ' + project.object + '.');
        for (const person of draft.settlementProjects![project.id].people) wake(draft, person, 'Now known here: ' + drafts.map(item => item.name + ' (' + item.id + ')').join(', ') + '.', project.id, null, 'completion');
      });
    }
    if (result.value.feasible) {
      for (const draft of result.value.newResources ?? []) resources.push({ draft, by: project.id });
      const named = rulingKind(w(ctx), result.value);
      if (named?.draft) kinds.push({ draft: named.draft, by: project.id });
    }
  }
  // Two rulings in one scene may write the same new kind: the first by id wins, and the second is re-checked against it.
  addToCodex(ctx, resources, kinds);
  // Pass 2: apply, caching rulings by kind (never one-off stock effects).
  for (const project of pending) {
    if (w(ctx).settlementProjects![project.id].status !== 'awaiting_ruling') continue;
    const template = w(ctx).rulingTemplates?.[project.key];
    if (template) {
      ctx.journal.emit({ category: 'ruling', title: 'Ruling from cached kind', detail: project.key + (template.kind ? ' -> ' + template.kind : ''), subject: project.id, links: [project.id] }, draft => {
        draft.rulingTemplates![project.key].uses++;
        st(draft).counters.rulingsFromTemplate++;
      });
      applyRuling(ctx, project.id, template.ruling, 'template', template.kind ?? null);
      continue;
    }
    const item = fresh.get(project.key);
    if (!item) continue;
    const kindId = item.ruling.feasible ? rulingKind(w(ctx), item.ruling)?.id ?? null : null;
    if (kindId && !w(ctx).codexKinds?.[kindId]) continue;
    ctx.journal.emit({ category: 'ruling', title: isCachedKey(project.key) && item.ruling.feasible ? 'Ruling cached for its kind' : 'One-off ruling', detail: project.key + (kindId ? ' -> ' + kindId : ''), subject: project.id, links: [project.id] }, draft => {
      st(draft).counters.rulingsRequested++;
      if (isCachedKey(project.key) && item.ruling.feasible) draft.rulingTemplates![project.key] = { key: project.key, ruling: compact(item.ruling, kindId), source: item.result.source, year: st(draft).clock.year, uses: 0, ...(kindId ? { kind: kindId } : {}) };
    });
    applyRuling(ctx, project.id, item.ruling, item.result.source, kindId);
    // Later projects with the same key this scene reuse the now-cached ruling (they still roll individually).
  }
}
function finishProject(ctx: Ctx, projectId: string) {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const { ruling, adjusted } = project.ruling!;
  const value = roll(world.seed, projectId);
  const outcome = project.forced ?? outcomeOf(adjusted, value);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  const scale = outcomeScale[outcome];
  const momentKind = project.verb === 'repair' ? 'repair' as const : project.verb === 'teach' ? 'teaching' as const : outcome === 'failure' && project.verb === 'build' ? 'abandon' as const : 'build' as const;
  // O1, O2, O4 (Stream C): owners, keeper and output shares come from the agreed terms, with the law fallback there.
  const ownership = ownershipFromTerms(world, project);
  ctx.journal.emit({ category: 'work', title: (outcome === 'success' ? 'Completed: ' : outcome === 'partial' ? 'Partly completed: ' : 'Failed: ') + project.object,
    detail: adjusted.success + '% success, rolled ' + outcome + ' (' + value + ')' + (project.forced ? ', fixed by a fork' : ''), person: project.sponsor, subject: projectId, links,
    snapshot: { kind: 'build', year: st(world).clock.year, practice: projectId },
    moment: { kind: momentKind, record: projectId, people: project.people.map(id => ({ id, part: project.verb !== 'teach' ? 'builder' as const : id === project.sponsor ? 'speaker' as const : 'subject' as const })) } }, draft => {
    const record = draft.settlementProjects![projectId];
    record.status = outcome === 'success' ? 'succeeded' : outcome === 'partial' ? 'partial' : 'failed';
    record.roll = value;
    record.outcome = outcome;
    record.finished = when(draft);
    const offer = record.terms.offer;
    const sponsorHouse = draft.people?.[record.sponsor]?.household;
    // Crash guard: a project whose site does not resolve changes no place.
    if (record.place && !draft.places?.[record.place]) { /* nothing to build on */ }
    else if (record.place) {
      const place = draft.places![record.place];
      const threads = record.thread ? [record.thread] : [];
      const kind = (record.verb === 'repair' ? kindOf(draft, place) : record.kind ? draft.codexKinds?.[record.kind] : undefined);
      if (outcome === 'failure') {
        if (record.verb === 'build') place.status = 'abandoned';
        line(draft, record.place, { kind: 'failed', text: record.verb + ' failed: ' + adjusted.success + '% success, rolled failure', threads, project: projectId, odds: adjusted, rolled: outcome, roll: value });
      } else {
        // L3 (wave 2): the size of the offer no longer scales capacity; the kind's capacity is the world's.
        const factor = 1;
        let restored = false;
        if (record.verb === 'build' || record.verb === 'repurpose') {
          place.capacity = Math.round((kind?.capacity ?? ruling.capacity) * factor * scale);
          place.condition = outcomeScale[outcome];
          place.archetype = kind?.renderFamily ?? ruling.archetype;
          if (kind) place.kind = kind.id;
          place.status = 'in_use';
          if (record.verb === 'repurpose') place.purpose = record.object;
          place.built ??= st(draft).clock.year;
          if (record.verb === 'build') {
            place.owners = ownership.owners.length ? ownership.owners : place.owners;
            place.shares = ownership.shares;
          }
          place.holdings = Object.fromEntries((kind?.holds ?? []).map(id => [id, amountOf(place.holdings, id)]));
          if (ownership.keeper && !place.maintainers.some(item => item.to === null)) {
            place.maintainers = [...place.maintainers, { by: { kind: 'household' as const, id: ownership.keeper.household }, agreement: record.thread, from: st(draft).clock.year, to: null, person: ownership.keeper.person }];
          }
        } else if (record.verb === 'repair') {
          // E9 (world): the kind's repair restores condition, else the ruling's condition effect; a partial repair restores half.
          const restore = kind?.repair ?? (ruling.effects.find(effect => effect.kind === 'condition')?.amount ?? 0) / percentScale;
          place.condition = round2(clamp(place.condition + restore * (outcome === 'success' ? outcomeScale.success : partialRepair), 0, 1));
          if (place.status === 'damaged' && place.condition >= wornBelowCondition) place.status = 'in_use';
          // PLUMBING E30 (profile v7): a repair that restores a ruin (a place that stood) brings it back into use, so state and condition agree.
          else if (place.status === 'abandoned' && wave5Consistency(draft) && place.condition > 0 && place.built !== null && !place.neverStood) {
            place.status = place.condition >= wornBelowCondition ? 'in_use' : 'damaged';
            restored = true;
          }
        }
        // Capacity and condition effects still apply on top of the kind; output, storage and stock live in the codex.
        for (const effect of ruling.effects) {
          if (effect.kind === 'capacity') place.capacity = Math.round(effectAmount(effect) * scale * factor);
          if (effect.kind === 'condition' && record.verb !== 'repair') place.condition = round2(clamp(place.condition + effectAmount(effect) * scale / percentScale, 0, 1));
        }
        // LAW P14 (profile v11): building or repairing a place practises the builders' skills its kind names.
        for (const id of record.people) practise(draft, id, kind?.skills ?? [], st(draft).clock.year);
        const kindLine = record.verb === 'repair' ? 'repaired' as const : outcome === 'success' ? 'built' as const : 'partial' as const;
        line(draft, record.place, { kind: kindLine, text: (restored ? 'Restored from ruin' : record.verb === 'repair' ? 'Repaired' : 'Built') + ' by ' + record.people.map(id => nameOf(draft, id)).join(' and ') + ': ' + adjusted.success + '% success, rolled ' + outcome, threads, project: projectId, odds: adjusted, rolled: outcome, roll: value });
        jointCompletionLine(draft, projectId); // LAW J2 (wave 13): joint work's line names who built it and what each gave.
      }
    // P9 (world): a teaching ruling's `skill` effect is the level a learner reaches (a partial outcome reaches part of it);
    // the Law caps it at the teacher's own level, and nobody loses a level they already hold.
    } else if (record.verb === 'teach') {
      if (outcome !== 'failure') {
        const skill = skillOf(record.object);
        const teacher = draft.people?.[record.sponsor]?.skills[skill]?.level ?? 0;
        const target = Math.round(Math.max(0, ...ruling.effects.filter(effect => effect.kind === 'skill').map(effectAmount)) * scale);
        for (const id of record.people.filter(item => item !== record.sponsor && draft.people![item]?.alive)) {
          const person = draft.people![id];
          const current = person.skills[skill]?.level ?? 0;
          const level = Math.max(current, Math.min(teacher, target));
          if (level <= current) continue;
          person.skills[skill] = { level, teacher: record.sponsor, year: st(draft).clock.year };
          remember(person, 'Learned ' + skill + ' from ' + nameOf(draft, record.sponsor) + ' in year ' + st(draft).clock.year);
        }
      }
    // E12 (world, within the validator's bounds): explore and other placeless verbs, and a trade with the outsiders the world
    // brought (only what they offer comes in, only what they want goes out), are one-off stock effects for the sponsor's household.
    // A trade between households never reaches a ruling: it is applied as the households agreed (settlement-actions.ts).
    } else if (outcome !== 'failure' && sponsorHouse && draft.households?.[sponsorHouse]) {
      for (const effect of ruling.effects) if (effect.kind === 'stock' && effect.stock) {
        const stocks = draft.households![sponsorHouse].stocks;
        const amount = effectAmount(effect) * scale;
        // A loss takes no more than the household holds.
        add(stocks, effect.stock, amount < 0 ? -Math.min(Math.max(0, amountOf(stocks, effect.stock)), -amount) : amount);
      }
    }
    // Crash guard: only people who still resolve are told (an unresolved id here used to throw).
    for (const id of record.people.filter(item => draft.people?.[item])) {
      wake(draft, id, (outcome === 'failure' ? 'Failed: ' : 'Finished: ') + record.object + ' (' + outcome + ').', projectId, null, outcome === 'failure' ? 'failure' : 'completion');
      remember(draft.people![id], record.object + ': ' + outcome + ' in year ' + st(draft).clock.year);
    }
  });
}
/** Section 4: stalled sites untouched for the law's years are abandoned, with the reason on the site. */
function abandonStale(ctx: Ctx) {
  const { year, season } = st(w(ctx)).clock;
  const wave5 = wave5Consistency(w(ctx));
  for (const project of Object.values(w(ctx).settlementProjects ?? {}).filter(item => item.status === 'stalled').sort((a, b) => a.id.localeCompare(b.id))) {
    // PLUMBING E30 (profile v7): a project closed with its site earlier this season is not abandoned (or told) again.
    if (wave5 && w(ctx).settlementProjects![project.id].status !== 'stalled') continue;
    const touched = project.stall?.touched ?? project.started ?? { year: 0, season: 0 };
    if ((year - touched.year) * seasonsPerYear + season - touched.season < stallAbandonYears * seasonsPerYear) continue;
    // PLUMBING E30 (profile v7): only work that leaves its site unbuilt abandons the site and makes an "abandoned site" moment;
    // given-up work on a standing place or a ruin is told on that place, which stays as it is.
    const leavesSite = !!project.place && ['planned', 'building'].includes(w(ctx).places?.[project.place]?.status ?? '');
    const siteMoment = !!project.place && (!wave5 || leavesSite);
    ctx.journal.emit({ category: 'work', title: (siteMoment ? 'Abandoned site: ' : 'Given up: ') + project.object, detail: 'Untouched for ' + stallAbandonYears + ' years while ' + (project.stall?.reason ?? 'stalled') + '.', person: project.sponsor, subject: project.id,
      links: [project.id, ...(project.place ? [project.place] : [])], ...(siteMoment ? { moment: { kind: 'abandon' as const, record: project.place! } } : {}) }, draft => {
      const record = draft.settlementProjects![project.id];
      record.status = 'abandoned';
      if (record.place && ['planned', 'building'].includes(draft.places?.[record.place]?.status ?? '')) {
        if (wave4Rulings(draft) && draft.places![record.place].status === 'planned') draft.places![record.place].neverStood = true;
        draft.places![record.place].status = 'abandoned';
        line(draft, record.place, { kind: 'abandoned', text: 'Abandoned: untouched for ' + stallAbandonYears + ' years while ' + (record.stall?.reason ?? 'stalled'), threads: record.thread ? [record.thread] : [], project: project.id });
        if (wave5) closeOnSite(draft, record.place, record.id);
      } else if (record.place && wave5) {
        line(draft, record.place, { kind: 'failed', text: record.verb.charAt(0).toUpperCase() + record.verb.slice(1).replace(/_/g, ' ') + ' given up: untouched for ' + stallAbandonYears + ' years while ' + (record.stall?.reason ?? 'stalled'), threads: record.thread ? [record.thread] : [], project: project.id });
      }
      wake(draft, record.sponsor, wave5 && !leavesSite ? '"' + record.object + '" was given up after ' + stallAbandonYears + ' untouched years.' : 'The stalled site "' + record.object + '" was abandoned after ' + stallAbandonYears + ' untouched years.', project.id, null, 'abandoned');
    });
  }
  closeOrphanedProjects(ctx);
}

// ---------------------------------------------------------------- world turns and events (W1 to W6)

function worldTurn(ctx: Ctx, result: CallResult<WorldTurn> | undefined) {
  ctx.journal.emit({ category: 'world', title: 'World turn', detail: result?.value?.note || result?.error || 'The world agent considered the settlement.' }, draft => {
    st(draft).lastWorldTurn = st(draft).clock.year;
    st(draft).counters.worldTurns++;
  });
  const pending = st(w(ctx)).economy?.correction;
  if (result?.value?.corrections?.length) applyCorrections(ctx, result.value.corrections, pending ?? null);
  if (pending) ctx.journal.emit({ category: 'world', title: 'Correction turn closed', detail: pending.reason }, draft => { st(draft).economy!.correction = null; });
  if (!result?.value) return;
  const s = st(w(ctx));
  let allowed = eventsPerTurn(s.settings.hazard);
  for (const event of result.value.events) {
    // LAW W7 (wave 10, profile v12): an event of pure good fortune (no damage, no loss: arrivals, traders, a find, a good
    // season) draws on its own allowance, paced like the hazard budget, so a run's luck is not spent only on hazards.
    const fortune = wave10(w(ctx)) && isFortune(event);
    if (fortune && allowed > 0) {
      if ((st(w(ctx)).events.fortuneUsed ?? 0) >= fortuneCeiling(w(ctx))) { ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'This era\u2019s share of good fortune is used; what is left opens with the next era.' }, () => undefined); continue; }
      if (event.zone && !s.zones[event.zone]) { ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'Unknown zone.' }, () => undefined); continue; }
      allowed--;
      applyEvent(ctx, event, true);
      continue;
    }
    if (allowed <= 0 || st(w(ctx)).events.used >= eventCeiling(w(ctx))) {
      ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: wave9(w(ctx)) && st(w(ctx)).events.used < st(w(ctx)).events.budget && allowed > 0
        ? 'This era\u2019s share of the event budget is used; what is left opens with the next era.' : 'Over the per-turn or per-run event budget.' }, () => undefined);
      continue;
    }
    if (event.zone && !s.zones[event.zone]) { ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'Unknown zone.' }, () => undefined); continue; }
    allowed--;
    applyEvent(ctx, event);
  }
}
/**
 * W7 (Plumbing): how many events the run may have used by now: the whole budget before profile v11; from v11 the share of
 * the budget open through the current era (`eventAllowance`), unused shares carried forward.
 */
export function eventCeiling(world: World) {
  const s = st(world);
  return wave9(world) ? eventAllowance(s.events.budget, s.settings.years, s.clock.year) : s.events.budget;
}
/** W7 (Plumbing, wave 10, profile v12): the good-fortune allowance, paced across eras like the hazard budget and of the same size. */
export function fortuneCeiling(world: World) {
  const s = st(world);
  return eventAllowance(s.events.budget, s.settings.years, s.clock.year);
}
type WorldEvent = WorldTurn['events'][number];
/**
 * W7 (wave 10): good fortune: an event that damages nothing and takes nothing away (every effect a gain or a factor of at
 * least 1) and brings something (newcomers, traders, a find or a gain). An event that does nothing at all is not fortune.
 */
export function isFortune(event: WorldEvent) {
  if ((event.damage ?? 0) > 0 && (event.reach ?? 'none') !== 'none') return false;
  const effects = event.effects ?? [];
  if (!effects.every(effect => effect.kind === 'modifier' ? (effect.factor ?? 1) >= 1 : (effect.amount ?? 0) > 0)) return false;
  return effects.some(effect => effect.kind === 'modifier' ? (effect.factor ?? 1) > 1 : true) || !!event.arrivals?.length || !!event.trade || !!event.discovery || !!event.technique;
}
/**
 * W9 (Law, wave 10, profile v12): a land resource found in the event's zone is bounded by the land as the world described
 * it: its pool, regrowth and yield per worker at most the largest of any land resource the codex holds (a known resource
 * found in a new zone keeps its own numbers). Null when the find is refused, with the reason.
 */
export function discoveryProblem(world: World, event: WorldEvent): string | null {
  const find = event.discovery;
  if (!find) return null;
  if (!event.zone || !st(world).zones[event.zone]) return 'a find needs a zone';
  const known = world.codexResources?.[find.id];
  if (known) return known.zones.length === 0 ? find.id + ' is made, not found in the land' : known.zones.includes(event.zone) ? find.id + ' already grows on the ' + st(world).zones[event.zone].name : null;
  const land = Object.values(world.codexResources ?? {}).filter(item => item.zones.length);
  const most = (value: (item: Resource) => number) => Math.max(0, ...land.map(value));
  if (find.pool > most(item => item.pool ?? 0) + tolerance) return 'a find holds at most ' + most(item => item.pool ?? 0) + ' a zone, as the richest land here does';
  if (find.regrowth > most(item => item.regrowth) + tolerance) return 'a find regrows at most ' + most(item => item.regrowth) + ' a season, as the richest land here does';
  if (find.wild.some((value, index) => value > most(item => item.wild?.[index] ?? 0) + tolerance)) return 'one worker gathers no more from a find than from the richest land here';
  return null;
}
function applyEvent(ctx: Ctx, event: WorldEvent, fortune = false) {
  const world = w(ctx);
  const s = st(world);
  const id = 'event:' + s.clock.year + ':' + s.clock.season + ':' + (s.events.used + 1);
  const severity = event.severity;
  const hazard = event.kind.toLowerCase();
  const reach = event.reach ?? 'none';
  const size = Math.min(event.damage ?? 0, severityCaps.damage[severity]);
  const candidates = size > 0 && reach !== 'none' ? Object.values(world.places ?? {}).filter(place => ['in_use', 'damaged', 'building'].includes(place.status) && (!event.zone || place.zone === event.zone))
    .sort((a, b) => a.id.localeCompare(b.id)) : [];
  const results = candidates.flatMap(place => {
    const vulnerability = kindOf(world, place)?.vulnerability[hazard] ?? 1;
    const chance = damageChance(reach, severity, place, vulnerability);
    if (chance <= 0) return [];
    const value = roll(world.seed, id + ':' + place.id);
    return [{ place: place.id, chance, roll: value, loss: Math.min(1, size * vulnerability), result: value < chance ? (place.condition < destroyBelowCondition ? 'destroyed' as const : 'damaged' as const) : 'survived' as const }];
  });
  const effects = (event.effects ?? []).filter(effect => world.codexResources?.[effect.resource] && (!effect.zone || s.zones[effect.zone]));
  const arrivals = (event.arrivals ?? []).slice(0, severityCaps.arrivals[severity]);
  const known = (ids: string[]) => [...new Set(ids)].filter(item => world.codexResources?.[item]).sort();
  const trade = event.trade && (known(event.trade.wants).length || known(event.trade.offers).length)
    ? { wants: known(event.trade.wants), offers: known(event.trade.offers), seasons: event.trade.seasons,
      // T7 (wave 13, profile v15): the outsiders' prices, for what they want and offer only.
      ...(wave13(world) && event.trade.prices?.length ? { prices: event.trade.prices.filter(item => known(event.trade!.wants).includes(item.want) && known(event.trade!.offers).includes(item.offer)).map(item => ({ ...item })) } : {}) } : null;
  const affectedPeople = new Set<string>();
  // W9 (wave 10): a find within the law's bounds, else declined with the reason (the rest of the event still happens).
  const findProblem = wave10(world) ? discoveryProblem(world, event) : null;
  const find = wave10(world) && event.discovery && !findProblem ? event.discovery : null;
  if (findProblem) ctx.journal.emit({ category: 'world', title: 'Find declined: ' + event.discovery!.name, detail: findProblem + '.' }, () => undefined);
  // LAW T1 (wave 13, profile v15): a technique the event makes known is checked against the codex (with the event's find).
  const techniqueAt = wave13(world) && event.technique ? (() => {
    const context = techniqueContext(world, baselineYield(world), techTier(world), techniqueBounds.perFind);
    if (find && !context.land.has(find.id)) context.land.set(find.id, true);
    return techniqueProblems([event.technique], context);
  })() : [];
  if (techniqueAt.length) ctx.journal.emit({ category: 'world', title: 'Technique declined: ' + event.technique!.name, detail: techniqueAt.join(' ') }, () => undefined);
  const technique = wave13(world) && event.technique && !techniqueAt.length ? event.technique : null;
  const damaged = results.some(item => item.result !== 'survived');
  const momentKind: MomentKind | null = (momentKinds as readonly string[]).includes(hazard) && (damaged || arrivals.length || effects.length) ? hazard as MomentKind
    : arrivals.length ? 'arrival' : damaged ? 'damage' : null;
  ctx.journal.emit({ category: 'world', title: event.kind.replace(/_/g, ' ') + (event.zone ? ' on the ' + s.zones[event.zone].name.toLowerCase() : ''), detail: event.text, subject: id, links: [id, ...results.map(item => item.place)],
    ...(momentKind ? { moment: { kind: momentKind, record: id } } : {}) }, draft => {
    const state = st(draft);
    if (fortune) state.events.fortuneUsed = (state.events.fortuneUsed ?? 0) + 1;
    else state.events.used++;
    for (const item of results) {
      const place = draft.places![item.place];
      for (const house of ownersHouseholds(place)) for (const member of draft.households![house]?.members ?? []) affectedPeople.add(member);
      if (item.result === 'survived') {
        line(draft, item.place, { kind: 'survived', text: 'Survived the ' + event.kind + ' (' + item.chance + '% damage chance, rolled ' + item.roll + ')', threads: [], event: id });
        continue;
      }
      // W4: the event's size times the kind's vulnerability (the world's); below the law's threshold a hit destroys.
      const loss = item.result === 'destroyed' ? 1 : item.loss;
      place.condition = round2(clamp(place.condition - loss, 0, 1));
      place.status = item.result === 'destroyed' ? 'abandoned' : 'damaged';
      for (const stock of Object.keys(place.holdings)) place.holdings[stock] = round2(amountOf(place.holdings, stock) * (1 - loss));
      line(draft, item.place, { kind: 'damaged', text: (item.result === 'destroyed' ? 'Destroyed' : 'Damaged') + ' by the ' + event.kind + ' (' + item.chance + '% damage chance, rolled ' + item.roll + ')', threads: [], event: id });
      for (const voice of placeOwnerVoices(draft, place)) wake(draft, voice, place.name + ' was ' + item.result + ' by the ' + event.kind + '.', item.place, id, 'damage');
    }
    // W2, W3: the event's own effects, inside the severity caps (a law).
    for (const effect of effects) {
      const houses = Object.values(draft.households!).filter(house => living(draft, house).length && (!effect.zone || house.zone === effect.zone)).sort((a, b) => a.id.localeCompare(b.id));
      if (effect.kind === 'modifier') {
        const factor = Math.max(severityCaps.factor[severity], Math.min(severityCaps.maxFactor, effect.factor ?? 1));
        const seasons = Math.min(severityCaps.seasons[severity], Math.max(1, effect.seasons ?? 1));
        state.modifiers = [...state.modifiers, { kind: event.kind, zone: effect.zone, factor, until: state.counters.seasons + seasons, event: id, resource: effect.resource }];
      } else if ((effect.amount ?? 0) > 0) {
        const gain = Math.min(severityCaps.gain[severity], effect.amount ?? 0);
        for (const house of houses) { add(house.stocks, effect.resource, gain); for (const member of living(draft, house)) affectedPeople.add(member); }
      } else {
        const loss = Math.min(severityCaps.loss[severity], effect.factor ?? severityCaps.loss[severity]);
        for (const house of houses) { house.stocks[effect.resource] = round2(amountOf(house.stocks, effect.resource) * (1 - loss)); for (const member of living(draft, house)) affectedPeople.add(member); }
        const pools = state.economy?.pools ?? {};
        for (const zone of Object.keys(pools)) if ((!effect.zone || zone === effect.zone) && pools[zone][effect.resource] !== undefined) pools[zone][effect.resource] = round2(pools[zone][effect.resource] * (1 - loss));
      }
    }
    // W6, L2 (wave 2): newcomers as the world describes them. The world never places them: their household has no zone
    // (and no home) until residents decide where they settle (a move); they arrive with nothing of their own.
    if (arrivals.length) {
      const house = 'h-arrivals-' + (Object.keys(draft.households!).length + 1);
      const members: string[] = [];
      arrivals.forEach((arrival, index) => {
        const person = house + '-' + (index + 1);
        // LAW P15 (profile v11): a newcomer whose name a living person bears takes the next numeral.
        draft.people![person] = newPerson(person, wave9(draft) ? uniqueName(draft, arrival.name.trim(), null) : arrival.name, state.clock.year - arrival.age, house, null, undefined, 1);
        draft.people![person].skills = Object.fromEntries(arrival.skills.map(skill => [skill.name.toLowerCase(), { level: skill.level, teacher: null, year: state.clock.year }]));
        affectedPeople.add(person);
        members.push(person);
      });
      draft.households![house] = { id: house, name: 'Household of ' + (wave9(draft) ? draft.people![members[0]].name : arrivals[0].name), members, stocks: Object.fromEntries(Object.keys(draft.codexResources ?? {}).map(key => [key, 0])) as Stocks, home: null, zone: '', unmet: 0, shortSeasons: 0,
        ...(wave9(draft) ? { founded: { year: state.clock.year, by: 'arrival' as const, from: null } } : {}) };
      const names = (wave9(draft) ? members.map(member => draft.people![member].name) : arrivals.map(item => item.name)).join(', ');
      // W6 (wave 10, profile v12): the wake says what the newcomers can do (their ages and skills), as facts.
      const skills = wave10(draft) ? ' ' + members.map(member => draft.people![member].name + ' (' + (state.clock.year - draft.people![member].born) + (Object.keys(draft.people![member].skills).length ? ', ' + Object.entries(draft.people![member].skills).map(([skill, item]) => skill + ' ' + item.level).join(', ') : '') + ')').join('; ') + '.' : '';
      for (const holder of seatHolders(draft)) wake(draft, holder, 'Newcomers arrived: ' + names + ' (' + house + '). They have not settled in any zone.' + skills, house, id, 'arrival');
    }
    // E12: outsiders who come to trade, with what they want and offer (the world's); residents decide whether and on what terms to trade.
    if (trade) {
      const economy = state.economy!;
      economy.outsiders = [...(economy.outsiders ?? []).filter(item => item.until > state.counters.seasons),
        { event: id, kind: event.kind, zone: event.zone, wants: trade.wants, offers: trade.offers, until: state.counters.seasons + trade.seasons, ...('prices' in trade && trade.prices?.length ? { prices: trade.prices } : {}) }];
      const where = event.zone ? ' on the ' + state.zones[event.zone].name.toLowerCase() : '';
      const prices = 'prices' in trade && trade.prices?.length ? ' For each unit they receive they give: ' + trade.prices.map(item => item.per + ' ' + item.offer + ' for 1 ' + item.want).join(', ') + '.' : '';
      for (const holder of seatHolders(draft)) wake(draft, holder, 'Outsiders came to trade' + where + ' for ' + trade.seasons + ' seasons. They want ' + (trade.wants.join(', ') || 'nothing') + ' and offer ' + (trade.offers.join(', ') || 'nothing') + '.' + prices, id, id, 'arrival');
    }
    // W9 (wave 10, profile v12): a find in the land. The engine records it; who works it, and who controls it, is the residents'.
    if (find) {
      const zone = event.zone!, known = draft.codexResources![find.id];
      if (known) {
        known.zones = [...known.zones, zone];
        known.version++;
        revision(draft, 'codexResources', find.id, known.version, 'corrected', id, 'Found on the ' + state.zones[zone].name + ': ' + event.text);
      } else {
        draft.codexResources![find.id] = { ...initialResources([{ ...find, zones: [zone] }])[0], createdBy: id };
        revision(draft, 'codexResources', find.id, 1, 'created', id, 'Found on the ' + state.zones[zone].name + ': ' + event.text);
      }
      const economy = state.economy!;
      economy.pools[zone] = { ...(economy.pools[zone] ?? {}), [find.id]: known ? known.pool ?? 0 : find.pool };
      const claimed = state.zones[zone].claimedBy.filter(house => draft.households?.[house]).map(house => draft.households![house].name);
      const text = (known ? known.name : find.name) + ' was found on the ' + state.zones[zone].name + (claimed.length ? ' (claimed by ' + claimed.join(' and ') + ').' : ' (no household claims it).');
      const voices = new Set([...seatHolders(draft), ...Object.keys(draft.households!).map(house => householdVoice(draft, house)).filter((item): item is string => !!item)]);
      for (const voice of voices) wake(draft, voice, text, id, id, 'arrival');
    }
    // T1 (wave 13, profile v15): what the event made known; who makes it, and whether anyone does, is the residents'.
    if (technique) {
      addTechniques(draft, [technique], id, 'Made known by ' + event.kind.replace(/_/g, ' ') + ': ' + event.text);
      const voices = new Set([...seatHolders(draft), ...Object.keys(draft.households!).map(house => householdVoice(draft, house)).filter((item): item is string => !!item)]);
      for (const voice of voices) wake(draft, voice, 'Now known here: ' + technique.name + ' (' + technique.id + ').', id, id, 'arrival');
    }
    draft.settlementEvents![id] = { id, kind: event.kind, zone: event.zone, severity, text: event.text, ...when(draft), places: results.map(({ loss: _loss, ...item }) => item), people: [] };
  });
  ctx.journal.emit({ category: 'world', title: 'Event effects recorded', detail: results.map(item => item.place + ': ' + item.result).join(', ') || 'No place was hit.', subject: id }, draft => {
    draft.settlementEvents![id].people = [...affectedPeople];
  });
}
/** The resources a monitor request concerns (E28): the ones it names, else the resource of a "<resource> per person" metric. */
export function correctionResources(world: World, request: NonNullable<EconomyState['correction']>) {
  if (request.resources?.length) return [...request.resources];
  const id = request.metric.replace(/ per person$/, '');
  return world.codexResources?.[id] ? [id] : [];
}
/**
 * E28 (Law): whether a correction addresses the request: a resource it concerns, a kind it names, or a kind that makes,
 * takes, costs or keeps up one of its resources (before or after the change). Null when it does; else the reason.
 */
export function correctionProblem(world: World, correction: Correction, request: NonNullable<EconomyState['correction']>) {
  const resources = correctionResources(world, request);
  if (correction.entry === 'resource') return resources.includes(correction.id) ? null
    : 'The request is about ' + (resources.join(', ') || request.metric) + '; ' + correction.id + ' is not one of its resources.';
  const kind = world.codexKinds?.[correction.id];
  const touched = [...(kind ? [...kind.outputs, ...kind.inputs, ...kind.upkeep, ...kind.cost] : []), ...(correction.outputs ?? []), ...(correction.inputs ?? []), ...(correction.upkeep ?? [])].map(item => item.resource);
  return request.kinds.includes(correction.id) || touched.some(id => resources.includes(id)) ? null
    : 'The request is about ' + (resources.join(', ') || request.metric) + '; kind ' + correction.id + ' neither makes, takes nor keeps up any of it.';
}
/**
 * Section 3b.4: the world's revised numbers, validated like a new entry, versioned and visible. E28 (wave 3): only when
 * the monitor asked, and only a correction that changes a number of something the request concerns; the breach records
 * the revisions that addressed it.
 */
function applyCorrections(ctx: Ctx, corrections: Correction[], request: EconomyState['correction']) {
  const decline = (title: string, detail: string) => ctx.journal.emit({ category: 'failure', title, detail }, () => undefined);
  const made: string[] = [];
  for (const correction of corrections) {
    const world = w(ctx);
    const strict = wave3Economy(world);
    if (strict && !request) { decline('Correction declined: ' + correction.id, 'The monitor asked for no correction.'); continue; }
    // LAW E28: a correction must address the breached metric.
    const off = strict && request ? correctionProblem(world, correction, request) : null;
    if (off) { decline('Correction declined: ' + correction.id, off); continue; }
    if (correction.entry === 'kind') {
      const kind = world.codexKinds?.[correction.id];
      if (!kind) { decline('Correction declined', 'No kind ' + correction.id + '.'); continue; }
      const next: KindEntry = { ...kind, outputs: correction.outputs ?? kind.outputs, inputs: correction.inputs ?? kind.inputs, upkeep: correction.upkeep ?? kind.upkeep,
        wear: correction.wear ?? kind.wear, capacity: correction.capacity ?? kind.capacity, version: kind.version + 1 };
      if (strict && correctionFields.kind.every(field => JSON.stringify(next[field]) === JSON.stringify(kind[field]))) { decline('Correction declined: ' + kind.name, 'It changes no number.'); continue; }
      // LAW E35 (profile v9): a repair treadmill is eased, never deepened: a correction of a kind it names must lower its wear or its upkeep and raise neither.
      const easing = wave7(world) && request && repairTreadmill(request) && request.kinds.includes(kind.id) ? easesBurden(kind, next) : null;
      if (easing) { decline('Correction declined: ' + kind.name, easing); continue; }
      // LAW E38 (profile v14): a bounds correction moves what a kind makes of the breached resource the way the breach asks.
      const kindWay = wave12(world) && request ? kindDirectionProblem(world, kind, next, request) : null;
      if (kindWay) { decline('Correction declined: ' + kind.name, kindWay); continue; }
      // PLUMBING E35 (profile v9): what a kind holds names codex resources; entries that name none (a founding camp written with zone ids) are dropped, so they never block a correction.
      if (wave7(world)) next.holds = next.holds.filter(id => !!world.codexResources?.[id]);
      const problems = validateKind(world, draftOf(next));
      if (problems.length) { decline('Correction declined: ' + kind.name, problems.join(' ')); continue; }
      ctx.journal.emit({ category: 'world', title: 'Codex corrected: ' + kind.name, detail: correction.reason + ' ' + describeKind(next), subject: 'kind:' + kind.id }, draft => {
        draft.codexKinds![kind.id] = next;
        const key = revision(draft, 'codexKinds', kind.id, next.version, 'corrected', 'world-turn:' + st(draft).clock.year, correction.reason,
          { outputs: kind.outputs, inputs: kind.inputs, upkeep: kind.upkeep, wear: kind.wear, capacity: kind.capacity });
        markCorrected(draft, key, strict ? request?.metric ?? null : null, made);
      });
    } else {
      const item = world.codexResources?.[correction.id];
      if (!item) { decline('Correction declined', 'No resource ' + correction.id + '.'); continue; }
      if (!item.zones.length && ((correction.regrowth ?? 0) > 0 || (correction.wild ?? []).some(value => value > 0))) { decline('Correction declined: ' + item.name, 'Only land resources regrow or can be gathered.'); continue; }
      const next: Resource = { ...item, regrowth: correction.regrowth ?? item.regrowth, wild: correction.wild ?? item.wild, spoilage: correction.spoilage ?? item.spoilage, version: item.version + 1 };
      if (strict && correctionFields.resource.every(field => JSON.stringify(next[field]) === JSON.stringify(item[field]))) { decline('Correction declined: ' + item.name, 'It changes no number.'); continue; }
      // LAW E38 (profile v14): a correction moves the resource the way its breach asks, and never cuts it to less than half in one step.
      const way = wave12(world) ? resourceDirectionProblem(world, item, next, request) : null;
      if (way) { decline('Correction declined: ' + item.name, way); continue; }
      ctx.journal.emit({ category: 'world', title: 'Codex corrected: ' + item.name, detail: correction.reason, subject: 'resource:' + item.id }, draft => {
        draft.codexResources![item.id] = next;
        const key = revision(draft, 'codexResources', item.id, next.version, 'corrected', 'world-turn:' + st(draft).clock.year, correction.reason, { regrowth: item.regrowth, wild: item.wild, spoilage: item.spoilage });
        markCorrected(draft, key, strict ? request?.metric ?? null : null, made);
      });
    }
  }
}
/**
 * E38 (Law, profile v14): which way a bounds request asks its resources to move: `up` when the metric is below its low
 * bound (more of the resource), `down` when above its high bound; null for a treadmill or anything else.
 */
/** E40 (wave 13): the monitor's metric for household-seasons short of food. */
export const hungerMetric = 'food short seasons';
export function breachWay(request: NonNullable<EconomyState['correction']>): 'up' | 'down' | null {
  if (request.trigger !== 'bounds') return null;
  // LAW E40 (wave 13): too many short seasons asks for more food.
  if (request.metric === hungerMetric) return 'up';
  const food = request.metric === foodResource + ' per person';
  if (food && request.value < monitorBounds.foodPerPerson.low) return 'up';
  if (request.value > (food ? monitorBounds.foodPerPerson.high : monitorBounds.resourcePerPerson.high)) return 'down';
  return null;
}
/**
 * E38 (Law, profile v14): the problem with a resource correction, else null. Below the low bound it may not lower the
 * regrowth or any season's wild yield, nor raise the spoilage; above the high bound the reverse. Under any request it may
 * not cut the regrowth or a season's wild yield below `correctionStep.minFactor` of what it is now.
 */
export function resourceDirectionProblem(world: World, before: Resource, after: Resource, request: EconomyState['correction']) {
  const way = request ? breachWay(request) : null;
  const wild = (resource: Resource, season: number) => resource.wild?.[season] ?? 0;
  const seasons = Array.from({ length: Math.max(before.wild?.length ?? 0, after.wild?.length ?? 0) }, (_, index) => index);
  const lower = after.regrowth < before.regrowth - tolerance || seasons.some(season => wild(after, season) < wild(before, season) - tolerance);
  const higher = after.regrowth > before.regrowth + tolerance || seasons.some(season => wild(after, season) > wild(before, season) + tolerance);
  const facts = 'regrowth ' + before.regrowth + ' a zone-season, wild yield ' + JSON.stringify(before.wild ?? []) + ' a worker, spoilage ' + before.spoilage;
  if (way === 'up' && (lower || after.spoilage > before.spoilage + tolerance))
    return 'The request is ' + request!.metric + ' below its bound: a correction may raise ' + before.name + '\'s regrowth or wild yield or lower its spoilage, never the reverse (now ' + facts + ').';
  if (way === 'down' && (higher || after.spoilage < before.spoilage - tolerance))
    return 'The request is ' + request!.metric + ' above its bound: a correction may lower ' + before.name + '\'s regrowth or wild yield or raise its spoilage, never the reverse (now ' + facts + ').';
  const cut = after.regrowth < before.regrowth * correctionStep.minFactor - tolerance || seasons.some(season => wild(after, season) < wild(before, season) * correctionStep.minFactor - tolerance);
  return cut ? 'A correction may cut ' + before.name + '\'s regrowth or a season\'s wild yield to no less than ' + correctionStep.minFactor + ' of what it is in one step (now ' + facts + ').' : null;
}
/** E38 (Law, profile v14): a bounds correction of a kind may not move what it makes of the breached resources against the breach. */
export function kindDirectionProblem(world: World, before: KindEntry, after: KindEntry, request: NonNullable<EconomyState['correction']>) {
  const way = breachWay(request);
  if (!way) return null;
  const made = (kind: KindEntry, id: string) => kind.outputs.filter(item => item.resource === id).reduce((sum, item) => sum + item.amount, 0);
  const wrong = correctionResources(world, request).some(id => way === 'up' ? made(after, id) < made(before, id) - tolerance : made(after, id) > made(before, id) + tolerance);
  return wrong ? 'The request is ' + request.metric + (way === 'up' ? ' below' : ' above') + ' its bound: a correction may not ' + (way === 'up' ? 'lower' : 'raise') + ' what ' + before.name + ' makes of it.' : null;
}
/** E35: whether a monitor request is a repair treadmill (one verb, repair, on one kind). */
// LAW E35: the treadmill metric names the verb first ("treadmill: repair <kind>").
export const repairTreadmill = (request: NonNullable<EconomyState['correction']>) => request.trigger === 'treadmill' && request.metric.startsWith(treadmillBounds.metric + 'repair ');
/**
 * E35 (Law, profile v9): a correction eases a repair treadmill when it lowers the kind's wear or its yearly upkeep (in
 * all, counting each resource) and raises neither (no upkeep resource rises). Null when it does; else the reason.
 */
export function easesBurden(before: KindEntry, after: KindEntry) {
  const upkeep = (kind: KindEntry, id: string) => kind.upkeep.filter(item => item.resource === id).reduce((sum, item) => sum + item.amount, 0);
  const ids = [...new Set([...before.upkeep, ...after.upkeep].map(item => item.resource))];
  const raised = after.wear > before.wear + tolerance || ids.some(id => upkeep(after, id) > upkeep(before, id) + tolerance);
  const lowered = after.wear < before.wear - tolerance || ids.some(id => upkeep(after, id) < upkeep(before, id) - tolerance);
  return !raised && lowered ? null : 'The request is a repair treadmill on ' + before.name + ': a correction eases it by lowering its wear (now ' + before.wear + ' a season) or its upkeep, and raises neither'
    + (raised ? '; this one raises ' + (after.wear > before.wear + tolerance ? 'its wear to ' + after.wear : 'its upkeep') : '; this one lowers neither') + '.';
}
/** The breaches of the requested metric still open when this world turn began are marked corrected, with every revision the turn made for them. */
function markCorrected(draft: World, key: string, metric: string | null, made: string[]) {
  const monitor = st(draft).monitor;
  made.push(key);
  // Runs recorded before wave 3: every open breach is marked with the revision (the wave-2 form).
  if (monitor && metric === null) monitor.breaches = monitor.breaches.map(item => item.corrected ? item : { ...item, corrected: true, revision: key });
  else if (monitor) monitor.breaches = monitor.breaches.map(item => item.metric !== metric || item.corrected && !(item.changed ?? []).some(id => made.includes(id)) ? item
    : { ...item, corrected: true, revision: item.revision ?? key, changed: [...new Set([...(item.changed ?? []), key])] });
}
export const draftOf = (kind: KindEntry): KindDraft => ({ id: kind.id, name: kind.name, renderFamily: kind.renderFamily, description: kind.description ?? '', cost: kind.cost, labor: kind.labor,
  seasons: kind.seasons, upkeep: kind.upkeep, wear: kind.wear, capacity: kind.capacity, holds: kind.holds, preserves: kind.preserves ?? 0, operators: kind.operators ?? 0, inputs: kind.inputs,
  outputs: kind.outputs, seasonal: kind.seasonal ?? null, relieves: kind.relieves, skills: kind.skills ?? [], vulnerability: Object.entries(kind.vulnerability).map(([hazard, factor]) => ({ hazard, factor })), repair: kind.repair ?? null });

// ---------------------------------------------------------------- the season (E2 to E11, O3 to O6, P3)

/** Product of the active modifiers on a resource in a zone (events: blight, drought, flood, as the world wrote them). */
export function factorFor(world: World, resource: string, zone: string) {
  return st(world).modifiers.filter(item => (item.resource == null || item.resource === resource) && (item.zone === null || item.zone === zone) && item.until > st(world).counters.seasons)
    .reduce((factor, item) => factor * item.factor, 1);
}
/** Withdrawals under the rules (O4, O7: Stream C's compiled rules, with the structured some/most/all rule as fallback); output shares limit owners when the terms named them (O6). */
function canAccess(world: World, place: Place, house: string, resource: string) {
  const held = amountOf(place.holdings, resource);
  const rule = ruleAllows(world, place.id, house, resource);
  if (!rule.allowed) return { allowed: false, limit: 0 };
  const share = ownersHouseholds(place).includes(house) && place.shares?.[house] !== undefined && Object.keys(place.shares ?? {}).length > 1 ? place.shares![house] : 1;
  return { allowed: true, limit: Math.max(0, floorHundredths(held * Math.min(share, rule.fraction ?? 1))) };
}
/** Who runs and pays for a place: its active keeper's household, else its first owner household. */
const runnerOf = (place: Place) => place.maintainers.find(item => item.to === null)?.by.id ?? ownersHouseholds(place)[0];
/**
 * V3 (wave 10, profile v12): a standing place's life as facts: the condition it loses a year when its upkeep goes unpaid
 * (its kind's wear at its exposure), its yearly upkeep, whether last year's upkeep lapsed, the years until it is worn
 * (below `wornBelowCondition`) if nothing is paid or mended, what a repair restores, and any repair already under way.
 * Live v11 centuries: residents re-proposed repairs of places already being repaired, and of places that the unpaid upkeep wore
 * down again within a year; none of these numbers was in their view.
 */
export function placeLife(world: World, place: Place) {
  const kind = kindOf(world, place);
  if (!kind || !isStanding(place)) return null;
  const perYear = kind.wear * (1 + exposureWear * place.exposure) * seasonsPerYear;
  const year = st(world).clock.year;
  // PLUMBING E34: the one repair under way is an open repair (awaiting its ruling, building or stalled) of this place.
  const open = Object.values(world.settlementProjects ?? {}).find(project => project.verb === 'repair' && project.place === place.id && ['awaiting_ruling', 'building', 'stalled'].includes(project.status));
  return { conditionLostPerYearWithoutUpkeep: percent(perYear), upkeepPerYear: kind.upkeep.map(item => ({ resource: item.resource, amount: item.amount })),
    upkeepLapsedLastYear: place.history.some(line_ => line_.kind === 'lapsed' && line_.year === year - 1),
    yearsUntilWornWithoutUpkeep: perYear > 0 ? Math.max(0, round2((place.condition - wornBelowCondition) / perYear)) : null,
    repairRestores: kind.repair === null || kind.repair === undefined ? null : percent(kind.repair),
    repairUnderWay: open ? { project: open.id, status: open.status, waitingOn: open.stall?.waitingOn ?? [] } : null,
    // V3 (wave 12, profile v14): below what condition a repair is taken up (E34), and the condition at the year's end with this
    // year's upkeep paid in full or not at all (E7, E8: wear each season, mended once a year by the upkeep paid).
    ...(wave12(world) ? (() => {
      const wear = perYear / seasonsPerYear, left = seasonsPerYear - st(world).clock.season;
      return { repairTakenUpBelow: percent(repairNeededBelow), conditionAtYearEnd: { upkeepPaid: percent(Math.min(1, Math.max(0, place.condition - wear * left) + perYear)), upkeepUnpaid: percent(Math.max(0, place.condition - wear * left)) } };
    })() : {}),
    // V3 (wave 13, profile v15): whether a repair would be taken up now (E34), whether the household that keeps it holds this
    // year's upkeep, and which household that is (null: no living keeper). When the upkeep is held, the figures for a year
    // without upkeep are left out (live v14: shown every season, they were read as a decline that never came).
    ...(wave13(world) ? (() => {
      const runner = runnerOf(place), house = runner ? world.households?.[runner] : undefined;
      const keeps = !!house && living(world, house).length > 0;
      return { repairPossibleNow: place.condition < repairNeededBelow && !open, keeper: keeps ? runner! : null,
        upkeepHeldForThisYear: keeps && kind.upkeep.every(item => amountOf(house!.stocks, item.resource) + tolerance >= item.amount) };
    })() : {}) };
}
/**
 * V6 (Plumbing, wave 14, profile v16): a place's life as a resident sees it from v16. A kept place (E44: its keeping
 * household has someone living; a kind with no upkeep is kept for nothing) shows its keeping as routine work: the keeper, the hands that
 * household puts on each upkeep material this season (E43's and its own plan's), whether it holds the year's upkeep, the
 * wear held until the year's upkeep, and the condition at the year's end with the upkeep paid or not. A place nobody keeps
 * shows the condition it loses a year. Either shows the damaged line, whether a repair is taken up now (E34), what a repair
 * restores and any repair under way. No advice.
 */
export function placeLifeV16(world: World, place: Place) {
  // PLUMBING V6: what a resident sees of a place's keeping (facts only).
  const kind = kindOf(world, place);
  if (!kind || !isStanding(place)) return null;
  const perYear = kind.wear * (1 + exposureWear * place.exposure) * seasonsPerYear;
  const year = st(world).clock.year, left = seasonsPerYear - st(world).clock.season;
  const runner = runnerOf(place), house = runner ? world.households?.[runner] : undefined;
  const kept = !!house && living(world, house).length > 0;
  // PLUMBING E34: the one repair under way is an open repair (awaiting its ruling, building or stalled) of this place.
  const open = Object.values(world.settlementProjects ?? {}).find(project => project.verb === 'repair' && project.place === place.id && ['awaiting_ruling', 'building', 'stalled'].includes(project.status));
  const common = { upkeepPerYear: kind.upkeep.map(item => ({ resource: item.resource, amount: item.amount })),
    upkeepLapsedLastYear: place.history.some(line_ => line_.kind === 'lapsed' && line_.year === year - 1),
    damagedLine: percent(wornBelowCondition), repairPossibleNow: !repairProblem(world, place.id),
    repairRestores: kind.repair === null || kind.repair === undefined ? null : percent(kind.repair),
    repairUnderWay: open ? { project: open.id, status: open.status, waitingOn: open.stall?.waitingOn ?? [] } : null };
  if (!kept) return { ...common, keeper: null, conditionLostPerYear: percent(perYear) };
  const plan = allocateLabour(world, house!, handsOf(world, house!));
  const handsOn = (resource: string) => round2((plan.resources[resource] ?? 0) + (plan.keeping ?? []).filter(item => item.resource === resource && !item.land).reduce((sum, item) => sum + item.hands, 0));
  const due = (place.wearDue ?? 0) + perYear / seasonsPerYear * left;
  return { ...common, keeper: runner!,
    keeping: { handsOnUpkeepThisSeason: kind.upkeep.map(item => ({ resource: item.resource, hands: handsOn(item.resource) })),
      upkeepHeldForThisYear: kind.upkeep.every(item => amountOf(house!.stocks, item.resource) + tolerance >= item.amount),
      wearHeldUntilYearEnd: percent(place.wearDue ?? 0),
      conditionAtYearEnd: { upkeepPaid: percent(clamp(place.condition - due + perYear, 0, 1)), upkeepUnpaid: percent(clamp(place.condition - due, 0, 1)) } } };
}
/** V3 (wave 13): a place's life as a resident sees it: without the figures for a year without upkeep when its keeper holds the upkeep. */
export function placeLifeView(world: World, place: Place) {
  if (wave14(world)) return placeLifeV16(world, place);
  const life = placeLife(world, place);
  if (!life || !wave13(world) || !('upkeepHeldForThisYear' in life) || !life.upkeepHeldForThisYear) return life;
  const { conditionLostPerYearWithoutUpkeep: _lost, yearsUntilWornWithoutUpkeep: _years, ...rest } = life;
  return { ...rest, ...('conditionAtYearEnd' in rest && rest.conditionAtYearEnd ? { conditionAtYearEnd: { upkeepPaid: rest.conditionAtYearEnd.upkeepPaid } } : {}) };
}
/** V3 (wave 10): the yearly upkeep a household owes, by resource: the places it runs (less shares rules put on others) and its shares of others'. */
export function householdUpkeep(world: World, house: string) {
  const out: Record<string, number> = {};
  for (const place of Object.values(world.places ?? {}).filter(isStanding)) {
    const kind = kindOf(world, place);
    if (!kind?.upkeep.length) continue;
    const shares = upkeepShares(world, place.id);
    const mine = shares.filter(item => item.house === house).reduce((sum, item) => sum + item.share, 0) + (runnerOf(place) === house ? Math.max(0, 1 - shares.reduce((sum, item) => sum + item.share, 0)) : 0);
    if (mine > 0) for (const item of kind.upkeep) out[item.resource] = round2((out[item.resource] ?? 0) + item.amount * mine);
  }
  return out;
}
/** Places a household could put a resource into: standing places it owns whose kind holds it. */
const storesFor = (world: World, house: string, resource: string) => Object.values(world.places ?? {}).filter(place => isStanding(place) && ownersHouseholds(place).includes(house) && kindOf(world, place)?.holds.includes(resource))
  .sort((a, b) => a.id.localeCompare(b.id));

/** The inventory row of the labour day-0 default (E18), counted every household-season it decides. */
export const labourDefaultRow = 'E18';
/**
 * Wave 3 engine rules (E18 workplaces, E27, E28) apply to runs recorded from profile v5 on (W3-gates' `wave3ProfileVersion`,
 * the same switch as the wave-3 pacing), so saves recorded before them replay unchanged.
 */
export const wave3Economy = (world: World) => Number(st(world).profile?.version ?? 0) >= wave3ProfileVersion;
/** Wave 3: a workplace is a standing place whose kind needs workers and makes something; a store or a shelter is not. */
export const isWorkplace = (world: World, place: Place | undefined) => {
  const kind = place && isStanding(place) ? kindOf(world, place) : undefined;
  return !!kind && (kind.operators ?? 0) > 0 && kind.outputs.length > 0;
};
const isLand = (world: World, id: string) => (world.codexResources?.[id]?.zones.length ?? 0) > 0;
/** Places whose work a household may plan: standing places it owns or runs. */
const tends = (world: World, house: Household, place: Place | undefined) => !!place && isStanding(place) && (ownersHouseholds(place).includes(house.id) || runnerOf(place) === house.id);
/**
 * Wave 3: a plan target the engine can put hands on: a land resource, or a workplace the household owns or runs. Any
 * other target (a store, a shelter, a made resource, an unknown id) is not work; why, as a plain fact, else null.
 */
export function labourProblem(world: World, house: Household, target: string): string | null {
  if (isLand(world, target)) return null;
  const place = world.places?.[target];
  if (place && tends(world, house, place)) return isWorkplace(world, place) ? null : place.name + ' (' + target + ') needs no workers and makes nothing; working there yields nothing.';
  if (place) return place.name + ' (' + target + ') is not a place your household owns or runs.';
  if (world.codexResources?.[target]) return (world.codexResources[target].name ?? target) + ' is not found in the land; it is only made.';
  return target + ' is neither a resource found in the land nor a place.';
}
/**
 * H2: a household's hands for one season, by its own labour plan: entries in the order written, each taking its share
 * (A6: some / most / all) of the hands still free. A target is a land resource (gathered) or a workplace the household
 * owns or runs (tended). Hands the plan leaves free rest. Wave 3: hands an entry puts on something that is not work (a
 * store, a shelter, a made resource, an unknown id) go to the labelled day-0 default (Law E18, counted) instead, and a
 * plan with no usable entry is no plan: the places it runs get the workers their kind needs, the rest gather food.
 */
type Reserve = { target: string; land: boolean; hands: number };
/** E37: hands an agreed project stalled for materials draws this season: the project, the missing resource, and where the hands go. */
export type AgreedWork = Reserve & { project: string; resource: string };
export type LabourAllocation = { planned: boolean; places: Record<string, number>; resources: Record<string, number>; idle: number; defaulted: number; subsistence?: number; agreed?: AgreedWork;
  /** J3 (wave 13, profile v15): hands pledged to joint undertakings being built (owed, and given after food and agreed pledges). */
  joint?: { project: string; place: string | null; hands: number; given: number }[];
  /** O8 (wave 10, profile v12): hands rules in force commit to workplaces this season (`hands` owed, `given` after subsistence). */
  pledged?: { rule: string; place: string; hands: number; given: number }[];
  /** E43 (wave 14, profile v16): hands routine keeping puts on the upkeep materials the household owes and does not hold. */
  keeping?: KeepingWork[] };
/** E43: hands routine keeping draws this season: the upkeep material and where the hands go. */
export type KeepingWork = Reserve & { resource: string };
const handsAt = (plan: { places: Record<string, number>; resources: Record<string, number> }, reserve: Reserve) => (reserve.land ? plan.resources : plan.places)[reserve.target] ?? 0;
/**
 * A household's hands this season. O8 (Law, wave 10, profile v12): hands that rules in force commit to workplaces go there
 * first, but only from the hands left once E31's subsistence reserve is covered (a pledge never takes food from the
 * household's mouths); the household's own plan places the rest.
 */
export function allocateLabour(world: World, house: Household, hands: number): LabourAllocation {
  const pledges = pledgedHands(world, house.id);
  const joints = jointHands(world, house.id);
  if ((!pledges.length && !joints.length) || hands <= 0) return allocateOwnLabour(world, house, hands);
  let free = round2(Math.max(0, hands - (subsistenceReserve(world, house, hands)?.hands ?? 0)));
  const pledged = pledges.map(item => { const given = round2(Math.min(item.hands, free)); free = round2(free - given); return { ...item, given }; });
  // LAW J3 (wave 13): hands a household pledged to a joint undertaking go to it while it is built, after food and agreed pledges.
  const joint = joints.map(item => { const given = round2(Math.min(item.hands, free)); free = round2(free - given); return { ...item, given }; });
  const rest = allocateOwnLabour(world, house, round2(hands - pledged.reduce((sum, item) => sum + item.given, 0) - joint.reduce((sum, item) => sum + item.given, 0)));
  const places = { ...rest.places };
  for (const item of pledged) if (item.given > 0) places[item.place] = round2((places[item.place] ?? 0) + item.given);
  for (const item of joint) if (item.given > 0 && item.place) places[item.place] = round2((places[item.place] ?? 0) + item.given);
  return { ...rest, places, ...(pledges.length ? { pledged } : {}), ...(joint.length ? { joint } : {}) };
}
function allocateOwnLabour(world: World, house: Household, hands: number): LabourAllocation {
  if (!wave3Economy(world)) return allocateLabourV4(world, house, hands);
  const plain = allocateLabourV5(world, house, hands, []);
  if (!wave5Consistency(world)) return plain;
  // LAW E31 (profile v7): subsistence first. The household's best food target gets the hands that cover next season's
  // eating (less the food it holds) before the plan places the rest, only when the plan alone would put fewer there.
  // From profile v13 it looks ahead: the hands also gather what the household must carry into the lean seasons (`leanCarry`).
  const reserve = subsistenceReserve(world, house, hands);
  const fed: LabourAllocation = reserve && handsAt(plain, reserve) + tolerance < reserve.hands ? { ...allocateLabourV5(world, house, hands, [reserve]), subsistence: reserve.hands } : plain;
  if (!wave8(world)) return fed;
  // LAW E37 (profile v10): agreed work draws hands. After subsistence, a share of the hands left goes to the material an
  // agreed project of this household waits on, only when the allocation without it puts fewer hands there.
  const agreed = agreedWork(world, house, round2(hands - (reserve?.hands ?? 0)));
  const drawn = !agreed || handsAt(fed, agreed) + tolerance >= agreed.hands ? fed : (() => {
    // E31 still comes first: the food reserve is kept whenever the plan with E37's hands would put fewer hands on food.
    const without = allocateLabourV5(world, house, hands, [agreed]);
    if (!reserve || handsAt(without, reserve) + tolerance >= reserve.hands) return { ...without, agreed };
    return { ...allocateLabourV5(world, house, hands, [reserve, agreed]), subsistence: reserve.hands, agreed };
  })();
  if (!wave14(world)) return drawn;
  // LAW E43 (wave 14, profile v16): routine keeping draws hands. After E31 and E37, a share of the hands left goes to the
  // upkeep materials the household owes for the year and does not hold, only where the allocation so far puts fewer hands.
  const keeping = keepingWork(world, house, round2(hands - (reserve?.hands ?? 0) - (drawn.agreed?.hands ?? 0))).filter(item => handsAt(drawn, item) + tolerance < item.hands);
  if (!keeping.length) return drawn;
  const before: Reserve[] = [...(drawn.agreed ? [drawn.agreed] : [])];
  const kept = allocateLabourV5(world, house, hands, [...before, ...keeping]);
  // E31 still comes first: the food reserve is kept whenever the plan with E43's hands would put fewer hands on food.
  if (!reserve || handsAt(kept, reserve) + tolerance >= reserve.hands) return { ...kept, ...(drawn.agreed ? { agreed: drawn.agreed } : {}), keeping };
  return { ...allocateLabourV5(world, house, hands, [reserve, ...before, ...keeping]), subsistence: reserve.hands, ...(drawn.agreed ? { agreed: drawn.agreed } : {}), keeping };
}
/**
 * E43 (Law, wave 14, profile v16): the hands routine keeping draws from this household's `hands` (those left after E31 and
 * E37): for each upkeep material it owes for the year (`householdUpkeep`: the places it keeps and its agreed shares) and
 * holds less of than it owes (beyond what it holds toward its oldest agreed stalled project), the hands that gather what is
 * missing (grossed up for each season's spoilage until the year's upkeep), spread over the seasons left in which the land
 * yields it, at the target one worker makes most of it this season; together at most `routineKeeping.share` of `hands`, materials in id order.
 */
export function keepingWork(world: World, house: Household, hands: number): KeepingWork[] {
  if (hands <= tolerance || !living(world, house).length) return [];
  const owed = householdUpkeep(world, house.id), held = heldForAgreed(world, house);
  const season = st(world).clock.season, left = seasonsPerYear - season;
  let free = round2(hands * shareFraction[routineKeeping.share]);
  const out: KeepingWork[] = [];
  for (const resource of Object.keys(owed).sort()) {
    if (free <= tolerance) break;
    // LAW E43: what must be gathered so that, after each season's spoilage (E5) up to the year's upkeep, the household holds what it owes.
    const keeps = Math.max(tolerance, 1 - (world.codexResources?.[resource]?.spoilage ?? 0));
    const missing = round2(owed[resource] / keeps ** left - Math.max(0, amountOf(house.stocks, resource) - (held[resource] ?? 0)));
    if (missing <= tolerance) continue;
    const best = bestSource(world, house, resource);
    if (!best) continue;
    // LAW E43: spread over the seasons left before the upkeep in which the land yields it (a workplace makes it every season).
    const yields = best.land ? wildBySeason(world, house, resource) : null;
    const seasons = Math.max(1, Array.from({ length: left }, (_, index) => season + index).filter(item => !yields || yields[item] > tolerance).length);
    const need = round2(Math.min(free, Math.ceil(missing / seasons / best.perWorker * percentScale) / percentScale));
    if (need <= tolerance) continue;
    out.push({ target: best.target, land: best.land, resource, hands: need });
    free = round2(free - need);
  }
  return out;
}
/**
 * The target one worker of this household makes the most of a resource at this season: the resource gathered from the
 * first zone in its gather order where it grows and is left, or a workplace it runs whose kind makes it into its stocks.
 */
function bestSource(world: World, house: Household, resource: string, season = st(world).clock.season): { target: string; land: boolean; perWorker: number } | null {
  const options: { target: string; land: boolean; perWorker: number }[] = [];
  const wild = world.codexResources?.[resource];
  if (wild && isLand(world, resource)) {
    const zone = gatherOrder(world, house.zone).find(id => wild.zones.includes(id) && regrown(world, wild, id) > tolerance);
    if (zone) options.push({ target: resource, land: true, perWorker: gatherRate(world, wild, zone, season) });
  }
  for (const place of Object.values(world.places ?? {}).filter(item => isWorkplace(world, item) && runnerOf(item) === house.id).sort((a, b) => a.id.localeCompare(b.id))) {
    const kind = kindOf(world, place)!;
    const made = kind.outputs.find(item => item.resource === resource);
    const operators = kind.operators ?? 0;
    if (!made || kind.holds.includes(resource) || operators <= 0) continue;
    const inputs = Math.min(1, ...kind.inputs.map(item => (amountOf(place.holdings, item.resource) + amountOf(house.stocks, item.resource)) / item.amount));
    options.push({ target: place.id, land: false, perWorker: made.amount * inputs * outputFactor(world, place, kind, resource, season) / operators });
  }
  return options.filter(item => item.perWorker > tolerance).sort((a, b) => b.perWorker - a.perWorker || Number(b.land) - Number(a.land))[0] ?? null;
}
/** E31: the food target one worker of this household makes the most food at this season, and the hands that cover its eating. */
export function subsistenceReserve(world: World, house: Household, hands: number): Reserve | null {
  // LAW E31 (profile v13): subsistence looks ahead to the lean seasons.
  if (wave11(world)) return leanReserve(world, house, hands);
  const need = round2(living(world, house).length * foodPerPerson * subsistenceSeasons - Math.max(0, amountOf(house.stocks, foodResource)));
  if (need <= tolerance || hands <= 0) return null;
  const best = bestSource(world, house, foodResource);
  if (!best) return null;
  return { target: best.target, land: best.land, hands: round2(Math.min(hands, Math.ceil(need / best.perWorker * percentScale) / percentScale)) };
}
/**
 * E31 (Plumbing view fact, wave 11, profile v13): what one worker of this household gathers of a land resource in each
 * season from spring to winter, at the first zone in its gather order where it grows and is left (the codex's seasonal
 * yields times the active modifiers), so residents see the lean season coming.
 */
export function wildBySeason(world: World, house: Household, resource: string): number[] {
  const wild = world.codexResources?.[resource];
  const zone = wild && isLand(world, resource) ? gatherOrder(world, house.zone).find(id => wild.zones.includes(id) && regrown(world, wild, id) > tolerance) : undefined;
  return Array.from({ length: seasonsPerYear }, (_, season) => wild && zone ? round2(gatherRate(world, wild, zone, season)) : 0);
}
/**
 * E31 (Law, wave 11, profile v13): the food a household must hold when the next season starts so that, with every hand on
 * its best food target in each later season of the coming year (`subsistenceHorizonSeasons`; the codex's seasonal yields
 * and spoilage at home), it eats every season until the year comes round. Worked back from the span's end: a season must
 * start with what it eats and what the season after must start with (grossed up for this season's spoilage), less what all
 * its hands gather there. Zero when every later season's gathering feeds the household by itself.
 */
export function leanCarry(world: World, house: Household, hands: number): number {
  const season = st(world).clock.season, eats = living(world, house).length * foodPerPerson;
  const keeps = Math.max(tolerance, 1 - (world.codexResources?.[foodResource]?.spoilage ?? 0));
  let carry = 0;
  for (let ahead = subsistenceHorizonSeasons - 1; ahead >= 1; ahead--) {
    const perWorker = bestSource(world, house, foodResource, (season + ahead) % seasonsPerYear)?.perWorker ?? 0;
    carry = Math.max(0, carry / keeps + eats - hands * perWorker);
  }
  return round2(carry);
}
/**
 * E31 (Law, wave 11, profile v13): the hands on the household's best food target this season that cover this season's
 * eating and leave, after spoilage, the food it must carry into the next season (`leanCarry`), less the food it holds.
 */
function leanReserve(world: World, house: Household, hands: number): Reserve | null {
  if (hands <= 0) return null;
  const best = bestSource(world, house, foodResource);
  if (!best) return null;
  const keeps = Math.max(tolerance, 1 - (world.codexResources?.[foodResource]?.spoilage ?? 0));
  const need = round2(living(world, house).length * foodPerPerson + leanCarry(world, house, hands) / keeps - Math.max(0, amountOf(house.stocks, foodResource)));
  if (need <= tolerance) return null;
  return { target: best.target, land: best.land, hands: round2(Math.min(hands, Math.ceil(need / best.perWorker * percentScale) / percentScale)) };
}
/**
 * P5 (Law facts, wave 12, profile v14): a household's hunger as facts: the seasons it went short this year, the food it
 * holds (at home and in the places it owns), what its members eat a season, and what every hand it has would gather on
 * its best food target next season (land pools after regrowth, or a food-making place it runs). `landCannotFeed`: it holds
 * no food and every hand on food would not gather a season's eating. P5's hunger departures need it (a last resort).
 */
export function hungerFacts(world: World, house: Household) {
  const eats = living(world, house).length * foodPerPerson;
  const stored = storesFor(world, house.id, foodResource).reduce((sum, place) => sum + amountOf(place.holdings, foodResource), 0);
  const held = round2(Math.max(0, amountOf(house.stocks, foodResource)) + stored);
  const hands = handsOf(world, house), next = (st(world).clock.season + 1) % seasonsPerYear;
  const food = world.codexResources?.[foodResource];
  let left = hands, land = 0;
  // PLUMBING P5: what all the hands would gather, zone by zone in the household's gathering order, as advanceSeason gathers.
  if (food && isLand(world, foodResource)) for (const zone of gatherOrder(world, house.zone)) {
    if (left <= tolerance) break;
    if (!food.zones.includes(zone)) continue;
    const pool = regrown(world, food, zone), rate = gatherRate(world, food, zone, next);
    if (pool <= 0 || rate <= 0) continue;
    const take = Math.min(pool, left * rate);
    left -= take / rate;
    land += take;
  }
  const best = bestSource(world, house, foodResource, next);
  const gathers = round2(Math.max(land, best && !best.land ? hands * best.perWorker : 0));
  return { shortSeasonsThisYear: house.shortSeasons ?? 0, foodHeld: held, eatenPerSeason: eats, everyHandOnFoodGathersNextSeason: gathers,
    landCannotFeed: held <= tolerance && gathers + tolerance < eats };
}
/**
 * E37 (Law, profile v10): the hands an agreed project draws from this household's `hands` (those left after E31): the
 * household's projects stalled for materials, oldest stall first; the first resource still missing (its cost less what its
 * builders hold) that the household can work; `agreedWorkShare` of the hands, never more than cover what is missing (after
 * the season's spoilage of it).
 */
export function agreedWork(world: World, house: Household, hands: number): AgreedWork | null {
  if (hands <= tolerance) return null;
  // LAW E37: it draws on food security, never on food: only while the household holds its buffer (E11's
  // `householdBufferSeasons`, 2 seasons) of its members' eating.
  if (amountOf(house.stocks, foodResource) < living(world, house).length * foodPerPerson * householdBufferSeasons) return null;
  for (const project of agreedStalled(world, house.id)) {
    for (const item of costOf(world, project.ruling!.ruling, project.kind ?? null, project.verb)) {
      const missing = round2(item.amount - available(world, project.id, item.stock));
      if (missing <= tolerance) continue;
      const best = bestSource(world, house, item.stock);
      if (!best) continue;
      const share = round2(hands * shareFraction[agreedWorkShare]);
      if (share <= tolerance) return null;
      // What is missing once this season's spoilage (E5) has taken its share of what the builders hold at the season's end.
      const gross = item.amount / Math.max(tolerance, 1 - (world.codexResources?.[item.stock]?.spoilage ?? 0)) - (item.amount - missing);
      return { target: best.target, land: best.land, project: project.id, resource: item.stock, hands: round2(Math.min(share, Math.ceil(gross / best.perWorker * percentScale) / percentScale)) };
    }
  }
  return null;
}
/** E37: a household's agreed projects stalled for materials (E33's), oldest stall first (by when it stalled, then id). */
export const agreedStalled = (world: World, houseId: string) => Object.values(world.settlementProjects ?? {}).filter(project => waitsOnMaterials(world, project) && housesOf(world, project.people).includes(houseId))
  .sort((a, b) => a.stall!.since.year - b.stall!.since.year || a.stall!.since.season - b.stall!.since.season || a.id.localeCompare(b.id));
/**
 * E36 and E37 (Law, profile v10): stock a household holds toward its oldest agreed stalled project: of each item of that
 * project's cost, what it holds up to the amount. Upkeep paid in part (E36) may spend only what it holds beyond this.
 */
export function heldForAgreed(world: World, house: Household): Record<string, number> {
  const oldest = agreedStalled(world, house.id)[0];
  if (!oldest) return {};
  const held: Record<string, number> = {};
  for (const item of costOf(world, oldest.ruling!.ruling, oldest.kind ?? null, oldest.verb)) held[item.stock] = round2((held[item.stock] ?? 0) + item.amount);
  return held;
}
/** The wave-3 allocation (plan, then the counted day-0 default), after any E31 subsistence and E37 agreed-work reserves. */
function allocateLabourV5(world: World, house: Household, hands: number, reserves: Reserve[]) {
  const places: Record<string, number> = {}, resources: Record<string, number> = {};
  for (const reserve of reserves) { const bucket = reserve.land ? resources : places; bucket[reserve.target] = round2((bucket[reserve.target] ?? 0) + reserve.hands); hands = round2(hands - reserve.hands); }
  const entries = house.labour ?? [];
  const usable = entries.filter(entry => !labourProblem(world, house, entry.target));
  let free = hands, spare = 0;
  if (usable.length) {
    for (const entry of entries) {
      const take = round2(free * shareFraction[entry.share]);
      if (take <= 0) continue;
      free = round2(free - take);
      if (labourProblem(world, house, entry.target)) { spare = round2(spare + take); continue; }
      const bucket = isLand(world, entry.target) ? resources : places;
      bucket[entry.target] = round2((bucket[entry.target] ?? 0) + take);
    }
  } else [spare, free] = [free, 0];
  const defaulted = spare;
  if (spare <= 0) return { planned: true, places, resources, idle: free, defaulted };
  // LAW E18 (day-0 default, residents change it with a labour plan): the places it runs get the workers their kind needs,
  // and every other hand gathers food. Nothing is capped; any other resource is gathered only when a plan names it.
  for (const place of Object.values(world.places ?? {}).filter(item => isWorkplace(world, item) && runnerOf(item) === house.id).sort((a, b) => a.id.localeCompare(b.id))) {
    const need = Math.min(spare, Math.max(0, (kindOf(world, place)?.operators ?? 0) - (places[place.id] ?? 0)));
    if (need > 0) { places[place.id] = round2((places[place.id] ?? 0) + need); spare = round2(spare - need); }
  }
  if (spare > 0 && isLand(world, foodResource)) { resources[foodResource] = round2((resources[foodResource] ?? 0) + spare); spare = 0; }
  return { planned: false, places, resources, idle: round2(free + spare), defaulted };
}
/** The wave-2 allocation, kept exactly for runs recorded before wave 3: unknown targets are skipped, any place it keeps is a target. */
function allocateLabourV4(world: World, house: Household, hands: number) {
  const places: Record<string, number> = {}, resources: Record<string, number> = {};
  const plan = (house.labour ?? []).filter(entry => isLand(world, entry.target) || tends(world, house, world.places?.[entry.target]));
  let free = hands;
  if (plan.length) {
    for (const entry of plan) {
      const take = round2(free * shareFraction[entry.share]);
      if (take <= 0) continue;
      const bucket = world.codexResources?.[entry.target] ? resources : places;
      bucket[entry.target] = round2((bucket[entry.target] ?? 0) + take);
      free = round2(free - take);
    }
    return { planned: true, places, resources, idle: free, defaulted: 0 };
  }
  // LAW E18 (wave 2 form): the places it runs get the workers their kind needs, and every other hand gathers food.
  for (const place of Object.values(world.places ?? {}).filter(item => isStanding(item) && runnerOf(item) === house.id).sort((a, b) => a.id.localeCompare(b.id))) {
    const need = Math.min(free, kindOf(world, place)?.operators ?? 0);
    if (need > 0) { places[place.id] = need; free = round2(free - need); }
  }
  if (free > 0 && isLand(world, foodResource)) { resources[foodResource] = free; free = 0; }
  return { planned: false, places, resources, idle: free, defaulted: hands };
}
/** Workers in a household this season (E18: adults 1, youths and elders a half). */
export const handsOf = (world: World, house: Household) => living(world, house).reduce((sum, id) => sum + workerShare(ageOf(world, world.people![id])), 0);
/** The seeded rotation offset of the season about to run (O5), so views can say exactly what the engine will do. */
export const rotationFor = (world: World) => seedNumber(world.seed + ':rotation:' + st(world).counters.seasons);
/** Zones a household gathers from, in the engine's order: its home zone first, then the others in the season's rotation. */
export function gatherOrder(world: World, home: string, rotation = st(world).economy?.rotation ?? 0) {
  const pools = st(world).economy?.pools ?? {};
  return [...(pools[home] ? [home] : []), ...seededRotation(Object.keys(pools).filter(zone => zone !== home).sort(), rotation)];
}
/** What one worker gathers of a land resource in a zone this season (the codex's seasonal yield times the active modifiers). */
export const gatherRate = (world: World, resource: Resource, zone: string, season = st(world).clock.season) => (resource.wild?.[season] ?? 0) * factorFor(world, resource.id, zone);
/** A zone pool after this season's regrowth (E4), as the engine computes it before anyone gathers. */
export const regrown = (world: World, resource: Resource, zone: string) => round2(Math.min(resource.pool ?? 0, (st(world).economy?.pools[zone]?.[resource.id] ?? resource.pool ?? 0) + resource.regrowth * factorFor(world, resource.id, zone)));
/**
 * E27 (Law size; which skills count is the world's): the output multiplier skilled hands give a running place: +perLevel
 * for each level above 1 of the best skill its kind names among the household that runs it, at most `skillOutput.cap`.
 */
export function skillFactor(world: World, place: Place, kind: KindEntry) {
  const runner = runnerOf(place);
  const house = runner ? world.households?.[runner] : undefined;
  if (!house || !kind.skills?.length || !wave3Economy(world)) return 1;
  const people = living(world, house).map(id => world.people![id]);
  return 1 + Math.min(skillOutput.cap, (bestSkill(people, kind.skills) - 1) * skillOutput.perLevel);
}
/** What a place of its kind makes this season per unit of running (before inputs and hands): condition, damage, season, modifiers, skill. */
export function outputFactor(world: World, place: Place, kind: KindEntry, resource: string, season = st(world).clock.season) {
  return (place.condition * (place.status === 'damaged' ? damagedOutput : 1) * (kind.seasonal?.[season] ?? 1)) * factorFor(world, resource, place.zone) * skillFactor(world, place, kind);
}

/**
 * Wave 3: a labour plan entry that names something that is not work (a store, a shelter, a made resource, an unknown id)
 * is told to the household's voice once, as a plain fact, with where those hands go instead (the day-0 default, E18).
 * The plan itself stays as the household wrote it; the voice may change it.
 */
function noticeLabour(ctx: Ctx) {
  const world = w(ctx);
  for (const house of Object.values(world.households ?? {}).filter(item => living(world, item).length).sort((a, b) => a.id.localeCompare(b.id))) {
    const problems = (house.labour ?? []).map(entry => ({ target: entry.target, problem: labourProblem(world, house, entry.target) })).filter(item => item.problem);
    const targets = problems.map(item => item.target);
    const told = house.labourDropped ?? [];
    if (targets.length === told.length && targets.every(item => told.includes(item))) continue;
    const fresh = problems.filter(item => !told.includes(item.target));
    const voice = householdVoice(world, house.id);
    if (fresh.length && voice) feedback(ctx, voice, 'Labour plan: ' + fresh.map(item => item.problem).join(' ') + ' The hands that entry takes go to the default until the plan changes: ' + labourDefault, fresh.map(item => item.target).filter(id => world.places?.[id]));
    ctx.journal.emit({ category: 'world', title: 'Labour plan checked: ' + house.name, detail: targets.length ? 'Not work: ' + targets.join(', ') + '.' : 'Every entry is work.', subject: house.id }, draft => {
      const record = draft.households![house.id];
      if (targets.length) record.labourDropped = targets; else delete record.labourDropped;
    });
  }
}

/** One season of routine life: regrowth, places running, gathering, eating, spoilage, deposits and withdrawals, building, wear and upkeep. */
function advanceSeason(ctx: Ctx) {
  const world = w(ctx);
  const { year, season } = st(world).clock;
  const denials: { place: string; house: string; amount: number }[] = [];
  const shortages: string[] = [];
  const lapses: { place: string; house: string; missing: string[] }[] = [];
  const worn: string[] = [];
  if (wave3Economy(w(ctx))) noticeLabour(ctx);
  resumeInHand(ctx);
  // Stream C: recurring compiled stock moves (tithes and the like) run before anyone eats.
  applyCompiledRules(ctx);
  ctx.journal.emit({ category: 'world', title: 'Season: ' + seasonName(season) + ' of year ' + year, detail: 'Places run, households gather and eat, stores spoil or keep, upkeep and wear.' }, draft => {
    const s = st(draft);
    const economy = s.economy ??= { pools: {}, correction: null, rotation: 0 };
    economy.rotation = seedNumber(draft.seed + ':rotation:' + s.counters.seasons);
    const era = String(eraOf(year));
    // Regrowth (E4): only land resources, per zone, up to the zone's pool.
    for (const resource of landResources(draft)) for (const zone of resource.zones) {
      if (!economy.pools[zone]) economy.pools[zone] = {};
      const pool = economy.pools[zone][resource.id] ?? resource.pool ?? 0;
      economy.pools[zone][resource.id] = round2(Math.min(resource.pool ?? 0, pool + resource.regrowth * factorFor(draft, resource.id, zone)));
    }
    // LAW O5: households take turns in a rotation seeded by the season, never fixed household order.
    const houses = seededRotation(Object.values(draft.households!).filter(house => living(draft, house).length).sort((a, b) => a.id.localeCompare(b.id)), economy.rotation);
    const workers = new Map(houses.map(house => [house.id, handsOf(draft, house)]));
    // H2: each household's hands go where its own labour plan says; only a household with no plan gets the day-0 default (Law E18, counted).
    const labour = new Map(houses.map(house => [house.id, allocateLabour(draft, house, workers.get(house.id) ?? 0)]));
    // T2 to T6 (wave 13, profile v15): what each household's held product covered this season, recorded per technique; uses are taken from its stocks as they happen.
    const t13 = wave13(draft);
    if (t13) for (const house of houses) house.techniques = {};
    const used = (house: Household, uses: TechniqueUse[]) => {
      for (const item of uses) {
        const amount = round2(item.need * item.cover);
        if (amount > 0) add(house.stocks, item.product, -amount);
        const before = house.techniques?.[item.technique];
        house.techniques = { ...(house.techniques ?? {}), [item.technique]: { cover: round2(Math.max(before?.cover ?? 0, item.cover)), used: round2((before?.used ?? 0) + amount) } };
      }
    };
    for (const house of houses) countFallbackOn(draft, labourDefaultRow, !labour.get(house.id)!.planned);
    // O8 (wave 10, profile v12): what each labour pledge in force gave this season (a shortfall is a breach).
    for (const house of houses) for (const item of labour.get(house.id)!.pledged ?? []) recordApplied(draft, item.rule, { effect: 'labour', place: item.place, amount: item.given, from: house.id, breach: item.given + tolerance < item.hands }, item.hands);
    // LAW J3 (wave 13): what each household gave the joint undertakings it pledged hands to.
    for (const house of houses) for (const item of labour.get(house.id)!.joint ?? []) recordJointHands(draft, house.id, item.project, item.given, item.hands);
    // E31 (profile v7): counted when subsistence first changed a household's allocation.
    if (wave5Consistency(draft)) for (const house of houses) countFallbackOn(draft, 'E31', (labour.get(house.id)!.subsistence ?? 0) > 0);
    // E37 (profile v10): counted when agreed work changed a household's allocation.
    if (wave8(draft)) for (const house of houses) {
      const agreed = labour.get(house.id)!.agreed;
      countFallbackOn(draft, 'E37', !!agreed);
      // LAW E37: a stall that hands work toward this season is not untouched (E19 gives up only work nobody touches).
      if (agreed) draft.settlementProjects![agreed.project].stall!.touched = when(draft);
    }
    // E43 (wave 14, profile v16): counted when routine keeping changed a household's allocation.
    if (wave14(draft)) for (const house of houses) countFallbackOn(draft, 'E43', !!labour.get(house.id)!.keeping?.length);
    // LAW P14 (profile v11): once a year (the last season), the hands on places whose kinds name skills practise them.
    if (season === lastSeason && wave9(draft)) for (const house of houses) practiseAtWork(draft, house, labour.get(house.id)!.places, year);
    const tending = (placeId: string) => houses.reduce((sum, house) => sum + (labour.get(house.id)!.places[placeId] ?? 0), 0);
    // Places run (E3, E10, E13): every standing place applies its kind's inputs and outputs, tended by the hands households put on it.
    const shortInputs: Record<string, string[]> = {};
    for (const place of Object.values(draft.places!).filter(isStanding).sort((a, b) => a.id.localeCompare(b.id))) {
      const kind = kindOf(draft, place);
      if (!kind || (!kind.outputs.length && !kind.inputs.length)) continue;
      // LAW E45 (wave 14, profile v16): a kind that makes nothing takes nothing (a correction or a founding once gave shelters per-season inputs).
      if (wave14(draft) && !kind.outputs.length) continue;
      const runner = runnerOf(place);
      const house = runner ? draft.households![runner] : undefined;
      if (!house || !living(draft, house).length) { shortInputs[place.id] = ['hands']; continue; }
      const operators = kind.operators ?? 0;
      // A place needing workers runs in proportion to the hands put on it (never more than its kind's workers).
      const tended = operators ? Math.min(1, tending(place.id) / operators) : 1;
      if (tended <= 0) { shortInputs[place.id] = ['hands']; continue; }
      if (tended < 1) shortInputs[place.id] = ['hands'];
      const ratio = tended * Math.min(1, ...kind.inputs.map(item => (amountOf(place.holdings, item.resource) + amountOf(house.stocks, item.resource)) / item.amount));
      if (ratio < tended) shortInputs[place.id] = kind.inputs.filter(item => amountOf(place.holdings, item.resource) + amountOf(house.stocks, item.resource) < item.amount).map(item => item.resource);
      if (ratio <= 0) continue;
      for (const item of kind.inputs) {
        let due = item.amount * ratio;
        const fromPlace = Math.min(due, amountOf(place.holdings, item.resource));
        if (fromPlace > 0) { add(place.holdings, item.resource, -fromPlace); due -= fromPlace; }
        if (due > 0) add(house.stocks, item.resource, -due);
      }
      const owners = ownersHouseholds(place).filter(id => draft.households![id]);
      for (const item of kind.outputs) {
        // The wave-2 arithmetic order, kept so recorded runs replay exactly; E27's skill factor is 1 before wave 3.
        let made = round2(item.amount * (ratio * place.condition * (place.status === 'damaged' ? damagedOutput : 1) * (kind.seasonal?.[season] ?? 1)) * factorFor(draft, item.resource, place.zone) * skillFactor(draft, place, kind));
        // LAW T2 (wave 13): the runner's held product raises what the hands on the place make of a resource a yield effect names.
        if (t13 && operators && made > 0) {
          const boost = yieldBoost(draft, house, item.resource, tending(place.id));
          used(house, boost.uses);
          made = round2(made * boost.factor(place.zone));
        }
        if (made <= 0) continue;
        place.produced = { ...(place.produced ?? {}), [era]: { ...(place.produced?.[era] ?? {}), [item.resource]: round2(amountOf(place.produced?.[era] ?? {}, item.resource) + made) } };
        if (kind.holds.includes(item.resource)) {
          const room = Math.max(0, place.capacity - Object.values(place.holdings).reduce((sum: number, value) => sum + (value ?? 0), 0));
          const kept = Math.min(room, made);
          add(place.holdings, item.resource, kept);
          made = round2(made - kept);
        }
        // O6 (Stream C's shares, else an even split among owners).
        for (const owner of owners) add(draft.households![owner].stocks, item.resource, made * (place.shares?.[owner] ?? 1 / owners.length));
      }
    }
    economy.short = shortInputs;
    // Gathering (E2, H2): each household gathers what its plan (or the day-0 default) puts hands on, from zone pools that deplete.
    const gather = (house: Household, resource: Resource, hands: number) => {
      let left = hands, got = 0;
      // LAW T2 (wave 13): held product raises one worker's gathering of a resource a yield effect names (in its zone, or everywhere).
      const boost = t13 ? yieldBoost(draft, house, resource.id, hands) : null;
      if (boost) used(house, boost.uses);
      for (const zone of gatherOrder(draft, house.zone, economy.rotation)) {
        if (left <= 0) break;
        const pool = economy.pools[zone]?.[resource.id];
        if (!pool || pool <= 0) continue;
        const rate = gatherRate(draft, resource, zone, season) * (boost ? boost.factor(zone) : 1);
        if (rate <= 0) continue;
        const take = round2(Math.min(pool, left * rate));
        economy.pools[zone][resource.id] = round2(pool - take);
        left -= take / rate;
        got += take;
      }
      if (got > 0) add(house.stocks, resource.id, got);
      return hands - left;
    };
    for (const house of houses) for (const [id, hands] of Object.entries(labour.get(house.id)!.resources).sort(([a], [b]) => a.localeCompare(b))) {
      const resource = draft.codexResources?.[id];
      if (resource && hands > 0) gather(house, resource, hands);
    }
    // Eating, spoilage (E5) and deposits (E11).
    for (const house of houses) {
      const members = living(draft, house).length;
      add(house.stocks, foodResource, -members * foodPerPerson);
      // LAW T6 (wave 13): when food runs out, made foods the household holds are eaten.
      if (t13 && amountOf(house.stocks, foodResource) < 0) for (const item of madeFoods(draft, house, -amountOf(house.stocks, foodResource))) {
        add(house.stocks, item.product, -item.units);
        add(house.stocks, foodResource, item.gives);
        house.techniques = { ...(house.techniques ?? {}), [item.technique]: { cover: 1, used: round2((house.techniques?.[item.technique]?.used ?? 0) + item.units) } };
      }
      for (const id of codexResourceIds(draft)) {
        // LAW T3 (wave 13): held product slows the spoilage of a resource a spoilage effect names.
        const slowed = t13 && amountOf(house.stocks, id) > 0 ? spoilageFactor(draft, house, id) : null;
        if (slowed) used(house, slowed.uses);
        const spoil = draft.codexResources![id].spoilage * (slowed ? slowed.factor : 1);
        if (spoil > 0 && amountOf(house.stocks, id) > 0) house.stocks[id] = round2(house.stocks[id] * (1 - spoil));
      }
      // LAW E11 (fallback until residents' terms say who deposits): owners keep a buffer at home and store the rest in their own places.
      for (const id of codexResourceIds(draft)) {
        // LAW E31 (profile v13): a household keeps at home at least the food it must carry into the lean seasons.
        const keep = id === foodResource ? Math.max(members * foodPerPerson * householdBufferSeasons, wave11(draft) ? leanCarry(draft, house, workers.get(house.id) ?? 0) : 0) : 0;
        if (!draft.codexResources![id].spoilage) continue;
        for (const place of storesFor(draft, house.id, id)) {
          const surplus = amountOf(house.stocks, id) - keep;
          if (surplus <= 0) break;
          const room = Math.max(0, place.capacity - Object.values(place.holdings).reduce((sum: number, value) => sum + (value ?? 0), 0));
          const moved = round2(Math.min(surplus, room));
          if (moved > 0) { add(draft.places![place.id].holdings, id, moved); add(house.stocks, id, -moved); countFallbackOn(draft, 'E11'); }
        }
      }
    }
    for (const place of Object.values(draft.places!).filter(isStanding)) {
      const kind = kindOf(draft, place);
      for (const id of Object.keys(place.holdings)) {
        const spoil = (draft.codexResources?.[id]?.spoilage ?? 0) * (1 - (kind?.preserves ?? 0));
        if (spoil > 0 && amountOf(place.holdings, id) > 0) place.holdings[id] = round2(amountOf(place.holdings, id) * (1 - spoil));
      }
    }
    // Shortage: draw on places that hold food under the agreed rules, in the seeded rotation (O5).
    const holders = Object.values(draft.places!).filter(place => isStanding(place) && amountOf(place.holdings, foodResource) > 0).sort((a, b) => a.id.localeCompare(b.id));
    for (const house of houses) {
      if (amountOf(house.stocks, foodResource) < 0) for (const place of seededRotation(holders, economy.rotation)) {
        if (amountOf(house.stocks, foodResource) >= 0) break;
        const held = amountOf(place.holdings, foodResource);
        if (held <= 0) continue;
        const need = -amountOf(house.stocks, foodResource);
        const access = canAccess(draft, place, house.id, foodResource);
        const take = round2(Math.min(need, held, access.limit));
        if (take > 0) { add(place.holdings, foodResource, -take); add(house.stocks, foodResource, take); }
        if (need - take > tolerance && held - take > tolerance) denials.push({ place: place.id, house: house.id, amount: round2(need - take) });
      }
      const wasShort = house.unmet > 0;
      house.unmet = amountOf(house.stocks, foodResource) < 0 ? round2(-amountOf(house.stocks, foodResource)) : 0;
      if (house.unmet > 0) { if (!wasShort) shortages.push(house.id); house.stocks[foodResource] = 0; house.shortSeasons = (house.shortSeasons ?? 0) + 1; }
    }
    // LAW E40 (wave 13): household-seasons that ended short of food, tallied by year for the monitor (the last few years kept).
    if (t13) {
      const tally = { ...(economy.hunger ?? {}) };
      const now = tally[year] ?? { short: 0, of: 0 };
      tally[year] = { short: now.short + houses.filter(house => house.unmet > 0).length, of: now.of + houses.length };
      economy.hunger = Object.fromEntries(Object.entries(tally).filter(([key]) => Number(key) > year - treadmillBounds.years - 1));
    }
    // Building, wear (E8) and upkeep (E7, O3).
    // LAW J3 (wave 13): pledged hands at the bound add a season of work (one season otherwise).
    for (const project of Object.values(draft.settlementProjects!)) if (project.status === 'building') project.remaining -= seasonsOfWork(draft, project.id);
    // LAW T4, T5 (wave 13): a household's held product lowers the wear of the places it runs and its chance of death from illness (read at the year's end).
    const wearBy = new Map<string, number>();
    if (t13) for (const house of houses) {
      const wearing = householdFactor(draft, house, 'wear');
      used(house, wearing.uses);
      wearBy.set(house.id, wearing.factor);
      used(house, householdFactor(draft, house, 'health').uses);
    }
    // LAW E36 + E37 (profile v10): at the year's upkeep, stock held toward a household's oldest agreed stalled project is
    // kept for it; upkeep may spend only what the household holds beyond that.
    const keeps = season === lastSeason && wave8(draft);
    const keptFor = new Map(keeps ? houses.map(house => [house.id, heldForAgreed(draft, house)]) : []);
    const spendable = (house: Household, id: string) => keeps ? Math.max(0, round2(amountOf(house.stocks, id) - (keptFor.get(house.id)?.[id] ?? 0))) : amountOf(house.stocks, id);
    for (const place of Object.values(draft.places!).filter(isStanding).sort((a, b) => a.id.localeCompare(b.id))) {
      const kind = kindOf(draft, place);
      const wear = (kind?.wear ?? 0) * (1 + exposureWear * place.exposure) * (t13 ? wearBy.get(runnerOf(place) ?? '') ?? 1 : 1);
      let mended = 0;
      const shares = season === lastSeason && kind?.upkeep.length ? upkeepShares(draft, place.id) : [];
      if (shares.length) {
        // LAW O9 (wave 10, profile v12): households a rule in force names pay their shares of the yearly upkeep; the place's
        // runner (E7) pays what is left. Each pays what it holds of its share (E36's partial payment), and the year's wear
        // is mended by the share of the whole upkeep paid; anything short is still a lapse.
        const payer = runnerOf(place);
        const rest = round2(1 - shares.reduce((sum, item) => sum + item.share, 0));
        const payers = [...shares, ...(rest > tolerance && payer ? [{ rule: null, house: payer, share: rest }] : [])];
        let paidShare = 0;
        const missing = new Set<string>(), short = new Set<string>();
        for (const item of payers) {
          const house = draft.households![item.house];
          const alive = !!house && living(draft, house).length > 0;
          const fractions = kind!.upkeep.map(cost => {
            const due = cost.amount * item.share;
            const paid = alive ? Math.max(0, Math.min(due, spendable(house!, cost.resource))) : 0;
            if (paid > 0) add(house!.stocks, cost.resource, -paid);
            if (paid + tolerance < due) { missing.add(cost.resource); short.add(item.house); }
            return due > 0 ? paid / due : 1;
          });
          const fraction = fractions.reduce((sum, value) => sum + value, 0) / fractions.length;
          paidShare += item.share * fraction;
          if (item.rule) recordApplied(draft, item.rule, { effect: 'upkeep', place: place.id, amount: round2(item.share * fraction), from: item.house, breach: fraction + tolerance < 1 }, item.share);
        }
        mended = wear * seasonsPerYear * Math.min(1, paidShare);
        if (missing.size) {
          const names = [...short].map(id => draft.households![id]?.name ?? id).join(' and ');
          line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + names + ' lacked ' + [...missing].join(' and ') + '; what was paid mended ' + percent(Math.min(1, paidShare)) + '% of the year’s wear', threads: place.maintainers.find(item => item.to === null)?.agreement ? [place.maintainers.find(item => item.to === null)!.agreement!] : [] });
          lapses.push({ place: place.id, house: [...short][0] ?? payer ?? '', missing: [...missing] });
        }
      } else if (season === lastSeason && kind?.upkeep.length) {
        const payer = runnerOf(place);
        const house = payer ? draft.households![payer] : undefined;
        const missing = house && living(draft, house).length ? kind.upkeep.filter(item => spendable(house, item.resource) < item.amount).map(item => item.resource) : kind.upkeep.map(item => item.resource);
        // LAW E42 (wave 13, profile v15): a place whose keeping household has no one living is not kept: it wears unmended, with no lapse line or wake
        // (live v14 run 1: emptied households "lacked" upkeep every year while holding 33 wood).
        if (t13 && (!house || !living(draft, house).length)) { /* unkept */ }
        else if (house && !missing.length) {
          for (const item of kind.upkeep) add(house.stocks, item.resource, -item.amount);
          mended = wear * seasonsPerYear;
        } else if (house && living(draft, house).length && wave7(draft)) {
          // LAW E36 (profile v9): upkeep paid in part mends in part: the payer gives what it holds of each item (up to the
          // amount), and the year's wear is mended by the average share paid; what was short is still a lapse.
          const paid = kind.upkeep.map(item => Math.max(0, Math.min(item.amount, spendable(house, item.resource))));
          kind.upkeep.forEach((item, index) => add(house.stocks, item.resource, -paid[index]));
          mended = wear * seasonsPerYear * paid.reduce((sum, amount, index) => sum + (kind.upkeep[index].amount > 0 ? amount / kind.upkeep[index].amount : 1), 0) / kind.upkeep.length;
          line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + house.name + ' lacked ' + missing.join(' and ') + (mended > 0 ? '; what it held was paid and mended ' + percent(mended / (wear * seasonsPerYear)) + '% of the year’s wear' : ''), threads: place.maintainers.find(item => item.to === null)?.agreement ? [place.maintainers.find(item => item.to === null)!.agreement!] : [] });
          lapses.push({ place: place.id, house: payer ?? '', missing });
        } else {
          line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + (house?.name ?? 'no one') + ' lacked ' + missing.join(' and '), threads: place.maintainers.find(item => item.to === null)?.agreement ? [place.maintainers.find(item => item.to === null)!.agreement!] : [] });
          lapses.push({ place: place.id, house: payer ?? '', missing });
        }
      }
      // LAW E44 (wave 14, profile v16): a kept place (its keeping household has someone living) wears at the year's upkeep: the
      // season's wear is held as due and taken with the mending the year's upkeep pays for, so a place whose upkeep is paid does
      // not decline in between; a kind whose upkeep is nothing is kept for nothing (its year's wear is mended). Any other place
      // wears each season, with any wear still due.
      const keptPlace = wave14(draft) && !!kind && (() => { const runner = runnerOf(place), house = runner ? draft.households![runner] : undefined; return !!house && living(draft, house).length > 0; })();
      if (keptPlace && season !== lastSeason) { place.wearDue = conditionRound((place.wearDue ?? 0) + wear); continue; }
      if (keptPlace && !kind!.upkeep.length) mended = wear * seasonsPerYear;
      const worn_ = wear + (place.wearDue ?? 0);
      if (place.wearDue !== undefined) delete place.wearDue;
      // PLUMBING E41 (wave 13): condition kept to finer places, so a small wear is not rounded away.
      place.condition = t13 ? conditionRound(clamp(place.condition - worn_ + mended, 0, 1)) : round2(clamp(place.condition - worn_ + mended, 0, 1));
      if (place.condition <= 0) {
        place.status = 'abandoned';
        line(draft, place.id, { kind: 'abandoned', text: 'Fell into ruin', threads: [] });
      } else if (place.condition < wornBelowCondition && place.status === 'in_use') {
        place.status = 'damaged';
        line(draft, place.id, { kind: 'damaged', text: 'Worn down to ' + percent(place.condition) + '% condition', threads: [] });
        worn.push(place.id);
      }
    }
    s.modifiers = s.modifiers.filter(item => item.until > s.counters.seasons + 1);
  });
  for (const project of Object.values(w(ctx).settlementProjects ?? {}).sort((a, b) => a.id.localeCompare(b.id))) if (project.status === 'building' && project.remaining <= 0) finishProject(ctx, project.id);
  for (const id of worn) ctx.journal.emit({ category: 'world', title: w(ctx).places![id].name + ' is worn down', detail: 'Condition ' + percent(w(ctx).places![id].condition) + '%.', subject: id, links: [id],
    moment: { kind: 'damage', record: id } }, draft => {
    for (const voice of placeOwnerVoices(draft, draft.places![id])) wake(draft, voice, draft.places![id].name + ' has worn down to ' + percent(draft.places![id].condition) + '% condition.', id, null, 'damage');
  });
  // O3: an upkeep shortfall wakes the keeper and the owners; whether a promise was broken is theirs to say.
  for (const lapse of lapses) {
    const place = w(ctx).places![lapse.place];
    const agreement = place.maintainers.find(item => item.to === null)?.agreement ?? null;
    ctx.journal.emit({ category: 'failure', title: 'Upkeep short: ' + place.name, detail: householdName(w(ctx), lapse.house) + ' lacked ' + lapse.missing.join(' and ') + ' for the year’s upkeep.', subject: lapse.place, links: [lapse.place, ...(agreement ? [agreement] : [])] }, draft => {
      const text = 'Upkeep of ' + place.name + ' could not be paid: ' + householdName(draft, lapse.house) + ' lacked ' + lapse.missing.join(' and ') + '.';
      const keeper = place.maintainers.find(item => item.to === null)?.person;
      if (keeper) wake(draft, keeper, text, lapse.place, agreement, 'upkeep');
      for (const voice of placeOwnerVoices(draft, draft.places![lapse.place])) wake(draft, voice, text, lapse.place, agreement, 'upkeep');
    });
  }
  for (const denial of denials) {
    const place = w(ctx).places![denial.place], house = w(ctx).households![denial.house];
    const parked = Object.values(w(ctx).threads ?? {}).filter(thread => thread.status === 'parked' && thread.reopen.some(item => item.kind === 'withdrawal_denied' && item.place === denial.place)).map(thread => thread.id);
    const event = ctx.journal.emit({ category: 'failure', title: 'Withdrawal denied at ' + place.name, detail: house.name + ' needed ' + denial.amount + ' more food than the rule allows.', subject: denial.place, links: [denial.place, ...parked] }, draft => {
      line(draft, denial.place, { kind: 'denied', text: 'Withdrawal denied: ' + house.name + ' was short ' + denial.amount + ' food' + (parked.length ? '; the open matter reopens' : ''), threads: parked });
      wake(draft, seatHolderOf(draft, denial.house), 'Your household was denied ' + denial.amount + ' food at ' + place.name + '.', denial.place, null, 'denied');
      for (const voice of placeOwnerVoices(draft, draft.places![denial.place])) wake(draft, voice, house.name + ' was denied a withdrawal at ' + place.name + '.', denial.place, null, 'denied');
    });
    for (const thread of Object.values(w(ctx).threads ?? {})) {
      if (thread.status === 'parked' && thread.reopen.some(item => item.kind === 'withdrawal_denied' && item.place === denial.place)) reopen(ctx, thread.id, 'A withdrawal was denied at ' + place.name + '.', event.id);
    }
  }
  for (const house of shortages) {
    const event = ctx.journal.emit({ category: 'failure', title: 'Shortage: ' + householdName(w(ctx), house), detail: 'Short ' + w(ctx).households![house].unmet + ' food this season.', subject: house }, draft => {
      wake(draft, seatHolderOf(draft, house), 'Your household went short of food this season.', house, null, 'shortage');
    });
    for (const thread of Object.values(w(ctx).threads ?? {})) {
      if (thread.status === 'parked' && thread.reopen.some(item => item.kind === 'shortage' && item.household === house) && !thread.reopen.some(item => item.kind === 'withdrawal_denied')) reopen(ctx, thread.id, householdName(w(ctx), house) + ' went short.', event.id);
    }
  }
  for (const thread of Object.values(w(ctx).threads ?? {})) {
    if (thread.status !== 'parked') continue;
    const damaged = thread.reopen.find(item => item.kind === 'damage' && w(ctx).places?.[item.place]?.status === 'damaged' &&
      w(ctx).places![item.place].history.at(-1)?.kind === 'damaged' && w(ctx).places![item.place].history.at(-1)?.year === year && w(ctx).places![item.place].history.at(-1)?.season === season);
    if (damaged) reopen(ctx, thread.id, 'A place this matter concerns was damaged.', null);
  }
  abandonStale(ctx);
  if (season === monitorSeason) monitor(ctx);
  ctx.journal.emit({ category: 'world', title: 'Season complete', detail: seasonName(season) + ' of year ' + year + ' ends.' }, draft => {
    const s = st(draft);
    s.counters.seasons++;
    s.roundsThisSeason = 0;
    s.clock = season === lastSeason ? { year: year + 1, season: 0 } : { year, season: season + 1 };
    draft.minute = s.clock.year * seasonsPerYear + s.clock.season;
  });
  // Stream B: shortfalls that last wake the household.
  shortfallSeasonEnd(ctx);
  // Births, coming of age, deaths and departures are engine rules, tied to food, shelter and care, applied once a year.
  if (season === lastSeason) yearEnd(ctx, year);
}

// ---------------------------------------------------------------- the run monitor (section 3b.4)

/** Food per person and resource totals across households and places. */
export function economyTotals(world: World) {
  const totals: Record<string, number> = {};
  for (const house of Object.values(world.households ?? {})) if (living(world, house).length) for (const [id, value] of Object.entries(house.stocks)) totals[id] = round2((totals[id] ?? 0) + Math.max(0, value));
  for (const place of Object.values(world.places ?? {})) if (isStanding(place)) for (const [id, value] of Object.entries(place.holdings)) totals[id] = round2((totals[id] ?? 0) + Math.max(0, value ?? 0));
  const people = Object.values(world.people ?? {}).filter(person => person.alive).length;
  return { totals, people, foodPerPerson: people ? round2((totals[foodResource] ?? 0) / people) : 0 };
}
function monitor(ctx: Ctx) {
  const world = w(ctx);
  const { year, season } = st(world).clock;
  const { totals, people, foodPerPerson } = economyTotals(world);
  if (!people) return;
  const breaches: { metric: string; value: number; low: number; high: number; kinds: string[]; resources: string[] }[] = [];
  const bounds = monitorBounds;
  const producers = (resource: string) => [...new Set(Object.values(world.places ?? {}).filter(place => isStanding(place) && kindOf(world, place)?.outputs.some(item => item.resource === resource)).map(place => place.kind!))].sort();
  if (foodPerPerson < bounds.foodPerPerson.low || foodPerPerson > bounds.foodPerPerson.high) breaches.push({ metric: 'food per person', value: foodPerPerson, low: bounds.foodPerPerson.low, high: bounds.foodPerPerson.high, kinds: producers(foodResource), resources: [foodResource] });
  const wave3 = wave3Economy(world);
  // LAW E40 (wave 13): last year's share of household-seasons that went short of food, against its bound.
  const lastYear = wave13(world) ? st(world).economy?.hunger?.[year - 1] : undefined;
  if (lastYear && lastYear.of > 0 && lastYear.short / lastYear.of > hungerMonitor.shortShare) breaches.push({ metric: hungerMetric, value: round2(lastYear.short / lastYear.of), low: 0, high: hungerMonitor.shortShare, kinds: producers(foodResource), resources: [foodResource] });
  for (const [id, value] of Object.entries(totals).sort()) if (id !== foodResource && value / people > bounds.resourcePerPerson.high) breaches.push({ metric: id + ' per person', value: round2(value / people), low: 0, high: bounds.resourcePerPerson.high, kinds: producers(id), resources: [id] });
  ctx.journal.emit({ category: 'world', title: 'Economy check, year ' + year, detail: 'Food per person ' + foodPerPerson + (breaches.length ? '; out of bounds: ' + breaches.map(item => item.metric + ' ' + item.value).join(', ') : '; within bounds.') }, draft => {
    const state = st(draft);
    const record = state.monitor ??= { breaches: [], last: null };
    record.last = { year, foodPerPerson, totals };
    for (const item of breaches) record.breaches = [...record.breaches, { year, season, metric: item.metric, value: item.value, low: item.low, high: item.high, corrected: false }];
    const economy = state.economy;
    if (!economy || economy.correction) return;
    // A breach held for the law's years asks the world for a correction at the next world turn.
    for (const item of breaches) {
      const held = record.breaches.filter(entry => entry.metric === item.metric && !entry.corrected && entry.year > year - bounds.monitorYears).length;
      if (held >= bounds.monitorYears) { economy.correction = { reason: item.metric + ' has been ' + (item.value < item.low ? 'below ' + item.low : 'above ' + item.high) + ' for ' + bounds.monitorYears + ' years (now ' + item.value + ').', metric: item.metric, value: item.value, requested: when(draft), kinds: item.kinds, trigger: 'bounds', ...(wave3 ? { resources: item.resources } : {}) }; break; }
    }
  });
  treadmill(ctx);
}
/**
 * E22 (Law, wave 2): the treadmill monitor. Looks back `treadmillBounds.years` years: one verb on one kind (by the kind
 * the world named, else the place's kind, else the object text) taking more than `initiativeShare` of the physical
 * initiatives, or one resource blocking more than `stalledShare` of the builds that stalled, asks the next world turn to
 * revise the physics behind it (regrowth, availability, upkeep, wear). It never tells residents what to do. Each
 * metric is asked once per window; the request and the world's revision are visible and versioned.
 */
export function treadmillFindings(world: World) {
  const year = st(world).clock.year, from = year - treadmillBounds.years + 1;
  const projects = (st(world).economy?.initiatives ?? []).filter(item => item.year >= from).map(item => world.settlementProjects?.[item.project]).filter((item): item is NonNullable<typeof item> => !!item);
  const labelOf = (project: typeof projects[number]) => {
    const place = project.place ? world.places?.[project.place] : undefined;
    const kind = project.kind ?? (project.verb !== 'build' ? place?.kind : undefined);
    return { label: project.verb + ' ' + (kind ? world.codexKinds?.[kind]?.name ?? kind : normalizeObject(project.object)), kind: kind ?? null };
  };
  const counts = new Map<string, { count: number; kinds: Set<string>; waiting: number }>();
  for (const project of projects) {
    const { label, kind } = labelOf(project);
    const entry = counts.get(label) ?? { count: 0, kinds: new Set<string>(), waiting: 0 };
    entry.count++;
    if (kind) entry.kinds.add(kind);
    if ((project.stall?.waitingOn.length ?? 0) > 0) entry.waiting++;
    counts.set(label, entry);
  }
  const findings: { metric: string; value: number; reason: string; kinds: string[]; resources: string[]; share: number }[] = [];
  const top = [...counts].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))[0];
  // LAW E22 (wave 13, profile v15): a repair cluster whose repairs mostly waited on materials is not a wear problem; the
  // stall finding below asks about the materials (live v14 run 1: nine corrections cut a dwelling's wear to 0.003 while
  // its repairs stalled on reed).
  const materials = !!top && wave13(world) && top[1].count > 0 && top[1].waiting / top[1].count > treadmillBounds.stalledShare;
  if (top && !materials && projects.length >= treadmillBounds.minInitiatives && top[1].count / projects.length > treadmillBounds.initiativeShare) {
    const kinds = [...top[1].kinds].sort();
    const resources = [...new Set(kinds.flatMap(id => [...(world.codexKinds?.[id]?.upkeep ?? []), ...(world.codexKinds?.[id]?.cost ?? [])].map(item => item.resource)))].sort();
    findings.push({ metric: treadmillBounds.metric + top[0], value: round2(top[1].count / projects.length), kinds, resources, share: treadmillBounds.initiativeShare,
      reason: '"' + top[0] + '" was ' + top[1].count + ' of ' + projects.length + ' physical initiatives in the last ' + treadmillBounds.years + ' years.' });
  }
  // LAW E22 (profile v8, E32): a build folded into a stalled one (status 'merged') counts by the stalled one it resumed, which
  // still waits on what it waited on (live check 5: 46 merged builds hid that reeds and stone blocked them all).
  const folded = wave6Facts(world) ? projects.map(project => project.status === 'merged' && project.resumes ? world.settlementProjects?.[project.resumes] ?? project : project) : projects;
  const stalled = folded.filter(project => (project.stall?.waitingOn.length ?? 0) > 0 || project.status === 'stalled' || (project.status === 'abandoned' && project.stall));
  const blockers = new Map<string, number>();
  for (const project of stalled) for (const resource of new Set(project.stall?.waitingOn ?? [])) blockers.set(resource, (blockers.get(resource) ?? 0) + 1);
  const blocker = [...blockers].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (blocker && stalled.length >= treadmillBounds.minStalled && blocker[1] / stalled.length > treadmillBounds.stalledShare) {
    const kinds = [...new Set(Object.values(world.codexKinds ?? {}).filter(kind => [...kind.upkeep, ...kind.cost].some(item => item.resource === blocker[0])).map(kind => kind.id))].sort();
    findings.push({ metric: treadmillBounds.metric + 'waiting on ' + blocker[0], value: round2(blocker[1] / stalled.length), kinds, resources: [blocker[0]], share: treadmillBounds.stalledShare,
      reason: blocker[1] + ' of ' + stalled.length + ' stalled builds in the last ' + treadmillBounds.years + ' years waited on ' + blocker[0] + '.' });
  }
  return findings;
}
/**
 * E22 (Law, wave 10, profile v12): the findings the monitor may put to the world. A finding that names no kind and no
 * resource (teaching, in the live centuries) has no physics the world could revise, so it asks nothing: live v11 centuries
 * left 40 such requests ("teach healing", "teach masonry") uncorrected, which is all but one of their uncorrected breaches.
 */
export function askableFindings(world: World) {
  return treadmillFindings(world).filter(item => !wave10(world) || item.kinds.length > 0 || item.resources.length > 0);
}
function treadmill(ctx: Ctx) {
  const world = w(ctx);
  const { year, season } = st(world).clock;
  const asked = new Set((st(world).monitor?.breaches ?? []).filter(item => item.metric.startsWith(treadmillBounds.metric) && item.year > year - treadmillBounds.years).map(item => item.metric));
  const stale = (st(world).economy?.initiatives ?? []).some(item => item.year <= year - treadmillBounds.years);
  if (stale) ctx.journal.emit({ category: 'world', title: 'Initiative log trimmed', detail: 'Kept the last ' + treadmillBounds.years + ' years.' }, draft => {
    const economy = st(draft).economy!;
    economy.initiatives = (economy.initiatives ?? []).filter(item => item.year > year - treadmillBounds.years);
  });
  if (st(w(ctx)).economy?.correction) return;
  const finding = askableFindings(w(ctx)).find(item => !asked.has(item.metric));
  if (!finding) return;
  ctx.journal.emit({ category: 'world', title: 'Treadmill check, year ' + year, detail: finding.reason + ' The world is asked to review the physics behind it.' }, draft => {
    const state = st(draft);
    const record = state.monitor ??= { breaches: [], last: null };
    record.breaches = [...record.breaches, { year, season, metric: finding.metric, value: finding.value, low: 0, high: finding.share, corrected: false }];
    state.economy!.correction = { reason: finding.reason, metric: finding.metric, value: finding.value, requested: when(draft), kinds: finding.kinds, trigger: 'treadmill', resources: finding.resources };
  });
}
/** A correction world turn is due when the monitor has asked for one. */
export const correctionDue = (world: World) => !!st(world).economy?.correction;

// ---------------------------------------------------------------- the season batch

/** Seasons advance in batches: quiet seasons run on until someone has business or a model call is needed (at most maxBatchSeasons, a law). */
function needsCall(world: World) {
  return Object.values(world.settlementProjects ?? {}).some(project => project.status === 'awaiting_ruling' && !world.rulingTemplates?.[project.key]);
}
export function runSeason(ctx: Ctx) {
  ctx.journal.emit({ category: 'world', title: 'Season batch', detail: 'Routine seasons run without model calls until something needs a decision.' }, draft => {
    st(draft).counters.batches = (st(draft).counters.batches ?? 0) + 1;
  });
  recordPacing(ctx, governBusiness(ctx.frozen));
  const narration = narrationDue(ctx.frozen);
  if (narration) recordNarration(ctx, narration.era, ctx.input.narration);
  if (ctx.frozen.minute >= ctx.frozen.horizon) return;
  const founding = st(w(ctx)).economy?.founding;
  if (founding && !founding.counted) ctx.journal.emit({ category: 'world', title: founding.source === 'world' ? 'Founding conditions written by the world' : 'Founding conditions from preset data',
    detail: founding.source === 'world' ? 'Resources, regrowth, the founding camp and starting stocks were written by the world at founding.' : 'The world wrote no founding conditions; the preset’s numbers apply (a labelled fallback, E23).' }, draft => {
    countFallbackOn(draft, 'E23', founding.source === 'preset');
    st(draft).economy!.founding = { ...founding, counted: true };
  });
  resolveRulings(ctx);
  if (worldTurnDue(ctx.frozen)) worldTurn(ctx, ctx.input.worldTurn);
  advanceSeason(ctx);
  for (let batch = 1; batch < maxBatchSeasons; batch++) {
    const world = w(ctx);
    if (world.minute >= world.horizon || worldTurnDue(world) || needsCall(world) || narrationDue(world)) break;
    // Any business (even business the governor would defer) ends the batch, so the next season is paced afresh.
    if (businessItems(world).some(item => callable(world, item.person)) || staleThreads(world).length) break;
    resolveRulings(ctx);
    advanceSeason(ctx);
  }
}
