import { z } from 'zod';

import { residents } from './residents.ts';
import type { CodexRevision, HistoryLine as _HistoryLine, Household, KindEntry, Resource, Technique, Person, Place, RulingTemplate, SettlementEventRecord, SettlementInput, SettlementModels, ForkChange, MomentKind, PauseReason, SettlementProject, SettlementRule, SettlementSetup, SettlementState, Thread } from './settlement.ts';
export { residents } from './residents.ts';
export const materials = ['food', 'water', 'wood', 'reeds', 'clay'] as const;
export const operations = ['observe', 'move', 'transfer', 'work', 'remove', 'communicate', 'commit', 'propose'] as const;
export { maxSceneRevision, requestLimits } from './limits.ts';
export const model = 'gpt-5.4-mini-2026-03-17';
export const versions = { scenario: 'riverbank/1', reducer: '1', policy: '1', prompt: '1', schema: '1' } as const;
export const materialSchema = z.enum(materials);
export const residentSchema = z.enum(residents);
const id = z.string().min(1).max(90).regex(/^[a-zA-Z0-9_:-]+$/).refine(value => !Object.hasOwn(Object.prototype, value));
const text = z.string().max(500);
const dep = z.strictObject({ id, state: z.enum(['completed', 'failed']) });

export const operationSchema = z.strictObject({
  id, op: z.enum(operations), target: id, destination: id.nullable(), material: materialSchema.nullable(),
  quantity: z.number().int().min(1).max(30).nullable(), text: text.nullable(), to: z.array(residentSchema).max(3),
  replyTo: id.nullable(), dependsOn: z.array(dep).max(2),
  kind: z.enum(['reed_cover', 'dry_platform', 'wattle_trial', 'composite_cover', 'accept', 'offer', 'offer_exchange', 'settle_exchange', 'share', 'reject', 'cancel', 'delegate', 'amend', 'teach', 'sign', 'speech', 'note', 'read']).nullable(),
});
const materialAmount = z.strictObject({ material: materialSchema, quantity: z.number().int().min(1).max(12) });
const transferEffectSchema = z.strictObject({ kind: z.literal('transfer'), source: id, destination: id, material: materialSchema,
    quantity: z.number().int().min(1).max(12) });
const observeEffectSchema = z.strictObject({ kind: z.literal('observe'), target: id });
const reproduceEffectSchema = z.strictObject({ kind: z.literal('reproduce'), project: id, site: id });
const useStructureEffectSchema = z.strictObject({ kind: z.literal('use_structure'), project: id });
const workflowStepSchema = z.union([observeEffectSchema, transferEffectSchema, z.strictObject({ kind: z.literal('move'), target: id })]);
export const routineTaskSchema = z.union([observeEffectSchema, transferEffectSchema,
  z.strictObject({ kind: z.literal('workflow'), steps: z.array(workflowStepSchema).min(1).max(8) })]);
const routineTermsSchema = z.strictObject({
  label: z.string().min(1).max(80), site: id, interval: z.number().int().min(30).max(1440),
  occurrences: z.number().int().min(2).max(30), backup: residentSchema.nullable(), task: routineTaskSchema,
});
const arrangeEffectSchema = routineTermsSchema.extend({ kind: z.literal('arrange') });
const reviseEffectSchema = routineTermsSchema.extend({ kind: z.literal('revise_arrangement'), previous: id });
const knownEffectSchema = z.union([observeEffectSchema, transferEffectSchema, reproduceEffectSchema, useStructureEffectSchema, arrangeEffectSchema, reviseEffectSchema]);
export const proposalSchema = z.strictObject({
  hint: knownEffectSchema.nullable().optional(),
  version: z.literal('1'), intent: z.string().min(1).max(500), site: id.nullable(),
  evidence: z.array(id).max(8), people: z.array(residentSchema).max(4), objects: z.array(id).max(6),
  inputs: z.array(z.strictObject({ material: materialSchema, quantity: z.number().int().min(1).max(12) })).max(5),
  effort: z.number().int().min(1).max(240).nullable(), desiredObservation: z.string().max(240).nullable(),
});
export const protectionRuleSchema = z.strictObject({
  version: z.literal('1'), property: z.literal('rain-exposure'),
  inputs: z.array(materialAmount).min(1).max(5), minutes: z.number().int().min(5).max(240),
  weather: z.enum(['clear', 'warning', 'rain']), minExposure: z.number().int().min(0).max(3),
  maxExposure: z.number().int().min(0).max(3), protection: z.number().int().min(0).max(3),
});
export const reviewedProtectionRuleSchema = z.strictObject({
  rule: protectionRuleSchema, review: z.strictObject({
    reviewer: z.string().trim().min(1).max(80), digest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
});
export type ProtectionRule = z.infer<typeof protectionRuleSchema>;
export type ReviewedProtectionRule = z.infer<typeof reviewedProtectionRuleSchema>;
const constructionSchema = z.strictObject({
  footprint: z.strictObject({ width: z.number().min(0.5).max(1.8), depth: z.number().min(0.5).max(1.8) }).nullable(),
  site: id, label: z.string().min(1).max(80), inputs: z.array(materialAmount).min(1).max(5),
  minutes: z.number().int().min(5).max(240), measurement: z.string().min(1).max(240),
});
export const worldEffectSchema = z.union([
  transferEffectSchema,
  observeEffectSchema,
  arrangeEffectSchema,
  reviseEffectSchema,
  z.strictObject({ kind: z.literal('rule_candidate'), project: id, rule: protectionRuleSchema }),
  useStructureEffectSchema,
  reproduceEffectSchema,
  constructionSchema.extend({ kind: z.literal('construct'), protection: z.number().int().min(0).max(3) }),
  constructionSchema.extend({ kind: z.literal('construct_storage'), capacity: z.number().int().min(1).max(24) }),
]);
export const interpretationSchema = z.strictObject({
  disposition: z.enum(['grounded', 'trial', 'missing_fact', 'uncertain', 'rejected']),
  rationale: z.string().min(1).max(350), assumptions: z.array(z.string().max(240)).max(6),
  effect: worldEffectSchema.nullable(),
});
export const worldInterpretationRecordSchema = z.strictObject({
  interpretation: interpretationSchema, attempts: z.array(z.number().int().positive()).max(4),
});
const collaborationStepSchema = z.strictObject({
  actor: residentSchema,
  action: z.union([workflowStepSchema, z.strictObject({ kind: z.literal('visit'), target: id }),
    z.strictObject({ kind: z.literal('handoff'), request: z.string().min(1).max(160),
    evidence: z.enum(['move', 'observe', 'transfer', 'work']), target: id.nullable() })]),
});
const collaborationTermsSchema = z.strictObject({
  steps: z.array(collaborationStepSchema).min(1).max(8),
  reviewIn: z.number().int().min(30).max(10_080),
  repeat: z.strictObject({ interval: z.number().int().min(30).max(1440), count: z.number().int().min(2).max(30) }).nullable(),
});
const collaborationActionSchema = z.union([
  z.strictObject({ kind: z.literal('open'), objective: z.string().min(1).max(160), invite: z.array(residentSchema).min(1).max(3), terms: collaborationTermsSchema.nullable() }),
  z.strictObject({ kind: z.literal('note'), thread: id, text: z.string().min(1).max(400), references: z.array(id).max(6) }),
  z.strictObject({ kind: z.literal('propose'), thread: id, revision: z.number().int().min(0), terms: collaborationTermsSchema }),
  z.strictObject({ kind: z.enum(['accept', 'decline', 'withdraw']), thread: id, revision: z.number().int().min(1) }),
  z.strictObject({ kind: z.literal('report'), thread: id, revision: z.number().int().min(1), receipt: id }),
]);
export type CollaborationAction = z.infer<typeof collaborationActionSchema>;
export type CollaborationTerms = z.infer<typeof collaborationTermsSchema>;
const chroniclePurposeSchema = z.enum(['food', 'water', 'housing', 'storage']);
const legacyChronicleActivitySchema = z.union([
  z.strictObject({ kind: z.literal('produce'), resource: z.enum(['food', 'water', 'material']) }),
  z.strictObject({ kind: z.literal('build'), purpose: chroniclePurposeSchema }),
  z.strictObject({ kind: z.literal('maintain'), target: id }),
  z.strictObject({ kind: z.literal('transmit'), target: id }),
]);
const chronicleResourceSchema = z.enum(['food', 'water', 'material']);
const chronicleExchangeSchema = z.strictObject({
  kind: z.literal('exchange'), from: residentSchema, to: residentSchema,
  give: chronicleResourceSchema, amount: z.number().positive().max(100),
  receive: chronicleResourceSchema.nullable(), payment: z.number().nonnegative().max(100),
});
const chronicleStepSchema = z.union([...legacyChronicleActivitySchema.options, chronicleExchangeSchema]);
const chronicleActivitySchema = z.union([...chronicleStepSchema.options,
  z.strictObject({ kind: z.literal('program'), steps: z.array(chronicleStepSchema).min(2).max(4) }),
]);
const chronicleOfferSchema = z.strictObject({ kind: z.literal('offer'), title: z.string().min(1).max(80), purpose: z.string().min(1).max(240),
    workers: z.array(z.strictObject({ resident: residentSchema, effort: z.number().int().min(1).max(70) })).min(1).max(4),
    activity: chronicleActivitySchema, years: z.number().int().min(1).max(500), replaces: id.nullable() });
const chronicleActionSchema = z.union([
  chronicleOfferSchema,
  z.strictObject({ kind: z.enum(['accept', 'decline', 'withdraw']), practice: id, revision: z.number().int().min(1) }),
  z.strictObject({ kind: z.literal('say'), to: z.array(residentSchema).min(1).max(3), text: z.string().min(1).max(300), replyTo: id.nullable() }),
]);
export type ChronicleAction = z.infer<typeof chronicleActionSchema>;
export const chronicleSetupSchema = z.strictObject({
  years: z.number().int().min(100).max(10_000),
  reviewYears: z.number().int().min(1).max(250),
  generationYears: z.number().int().min(20).max(60),
  society: z.enum(['v2', 'v3']).optional(),
});
export type ChronicleSetup = z.infer<typeof chronicleSetupSchema>;
export type ChroniclePractice = {
  id: string; offeredBy: Resident; terms: Extract<ChronicleAction, { kind: 'offer' }>;
  status: 'offered' | 'active' | 'declined' | 'withdrawn' | 'expired' | 'forgotten';
  revision: number; accepted: Resident[]; generation: number; offeredAt: number; offerDeadline: number; startedAt: number | null; ends: number | null;
  recorded: boolean; effectiveYears: number; lastEffectYear: number | null;
};
export type ChronicleResource = z.infer<typeof chronicleResourceSchema>;
export type ChronicleStocks = Record<ChronicleResource, number>;
export type ChronicleStep = z.infer<typeof chronicleStepSchema>;
export type ChronicleHousehold = {
  population: number; stocks: ChronicleStocks; access: ChronicleStocks; skills: ChronicleStocks;
  unmet: number; shortage: number; feedback?: string[];
};
export type Chronicle = {
  settings: ChronicleSetup; year: number; generation: number; population: number; interimReviews: number;
  reserves: { food: number; water: number; material: number };
  infrastructure: Record<string, { purpose: z.infer<typeof chroniclePurposeSchema>; capacity: number; condition: number; owners?: Resident[] }>;
  society?: { households: Record<Resident, ChronicleHousehold> };
  practices: Record<string, ChroniclePractice>;
  correspondence: { id: string; from: Resident; to: Resident[]; text: string; year: number; generation: number; replyTo: string | null }[];
  totalShortage: number; shortageYears: number; collapseYear: number | null;
};
export const decisionSchema = z.strictObject({
  rationale: z.string().max(280),
  references: z.array(id).max(5),
  operations: z.array(operationSchema).max(6),
  proposal: proposalSchema.nullable().optional(),
  priority: z.strictObject({ action: z.enum(['adopt', 'revise', 'retire']), text: z.string().max(160), reason: z.string().max(200), references: z.array(id).max(5) }).nullable(),
  wakeOn: z.strictObject({ kind: z.enum(['message', 'project_blocked', 'arrival', 'weather', 'work_completed']), subjectId: id.nullable(), nextStep: z.string().max(160), within: z.number().int().min(1).max(1440) }).nullable(),
  collaboration: collaborationActionSchema.nullable().optional(),
  chronicle: chronicleActionSchema.nullable().optional(),
});
export const chronicleDecisionSchema = decisionSchema.pick({ rationale: true, references: true, operations: true, priority: true, wakeOn: true })
  .extend({ operations: decisionSchema.shape.operations.max(0), chronicle: z.union([
    chronicleOfferSchema.extend({ activity: legacyChronicleActivitySchema }), ...chronicleActionSchema.options.slice(1),
  ]).nullable() });
export const societyDecisionSchema = chronicleDecisionSchema.extend({ chronicle: chronicleActionSchema.nullable() });
export const emergentDecisionSchema = decisionSchema.omit({ collaboration: true, chronicle: true }).extend({ proposal: proposalSchema.extend({ hint: knownEffectSchema.nullable() }).nullable() });
export const collaborativeDecisionSchema = emergentDecisionSchema.extend({ collaboration: collaborationActionSchema.nullable().optional() });
const startingResidentSchema = z.strictObject({
  skills: z.array(z.string().min(1).max(100)).max(6).optional(),
  knowledge: z.array(z.string().min(1).max(180)).max(6).optional(),
  priority: z.string().min(1).max(160).optional(),
  possessions: z.partialRecord(materialSchema, z.number().int().min(0).max(14)).optional(),
  proficiencies: z.partialRecord(chronicleResourceSchema, z.number().min(.75).max(1.5)).optional(),
  relationships: z.partialRecord(residentSchema, z.number().int().min(-5).max(5)).optional(),
});
export const societyExperimentSchema = z.strictObject({
  resident: z.enum(['open-ended', 'continuity']),
  world: z.enum(['adjudication', 'facilitation']),
  environment: z.enum(['initial-storm', 'variable-weather']),
  interruptions: z.boolean().optional(),
});
export type SocietyExperiment = z.infer<typeof societyExperimentSchema>;
export const emergentSetupSchema = z.strictObject({
  days: z.number().int().min(1).max(14),
  ecology: z.literal('renewable-v1').optional(),
  attention: z.enum(['batched-v1', 'batched-v2']).optional(),
  collaboration: z.enum(['v1', 'v2']).optional(),
  experiment: societyExperimentSchema.optional(),
  chronicle: chronicleSetupSchema.optional(),
  residents: z.partialRecord(residentSchema, startingResidentSchema),
  reviewedProtection: z.array(reviewedProtectionRuleSchema).max(12).optional(),
});
export type EmergentSetup = z.infer<typeof emergentSetupSchema>;
export type EngineProfile = 'emergent-v1' | 'settlement-v1';
export type Proposal = z.infer<typeof proposalSchema>;
export type WorldEffect = z.infer<typeof worldEffectSchema>;
export type WorldInterpretationRecord = z.infer<typeof worldInterpretationRecordSchema>;
export const rulingSchema = z.strictObject({
  disposition: z.enum(['trial', 'missing_evidence', 'reject']), lower: z.number().int().min(0).max(3),
  upper: z.number().int().min(0).max(3), confidence: z.enum(['low', 'medium', 'high']),
  explanation: z.string().max(260),
});
const eventBoundary = z.strictObject({
  earliest: z.number().int().min(1).max(720), latest: z.number().int().min(1).max(720),
  text: z.string().min(1).max(200),
});
export const routeClosureSchema = z.strictObject({ site: id, minutes: z.number().int().min(1).max(360) });
export const interventionSchema = z.strictObject({
  milestones: z.array(z.union([
    eventBoundary.extend({ kind: z.enum(['warning', 'rain', 'clear']), condition: z.enum(['always', 'cache_exposed']) }),
    eventBoundary.extend({ kind: z.enum(['close_site', 'open_site']), condition: z.literal('always'), site: id }),
  ])).min(1).max(4),
});
export const ruleSchema = z.strictObject({
  mechanism: z.literal('wattle_trial'), minimumReeds: z.number().int().min(1).max(4),
  permeabilityReduction: z.number().int().min(0).max(3), explanation: z.string().max(260),
});
export const probeSchema = z.strictObject({ ok: z.literal(true) });

export type Resident = z.infer<typeof residentSchema>;
export type Material = z.infer<typeof materialSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type Decision = z.infer<typeof decisionSchema>;
export type Ruling = z.infer<typeof rulingSchema>;
export type Rule = z.infer<typeof ruleSchema>;
export type RouteClosure = z.infer<typeof routeClosureSchema>;
export type Intervention = z.infer<typeof interventionSchema>;
export type Mode = 'recorded' | 'scripted' | 'live';
export type Point = [number, number, number];
export const position = (point: Point) => ({ x: point[0], y: point[1], z: point[2] });
export const variants = ['riverbank', 'terraced', 'continuity'] as const;
export type Variant = typeof variants[number];
export type WorldPolicy = 'selective' | 'rules-only';
export type Site = { id: string; name: string; point: Point; capacity: number; storage: number; exposure: number; description: string };
export type Path = { from: string; to: string; points: Point[]; minutes: number };
export type Lot = { id: string; site: string; material: Material; quantity: number; owner: Resident | null; coverage: number; wet: number;
  recovery?: { capacity: number; interval: number; quantity: number }; lastDelivery?: string };
export type Fact = { id: string; label: string; detail: string; source: string; minute: number; witnessedLots?: string[] };
export type Priority = NonNullable<Decision['priority']> & { id: string; minute: number };
export type Actor = {
  proposalFeedback?: { minute: number; disposition: string; detail: string; proposal: string };
  condition?: { wetMinutes: number; shelter: string | null };
  background?: z.infer<typeof startingResidentSchema>;
  id: Resident; name: string; color: string; site: string; slot: number;
  route: { from: string; to: string; points: Point[]; start: number; end: number; slot: number; receipt: string; waitSince?: number } | null;
  work: string | null; carrying: Partial<Record<Material, number>>; needs: { food: number; water: number };
  facts: Fact[]; priorities: Priority[]; intention: (NonNullable<Decision['wakeOn']> & { expires: number }) | null;
  opportunities: number; trust: Partial<Record<Resident, number>>; recipes: string[];
};
export type Message = {
  id: string; sender: Resident; recipients: Resident[]; text: string; replyTo: string | null;
  sent: number; available: number; channel: 'inbox' | 'sign' | 'speech' | 'note'; site: string;
  delivery: Partial<Record<Resident, number>>; read: Partial<Record<Resident, number>>;
  disposition: Partial<Record<Resident, 'out_of_range'>>;
};
export type Project = {
  id: string; name: string; site: string; slot: number; author: Resident; mechanism: string;
  stage: 'proposed' | 'working' | 'completed' | 'removed'; worker: Resident | null;
  inputs: Partial<Record<Material, number>>; labor: number; finish: number | null; receipt: string | null;
  effect: number; ruling: string | null; started: number | null; completed: number | null;
  footprint?: { width: number; depth: number };
  experiment?: { proposal: string; measurement: string; prediction: number; observed?: number; recipe?: string; conditions?: string; precedent?: string; reviewedRule?: string;
    storage?: { prediction: number; observed?: number } };
  reserved: { lot: string | null; material: Material; quantity: number }[];
};
export type Agreement = {
  id: string; title: string; owner: Resident; parties: Resident[]; accepted: Resident[];
  target: string; due: number; state: 'proposed' | 'active' | 'fulfilled' | 'rejected' | 'expired' | 'cancelled';
  evidence: string | null;
  routine?: { proposal: string; site: string; task: z.infer<typeof routineTaskSchema>;
    interval: number; remaining: number; next: number | null; backup: Resident | null; replaces?: string;
    progress?: { actor: Resident; started: number; step: number; receipts: string[] } };
  exchange?: { partner: Resident; giving: Material; receiving: Material; quantity: number };
  shared?: { limitPerResident: number; withdrawn: Partial<Record<Resident, number>> };
};
export type Receipt = { id: string; actor: Resident; decision: string; operation: Operation; state: 'scheduled' | 'completed' | 'failed' | 'skipped'; detail: string };
export type CollaborationRevision = {
  author: Resident; decision: string; terms: CollaborationTerms; accepted: Resident[]; reviewAt: number;
  state: 'proposed' | 'active' | 'blocked' | 'completed' | 'declined' | 'withdrawn' | 'superseded' | 'expired';
  cycle: number; step: number; next: number | null; pending: string | null; handoffScene: number | null;
  receipts: string[];
  advisory?: string[];
  pendingVisit?: true;
};
export type Collaboration = {
  id: string; objective: string; members: Resident[]; updated: number;
  shared: string[];
  revisions: CollaborationRevision[];
  recent: { actor?: Resident; text: string; minute: number; source: string }[];
};
export type Plan = { id: string; actor: Resident; envelope: Decision; digest: string; triggers: string[]; source: Mode; attempts: number[] };
export type Opportunity = { actor: Resident; reasons: string[]; state: 'eligible' | 'accepted' | 'deferred' | 'failed' | 'routine'; detail?: string; decision?: string };
export type Scheduled = { minute: number; kind: 'warning' | 'rain' | 'clear' | 'needs' | 'review' | 'followup' | 'absence' | 'return' | 'close_site' | 'open_site'; site?: string; actor?: Resident; text: string; condition?: 'always' | 'cache_exposed'; source?: string; sources?: string[] };
export type Precedent = Ruling & { id: string; key: string; effect: number; source: 'provider' | 'scripted' | 'reviewed' };
/** settlement-v1 registers. Legacy worlds never carry them, so their hashes are unchanged. */
export type SettlementRegisters = {
  people?: Record<string, Person>; households?: Record<string, Household>; places?: Record<string, Place>; threads?: Record<string, Thread>;
  settlementRules?: Record<string, SettlementRule>; settlementProjects?: Record<string, SettlementProject>;
  settlementEvents?: Record<string, SettlementEventRecord>; rulingTemplates?: Record<string, RulingTemplate>;
  /** settlement rules '4': the world codex (resources, kinds, techniques) and its version log. */
  codexResources?: Record<string, Resource>; codexKinds?: Record<string, KindEntry>; codexTechniques?: Record<string, Technique>; codexRevisions?: Record<string, CodexRevision>;
};
export type World = SettlementRegisters & {
  settlement?: SettlementState;
  chronicle?: Chronicle;
  engine?: EngineProfile;
  attention?: EmergentSetup['attention'];
  collaborationVersion?: 'v2';
  experiment?: SocietyExperiment;
  collaborations?: Record<string, Collaboration>;
  reviewedProtection?: ReviewedProtectionRule[];
  seed: string; variant: Variant; policy: WorldPolicy; rules: Rule[]; ruleSet: string;
  versions: typeof versions; minute: number; horizon: number;
  sites: Record<string, Site>; paths: Path[]; actors: Record<Resident, Actor>;
  lots: Record<string, Lot>; messages: Record<string, Message>; projects: Record<string, Project>;
  agreements: Record<string, Agreement>; receipts: Record<string, Receipt>; decisions: Record<string, Plan>;
  precedents: Record<string, Precedent>; schedule: Scheduled[]; unavailable: Resident[];
  weather: 'clear' | 'warning' | 'rain'; blocked: string[]; opportunities: Opportunity[];
  totals: { initial: Record<Material, number>; recovered?: Partial<Record<Material, number>>; consumed: Record<Material, number>; lost: Record<Material, number>; built: Record<Material, number>; unmet: number; labor: number; travel: number };
};
export type Category = 'world' | 'decision' | 'message' | 'work' | 'agreement' | 'ruling' | 'failure';
export type HistoryLine = _HistoryLine;
type Register<T> = Record<string, T>;
export type Change = Partial<Pick<World, 'minute' | 'schedule' | 'weather' | 'blocked' | 'opportunities' | 'totals' | 'unavailable' | 'settlement'>> & SettlementRegisters & {
  chronicle?: Chronicle;
  chronicleDelta?: Partial<Omit<Chronicle, 'correspondence'>> & { correspondence?: Chronicle['correspondence'] };
  actors?: Partial<Record<Resident, Actor>>; lots?: Register<Lot>; messages?: Register<Message>;
  projects?: Register<Project>; agreements?: Register<Agreement>; receipts?: Register<Receipt>;
  decisions?: Register<Plan>; precedents?: Register<Precedent>;
  collaborations?: Register<Collaboration>;
};
export type WorldEvent = {
  id: string; scene: number; minute: number; category: Category; title: string; detail: string;
  /** settlement-v1: the person (open-ended id) behind the event, and linked record ids. */
  person?: string; links?: string[];
  actor?: Resident; audience?: Resident[]; subject?: string; causes: string[]; change: Change;
  assessment?: WorldInterpretationRecord;
  snapshot?: { kind: 'build' | 'work' | 'exchange' | 'archive'; year: number; practice: string; to?: Resident; quantity?: number };
  /** settlement-v1: marks an event a replay moment can animate, and the record it is about. */
  moment?: { kind: MomentKind; record: string; people?: { id: string; part: 'speaker' | 'party' | 'builder' | 'owner' | 'heir' | 'outgoing' | 'newcomer' | 'subject' }[] };
};
export type Turn = {
  actor: Resident; id: string; digest: string; unread: string[]; reasons: string[]; deadline: boolean;
  result?: { envelope?: Decision; error?: string; attempts: number[]; deferred?: boolean; routine?: string };
};
export type SceneInput = {
  settlement?: SettlementInput;
  structuredAssessments?: true;
  interpretations?: Record<string, WorldInterpretationRecord>;
  decisions: Turn[]; rulings: Record<string, RulingResult>; routines: boolean;
  intervention?: { text: string; outline: Intervention };
};
export type RulingResult = { ruling?: Ruling; error?: string; source: 'provider' | 'scripted'; attempts: number[] };
export type Scene = {
  number: number; minute: number; hash: string; state: World; events: WorldEvent[];
  input: SceneInput;
  evidence?: { input: string; journal: string };
};
export type Run = {
  engine?: EngineProfile;
  /** settlement-v1 setup (founders, hazard, horizon). Legacy runs use `setup`. */
  settlement?: SettlementSetup;
  /** Per-run dollar cap in microdollars, checked in Store.reserve(). */
  spendCap?: number;
  /** Model per purpose, recorded on the run. */
  models?: SettlementModels;
  /** settlement-v1 fork-from-here: the parent run, the scene forked at, and the change applied in the next scene. */
  fork?: { parent: string; at: number; change: ForkChange };
  setup?: EmergentSetup;
  protocol?: string;
  id: string; label: string; mode: Mode; seed: string; variant: Variant; policy: WorldPolicy; rules: Rule[];
  lineage: string; model: string; cap: number; created: string; head: number; first: number;
};
export type Frontier = {
  settlement?: SettlementInput;
  interpretations?: Record<string, WorldInterpretationRecord>;
  scene: number; stage: 'world-applied' | 'decisions-pending' | 'decisions-accepted' | 'effects-committed';
  minute: number; turns: Turn[]; rulings: Record<string, RulingResult>; deferred?: string;
  /** settlement-v1: why the run paused (null or absent while it is not paused). */
  pause?: PauseReason | null;
};
export type CompletionReason = 'horizon' | 'scene_limit' | 'recording_end' | 'collapse';
export type Projection = {
  run: Run; revision: number; hash: string; world: World; events: Omit<WorldEvent, 'change'>[];
  scenes: { number: number; minute: number; hash: string; title: string }[];
  frontier: Omit<Frontier, 'turns' | 'rulings'> & { opportunities: Opportunity[] } | null;
  playing: boolean; activeViewer: string | null; complete: boolean; completionReason: CompletionReason | null;
};
export type ProjectionStatus = Pick<Projection, 'revision' | 'playing' | 'activeViewer' | 'frontier' | 'complete' | 'completionReason'>;
export type ProjectionDelta = ProjectionStatus & { run: Run; hash: string; events: WorldEvent[]; scene: Projection['scenes'][number] };

export type Connector = {
  state: 'disconnected' | 'connected' | 'metadata_verified' | 'metadata_unverified' | 'ready' | 'error';
  model: string; detail: string; code?: string; requestId?: string; cooldownUntil?: number;
};
export type Usage = {
  period: number; attempted: number; limit: number; remaining: number; inference: number; metadata: number;
  confirmed: number; reserved: number; spendLimit: number; tokens: { input: number; cached: number; output: number };
  purposes: Record<string, number>; run: { attempted: number; limit: number; spend?: number; spendCap?: number } | null;
};
