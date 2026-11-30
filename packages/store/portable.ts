import { z } from 'zod';
import { maxSceneRevision, requestLimits, decisionSchema, emergentSetupSchema, interventionSchema, residentSchema, rulingSchema, variants, worldInterpretationRecordSchema } from '../contracts/index.ts';
import type { Scene } from '../contracts/index.ts';
import { validateReviewedProtection } from '../adjudication/protection-rules.ts';
import { validateRule } from '../adjudication/index.ts';
import { digest, initialWorld } from '../scenarios/index.ts';
import { baseline, runScene } from '../sim/index.ts';
import type { Store } from './index.ts';

const attempts = z.array(z.number().int().positive()).max(8);
const turn = z.strictObject({
  actor: residentSchema, id: z.string().max(90), digest: z.string().max(64), unread: z.array(z.string().max(90)).max(6),
  reasons: z.array(z.string().max(90)).max(500), deadline: z.boolean(),
  result: z.strictObject({ envelope: decisionSchema.optional(), error: z.string().max(500).optional(), deferred: z.boolean().optional(), routine: z.string().max(200).optional(), attempts }).optional(),
});
const sceneInput = z.strictObject({
  structuredAssessments: z.literal(true).optional(),
  interpretations: z.record(z.string().regex(/^s[0-9]+:decision:(ari|bryn|cato|dara)$/), worldInterpretationRecordSchema).optional(),
  decisions: z.array(turn).max(4),
  rulings: z.record(z.string().regex(/^[a-f0-9]{20}$/), z.strictObject({
    ruling: rulingSchema.optional(), error: z.string().max(500).optional(), source: z.enum(['provider', 'scripted']), attempts,
  })),
  routines: z.boolean(),
  intervention: z.strictObject({ text: z.string().max(240), outline: interventionSchema }).optional(),
});
const manifest = z.object({
  format: z.literal('civilAItion/1'),
  run: z.object({
    engine: z.literal('emergent-v1').optional(), setup: emergentSetupSchema.optional(), protocol: z.string().max(80).optional(),
    label: z.string().min(1).max(80), seed: z.string().min(1).max(64), variant: z.enum(variants),
    policy: z.enum(['selective', 'rules-only']), rules: z.array(z.unknown()).max(1),
    cap: z.number().int().min(1).max(requestLimits.run), head: z.number().int().min(0).max(maxSceneRevision),
  }),
  scenes: z.array(z.strictObject({
    number: z.number().int().min(0).max(maxSceneRevision), minute: z.number().int().nonnegative(),
    hash: z.string().regex(/^[a-f0-9]{64}$/), input: sceneInput,
    inputHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    journalHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })).min(1).max(maxSceneRevision + 1),
});

export function importRecording(store: Store, document: unknown) {
  const file = manifest.parse(document);
  const rules = file.run.rules.map(validateRule);
  file.run.setup?.reviewedProtection?.forEach(validateReviewedProtection);
  const world = initialWorld(file.run.seed, file.run.variant, file.run.policy, rules, file.run.engine, file.run.setup);
  const scenes: Scene[] = [];
  if (file.run.head !== file.scenes.length - 1) throw new Error('The export does not include its stated final scene.');
  for (const [index, record] of file.scenes.entries()) {
    if (record.number !== index) throw new Error('The export has a missing or unordered scene.');
    const scene = index === 0 ? baseline(world) : runScene(scenes[index - 1].state, index, record.input).scene;
    if (scene.hash !== record.hash || scene.minute !== record.minute) throw new Error('Replay does not reproduce scene ' + index + '.');
    if (record.inputHash && record.inputHash !== digest(record.input)) throw new Error('Recorded input differs at scene ' + index + '.');
    if (record.journalHash && record.journalHash !== digest(scene.events)) throw new Error('Replay does not reproduce journal evidence at scene ' + index + '.');
    scenes.push(scene);
  }
  return store.create({ ...file.run, label: (file.run.label + ' (imported)').slice(0, 80), rules, mode: 'scripted' }, scenes);
}
