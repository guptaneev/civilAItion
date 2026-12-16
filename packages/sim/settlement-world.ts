import type { World } from '../contracts/index.ts';
import { forbiddenEffectWords, physicalEffectKinds, physicalVerbs } from '../contracts/settlement.ts';
import type { ActionTerms, Archetype, Effect, KindDraft, KindEntry, Person, Place, ResourceDraft, Verb, WorldRuling } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import { kindTechniqueProblems, namedTechniqueProblem, namedTechniques, techniqueContext, techniqueProblems } from './settlement-techniques.ts';
import {
  damageChance, eventBudget, eventsPerTurn, foodResource, foodShortfall, kindBounds, namesSocialThing, objectTextCap, percentScale, repairConditionPenalty,
  skillBonusCap, skillBonusPerLevel, skillNameCap, techSkillLevel, techTierOf, tolerance, wave3ProfileVersion, wave4ProfileVersion, wave5ProfileVersion, wave6ProfileVersion, wave7ProfileVersion, wave8ProfileVersion, wave9ProfileVersion, wave10ProfileVersion, wave11ProfileVersion, wave12ProfileVersion, wave13ProfileVersion, wave14ProfileVersion, wave15ProfileVersion, wave16ProfileVersion, wave17ProfileVersion, repairNeededBelow, wornBelowCondition, techniqueBounds,
} from './settlement-laws.ts';

// Stream A: the engine's side of the world contract. The world agent decides physics, cost, timing and luck, once per
// new kind of thing; this module validates what it writes (physical effects only, conservation, bounds relative to the
// terrain's wild yield at the current tier), keys the ruling cache by codex kind and object text, adjusts odds locally
// for each build and rolls.

// ---------------------------------------------------------------- object text and the ruling cache (E14, E15)

/** PLUMBING E15: object text compared for the cache: lower case, single spaces, no punctuation, no leading article. Decides identity only, never an outcome. */
export function normalizeObject(object: string) {
  return object.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(a|an|the) /, '').slice(0, objectTextCap) || 'thing';
}
/** Kept for existing callers (the study runner groups actions by it): the normalized object text, no keyword classes. */
export const objectClass = normalizeObject;
/** Verbs whose rulings are cached per kind. Explore, trade and other one-off stock effects are never cached (E15). */
export const cachedVerbs: readonly Verb[] = ['build', 'repurpose', 'repair', 'teach'];
/** P9: the skill a teach action names (its object), in the form skills are stored. */
export const skillOf = (object: string) => object.trim().toLowerCase().replace(/^(how to|the)\s+/, '').slice(0, skillNameCap);
/**
 * Cache key (E15, M4 wave 2). The cache keeps a kind's ruling for builds of the same kind on the same kind of site: the
 * key carries the site's exposure class and the tech tier, because the world's odds and seasons depend on both. A
 * build on a differently exposed site, or after the tier changes, is re-ruled (the world may name the same kind, whose
 * physical numbers then come from the codex). Skills and a repaired place's condition are applied locally per build.
 * Builds and repurposings: the verb, the normalized object text, exposure and tier. Repairs: the kind of the place
 * repaired, its exposure and the tier. Teaching: the skill. One-off verbs: unique to the season, asked fresh every time.
 */
export function rulingKey(world: World, terms: ActionTerms) {
  const place = terms.place ? world.places?.[terms.place] : undefined;
  const zone = terms.zone ? world.settlement?.zones[terms.zone] : place ? world.settlement?.zones[place.zone] : undefined;
  const site = '|' + (zone ? exposureClass(zone.exposure) : place ? exposureClass(place.exposure) : 'any') + '|t' + techTier(world);
  // A repair's cost is the ruling's, so its key carries the kind's version: after a world correction it is re-ruled.
  const kind = place?.kind ? world.codexKinds?.[place.kind] : undefined;
  if (terms.verb === 'repair') return 'repair|' + (kind ? kind.id + '@' + kind.version : place?.kind ?? place?.archetype ?? normalizeObject(terms.object)) + site;
  // P9: teaching is ruled once per skill (how long it takes, what level a learner reaches).
  if (terms.verb === 'teach') return 'teach|' + skillOf(terms.object);
  if (cachedVerbs.includes(terms.verb)) return terms.verb + '|' + normalizeObject(terms.object) + site;
  return 'once|' + terms.verb + '|' + world.minute + '|' + normalizeObject(terms.object);
}
export const isCachedKey = (key: string) => !key.startsWith('once|');
/** The render family a planned site shows before its ruling: its kind's family when the text is already in the cache, else null. */
export function guessArchetype(object: string, world?: World): Archetype | null {
  const prefix = 'build|' + normalizeObject(object) + '|';
  const kind = Object.values(world?.rulingTemplates ?? {}).filter(item => item.key.startsWith(prefix) && item.kind).sort((a, b) => a.key.localeCompare(b.key))[0]?.kind;
  return kind ? world!.codexKinds?.[kind]?.renderFamily ?? null : null;
}
export const exposureClass = (exposure: number) => exposure <= 0 ? 'sheltered' : exposure === 1 ? 'mild' : 'exposed';
export const needsRuling = (terms: ActionTerms) => physicalVerbs.includes(terms.verb);

// ---------------------------------------------------------------- tier and baseline (E16)

const standing = (place: Place) => place.status === 'in_use' || place.status === 'damaged';
/** E16 (Law): tier from variety reached (distinct render families standing, distinct skills at the law level among the living), never from building count. */
export function techTier(world: World) {
  const families = new Set(Object.values(world.places ?? {}).filter(standing).map(place => (place.kind && world.codexKinds?.[place.kind]?.renderFamily) || place.archetype));
  const skills = new Set(Object.values(world.people ?? {}).filter(person => person.alive).flatMap(person => Object.entries(person.skills).filter(([, skill]) => skill.level >= techSkillLevel).map(([name]) => name)));
  return techTierOf(families.size, skills.size);
}
/** The terrain baseline: wild food one worker gathers in a season, averaged over the year (from the codex). */
export function baselineYield(world: World) {
  const wild = world.codexResources?.[foodResource]?.wild ?? [];
  return wild.length ? wild.reduce((sum, value) => sum + value, 0) / wild.length : 1;
}

// ---------------------------------------------------------------- validation

/** Wave 4 (E29): runs recorded from profile v6 on get the wave-4 ruling rules and the repair-ready problem wording. */
export const wave4Rulings = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave4ProfileVersion;
/** Wave 5 (E30): runs recorded from profile v7 on keep projects, places and their histories in agreement. */
export const wave5Consistency = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave5ProfileVersion;
/** E32 (Plumbing): runs on profile v8 and later show stall, labour and population facts and count folded builds as stalled (`wave6ProfileVersion`). */
export const wave6Facts = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave6ProfileVersion;
/** A16, E34 to E36, P10 to P12 (Plumbing): runs on profile v9 and later use the wave-7 rules (`wave7ProfileVersion`). */
export const wave7 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave7ProfileVersion;
/** E37 (Plumbing): runs on profile v10 and later have agreed work draw hands (`wave8ProfileVersion`). */
export const wave8 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave8ProfileVersion;
/** W7, P13 to P15, A17, A18 (Plumbing): runs on profile v11 and later use the wave-9 rules (`wave9ProfileVersion`). */
export const wave9 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave9ProfileVersion;
/** Wave 10 (Plumbing): runs on profile v12 and later use the wave-10 rules (`wave10ProfileVersion`). */
export const wave10 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave10ProfileVersion;
/** Wave 11 (Plumbing): runs on profile v13 and later use the wave-11 rules (`wave11ProfileVersion`): E31 looks ahead to the lean seasons. */
export const wave11 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave11ProfileVersion;
/** Wave 12 (Plumbing): runs on profile v14 and later use the wave-12 rules (`wave12ProfileVersion`): rules shown as data, E38, P5's last resort. */
export const wave12 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave12ProfileVersion;
/** Wave 13 (Plumbing): runs on profile v15 and later use the wave-13 rules (`wave13ProfileVersion`): techniques, repair and hunger facts, joint undertakings. */
export const wave13 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave13ProfileVersion;
/** Wave 14 (Plumbing): runs on profile v16 and later use the wave-14 rules (`wave14ProfileVersion`): routine keeping (E43, E44), repairs only of damaged places (E34), kinds that make something (E45), named techniques (T8). */
export const wave14 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave14ProfileVersion;
/** Wave 15 (Plumbing): runs on profile v17 and later use the wave-15 people rules (`wave15ProfileVersion`): P2/P11 crowding past the P5 margin, P16 room before leaving, P17 partners kept together, P10's shorter wait. */
export const wave15 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave15ProfileVersion;
/** Wave 16 (Plumbing): runs on profile v18 and later clean model-supplied ids at the source (`wave16ProfileVersion`): A19 ids that do not resolve are left out with a fact, A20 agreed terms are carried out with the people still here. */
export const wave16 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave16ProfileVersion;
/** Wave 17 (Plumbing): runs on profile v19 and later use the wave-17 rules (`wave17ProfileVersion`): open matters with a review (G13), rules named by id (A21), reviews inside the allowance (G12), views that fit (V8). */
export const wave17 = (world: World) => Number(world.settlement?.profile?.version ?? 0) >= wave17ProfileVersion;
/** P14: whether a person's skill `name` is one a kind names (names match when one contains the other, as A10's `bestSkill` reads them). */
export const skillNamed = (name: string, skills: string[]) => skills.some(skill => { const a = name.toLowerCase(), b = skill.toLowerCase(); return a === b || a.includes(b) || b.includes(a); });
/**
 * E34 (Plumbing, profile v9): a repair needs wear to mend and one repair at a time: the problem with a repair of `place`
 * (its condition is at or above `repairNeededBelow`, or a repair of it is already under way), else null. A ruin is never
 * "sound" (E30 decides whether it may be repaired).
 */
export function repairProblem(world: World, placeId: string) {
  if (!wave7(world)) return null;
  const place = world.places?.[placeId];
  if (!place) return null;
  // PLUMBING E34 (wave 14, profile v16): keeping a standing place that is not damaged is routine upkeep (E43, E44), not a
  // repair: a repair is taken up for a place marked damaged (an event, or keeping lapsed until it fell below the damaged line) or a ruin.
  if (wave14(world) && place.status === 'in_use' && place.condition >= wornBelowCondition)
    return place.name + ' (' + place.id + ') is at ' + Math.round(place.condition * percentScale) + '% condition, above the damaged line (' + Math.round(wornBelowCondition * percentScale) + '%); its keeping is routine upkeep, below the five-year test of an initiative.';
  // PLUMBING E34: a standing place in good condition has nothing to repair yet.
  if (place.status !== 'abandoned' && place.condition >= repairNeededBelow) return place.name + ' (' + place.id + ') stands at ' + Math.round(place.condition * 100) + '% condition; there is nothing to repair yet'
    + (wave12(world) ? ' (condition under which a repair opens: ' + Math.round(repairNeededBelow * percentScale) + '%).' : '.');
  // PLUMBING E34: an open repair (awaiting its ruling, building or stalled) of the same place is the one repair under way.
  const open = Object.values(world.settlementProjects ?? {}).find(project => project.verb === 'repair' && project.place === placeId && ['awaiting_ruling', 'building', 'stalled'].includes(project.status));
  return open ? 'A repair of ' + place.name + ' (' + place.id + ') is already under way (' + open.id + ', ' + open.status.replace('_', ' ') + ').' : null;
}
/** Wave 4: a problem line with the exact fix the validator accepts, for runs from profile v6 (older runs keep the old line). */
const hinted = (world: World, text: string, hint: string) => wave4Rulings(world) ? text.slice(0, -1) + '; ' + hint : text;
const knownResource = (world: World, extra: ResourceDraft[], id: string) => !!world.codexResources?.[id] || extra.some(item => item.id === id);
const landResource = (world: World, extra: ResourceDraft[], id: string) => (world.codexResources?.[id]?.zones.length ?? extra.find(item => item.id === id)?.zones.length ?? 0) > 0;
const total = (items: { amount: number }[]) => items.reduce((sum, item) => sum + item.amount, 0);
const round2 = (value: number) => Math.round(value * percentScale) / percentScale;
const mean = (values: number[] | null | undefined) => values?.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 1;

/** Made resources a ruling adds: only the terrain has land resources, and only land resources regrow. */
export function validateResources(world: World, drafts: ResourceDraft[]) {
  const problems: string[] = [];
  for (const item of drafts) {
    if (world.codexResources?.[item.id]) problems.push('Resource ' + item.id + ' already exists; name it, do not redefine it.');
    if (item.zones.length || item.regrowth > 0 || item.pool > 0 || item.wild.some(value => value > 0)) problems.push('Resource ' + item.id + ' would be found or regrow; a ruling may add only made resources.');
  }
  return problems;
}
/**
 * A world-written kind (section 3b.1): known resources, conservation (outputs need inputs or tending; a made
 * resource needs inputs; only land resources come from tending alone), and bounds relative to the terrain baseline
 * at the current tier.
 */
export function validateKind(world: World, draft: KindDraft, extra: ResourceDraft[] = []): string[] {
  const problems: string[] = [];
  const tier = techTier(world);
  for (const item of [...draft.cost, ...draft.upkeep, ...draft.inputs, ...draft.outputs]) if (!knownResource(world, extra, item.resource)) problems.push('Kind ' + draft.id + ' names unknown resource ' + item.resource + '.');
  for (const id of draft.holds) if (!knownResource(world, extra, id)) problems.push(hinted(world, 'Kind ' + draft.id + ' holds unknown resource ' + id + '.',
    'holds names codex resource ids only; people it shelters are its capacity, with relieves including shelter.'));
  if (draft.outputs.length && !draft.inputs.length && draft.operators === 0) problems.push('Kind ' + draft.id + ' makes something from nothing: outputs need inputs or workers.');
  // LAW E45 (wave 14, profile v16): a kind that takes inputs each season or needs workers makes something (what it costs to build is its cost).
  if (wave14(world) && !draft.outputs.length && draft.inputs.length) problems.push(hinted(world, 'Kind ' + draft.id + ' takes inputs each season and makes nothing.', 'a kind that takes inputs has outputs; what building it takes is its cost, and inputs is empty for a kind that makes nothing.'));
  if (wave14(world) && !draft.outputs.length && draft.operators > 0) problems.push(hinted(world, 'Kind ' + draft.id + ' needs workers and makes nothing.', 'a kind with workers has outputs; operators is 0 for a kind that makes nothing.'));
  const made = draft.outputs.filter(item => !landResource(world, extra, item.resource));
  if (made.length && !draft.inputs.length) problems.push('Kind ' + draft.id + ' makes ' + made.map(item => item.resource).join(', ') + ' with no inputs; only land resources come from work alone.');
  const perSeason = total(draft.outputs) * mean(draft.seasonal);
  const bound = total(draft.inputs) + draft.operators * kindBounds.outputMultiple[tier] * baselineYield(world);
  if (perSeason > bound + tolerance) problems.push('Kind ' + draft.id + ' would produce ' + round2(perSeason) + ' a season; at tier ' + tier + ' the most is ' + round2(bound) + ' (its inputs plus ' + kindBounds.outputMultiple[tier] + 'x the wild yield per worker).');
  if (draft.capacity > kindBounds.capacityCap[tier]) problems.push('Kind ' + draft.id + ' capacity ' + draft.capacity + ' is over the tier ' + tier + ' cap of ' + kindBounds.capacityCap[tier] + '.');
  if (draft.operators > kindBounds.maxOperators) problems.push('Kind ' + draft.id + ' needs too many workers.');
  if (draft.relieves.includes('shelter') && draft.capacity <= 0) problems.push(hinted(world, 'Kind ' + draft.id + ' relieves shelter but shelters no one.',
    'set capacity to the people it shelters, or drop shelter from relieves.'));
  if (draft.relieves.includes(foodShortfall) && !draft.outputs.some(item => item.resource === foodResource) && !draft.holds.includes(foodResource)) problems.push('Kind ' + draft.id + ' relieves food but neither makes nor holds it.');
  if (draft.preserves > 0 && !draft.holds.length) problems.push('Kind ' + draft.id + ' preserves but holds nothing.');
  // LAW T1 (wave 13, profile v15): a kind that makes a technique's product keeps to the technique's numbers.
  if (wave13(world)) problems.push(...kindTechniqueProblems(world, draft));
  return problems;
}
/** The kind a ruling names: an existing kind id, a new entry, or (rules recorded before the kind fields) its objectClass when that is a known kind. */
export function rulingKind(world: World, ruling: WorldRuling): { id: string; draft: KindDraft | null } | null {
  if (ruling.newKind) return { id: ruling.newKind.id, draft: world.codexKinds?.[ruling.newKind.id] ? null : ruling.newKind };
  if (ruling.kind && world.codexKinds?.[ruling.kind]) return { id: ruling.kind, draft: null };
  const legacy = normalizeObject(ruling.objectClass).replace(/ /g, '-');
  return world.codexKinds?.[legacy] ? { id: legacy, draft: null } : null;
}
/**
 * Physical-effects validator. A ruling may change stocks, places, condition, capacity, durations and risks. It may not
 * change an agreement, a role or a rule, or target a person. A feasible build or repurposing must name a kind (existing
 * or new, validated); a one-off stock effect is bounded by the baseline. `context` is optional for callers that only
 * check the effects.
 */
export function validateRuling(world: World, ruling: WorldRuling, context: { verb?: Verb; people?: number; trade?: { wants: string[]; offers: string[]; prices?: { want: string; offer: string; per: number }[] }; household?: string; object?: string } = {}): string[] {
  const problems: string[] = [];
  const wave4 = wave4Rulings(world);
  const effectKinds = physicalEffectKinds.join(', ');
  const sum = ruling.odds.success + ruling.odds.partial + ruling.odds.failure;
  if (Math.abs(sum - percentScale) > 1) problems.push('Odds must sum to ' + percentScale + ', not ' + sum + '.');
  const people = new Set(Object.keys(world.people ?? {})), households = new Set(Object.keys(world.households ?? {}));
  const extra = ruling.newResources ?? [];
  problems.push(...validateResources(world, extra));
  for (const effect of ruling.effects) {
    const words = [effect.kind, effect.target ?? '', effect.stock ?? ''].join(' ').toLowerCase();
    const social = forbiddenEffectWords.find(word => namesSocialThing(words, word));
    if (social) problems.push('Effect "' + effect.kind + '" would change ' + (['role', 'seat', 'heir', 'succession'].includes(social) ? 'a role' : ['rule', 'access', 'law', 'custom', 'owner', 'ownership'].includes(social) ? 'a rule' : 'an agreement') + ' (' + social + '); rulings are limited to physical effects.');
    else if (!(physicalEffectKinds as readonly string[]).includes(effect.kind)) problems.push(hinted(world, 'Effect kind "' + effect.kind + '" is not a physical effect.',
      'an effect kind is one of ' + effectKinds + '; what a place makes or shelters belongs in its kind.'));
    // P9: a teaching ruling's `skill` effect names the learner it reaches; every other effect acts on places and stocks.
    // Wave 3: runs recorded before profile v5 (`wave3ProfileVersion`) refused it, and replay keeps that.
    const teachingSkill = context.verb === 'teach' && effect.kind === 'skill' && Number(world.settlement?.profile?.version ?? 0) >= wave3ProfileVersion;
    // E29 (wave 4): a stock effect delivers goods to the sponsor's household, and may name it (stock always goes there).
    const sponsorStock = wave4 && effect.kind === 'stock' && !!context.household && effect.target === context.household;
    const fix = context.household ? 'a stock effect may name the sponsor\'s household ' + context.household + ' (or null); every other effect targets null, "self" or a place id.'
      : 'set target to null, "self" or a place id.';
    if (!teachingSkill && !sponsorStock && effect.target && (people.has(effect.target) || households.has(effect.target))) problems.push(hinted(world, 'Effect "' + effect.kind + '" targets a person or household; rulings act on places and stocks.', fix));
    if (effect.target && effect.target !== 'self' && !people.has(effect.target) && !households.has(effect.target) && !world.places?.[effect.target]) problems.push(hinted(world, 'Effect "' + effect.kind + '" targets an unknown place.',
      effect.target + ' is not a place id; ' + fix));
    if (['yield', 'storage', 'stock'].includes(effect.kind) && !knownResource(world, extra, effect.stock ?? '')) problems.push(hinted(world, 'Effect "' + effect.kind + '" names an unknown stock.',
      'stock names a codex resource id.'));
  }
  for (const item of ruling.cost.stocks) if (!knownResource(world, extra, item.stock)) problems.push(hinted(world, 'The cost names unknown resource ' + item.stock + '.',
    'a cost names codex resource ids; work goes in cost.labor.'));
  if (ruling.newKind) problems.push(...validateKind(world, ruling.newKind, extra));
  if (ruling.feasible && context.verb && (context.verb === 'build' || context.verb === 'repurpose') && !rulingKind(world, ruling)) problems.push('A build must name an existing kind or describe a new one.');
  // LAW T8 (wave 14, profile v16): a build or repurposing whose request names a technique is ruled a kind that makes its product.
  if (wave14(world) && ruling.feasible && context.object && (context.verb === 'build' || context.verb === 'repurpose')) {
    const ruled = rulingKind(world, ruling);
    const named = namedTechniqueProblem(namedTechniques(world, context.object), ruled ? ruled.draft ?? world.codexKinds?.[ruled.id] : undefined);
    if (named) problems.push(named);
  }
  // E12 (Law check; the outsiders' wants and offers are the world's): a trade with outsiders can only bring what they offer and give up what they want.
  if (context.trade) for (const effect of ruling.effects.filter(item => item.kind === 'stock' && item.stock)) {
    const amount = effectAmount(effect);
    if (amount > 0 && !context.trade.offers.includes(effect.stock!)) problems.push('The outsiders do not offer ' + effect.stock + '.');
    if (amount < 0 && !context.trade.wants.includes(effect.stock!)) problems.push('The outsiders do not want ' + effect.stock + '.');
  }
  // LAW T7 (wave 13, profile v15): where the outsiders state a price for what they offer, a trade brings no more of it than the price gives for what is given up.
  if (context.trade?.prices?.length && wave13(world)) {
    const given = (id: string) => -ruling.effects.filter(item => item.kind === 'stock' && item.stock === id && effectAmount(item) < 0).reduce((total, item) => total + effectAmount(item), 0);
    for (const offer of [...new Set(context.trade.prices.map(item => item.offer))].sort()) {
      const gained = ruling.effects.filter(item => item.kind === 'stock' && item.stock === offer && effectAmount(item) > 0).reduce((total, item) => total + effectAmount(item), 0);
      const most = context.trade.prices.filter(item => item.offer === offer).reduce((total, item) => total + item.per * given(item.want), 0);
      if (gained > most + tolerance) problems.push('The outsiders give ' + round2(most) + ' ' + offer + ' for what this trade gives up; it brings ' + round2(gained) + '.');
    }
  }
  // LAW T1 (wave 13, profile v15): what an exploration makes known is checked like any technique.
  if (wave13(world) && context.verb === 'explore' && ruling.feasible && ruling.newTechniques?.length)
    problems.push(...techniqueProblems(ruling.newTechniques, techniqueContext(world, baselineYield(world), techTier(world), techniqueBounds.perFind)));
  if (context.verb && !cachedVerbs.includes(context.verb)) {
    const gain = ruling.effects.filter(effect => effect.kind === 'stock' && (effect.amount ?? 0) > 0).reduce((sum, effect) => sum + (effect.amount ?? 0), 0);
    const cap = kindBounds.stockEffectMultiple[techTier(world)] * baselineYield(world) * Math.max(1, context.people ?? 1);
    if (gain > cap + tolerance) problems.push('The one-off gain of ' + gain + ' is over the bound of ' + round2(cap) + ' for ' + (context.people ?? 1) + ' people at this tier.');
  }
  return problems;
}
/** A validated draft as a codex entry. */
export function kindFromDraft(draft: KindDraft, createdBy: string, version = 1): KindEntry {
  return { id: draft.id, name: draft.name, renderFamily: draft.renderFamily, description: draft.description, cost: draft.cost.map(item => ({ ...item })), labor: draft.labor,
    seasons: draft.seasons, upkeep: draft.upkeep.map(item => ({ ...item })), wear: draft.wear, capacity: draft.capacity, holds: [...draft.holds], preserves: draft.preserves,
    operators: draft.operators, inputs: draft.inputs.map(item => ({ ...item })), outputs: draft.outputs.map(item => ({ ...item })), seasonal: draft.seasonal ? [...draft.seasonal] : null,
    relieves: [...draft.relieves], skills: [...draft.skills], vulnerability: Object.fromEntries(draft.vulnerability.map(item => [item.hazard.toLowerCase(), item.factor])),
    repair: draft.repair, createdBy, version };
}

// ---------------------------------------------------------------- odds and rolls

/** A10: the skills the kind names count (the world says which); the bonus size is a law. */
export function skillBonus(people: Person[], skills: string[]) {
  return Math.min(skillBonusCap, (bestSkill(people, skills) - 1) * skillBonusPerLevel);
}
/** The best level (at least 1) among `people` of any skill a kind names (A10, E26: names match when one contains the other). */
export function bestSkill(people: Person[], skills: string[]) {
  const wanted = skills.map(item => item.toLowerCase());
  return Math.max(1, ...people.flatMap(person => Object.entries(person.skills).filter(([name]) => wanted.some(skill => name.toLowerCase() === skill || name.toLowerCase().includes(skill) || skill.includes(name.toLowerCase()))).map(([, skill]) => skill.level)));
}
/**
 * Local adjustment of a ruling or cached template for the builders' skills and a repaired place's condition, so two
 * builds of one kind differ. L3 (wave 2): the size of an offer no longer moves the odds (the world rules what the stock
 * put in does, in the cost it names).
 */
export function adjustOdds(ruling: WorldRuling, people: Person[], terms: ActionTerms, place?: Place, kind?: KindEntry) {
  let shift = skillBonus(people, kind?.skills ?? []);
  if (place && terms.verb === 'repair') shift -= Math.round((1 - place.condition) * repairConditionPenalty);
  let { success, partial, failure } = ruling.odds;
  if (shift > 0) {
    // LAW A10: a positive shift takes half from failure first, the rest from partial.
    const fromFailure = Math.min(failure, Math.ceil(shift / 2)), fromPartial = Math.min(partial, shift - fromFailure);
    failure -= fromFailure; partial -= fromPartial; success += fromFailure + fromPartial;
  } else if (shift < 0) {
    const moved = Math.min(success, -shift);
    success -= moved; failure += moved;
  }
  return { success, partial, failure };
}
export function roll(seed: string, key: string) { return seedNumber(seed + ':roll:' + key) % percentScale; }
export function outcomeOf(odds: WorldRuling['odds'], value: number) {
  return value < odds.success ? 'success' as const : value < odds.success + odds.partial ? 'partial' as const : 'failure' as const;
}
/** Laws, re-exported for existing callers. */
export { damageChance, eventBudget, eventsPerTurn };

export const effectAmount = (effect: Effect) => effect.amount ?? 0;
