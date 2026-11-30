import type { Material, ProtectionRule, ReviewedProtectionRule, World } from '../contracts/index.ts';
import { digest } from '../scenarios/index.ts';

const coverageWeights: Record<Material, number> = { wood: 0.5, reeds: 0.5, clay: 1, food: 0, water: 0 };

export function supportedProtection(inputs: Partial<Record<Material, number>>) {
  return Math.floor(Object.entries(inputs).reduce((sum, [material, quantity]) => sum + coverageWeights[material as Material] * quantity, 0));
}
const ruleInputs = (rule: ProtectionRule) => Object.fromEntries(rule.inputs.map(item => [item.material, item.quantity]));

const reviewFixtures = [
  { inputs: { reeds: 2 }, expected: 1 },
  { inputs: { wood: 1, clay: 2 }, expected: 2 },
  { inputs: { water: 5, food: 2 }, expected: 0 },
  { inputs: { reeds: 1, wood: 2 }, expected: 1 },
] satisfies { inputs: Partial<Record<Material, number>>; expected: number }[];

export function reviewDigest(rule: ProtectionRule) {
  return digest({ rule, reviewFixtures, validator: 'emergent-rain-1' });
}

export function validateProtectionRule(rule: ProtectionRule) {
  const inputs = ruleInputs(rule);
  if (Object.keys(inputs).length !== rule.inputs.length || rule.minExposure > rule.maxExposure ||
    rule.protection > Math.min(rule.maxExposure, supportedProtection(inputs))) {
    throw new Error('Rule exceeds the supported material or exposure bounds.');
  }
  if (reviewFixtures.some(fixture => supportedProtection(fixture.inputs) !== fixture.expected)) {
    throw new Error('Protection validation does not match independent material fixtures.');
  }
}

export function validateReviewedProtection(entry: ReviewedProtectionRule) {
  validateProtectionRule(entry.rule);
  if (reviewDigest(entry.rule) !== entry.review.digest) throw new Error('The recorded approval does not match this candidate and validator.');
}

export function reviewedProtection(world: World, inputs: Partial<Record<Material, number>>, site: string, minutes: number) {
  const exposure = world.sites[site].exposure;
  return world.reviewedProtection?.find(({ rule }) => rule.minutes === minutes && rule.weather === world.weather &&
    rule.minExposure <= exposure && exposure <= rule.maxExposure && digest(ruleInputs(rule)) === digest(inputs));
}
