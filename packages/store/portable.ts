import { z } from 'zod';
import { maxSceneRevision, requestLimits, decisionSchema, emergentSetupSchema, interventionSchema, residentSchema, rulingSchema, variants, worldInterpretationRecordSchema } from '../contracts/index.ts';
import type { Run, Scene } from '../contracts/index.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { forkChangeSchema, narratorSchema, residentTurnSchema, ruleCompileSchema, settlementSceneLimit, settlementSetupSchema, worldRulingSchema, worldTurnSchema } from '../contracts/settlement.ts';
import type { SettlementInput, SettlementSetup } from '../contracts/settlement.ts';
import { defaultProfileRef } from '../sim/settlement-profiles.ts';
import { currentEngine, engineFor, engines } from '../sim/settlement-engine.ts';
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
/**
 * Imports a settlement-v1 export (a curated recording or a shared run) after replaying every scene and checking its
 * hashes. Scenes are replayed and written one at a time (keyframes plus patches, wave 7), so a century never holds more
 * than the scene being checked and the state before it; the whole import is one transaction, so a recording that fails
 * part-way leaves nothing behind.
 */
export function importSettlement(store: Store, document: unknown, options: { id?: string; label?: string; mode?: 'recorded' | 'scripted' } = {}) {
  const file = settlementManifest.parse(document);
  if (file.run.head !== file.scenes.length - 1) throw new Error('The export does not include its stated final scene.');
  // The schema validates each scene input; replay and the input hash use the input exactly as recorded, since parsing
  // can add defaults or reorder union members (a parsed copy would no longer hash to the recorded input).
  const raw = (document as { scenes: { input: unknown }[] }).scenes;
  const { head: _head, ...stated } = file.run;
  let run = stated;
  return store.transaction(() => {
    let previous: Scene | null = null, created: Run | null = null;
    for (const [index, record] of file.scenes.entries()) {
      if (record.number !== index) throw new Error('The export has a missing or unordered scene.');
      const input = raw[index].input as Scene['input'] & { settlement?: SettlementInput };
      // Scene 0 is rebuilt by whichever engine version reproduces the recorded hash (a rules '3' export starts on the frozen
      // engine), and, for an export whose setup names no behavior profile (made before exports carried it), with whichever
      // archived profile version reproduces it: a setup without a profile means the default at the time it was recorded,
      // not the default now. The run is stored with the profile that matched.
      const founding = () => {
        for (const setup of setupsToTry(file.run.settlement)) for (const engine of Object.values(engines)) {
          const scene = baseline(engine.initialSettlement(file.run.seed, setup));
          if (scene.hash === record.hash) { if (setup !== file.run.settlement) run = { ...stated, settlement: setup }; return scene; }
        }
        return baseline(currentEngine.initialSettlement(file.run.seed, file.run.settlement));
      };
      const scene: Scene = !previous ? founding() : runScene(previous.state, index, input).scene;
      if (scene.hash !== record.hash || scene.minute !== record.minute) throw new Error('Replay does not reproduce scene ' + index + '.');
      if (record.inputHash && index > 0 && record.inputHash !== digest(input)) throw new Error('Recorded input differs at scene ' + index + '.');
      if (record.journalHash && record.journalHash !== digest(scene.events)) throw new Error('Replay does not reproduce journal evidence at scene ' + index + '.');
      // A curated recording's gallery summary rides on the run record (GET /saves returns it as `run.curation`).
      const curation = z.object({ summary: z.string().max(600).optional() }).safeParse((document as { curation?: unknown }).curation ?? {});
      const extra = curation.success && curation.data.summary ? { curation: { summary: curation.data.summary } } : {};
      if (!created) created = store.create({ ...run, ...extra, rules: [], label: options.label ?? (file.run.label + ' (imported)').slice(0, 80), mode: options.mode ?? 'recorded' } as Parameters<Store['create']>[0], [scene], options.id ? { id: options.id } : {});
      else store.commit(created.id, scene);
      previous = scene;
    }
    return store.run(created!.id)!;
  });
}

/** The setup as stated, then (when it names no profile) the same setup at each default profile version, newest first. */
function* setupsToTry(setup: SettlementSetup): Generator<SettlementSetup> {
  yield setup;
  if (setup.profile) return;
  for (let version = Number(defaultProfileRef.version); version >= 1; version--) yield { ...setup, profile: { id: defaultProfileRef.id, version: String(version) } };
}

// ---------------------------------------------------------------- curated recordings (production, part A)

/** What the gallery shows about a curated recording (optional in older files). */
export const curationSchema = z.strictObject({
  title: z.string().min(1).max(80), summary: z.string().max(600).optional(), recorded: z.iso.datetime().optional(),
  years: z.number().int().min(0).max(1000).optional(), scenes: z.number().int().min(1).optional(),
});
export type Curation = z.infer<typeof curationSchema>;
export type SettlementRecording = { format: 'civilAItion/1'; run: Record<string, unknown>; curation: Curation; scenes: unknown[] };

/** A credential-shaped string (an OpenAI key or the test sentinel); a recording or export containing one is refused. */
export const secretPattern = /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/;
export function assertNoSecrets(text: string, what = 'This file') {
  if (secretPattern.test(text)) throw new Error(what + ' contains a credential-shaped string; it was not written.');
}

/**
 * A finished settlement-v1 run as a portable recording: the run's setup and, per scene, the recorded input with its
 * scene, input and journal hashes (states are rebuilt by replay on import). Scenes are streamed from storage, so a
 * century is never held as states. No key, ledger row or attempt is part of a recording.
 */
export function exportSettlement(store: Store, id: string, options: { label?: string; summary?: string; requireComplete?: boolean } = {}): SettlementRecording {
  const run = store.run(id);
  if (!run || run.engine !== 'settlement-v1' || !run.settlement) throw new Error('No settlement-v1 run ' + id + '.');
  if (run.first !== 0) throw new Error('Record a run that starts at scene 0 (a fork carries its parent history; export the parent instead).');
  const head = store.scene(id, run.head)!;
  if (options.requireComplete && !engineFor(head.state).settlementComplete(head.state)) throw new Error('This run has not reached its horizon; finish it before recording it.');
  const scenes: unknown[] = [];
  for (const { number, minute, hash, input, events, evidence } of store.scenes(id, 0, run.head)) {
    scenes.push({ number, minute, hash, input, inputHash: evidence?.input ?? digest(input), journalHash: evidence?.journal ?? digest(events) });
  }
  const label = (options.label ?? run.label).slice(0, 80);
  // The behavior profile the run was founded with (recorded in its first state) goes into the setup, so the recording
  // replays with its own profile whatever the default is when it is imported (a setup without one means the default).
  const founded = store.scene(id, 0)!.state.settlement?.profile;
  const settlement = run.settlement.profile || !founded ? run.settlement : { ...run.settlement, profile: founded };
  const document: SettlementRecording = {
    format: 'civilAItion/1',
    run: { engine: run.engine, settlement, label, seed: run.seed, variant: run.variant, policy: run.policy, cap: run.cap, head: run.head,
      ...(run.models ? { models: run.models } : {}), ...(run.protocol ? { protocol: run.protocol } : {}) },
    curation: { title: label, ...(options.summary ? { summary: options.summary.slice(0, 600) } : {}), recorded: new Date().toISOString(),
      years: head.state.settlement?.clock.year ?? 0, scenes: scenes.length },
    scenes,
  };
  assertNoSecrets(JSON.stringify(document), 'The recording');
  return document;
}
/** Writes a recording (`.json.gz` compressed, else plain JSON), refusing one with a credential-shaped string. */
export function writeRecording(path: string, document: SettlementRecording) {
  const text = JSON.stringify(document);
  assertNoSecrets(text, 'The recording');
  writeFileSync(path, path.endsWith('.gz') ? gzipSync(text) : text);
}
/** Reads a recording written by `writeRecording` (`.json` or `.json.gz`). */
export function readRecording(path: string): unknown {
  const bytes = readFileSync(path);
  return JSON.parse((path.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
}
