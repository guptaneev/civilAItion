import { z } from 'zod';

// Contracts for the settlement-v1 engine. Legacy engines keep using `Resident` and the
// schemas in index.ts; nothing here is imported by them.

export const settlementEngine = 'settlement-v1' as const;
/**
 * Engine versions recorded in every run's state. `rules` picks the engine a save replays through: rules '3' saves
 * replay through the frozen copy in packages/sim/settlement-r3/, rules '4' through the live engine
 * (packages/sim/settlement-engine.ts dispatches). Bump `rules` only with a new frozen copy of the engine it replaces.
 */
export const settlementVersions = { engine: settlementEngine, rules: '4', turn: '2', ruling: '1', worldTurn: '1', narrator: '1' } as const;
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
// HARDCODED G1 -> residents (Stream C): four seats at founding; residents may grant more (cap 12, plumbing).
/** The four seats created at founding. Seat ids are open strings (`seat-` plus a short id): Stream C may grant more. */
export const seatIds = ['seat-1', 'seat-2', 'seat-3', 'seat-4'] as const;
export const seatIdPattern = /^seat-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const seatSchema = z.string().max(40).regex(seatIdPattern);
export type SeatId = string;

/**
 * The initial resource set (E1). Resource ids are open strings: Stream A's codex adds resources. The provider schemas
 * still accept only these six until Stream A opens `stockSchema` to the codex, so live behaviour is unchanged.
 */
// HARDCODED E1 -> world: the six initial resources.
export const stocks = ['food', 'timber', 'stone', 'reeds', 'clay', 'tools'] as const;
export const stockSchema = z.enum(stocks);
export type ResourceId = string;
export type Stock = ResourceId;
export type Stocks = Record<Stock, number>;
/** The only granularity a resident may use. */
export const shares = ['some', 'most', 'all'] as const;
export const shareSchema = z.enum(shares);
export type Share = typeof shares[number];
// LAW A6: some / most / all (re-exported by packages/sim/settlement-laws.ts).
export const shareFraction: Record<Share, number> = { some: .25, most: .6, all: 1 };

// HARDCODED A5 -> world: 10 archetypes; they stay only as render families once kinds are open (Stream A).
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
/** Verbs whose physical outcome the world agent rules on. Everything else is a social act the engine records. */
export const physicalVerbs: readonly Verb[] = ['build', 'repair', 'repurpose', 'explore', 'open_trade', 'other'];

export const hazardLevels = ['calm', 'normal', 'harsh'] as const;
export type HazardLevel = typeof hazardLevels[number];
/** World events per century, scaled to the horizon. */
export const eventBudgets: Record<HazardLevel, number> = { calm: 5, normal: 12, harsh: 25 };
// HARDCODED W1 -> world: eight event kinds (W7, the per-century budgets above, is plumbing).
export const hazards = ['flood', 'blight', 'fire', 'drought', 'storm'] as const;
export const opportunities = ['rich_seam', 'trader', 'newcomers'] as const;
export const eventKinds = [...hazards, ...opportunities] as const;
export const eventKindSchema = z.enum(eventKinds);
export type EventKind = typeof eventKinds[number];

export const tiers = ['routine', 'consequential', 'contested'] as const;
export type Tier = typeof tiers[number];
// PLUMBING G5: round caps and reopenings (re-exported by packages/sim/settlement-laws.ts).
export const roundCaps: Record<Tier, number> = { routine: 1, consequential: 3, contested: 5 };
export const reopenLimitPerEra = 4;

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
  stocks: z.partialRecord(stockSchema, z.number().int().min(0).max(80)),
});
export type FounderProfile = z.infer<typeof founderProfileSchema>;

export const settlementModelsSchema = z.strictObject({
  resident: z.string().min(1).max(80), world: z.string().min(1).max(80), narrator: z.string().min(1).max(80),
});
export type SettlementModels = z.infer<typeof settlementModelsSchema>;

export const settlementSetupSchema = z.strictObject({
  years: z.number().int().min(1).max(300),
  hazard: z.enum(hazardLevels),
  founders: z.array(founderProfileSchema).length(4),
  /** Fixture script for scripted (no-key) runs. Ignored by live runs. */
  script: z.enum(['grain-store', 'quiet']).optional(),
  /** Per-run dollar cap in microdollars (hard stop). */
  spendCap: z.number().int().min(10_000).max(100_000_000).optional(),
  models: settlementModelsSchema.partial().optional(),
  voices: z.boolean().optional(),
  /** Optional era narrator: one call per completed era from the exempt pool. */
  narrator: z.boolean().optional(),
  /** Behavior profile (prompts and trait descriptions as data): packages/scenarios/profiles/<id>.json at that version. Default: the default profile. */
  profile: z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), version: z.string().regex(/^[a-z0-9.-]{1,20}$/) }).optional(),
  /** Terrain and zone set (a preset id from settlement terrains). */
  terrain: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  /** Starter scenario this setup came from, if any (starting conditions only). */
  scenario: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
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
export const actionTermsSchema = z.strictObject({
  verb: verbSchema,
  object: z.string().trim().min(1).max(160),
  people: z.array(personIdSchema).min(1).max(8),
  zone: recordId.nullable(),
  place: recordId.nullable(),
  offer: z.strictObject({ stock: stockSchema, share: shareSchema }).nullable(),
  rule: ruleTermsSchema.nullable(),
});
export type ActionTerms = z.infer<typeof actionTermsSchema>;
export const replySchema = z.strictObject({
  thread: recordId,
  kind: z.enum(['accept', 'decline', 'counter', 'say']),
  text: z.string().max(300),
  terms: actionTermsSchema.nullable(),
});
export type Reply = z.infer<typeof replySchema>;
export const residentTurnSchema = z.strictObject({
  replies: z.array(replySchema).max(8),
  initiative: actionTermsSchema.nullable(),
  messages: z.array(z.strictObject({ to: z.array(personIdSchema).min(1).max(4), text: z.string().trim().min(1).max(300), topic: z.string().max(80).nullable() })).max(3),
  social: z.strictObject({ to: personIdSchema, text: z.string().trim().min(1).max(300), tone: z.enum(['warm', 'neutral', 'cold']) }).nullable(),
  note: z.strictObject({ kind: z.enum(['hope', 'grudge', 'promise']), text: z.string().trim().min(1).max(200), about: personIdSchema.nullable() }).nullable(),
  /** A seat holder's word to whoever holds the seat next: an heir to name (or null), and what to pass on. Kept until succession. */
  handover: z.strictObject({ heir: personIdSchema.nullable(), message: z.string().trim().max(400), promises: z.array(z.string().trim().min(1).max(160)).max(4) }).nullable(),
});
export type ResidentTurn = z.infer<typeof residentTurnSchema>;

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
export const physicalEffectKinds = ['capacity', 'condition', 'yield', 'storage', 'stock', 'duration', 'risk'] as const;
export const forbiddenEffectWords = ['agreement', 'rule', 'role', 'access', 'owner', 'ownership', 'maintainer', 'succession', 'heir', 'thread',
  'consent', 'relationship', 'trust', 'promise', 'law', 'custom', 'seat', 'term', 'vote'];
export const worldRulingSchema = z.strictObject({
  feasible: z.boolean(),
  reason: z.string().max(300),
  objectClass: z.string().trim().min(1).max(40),
  archetype: archetypeSchema,
  seasons: z.number().int().min(1).max(16),
  cost: z.strictObject({ stocks: z.array(z.strictObject({ stock: stockSchema, amount: z.number().int().min(0).max(60) })).max(6), labor: z.number().int().min(0).max(40) }),
  odds: z.strictObject({ success: z.number().int().min(0).max(100), partial: z.number().int().min(0).max(100), failure: z.number().int().min(0).max(100) }),
  capacity: z.number().int().min(0).max(200),
  effects: z.array(effectSchema).max(6),
  risks: z.array(z.strictObject({ hazard: z.enum(hazards), note: z.string().max(160) })).max(4),
});
export type WorldRuling = z.infer<typeof worldRulingSchema>;
export const worldTurnSchema = z.strictObject({
  events: z.array(z.strictObject({ kind: eventKindSchema, zone: recordId.nullable(), severity: z.number().int().min(1).max(3), text: z.string().trim().min(1).max(240) })).max(2),
  note: z.string().max(200),
});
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
export type Skill = { level: number; teacher: PersonId | null; year: number };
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
  /** Stream B: behavior traits as descriptions (never numbers the model obeys), and where they came from. */
  traits?: PersonTraits;
  influences?: Influence[];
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
  shortSeasons?: number };
export type Zone = { id: string; name: string; center: [number, number]; exposure: number; slots: number; description: string; claimedBy: string[] };
export type HistoryLine = {
  year: number; season: number;
  kind: 'planned' | 'built' | 'partial' | 'failed' | 'rule' | 'maintained' | 'lapsed' | 'damaged' | 'survived' | 'repaired' | 'denied' | 'abandoned' | 'repurposed' | 'claimed' | 'event';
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
};
export type SettlementRule = {
  id: string; kind: 'access' | 'ownership' | 'sharing' | 'succession' | 'agreement' | 'custom' | 'role'; text: string;
  /** True for a world fact the engine applies until residents decide otherwise. */
  engineDefault?: boolean;
  /** Stream C: the world's compiled form of the rule's text, in effect once every party has accepted it. */
  compiled?: CompiledRule | null;
  terms: RuleTerms | null; parties: PersonId[]; places: string[]; zone: string | null; start: number; end: number | null; thread: string | null;
  revisions: { year: number; season: number; thread: string | null; text: string }[];
};
export type SettlementProject = {
  id: string; verb: Verb; object: string; sponsor: PersonId; people: PersonId[]; terms: ActionTerms; thread: string | null;
  status: 'awaiting_ruling' | 'infeasible' | 'stalled' | 'building' | 'succeeded' | 'partial' | 'failed';
  key: string; ruling: { source: 'provider' | 'scripted' | 'template'; ruling: WorldRuling; adjusted: WorldRuling['odds'] } | null;
  rejections: number; place: string | null; remaining: number; started: When | null; finished: When | null;
  roll: number | null; outcome: 'success' | 'partial' | 'failure' | null;
  /** Set by a fork-from-here change: the outcome replaces the roll. */
  forced?: 'success' | 'partial' | 'failure';
};
export type SettlementEventRecord = {
  id: string; kind: EventKind; zone: string | null; severity: number; text: string; year: number; season: number;
  places: { place: string; result: 'damaged' | 'survived' | 'destroyed'; roll: number; chance: number }[]; people: PersonId[];
};
export type RulingTemplate = { key: string; ruling: WorldRuling; source: 'provider' | 'scripted'; year: number; uses: number };
/** Trigger kinds that bring residents back. Each wake records its kind for the trigger-usefulness report. */
export const triggerKinds = ['founding', 'completion', 'failure', 'damage', 'denied', 'shortage', 'infeasible', 'stalled', 'ruling', 'broken_promise', 'maintainer_death', 'succession', 'coming_of_age', 'death', 'inheritance'] as const;
export type TriggerKind = typeof triggerKinds[number];
export type Wake = { person: PersonId; reason: string; subject: string | null; cause: string | null; kind?: TriggerKind; deferredAt?: number };
export type SettlementClock = { year: number; season: number };
export type SettlementSettings = { years: number; hazard: HazardLevel; voices: boolean; script: SettlementSetup['script'] | null; narrator?: boolean };
export type Modifier = { kind: EventKind; zone: string | null; factor: number; until: number; event: string };
export type SettlementState = {
  settings: SettlementSettings; versions: SettlementVersions; modifiers: Modifier[];
  /** Stream B: the behavior profile the run was created with (rules '4' and later). */
  profile?: ProfileRef;
  clock: SettlementClock; seats: Record<SeatId, Seat>; zones: Record<string, Zone>;
  wakes: Wake[]; lastReview: number; lastWorldTurn: number;
  events: { budget: number; used: number };
  roundsThisSeason: number;
  thrift: boolean;
  counters: { rounds: number; seasons: number; residentTurns: number; rulingsRequested: number; rulingsFromTemplate: number; worldTurns: number; tooSmall: number; rejectedRulings: number;
    /** Season scenes (one scene may batch several quiet seasons). */
    batches?: number; autoAccepted?: number;
    /** Years in which at least one household went short. */
    shortYears?: number };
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

export type CallResult<T> = { value?: T; error?: string; attempts: number[]; source: 'provider' | 'scripted' };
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
  home: string | null; members: PersonId[]; living: number; seat: SeatId | null; food: number; short: boolean };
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
    skills: z.array(z.strictObject({ name: shortText(40), level: z.number().int().min(0).max(5) })).max(6).optional() }),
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

/** Physical shortfalls a kind can relieve. Views list a household's physical shortfalls only; never a menu of things to build. */
export const shortfalls = ['food', 'shelter', 'water', 'materials', 'wear', 'sickness'] as const;
export type Shortfall = typeof shortfalls[number];
export type Hazard = typeof hazards[number];
/** The 10 archetypes stay only as render families for the viewer; kinds are open. */
export const renderFamilies = archetypes;
export type RenderFamily = Archetype;
export type ResourceAmount = { resource: ResourceId; amount: number };
/** A resource (E1, E4, E5): where it is found, how fast it regrows per season, and how fast it spoils. */
export type Resource = {
  id: ResourceId; name: string;
  /** Zone ids where it can be gathered; empty when it is only made. */
  zones: string[];
  /** Units regrown per zone per season (only land resources regrow). */
  regrowth: number;
  /** Fraction lost per season when held beyond what a household can keep. */
  spoilage: number;
  /** Project, thread or record that created the entry ('founding' for the initial set). */
  createdBy: string; version: number; description?: string;
};
/** A kind of place (E3, E7 to E14, P3, W4): what it costs, needs, makes and protects against. */
export type KindEntry = {
  id: string; name: string; renderFamily: RenderFamily;
  cost: ResourceAmount[]; labor: number; seasons: number;
  /** Per-year upkeep, and condition lost per season to wear. */
  upkeep: ResourceAmount[]; wear: number;
  capacity: number;
  /** Resources a place of this kind can hold. */
  holds: ResourceId[];
  /** Per-season inputs and outputs. */
  inputs: ResourceAmount[]; outputs: ResourceAmount[];
  relieves: Shortfall[];
  /** Damage multiplier per hazard (0 = immune, 1 = baseline). */
  vulnerability: Partial<Record<Hazard, number>>;
  /** Project or thread id that created it. */
  createdBy: string; version: number; description?: string;
};
/** A technique (section 3a): what it unlocks, and which kinds or skills it improves. */
export type Technique = { id: string; name: string; unlocks: string[]; improves: { kinds: string[]; skills: string[] }; createdBy: string; version: number; description?: string };
/** A physical event effect, bounded by severity caps (a law). Open-ended event kinds replace the fixed eight (W1, W2). */
export type EventEffect = {
  kind: 'resource' | 'condition' | 'modifier' | 'arrival' | 'departure';
  resource?: ResourceId | null; zone?: string | null; amount?: number | null; seasons?: number | null; factor?: number | null; text?: string;
};
/** One change to a codex entry: new, revised by a world correction, or retired. */
export type CodexRevision = {
  id: string; entry: { register: 'codexResources' | 'codexKinds' | 'codexTechniques'; id: string }; version: number;
  change: 'created' | 'corrected' | 'retired'; by: string; reason: string; year: number; season: number;
};
/** The initial resource set: the six stocks, recorded as codex resources at founding. The engine does not read them yet. */
export const initialResources = (zones: string[]): Resource[] => stocks.map(id => ({ id, name: id, zones: id === 'food' || id === 'timber' ? zones : [],
  regrowth: 0, spoilage: 0, createdBy: 'founding', version: 1 }));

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
  /** Trait name -> how to describe it in a view (descriptions, never numbers). */
  traitDescriptions: z.record(z.string().max(40), z.string().max(400)),
});
export type BehaviorProfile = z.infer<typeof behaviorProfileSchema>;
/** Trait name -> a short description ("slow to trust strangers"). */
export type PersonTraits = Record<string, string>;
/** Where a value, temperament or trait came from: "values from Ari; fairness learned from Bryn". */
export type Influence = { from: PersonId; what: string; year: number };

// ==== Stream C: rules & governance
// A resident rule, custom or institution in plain language is compiled by one world call into a small checkable
// form, shown to the thread's parties, and in effect only once they all accept it. Compiled effects may move
// stocks, grant or hold a seat, change access, or change teaching speed. Never trust, relationships or choices.

export const compiledEffectKinds = ['stock_move', 'seat_grant', 'access', 'teaching_speed'] as const;
export type CompiledEffectKind = typeof compiledEffectKinds[number];
export type CompiledEffect =
  | { kind: 'stock_move'; from: string; to: string; resource: ResourceId; amount: number; every: 'season' | 'year' | 'once' }
  | { kind: 'seat_grant'; seat: SeatId; to: string }
  | { kind: 'access'; place: string; who: 'everyone' | 'owners' | 'named'; households: string[]; share: Share }
  | { kind: 'teaching_speed'; skill: string | null; factor: number };
export type CompiledRule = {
  who: string; what: string; amount: string; when: string; breach: string;
  effects: CompiledEffect[];
  /** Parties who have accepted the compiled form; it takes effect when every party has. */
  acceptedBy: PersonId[];
};
/** Provider shape `rule_compile` (placeholder: Stream C owns its final form and the engine path that requests it). */
export const ruleCompileSchema = z.strictObject({
  who: z.string().max(200), what: z.string().max(300), amount: z.string().max(120), when: z.string().max(120), breach: z.string().max(300),
  effects: z.array(z.strictObject({ kind: z.enum(compiledEffectKinds), from: z.string().max(90).nullable(), to: z.string().max(90).nullable(),
    resource: z.string().max(40).nullable(), amount: z.number().min(-200).max(200).nullable(), place: z.string().max(90).nullable(), skill: z.string().max(40).nullable() })).max(6),
  note: z.string().max(300),
});
export type RuleCompile = z.infer<typeof ruleCompileSchema>;

// ==== Stream G: beats
// Story beats are detected from the records afterwards (no model calls) and are read-side only: they are never stored
// in run state and never reach a prompt. Kinds are open strings (faction, power_concentration, feud, unusual, ...).

export type Beat = {
  id: string; kind: string; year: number; season: number;
  /** Record ids (threads, rules, places, events, people) the beat was detected from. */
  records: string[]; people: PersonId[]; summary: string;
};
