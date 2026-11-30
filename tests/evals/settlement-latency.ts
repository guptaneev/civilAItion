import type { World } from '../../packages/contracts/index.ts';

// Wave 3 (W3-gates): where a run's wall clock goes. Calls inside one scene run in parallel, scenes run one after another,
// so a run's wall clock is (almost exactly) the sum over scenes of the slowest call in each. This module reads the
// attempts ledger (elapsed per call), classifies each call by purpose and reasoning effort, and reports latency
// percentiles per class, the scene structure (calls in flight per scene, rounds per season) and a projected wall
// clock per century from those numbers: measured, at the measured mix, with every resident at low effort, and at a
// target resident call rate. Read-side only; it never touches run state.

/** The study's target resident call rate (the callRate gate asks 15 to 25 a year): the wall clock is projected at its low end too. */
export const targetResidentCalls = 15;
export type AttemptRow = { purpose: string; binding: string; status: string; elapsed: number | null };
export type LatencyStats = { calls: number; failed: number; p50: number; p90: number; mean: number; max: number };
export type SceneShape = { scene: number; kind: 'round' | 'season'; classes: string[]; slowest: number };

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
export function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  const index = (sorted.length - 1) * q, low = Math.floor(index), high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}
/** The scene a call belongs to, from its binding (`s<scene>:turn:<person>`, `s<scene>:ruling:…`, `s<scene>:world-turn`). */
export const sceneOf = (binding: string) => { const match = /^s(\d+):/.exec(binding); return match ? Number(match[1]) : null; };
/**
 * A call's latency class: residents by their recorded reasoning effort (low when none is recorded), world calls by
 * shape (ruling, world turn, rule compile, founding), then narrator and anything else by purpose.
 */
export function latencyClass(row: AttemptRow, world?: World) {
  const binding = row.binding;
  if (binding.includes(':turn:')) {
    const person = binding.slice(binding.indexOf(':turn:') + ':turn:'.length);
    return 'resident:' + (world?.people?.[person]?.agency?.style?.effort ?? 'low');
  }
  if (binding.includes(':ruling:')) return 'world:ruling';
  if (binding.endsWith(':world-turn')) return 'world:turn';
  if (binding.startsWith('compile:')) return 'world:compile';
  if (binding.startsWith('founding:') || binding.startsWith('terrain:')) return 'world:founding';
  return row.purpose;
}
const seconds = (row: AttemptRow) => Math.max(0, Number(row.elapsed ?? 0)) / 1000;
/** p50, p90, mean and max elapsed seconds per latency class, with how many calls failed (incomplete, timeout, …). */
export function latencyStats(rows: AttemptRow[], world?: World): Record<string, LatencyStats> {
  const groups = new Map<string, AttemptRow[]>();
  for (const row of rows.filter(item => item.elapsed !== null && item.purpose !== 'probe')) {
    const key = latencyClass(row, world);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return Object.fromEntries([...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([key, items]) => {
    const values = items.map(seconds).sort((a, b) => a - b);
    return [key, { calls: items.length, failed: items.filter(item => item.status !== 'accepted').length, p50: round(quantile(values, .5)), p90: round(quantile(values, .9)),
      mean: round(values.reduce((sum, value) => sum + value, 0) / values.length), max: round(values.at(-1)!) }];
  }));
}
/** Every scene that made calls: its kind (a round of resident turns, or a season's world calls), its calls' classes and its slowest call. */
export function sceneShapes(rows: AttemptRow[], world?: World): SceneShape[] {
  const scenes = new Map<number, AttemptRow[]>();
  for (const row of rows) { const scene = sceneOf(row.binding); if (scene !== null && row.elapsed !== null) scenes.set(scene, [...(scenes.get(scene) ?? []), row]); }
  return [...scenes].sort((a, b) => a[0] - b[0]).map(([scene, items]) => ({ scene, kind: items.some(item => item.binding.includes(':turn:')) ? 'round' as const : 'season' as const,
    classes: items.map(item => latencyClass(item, world)), slowest: Math.max(...items.map(seconds)) }));
}
/** E[max] of independent draws, one from each empirical distribution (seconds): the integral of 1 - Π F_i(t). */
export function expectedMax(distributions: number[][]) {
  const used = distributions.filter(values => values.length).map(values => [...values].sort((a, b) => a - b));
  if (!used.length) return 0;
  const points = [...new Set(used.flat())].sort((a, b) => a - b);
  const cdf = (values: number[], t: number) => { let low = 0, high = values.length; while (low < high) { const mid = (low + high) >> 1; if (values[mid] <= t) low = mid + 1; else high = mid; } return low / values.length; };
  let total = 0, previous = 0;
  for (const point of points) {
    const below = used.reduce((product, values) => product * cdf(values, previous), 1);
    total += (point - previous) * (1 - below);
    previous = point;
  }
  return total;
}
/**
 * The run's wall clock and where it goes, projected per century from the latency classes and the scene structure.
 * `measured` is the sum of each scene's slowest call (what the run actually waited on); `projected` replays the same
 * scenes with calls drawn from the class distributions (it agrees with `measured` up to luck); `allLow` draws every
 * resident from the low-effort distribution; `atTarget` puts `targetResidentCalls` a year into the measured round
 * scenes (spread evenly, all low effort). `parallel` is the per-scene concurrency: a scene with more calls waits for
 * a second wave.
 */
export function wallClock(rows: AttemptRow[], years: number, options: { world?: World; seasons?: number; parallel?: number; targetResidentCalls?: number } = {}) {
  const world = options.world, parallel = options.parallel ?? Infinity, perCentury = (secondsTotal: number) => round(secondsTotal / 60 * 100 / Math.max(years, .25), 1);
  const shapes = sceneShapes(rows, world);
  const pools = new Map<string, number[]>();
  for (const row of rows.filter(item => item.elapsed !== null)) { const key = latencyClass(row, world); pools.set(key, [...(pools.get(key) ?? []), seconds(row)]); }
  const low = pools.get('resident:low') ?? [];
  const sceneTime = (classes: string[], pick: (key: string) => number[]) => {
    let total = 0;
    for (let start = 0; start < classes.length; start += Number.isFinite(parallel) ? parallel : classes.length) total += expectedMax(classes.slice(start, start + (Number.isFinite(parallel) ? parallel : classes.length)).map(pick));
    return total;
  };
  const asIs = (key: string) => pools.get(key) ?? [];
  const lowResidents = (key: string) => key.startsWith('resident:') && low.length ? low : asIs(key);
  const rounds = shapes.filter(shape => shape.kind === 'round'), seasonScenes = shapes.filter(shape => shape.kind === 'season');
  const measured = shapes.reduce((sum, shape) => sum + shape.slowest, 0);
  const projected = shapes.reduce((sum, shape) => sum + sceneTime(shape.classes, asIs), 0);
  const allLow = shapes.reduce((sum, shape) => sum + sceneTime(shape.classes, lowResidents), 0);
  const residentCalls = rows.filter(row => row.binding.includes(':turn:')).length;
  const callsPerRound = rounds.length ? residentCalls / rounds.length : 0;
  let atTarget: number | null = null;
  if (options.targetResidentCalls && rounds.length && low.length) {
    // The target rate in the measured number of round scenes: each round carries target/measured times the calls.
    const perRound = Math.max(1, callsPerRound * options.targetResidentCalls / Math.max(residentCalls / Math.max(years, .25), 1e-9));
    const whole = Math.floor(perRound), part = perRound - whole;
    const roundTime = (1 - part) * sceneTime(Array(whole).fill('resident:low'), () => low) + part * sceneTime(Array(whole + 1).fill('resident:low'), () => low);
    atTarget = rounds.length * roundTime + seasonScenes.reduce((sum, shape) => sum + sceneTime(shape.classes, asIs), 0);
  }
  const roundsPerYear = rounds.length / Math.max(years, .25);
  return {
    classes: latencyStats(rows, world),
    scenes: { rounds: rounds.length, seasonScenes: seasonScenes.length, roundsPerYear: round(roundsPerYear), roundsPerSeason: options.seasons ? round(rounds.length / options.seasons) : null,
      callsPerRound: round(callsPerRound), maxCallsInFlight: Math.max(0, ...shapes.map(shape => shape.classes.length)) },
    minutes: { rounds: round(rounds.reduce((sum, shape) => sum + shape.slowest, 0) / 60, 1), seasons: round(seasonScenes.reduce((sum, shape) => sum + shape.slowest, 0) / 60, 1) },
    perCentury: { measured: perCentury(measured), projected: perCentury(projected), allLow: perCentury(allLow), atTarget: atTarget === null ? null : perCentury(atTarget), targetResidentCalls: options.targetResidentCalls ?? null },
  };
}
export type WallClock = ReturnType<typeof wallClock>;
/** One line per run for the study report: p50/p90 by class and the projected minutes per century. */
export function readableWallClock(value: WallClock) {
  const classes = Object.entries(value.classes).map(([key, item]) => key + ' ' + item.calls + ' calls p50 ' + item.p50 + ' s p90 ' + item.p90 + ' s' + (item.failed ? ' (' + item.failed + ' failed)' : '')).join('; ');
  const c = value.perCentury;
  return ['  latency: ' + classes,
    '  wall clock: ' + value.scenes.rounds + ' round scenes (' + value.scenes.roundsPerYear + '/year, ' + value.scenes.callsPerRound + ' calls each, at most ' + value.scenes.maxCallsInFlight + ' in flight) take ' + value.minutes.rounds + ' min, ' +
      value.scenes.seasonScenes + ' season scenes ' + value.minutes.seasons + ' min; per century: measured ' + c.measured + ', projected ' + c.projected + ', all residents low ' + c.allLow +
      (c.atTarget === null ? '' : ', at ' + c.targetResidentCalls + ' resident calls/year (low) ' + c.atTarget) + ' min'];
}
