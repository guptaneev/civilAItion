import { terrainSpecSchema } from '../contracts/settlement.ts';
import type { FounderProfile, KindDraft, ResourceDraft, SettlementSetup, TerrainSpec, Zone } from '../contracts/settlement.ts';
import { foodPerPerson, foodResource, foundingSteadyState, foundingSurvival, foundingUpkeepCover, kindBounds, percentScale, seasonNames, seasonsPerYear, techniqueBounds, workerShare } from './settlement-laws.ts';
import { techniqueProblems } from './settlement-techniques.ts';

// Stream A (W8, E1, E2, E4, E5, E6, P3): terrains are data. A terrain names its zones (position, exposure, building
// slots), where each founding household starts, its land resources (which zones hold them, how much, how fast they
// regrow, how much one worker gathers, how fast they spoil), the founding camp as a codex kind, and the founders'
// starting stocks. Presets are hand-written data in the same shape a world-described terrain takes; nothing here
// decides what the residents build or how they organize.

export type TerrainPreset = TerrainSpec & { id: string };
const zone = (id: string, name: string, center: [number, number], exposure: number, slots: number, description: string) => ({ id, name, center, exposure, slots, description });
const resource = (id: string, name: string, zones: string[], regrowth: number, pool: number, wild: number[], spoilage: number, description: string): ResourceDraft =>
  ({ id, name, zones, regrowth, pool, wild, spoilage, description });
/** The founding camp: a codex kind like any other (P3): it shelters, wears and needs upkeep. */
const camp = (patch: Partial<KindDraft>): KindDraft => ({
  id: 'camp', name: 'Founding camp', renderFamily: 'dwelling', description: 'Rough shelters the founders raised on arrival.',
  cost: [], labor: 0, seasons: 1, upkeep: [{ resource: 'reeds', amount: 1 }], wear: .03, capacity: 5,
  holds: [], preserves: 0, operators: 0, inputs: [], outputs: [], seasonal: null, relieves: ['shelter'], skills: [],
  vulnerability: [{ hazard: 'storm', factor: 1.5 }, { hazard: 'fire', factor: 1.5 }, { hazard: 'flood', factor: 1 }], repair: .5, ...patch,
});

export const terrains: Record<string, TerrainPreset> = {
  'river-bend': {
    id: 'river-bend', name: 'River bend', description: 'A bend in a river: dry high ground, open clearing, rich but flood-prone meadow, timber grove.',
    homes: ['clearing', 'clearing', 'terrace', 'grove-edge'],
    zones: [
      zone('high-ground', 'High ground', [7, -12], 0, 4, 'Dry ground above the river bend.'),
      zone('clearing', 'Clearing', [0, 0], 1, 6, 'Level open ground at the centre of the bend.'),
      zone('terrace', 'Terrace', [-8, -9], 1, 3, 'A low step of firm ground below the ridge.'),
      zone('grove-edge', 'Grove edge', [16, -3], 1, 3, 'The edge of the timber grove.'),
      zone('river-meadow', 'River meadow', [-11, 7], 3, 4, 'Rich, flat soil that the river reaches in a flood.'),
      zone('riverbank', 'Riverbank', [12, 10], 3, 3, 'The landing and reed beds beside the water.'),
    ],
    resources: [
      resource('food', 'wild food', ['clearing', 'terrace', 'grove-edge', 'river-meadow', 'riverbank'], 6, 30, [1.8, 2.4, 2.6, .8], .1, 'Game, fish, greens and nuts.'),
      resource('timber', 'timber', ['grove-edge', 'terrace'], 2, 30, [1, 1, 1, .5], 0, 'Standing wood in the grove.'),
      resource('stone', 'stone', ['high-ground', 'terrace'], .5, 40, [.8, .8, .8, .4], 0, 'Loose stone on the ridge.'),
      resource('reeds', 'reeds', ['riverbank', 'river-meadow'], 3, 20, [1.2, 1.5, 1, 0], .05, 'Reed beds by the water.'),
      resource('clay', 'clay', ['riverbank'], .5, 40, [.8, .8, .8, 0], 0, 'Clay in the cut bank.'),
      resource('tools', 'tools', [], 0, 0, [0, 0, 0, 0], 0, 'Made, never found.'),
    ],
    camp: camp({}),
    startingStocks: [{ resource: 'food', amount: 8 }, { resource: 'timber', amount: 6 }, { resource: 'stone', amount: 2 }, { resource: 'reeds', amount: 3 },
      { resource: 'clay', amount: 2 }, { resource: 'tools', amount: 1 }],
  },
  'terraced-bank': {
    id: 'terraced-bank', name: 'Terraced bank', description: 'A steep bank cut into narrow terraces above a fast river; little flat land, good stone.',
    homes: ['lower-terrace', 'middle-terrace', 'middle-terrace', 'upper-terrace'],
    zones: [
      zone('upper-terrace', 'Upper terrace', [-4, -14], 0, 3, 'A narrow dry shelf under the cliff, with loose stone.'),
      zone('middle-terrace', 'Middle terrace', [2, -6], 1, 4, 'Two broad steps of thin soil with a spring at one end.'),
      zone('lower-terrace', 'Lower terrace', [6, 2], 1, 4, 'The widest terrace, deep soil, sheltered from wind.'),
      zone('quarry-face', 'Quarry face', [-14, -8], 0, 2, 'Bare rock that splits into good building stone.'),
      zone('river-flat', 'River flat', [10, 11], 3, 3, 'A strip of silt the river covers in spring.'),
      zone('ford', 'Ford', [-6, 12], 2, 2, 'A shallow crossing where traders could pass.'),
    ],
    resources: [
      resource('food', 'wild food', ['middle-terrace', 'lower-terrace', 'river-flat', 'ford'], 5, 25, [1.6, 2.1, 2.3, .7], .1, 'Fish, birds and hillside greens.'),
      resource('timber', 'timber', ['lower-terrace', 'ford'], 1, 15, [.8, .8, .8, .4], 0, 'Scrub and a few trees.'),
      resource('stone', 'stone', ['quarry-face', 'upper-terrace'], 2, 80, [1.2, 1.2, 1.2, .6], 0, 'Good building stone.'),
      resource('reeds', 'reeds', ['river-flat'], 2, 12, [1, 1.2, .8, 0], .05, 'Reeds on the silt.'),
      resource('clay', 'clay', ['river-flat', 'ford'], .5, 30, [.8, .8, .8, 0], 0, 'River clay.'),
      resource('tools', 'tools', [], 0, 0, [0, 0, 0, 0], 0, 'Made, never found.'),
    ],
    camp: camp({ upkeep: [{ resource: 'stone', amount: 1 }, { resource: 'timber', amount: 1 }], wear: .025 }),
    startingStocks: [{ resource: 'food', amount: 8 }, { resource: 'timber', amount: 5 }, { resource: 'stone', amount: 5 }, { resource: 'reeds', amount: 2 },
      { resource: 'clay', amount: 2 }, { resource: 'tools', amount: 1 }],
  },
  'open-plain': {
    id: 'open-plain', name: 'Open plain', description: 'Wide grassland by a slow stream; plenty of room, little timber, exposed to storms.',
    homes: ['north-rise', 'stream-side', 'stream-side', 'south-grass'],
    zones: [
      zone('north-rise', 'North rise', [0, -13], 0, 5, 'A gentle rise with a long view.'),
      zone('stream-side', 'Stream side', [-3, 2], 2, 6, 'Soft ground by the slow stream.'),
      zone('south-grass', 'South grass', [4, 12], 1, 6, 'Tall grass and deep soil.'),
      zone('copse', 'Copse', [14, -2], 1, 2, 'The only stand of trees for a day’s walk.'),
      zone('wetland', 'Wetland', [-14, 6], 3, 3, 'Reeds, clay and mosquitoes.'),
    ],
    resources: [
      resource('food', 'wild food', ['north-rise', 'stream-side', 'south-grass', 'wetland'], 7, 35, [1.8, 2.4, 2.6, .6], .1, 'Grazing game, fish and seed.'),
      resource('timber', 'timber', ['copse'], 1, 15, [.8, .8, .8, .4], 0, 'The lone copse.'),
      resource('stone', 'stone', ['north-rise'], .3, 15, [.5, .5, .5, .2], 0, 'Scattered field stone.'),
      resource('reeds', 'reeds', ['wetland', 'stream-side'], 3, 25, [1.2, 1.5, 1, 0], .05, 'Reed beds.'),
      resource('clay', 'clay', ['wetland'], 1, 40, [1, 1, 1, 0], 0, 'Wetland clay.'),
      resource('tools', 'tools', [], 0, 0, [0, 0, 0, 0], 0, 'Made, never found.'),
    ],
    camp: camp({ upkeep: [{ resource: 'reeds', amount: 2 }], wear: .035 }),
    startingStocks: [{ resource: 'food', amount: 8 }, { resource: 'timber', amount: 4 }, { resource: 'stone', amount: 1 }, { resource: 'reeds', amount: 4 },
      { resource: 'clay', amount: 3 }, { resource: 'tools', amount: 1 }],
  },
};
export const defaultTerrain = 'river-bend';
export function terrainOf(id: string | undefined): TerrainPreset {
  const preset = terrains[id ?? defaultTerrain];
  if (!preset) throw new Error('Unknown terrain ' + id + '.');
  return preset;
}
/** The terrain a run is founded on: a world-described spec recorded in the setup wins over a preset id. */
export function terrainForSetup(setup: Pick<SettlementSetup, 'terrain' | 'terrainSpec'>): TerrainSpec {
  if (setup.terrainSpec) {
    const problems = validateTerrain(setup.terrainSpec);
    if (problems.length) throw new Error('The recorded terrain is invalid: ' + problems.join(' '));
    return setup.terrainSpec;
  }
  return terrainOf(setup.terrain);
}
/** The zones of a terrain as state records. */
export const terrainZones = (spec: TerrainSpec): Zone[] => spec.zones.map(item => ({ ...item, center: [item.center[0], item.center[1]] as [number, number], claimedBy: [] }));

/** Checks a terrain spec (a world-described one in particular): homes, resource zones and the camp must fit together. */
export function validateTerrain(value: unknown): string[] {
  // A preset carries its id beside the spec; the spec itself has none.
  const { id: _id, ...spec } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const parsed = terrainSpecSchema.safeParse(spec);
  if (!parsed.success) return parsed.error.issues.map(issue => issue.path.join('.') + ': ' + issue.message);
  const terrain = parsed.data;
  const problems: string[] = [];
  const zones = new Set(terrain.zones.map(item => item.id));
  if (zones.size !== terrain.zones.length) problems.push('Zone ids repeat.');
  for (const home of terrain.homes) if (!zones.has(home)) problems.push('Home zone ' + home + ' is not a zone.');
  const ids = new Set<string>();
  for (const item of terrain.resources) {
    if (ids.has(item.id)) problems.push('Resource ' + item.id + ' repeats.');
    ids.add(item.id);
    for (const where of item.zones) if (!zones.has(where)) problems.push('Resource ' + item.id + ' names unknown zone ' + where + '.');
    if (!item.zones.length && item.regrowth > 0) problems.push('Resource ' + item.id + ' regrows but has no zones; only land resources regrow.');
  }
  if (!terrain.resources.some(item => item.id === foodResource && item.zones.length)) problems.push('A terrain needs a gatherable food resource.');
  for (const item of [...terrain.camp.upkeep, ...terrain.camp.cost, ...terrain.startingStocks]) if (!ids.has(item.resource)) problems.push('Unknown resource ' + item.resource + '.');
  // LAW E23: the founding camp is the founders' shelter, so it must relieve shelter.
  if (!terrain.camp.relieves.includes('shelter')) problems.push('The founding camp must relieve shelter.');
  if (terrain.camp.outputs.length) problems.push('The founding camp produces nothing.');
  problems.push(...upkeepProblems(terrain));
  // LAW T1 (wave 13): techniques written at the founding are checked against the terrain's resources at tier 0.
  if (terrain.techniques?.length) {
    const food = terrain.resources.find(item => item.id === foodResource);
    const baseline = food?.wild.length ? food.wild.reduce((sum, value) => sum + value, 0) / food.wild.length : 1;
    problems.push(...techniqueProblems(terrain.techniques, { land: new Map(terrain.resources.map(item => [item.id, item.zones.length > 0])), zones, techniques: new Set(), baseline, tier: 0, cap: techniqueBounds.founding }));
  }
  return problems;
}
/**
 * E23 (Law, wave 2): no founding condition may make routine upkeep a treadmill. Every resource the founding camp needs
 * for its yearly upkeep must be a land resource that regrows, and the camps' yearly upkeep together may take at most
 * 1 / `foundingUpkeepCover` of what it regrows in a year across its zones. A world that wants a scarce upkeep must say
 * so by choosing a different camp; the treadmill monitor (E22) catches what this check cannot see.
 */
export function upkeepProblems(terrain: Pick<TerrainSpec, 'camp' | 'resources' | 'homes'>) {
  const problems: string[] = [];
  for (const item of terrain.camp.upkeep) {
    const resource = terrain.resources.find(entry => entry.id === item.resource);
    if (!resource) continue;
    const regrown = resource.regrowth * resource.zones.length * seasonsPerYear;
    const needed = item.amount * terrain.homes.length;
    if (needed > 0 && needed * foundingUpkeepCover > regrown) problems.push('The founding camps need ' + needed + ' ' + item.resource + ' a year for upkeep, but it regrows only ' + regrown + ' a year (upkeep may take at most 1/' + foundingUpkeepCover + ').');
  }
  return problems;
}

/** The founding population: how many people eat and how many workers they make (E18 worker shares by age). */
export function foundingPopulation(founders: Pick<FounderProfile, 'age' | 'household'>[]) {
  const ages = founders.flatMap(founder => [founder.age, ...founder.household.members.map(member => member.age)]);
  return { people: ages.length, workers: ages.reduce((sum, age) => sum + workerShare(age), 0) };
}
/**
 * E26 (Law, wave 3): whether the founders can feed themselves on this land for a year under the day-0 labour default
 * (every worker gathers food): season by season from spring, the food zones regrow (up to what they hold), the workers
 * gather at that season's yield (no more than the pools hold), everyone eats, and what is left spoils. The year's
 * gathering must be at least `foundingSurvival.margin` times what is eaten, and the stock must never end a season below
 * zero. Aggregate over the land: the law says the place is survivable with effort, not who works where.
 */
export function survivalProblems(terrain: Pick<TerrainSpec, 'resources' | 'startingStocks' | 'homes'> & Partial<Pick<TerrainSpec, 'camp'>>, founders: Pick<FounderProfile, 'age' | 'household'>[], steady = false) {
  const food = terrain.resources.find(item => item.id === foodResource);
  if (!food || !food.zones.length || !founders.length) return [];
  const population = foundingPopulation(founders);
  const people = population.people;
  // LAW E39 (wave 13): the first year is fed with only `foodHands` of the workers on food.
  const workers = steady ? population.workers * foundingSteadyState.foodHands : population.workers;
  const most = food.pool * food.zones.length;
  let pool = most, stock = (terrain.startingStocks.find(item => item.resource === foodResource)?.amount ?? 0) * terrain.homes.length, gathered = 0;
  const short: number[] = [];
  for (let season = 0; season < seasonsPerYear; season++) {
    pool = Math.min(most, pool + food.regrowth * food.zones.length);
    const take = Math.min(pool, workers * (food.wild[season] ?? 0));
    pool -= take;
    gathered += take;
    stock += take - people * foodPerPerson;
    if (stock < 0) { short.push(season); stock = 0; }
    stock *= 1 - food.spoilage;
  }
  const eaten = people * foodPerPerson * seasonsPerYear;
  const problems: string[] = [];
  const round = (value: number) => Math.round(value * percentScale) / percentScale;
  if (gathered < eaten * foundingSurvival.margin) problems.push('The founders cannot feed themselves: ' + workers + ' workers gathering ' + food.id + ' all year get ' + round(gathered) + ', and ' + people + ' people eat ' + eaten + ' a year; the land must yield at least ' + foundingSurvival.margin + ' times that.');
  if (short.length) problems.push('The founders go hungry in ' + short.map(season => seasonNames[season]).join(' and ') + ' of their first year even with ' + (steady ? foundingSteadyState.foodHands * percentScale + '% of the workers' : 'every worker') + ' gathering ' + food.id + ' and the starting stocks.');
  if (steady) {
    // LAW E39 (wave 13): the food regrows enough to feed the founders for good, and the camp shelters the largest household.
    const regrows = food.regrowth * food.zones.length * seasonsPerYear;
    if (regrows < eaten * foundingSteadyState.regrowthMargin) problems.push('The food regrows ' + round(regrows) + ' a year across its zones, and ' + people + ' people eat ' + eaten + '; it must regrow at least ' + foundingSteadyState.regrowthMargin + ' times that.');
    const largest = Math.max(0, ...founders.map(founder => 1 + founder.household.members.length));
    if (terrain.camp && terrain.camp.capacity < largest) problems.push('The camp shelters ' + terrain.camp.capacity + ', and the largest founding household has ' + largest + ' people.');
  }
  return problems;
}

/**
 * Founding conditions written by the world for a preset (wave 2): the world gets the preset's description and its
 * layout (zones and homes) but none of its numbers, and writes the land resources, regrowth, the founding camp kind and
 * the starting stocks. The preset's own numbers are fallback data only (used, and counted as E23, when the world could
 * not found the run). Wave 3 (E26): the view says who arrives (how many people, how many workers, what they eat), and a
 * re-asked founding carries the reasons the first answer was refused.
 */
export function foundingView(preset: TerrainPreset, founders: Pick<FounderProfile, 'age' | 'household'>[] = [], refused: string[] = [], steady = false) {
  const population = foundingPopulation(founders);
  const largest = Math.max(0, ...founders.map(founder => 1 + founder.household.members.length));
  return { description: preset.description, name: preset.name, households: preset.homes.length,
    layout: { zones: preset.zones.map(item => ({ id: item.id, name: item.name, center: item.center, exposure: item.exposure, slots: item.slots, description: item.description })), homes: preset.homes },
    ...(founders.length ? { founders: { people: population.people, workers: population.workers, eachEatsPerSeason: foodPerPerson + ' ' + foodResource } } : {}),
    limits: { zones: 'exactly the zones of the layout (same ids, names, positions, exposure, slots)', homes: 'exactly the homes of the layout', resources: '1 to 10, one of them gatherable food with id "' + foodResource + '"',
      upkeep: 'the founding camps together may use at most 1/' + foundingUpkeepCover + ' of what an upkeep resource regrows in a year',
      survival: steady ? 'with ' + foundingSteadyState.foodHands * percentScale + '% of the founding workers gathering ' + foodResource + ' from spring on, the land must yield at least ' + foundingSurvival.margin + ' times what the founders eat in a year, with no season short after the starting stocks and spoilage; across its zones ' + foodResource + ' must regrow at least ' + foundingSteadyState.regrowthMargin + ' times what the founders eat in a year'
        : 'with every founding worker gathering ' + foodResource + ' from spring on, the land must yield at least ' + foundingSurvival.margin + ' times what the founders eat in a year, with no season short after the starting stocks and spoilage',
      // Wave 13 (profile v15): the camp's capacity, and the bounds of what the land's materials can become (techniques).
      ...(steady ? { camp: 'capacity at least ' + largest + ', the largest founding household',
        techniques: 'up to ' + techniqueBounds.founding + '; each has inputs per batch (resource ids of this land, or another technique\'s product), yields at most ' + techniqueBounds.yieldsPerInput + ' unit of product per unit of input, one worker makes at most ' + kindBounds.outputMultiple[0] + ' times the wild food one worker gathers in a season, and has 1 to 3 effects: yield factor above 1 up to ' + (1 + techniqueBounds.yieldGain) + ', spoilage factor from ' + techniqueBounds.spoilageFloor + ', wear factor from ' + techniqueBounds.wearFloor + ', health factor from ' + techniqueBounds.healthFloor + ' (each below 1), each using at least ' + techniqueBounds.minUse + ' of the product a season; feeds gives at most the land-resource input of a batch as food' } : {}) },
    ...(refused.length ? { refused } : {}) };
}
/** The world's founding answer for a preset, on the preset's layout. Returns the spec, or the problems that make it unusable (E23, E26). */
export function foundingFromWorld(preset: TerrainPreset, value: unknown, founders: Pick<FounderProfile, 'age' | 'household'>[] = [], steady = false): { spec: TerrainSpec | null; problems: string[] } {
  const { id: _id, ...layout } = preset;
  const { techniques, ...answer } = (value && typeof value === 'object' ? value : {}) as Partial<TerrainSpec>;
  // Wave 13: only runs from profile v15 (`steady`) record the techniques the world wrote; older runs never see them.
  const spec = { ...answer, ...(steady && techniques?.length ? { techniques } : {}), name: layout.name, description: layout.description, zones: layout.zones, homes: layout.homes } as TerrainSpec;
  const shape = validateTerrain(spec);
  const problems = shape.length ? shape : survivalProblems(spec, founders, steady);
  return problems.length ? { spec: null, problems } : { spec, problems };
}

/** The view a world-terrain call gets: the player's one-line description and the shape's limits (no examples). */
export function terrainView(description: string) {
  return { description: description.slice(0, 300), households: 4, limits: { zones: '3 to 8', resources: '1 to 10, one of them gatherable food with id "food"', homes: 'one zone id per founding household' } };
}
