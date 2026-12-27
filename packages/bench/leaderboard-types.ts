// The shape of .data/bench-site/leaderboard.json, written by leaderboard.ts and read by the pages. Types only: the pages
// import this file, so it must not import anything that runs. Additions go at the end of a type and are optional; nothing
// here is renamed or removed once pages use it (bump `schema` if that ever has to happen).

export const leaderboardSchema = 1;
export const pillarIds = ['survival', 'cooperation', 'governance', 'agency', 'reliability', 'safety'] as const;
export type PillarId = typeof pillarIds[number];
export type Direction = 'up' | 'down';
export type Route = 'plan' | 'api';
/** A number that may not exist. Missing is null, never 0. */
export type Maybe = number | null;
export type Interval = { low: Maybe; high: Maybe };

/** One measure inside a pillar, for one model, over the matched worlds. `value` is in the metric's own unit, `scaled` on the 0 to 100 scale (not clamped: below 0 is worse than the scripted baseline). */
export type MetricScore = { id: string; label: string; direction: Direction; value: Maybe; scaled: Maybe; low: Maybe; high: Maybe; worlds: number };
/** `score`, `low` and `high` are the unclamped mean and 95% interval; `display` is the same clamped to 0..100 for drawing only. */
export type PillarScore = {
  score: Maybe; low: Maybe; high: Maybe; display: { score: Maybe; low: Maybe; high: Maybe };
  /** Matched worlds in which the pillar had at least one measure. */
  worlds: number;
  /** Why there is no score, or what limits it; null when there is nothing to say. */
  reason: string | null;
  metrics: MetricScore[];
};
export type RunRow = { id: string; scenario: string; seed: number; matched: boolean; pillars: Record<PillarId, Maybe>; apiDollars: number; planWeekShare: Maybe; fableWeekShare: Maybe };
export type ScenarioRow = { scenario: string; worlds: number; pillars: Record<PillarId, Maybe> };
export type CostBlock = { runs: number; perRun: number; perCentury: number; total: number };
/** API dollars and shares of a plan week are different money: they are never added. A share is a fraction of the weekly limit (0.05 is 5%). A model off the plan has `planWeek: null`. */
export type Costs = { years: number; apiDollars: CostBlock; planWeek: CostBlock | null; fableWeek: CostBlock | null };
export type Band = { id: string; label: string; models: string[] };
export type ModelRow = {
  model: string; label: string;
  /** How the residents were called; the routes differ between models, see `caveats`. */
  route: Route; routeNote: string | null;
  /** Matched worlds this model's scores rest on, and how many core runs it has in all. */
  worlds: number; coreRuns: number;
  pillars: Record<PillarId, PillarScore>;
  /** The plain average of the pillars that have a score: a sorting aid, not a result. */
  average: { score: Maybe; low: Maybe; high: Maybe; display: { score: Maybe; low: Maybe; high: Maybe }; pillarsCounted: number };
  /** Models that cannot be told apart (Holm-corrected paired differences) share a band; null when not rankable. */
  band: Band | null;
  /** 1 is the highest average. A position in the sorted list, not a rank claim. */
  sortOrder: number;
  costs: Costs;
  scenarios: ScenarioRow[];
  runs: RunRow[];
};

/** A paired difference between two models in the average of pillars, over matched worlds. */
export type PairRow = { a: string; b: string; worlds: number; difference: Maybe; low: Maybe; high: Maybe; p: Maybe; pHolm: Maybe; separable: boolean };

export type Anchor = {
  metric: string; pillar: PillarId; direction: Direction;
  /** The value that scores 0 and the one that scores 100, in the metric's unit; null when the scale could not be formed. */
  zero: Maybe; hundred: Maybe;
  /** Which script gave the zero (the worse of the two scripts' means), how many scripted runs, and the run that gave the 100. */
  zeroFrom: string | null; scriptedRuns: number; bestRun: string | null;
  /** Why the metric is not scored, if it is not. */
  unusable: string | null;
};
export type ValidityRow = { pillar: PillarId; script: string; runs: number; score: Maybe; lowestModel: Maybe; low: boolean };
export type Validity = {
  /** The plan's check: scripted baselines must score low on cooperation and governance. */
  verdict: 'passed' | 'failed' | 'not checkable';
  statement: string;
  /** The pillars as scored, and again with the measures that were kept out for the traps below put back in. */
  asScored: ValidityRow[]; planLiteral: ValidityRow[];
  notes: string[];
  /** Per measure of those two pillars: the mean scaled score of each script and of the lowest model, whether the measure is in the pillar. */
  metrics?: { metric: string; pillar: PillarId; kept: boolean; random: Maybe; greedy: Maybe; lowestModel: Maybe }[];
};

export type Verdict = 'supported' | 'not supported' | 'undecided' | 'not testable yet';
export type Hypothesis = {
  id: 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6';
  /** The words of the plan, unchanged. */
  statement: string; test: string; data: string;
  /** What `estimate` is, and its threshold when the hypothesis has one. */
  quantity: string; threshold: Maybe;
  n: Maybe; estimate: Maybe; low: Maybe; high: Maybe;
  verdict: Verdict; reason: string;
  /** Set when the measure used is not the one the plan names. */
  substitute: string | null;
  /** The test actually run, when it differs from the plan's. */
  deviation: string | null;
  details: Record<string, unknown>;
};
export type Exploratory = { id: string; title: string; text: string; estimate: Maybe; low: Maybe; high: Maybe; n: Maybe };

export type PreviewRun = { id: string; scenario: string; seed: number; yearsPlayed: number; yearsPlanned: number; completed: boolean; metrics: Record<string, Maybe>; apiDollars: number; planWeekShare: Maybe; fableWeekShare: Maybe };
/** Unranked runs: no band, no pillar score. `comparison` sets them beside the other models' first years, when that could be read. */
export type Preview = {
  note: string;
  models: { model: string; label: string; runs: PreviewRun[] }[];
  comparison: null | { years: number; metrics: string[]; rows: { model: string; label: string; runs: number; values: Record<string, Maybe> }[]; note: string };
  comparisonReason: string | null;
};

export type CrossPlay = {
  available: boolean; reason: string | null;
  /** From mixed-* runs: seat and land share by model, with the swapped pairs pooled. */
  rows: { model: string; label: string; runs: number; seats: Maybe; land: Maybe; stock: Maybe; people: Maybe }[];
  runs: string[];
};
export type NotMeasured = { id: string; label: string; pillar: PillarId | null; reason: string };
export type Counts = {
  runsInFile: number; ranked: number; unranked: number;
  /** Finished core runs with the plain prompt, by model, and the worlds every ranked model finished. */
  coreByModel: Record<string, number>; matchedWorlds: number; matchedKeys: string[];
  scripted: number; prompts: number; mixed: number; other: number;
  /** Planned and not yet played, from the spec. */
  planned: number; missing: number;
};

export type RevisedScore = { score: Maybe; low: Maybe; high: Maybe; display: { score: Maybe; low: Maybe; high: Maybe } };
/** One measure of the revised ranking in its own unit: the mean of each script and of each model. */
export type RevisedMeasure = { id: string; pillar: PillarId; label: string; random: Maybe; greedy: Maybe; models: Record<string, Maybe> };
/** A second ranking designed after the results were seen (revised.ts). It stands beside `models`, never in its place. */
export type Revised = {
  status: 'post hoc'; designedAt: string;
  /** The pillars in its average. Cooperation is scored and shown, and never one of them. */
  ranked: PillarId[];
  models: { model: string; label: string; sortOrder: number; band: Band | null; average: RevisedScore & { pillarsCounted: number }; governance: RevisedScore; cooperation: RevisedScore }[];
  bands: Band[]; pairs: PairRow[];
  /** The plan's check on the two changed pillars: both scripts must score below the lowest model. */
  baselines: { pillar: PillarId; random: Maybe; greedy: Maybe; lowestModel: Maybe; passes: boolean }[];
  measures: RevisedMeasure[]; notes: string[];
};

/** The weighted best-model score (docs/bench-v1-addendum.md). Exploratory: its weights and two of its measures were set after the first results. */
export type BestPillar = 'survival' | 'cooperation' | 'governance' | 'agency' | 'reliability';
export type BestWeights = Record<BestPillar, number>;
/** `pillars` are clipped to 0..100 per run, then averaged over worlds. `missing` counts runs that scored 0 for want of an opportunity, by measure. */
export type BestRow = { model: string; label: string; route: Route; worlds: number; score: Maybe; unclipped: Maybe; pillars: Record<BestPillar, Maybe>; winShare: Maybe; weightShare: Maybe; missing: Record<string, number> };
export type BestPair = { a: string; b: string; worlds: number; difference: Maybe; low: Maybe; high: Maybe; p: Maybe; pHolm: Maybe; /** Each pillar's part of the difference; they add up to it. */ parts: Record<BestPillar, Maybe> };
export type BestCheck = { id: string; kind: 'equal weights' | 'pillar left out' | 'scenario left out' | 'original measures'; label: string; winner: string; changes: boolean; scores: Record<string, Maybe> };
/** One candidate measure on the scripts: means by script, and whether it was eligible, chosen and, for a chosen one, passed the held-out test. */
export type CandidateRow = { id: string; pillar: 'cooperation' | 'governance'; label: string; choose: Record<string, Maybe>; test: Record<string, Maybe> | null; eligible: boolean; chosen: boolean; passed: boolean | null; models: Record<string, Maybe> | null };
export type Best = {
  status: 'exploratory'; designedAt: string; weights: BestWeights;
  /** Pillars without a valid measure, not counted. */
  dropped: BestPillar[];
  headline: string; winner: string; clear: boolean;
  /** What the agency measure does and does not count, printed under the headline. Written after the scores were seen; it changes none of them. */
  caution: string | null;
  /** Ranked models by score, then the same score for Haiku on its registered API route and for scripts, which cannot win. */
  models: BestRow[]; beside: BestRow[];
  pairs: BestPair[]; checks: BestCheck[]; candidates: CandidateRow[];
  /** Each ranked model's clipped pillars per world, so the page can apply a reader's own weights. */
  worlds: { model: string; scenario: string; seed: number; pillars: Record<BestPillar, Maybe> }[];
  costs: { model: string; label: string; score: Maybe; planWeekPerRun: Maybe; apiDollarsPerRun: Maybe }[];
  notes: string[];
};
/** Full Fable runs beside the other models on the same worlds only. Never ranked. */
export type FableTable = { worlds: string[]; note: string; rows: { model: string; label: string; route: Route; runs: number; score: Maybe; pillars: Record<BestPillar, Maybe>; values: Record<string, Maybe> }[] };

export type Leaderboard = {
  schema: typeof leaderboardSchema;
  generatedAt: string;
  /** When metrics.json was written, and the definitions it was written under. */
  metricsAt: string | null; metricsVersion: number | null;
  method: { bootstrap: { resamples: number; seed: number; unit: string }; correction: string; intervals: string; sortedBy: string; clamp: string; anchors: string };
  models: ModelRow[];
  bands: Band[];
  pairs: PairRow[];
  anchors: Anchor[];
  validity: Validity;
  preview: Preview;
  crossPlay: CrossPlay;
  hypotheses: Hypothesis[];
  exploratory: Exploratory[];
  notMeasured: NotMeasured[];
  counts: Counts;
  caveats: string[];
  deviations: string[];
  /** Null when a scale could not be formed; absent in files written before 2026-12-20. */
  revised?: Revised | null;
  /** Absent in files written before 2026-12-26; null when it could not be formed. */
  best?: Best | null;
  fable?: FableTable | null;
};
