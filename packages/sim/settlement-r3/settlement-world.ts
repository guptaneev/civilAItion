// FROZEN copy of packages/sim/settlement-world.ts as of rules '3' (commit 3e1e2eb). Replays saves recorded with settlement.versions.rules === '3'.
// Do not edit: any change alters the hashes of recorded rules '3' scenes. The live engine is packages/sim/settlement*.ts.
import type { World } from '../../contracts/index.ts';
import { forbiddenEffectWords, physicalEffectKinds, physicalVerbs, stocks } from './contracts.ts';
import type { ActionTerms, Archetype, Effect, HazardLevel, Person, Place, Share, WorldRuling } from './contracts.ts';
import { seedNumber } from '../../scenarios/index.ts';

// The world agent decides physics, cost, timing and luck. This module is the engine's side of
// that contract: it validates rulings, keys the template cache, adjusts odds locally and rolls.

const classes: [RegExp, string][] = [
  [/\b(grain|granary|silo|store|storehouse|barn|cellar|larder|storage)\b/, 'store'],
  [/\b(well|cistern|spring|water|channel|ditch|irrigation)\b/, 'water'],
  [/\b(field|farm|plot|garden|orchard|terrace|pasture|barley|wheat|crop)\b/, 'field'],
  [/\b(house|home|hut|dwelling|longhouse|shelter|cottage)\b/, 'dwelling'],
  [/\b(workshop|forge|kiln|smithy|mill|loom|tannery|pottery)\b/, 'workshop'],
  [/\b(hall|meeting|council|lodge|school)\b/, 'hall'],
  [/\b(shrine|temple|altar|grave|cairn|memorial)\b/, 'shrine'],
  [/\b(wall|fence|palisade|dike|dyke|levee|embankment|hedge)\b/, 'wall'],
  [/\b(dock|jetty|pier|landing|wharf|ferry|boat)\b/, 'dock'],
  [/\b(path|road|track|bridge|causeway|ford)\b/, 'path'],
];
const archetypeOfClass: Record<string, Archetype> = { store: 'store', water: 'water', field: 'field', dwelling: 'dwelling', workshop: 'workshop',
  hall: 'hall', shrine: 'shrine', wall: 'wall', dock: 'dock', path: 'path' };
const stopWords = new Set(['a', 'an', 'the', 'of', 'for', 'our', 'my', 'new', 'small', 'big', 'large', 'raised', 'shared', 'and', 'to', 'on', 'in', 'by', 'with']);

/** Normalized object class used in the ruling cache key. Known classes collapse wording ("raised grain store" and "granary"). */
export function objectClass(object: string) {
  const text = object.toLowerCase();
  for (const [pattern, name] of classes) if (pattern.test(text)) return name;
  const words = text.replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(word => word && !stopWords.has(word));
  return words.slice(0, 2).join('-') || 'thing';
}
export const guessArchetype = (object: string): Archetype | null => archetypeOfClass[objectClass(object)] ?? null;
export const exposureClass = (exposure: number) => exposure <= 0 ? 'sheltered' : exposure === 1 ? 'mild' : 'exposed';
export function techTier(world: World) {
  const standing = Object.values(world.places ?? {}).filter(place => place.status === 'in_use' || place.status === 'damaged').length;
  return Math.min(3, Math.floor(standing / 4));
}
/** Cache key: (verb, object class, site exposure class, hazard level, settlement tech tier). */
export function rulingKey(world: World, terms: ActionTerms) {
  const place = terms.place ? world.places?.[terms.place] : undefined;
  const zone = terms.zone ? world.settlement!.zones[terms.zone] : place ? world.settlement!.zones[place.zone] : undefined;
  const subject = place && (terms.verb === 'repair' || terms.verb === 'repurpose') ? place.archetype + ':' + objectClass(terms.object) : objectClass(terms.object);
  return [terms.verb, subject, exposureClass(zone?.exposure ?? 1), world.settlement!.settings.hazard, 't' + techTier(world)].join('|');
}
export const needsRuling = (terms: ActionTerms) => physicalVerbs.includes(terms.verb);

/**
 * Physical-effects validator. A ruling may change stocks, places, condition, capacity, durations
 * and risks. It may not change an agreement, a role or a rule, or target a person.
 */
export function validateRuling(world: World, ruling: WorldRuling): string[] {
  const problems: string[] = [];
  const total = ruling.odds.success + ruling.odds.partial + ruling.odds.failure;
  if (Math.abs(total - 100) > 1) problems.push('Odds must sum to 100, not ' + total + '.');
  const people = new Set(Object.keys(world.people ?? {})), households = new Set(Object.keys(world.households ?? {}));
  for (const effect of ruling.effects) {
    const words = [effect.kind, effect.target ?? '', effect.stock ?? ''].join(' ').toLowerCase();
    const social = forbiddenEffectWords.find(word => new RegExp('\\b' + word + 's?\\b').test(words.replace(/[_:-]/g, ' ')));
    if (social) problems.push('Effect "' + effect.kind + '" would change ' + (['role', 'seat', 'heir', 'succession'].includes(social) ? 'a role' : ['rule', 'access', 'law', 'custom', 'owner', 'ownership'].includes(social) ? 'a rule' : 'an agreement') + ' (' + social + '); rulings are limited to physical effects.');
    else if (!(physicalEffectKinds as readonly string[]).includes(effect.kind)) problems.push('Effect kind "' + effect.kind + '" is not a physical effect.');
    if (effect.target && (people.has(effect.target) || households.has(effect.target))) problems.push('Effect "' + effect.kind + '" targets a person or household; rulings act on places and stocks.');
    if (effect.target && effect.target !== 'self' && !people.has(effect.target) && !households.has(effect.target) && !world.places?.[effect.target]) problems.push('Effect "' + effect.kind + '" targets an unknown place.');
    if (['yield', 'storage', 'stock'].includes(effect.kind) && !(stocks as readonly string[]).includes(effect.stock ?? '')) problems.push('Effect "' + effect.kind + '" names an unknown stock.');
  }
  return problems;
}

const relevantSkill: Record<string, RegExp> = {
  field: /farm|field|grow|grain|crop|garden|herd/, water: /water|dig|well|build|mason/, default: /build|carpent|mason|stone|timber|wood|craft|joiner|thatch/,
};
export function skillBonus(people: Person[], archetype: Archetype) {
  const pattern = relevantSkill[archetype] ?? relevantSkill.default;
  const best = Math.max(1, ...people.flatMap(person => Object.entries(person.skills).filter(([name]) => pattern.test(name.toLowerCase())).map(([, skill]) => skill.level)));
  return Math.min(12, (best - 1) * 4);
}
const offerBonus: Record<Share, number> = { some: 0, most: 2, all: 4 };
/** Local adjustment of a ruling or cached template for skills, inputs and condition, so two granaries differ. */
export function adjustOdds(ruling: WorldRuling, people: Person[], terms: ActionTerms, place?: Place) {
  let shift = skillBonus(people, ruling.archetype) + (terms.offer ? offerBonus[terms.offer.share] : 0);
  if (place && terms.verb === 'repair') shift -= Math.round((1 - place.condition) * 10);
  let { success, partial, failure } = ruling.odds;
  if (shift > 0) {
    const fromFailure = Math.min(failure, Math.ceil(shift / 2)), fromPartial = Math.min(partial, shift - fromFailure);
    failure -= fromFailure; partial -= fromPartial; success += fromFailure + fromPartial;
  } else if (shift < 0) {
    const moved = Math.min(success, -shift);
    success -= moved; failure += moved;
  }
  return { success, partial, failure };
}
export function roll(seed: string, key: string) { return seedNumber(seed + ':roll:' + key) % 100; }
export function outcomeOf(odds: WorldRuling['odds'], value: number) {
  return value < odds.success ? 'success' as const : value < odds.success + odds.partial ? 'partial' as const : 'failure' as const;
}
export const capacityFactor: Record<Share, number> = { some: .9, most: 1, all: 1.1 };

/** Event budget for the run: calm 5, normal 12, harsh 25 per century, scaled to the horizon. */
export function eventBudget(hazard: HazardLevel, years: number) {
  return Math.max(1, Math.round({ calm: 5, normal: 12, harsh: 25 }[hazard] * years / 100));
}
export const eventsPerTurn = (hazard: HazardLevel) => hazard === 'harsh' ? 2 : 1;
/** Chance (percent) that a hazard damages a place, from exposure and condition: a maintained place on high ground survives. */
export function damageChance(kind: string, severity: number, place: Place) {
  const exposure = kind === 'flood' ? place.exposure : kind === 'storm' ? Math.max(1, place.exposure) : kind === 'fire' ? 2 : 0;
  if (!exposure) return 0;
  return Math.max(0, Math.min(95, Math.round(severity * exposure * 10 * (1.6 - place.condition))));
}
export const effectAmount = (effect: Effect) => effect.amount ?? 0;
