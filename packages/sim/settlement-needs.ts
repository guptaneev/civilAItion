import type { World } from '../contracts/index.ts';
import type { FoodBalance, LabourOption, ResourceAmount } from '../contracts/settlement.ts';
import { kindBounds, techniqueBounds, demographyModifiers, kindRank, worldViewKinds, foodPerPerson, foodResource, foodShortfall, percent, percentScale, seasonsPerYear, shortfallSeverity, stallFacts, wornBelowCondition } from './settlement-laws.ts';
import { allocateLabour, costOf, gatherOrder, gatherRate, handsOf, isStanding, isWorkplace, kindOf, outputFactor, regrown, rotationFor, shelterCapacity } from './settlement-economy.ts';
import { baselineYield, techTier, wave5Consistency, wave6Facts, wave13 } from './settlement-world.ts';
import { healthFactor, techniquesForWorld } from './settlement-techniques.ts';

// settlement-v4 Stream A: physical needs and the codex digest. Read-side and pure: no model calls, no writes.
// Shortfalls are physical facts only (no suggestions); the digest is a compact, view-sized summary of the codex.

/**
 * H2 (wave 2): only needs the engine computes. Water and sickness are not modelled (no codex resource or terrain
 * says they apply), so they are not surfaced to residents as shortfalls.
 */
export type ShortfallKind = 'food' | 'shelter' | 'materials' | 'wear';
export interface Shortfall { kind: ShortfallKind; detail: string; severity: number }
export interface CodexDigest {
  resources: { id: string; name: string; zones: string[]; regrows: boolean; spoils: number }[];
  kinds: { id: string; name: string; family: string; inputs: Record<string, number>; outputs: Record<string, number>; holds: number; relieves: string[] }[];
  techniques: { id: string; name: string }[];
}

const round2 = (value: number) => Math.round(value * percentScale) / percentScale;
const owns = (world: World, placeOwners: { kind: string; id: string }[], house: string) =>
  placeOwners.some(owner => owner.kind === 'household' ? owner.id === house : world.people?.[owner.id]?.household === house);

/**
 * A household's physical shortfalls (plan section 3b.5): hungry seasons, crowding against shelter, stalled builds and
 * places short of inputs, worn places. Facts only: nothing here names a thing to build.
 */
export function householdShortfalls(world: World, householdId: string): Shortfall[] {
  const house = world.households?.[householdId];
  if (!house) return [];
  const people = house.members.filter(id => world.people?.[id]?.alive).length;
  if (!people) return [];
  const out: Shortfall[] = [];
  const short = house.shortSeasons ?? 0;
  if (house.unmet > 0 || short > 0) out.push({ kind: 'food', detail: (house.unmet > 0 ? 'Short ' + round2(house.unmet) + ' food last season' : 'Went short') + (short ? '; ' + short + ' short season' + (short === 1 ? '' : 's') + ' this year' : '') + '.',
    severity: round2(Math.min(1, Math.max(house.unmet / (people * foodPerPerson), short / seasonsPerYear))) });
  const shelter = shelterCapacity(world, householdId);
  if (people > shelter) out.push({ kind: 'shelter', detail: people + ' people, shelter for ' + shelter + '.', severity: round2((people - shelter) / people) });
  const projects = Object.values(world.settlementProjects ?? {}).filter(project => project.status === 'stalled' && world.people?.[project.sponsor]?.household === householdId)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (wave5Consistency(world)) return aggregated(world, householdId, out, projects);
  for (const project of projects) out.push({ kind: 'materials', detail: '"' + project.object + '" is stalled, ' + (project.stall?.reason ?? 'waiting') + '.', severity: shortfallSeverity.stalled });
  const places = Object.values(world.places ?? {}).filter(place => isStanding(place) && owns(world, place.owners, householdId)).sort((a, b) => a.id.localeCompare(b.id));
  const lacking = world.settlement?.economy?.short ?? {};
  for (const place of places) if (lacking[place.id]?.length) out.push({ kind: 'materials', detail: place.name + ' lacked ' + lacking[place.id].join(' and ') + ' last season.', severity: shortfallSeverity.lacking });
  for (const place of places) if (place.condition < wornBelowCondition || place.status === 'damaged') out.push({ kind: 'wear', detail: place.name + ' is at ' + percent(place.condition) + '% condition.', severity: round2(1 - place.condition) });
  return out;
}

/**
 * Wave 5 (profile v7): the same facts, one line per kind of shortfall with counts, so repeats ("Food store lacked timber
 * and reed" for each of five stores, "stalled, waiting on reed" for each stalled build) no longer drown out the one food
 * line. Food comes first when the household is short; the rest by severity. Facts only.
 */
function aggregated(world: World, householdId: string, head: Shortfall[], projects: { object: string; stall?: { reason: string } | null }[]): Shortfall[] {
  const out = [...head];
  const counted = (items: string[]) => {
    const tally = new Map<string, number>();
    for (const item of items) tally.set(item, (tally.get(item) ?? 0) + 1);
    return [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  if (projects.length) {
    const reasons = counted(projects.map(project => project.stall?.reason ?? 'waiting'));
    // PLUMBING E32 (profile v8): the stall line adds, for each resource the stalled projects wait on, the facts that connect it to labour and trade.
    const facts = wave6Facts(world) ? stallResourceFacts(world, householdId).map(item => ' ' + item.text).join('') : '';
    out.push({ kind: 'materials', detail: projects.length + ' stalled project' + (projects.length === 1 ? '' : 's') + ': ' + reasons.map(([reason, count]) => count + ' ' + reason).join('; ') + '.' + facts, severity: shortfallSeverity.stalled });
  }
  const places = Object.values(world.places ?? {}).filter(place => isStanding(place) && owns(world, place.owners, householdId)).sort((a, b) => a.id.localeCompare(b.id));
  const lacking = world.settlement?.economy?.short ?? {};
  const short = places.filter(place => lacking[place.id]?.length);
  if (short.length) {
    const groups = counted(short.map(place => place.name + ' lacked ' + lacking[place.id].join(' and ')));
    out.push({ kind: 'materials', detail: short.length + ' place' + (short.length === 1 ? '' : 's') + ' short last season: ' + groups.map(([text, count]) => count > 1 ? count + ' x ' + text : text).join('; ') + '.', severity: shortfallSeverity.lacking });
  }
  // LAW E31 (shortfall lines, profile v7): worn or damaged places are one wear line.
  const worn = places.filter(place => place.condition < wornBelowCondition || place.status === 'damaged');
  if (worn.length) out.push({ kind: 'wear', detail: worn.length + ' worn place' + (worn.length === 1 ? '' : 's') + ': ' + worn.map(place => place.name + ' at ' + percent(place.condition) + '%').join(', ') + '.',
    severity: round2(Math.max(...worn.map(place => 1 - place.condition))) });
  return out.map((item, index) => ({ item, index })).sort((a, b) => Number(b.item.kind === foodShortfall) - Number(a.item.kind === foodShortfall) || b.item.severity - a.item.severity || a.index - b.index).map(({ item }) => item);
}

/** A household's stalled projects (sponsored by one of its people), by id. */
const stalledOf = (world: World, householdId: string) => Object.values(world.settlementProjects ?? {})
  .filter(project => project.status === 'stalled' && world.people?.[project.sponsor]?.household === householdId).sort((a, b) => a.id.localeCompare(b.id));
const living = (world: World) => Object.values(world.households ?? {}).filter(house => house.members.some(id => world.people?.[id]?.alive)).sort((a, b) => a.id.localeCompare(b.id));
/**
 * E32 (wave 6, profile v8): what a household's own stalled projects need of each resource, in full (a stalled project
 * pays its whole cost when it starts), from the cost the world ruled. Facts only.
 */
export function stalledNeeds(world: World, householdId: string): Record<string, number> {
  const needs: Record<string, number> = {};
  for (const project of stalledOf(world, householdId)) {
    if (!project.ruling) continue;
    for (const item of costOf(world, project.ruling.ruling, project.kind ?? null, project.verb)) needs[item.stock] = round2((needs[item.stock] ?? 0) + item.amount);
  }
  return needs;
}
/** E32: what each other living household holds of `resource` beyond its own stalled projects' needs, most first (capped). */
export function spareElsewhere(world: World, householdId: string, resource: string) {
  return living(world).filter(house => house.id !== householdId)
    .map(house => ({ household: house.id, name: house.name, spare: round2(Math.max(0, (house.stocks[resource] ?? 0) - (stalledNeeds(world, house.id)[resource] ?? 0))) }))
    .filter(item => item.spare > 0).sort((a, b) => b.spare - a.spare || a.household.localeCompare(b.household)).slice(0, stallFacts.spareHouseholds);
}
/**
 * E32 (wave 6, profile v8): for each resource a household's stalled projects wait on, the plain facts that connect the
 * stall to labour and trade (live check 5: households hoarded timber while every build waited on reeds that none of their
 * hands gathered): how much is missing (what the stalled projects need less what the household holds), where on the land
 * it is gathered, how many of the household's hands gather it this season, and which households hold it spare. Never
 * says what to do or what to build.
 */
export function stallResourceFacts(world: World, householdId: string) {
  const house = world.households?.[householdId];
  if (!house) return [];
  const waiting = [...new Set(stalledOf(world, householdId).flatMap(project => project.stall?.waitingOn ?? []))].sort();
  if (!waiting.length) return [];
  const needs = stalledNeeds(world, householdId);
  const plan = allocateLabour(world, house, handsOf(world, house));
  const hands = round2(handsOf(world, house));
  const zones = world.settlement?.zones ?? {};
  return waiting.map(id => {
    const resource = world.codexResources?.[id];
    const label = resource?.name.toLowerCase() ?? id;
    const need = needs[id] ?? 0, held = round2(house.stocks[id] ?? 0), missing = round2(Math.max(0, need - held));
    const gathering = round2(plan.resources[id] ?? 0);
    const spare = spareElsewhere(world, householdId, id);
    const where = label + ': ' + (resource?.zones.length ? 'found at ' + resource.zones.map(zone => zones[zone]?.name ?? zone).join(', ') : 'not found on the land');
    // PLUMBING E32: the amount missing is said only when the ruled costs give one (a stall with no ruled cost says what is held).
    const amount = need > 0 ? (missing > 0 ? 'Waiting on ' + missing + ' ' + label : 'Waiting on ' + label) + ' (your stalled projects need ' + need + ', you hold ' + held + ')' : 'Waiting on ' + label + ' (you hold ' + held + ')';
    const text = amount + '; ' + where + '; ' + gathering + ' of your ' + hands + ' hands gather ' + label + '; '
      + (spare.length ? 'held beyond their own projects\' needs by ' + spare.map(item => item.name + ' (' + item.spare + ')').join(', ') : 'no other household holds ' + label + ' beyond its own projects\' needs') + '.';
    return { resource: id, missing, need, held, zones: resource?.zones ?? [], gathering, hands, spare, text };
  });
}

/**
 * P1 / P2 modifiers (Stream B applies them to the mortality and birth laws): crowding past shelter. L3 (wave 2): kinds
 * that say they relieve water or sickness no longer lower mortality by a fixed factor; no water or sickness need is
 * computed, so `relieved` lists what the household's places say they relieve, for information only.
 */
export function demographyFor(world: World, householdId: string) {
  const house = world.households?.[householdId];
  const people = house ? house.members.filter(id => world.people?.[id]?.alive).length : 0;
  const crowded = people > shelterCapacity(world, householdId);
  const relieved = new Set(Object.values(world.places ?? {}).filter(place => isStanding(place) && owns(world, place.owners, householdId)).flatMap(place => kindOf(world, place)?.relieves ?? []));
  // LAW T5 (wave 13, profile v15): a household's held product (a health effect) lowers its yearly chance of death.
  const health = wave13(world) ? healthFactor(world, householdId) : 1;
  return { crowded, mortality: (crowded ? demographyModifiers.crowdedMortality : 1) * health, relieved: [...relieved].sort() };
}

/** A compact, view-sized summary of the codex. */
export function codexDigest(world: World): CodexDigest {
  const amounts = (items: { resource: string; amount: number }[]) => Object.fromEntries(items.map(item => [item.resource, item.amount]));
  return {
    resources: Object.values(world.codexResources ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(item => ({ id: item.id, name: item.name, zones: [...item.zones], regrows: item.regrowth > 0, spoils: item.spoilage })),
    kinds: Object.values(world.codexKinds ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(kind => ({ id: kind.id, name: kind.name, family: kind.renderFamily, inputs: amounts(kind.inputs), outputs: amounts(kind.outputs),
      holds: kind.holds.length ? kind.capacity : 0, relieves: [...kind.relieves] })),
    techniques: Object.values(world.codexTechniques ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(item => ({ id: item.id, name: item.name })),
  };
}

/** What a world view is about, so the codex it carries leads with the kinds that matter to it (M5). */
export type CodexFocus = { kinds?: string[]; zones?: string[]; households?: string[]; object?: string };
const words = (text: string) => new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(word => word.length >= kindRank.minWord));
/**
 * M5 (Plumbing, ranking only): the order kinds appear in a world view. Kinds the request names first (the target place's
 * kind, a correction's kinds), then kinds standing in the zones it concerns or owned by the households it concerns,
 * then kinds whose name shares a word with the object, then by how many stand. Decides only what the view shows.
 */
export function rankKinds(world: World, focus: CodexFocus = {}) {
  const named = new Set(focus.kinds ?? []), zones = new Set(focus.zones ?? []), houses = new Set(focus.households ?? []);
  const asked = words(focus.object ?? '');
  const standing = Object.values(world.places ?? {}).filter(place => place.kind && isStanding(place));
  return Object.values(world.codexKinds ?? {}).map(kind => {
    const here = standing.filter(place => place.kind === kind.id);
    const score = (named.has(kind.id) ? kindRank.named : 0) + (here.some(place => zones.has(place.zone)) ? kindRank.near : 0)
      + (here.some(place => [...houses].some(house => owns(world, place.owners, house))) ? kindRank.owned : 0)
      + ([...words(kind.name)].some(word => asked.has(word)) ? kindRank.word : 0) + Math.min(here.length, kindRank.standingCap);
    return { kind, score, standing: here.length };
  }).sort((a, b) => b.score - a.score || a.kind.id.localeCompare(b.kind.id));
}
/**
 * The codex numbers the world needs to reuse or extend it (V2), and the terrain baseline its bounds are measured against.
 * M5: kinds are ranked by the view's focus and capped at `worldViewKinds`, so the view stays under the provider cap at
 * any codex size; `omittedKinds` says how many more exist (their ids are listed so the world never redefines one).
 */
export function codexForWorld(world: World, focus: CodexFocus = {}) {
  const ranked = rankKinds(world, focus);
  const shown = ranked.slice(0, worldViewKinds);
  return {
    resources: Object.values(world.codexResources ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(item => ({ id: item.id, name: item.name, zones: item.zones, regrowth: item.regrowth, pool: item.pool ?? 0,
      wildPerWorker: item.wild ?? [], spoilage: item.spoilage })),
    kinds: shown.map(({ kind, standing }) => ({ id: kind.id, name: kind.name, renderFamily: kind.renderFamily, version: kind.version, cost: kind.cost,
      seasons: kind.seasons, upkeep: kind.upkeep, wear: kind.wear, capacity: kind.capacity, holds: kind.holds, preserves: kind.preserves ?? 0, operators: kind.operators ?? 0, inputs: kind.inputs,
      outputs: kind.outputs, seasonal: kind.seasonal ?? null, relieves: kind.relieves, skills: kind.skills ?? [], vulnerability: kind.vulnerability, standing })),
    omittedKinds: ranked.slice(worldViewKinds).map(item => item.kind.id),
    baseline: { wildFoodPerWorker: round2(baselineYield(world)), tier: techTier(world), foodResource },
    /** T1 (wave 13, profile v15): the techniques known here with their numbers; a kind that makes a product keeps to them. */
    ...(wave13(world) ? { techniques: techniquesForWorld(world) } : {}),
  };
}
/** T1 (wave 13): the bounds a new technique is held to, as the world's views state them. */
export function techniqueLimits(world: World, cap: number) {
  return { most: cap, yieldsPerInputUnit: techniqueBounds.yieldsPerInput, oneWorkerMakesAtMost: round2(kindBounds.outputMultiple[techTier(world)] * baselineYield(world)),
    yieldFactor: { above: 1, atMost: 1 + techniqueBounds.yieldGain }, spoilageFactor: { atLeast: techniqueBounds.spoilageFloor, below: 1 }, wearFactor: { atLeast: techniqueBounds.wearFloor, below: 1 },
    healthFactor: { atLeast: techniqueBounds.healthFloor, below: 1 }, useAtLeast: techniqueBounds.minUse, feedsAtMost: 'the land-resource input of a batch, as food' };
}

// ---------------------------------------------------------------- wave 2: labour options and visible kinds (H2, H4)

/** A household's places that are workplaces it owns or runs (labour targets). */
function workplaces(world: World, householdId: string) {
  return Object.values(world.places ?? {}).filter(place => isWorkplace(world, place) && (owns(world, place.owners, householdId)
    || place.maintainers.some(item => item.to === null && item.by.kind === 'household' && item.by.id === householdId))).sort((a, b) => a.id.localeCompare(b.id));
}
/**
 * What `hands` workers of a household gather of a land resource this season, as the engine will compute it: zone by zone
 * in its gathering order (home first, then the season's rotation), each zone's pool after regrowth, at that zone's rate.
 * Other households gathering the same pools first can leave less; this is the yield on the pools as they stand.
 */
export function gatherYield(world: World, householdId: string, resourceId: string, hands: number) {
  const house = world.households?.[householdId];
  const resource = world.codexResources?.[resourceId];
  if (!house || !resource || hands <= 0) return 0;
  let left = hands, got = 0;
  for (const zone of gatherOrder(world, house.zone, rotationFor(world))) {
    if (left <= 0) break;
    if (!resource.zones.includes(zone)) continue;
    const pool = regrown(world, resource, zone), rate = gatherRate(world, resource, zone);
    if (pool <= 0 || rate <= 0) continue;
    const take = round2(Math.min(pool, left * rate));
    left -= take / rate;
    got += take;
  }
  return round2(got);
}
/**
 * H2, wave 3: the targets a household's labour plan may name, for the view, each with what one worker there yields this
 * season as a plain fact (from the codex, the zone pools after regrowth and depletion, active modifiers, a place's
 * condition and its kind's skills): the land resources of its zones (and the zones where its places stand), with how
 * much is left to gather across the land and how much regrows; and the workplaces it owns or keeps (a place whose kind
 * needs workers and makes something; a store or a shelter is not work), with what a season there takes. Fixed order
 * (resources by id, then places by id); never a recommendation.
 */
export function labourOptions(world: World, householdId: string): LabourOption[] {
  const house = world.households?.[householdId];
  if (!house) return [];
  const season = world.settlement?.clock.season ?? 0;
  const places = workplaces(world, householdId);
  // Wave 4: every land resource is listed, wherever it grows: the engine gathers from every zone (home first, then the
  // season's rotation), so a household living away from a resource can still put hands on it (live wave-3 data: households
  // on ground without food saw no food target at all and starved beside a full food pool).
  const resources = Object.values(world.codexResources ?? {}).filter(item => item.zones.length > 0).sort((a, b) => a.id.localeCompare(b.id));
  return [
    ...resources.map(item => {
      const left = round2(item.zones.reduce((sum, zone) => sum + regrown(world, item, zone), 0));
      return { target: item.id, kind: 'resource' as const, name: item.name, zones: [...item.zones], season,
        perWorker: [{ resource: item.id, amount: gatherYield(world, householdId, item.id, 1) }], left, regrows: round2(item.regrowth * item.zones.length) };
    }),
    ...places.map(place => {
      const kind = kindOf(world, place)!;
      const operators = kind.operators ?? 0;
      return { target: place.id, kind: 'place' as const, name: place.name, workers: operators, season,
        perWorker: kind.outputs.map(item => ({ resource: item.resource, amount: round2(item.amount * outputFactor(world, place, kind, item.resource) / operators) })),
        takes: kind.inputs.map(item => ({ ...item })) };
    }),
  ];
}
/**
 * Wave 3: a household's food for the season about to run, as a plain fact: what its hands gather (its plan, or the
 * day-0 default), what places make for it (its output shares, at the hands every household puts on them and the inputs
 * at hand), what its members eat, and what of the rest spoils at home. `net` is the change in the food it holds.
 */
export function foodBalance(world: World, householdId: string): FoodBalance {
  const house = world.households?.[householdId];
  const season = world.settlement?.clock.season ?? 0;
  if (!house) return { season, held: 0, gathered: 0, produced: 0, eaten: 0, spoiled: 0, net: 0, endsWith: 0, shortBy: 0, plan: 'default' };
  const houses = Object.values(world.households ?? {}).filter(item => item.members.some(id => world.people?.[id]?.alive));
  const plans = new Map(houses.map(item => [item.id, allocateLabour(world, item, handsOf(world, item))]));
  const mine = plans.get(householdId) ?? allocateLabour(world, house, handsOf(world, house));
  const gathered = gatherYield(world, householdId, foodResource, mine.resources[foodResource] ?? 0);
  let produced = 0;
  for (const place of Object.values(world.places ?? {}).filter(item => isStanding(item) && owns(world, item.owners, householdId))) {
    const kind = kindOf(world, place);
    const food = kind?.outputs.find(item => item.resource === foodResource);
    if (!kind || !food || kind.holds.includes(foodResource)) continue;
    const operators = kind.operators ?? 0;
    const tending = [...plans.values()].reduce((sum, plan) => sum + (plan.places[place.id] ?? 0), 0);
    const tended = operators ? Math.min(1, tending / operators) : 1;
    const runner = place.maintainers.find(item => item.to === null)?.by.id ?? place.owners.find(owner => owner.kind === 'household')?.id;
    const stocks = runner ? world.households?.[runner]?.stocks ?? {} : {};
    const ratio = tended * Math.min(1, ...kind.inputs.map(item => ((place.holdings[item.resource] ?? 0) + (stocks[item.resource] ?? 0)) / item.amount));
    const owners = place.owners.filter(owner => owner.kind === 'household').length || 1;
    produced += food.amount * ratio * outputFactor(world, place, kind, foodResource) * (place.shares?.[householdId] ?? 1 / owners);
  }
  const held = round2(house.stocks[foodResource] ?? 0);
  const eaten = house.members.filter(id => world.people?.[id]?.alive).length * foodPerPerson;
  const after = held + gathered + produced - eaten;
  const spoiled = after > 0 ? after * (world.codexResources?.[foodResource]?.spoilage ?? 0) : 0;
  return { season, held, gathered: round2(gathered), produced: round2(produced), eaten, spoiled: round2(spoiled), net: round2(gathered + produced - eaten - spoiled),
    endsWith: round2(Math.max(0, after - spoiled)), shortBy: round2(Math.max(0, -after)), plan: mine.planned ? 'yours' : 'default' };
}

/**
 * H4: the kinds a person can see: kinds standing (or being built) in or next to their household's zones, and kinds their
 * household built, owns, keeps or may use. Not the whole codex: a resident learns of a kind by being near it or using it.
 * "Near" is the zones where the household lives or has places; there is no distance rule beyond that.
 */
export function visibleKinds(world: World, personId: string): CodexDigest['kinds'] {
  const person = world.people?.[personId];
  const house = person ? world.households?.[person.household] : undefined;
  if (!person || !house) return [];
  const members = new Set(house.members);
  const places = Object.values(world.places ?? {}).filter(place => place.kind && place.status !== 'abandoned');
  const mine = places.filter(place => owns(world, place.owners, house.id) || place.builders.some(id => members.has(id))
    || place.maintainers.some(item => item.to === null && item.by.kind === 'household' && item.by.id === house.id)
    || (place.access && (() => { const rule = world.settlementRules?.[place.access!]; return !!rule?.terms && (rule.terms.who === 'everyone' || rule.terms.households.includes(house.id)); })()));
  const zones = new Set([house.zone, ...mine.map(place => place.zone)]);
  const ids = new Set([...mine.map(place => place.kind!), ...places.filter(place => zones.has(place.zone)).map(place => place.kind!)]);
  for (const project of Object.values(world.settlementProjects ?? {})) if (project.kind && project.people.some(id => members.has(id))) ids.add(project.kind);
  return codexDigest(world).kinds.filter(kind => ids.has(kind.id));
}
