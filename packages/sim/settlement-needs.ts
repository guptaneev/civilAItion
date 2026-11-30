import type { World } from '../contracts/index.ts';
import { demographyModifiers, foodPerPerson, foodResource, percent, percentScale, seasonsPerYear, shortfallSeverity, wornBelowCondition } from './settlement-laws.ts';
import { isStanding, kindOf, shelterCapacity } from './settlement-economy.ts';
import { baselineYield, techTier } from './settlement-world.ts';

// settlement-v4 Stream A: physical needs and the codex digest. Read-side and pure: no model calls, no writes.
// Shortfalls are physical facts only (no suggestions); the digest is a compact, view-sized summary of the codex.

export type ShortfallKind = 'food' | 'shelter' | 'water' | 'materials' | 'wear' | 'sickness';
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

/** P1 / P2 modifiers from relieved shortfalls (Stream B applies them to the mortality and birth laws). */
export function demographyFor(world: World, householdId: string) {
  const house = world.households?.[householdId];
  const people = house ? house.members.filter(id => world.people?.[id]?.alive).length : 0;
  const crowded = people > shelterCapacity(world, householdId);
  const relieved = new Set(Object.values(world.places ?? {}).filter(place => isStanding(place) && owns(world, place.owners, householdId))
    .flatMap(place => kindOf(world, place)?.relieves ?? []).filter(item => (demographyModifiers.relievers as readonly string[]).includes(item)));
  const mortality = (crowded ? demographyModifiers.crowdedMortality : 1) * demographyModifiers.reliefMortality ** relieved.size;
  return { crowded, mortality: round2(mortality), relieved: [...relieved].sort() };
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

/** The full codex numbers the world needs to reuse or extend it (V2), and the terrain baseline its bounds are measured against. */
export function codexForWorld(world: World) {
  return {
    resources: Object.values(world.codexResources ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(item => ({ id: item.id, name: item.name, zones: item.zones, regrowth: item.regrowth, pool: item.pool ?? 0,
      wildPerWorker: item.wild ?? [], spoilage: item.spoilage })),
    kinds: Object.values(world.codexKinds ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(kind => ({ id: kind.id, name: kind.name, renderFamily: kind.renderFamily, version: kind.version, cost: kind.cost,
      seasons: kind.seasons, upkeep: kind.upkeep, wear: kind.wear, capacity: kind.capacity, holds: kind.holds, preserves: kind.preserves ?? 0, operators: kind.operators ?? 0, inputs: kind.inputs,
      outputs: kind.outputs, seasonal: kind.seasonal ?? null, relieves: kind.relieves, skills: kind.skills ?? [], vulnerability: kind.vulnerability,
      standing: Object.values(world.places ?? {}).filter(place => place.kind === kind.id && isStanding(place)).length })),
    baseline: { wildFoodPerWorker: round2(baselineYield(world)), tier: techTier(world), foodResource },
  };
}
