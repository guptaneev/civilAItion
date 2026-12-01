import type { World } from '../contracts/index.ts';
import type { Household, KindDraft, Resource, ResourceAmount, Technique, TechniqueDraft, TechniqueEffect } from '../contracts/settlement.ts';
import { foodPerPerson, foodResource, kindBounds, percentScale, tolerance, techniqueBounds, techniqueNaming } from './settlement-laws.ts';

// Stream A (wave 13, profile v15): world-written techniques. At the founding, at an exploration and at a find, the world
// states what some of the land's materials can become here (inputs per batch, the made resource, what one worker makes,
// the render family of the place that makes it) and what holding that made resource changes physically. This module
// checks the numbers (T1) and computes, for the season engine and for the views, what a household's held product does:
// tools raise a yield (T2), stores of a made good slow spoilage (T3), treated places wear less (T4), remedies lower the
// yearly chance of death (T5), and a made food is eaten when food runs out (T6). The engine applies the numbers;
// it never says what anyone should make.

const round2 = (value: number) => Math.round(value * percentScale) / percentScale;
const sum = (items: ResourceAmount[]) => items.reduce((total, item) => total + item.amount, 0);
const mean = (values: number[] | null | undefined) => values?.length ? values.reduce((total, value) => total + value, 0) / values.length : 1;

/** What the checks need to know about the resources a technique may name: whether each is a land resource. */
export type TechniqueContext = { land: Map<string, boolean>; zones: Set<string>; techniques: Set<string>; baseline: number; tier: number; cap: number };

/** The context for a running world (an exploration or an event): its codex, zones, baseline and tier. */
export function techniqueContext(world: World, baseline: number, tier: number, cap: number): TechniqueContext {
  const land = new Map(Object.values(world.codexResources ?? {}).map(item => [item.id, item.zones.length > 0]));
  return { land, zones: new Set(Object.keys(world.settlement?.zones ?? {})), techniques: new Set(Object.keys(world.codexTechniques ?? {})), baseline, tier, cap };
}

/**
 * T1 (Law): the problems with a batch of world-written techniques, else []. Known resources, conservation (a batch
 * yields no more units than its inputs), a worker's output within the kind bound, and each effect within its bound.
 */
export function techniqueProblems(drafts: TechniqueDraft[], context: TechniqueContext): string[] {
  const problems: string[] = [];
  // LAW T1: at most the bound's techniques at once.
  if (drafts.length > context.cap) problems.push('At most ' + context.cap + ' techniques here; there are ' + drafts.length + '.');
  const land = new Map(context.land);
  const seen = new Set<string>();
  const known = (id: string | null) => !!id && land.has(id);
  for (const draft of drafts) {
    const name = 'Technique ' + draft.id;
    if (context.techniques.has(draft.id) || seen.has(draft.id)) problems.push(name + ' already exists; give a new id.');
    seen.add(draft.id);
    const product = draft.product.id;
    // LAW T1: the product is made, never found: not a land resource, and not the food people eat (a made food is `feeds`).
    if (land.get(product) === true) problems.push(name + ' makes ' + product + ', which is a land resource; a technique makes a made resource.');
    if (product === foodResource) problems.push(name + ' makes ' + foodResource + '; a made food has its own id and a feeds effect.');
    if (!draft.inputs.length) problems.push(name + ' has no inputs; a made resource needs inputs.');
    for (const item of draft.inputs) {
      if (!known(item.resource)) problems.push(name + ' names unknown input ' + item.resource + '.');
      if (item.resource === product) problems.push(name + ' uses its own product as an input.');
    }
    const units = sum(draft.inputs);
    // LAW T1: conservation: a batch yields at most `yieldsPerInput` units per unit of input.
    if (draft.yields <= 0) problems.push(name + ' yields nothing.');
    if (draft.yields > units * techniqueBounds.yieldsPerInput + tolerance) problems.push(name + ' yields ' + draft.yields + ' from ' + round2(units) + ' units of input; at most ' + round2(units * techniqueBounds.yieldsPerInput) + '.');
    const most = kindBounds.outputMultiple[context.tier] * context.baseline;
    if (draft.perWorker <= 0) problems.push(name + ': one worker makes nothing a season.');
    if (draft.perWorker > most + tolerance) problems.push(name + ': one worker makes ' + draft.perWorker + ' a season; at tier ' + context.tier + ' the most is ' + round2(most) + '.');
    land.set(product, false);
    if (!draft.effects.length) problems.push(name + ' changes nothing; state at least one effect.');
    for (const effect of draft.effects) problems.push(...effectProblems(name, draft, effect, land, context.zones));
  }
  return problems;
}
function effectProblems(name: string, draft: TechniqueDraft, effect: TechniqueEffect, land: Map<string, boolean>, zones: Set<string>): string[] {
  const problems: string[] = [];
  const label = name + ' ' + effect.kind + ' effect';
  // LAW T1: every lasting effect uses up some of the product each season.
  if (effect.kind !== 'feeds' && effect.use < techniqueBounds.minUse - tolerance) problems.push(label + ' uses ' + effect.use + ' a season; at least ' + techniqueBounds.minUse + '.');
  // LAW T1: each effect kind within its bound.
  switch (effect.kind) {
    case 'yield':
      if (!effect.resource || !land.has(effect.resource)) problems.push(label + ' names unknown resource ' + effect.resource + '.');
      if (effect.resource === draft.product.id) problems.push(label + ' raises the yield of its own product.');
      if (effect.zone && !zones.has(effect.zone)) problems.push(label + ' names unknown zone ' + effect.zone + '.');
      if (effect.factor <= 1 || effect.factor > 1 + techniqueBounds.yieldGain + tolerance) problems.push(label + ' factor ' + effect.factor + ' is outside above 1 to ' + (1 + techniqueBounds.yieldGain) + '.');
      break;
    case 'spoilage':
      if (!effect.resource || !land.has(effect.resource)) problems.push(label + ' names unknown resource ' + effect.resource + '.');
      if (effect.factor >= 1 || effect.factor < techniqueBounds.spoilageFloor - tolerance) problems.push(label + ' factor ' + effect.factor + ' is outside ' + techniqueBounds.spoilageFloor + ' to below 1.');
      break;
    case 'wear':
      if (effect.factor >= 1 || effect.factor < techniqueBounds.wearFloor - tolerance) problems.push(label + ' factor ' + effect.factor + ' is outside ' + techniqueBounds.wearFloor + ' to below 1.');
      break;
    case 'health':
      if (effect.factor >= 1 || effect.factor < techniqueBounds.healthFloor - tolerance) problems.push(label + ' factor ' + effect.factor + ' is outside ' + techniqueBounds.healthFloor + ' to below 1.');
      break;
    case 'feeds': {
      // LAW T1: a unit eaten gives at most the land-resource input that went into it.
      const landIn = draft.inputs.filter(item => land.get(item.resource) === true).reduce((total, item) => total + item.amount, 0);
      if (effect.factor <= 0 || effect.factor * draft.yields > landIn + tolerance) problems.push(label + ': ' + draft.yields + ' units feeding ' + effect.factor + ' each is more than the ' + round2(landIn) + ' units of land resources a batch takes.');
      break;
    }
  }
  return problems;
}

/** A validated draft as a codex technique, and its product as a made resource when the codex does not have it yet. */
export function techniqueRecords(draft: TechniqueDraft, createdBy: string, world?: World): { technique: Technique; resource: Resource | null } {
  const technique: Technique = { id: draft.id, name: draft.name, description: draft.description, unlocks: [], improves: { kinds: [], skills: [...draft.skills] }, createdBy, version: 1,
    product: draft.product.id, inputs: draft.inputs.map(item => ({ ...item })), yields: draft.yields, perWorker: draft.perWorker, madeAt: draft.madeAt, skills: [...draft.skills],
    effects: draft.effects.map(item => ({ ...item })) };
  const resource: Resource | null = world?.codexResources?.[draft.product.id] ? null : { id: draft.product.id, name: draft.product.name, description: draft.product.description, zones: [], regrowth: 0,
    spoilage: draft.product.spoilage, pool: 0, wild: [0, 0, 0, 0], createdBy, version: 1 };
  return { technique, resource };
}
/** Techniques with world-written numbers (wave 13 entries), by id. */
export const workedTechniques = (world: World) => Object.values(world.codexTechniques ?? {}).filter(item => item.product && item.effects?.length).sort((a, b) => a.id.localeCompare(b.id));
/** Techniques whose product is `resource`. */
export const techniquesMaking = (world: World, resource: string) => workedTechniques(world).filter(item => item.product === resource);

/**
 * T1 (Law): a kind that makes a technique's product is held to the technique's numbers: workers make it (at most
 * `perWorker` each a season, seasonal multipliers averaged) and a season's run takes the batch's inputs in proportion.
 */
export function kindTechniqueProblems(world: World, draft: KindDraft): string[] {
  const problems: string[] = [];
  for (const output of draft.outputs) for (const technique of techniquesMaking(world, output.resource)) {
    const made = output.amount * mean(draft.seasonal);
    const operators = draft.operators ?? 0;
    if (made > operators * technique.perWorker! + tolerance) problems.push('Kind ' + draft.id + ' makes ' + round2(made) + ' ' + output.resource + ' a season; by ' + technique.id + ' its ' + operators + ' workers make at most ' + round2(operators * technique.perWorker!) + '.');
    for (const input of technique.inputs ?? []) {
      const need = made * input.amount / technique.yields!;
      const given = draft.inputs.find(item => item.resource === input.resource)?.amount ?? 0;
      if (given + tolerance < need) problems.push('Kind ' + draft.id + ' makes ' + round2(made) + ' ' + output.resource + ' a season, which by ' + technique.id + ' takes ' + round2(need) + ' ' + input.resource + '; its inputs give ' + given + '.');
    }
  }
  return problems;
}

// ---------------------------------------------------------------- what held product does (T2 to T6)

/** One technique's draw on a household's product this season: what it needs, what the household holds, and the share covered. */
export type TechniqueUse = { technique: string; product: string; need: number; cover: number };
const cover = (held: number, need: number) => need > 0 ? Math.max(0, Math.min(1, held / need)) : 0;
/** What the household holds of a product, less what earlier uses this season already took. */
const heldOf = (house: Household, product: string, taken: Map<string, number>) => Math.max(0, (house.stocks[product] ?? 0) - (taken.get(product) ?? 0));
const take = (taken: Map<string, number>, product: string, amount: number) => taken.set(product, (taken.get(product) ?? 0) + amount);

/**
 * T2 (Law): the yield factor `hands` workers of a household get on `resource` this season from the product it holds:
 * each yield effect gives 1 + (factor - 1) x the share of its use (`use` per worker) the held product covers; effects on
 * the same resource multiply, together at most 1 + `stackGain`. `zone` null: the effects for every zone and the factor
 * by zone. `taken` carries what earlier uses this season already drew (shared order: techniques by id).
 */
export function yieldBoost(world: World, house: Household, resource: string, hands: number, taken = new Map<string, number>()) {
  const uses: TechniqueUse[] = [];
  const byZone = new Map<string | null, number>();
  if (hands <= 0) return { factor: (zone: string | null) => 1, uses };
  for (const technique of workedTechniques(world)) for (const effect of technique.effects!) {
    if (effect.kind !== 'yield' || effect.resource !== resource) continue;
    const need = hands * effect.use;
    const share = cover(heldOf(house, technique.product!, taken), need);
    if (share <= 0) { uses.push({ technique: technique.id, product: technique.product!, need, cover: 0 }); continue; }
    take(taken, technique.product!, need * share);
    uses.push({ technique: technique.id, product: technique.product!, need, cover: share });
    byZone.set(effect.zone, (byZone.get(effect.zone) ?? 1) * (1 + (effect.factor - 1) * share));
  }
  // LAW T2: effects on one resource multiply, together at most 1 + stackGain.
  const factor = (zone: string | null) => Math.min(1 + techniqueBounds.stackGain, (byZone.get(null) ?? 1) * (zone ? byZone.get(zone) ?? 1 : 1));
  return { factor, uses };
}
/** T3 (Law): the share of its spoilage a household's `resource` keeps this season (1: none prevented). */
export function spoilageFactor(world: World, house: Household, resource: string, taken = new Map<string, number>()) {
  const uses: TechniqueUse[] = [];
  let factor = 1;
  for (const technique of workedTechniques(world)) for (const effect of technique.effects!) {
    if (effect.kind !== 'spoilage' || effect.resource !== resource) continue;
    const share = cover(heldOf(house, technique.product!, taken), effect.use);
    take(taken, technique.product!, effect.use * share);
    uses.push({ technique: technique.id, product: technique.product!, need: effect.use, cover: share });
    factor *= 1 - (1 - effect.factor) * share;
  }
  // LAW T3: never below the floor in all.
  return { factor: Math.max(techniqueBounds.spoilageFloor, factor), uses };
}
/** T4 (Law) and T5 (Law): the household-wide wear or health factor this season from the product it holds (1: no change). */
export function householdFactor(world: World, house: Household, kind: 'wear' | 'health', taken = new Map<string, number>()) {
  const uses: TechniqueUse[] = [];
  let factor = 1;
  for (const technique of workedTechniques(world)) for (const effect of technique.effects!) {
    if (effect.kind !== kind) continue;
    const share = cover(heldOf(house, technique.product!, taken), effect.use);
    take(taken, technique.product!, effect.use * share);
    uses.push({ technique: technique.id, product: technique.product!, need: effect.use, cover: share });
    factor *= 1 - (1 - effect.factor) * share;
  }
  // LAW T4, T5: never below the floor in all.
  return { factor: Math.max(kind === 'wear' ? techniqueBounds.wearFloor : techniqueBounds.healthFloor, factor), uses };
}
/**
 * T5 (Law): the factor on a household's members' yearly chance of death: the health factor of the cover its held
 * product gave last season (recorded on the household), 1 when no technique has a health effect. Read by year-end.
 */
export function healthFactor(world: World, houseId: string) {
  const house = world.households?.[houseId];
  if (!house) return 1;
  let factor = 1;
  for (const technique of workedTechniques(world)) for (const effect of technique.effects!) {
    if (effect.kind !== 'health') continue;
    factor *= 1 - (1 - effect.factor) * (house.techniques?.[technique.id]?.cover ?? 0);
  }
  return Math.max(techniqueBounds.healthFloor, factor);
}
/** T6 (Law): made foods a household eats when its food runs out, in technique order: how much of each product, and the food it gives. */
export function madeFoods(world: World, house: Household, short: number) {
  const eaten: { technique: string; product: string; units: number; gives: number }[] = [];
  let left = short;
  for (const technique of workedTechniques(world)) for (const effect of technique.effects!) {
    if (effect.kind !== 'feeds' || left <= tolerance || effect.factor <= 0) continue;
    const held = Math.max(0, house.stocks[technique.product!] ?? 0) - eaten.filter(item => item.product === technique.product).reduce((total, item) => total + item.units, 0);
    const units = round2(Math.min(held, left / effect.factor));
    if (units <= 0) continue;
    eaten.push({ technique: technique.id, product: technique.product!, units, gives: round2(units * effect.factor) });
    left -= units * effect.factor;
  }
  return eaten;
}

// ---------------------------------------------------------------- what residents see (facts, no advice)

/**
 * V3 (Plumbing, wave 13): what is known to be possible on this land, as facts for a household: each technique's batch
 * (inputs and yield), what one worker makes, the render family of the place that makes it and the places standing that
 * make it, what the household holds of the product, and each effect as numbers (now, with the product, and what it uses),
 * with the share of last season's use the household's product covered.
 */
export function techniqueFacts(world: World, house: Household, rates: { gather: (resource: string) => number; spoilage: (resource: string) => number }) {
  // PLUMBING V3: the standing places (in use or damaged) are the ones that make anything.
  const places = Object.values(world.places ?? {}).filter(place => (place.status === 'in_use' || place.status === 'damaged') && place.kind);
  return workedTechniques(world).map(technique => ({
    id: technique.id, name: technique.name, description: technique.description ?? '',
    makes: technique.product!, batch: { takes: technique.inputs ?? [], yields: technique.yields ?? 0 }, oneWorkerMakesPerSeason: technique.perWorker ?? 0,
    madeAt: technique.madeAt ?? null, skills: technique.skills ?? [],
    placesMakingIt: places.filter(place => world.codexKinds?.[place.kind!]?.outputs.some(item => item.resource === technique.product)).map(place => place.id),
    youHold: round2(house.stocks[technique.product!] ?? 0),
    coveredLastSeason: round2(house.techniques?.[technique.id]?.cover ?? 0),
    effects: technique.effects!.map(effect => effectFact(world, effect, rates)),
  }));
}
function effectFact(world: World, effect: TechniqueEffect, rates: { gather: (resource: string) => number; spoilage: (resource: string) => number }) {
  // PLUMBING V3: each effect kind as its own numbers.
  switch (effect.kind) {
    case 'yield': { const now = rates.gather(effect.resource ?? ''); return { kind: effect.kind, resource: effect.resource, zone: effect.zone, perWorkerNow: round2(now), perWorkerWithIt: round2(now * effect.factor), usesPerWorkerPerSeason: effect.use }; }
    case 'spoilage': { const now = rates.spoilage(effect.resource ?? ''); return { kind: effect.kind, resource: effect.resource, spoilsPerSeasonNow: round2(now), spoilsPerSeasonWithIt: round2(now * effect.factor), usesPerSeason: effect.use }; }
    case 'wear': return { kind: effect.kind, wearOfPlacesYouRunTimes: effect.factor, usesPerSeason: effect.use };
    case 'health': return { kind: effect.kind, yearlyChanceOfDeathTimes: effect.factor, usesPerSeason: effect.use };
    case 'feeds': return { kind: effect.kind, foodPerUnitWhenFoodRunsOut: effect.factor, eachPersonEatsPerSeason: foodPerPerson };
  }
}
/** For the world's views: every technique with its numbers. */
export const techniquesForWorld = (world: World) => workedTechniques(world).map(technique => ({ id: technique.id, name: technique.name, product: technique.product, inputs: technique.inputs, yields: technique.yields,
  perWorker: technique.perWorker, madeAt: technique.madeAt, skills: technique.skills, effects: technique.effects }));

// ---------------------------------------------------------------- a request that names a technique (T8, wave 14)

/** Words of a text, lowercased, with a plural `s` folded (pots, pot), as T8 compares a request with a technique. */
// LAW T8: words compared with a plural s folded.
const foldedWords = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean).map(word => word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
/**
 * T8 (Law, wave 14, profile v16): the techniques a build or repurposing request names: the request's words contain, as a
 * whole phrase, the technique's id or name, or its product's id or name (plural folded; a one-word phrase needs at least
 * `techniqueNaming.wordMin` letters). The ruling view carries them, and a ruled kind for the request makes one of their products.
 */
export function namedTechniques(world: World, object: string) {
  // LAW T8: whole phrases, padded with spaces.
  const text = ' ' + foldedWords(object).join(' ') + ' ';
  return workedTechniques(world).filter(technique => {
    const product = world.codexResources?.[technique.product!];
    // LAW T8: the technique's id and name and its product's id and name; a one-word phrase needs enough letters.
    const phrases = [technique.id.replace(/[-_]+/g, ' '), technique.name, technique.product!.replace(/[-_]+/g, ' '), product?.name ?? ''].map(item => foldedWords(item).join(' '))
      .filter(phrase => phrase.includes(' ') || phrase.length >= techniqueNaming.wordMin);
    // LAW T8: a phrase named whole.
    return phrases.some(phrase => text.includes(' ' + phrase + ' '));
  });
}
/** T8: the problem with a ruling for a request that names techniques, when the kind it rules makes none of their products, else null. */
export function namedTechniqueProblem(named: Technique[], kind: { id: string; outputs: ResourceAmount[] } | undefined) {
  if (!named.length || !kind) return null;
  const products = named.map(item => item.product!);
  return kind.outputs.some(item => products.includes(item.resource)) ? null
    : 'The action names ' + named.map(item => item.id + ' (makes ' + item.product + ')').join(', ') + '; the kind ruled for it, ' + kind.id + ', makes none of ' + products.join(', ') + '.';
}
