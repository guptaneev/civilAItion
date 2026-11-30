import { rulingSchema, ruleSchema } from '../contracts/index.ts';
import type { Operation, Precedent, Rule, RulingResult, World } from '../contracts/index.ts';
import { digest, materialInfo, seedNumber } from '../scenarios/index.ts';

export const designSpecs = {
  reed_cover: { label: 'Reed canopy', inputs: { reeds: 3, wood: 2 }, reduction: 2 },
  dry_platform: { label: 'Raised platform', inputs: { wood: 3, clay: 1 }, reduction: 3 },
  wattle_trial: { label: 'Wattle permeability trial', inputs: { reeds: 2, clay: 1 }, reduction: 0 },
} as const;
export type Mechanism = keyof typeof designSpecs;

export function mechanismFor(operation: Operation): Mechanism | null {
  if (operation.kind && operation.kind in designSpecs) return operation.kind as Mechanism;
  return operation.op === 'propose' && operation.material === 'reeds' ? 'wattle_trial' : null;
}
export type Trial = { key: string; reeds: number; clay: number; exposure: number; weather: string; materialProperties: string[] };
export function trialFor(world: World, site: string, inputs: { reeds?: number; clay?: number }): Trial {
  const conditions = { reeds: inputs.reeds ?? 0, clay: inputs.clay ?? 0, exposure: world.sites[site].exposure, weather: world.weather };
  return { ...conditions, key: digest({ mechanism: 'wattle_trial', ...conditions, version: world.ruleSet }).slice(0, 20),
    materialProperties: [materialInfo.reeds.properties, materialInfo.clay.properties] };
}

export function resolveTrial(world: World, trial: Trial, result?: RulingResult): Precedent | null {
  const prior = world.precedents[trial.key];
  if (prior) return prior;
  const rule = world.rules.find(rule => trial.reeds >= rule.minimumReeds);
  const ruling = rule ? { disposition: 'trial' as const, lower: rule.permeabilityReduction, upper: rule.permeabilityReduction, confidence: 'high' as const, explanation: rule.explanation } : result?.ruling;
  if (!ruling || !rulingSchema.safeParse(ruling).success || ruling.lower > ruling.upper) return null;
  const effect = ruling.disposition === 'trial' ? Math.min(trial.exposure, ruling.lower + seedNumber(trial.key) % (ruling.upper - ruling.lower + 1)) : 0;
  return { ...ruling, id: 'ruling:' + trial.key, key: trial.key, effect, source: rule ? 'reviewed' : result!.source };
}

export const reviewedFixtures = [
  { reeds: 0, exposure: 3, expectedMax: 0 },
  { reeds: 1, exposure: 1, expectedMax: 1 },
  { reeds: 2, exposure: 3, expectedMax: 2 },
  { reeds: 4, exposure: 0, expectedMax: 0 },
];
export function validateRule(input: unknown): Rule {
  const rule = ruleSchema.parse(input);
  for (const fixture of reviewedFixtures) {
    const effect = fixture.reeds >= rule.minimumReeds ? Math.min(fixture.exposure, rule.permeabilityReduction) : 0;
    if (effect > fixture.expectedMax) throw new Error('Candidate exceeds an independently authored trial bound.');
  }
  return rule;
}
