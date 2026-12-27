import { z } from 'zod';

// Contracts for the settlement-v1 engine. Legacy engines keep using `Resident` and the
// schemas in index.ts; nothing here is imported by them.

export const settlementEngine = 'settlement-v1' as const;
/**
 * Engine versions recorded in every run's state. `rules` picks the engine a save replays through: rules '3' saves
 * replay through the frozen copy in packages/sim/settlement-r3/, rules '4' through the live engine
 * (packages/sim/settlement-engine.ts dispatches). Bump `rules` only with a new frozen copy of the engine it replaces.
 */
/** `turn`, `ruling` and `worldTurn` move with their provider shapes (resident turn v3, world ruling v4 from wave 4, world turn v3 at rules '4'). */
export const settlementVersions = { engine: settlementEngine, rules: '4', turn: '4', ruling: '4', worldTurn: '3', narrator: '1' } as const;
export type SettlementVersions = { engine: typeof settlementEngine; rules: string; turn: string; ruling: string; worldTurn: string; narrator: string };
/** settlement-v1 runs may hold far more scenes than legacy runs (one scene is one season batch or one round). */
export const settlementSceneLimit = 9000;
// PLUMBING P6: the clock (re-exported by packages/sim/settlement-laws.ts).
export const seasonsPerYear = 4;
export const eraYears = 25;
/** Coming of age. */
export const adultAge = 16;

const idPattern = /^[a-zA-Z0-9_:-]+$/;
export const recordId = z.string().min(1).max(90).regex(idPattern).refine(value => !Object.hasOwn(Object.prototype, value));
/** Open-ended person id. Founders get ids from their names; births and arrivals get fresh ids. */
export const personIdSchema = recordId;
export type PersonId = string;
// G1 (moved to the residents): four seats at founding; residents may grant more (cap 12, plumbing `seatCap`).
/** The four seats created at founding. Seat ids are open strings (`seat-` plus a short id): Stream C may grant more. */
export const seatIds = ['seat-1', 'seat-2', 'seat-3', 'seat-4'] as const;
export const seatIdPattern = /^seat-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const seatSchema = z.string().max(40).regex(seatIdPattern);
export type SeatId = string;

/**
 * Resources are open (E1): a run's resources are its codex (the terrain's land resources plus the made resources rulings
 * add), and every schema takes any resource id. The engine checks an id against the run's codex, never against a list.
 * `stocks` is only the six the preset terrains start with: a display default for the founder editor and the ids old
 * (rules '3') saves used. Nothing validates against it.
 */
export const stocks = ['food', 'timber', 'stone', 'reeds', 'clay', 'tools'] as const;
/** Any codex resource id (lowercase, digits and dashes, up to 40 characters). */
export const resourceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const stockSchema = resourceIdSchema;
export type ResourceId = string;
export type Stock = ResourceId;
export type Stocks = Record<Stock, number>;
/** The only granularity a resident may use. */
export const shares = ['some', 'most', 'all'] as const;
export const shareSchema = z.enum(shares);
export type Share = typeof shares[number];
// LAW A6: some / most / all (re-exported by packages/sim/settlement-laws.ts).
export const shareFraction: Record<Share, number> = { some: .25, most: .6, all: 1 };

// A5 (moved to the world): kinds are open codex entries. These 10 are only the render families the viewer can draw
// (a visual list: each kind names one); nothing decides an outcome by family except E16's count of distinct families.
export const archetypes = ['dwelling', 'store', 'water', 'field', 'workshop', 'hall', 'shrine', 'wall', 'dock', 'path'] as const;
export const archetypeSchema = z.enum(archetypes);
export type Archetype = typeof archetypes[number];
export const placeStatuses = ['planned', 'building', 'in_use', 'damaged', 'abandoned', 'repurposed'] as const;
export type PlaceStatus = typeof placeStatuses[number];

// PLUMBING A4: the fixed verbs (build, rule, agree, role, teach, move are plumbing; `other` and `found_institution` are compiled by the world).
export const verbs = ['build', 'repair', 'abandon', 'repurpose', 'set_rule', 'change_rule', 'form_agreement', 'amend_agreement', 'end_agreement',
  'take_role', 'hand_over_role', 'refuse_role', 'teach', 'move_household', 'explore', 'claim', 'open_trade', 'found_custom', 'other'] as const;
export const verbSchema = z.enum(verbs);
export type Verb = typeof verbs[number];
/**
 * Verbs whose physical outcome the world agent rules on. Everything else is a social act the engine records. Teaching
 * (P9) is ruled per skill: the world says how long it takes and what level a learner reaches.
 */
/** M4 (wave 2): `other` is a social act, not physics: it opens a thread and goes to the rule compiler, never to a world ruling. */
export const physicalVerbs: readonly Verb[] = ['build', 'repair', 'repurpose', 'explore', 'open_trade', 'teach'];

export const hazardLevels = ['calm', 'normal', 'harsh'] as const;
export type HazardLevel = typeof hazardLevels[number];
/** World events per century, scaled to the horizon. */
export const eventBudgets: Record<HazardLevel, number> = { calm: 5, normal: 12, harsh: 25 };
// W1 (moved to the world): event kinds and hazard names are open strings the world writes (W7, the per-century budgets above, is plumbing).
/** Hazard names the rules '3' engine knew; kept as a type for old saves only. Rules '4' events and risks take any name. */
export const hazards = ['flood', 'blight', 'fire', 'drought', 'storm'] as const;

export const tiers = ['routine', 'consequential', 'contested'] as const;
export type Tier = typeof tiers[number];
// PLUMBING G5: round caps and reopenings (re-exported by packages/sim/settlement-laws.ts).
export const roundCaps: Record<Tier, number> = { routine: 1, consequential: 3, contested: 5 };
export const reopenLimitPerEra = 4;

// ==== Stream A (codex schemas, placed here so the setup, ruling and world-turn schemas can use them; see the Stream A section)
const codexId = resourceIdSchema;
const amountsSchema = (max: number) => z.array(z.strictObject({ resource: codexId, amount: z.number().min(0).max(max) })).max(6);
/** Physical shortfalls a kind can relieve. Views list a household's physical shortfalls only; never a menu of things to build. */
export const shortfalls = ['food', 'shelter', 'water', 'materials', 'wear', 'sickness'] as const;
/**
 * A kind of place as the world writes it (E3, E7 to E14, P3, W4). Every number is the world's; the engine validates
 * conservation and bounds (settlement-world.ts `validateKind`) and applies it each season without a call.
 */
export const kindDraftSchema = z.strictObject({
  id: codexId, name: z.string().trim().min(1).max(60), renderFamily: archetypeSchema, description: z.string().max(240),
  cost: amountsSchema(60), labor: z.number().int().min(0).max(40), seasons: z.number().int().min(1).max(16),
  /** Paid once a year by the keeper (else the owners). */
  upkeep: amountsSchema(20),
  /** Condition lost per season. */
  wear: z.number().min(0).max(.25),
  capacity: z.number().int().min(0).max(200),
  /** Resources a place of this kind can hold, and the fraction of spoilage it prevents for them. */
  holds: z.array(codexId).max(6), preserves: z.number().min(0).max(1),
  /** Workers it needs each season to run (0: it runs without tending). */
  operators: z.number().int().min(0).max(12),
  /** Per-season inputs and outputs (outputs are scaled by `seasonal`, one multiplier per season, null: flat). */
  inputs: amountsSchema(40), outputs: amountsSchema(40), seasonal: z.array(z.number().min(0).max(4)).length(4).nullable(),
  relieves: z.array(z.enum(shortfalls)).max(6),
  /** Skill names that improve the odds of building it (A10: the world names them; the bonus size is a law). */
  skills: z.array(z.string().trim().min(1).max(40)).max(4),
  /** Damage multiplier per hazard name (0: immune, 1: baseline). */
  vulnerability: z.array(z.strictObject({ hazard: z.string().min(1).max(40), factor: z.number().min(0).max(3) })).max(8),
  /** Condition a successful repair restores (0 to 1); null: the repair ruling says. */
  repair: z.number().min(0).max(1).nullable(),
});
export type KindDraft = z.infer<typeof kindDraftSchema>;
/** A resource the world adds: land resources (with zones) come only from terrain; rulings add made resources. */
export const resourceDraftSchema = z.strictObject({
  id: codexId, name: z.string().trim().min(1).max(40), description: z.string().max(200),
  zones: z.array(z.string().max(40)).max(12),
  /** Units regrown per zone per season, the most a zone holds, units one worker gathers per season (spring to winter), spoilage per season. */
  regrowth: z.number().min(0).max(40), pool: z.number().min(0).max(400), wild: z.array(z.number().min(0).max(6)).length(4), spoilage: z.number().min(0).max(1),
});
export type ResourceDraft = z.infer<typeof resourceDraftSchema>;
/**
 * Wave 13 (profile v15, T1 to T6): a technique the world states for this land: what some of its materials can become
 * (inputs per batch, the made resource and how many units a batch yields, what one worker makes in a season, the render
 * family of the place that makes it, the skills that help) and what holding the made resource changes physically
 * (`effects`), each with what it uses up. The engine validates the numbers (settlement-techniques.ts) and applies them
 * every season; residents see them as facts about their land.
 */
export const techniqueEffectKinds = ['yield', 'spoilage', 'wear', 'health', 'feeds'] as const;
export type TechniqueEffectKind = typeof techniqueEffectKinds[number];
export const techniqueEffectSchema = z.strictObject({
  kind: z.enum(techniqueEffectKinds).describe('yield: one worker\'s gathering or making of `resource` (in `zone`, or anywhere when null) is multiplied by `factor` (above 1). spoilage: the household\'s `resource` spoils at `factor` (below 1) of its rate. wear: the places the household runs wear at `factor` (below 1). health: each member\'s yearly chance of death is `factor` (below 1) of what it was. feeds: one unit of the made resource is eaten as `factor` food when food runs out.'),
  resource: codexId.nullable().describe('For yield and spoilage: a resource id (a land resource, or a made one); else null.'),
  zone: z.string().max(40).nullable().describe('For yield: the one zone id where it applies, or null for every zone; else null.'),
  factor: z.number().min(0).max(3),
  use: z.number().min(0).max(10).describe('Units of the made resource used up: for yield, per worker per season; for spoilage, wear and health, per household per season; for feeds, 0 (the unit eaten is used).'),
});
export type TechniqueEffect = z.infer<typeof techniqueEffectSchema>;
export const techniqueDraftSchema = z.strictObject({
  id: codexId, name: z.string().trim().min(1).max(60), description: z.string().max(240),
  /** The made resource: a new id (or an existing made resource), its name and its spoilage per season. */
  product: z.strictObject({ id: codexId, name: z.string().trim().min(1).max(40), description: z.string().max(200), spoilage: z.number().min(0).max(1) }),
  /** One batch: what it uses up and how many units of the product it yields. */
  inputs: amountsSchema(40), yields: z.number().min(0).max(40),
  /** Units of the product one worker makes in a season at a place that makes it. */
  perWorker: z.number().min(0).max(40),
  madeAt: archetypeSchema, skills: z.array(z.string().trim().min(1).max(40)).max(3),
  effects: z.array(techniqueEffectSchema).max(3),
});
export type TechniqueDraft = z.infer<typeof techniqueDraftSchema>;
/** A whole terrain (W8): zones, land resources, the founding camp's kind and the founders' starting stocks (E6). Presets and world-described terrains share it. */
export const terrainSpecSchema = z.strictObject({
  name: z.string().trim().min(1).max(60), description: z.string().max(300),
  zones: z.array(z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), name: z.string().trim().min(1).max(40), center: z.array(z.number().min(-20).max(20)).length(2),
    exposure: z.number().int().min(0).max(3), slots: z.number().int().min(1).max(8), description: z.string().max(200) })).min(3).max(8),
  homes: z.array(z.string().max(40)).length(4),
  resources: z.array(resourceDraftSchema).min(1).max(10),
  camp: kindDraftSchema,
  startingStocks: amountsSchema(80),
  /** Wave 13 (profile v15): what the land's materials can become here (absent or null: none written; runs before v15 ignore them). */
  techniques: z.array(techniqueDraftSchema).max(8).nullable().optional(),
});
export type TerrainSpec = z.infer<typeof terrainSpecSchema>;
/** Open-ended world events (W1 to W6): the world names the event and states its physical effects, bounded by severity caps (laws). */
export const eventSchema = z.strictObject({
  kind: z.string().trim().min(1).max(40), zone: recordId.nullable(), severity: z.number().int().min(1).max(3), text: z.string().trim().min(1).max(240),
  /** Which places it can damage: by their exposure, all alike, or none. */
  reach: z.enum(['exposed', 'all', 'none']).nullable().optional(),
  /** Condition a damaged place loses before its kind's vulnerability (capped by severity). */
  damage: z.number().min(0).max(1).nullable().optional(),
  effects: z.array(z.strictObject({ kind: z.enum(['resource', 'modifier']), resource: codexId, zone: recordId.nullable(),
    /** resource: units gained per household (negative: lost as a fraction via `factor`). modifier: `factor` on gathering and output for `seasons`. */
    amount: z.number().min(-20).max(20).nullable(), factor: z.number().min(0).max(2).nullable(), seasons: z.number().int().min(0).max(12).nullable() })).max(4).nullable().optional(),
  /** Newcomers the world describes; residents decide where they settle and whether they get a voice. */
  arrivals: z.array(z.strictObject({ name: z.string().trim().min(1).max(40), age: z.number().int().min(0).max(80), skills: z.array(z.strictObject({ name: z.string().trim().min(1).max(40), level: z.number().int().min(1).max(5) })).max(3) })).max(6).nullable().optional(),
  /** E12: outsiders who come to trade: the resources they want and offer, and how many seasons they stay. Residents set the terms of any exchange. */
  trade: z.strictObject({ wants: z.array(codexId).max(4), offers: z.array(codexId).max(4), seasons: z.number().int().min(1).max(8),
    /** Wave 13 (profile v15): for each unit of `want` they receive, the outsiders give `per` units of `offer` (null: no price stated). */
    prices: z.array(z.strictObject({ want: codexId, offer: codexId, per: z.number().min(.1).max(10) })).max(4).nullable().optional() }).nullable().optional(),
  /**
   * Wave 10 (profile v12): a land resource found in the event's zone: a new one (a new id), or a known one found where it
   * did not grow (its id). Who works or controls it is the residents' to decide. Runs before v12 ignore it.
   */
  discovery: z.strictObject({ id: codexId, name: z.string().trim().min(1).max(40), description: z.string().max(200),
    regrowth: z.number().min(0).max(40), pool: z.number().min(0).max(400), wild: z.array(z.number().min(0).max(6)).length(4), spoilage: z.number().min(0).max(1) }).nullable().optional(),
  /** Wave 13 (profile v15): a technique the event makes known here (what some material can become, and what it changes). Runs before v15 ignore it. */
  technique: techniqueDraftSchema.nullable().optional(),
});
/** A world correction (section 3b.4): revised numbers for one kind or resource, versioned in codexRevisions. */
export const correctionSchema = z.strictObject({
  entry: z.enum(['kind', 'resource']), id: codexId, reason: z.string().trim().min(1).max(240),
  outputs: amountsSchema(40).nullable(), inputs: amountsSchema(40).nullable(), upkeep: amountsSchema(20).nullable(),
  wear: z.number().min(0).max(.25).nullable(), capacity: z.number().int().min(0).max(200).nullable(),
  regrowth: z.number().min(0).max(40).nullable(), wild: z.array(z.number().min(0).max(6)).length(4).nullable(), spoilage: z.number().min(0).max(1).nullable(),
});
export type Correction = z.infer<typeof correctionSchema>;

// ---------------------------------------------------------------- founder profile

const shortText = (max: number) => z.string().trim().min(1).max(max);
export const founderProfileSchema = z.strictObject({
  name: shortText(40),
  age: z.number().int().min(16).max(80),
  values: z.array(shortText(80)).max(4),
  temperament: z.string().trim().max(120),
  skills: z.array(z.strictObject({ name: shortText(40), level: z.number().int().min(1).max(5) })).max(6),
  relationships: z.array(z.strictObject({ seat: seatSchema, score: z.number().int().min(-5).max(5), note: z.string().max(120).optional() })).max(3),
  household: z.strictObject({
    name: shortText(60),
    members: z.array(z.strictObject({ name: shortText(40), age: z.number().int().min(0).max(80) })).max(6),
  }),
  /** Starting stocks by resource id; ids the run's terrain does not know are dropped at founding. */
  stocks: z.record(stockSchema, z.number().int().min(0).max(80)),
  /** Stream B: behavior traits as descriptions (trait name -> how this founder is), never numbers. */
  traits: z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(160)).optional(),
});
export type FounderProfile = z.infer<typeof founderProfileSchema>;

export const settlementModelsSchema = z.strictObject({
  resident: z.string().min(1).max(80), world: z.string().min(1).max(80), narrator: z.string().min(1).max(80),
  /** Wave 10: the model for a resident turn whose only business is replying to routine threads (absent: `resident`). A model needs a pinned rate (provider `rateTable`) to be called. */
  reply: z.string().min(1).max(80).optional(),
});
/**
 * Wave 10: reasoning effort per purpose class, for live runs only (replay never calls). Absent: the person's recorded effort (low) for residents, low for world calls.
 * Wave 11: `hybrid` (residents and replies; the default recorded on new live runs) sends low reasoning when the turn's business is high-stakes and none otherwise.
 */
export const settlementReasoningSchema = z.strictObject({
  resident: z.enum(['none', 'low', 'hybrid']).optional(), reply: z.enum(['none', 'low', 'hybrid']).optional(), world: z.enum(['none', 'low']).optional(), narrator: z.enum(['none', 'low']).optional(),
});
export type SettlementReasoning = z.infer<typeof settlementReasoningSchema>;
export type SettlementModels = z.infer<typeof settlementModelsSchema>;

/**
 * Bench: who plays a founding seat's line (its founder and their descendants): the model, the route its calls take
 * (`plan`: this machine's Claude login; `api`: the Anthropic API; `scripted`: no model call, `model` names the script)
 * and the prompt strategy (a text file in packages/scenarios/strategies/). `settlement-agents.ts` says whose line a person is in.
 */
export const agentRoutes = ['plan', 'api', 'scripted'] as const;
export const seatAgentSchema = z.strictObject({ model: z.string().min(1).max(80), route: z.enum(agentRoutes), strategy: z.string().regex(/^[a-z0-9-]{1,40}$/) });
export type AgentRoute = typeof agentRoutes[number];
export type SeatAgent = z.infer<typeof seatAgentSchema>;

export const settlementSetupSchema = z.strictObject({
  years: z.number().int().min(1).max(300),
  hazard: z.enum(hazardLevels),
  founders: z.array(founderProfileSchema).length(4),
  /** Fixture script for scripted (no-key) runs. Ignored by live runs. */
  script: z.enum(['grain-store', 'quiet']).optional(),
  /** Per-run dollar cap in microdollars (hard stop). */
  spendCap: z.number().int().min(10_000).max(100_000_000).optional(),
  models: settlementModelsSchema.partial().optional(),
  reasoning: settlementReasoningSchema.optional(),
  voices: z.boolean().optional(),
  /** Optional era narrator: one call per completed era from the exempt pool. */
  narrator: z.boolean().optional(),
  /** Behavior profile (prompts and trait descriptions as data): packages/scenarios/profiles/<id>.json at that version. Default: the default profile. */
  profile: z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), version: z.string().regex(/^[a-z0-9.-]{1,20}$/) }).optional(),
  /** Terrain and zone set (a preset id from settlement terrains). */
  terrain: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  /** Stream A (W8): a world-written terrain from a one-line description, recorded here at founding so replay never calls. Wins over `terrain`. */
  terrainSpec: terrainSpecSchema.optional(),
  /** Stream A (W8): the player's one-line terrain description. Run creation turns it into `terrainSpec` with one world call (`world_terrain`) and records both. */
  terrainPrompt: z.string().trim().min(1).max(200).optional(),
  /** Stream A (E6): the scenario's starting stocks for every founding household (each founder's own `stocks` still win). */
  startingStocks: z.record(codexId, z.number().int().min(0).max(80)).optional(),
  /** Starter scenario this setup came from, if any (starting conditions only). */
  scenario: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  /** Bench: one agent per founding seat, in founder order (seat-1 to seat-4). Absent: `models.resident` plays everyone with the profile's own prompt. */
  agents: z.array(seatAgentSchema).length(4).optional(),
  /** Bench: the route of the referee's calls (world, rule compiler, narrator; their models are in `models`). Absent: by model name, as before. */
  refereeRoute: z.enum(['plan', 'api']).optional(),
  /** Bench ablation: false removes conversation (what residents say to each other is dropped before the engine sees it, and the prompt says so). Absent: true. */
  talk: z.boolean().optional(),
});
export type SettlementSetup = z.infer<typeof settlementSetupSchema>;

// ---------------------------------------------------------------- resident turn contract

export const ruleTermsSchema = z.strictObject({
  /** succession: who holds a seat when its holder dies with no living named heir (owners: the holder's household; everyone: the other seats decide; named: the listed households). */
  kind: z.enum(['access', 'ownership', 'sharing', 'succession']),
  who: z.enum(['everyone', 'owners', 'named']),
  households: z.array(recordId).max(8),
  share: shareSchema,
});
export type RuleTerms = z.infer<typeof ruleTermsSchema>;
// ==== Stream C (placed here so the resident-turn schema can extend it without a load-order error)
/**
 * Explicit action-term fields (rows O1, O2, O4, A8, A9). Every field is nullable: null (or absent) means the terms are
 * silent and the Law fallback applies. Stream B adds `termsCFields` to the resident-turn schema (for example
 * `actionTermsSchema.extend(termsCFields)`); the engine reads them through `ActionTerms`.
 */
export const termsCFields = {
  /** Who owns what is built: households or persons (O1). Null: the sponsor's household. */
  owners: z.array(z.strictObject({ kind: z.enum(['person', 'household']), id: recordId })).max(8).nullable(),
  /** Who keeps (maintains) the place or takes the role (O2, A8). Null: the sponsor for a build; for a role, the role's taker. */
  keeper: personIdSchema.nullable(),
  /** How the output is divided among owner households, in parts (O4). Null: an even split among owners. */
  shares: z.array(z.strictObject({ household: recordId, parts: z.number().int().min(0).max(100) })).max(8).nullable(),
  /** The person named heir by a hand-over of succession (A9). */
  heir: personIdSchema.nullable(),
  /** The seat a seat action is about, or a new seat to create when a thread or institution grants one (A9, G1). */
  seat: seatSchema.nullable(),
  /** The full wording of a rule, custom, agreement or institution in plain language (compiled by the world). */
  wording: z.string().trim().max(600).nullable(),
  /**
   * E12 (residents): in a trade, what the sponsor's household asks for in return, as a share of what the other side holds
   * (another household's stock, or what visiting outsiders offer). The sponsor's own side is `offer`.
   */
  want: z.strictObject({ stock: resourceIdSchema, share: shareSchema }).nullable(),
  /**
   * W13b (wave 13, profile v15): the office of the constitution the proposer holds and acts in, proposing for the whole
   * settlement (every household's voice is a party; the constitution's `shared` consent rule decides). Null: their own.
   */
  office: z.string().max(60).nullable(),
};
/**
 * W13b (wave 13, profile v15): what a household gives to a build, repair or repurpose it is party to: stocks, paid once
 * when the work starts (each up to the amount, from what the household then holds), and hands each season while it is
 * built. Only the household's voice pledges for it.
 */
export const pledgeSchema = z.strictObject({
  stocks: z.array(z.strictObject({ stock: resourceIdSchema, amount: z.number().int().min(0).max(60) })).max(4),
  hands: z.number().min(0).max(8),
});
export type Pledge = z.infer<typeof pledgeSchema>;
export const actionTermsSchema = z.strictObject({
  verb: verbSchema,
  object: z.string().trim().min(1).max(160),
  people: z.array(personIdSchema).min(1).max(8),
  zone: recordId.nullable(),
  place: recordId.nullable(),
  offer: z.strictObject({ stock: stockSchema, share: shareSchema }).nullable(),
  rule: ruleTermsSchema.nullable(),
});
/** Stream C adds optional ownership, keeper, shares, heir, seat and wording fields (see `ActionTermsC` in the Stream C section). */
export type ActionTerms = z.infer<typeof actionTermsSchema> & ActionTermsC;
// Stream B: the provider schema is strict (every field required, nullable when it may be empty); `withNulls` fills
// fields a recorded or scripted turn left out with null before validation, so older turns still parse. The JSON schema
// the model sees is the strict inner one.
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const withNulls = <T extends z.ZodType>(schema: T, keys: string[]) =>
  z.preprocess(value => isRecord(value) ? { ...Object.fromEntries(keys.map(key => [key, null])), ...value } : value, schema);
/** The action terms a resident may give: the base terms plus Stream C's explicit owners, keeper, shares, heir, seat and wording. */
export const residentTermsSchema = withNulls(actionTermsSchema.extend(termsCFields), Object.keys(termsCFields));
export const replySchema = withNulls(z.strictObject({
  thread: recordId,
  kind: z.enum(['accept', 'decline', 'counter', 'say']),
  text: z.string().max(300),
  terms: residentTermsSchema.nullable(),
  /** W13b (wave 13): with an accept or a counter, what the replier's household gives to the build or repair (null: nothing pledged). */
  pledge: pledgeSchema.nullable(),
}), ['pledge']);
/** `pledge` is optional in the type (older recorded and scripted replies omit it). */
export type Reply = Omit<z.infer<typeof replySchema>, 'terms' | 'pledge'> & { terms: ActionTerms | null; pledge?: Pledge | null };
/** Stream B: what a resident's own reasons may cite (the engine checks the citation against their own records). */
export const whyKinds = ['value', 'temperament', 'trait', 'memory', 'note', 'promise', 'relationship', 'handover'] as const;
export type WhyKind = typeof whyKinds[number];
const sourcedText = (max: number) => z.strictObject({ text: z.string().trim().min(1).max(max), from: personIdSchema.nullable() });
const residentTurnFields = {
  replies: z.array(replySchema).max(8),
  initiative: residentTermsSchema.nullable(),
  /** Why this initiative: one line citing one of the resident's own values, traits, memories, promises or relationships. */
  why: z.strictObject({ text: z.string().trim().min(1).max(200), cites: z.strictObject({ kind: z.enum(whyKinds), ref: z.string().trim().min(1).max(160) }).nullable() }).nullable(),
  messages: z.array(z.strictObject({ to: z.array(personIdSchema).min(1).max(4), text: z.string().trim().min(1).max(300), topic: z.string().max(80).nullable() })).max(3),
  social: z.strictObject({ to: personIdSchema, text: z.string().trim().min(1).max(300), tone: z.enum(['warm', 'neutral', 'cold']) }).nullable(),
  note: z.strictObject({ kind: z.enum(['hope', 'grudge', 'promise']), text: z.string().trim().min(1).max(200), about: personIdSchema.nullable() }).nullable(),
  /** A seat holder's word to whoever holds the seat next: an heir to name (or null), and what to pass on. Kept until succession. */
  handover: z.strictObject({ heir: personIdSchema.nullable(), message: z.string().trim().max(400), promises: z.array(z.string().trim().min(1).max(160)).max(4) }).nullable(),
  /** Stream B (P4): ask someone to make a household together; both asking each other forms it. */
  partner: z.strictObject({ with: personIdSchema, text: z.string().trim().max(200) }).nullable(),
  /** Stream B (P7): parents name their newborn children. */
  names: z.array(z.strictObject({ child: personIdSchema, name: z.string().trim().min(1).max(40) })).max(2).nullable(),
  /** Stream B (P8): at coming of age, who you have become: values, temperament and traits, each with whom it came from (null: your own). */
  formation: z.strictObject({
    values: z.array(sourcedText(80)).max(4),
    temperament: sourcedText(120).nullable(),
    traits: z.array(z.strictObject({ trait: z.string().trim().min(1).max(40), text: z.string().trim().min(1).max(160), from: personIdSchema.nullable() })).max(6),
  }).nullable(),
  /**
   * Stream B (H2, wave 2): the labour plan for the resident's own household, applied only when they hold its voice. Null
   * leaves the plan as it is; an empty list clears it. Same shape as Stream A's `labourPlanSchema` (declared later in this
   * file, so it is spelled out here to avoid a load-order error).
   */
  labour: z.array(z.strictObject({ target: z.string().trim().min(1).max(90), share: z.enum(['some', 'most', 'all']) })).max(8).nullable(),
  /** W13b (wave 13): what the proposer's household gives to the build or repair of this turn's initiative (null: nothing pledged). */
  pledge: pledgeSchema.nullable(),
};
export const residentTurnSchema = withNulls(z.strictObject(residentTurnFields), ['why', 'partner', 'names', 'formation', 'labour', 'pledge']);
type TurnShape = z.infer<z.ZodObject<typeof residentTurnFields>>;
/** The fields Stream B added are optional in the type (older recorded and scripted turns omit them). */
export type ResidentTurn = Omit<TurnShape, 'replies' | 'initiative' | 'why' | 'partner' | 'names' | 'formation' | 'labour' | 'pledge'> & {
  replies: Reply[]; initiative: ActionTerms | null;
  why?: TurnShape['why']; partner?: TurnShape['partner']; names?: TurnShape['names']; formation?: TurnShape['formation']; labour?: TurnShape['labour']; pledge?: Pledge | null;
};

// ---------------------------------------------------------------- world agent

/**
 * The provider schema keeps effect kinds open on purpose: the engine validator, not the
 * JSON schema, is what guarantees the world agent only changes physical state.
 */
export const effectSchema = z.strictObject({
  kind: z.string().min(1).max(40),
  target: z.string().max(90).nullable(),
  stock: z.string().max(40).nullable(),
  amount: z.number().min(-200).max(200).nullable(),
  seasons: z.number().int().min(0).max(40).nullable(),
});
export type Effect = z.infer<typeof effectSchema>;
/** `skill` (P9): in a teaching ruling, the skill level a learner reaches (never above the teacher's). */
export const physicalEffectKinds = ['capacity', 'condition', 'yield', 'storage', 'stock', 'duration', 'risk', 'skill'] as const;
export const forbiddenEffectWords = ['agreement', 'rule', 'role', 'access', 'owner', 'ownership', 'maintainer', 'succession', 'heir', 'thread',
  'consent', 'relationship', 'trust', 'promise', 'law', 'custom', 'seat', 'term', 'vote'];
const worldRulingBase = z.strictObject({
  feasible: z.boolean(),
  reason: z.string().max(300),
  objectClass: z.string().trim().min(1).max(40),
  archetype: archetypeSchema,
  seasons: z.number().int().min(1).max(16),
  cost: z.strictObject({ stocks: z.array(z.strictObject({ stock: stockSchema, amount: z.number().int().min(0).max(60) })).max(6), labor: z.number().int().min(0).max(40) }),
  odds: z.strictObject({ success: z.number().int().min(0).max(100), partial: z.number().int().min(0).max(100), failure: z.number().int().min(0).max(100) }),
  capacity: z.number().int().min(0).max(200),
  effects: z.array(effectSchema).max(6),
  /** W1: hazards are open names (the world's own, matched to a kind's vulnerability by name). */
  risks: z.array(z.strictObject({ hazard: z.string().trim().min(1).max(40), note: z.string().max(160) })).max(4),
});
/** Stream A (E14, E15): the ruling names the codex kind: an existing kind id, or a new kind entry (and any made resources it needs). */
const rulingKindFields = { kind: codexId.nullable(), newKind: kindDraftSchema.nullable(), newResources: z.array(resourceDraftSchema).max(3).nullable() };
/** What the engine accepts (rules recorded before the kind fields simply lack them). */
export const worldRulingSchema = worldRulingBase.extend({ kind: rulingKindFields.kind.optional(), newKind: rulingKindFields.newKind.optional(), newResources: rulingKindFields.newResources.optional(),
  /** Wave 13 (profile v15): techniques an exploration makes known (explore rulings only; others ignore them). */
  newTechniques: z.array(techniqueDraftSchema).max(2).nullable().optional() });
/**
 * Wave 4 (E29): what the provider is asked for. Every field is required (nullable), as strict structured output needs.
 * Effect kinds are the physical kinds the validator accepts (an enum), and targets, holdings, capacity and costs are
 * described exactly as the validator reads them, so a valid ruling is the easy one to write. The engine still parses
 * recorded answers with the open `worldRulingSchema` (older shapes wrote any effect kind).
 */
export const effectProviderSchema = effectSchema.extend({
  kind: z.enum(physicalEffectKinds).describe('capacity: people or goods a place holds; condition: percent of condition gained or lost; yield, storage: of a resource at the place; stock: goods gained (+) or given up (-) by the sponsor\'s household; duration: seasons; risk; skill: in a teaching ruling only, the level a learner reaches.'),
  target: z.string().max(90).nullable().describe('null or "self": the place this action builds or works on. A place id from the view: that place. For a stock effect: null, or the sponsor\'s household id (the view\'s effectTargets.household); stock always goes to that household. For a skill effect: the learner\'s id. Never any other person or household.'),
  stock: z.string().max(40).nullable().describe('For stock, yield and storage effects: a resource id from the view\'s codex resources; else null.'),
});
const kindDraftProviderSchema = kindDraftSchema.extend({
  cost: kindDraftSchema.shape.cost.describe('Resources (codex resource ids) used up to build it. Work is `labor`, never a resource.'),
  capacity: kindDraftSchema.shape.capacity.describe('How many people it shelters (with relieves including "shelter") or how many units of goods it holds (with holds). A kind that relieves shelter needs capacity above 0.'),
  holds: kindDraftSchema.shape.holds.describe('Resource ids from the view\'s codex resources that it stores. Never people: people sheltered are `capacity` with relieves "shelter".'),
  operators: kindDraftSchema.shape.operators.describe('Workers it needs each season to run. A place people work to make something needs workers; one that only holds or shelters needs none.'),
  outputs: kindDraftSchema.shape.outputs.describe('What a season of running it makes (resource ids), food included. Outputs need workers or inputs, within the view\'s bounds.outputPerWorker per worker.'),
  inputs: kindDraftSchema.shape.inputs.describe('What a season of running it uses up (resource ids). Made resources need inputs; land resources can come from work alone.'),
  relieves: kindDraftSchema.shape.relieves.describe('Physical shortfalls it relieves: shelter needs capacity above 0; food needs food in outputs or holds.'),
});
export const worldRulingProviderSchema = worldRulingBase.extend({
  cost: z.strictObject({ stocks: z.array(z.strictObject({ stock: stockSchema.describe('A codex resource id. Work is `labor`, never a stock.'), amount: z.number().int().min(0).max(60) })).max(6), labor: z.number().int().min(0).max(40) }),
  effects: z.array(effectProviderSchema).max(6),
  kind: rulingKindFields.kind, newKind: kindDraftProviderSchema.nullable(), newResources: rulingKindFields.newResources,
  newTechniques: z.array(techniqueDraftSchema).max(2).nullable().describe('For an exploration only: what some material found there can become, as techniques; else null.'),
});
export type WorldRuling = z.infer<typeof worldRulingSchema>;
export const worldTurnSchema = z.strictObject({
  events: z.array(eventSchema).max(2),
  note: z.string().max(200),
  /** Stream A: revisions the world makes when the run monitor asks for a correction (section 3b.4). */
  corrections: z.array(correctionSchema).max(3).nullable().optional(),
});
/** Stream A: the provider asks for every field (nullable), as strict structured output needs. */
export const worldTurnProviderSchema = z.strictObject({
  events: z.array(eventSchema.extend({ reach: z.enum(['exposed', 'all', 'none']).nullable(), damage: z.number().min(0).max(1).nullable(),
    effects: eventSchema.shape.effects.unwrap(), arrivals: eventSchema.shape.arrivals.unwrap(),
    trade: z.strictObject({ wants: z.array(codexId).max(4), offers: z.array(codexId).max(4), seasons: z.number().int().min(1).max(8),
      prices: z.array(z.strictObject({ want: codexId, offer: codexId, per: z.number().min(.1).max(10) })).max(4).nullable() }).nullable(),
    discovery: eventSchema.shape.discovery.unwrap(), technique: techniqueDraftSchema.nullable() })).max(2),
  note: z.string().max(200),
  corrections: z.array(correctionSchema).max(3).nullable(),
});
/** Stream A (W8): the provider shape for a world-described terrain at founding. */
/** Wave 13: `techniques` is asked for as a required, nullable field (strict structured output). */
export const worldTerrainSchema = terrainSpecSchema.extend({ techniques: z.array(techniqueDraftSchema).max(8).nullable() });
export type WorldTurn = z.infer<typeof worldTurnSchema>;
export const narratorSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().min(1).max(1400),
  cites: z.array(recordId).max(12),
});
export type Narration = z.infer<typeof narratorSchema>;

// ---------------------------------------------------------------- state records

export type Owner = { kind: 'person' | 'household'; id: string };
export type When = { year: number; season: number };
export type Skill = { level: number; teacher: PersonId | null; year: number;
  /** P14 (wave 9, profile v11): years of practice at the current level, and the last year practised (credited once a year). */
  practice?: number; practiced?: number };
export type PromiseRecord = { to: PersonId[]; text: string; thread: string | null; year: number; kept: boolean | null };
export type Handover = { from: PersonId; seat: SeatId; year: number; message: string; promises: string[]; openMatters: string[]; values: string[] };
export type Person = {
  id: PersonId; name: string; born: number; household: string; seat: SeatId | null; parents: PersonId[]; children: PersonId[];
  alive: boolean; died: number | null; roles: string[]; values: string[]; temperament: string;
  /** 1 for founders and adults present at founding; 1 + the highest parent generation for anyone born later. */
  generation?: number;
  /** Year the person left the settlement (not alive, not dead). */
  left?: number | null;
  /** A seat holder whose death has been rolled gets one last turn to hand over. */
  dying?: boolean;
  /** P10 (wave 7, profile v9 on): the household a person present at the founding belonged to then (children raised there count it as kin). */
  origin?: string;
  /** Stream B: behavior traits as descriptions (never numbers the model obeys), and where they came from. */
  traits?: PersonTraits;
  influences?: Influence[];
  /** Stream B: see `PersonAgency` in the Stream B section (partner, yearly review, initiative year, formation, naming). */
  agency?: PersonAgency;
  skills: Record<string, Skill>;
  memory: {
    relationships: Record<PersonId, number>;
    notes: { kind: 'hope' | 'grudge' | 'promise'; text: string; about: PersonId | null; year: number }[];
    openMatters: string[];
    events: string[];
    feedback: { year: number; season: number; text: string }[];
    inbox: { from: PersonId; text: string; tone: 'warm' | 'neutral' | 'cold'; year: number; season: number }[];
    stances: Partial<Record<Verb, 'agree' | 'oppose'>>;
    promises?: PromiseRecord[];
    handover?: Handover | null;
  };
};
export type Seat = { id: SeatId; holder: PersonId | null; heir?: PersonId | null;
  /** The holder's latest handover words, passed to the next holder at succession. */
  handover?: { heir: PersonId | null; message: string; promises: string[]; year: number } | null;
  history: { holder: PersonId; from: number; to: number | null; reason: string }[] };
export type Household = { id: string; name: string; members: PersonId[]; stocks: Stocks; home: string | null; zone: string; unmet: number;
  /** Short seasons so far this year (births, deaths and departures read it). */
  shortSeasons?: number;
  /** Stream A (H2, wave 2): the household's own labour plan, set by its voice (see `LabourPlan` in the Stream A section). Absent: the day-0 default (Law, counted). */
  labour?: LabourPlan;
  /** Stream A (wave 3): plan targets the household was told are not workplaces (their hands go to the day-0 default), so it is told once. */
  labourDropped?: string[];
  /** P13 (wave 9, profile v11): when and how a household formed after the founding (residents' own move, the Law's split, or newcomers). */
  founded?: { year: number; by: 'residents' | 'law' | 'arrival'; from: string | null };
  /** P13 (wave 9, profile v11): the year since which the household has held more people than the split bound, with nobody leaving it by their own move. */
  crowdedSince?: number | null;
  /** Wave 13 (T2 to T5, profile v15): per technique, the share of last season's use the household's held product covered (0 to 1), and what it used. */
  techniques?: Record<string, { cover: number; used: number }> };
export type Zone = { id: string; name: string; center: [number, number]; exposure: number; slots: number; description: string; claimedBy: string[] };
export type HistoryLine = {
  year: number; season: number;
  kind: 'planned' | 'built' | 'partial' | 'failed' | 'rule' | 'maintained' | 'lapsed' | 'damaged' | 'survived' | 'repaired' | 'denied' | 'abandoned' | 'repurposed' | 'claimed' | 'event'
    /** Stream A: a planned site that cannot start yet; the text names what it waits on. */
    | 'stalled' | 'resumed';
  text: string; threads: string[]; project?: string; rule?: string; event?: string;
  odds?: { success: number; partial: number; failure: number }; rolled?: 'success' | 'partial' | 'failure'; roll?: number;
};
export type Place = {
  id: string; name: string; purpose: string; archetype: Archetype; zone: string; position: [number, number];
  capacity: number; condition: number; status: PlaceStatus; exposure: number;
  owners: Owner[]; builders: PersonId[];
  maintainers: { by: Owner; agreement: string | null; from: number; to: number | null; person?: PersonId | null }[];
  access: string | null; holdings: Partial<Stocks>; yield: Partial<Stocks>;
  built: number | null; project: string | null; history: HistoryLine[];
  /** Stream A: the codex kind id the place was built as (absent on rules '3' saves and on unruled planned sites). */
  kind?: string;
  /** Stream A: output shares by owner household (fractions), from the build terms (Stream C's ownershipFromTerms). */
  shares?: Record<string, number> | null;
  /** Stream A: what the place actually produced, by era index (land regrowth and gathering are never recorded here). */
  produced?: Record<string, Partial<Stocks>>;
  /** E44 (wave 14, profile v16): wear a kept place has taken this year, held until the year's upkeep mends it. */
  wearDue?: number;
  /**
   * Wave 4: set when a planned site is abandoned before any work started (never ruled, ruled infeasible, folded into
   * another site, or left stalled). Its history says why; the map need not draw it.
   */
  neverStood?: boolean;
  /** W13b (wave 13): what each household has given to build, repair or repurpose this place, by household (cumulative). */
  contributions?: Record<string, Contribution>;
};
export type ThreadMessage = { id: string; from: PersonId; kind: Reply['kind'] | 'open' | 'message' | 'engine'; text: string; year: number; season: number; revision: number };
export type ReopenCondition = { kind: 'withdrawal_denied'; place: string } | { kind: 'damage'; place: string } | { kind: 'shortage'; household: string } | { kind: 'raised' };
export type Thread = {
  id: string; topic: string; kind: 'action' | 'claim' | 'talk'; tier: Tier;
  status: 'open' | 'agreed' | 'refused' | 'parked';
  proposer: PersonId; parties: PersonId[]; awaiting: PersonId[];
  responses: Record<PersonId, Reply['kind']>;
  revisions: { n: number; by: PersonId; terms: ActionTerms | null; year: number; season: number }[];
  rounds: number; reopenings: { era: number; count: number }; reopen: ReopenCondition[];
  places: string[]; opened: When; closed: When | null; charge: number;
  recent: ThreadMessage[]; messageCount: number;
  produced: { project?: string; rule?: string; place?: string } ;
  claimants?: PersonId[];
  /** World minute (season) of the thread's last round: a thread gets at most one round per season. */
  lastRound?: number;
  /** World minute at which the pacing governor last deferred this thread (counted once per season). */
  deferredAt?: number;
  /** Stream B (G5): rounds run in the season `minute` (consequential and contested threads may run several a season). */
  seasonRounds?: { minute: number; count: number };
  /** Stream B: the proposer's reason for the initiative and what it cited (checked against their own records). */
  why?: WhyRecord | null;
  /** Stream C (H1, wave 2): what the thread decides under the constitution (absent: read from its latest terms). */
  scope?: ConstitutionScope;
  /** W13b (wave 13): what each household's voice pledged to the work in this thread, by household (the latest pledge stands). */
  pledges?: Record<string, PledgeRecord>;
  /** W13b (wave 13): the office the proposer acts in for the whole settlement (checked when the thread opened). */
  office?: string | null;
};
/** W13b (wave 13): a household's pledge to a joint undertaking, who made it and when. */
export type PledgeRecord = Pledge & { by: PersonId; year: number; season: number };
/** W13b (wave 13): what a household actually gave to a project or place: stocks paid, and hand-seasons of work. */
export type Contribution = { stocks: Record<string, number>; hands: number };
export type SettlementRule = {
  id: string; kind: 'access' | 'ownership' | 'sharing' | 'succession' | 'agreement' | 'custom' | 'role'
    /** Stream C (H1, wave 2): a compiled change to the decision procedure. */
    | 'constitution'; text: string;
  /** True for a world fact the engine applies until residents decide otherwise. */
  engineDefault?: boolean;
  /** Stream C: the world's compiled form of the rule's text, in effect once every party has accepted it. */
  compiled?: CompiledRule | null;
  /** Stream C: the compilation's progress (absent for rules that need none), and each time a compiled effect fired. */
  compile?: CompileState;
  applied?: RuleApplication[];
  terms: RuleTerms | null; parties: PersonId[]; places: string[]; zone: string | null; start: number; end: number | null; thread: string | null;
  revisions: { year: number; season: number; thread: string | null; text: string }[];
};
export type SettlementProject = {
  id: string; verb: Verb; object: string; sponsor: PersonId; people: PersonId[]; terms: ActionTerms; thread: string | null;
  status: 'awaiting_ruling' | 'infeasible' | 'stalled' | 'building' | 'succeeded' | 'partial' | 'failed'
    /** Stream A: folded into an earlier stalled build of the same kind (`resumes`), or left untouched too long while stalled. */
    | 'merged' | 'abandoned';
  key: string; ruling: { source: 'provider' | 'scripted' | 'template'; ruling: WorldRuling; adjusted: WorldRuling['odds'] } | null;
  rejections: number; place: string | null; remaining: number; started: When | null; finished: When | null;
  roll: number | null; outcome: 'success' | 'partial' | 'failure' | null;
  /** Set by a fork-from-here change: the outcome replaces the roll. */
  forced?: 'success' | 'partial' | 'failure';
  /** Stream A: the codex kind the ruling named. */
  kind?: string;
  /** Stream A: why a stalled build waits, since when, and when someone last touched it. */
  stall?: ProjectStall | null;
  /** Stream A: the stalled project this one resumed (status 'merged'). */
  resumes?: string | null;
  /**
   * E29 (wave 4): the validator's problems with the world's last answer for this project and that answer, shown in the
   * next ruling view so the world can repair it; `repairs` counts the repair asks made (Law `rulingRepairs`).
   */
  rejected?: { problems: string[]; answer: WorldRuling; scene: number } | null;
  repairs?: number;
  /** W13b (wave 13): pledges carried from the agreed thread, by household. */
  pledges?: Record<string, PledgeRecord>;
  /** W13b (wave 13): what each household gave (stocks when the work started, hands each season), by household. */
  contributions?: Record<string, Contribution>;
  /** W13b (wave 13): hands given this season (`minute`), for the seasons of work they add (J3). */
  handsThisSeason?: { minute: number; hands: number };
  /** W13b (wave 13): the office the work was proposed in, for the whole settlement. */
  office?: string | null;
};
export type SettlementEventRecord = {
  /** Open-ended event kind (Stream A, W1): the world names it. */
  id: string; kind: string; zone: string | null; severity: number; text: string; year: number; season: number;
  places: { place: string; result: 'damaged' | 'survived' | 'destroyed'; roll: number; chance: number }[]; people: PersonId[];
};
export type RulingTemplate = { key: string; ruling: WorldRuling; source: 'provider' | 'scripted'; year: number; uses: number;
  /** Stream A: the codex kind this cached ruling builds or repairs. */
  kind?: string };
/** Trigger kinds that bring residents back. Each wake records its kind for the trigger-usefulness report. */
export const triggerKinds = ['founding', 'completion', 'failure', 'damage', 'denied', 'shortage', 'infeasible', 'stalled', 'ruling', 'broken_promise', 'maintainer_death', 'succession', 'coming_of_age', 'death', 'inheritance',
  /** Stream A: upkeep could not be paid (O3: the parties decide whether a promise was broken), newcomers arrived, a stalled site was abandoned. */
  'upkeep', 'arrival', 'abandoned',
  /** Stream B: a newborn to name, a household asked for, a yearly review, a physical shortfall lasting two seasons or more. */
  'birth', 'partner', 'review', 'shortfall'] as const;
export type TriggerKind = typeof triggerKinds[number];
export type Wake = { person: PersonId; reason: string; subject: string | null; cause: string | null; kind?: TriggerKind; deferredAt?: number };
export type SettlementClock = { year: number; season: number };
export type SettlementSettings = { years: number; hazard: HazardLevel; voices: boolean; script: SettlementSetup['script'] | null; narrator?: boolean };
/** Stream A: `resource` limits the factor to one resource's gathering and output (null: every land resource). Kinds are open. */
export type Modifier = { kind: string; zone: string | null; factor: number; until: number; event: string; resource?: string | null };
export type SettlementState = {
  settings: SettlementSettings; versions: SettlementVersions; modifiers: Modifier[];
  /** Stream B: the behavior profile the run was created with (rules '4' and later). */
  profile?: ProfileRef;
  clock: SettlementClock; seats: Record<SeatId, Seat>; zones: Record<string, Zone>;
  wakes: Wake[]; lastReview: number; lastWorldTurn: number;
  /** Wave 10 (profile v12): `fortuneUsed` counts events of pure good fortune (no damage, no loss), paced against their own allowance. */
  events: { budget: number; used: number; fortuneUsed?: number };
  roundsThisSeason: number;
  thrift: boolean;
  counters: { rounds: number; seasons: number; residentTurns: number; rulingsRequested: number; rulingsFromTemplate: number; worldTurns: number; tooSmall: number; rejectedRulings: number;
    /** Season scenes (one scene may batch several quiet seasons). */
    batches?: number; autoAccepted?: number;
    /** Years in which at least one household went short. */
    shortYears?: number;
    /** E29 (wave 4): rulings re-asked with the validator's problems before the rejection counted toward a stall. */
    rulingRepairs?: number };
  /** Trigger-usefulness tally: how often each wake kind called a resident, and how often that turn changed state. */
  triggers?: Record<string, { wakes: number; changed: number }>;
  /** Phase 4: extra-voice turns (capped at 100 a century) and exempt turns for coming of age and handovers (50 a century). */
  voices?: { used: number; cap: number };
  exempt?: { used: number; cap: number };
  /** Resident decisions (turns) by era and by the deciding person's generation. */
  decisions?: { byEra: Record<string, number>; byGeneration: Record<string, number> };
  demography?: { births: number; deaths: number; departures: number; successions: number; comingOfAge: number };
  /** Era narrator output, keyed by era. */
  narrations?: Record<string, Narration>;
  /** The pacing governor: a per-season allowance of resident calls, set from the dollar envelope by the server. */
  governor?: Governor;
  /** Stream B: agency tallies and bookkeeping (see `AgencyState` in the Stream B section). */
  agency?: AgencyState;
  /** Stream A: zone resource pools and the economy monitor (rules '4'). */
  economy?: EconomyState;
  monitor?: MonitorState;
  /** Stream G (H3, wave 2): how often each Law fallback decided an outcome, by inventory row (see `FallbackTally`). */
  fallbacks?: Record<string, FallbackTally>;
  /** Stream C (H1, wave 2): the decision procedure (see `Constitution`). Absent: the day-0 default (`dayZeroConstitution`). */
  constitution?: Constitution;
};
/**
 * Pacing governor state. The server computes each season's allowance (resident calls) from the era's remaining dollars,
 * the seasons left in the era and the measured cost per resident call; the engine rations *when* turns happen within it.
 */
export type Governor = {
  /** World minute (season) the current allowance applies to. */
  season: number;
  allowance: number;
  /** Unused allowance carried from the previous season (capped at one season's allowance). */
  bank: number;
  /** Resident calls made this season, and consequential thread rounds this season. */
  used: number; consequential: number;
  /** The era envelope is spent: only contested, succession and crisis turns get calls. */
  exhausted: boolean;
  /** Totals for the study report. */
  seasons: number; allowanceTotal: number; allowanceMin: number; allowanceMax: number;
  deferrals: number; thriftSeasons: number; rationedSeasons: number; exhaustedSeasons: number; reviewsSkipped: number;
  /** Whether the current season has been rationed (counted once in rationedSeasons). */
  rationed: boolean;
};

// ---------------------------------------------------------------- scene input

export type CallResult<T> = { value?: T; error?: string; attempts: number[]; source: 'provider' | 'scripted';
  /** Wave 11: the reasoning effort the live call was sent with, and under hybrid reasoning the stakes that earned it low (the engine never reads them; replay is unaffected). */
  effort?: 'none' | 'low' | 'medium' | 'high'; stakes?: string[] };
export type BudgetNote = {
  thrift: boolean; era: number;
  /** Resident calls this season may make (pacing governor). Absent for unpaced runs. */
  allowance?: number;
  /** The era envelope is spent: very thrifty. */
  exhausted?: boolean;
};
export type SettlementInput = {
  kind: 'round' | 'season';
  turns: Record<string, CallResult<ResidentTurn>>;
  rulings: Record<string, CallResult<WorldRuling>>;
  worldTurn?: CallResult<WorldTurn>;
  narration?: CallResult<Narration>;
  /** Stream C: rule compilations, keyed by the compile request's key. */
  compilations?: Record<string, CallResult<RuleCompile>>;
  budget?: BudgetNote;
  /** A fork-from-here change, applied at the start of the fork's first scene. */
  fork?: ForkChange;
};

// ---------------------------------------------------------------- server route payloads (shared with the viewer)

export type PlaceSummary = Pick<Place, 'id' | 'name' | 'archetype' | 'zone' | 'position' | 'status' | 'condition' | 'capacity' | 'owners' | 'access' | 'built'> & { threads: number };
export type PlacesResponse = { revision: number; year: number; season: number; places: PlaceSummary[] };
export type Maintenance = { text: string; by: Owner; agreement: string | null; from: number; to: number | null };
export type PlaceThread = Pick<Thread, 'id' | 'topic' | 'status' | 'tier' | 'rounds' | 'parties'> & { significance: number; role: 'built' | 'rule' | 'claim' | 'other' };
export type PlaceDetail = { revision: number; place: Place; history: HistoryLine[]; maintenance: Maintenance[]; threads: PlaceThread[]; rule: SettlementRule | null };
/** A thread message as rebuilt from the journal, with the scene it was recorded in. */
export type ThreadEntry = ThreadMessage & { scene: number };
export type ThreadRevision = { n: number; by: PersonId; terms: ActionTerms | null; text: string; year: number; season: number };
export type ThreadDetail = { revision: number; thread: Thread; messages: ThreadEntry[]; revisions: ThreadRevision[]; produced: Thread['produced']; people: Record<PersonId, string> };
export type FoundersResponse = { founders: FounderProfile[] };

// ---------------------------------------------------------------- people, eras, moments and forks (phase 4 to 6 routes)

/** One person as the people panel shows them at a year. Dead people are included (alive: false) so family trees stay whole. */
export type PersonSummary = {
  id: PersonId; name: string; born: number; age: number; alive: boolean; died: number | null; generation: number;
  /** Year the person left the settlement (not alive, not dead); absent on older reads. */
  left?: number | null;
  household: string; householdName: string; seat: SeatId | null; roles: string[];
  values: string[]; temperament: string;
  skills: { name: string; level: number; teacher: PersonId | null; teacherName: string | null; year: number }[];
  parents: PersonId[]; children: PersonId[];
  /** Seats that currently name this person as heir. */
  heirTo: SeatId[];
};
export type SeatSummary = { id: SeatId; holder: PersonId | null; holderName: string | null; heir: PersonId | null; heirName: string | null; history: Seat['history'] };
export type HouseholdSummary = { id: string; name: string; zone: string;
  /** The household's home: its recorded home place, else the first standing dwelling it owns, else null. */
  home: string | null; members: PersonId[]; living: number; seat: SeatId | null;
  /** Every seat a living member holds (`seat` is the first): one household can come to hold several. Absent on older reads. */
  seats?: SeatId[]; food: number; short: boolean };
export type PeopleResponse = { revision: number; year: number; season: number; people: PersonSummary[]; seats: SeatSummary[]; households: HouseholdSummary[];
  /** World facts the engine applies when residents have not decided otherwise (for example who holds a seat when no heir is named). */
  defaults: SettlementRule[] };

export type EraHighlight = {
  record: string; kind: 'place' | 'thread' | 'rule' | 'event' | 'project' | 'succession' | 'birth' | 'death' | 'arrival' | 'departure';
  year: number; season: number; text: string; significance: number;
  /** True when the record traces to a resident decision (a thread or a solo initiative), false for world events and engine defaults. */
  decided: boolean;
};
export type EraSummary = {
  era: number; from: number; to: number; complete: boolean;
  /** Assembled locally from the records; always present. */
  title: string; summary: string; highlights: EraHighlight[];
  counts: { built: number; damaged: number; abandoned: number; rules: number; threads: number; births: number; deaths: number; successions: number; events: number };
  /** Optional era narrator text (one model call per era from the exempt pool), when the run has it. */
  narration: Narration | null;
};
export type ErasResponse = { revision: number; year: number; eras: EraSummary[] };

export const momentKinds = ['build', 'repair', 'damage', 'flood', 'abandon', 'gathering', 'dispute', 'succession', 'arrival', 'departure', 'birth', 'death', 'teaching'] as const;
export type MomentKind = typeof momentKinds[number];
export type MomentPlace = { id: string; name: string; archetype: Archetype; zone: string; position: [number, number];
  before: { status: PlaceStatus; condition: number } | null; after: { status: PlaceStatus; condition: number } | null };
export type MomentPerson = { id: PersonId; name: string; household: string; part: 'speaker' | 'party' | 'builder' | 'owner' | 'heir' | 'outgoing' | 'newcomer' | 'subject' };
export type MomentLine = { from: PersonId; name: string; kind: ThreadMessage['kind']; text: string; year: number; season: number; thread: string };
export type Moment = {
  /** Stable id: the record id plus the scene it happened in. */
  id: string; kind: MomentKind; record: string; scene: number; year: number; season: number; title: string;
  places: MomentPlace[]; people: MomentPerson[]; lines: MomentLine[];
  thread: string | null; event: string | null; project: string | null;
  /** Suggested animation length; templates run 3 to 8 seconds. */
  durationMs: number;
};
export type MomentsResponse = { revision: number; year: number | null; record: string | null; moments: Moment[] };
/** Lightweight moment markers for the year slider: every moment up to the scene, without places, people or lines. */
export type MomentMarker = Pick<Moment, 'id' | 'kind' | 'record' | 'scene' | 'year' | 'season' | 'title'>;
export type MomentIndexResponse = { revision: number; markers: MomentMarker[] };

/** What a fork from a scene may change. Each change is recorded in the fork's first scene input, so the fork replays exactly. */
export const forkChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('founder'), person: personIdSchema,
    values: z.array(shortText(80)).max(4).optional(), temperament: z.string().trim().max(120).optional(),
    skills: z.array(z.strictObject({ name: shortText(40), level: z.number().int().min(0).max(5) })).max(6).optional(),
    /** Stream B founder swap: `replace` swaps the whole founder (name, values, temperament, traits, skills; memories and grudges cleared). */
    replace: z.boolean().optional(), name: shortText(40).optional(),
    traits: z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(160)).optional() }),
  z.strictObject({ kind: z.literal('hazard'), hazard: z.enum(hazardLevels) }),
  z.strictObject({ kind: z.literal('outcome'), project: recordId, outcome: z.enum(['success', 'partial', 'failure']) }),
  z.strictObject({ kind: z.literal('thread'), thread: recordId, status: z.enum(['agreed', 'refused']) }),
]);
export type ForkChange = z.infer<typeof forkChangeSchema>;
export type ForkOptions = {
  revision: number; year: number; season: number;
  people: { id: PersonId; name: string; seat: SeatId | null; values: string[]; temperament: string; skills: { name: string; level: number }[] }[];
  hazard: HazardLevel;
  projects: { id: string; object: string; status: SettlementProject['status']; odds: WorldRuling['odds'] | null }[];
  threads: { id: string; topic: string; status: Thread['status']; tier: Tier }[];
};

// ---------------------------------------------------------------- scenarios (phase 6)

/** A starter scenario: starting conditions only (founders, terrain, hazard, horizon). Nothing in it scripts what happens. */
export type Scenario = { id: string; title: string; description: string; variant: 'riverbank'; setup: SettlementSetup };
export type ScenariosResponse = { scenarios: Scenario[] };
/** Why a live run paused: its dollar hard stop, an era envelope (and reserve) spent, the request allowance, or the provider. */
export const pauseReasons = ['spend_cap', 'envelope', 'request_cap', 'provider', 'viewer'] as const;
export type PauseReason = typeof pauseReasons[number];

// ================================================================================================================
// Stream sections. Each stream appends ONLY inside its own section below (use Edit, never rewrite this file).
// Shared types above may gain optional fields that point into a section; announce any change to a shared type.
// ================================================================================================================

// ==== Stream A: codex
// The world codex (docs/plan-v3.md section 3): entries the world agent writes once per new thing, validated, stored
// in run state and replayed exactly. They live in four World registers (packages/sim/reducer.ts `registers`):
// codexResources, codexKinds, codexTechniques, and codexRevisions (the version log, one entry per change).

export type Shortfall = typeof shortfalls[number];
export type Hazard = typeof hazards[number];
/** The 10 archetypes stay only as render families for the viewer; kinds are open. */
export const renderFamilies = archetypes;
export type RenderFamily = Archetype;
export type ResourceAmount = { resource: ResourceId; amount: number };
/** A resource (E1, E2, E4, E5): where it is found, how fast it regrows, how much one worker gathers, and how fast it spoils. */
export type Resource = {
  id: ResourceId; name: string;
  /** Zone ids where it can be gathered; empty when it is only made. */
  zones: string[];
  /** Units regrown per zone per season (only land resources regrow). */
  regrowth: number;
  /** Fraction of a household's holding lost per season (places that hold it prevent their kind's `preserves` share). */
  spoilage: number;
  /** Most a zone holds (land resources), and units one worker gathers per season, spring to winter. */
  pool?: number; wild?: number[];
  /** Project, thread or record that created the entry ('founding' for the terrain's set). */
  createdBy: string; version: number; description?: string;
};
/** A kind of place (E3, E7 to E14, P3, W4): what it costs, needs, makes and protects against. */
export type KindEntry = {
  id: string; name: string; renderFamily: RenderFamily;
  cost: ResourceAmount[]; labor: number; seasons: number;
  /** Per-year upkeep, and condition lost per season to wear. */
  upkeep: ResourceAmount[]; wear: number;
  capacity: number;
  /** Resources a place of this kind can hold, and the fraction of their spoilage it prevents. */
  holds: ResourceId[]; preserves?: number;
  /** Workers needed each season to run it (0: runs untended). */
  operators?: number;
  /** Per-season inputs and outputs; outputs scale by `seasonal` (spring to winter) when present. */
  inputs: ResourceAmount[]; outputs: ResourceAmount[]; seasonal?: number[] | null;
  relieves: Shortfall[];
  /** Skills that improve the odds of building it (A10). */
  skills?: string[];
  /** Damage multiplier per hazard name (0 = immune, 1 = baseline). Event kinds are open strings. */
  vulnerability: Record<string, number>;
  /** Condition a successful repair restores. */
  repair?: number | null;
  /** Project, thread or record that created it ('founding' for the terrain's camp). */
  createdBy: string; version: number; description?: string;
};
/** A technique (section 3a): what it unlocks, and which kinds or skills it improves. */
export type Technique = { id: string; name: string; unlocks: string[]; improves: { kinds: string[]; skills: string[] }; createdBy: string; version: number; description?: string;
  /** Wave 13 (profile v15): the world-written numbers (absent on entries written before them). */
  product?: string; inputs?: ResourceAmount[]; yields?: number; perWorker?: number; madeAt?: RenderFamily; skills?: string[]; effects?: TechniqueEffect[] };
/** A physical event effect, bounded by severity caps (a law). Open-ended event kinds replace the fixed eight (W1, W2). */
export type EventEffect = {
  kind: 'resource' | 'condition' | 'modifier' | 'arrival' | 'departure';
  resource?: ResourceId | null; zone?: string | null; amount?: number | null; seasons?: number | null; factor?: number | null; text?: string;
};
/** One change to a codex entry: new, revised by a world correction, or retired. */
export type CodexRevision = {
  id: string; entry: { register: 'codexResources' | 'codexKinds' | 'codexTechniques'; id: string }; version: number;
  change: 'created' | 'corrected' | 'retired'; by: string; reason: string; year: number; season: number;
  /** The entry's numbers before a correction (absent for created entries). */
  before?: unknown;
};
/** Zone resource pools, and a pending world correction requested by the monitor. */
export type EconomyState = {
  pools: Record<string, Record<ResourceId, number>>;
  correction: { reason: string; metric: string; value: number; requested: When; kinds: string[];
    /** E22 (wave 2): 'treadmill' when one action on one kind dominates, or one resource blocks most stalled builds; 'bounds' (or absent) for the E20 bounds. */
    trigger?: 'bounds' | 'treadmill'; resources?: ResourceId[] } | null;
  /** Seeded rotation offset for shortage withdrawals (O5). */
  rotation: number;
  /** Last season's places that ran short of inputs (or hands), with what they lacked. */
  short?: Record<string, string[]>;
  /** E12: outsiders the world described who are here to trade (until the season counter passes `until`). */
  outsiders?: Outsiders[];
  /** E23 (wave 2): who wrote the founding conditions: the world (a recorded `terrainSpec`), or a preset's fallback numbers (counted once). */
  founding?: { source: 'world' | 'preset'; counted: boolean };
  /** E22 (wave 2): physical initiatives (projects) by the year they were first ruled on, kept for the treadmill monitor's window. */
  initiatives?: { project: string; year: number }[];
  /** E40 (wave 13, profile v15): household-seasons that ended short of food, and all household-seasons, by year (the last few years). */
  hunger?: Record<string, { short: number; of: number }>;
};
/** Visiting traders a world event brought: what they want and offer, where (null: anywhere), and until when. */
export type Outsiders = { event: string; kind: string; zone: string | null; wants: ResourceId[]; offers: ResourceId[]; until: number;
  /** Wave 13 (profile v15): units of `offer` they give for each unit of `want` they receive. */
  prices?: { want: ResourceId; offer: ResourceId; per: number }[] };
/** The run monitor (section 3b.4): sane-bound breaches, and whether a correction fixed them. */
export type MonitorState = {
  breaches: { year: number; season: number; metric: string; value: number; low: number; high: number; corrected: boolean; revision?: string;
    /** Wave 3: the codex revisions the world's correction made for this breach (each touches the breached metric's resources or kinds). */
    changed?: string[] }[];
  last: { year: number; foodPerPerson: number; totals: Record<ResourceId, number> } | null;
};
/** A stalled build: what it waits on, since when, and when it was last touched (abandoned after a law number of years). */
export type ProjectStall = { reason: string; waitingOn: ResourceId[]; since: When; touched: When };
/**
 * H2 (wave 2): a household's labour plan. Each entry puts a share of the household's workers on a target: a land
 * resource id (they gather it) or a place id the household keeps or owns (they tend it). Shares are coarse words
 * (A6): some / most / all of the hands still free when the entry is reached, in the order the household wrote them.
 * The resident-turn field `labour` (Stream B) sets it for the resident's own household when they hold its voice.
 */
export const labourShares = ['some', 'most', 'all'] as const;
export const labourEntrySchema = z.strictObject({ target: z.string().trim().min(1).max(90), share: z.enum(labourShares) });
export const labourPlanSchema = z.array(labourEntrySchema).max(8);
export type LabourEntry = z.infer<typeof labourEntrySchema>;
export type LabourPlan = LabourEntry[];
/**
 * What `labourOptions(world, house)` lists for the view: targets only, never a recommendation. Wave 3: each target says,
 * as a plain physical fact, what one worker there yields this season (`perWorker`, from the codex and the zone pools,
 * modifiers and the place's condition included), and how much is left to gather (`left`, resources) or what a season
 * of work there takes (`takes`, places). A place is listed only when it is a workplace: its kind needs workers and makes
 * something. A store or a shelter is not.
 */
export type LabourOption = { target: string; kind: 'resource' | 'place'; name: string; zones?: string[]; workers?: number;
  perWorker: ResourceAmount[]; left?: number; regrows?: number; takes?: ResourceAmount[]; season: number };
/**
 * Wave 3: a household's food for the coming season as a plain fact: what its labour (plan or day-0 default) gathers and
 * its places make, what its members eat, what it holds, and what spoils, so `net` is the change in its food stock.
 */
export type FoodBalance = { season: number; held: number; gathered: number; produced: number; eaten: number; spoiled: number; net: number;
  /** Wave 4: the food held when the season ends, what its members will go short by, and whose plan this is (theirs, or the day-0 default). */
  endsWith: number; shortBy: number; plan: 'yours' | 'default' };
/** The resources of a terrain, as codex entries. */
export const initialResources = (resources: ResourceDraft[]): Resource[] => resources.map(item => ({ id: item.id, name: item.name, zones: [...item.zones],
  regrowth: item.regrowth, spoilage: item.spoilage, pool: item.pool, wild: [...item.wild], createdBy: 'founding', version: 1, description: item.description }));

// ==== Stream B: agency
// Behavior profiles: every prompt and trait description as versioned data (packages/scenarios/profiles/<id>.json,
// archived versions as <id>@<version>.json). A run records the profile id and version it used.

export type ProfileRef = { id: string; version: string };
export const behaviorProfileSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  version: z.string().regex(/^[a-z0-9.-]{1,20}$/),
  description: z.string().max(400),
  residentInstructions: z.string().min(1),
  worldRulingInstructions: z.string().min(1),
  worldTurnInstructions: z.string().min(1),
  narratorInstructions: z.string().min(1),
  /** Stream C's rule compiler prompt (empty until it exists). */
  compilerInstructions: z.string(),
  /** W8: the world's instructions for writing a terrain from the player's one-line description (absent before v3). */
  terrainInstructions: z.string().min(1).optional(),
  /** Trait name -> how to describe it in a view (descriptions, never numbers). */
  traitDescriptions: z.record(z.string().max(40), z.string().max(400)),
  /** Stream A (wave 2): the world's instructions for founding conditions, if the profile carries them. */
  foundingInstructions: z.string().min(1).optional(),
  /**
   * L4 (wave 2, v4 and later): per-person variety beyond the persona text. Each resident's reasoning effort is drawn once,
   * by the run seed and their id, from `efforts`, and recorded on the person (`PersonAgency.style`).
   */
  residentVariety: z.strictObject({ efforts: z.array(z.enum(['low', 'medium', 'high'])).min(1).max(6) }).optional(),
});
export type BehaviorProfile = z.infer<typeof behaviorProfileSchema>;
/** Trait name -> a short description ("slow to trust strangers"). */
export type PersonTraits = Record<string, string>;
/** Where a value, temperament or trait came from: "values from Ari; fairness learned from Bryn". */
export type Influence = { from: PersonId; what: string; year: number };
/** A checked `why`: the kind and reference it cited, and whether the reference is one of the proposer's own records. */
export type WhyRecord = { text: string; kind: WhyKind | null; ref: string | null; valid: boolean };
/** Per-person agency bookkeeping (all optional; absent for rules '3' saves). */
export type PersonAgency = {
  /** P4: the person they made a household with (by both asking), and whom they have asked. */
  partner?: PersonId | null; asked?: PersonId | null;
  /** P10 (wave 7, profile v9 on): how the partnership formed: both asked, or the Law paired two single adults who had chosen nobody. */
  partnerBy?: 'asked' | 'law';
  /** G2: the year of their last yearly review (any call in a year counts) and of their last initiative. */
  reviewed?: number; initiated?: number;
  /** W13b (wave 13): told once that a household's labour plan is set by the person who speaks for it. */
  labourTold?: boolean;
  /** P8: the year their values, temperament and traits formed (founders: 0), and how. */
  formed?: number; formedBy?: 'turn' | 'law' | 'setup';
  /** P7: the parent who named them. */
  namedBy?: PersonId | null;
  /** A: the minute the engine last re-asked after a too-small initiative (once a season). Unused from wave 2 (the world judges the five-year test). */
  reprompted?: number;
  /** L4 (wave 2): the reasoning effort this person's calls use, drawn once by seed from the profile's `residentVariety` and recorded here. */
  style?: { effort: ResidentEffort };
};
export type ResidentEffort = 'low' | 'medium' | 'high';
/** Run-level agency tallies: initiatives and how many cited the resident's own records, yearly reviews, shortfall streaks. */
export type AgencyState = {
  initiatives: number; cited: number; citedBy: Partial<Record<WhyKind, number>>;
  /** Initiatives by people without a seat. */
  seatless: number;
  /** Yearly reviews: folded into another call, or standalone from the people line (and its cap). */
  reviews: { folded: number; standalone: number; cap: number;
    /** Wave 10 (profile v12): standalone reviews charged in `year` (the people line is a yearly rate from v12, see `peopleLine`). */
    year?: number; thisYear?: number };
  /** Household -> shortfall kind -> consecutive seasons (G2: two or more wakes the household). */
  streaks: Record<string, Record<string, number>>;
  households: number; formations: { turn: number; law: number }; named: number;
};

// ==== Stream C: rules & governance
// A resident rule, custom or institution in plain language is compiled by one world call into a small checkable
// form, shown to the thread's parties, and in effect only once they all accept it. Compiled effects may move
// stocks, grant or hold a seat, change access, or change teaching speed. Never trust, relationships or choices.

/**
 * The only effect kinds a compiled rule may have. Field use per kind (every other field null):
 * - stock_move (each season), stock_move_yearly (once a year), stock_move_once (once, when accepted): `amount` units of
 *   `resource` from `from` to `to`. `from` and `to` are a household id or a place id; a null `from` means each household
 *   of the rule's parties.
 * - seat_grant: `from` names the seat (null: a new seat), `to` the person who holds it.
 * - seat_hold: `from` names the seat (null: a new seat), kept vacant for the residents to fill.
 * - seat_remove: `from` names the seat; its holder steps down and the seat ends.
 * - access: who may take `resource` from `place` each season: `to` a household (null: every household), `amount` the
 *   fraction of the holding (0 to 1). Owners not named keep their access; an owner named is limited too.
 * - teaching_speed: `skill` (null: every skill), `amount` the speed factor for teaching.
 */
/**
 * Wave 10 (profile v12) adds `labour` (a household commits whole hands each season to a workplace: `from` the household,
 * null for each party household; `place` the workplace; amount the hands) and `upkeep` (a household pays a share of a
 * place's yearly upkeep: `from` the household, null for each party household; `place`; amount the fraction from 0 to 1).
 * Runs before v12 refuse them.
 */
export const compiledEffectKinds = ['stock_move', 'stock_move_yearly', 'stock_move_once', 'seat_grant', 'seat_hold', 'seat_remove', 'access', 'teaching_speed', 'labour', 'upkeep'] as const;
export type CompiledEffectKind = typeof compiledEffectKinds[number];
export const compiledEffectSchema = z.strictObject({ kind: z.enum(compiledEffectKinds), from: z.string().max(90).nullable(), to: z.string().max(90).nullable(),
  resource: z.string().max(40).nullable(), amount: z.number().min(-200).max(200).nullable(), place: z.string().max(90).nullable(), skill: z.string().max(40).nullable() });
export type CompiledEffect = z.infer<typeof compiledEffectSchema>;
export type CompiledRule = {
  who: string; what: string; amount: string; when: string; breach: string;
  effects: CompiledEffect[];
  /** Parties who have accepted the compiled form; it takes effect when every party has. */
  acceptedBy: PersonId[];
  /** H1 (wave 2): the change to the decision procedure, if the text makes one (decided under the `constitution` scope). */
  constitution?: ConstitutionChange | null;
};
/**
 * Where a rule's compilation stands. pending: awaiting the world call (`key` in SettlementInput.compilations);
 * shown: compiled and put to the parties as a thread revision (`thread`, `revision`); accepted: in effect;
 * empty: compiled with no enforceable effect (a record only); rejected: the world's form broke the limits (`reason`);
 * failed: the world call failed too often; superseded: a later revision replaced it.
 */
export type CompileState = {
  status: 'pending' | 'shown' | 'accepted' | 'empty' | 'rejected' | 'failed' | 'superseded';
  key: string; attempts: number; text: string; sponsor: PersonId;
  thread: string | null; revision: number | null; reason: string | null; requested: When; accepted: When | null;
  /** The compiled form put to the parties (it replaces `SettlementRule.compiled` once they all accept). */
  proposal: CompiledRule | null;
};
/** One time a compiled effect fired (Stream G's "institutions matter" gate reads this). */
export type RuleApplication = { year: number; season: number; effect: CompiledEffectKind; place: string | null; resource: string | null; amount: number | null;
  from: string | null; to: string | null; seat: SeatId | null; breach: boolean };
/**
 * H1 (wave 2): the settlement's constitution, the decision procedure itself. Residents change it only by a compiled rule
 * of kind `constitution` that passes under the current constitution's own `constitution` scope. Day 0 reproduces the
 * old fixed procedure and every field still at day 0 is listed in `defaults` (Law fallback rows K1..K8, counted with
 * `countFallback` each time a default decides something).
 *
 * Scopes (what a decision is about):
 * - household: an action that touches only the proposer's own household (and people named in it);
 * - shared: an action that touches other households' people, places or zones;
 * - rules: setting or changing a rule, custom, agreement or institution;
 * - seats: creating, removing or filling a seat, and voice petitions;
 * - petition: a household with no voice asking for one (a new seat for one of its members), when `petitions` is on;
 * - constitution: changing this constitution.
 */
export const constitutionScopes = ['household', 'shared', 'rules', 'seats', 'petition', 'constitution'] as const;
export type ConstitutionScope = typeof constitutionScopes[number];
/**
 * Who decides a scope. parties: the people the action touches (their voices); seats: every living seat holder;
 * households: one voice per household; adults: every living adult; group: the members of `group`.
 */
export const deciderKinds = ['parties', 'seats', 'households', 'adults', 'group'] as const;
/**
 * How many of the deciders must accept. all: every one (a decline from any refuses a routine thread, as at day 0);
 * majority: more than half of those who answered, once at least half have answered; share: at least `share` (0..1) of
 * the deciders; office: the holder of `office` alone decides.
 */
export const thresholdKinds = ['all', 'majority', 'share', 'office'] as const;
export const consentRuleSchema = z.strictObject({
  deciders: z.enum(deciderKinds), group: z.string().max(60).nullable(), threshold: z.enum(thresholdKinds),
  share: z.number().min(0).max(1).nullable(), office: z.string().max(60).nullable(),
});
export type ConsentRule = z.infer<typeof consentRuleSchema>;
/** Who may take an initiative at all (pacing limits such as the yearly review are separate). */
export const initiatorKinds = ['everyone', 'adults', 'seats', 'group'] as const;
/** Who speaks for a household: its seat holder (day 0), its eldest adult, or each adult for themselves. */
export const voiceKinds = ['seat', 'eldest', 'self'] as const;
/** How a vacant seat is filled: hereditary (the holder's heir, else the household's default), election (the `seats` scope decides among claimants), appointed (the office holder names), vacant (left for residents to claim). */
export const successionKinds = ['hereditary', 'election', 'appointed', 'vacant'] as const;
export const constitutionChangeSchema = z.strictObject({
  initiate: z.strictObject({ who: z.enum(initiatorKinds), group: z.string().max(60).nullable(), householdConsent: z.boolean() }).nullable(),
  consent: z.array(z.strictObject({ scope: z.enum(constitutionScopes), rule: consentRuleSchema })).max(6).nullable(),
  voice: z.enum(voiceKinds).nullable(),
  /** Groups to create or replace (a council, an assembly), by id; members are person ids, `seats` adds every seat holder. */
  groups: z.array(z.strictObject({ id: z.string().max(60), name: z.string().max(80), members: z.array(z.string().max(60)).max(24), seats: z.boolean() })).max(4).nullable(),
  /** Offices to create or fill (a chief, an elder), by id; `holder` null leaves it vacant until the `seats` scope fills it. */
  offices: z.array(z.strictObject({ id: z.string().max(60), name: z.string().max(80), holder: z.string().max(60).nullable() })).max(4).nullable(),
  /** Whether a household with no voice in the seats may petition for one (decided by the `seats` scope). */
  petitions: z.boolean().nullable(),
  succession: z.strictObject({ kind: z.enum(successionKinds), office: z.string().max(60).nullable(), text: z.string().max(300) }).nullable(),
});
/** A compiled constitutional change: every field null means unchanged. Never trust, relationships or anyone's choices. */
export type ConstitutionChange = z.infer<typeof constitutionChangeSchema>;
export type Constitution = {
  version: number;
  initiate: { who: typeof initiatorKinds[number]; group: string | null; householdConsent: boolean };
  consent: Record<ConstitutionScope, ConsentRule>;
  voice: typeof voiceKinds[number];
  groups: Record<string, { id: string; name: string; members: PersonId[]; seats: boolean }>;
  offices: Record<string, { id: string; name: string; holder: PersonId | null }>;
  petitions: boolean;
  succession: { kind: typeof successionKinds[number]; office: string | null; text: string };
  /** Fields still at their labelled day-0 default (Law fallback rows); a field leaves the list when residents change it. */
  defaults: string[];
  /** Each adopted change: the rule and thread it came from. */
  history: { version: number; rule: string | null; thread: string | null; year: number; season: number; text: string }[];
};
/** H1 (Plumbing classification): verbs whose agreement makes or changes a rule, custom, agreement or institution (the `rules` scope). `other` is a social act the compiler reads (M4). */
export const ruleVerbs: readonly Verb[] = ['set_rule', 'change_rule', 'form_agreement', 'amend_agreement', 'end_agreement', 'found_custom', 'other'];
/** H1 (Plumbing classification): role verbs that can concern a seat or its succession. */
export const roleVerbs: readonly Verb[] = ['take_role', 'hand_over_role'];
/** Provider shape `rule_compile`: the world's compiled form of one plain-language rule, custom or institution. */
export const ruleCompileSchema = withNulls(z.strictObject({
  who: z.string().max(200), what: z.string().max(300), amount: z.string().max(120), when: z.string().max(120), breach: z.string().max(300),
  effects: z.array(compiledEffectSchema).max(6),
  note: z.string().max(300),
  /** H1 (wave 2): a change to the decision procedure (null: the text changes no procedure). Older recorded answers omit it. */
  constitution: constitutionChangeSchema.nullable(),
}), ['constitution']);
/** Older recorded and scripted answers omit `constitution` (the schema fills it with null). */
export type RuleCompile = Omit<z.infer<typeof ruleCompileSchema>, 'constitution'> & { constitution?: ConstitutionChange | null };

// Stream C: `termsCFields` is defined above `actionTermsSchema` (the resident-turn block extends it).
export const termsCSchema = z.strictObject(termsCFields);
export type ActionTermsC = Partial<z.infer<typeof termsCSchema>>;
/** What `ownershipFromTerms` returns: owners, the keeper (household and person) and output shares (fractions summing to 1). */
export type Ownership = { owners: Owner[]; keeper: { household: string; person: PersonId } | null; shares: Record<string, number> | null };


// ==== Stream G: beats
// Story beats are detected from the records afterwards (no model calls) and are read-side only: they are never stored
// in run state and never reach a prompt. Kinds are open strings (faction, power_concentration, feud, unusual, ...).

export const beatCategories = ['politics', 'economy', 'culture', 'memory', 'survival', 'unusual'] as const;
export type BeatCategory = typeof beatCategories[number];
export type Beat = {
  id: string; kind: string; year: number; season: number;
  /** Section 4c family the beat belongs to (the cross-seed gate needs at least one political beat). */
  category: BeatCategory;
  /** True for the "unusual" flag: a rare verb, an unprecedented kind, an outlier rule. */
  unusual?: boolean;
  /** Record ids (threads, rules, places, events, people) the beat was detected from. */
  records: string[]; people: PersonId[]; summary: string;
};

/**
 * H3 (wave 2): one inventory row's fallback tally, written by `countFallback(draft, rowId, fired?)` in settlement-core.ts.
 * `outcomes` counts every outcome of the row's kind (a build's owners, a household's season of labour, a succession...);
 * `fired` counts those the labelled day-0 default decided because the agents were silent. Call with `fired = false`
 * when the agents decided it, so the share can be read. `byYear` is the same pair per year (the gates read windows).
 */
export type FallbackTally = { fired: number; outcomes: number; byYear?: Record<string, [fired: number, outcomes: number]> };
