import { z } from 'zod';
import { maxSceneRevision, requestLimits, decisionSchema, emergentSetupSchema, interventionSchema, residentSchema, rulingSchema, variants, worldInterpretationRecordSchema } from '../contracts/index.ts';
import type { Scene } from '../contracts/index.ts';
import { forkChangeSchema, narratorSchema, residentTurnSchema, ruleCompileSchema, settlementSceneLimit, settlementSetupSchema, worldRulingSchema, worldTurnSchema } from '../contracts/settlement.ts';
import type { SettlementInput } from '../contracts/settlement.ts';
import { currentEngine, engines } from '../sim/settlement-engine.ts';
import { narratorSchemaR3, residentTurnSchemaR3, worldRulingSchemaR3, worldTurnSchemaR3 } from '../sim/settlement-r3/contracts.ts';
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

// ---------------------------------------------------------------- settlement-v1 exports

const call = <T extends z.ZodType>(value: T) => z.strictObject({ value: value.optional(), error: z.string().max(2000).optional(), attempts: z.array(z.number().int().positive()).max(16), source: z.enum(['provider', 'scripted']),
  // Wave 11: the effort a live call was sent with, and the stakes behind a hybrid low (recorded only; the engine never reads them).
  effort: z.enum(['none', 'low', 'medium', 'high']).optional(), stakes: z.array(z.string().max(200)).max(16).optional() });
const settlementInput = z.strictObject({
  kind: z.enum(['round', 'season']),
  // Live shapes, or the frozen rules '3' shapes for older exports.
  turns: z.record(z.string().max(120), call(z.union([residentTurnSchema, residentTurnSchemaR3]))),
  rulings: z.record(z.string().max(200), call(z.union([worldRulingSchema, worldRulingSchemaR3]))),
  worldTurn: call(z.union([worldTurnSchema, worldTurnSchemaR3])).optional(),
  narration: call(z.union([narratorSchema, narratorSchemaR3])).optional(),
  compilations: z.record(z.string().max(200), call(ruleCompileSchema)).optional(),
  // Paced live runs record the governor's allowance and whether the era envelope was spent (BudgetNote).
  budget: z.strictObject({ thrift: z.boolean(), era: z.number().int().min(0).max(20), allowance: z.number().int().min(0).max(10_000).optional(), exhausted: z.boolean().optional() }).optional(),
  fork: forkChangeSchema.optional(),
});
const settlementManifest = z.object({
  format: z.literal('civilAItion/1'),
  run: z.object({
    engine: z.literal('settlement-v1'), settlement: settlementSetupSchema, label: z.string().min(1).max(80), seed: z.string().min(1).max(64), variant: z.enum(variants),
    policy: z.enum(['selective', 'rules-only']), cap: z.number().int().min(1).max(requestLimits.run), head: z.number().int().min(0).max(settlementSceneLimit),
    models: z.object({ resident: z.string(), world: z.string(), narrator: z.string() }).optional(), protocol: z.string().max(80).optional(),
  }),
  scenes: z.array(z.object({
    number: z.number().int().min(0).max(settlementSceneLimit), minute: z.number().int().nonnegative(), hash: z.string().regex(/^[a-f0-9]{64}$/),
    input: z.object({ decisions: z.array(z.never()).max(0), rulings: z.object({}).strict(), routines: z.boolean(), settlement: settlementInput.optional() }),
    inputHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), journalHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })).min(1).max(settlementSceneLimit + 1),
});
/** Imports a settlement-v1 export (a recorded starter or a shared run) after replaying every scene and checking its hashes. */
export function importSettlement(store: Store, document: unknown, options: { id?: string; label?: string; mode?: 'recorded' | 'scripted' } = {}) {
  const file = settlementManifest.parse(document);
  if (file.run.head !== file.scenes.length - 1) throw new Error('The export does not include its stated final scene.');
  const scenes: Scene[] = [];
  // The schema validates each scene input; replay and the input hash use the input exactly as recorded, since parsing
  // can add defaults or reorder union members (a parsed copy would no longer hash to the recorded input).
  const raw = (document as { scenes: { input: unknown }[] }).scenes;
  for (const [index, record] of file.scenes.entries()) {
    if (record.number !== index) throw new Error('The export has a missing or unordered scene.');
    const input = raw[index].input as Scene['input'] & { settlement?: SettlementInput };
    // Scene 0 is rebuilt by whichever engine version reproduces the recorded hash (a rules '3' export starts on the frozen engine).
    const scene = index === 0 ? Object.values(engines).map(engine => baseline(engine.initialSettlement(file.run.seed, file.run.settlement))).find(item => item.hash === record.hash)
      ?? baseline(currentEngine.initialSettlement(file.run.seed, file.run.settlement)) : runScene(scenes[index - 1].state, index, input).scene;
    if (scene.hash !== record.hash || scene.minute !== record.minute) throw new Error('Replay does not reproduce scene ' + index + '.');
    if (record.inputHash && index > 0 && record.inputHash !== digest(input)) throw new Error('Recorded input differs at scene ' + index + '.');
    if (record.journalHash && record.journalHash !== digest(scene.events)) throw new Error('Replay does not reproduce journal evidence at scene ' + index + '.');
    scenes.push(scene);
  }
  const { head: _head, ...run } = file.run;
  return store.create({ ...run, rules: [], label: options.label ?? (file.run.label + ' (imported)').slice(0, 80), mode: options.mode ?? 'recorded' }, scenes, options.id ? { id: options.id } : {});
}
