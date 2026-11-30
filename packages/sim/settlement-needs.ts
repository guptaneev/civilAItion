import type { World } from '../contracts/index.ts';
import type { LabourOption } from '../contracts/settlement.ts';
import { demographyModifiers, kindRank, worldViewKinds, foodPerPerson, foodResource, percent, percentScale, seasonsPerYear, shortfallSeverity, wornBelowCondition } from './settlement-laws.ts';
import { isStanding, kindOf, shelterCapacity } from './settlement-economy.ts';
import { baselineYield, techTier } from './settlement-world.ts';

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
  for (const project of projects) out.push({ kind: 'materials', detail: '"' + project.object + '" is stalled, ' + (project.stall?.reason ?? 'waiting') + '.', severity: shortfallSeverity.stalled });
  const places = Object.values(world.places ?? {}).filter(place => isStanding(place) && owns(world, place.owners, householdId)).sort((a, b) => a.id.localeCompare(b.id));
  const lacking = world.settlement?.economy?.short ?? {};
  for (const place of places) if (lacking[place.id]?.length) out.push({ kind: 'materials', detail: place.name + ' lacked ' + lacking[place.id].join(' and ') + ' last season.', severity: shortfallSeverity.lacking });
  for (const place of places) if (place.condition < wornBelowCondition || place.status === 'damaged') out.push({ kind: 'wear', detail: place.name + ' is at ' + percent(place.condition) + '% condition.', severity: round2(1 - place.condition) });
  return out;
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
  return { crowded, mortality: crowded ? demographyModifiers.crowdedMortality : 1, relieved: [...relieved].sort() };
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
  };
}

// ---------------------------------------------------------------- wave 2: labour options and visible kinds (H2, H4)

/**
 * H2: the targets a household's labour plan may name, for the view: the land resources found in its zone (and the zones
 * where its members' places stand) and the standing places it owns or keeps. Targets only, in a fixed order (resources
 * by id, then places by id); never a recommendation.
 */
export function labourOptions(world: World, householdId: string): LabourOption[] {
  const house = world.households?.[householdId];
  if (!house) return [];
  const places = Object.values(world.places ?? {}).filter(place => isStanding(place) && (owns(world, place.owners, householdId)
    || place.maintainers.some(item => item.to === null && item.by.kind === 'household' && item.by.id === householdId))).sort((a, b) => a.id.localeCompare(b.id));
  const zones = new Set([house.zone, ...places.map(place => place.zone)]);
  const resources = Object.values(world.codexResources ?? {}).filter(item => item.zones.some(zone => zones.has(zone))).sort((a, b) => a.id.localeCompare(b.id));
  return [
    ...resources.map(item => ({ target: item.id, kind: 'resource' as const, name: item.name, zones: item.zones.filter(zone => zones.has(zone)) })),
    ...places.map(place => ({ target: place.id, kind: 'place' as const, name: place.name, workers: kindOf(world, place)?.operators ?? 0 })),
  ];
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
