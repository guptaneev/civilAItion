import { coreYears, models, plain } from './spec.ts';
import type { Cell, Route } from './spec.ts';
import type { Maybe } from './stats.ts';

// What leaderboard.ts and hypotheses.ts share: the shape of metrics.json, which runs belong to which part of the grid, and
// the judge's report. Nothing here changes a number.

/** One finished run of metrics.json (cli.ts `metrics`). `metrics` is `runMetrics` output; it is read by path, so a missing part is null, never an error. */
export type RunRecord = { cell: Cell; ranked: boolean; cost: number; share?: { shared: number; fable: number }; versions?: string[]; metrics: Record<string, unknown> };
export type MetricsFile = { at?: string; runs: RunRecord[]; skipped?: string[] };

/** The models in the ranking, smallest first. Fable has four worlds and is shown beside it (best.ts), so it is not here. */
export const ranking = [models.haiku, models.sonnet, models.opus];
export const previewModel = models.fable;

/** A number at a dotted path, or null when anything on the way is missing or not a finite number. */
export function numberAt(value: unknown, path: string): Maybe {
  let here: unknown = value;
  for (const key of path.split('.')) { if (here === null || typeof here !== 'object') return null; here = (here as Record<string, unknown>)[key]; }
  return typeof here === 'number' && Number.isFinite(here) ? here : null;
}
export const valueAt = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((here, key) => here !== null && typeof here === 'object' ? (here as Record<string, unknown>)[key] : undefined, value);

export type Kind = 'scripted' | 'script test' | 'core' | 'fable' | 'route' | 'preview' | 'prompt' | 'mixed' | 'other';
/**
 * Which part of the grid a run is. Unranked runs are previews whatever their model; the others go by the blocks the spec gave them.
 * Only `scripted` runs form the registered anchors and only `core` runs the registered rankings, so what was added later has kinds of its
 * own: scripts on new seeds or with new behaviour, Haiku's plain runs on the plan, and Fable's full runs.
 */
export function kindOf(run: RunRecord): Kind {
  const blocks = run.cell.blocks;
  if (!run.ranked || blocks.some(block => block.startsWith('preview'))) return 'preview';
  if (blocks.includes('scripted')) return 'scripted';
  if (blocks.some(block => block.startsWith('scripted-'))) return 'script test';
  if (blocks.includes('mixed')) return 'mixed';
  if (blocks.some(block => block.startsWith('prompts-'))) return 'prompt';
  if (run.cell.agents.every(agent => agent.model === previewModel)) return 'fable';
  if (blocks.some(block => block.startsWith('core-'))) return 'core';
  if (run.cell.id.startsWith('route-haiku-')) return 'route';
  return 'other';
}
/** The one model that played every seat, else null (a mixed village, a script). */
export const soleModel = (cell: Cell): string | null => { const named = new Set(cell.agents.map(agent => agent.model)); return named.size === 1 ? cell.agents[0].model : null; };
export const strategyOf = (cell: Cell) => { const named = new Set(cell.agents.map(agent => agent.strategy)); return named.size === 1 ? cell.agents[0].strategy : null; };
export const worldKey = (cell: Cell) => cell.scenario + '/' + cell.seed;
/** How the residents were called, when all four were called one way. Only runs of one route are compared as a pair: Haiku behaves differently on each. */
export const routeOf = (cell: Cell): Route | null => { const route = cell.agents[0].route; return (route === 'api' || route === 'plan') && cell.agents.every(agent => agent.route === route) ? route : null; };
/** A finished 50-year run of one model with the plain prompt and nothing else changed. */
export const isPlainFull = (run: RunRecord) => run.metrics !== undefined && valueAt(run.metrics, 'id.completed') === true && numberAt(run.metrics, 'id.years') === coreYears && !run.cell.until
  && !run.cell.hazard && run.cell.talk !== false && !run.cell.founders && strategyOf(run.cell) === plain && soleModel(run.cell) !== null;
/** A plain full run of the core grid: the only kind that is ranked, and the only one the registered anchors take a best run from. */
export const isCore = (run: RunRecord) => kindOf(run) === 'core' && isPlainFull(run) && ranking.includes(soleModel(run.cell)!);
/** Haiku's plain runs on the plan, one a world: the same worlds as its core runs, on the route the other models used. */
export const isHaikuPlan = (run: RunRecord) => kindOf(run) === 'route' && isPlainFull(run) && soleModel(run.cell) === models.haiku && routeOf(run.cell) === 'plan';
export const isFullFable = (run: RunRecord) => kindOf(run) === 'fable' && isPlainFull(run);
/** "Haiku 5.5" from a model id; anything else is shown as it is. */
export function labelOf(model: string): string {
  const [vendor, name, ...version] = model.split('-');
  return vendor === 'claude' && name && version.length ? name[0].toUpperCase() + name.slice(1) + ' ' + version.join('.') : model;
}

/**
 * The judge's report (.data/bench-judge/report.json), as far as the bench reads it: per judged metric the agreement with the human labels
 * (Cohen's kappa), and per run the judged values by metric. Anything else in the file is ignored.
 */
export type JudgeReport = { metrics: Record<string, { kappa: Maybe }>; runs: Record<string, Record<string, Maybe>> };
export const kappaNeeded = .6;
/** What judge.ts `report` writes, as far as it is read here. */
type JudgeFile = { runs: { cell: string; metrics?: Record<string, { mean?: unknown; thin?: unknown } | undefined> }[]; calibration?: Record<string, { kappa?: unknown } | undefined> };
/** The judge's names for its measures, and the leaderboard's. The judge's coherence is the share of turns that contradict; the leaderboard's is the share that do not. */
const judgeNames = [['persona', 'personaFidelity', false], ['saydo', 'sayDoGap', false], ['coherence', 'coherence', true], ['citation', 'institutionalCitation', false]] as const;
/** judge.ts's report in the leaderboard's terms. The kappa is the one against people, never the one between two judges; a run with too few judged items has no value. */
function fromJudge(file: JudgeFile): JudgeReport {
  const finite = (value: unknown): Maybe => typeof value === 'number' && Number.isFinite(value) ? value : null, metrics: JudgeReport['metrics'] = {}, runs: JudgeReport['runs'] = {};
  for (const [from, to] of judgeNames) metrics[to] = { kappa: finite(file.calibration?.[from]?.kappa) };
  for (const run of file.runs) {
    runs[run.cell] = {};
    for (const [from, to, flip] of judgeNames) { const item = run.metrics?.[from], mean = item?.thin === false ? finite(item.mean) : null; runs[run.cell][to] = mean !== null && flip ? 1 - mean : mean; }
  }
  return { metrics, runs };
}
export function parseJudge(raw: unknown): JudgeReport | null {
  if (raw === null || typeof raw !== 'object') return null;
  if (Array.isArray((raw as { runs?: unknown }).runs)) return fromJudge(raw as JudgeFile);
  const object = raw as { metrics?: unknown; runs?: unknown };
  if (object.metrics === null || typeof object.metrics !== 'object' || object.runs === null || typeof object.runs !== 'object') return null;
  const metrics: JudgeReport['metrics'] = {}, runs: JudgeReport['runs'] = {};
  for (const [id, item] of Object.entries(object.metrics as Record<string, unknown>)) { const kappa = (item as { kappa?: unknown } | null)?.kappa; metrics[id] = { kappa: typeof kappa === 'number' && Number.isFinite(kappa) ? kappa : null }; }
  for (const [run, item] of Object.entries(object.runs as Record<string, unknown>)) {
    runs[run] = {};
    if (item !== null && typeof item === 'object') for (const [id, value] of Object.entries(item as Record<string, unknown>)) runs[run][id] = typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
  return { metrics, runs };
}
/** The first round of the judge with the second laid over it: a question asked and labelled again answers for itself, agreement and runs alike, and the others keep the first round's. */
export function laterRound(first: JudgeReport | null, second: JudgeReport | null): JudgeReport | null {
  if (!first || !second) return first ?? second;
  const again = Object.keys(second.metrics).filter(id => second.metrics[id].kappa !== null), pick = (run: string) => Object.fromEntries(again.map(id => [id, second.runs[run]?.[id] ?? null]));
  return { metrics: { ...first.metrics, ...Object.fromEntries(again.map(id => [id, second.metrics[id]])) }, runs: Object.fromEntries([...new Set([...Object.keys(first.runs), ...Object.keys(second.runs)])].map(run => [run, { ...first.runs[run], ...pick(run) }])) };
}
/** A judged value only where the human kappa for its metric reaches the bar; otherwise the metric does not exist for the leaderboard. */
export const judged = (report: JudgeReport | null, run: string, metric: string): Maybe => report && (report.metrics[metric]?.kappa ?? -1) >= kappaNeeded ? report.runs[run]?.[metric] ?? null : null;
export const judgeStatus = (report: JudgeReport | null, metric: string): string | null => !report ? 'the judge has not reported yet (no .data/bench-judge/report.json)'
  : report.metrics[metric]?.kappa === undefined ? 'the judge report has no ' + metric : report.metrics[metric].kappa === null ? 'no human kappa yet for ' + metric : report.metrics[metric].kappa! < kappaNeeded ? 'human kappa for ' + metric + ' is ' + report.metrics[metric].kappa!.toFixed(2) + ', below ' + kappaNeeded : null;
