// Bench statistics, small and dependency-free. Everything is seeded, so the same data gives the same numbers.
//
// The unit of resampling is a WORLD (a scenario with a seed): every model plays the same founding worlds, so the values of
// one world belong together and are drawn together, for every model and every metric at once. Resampling single values would
// treat 45 runs as 45 independent facts and give intervals that are too narrow.
//
// The plan names a mixed-effects model (metric ~ model, scenario and seed random) for model comparisons. This file does not
// fit one. A correct fit with 3 scenarios and 5 seeds, missing values and several models is more machinery than the data
// can use, and an unchecked one would be worse than none. In its place: paired world-level differences, a within-world
// permutation test (`trend`), and the bootstrap over worlds. Blocking on the world takes out scenario and seed (and their
// interaction) at once. docs/bench-results.md lists this as a deviation from the plan.

export type Maybe = number | null;
export const resamples = 4000;
export const bootstrapSeed = 20261219;

/** mulberry32: a small seeded generator with a full 32-bit period. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const known = (values: readonly Maybe[]): number[] => values.filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value));
export const mean = (values: readonly Maybe[]): Maybe => { const kept = known(values); return kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : null; };
/** The q-th quantile of a list, interpolated between neighbours (the usual "type 7"). */
export function quantile(values: readonly number[], q: number): Maybe {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), at = (sorted.length - 1) * q, below = Math.floor(at), above = Math.ceil(at);
  return sorted[below] + (sorted[above] - sorted[below]) * (at - below);
}
/** A rounded copy for files: stable text, and no 0.30000000000000004. */
export const round = (value: Maybe, places = 4): Maybe => value === null ? null : Math.round(value * 10 ** places) / 10 ** places;

export type Interval = { estimate: Maybe; low: Maybe; high: Maybe; n: number };
/**
 * Percentile bootstrap over worlds. `statistic` gets the indices of one resample of the `n` worlds (with repeats) and returns
 * a number or null (no value in that resample: it is left out, never read as 0). The estimate is the statistic on the
 * worlds as they are. Percentile intervals are a little narrow with fewer than about 10 worlds; the tests measure it.
 */
export function bootstrap(n: number, statistic: (index: readonly number[]) => Maybe, options: { resamples?: number; seed?: number; level?: number } = {}): Interval {
  const draws = options.resamples ?? resamples, level = options.level ?? .95, next = random(options.seed ?? bootstrapSeed);
  const estimate = statistic(Array.from({ length: n }, (_, index) => index));
  if (n < 2 || estimate === null) return { estimate, low: null, high: null, n };
  const values: number[] = [], index = new Array<number>(n);
  for (let draw = 0; draw < draws; draw++) {
    for (let at = 0; at < n; at++) index[at] = Math.floor(next() * n);
    const value = statistic(index);
    if (value !== null && Number.isFinite(value)) values.push(value);
  }
  // Too many empty resamples and the interval would describe something else.
  if (values.length < draws * .9) return { estimate, low: null, high: null, n };
  return { estimate, low: quantile(values, (1 - level) / 2), high: quantile(values, 1 - (1 - level) / 2), n };
}
/** Bootstrap interval of the mean of one value per world; nulls are worlds without that value and are left out of every resample. */
export const bootstrapMean = (values: readonly Maybe[], options?: Parameters<typeof bootstrap>[2]): Interval => {
  const kept = known(values);
  return bootstrap(kept.length, index => mean(index.map(at => kept[at])), options);
};

/**
 * Sign-flip test of "the mean difference is 0" for paired differences: under it each world's difference is as likely to be
 * its negative. Exact (all 2^n flips) up to 16 worlds, seeded random flips beyond. Two-sided. Null with no differences.
 */
export function signFlip(differences: readonly number[], seed = bootstrapSeed, draws = 20000): Maybe {
  const d = differences.filter(value => Number.isFinite(value)), n = d.length;
  if (!n) return null;
  const observed = Math.abs(d.reduce((a, b) => a + b, 0)), epsilon = 1e-9 * (1 + observed);
  let extreme = 0, total = 0;
  if (n <= 16) {
    for (let mask = 0; mask < 2 ** n; mask++) { let sum = 0; for (let at = 0; at < n; at++) sum += mask & (1 << at) ? -d[at] : d[at]; if (Math.abs(sum) >= observed - epsilon) extreme++; total++; }
    return extreme / total;
  }
  const next = random(seed);
  for (let draw = 0; draw < draws; draw++) { let sum = 0; for (let at = 0; at < n; at++) sum += next() < .5 ? -d[at] : d[at]; if (Math.abs(sum) >= observed - epsilon) extreme++; }
  return (extreme + 1) / (draws + 1);
}

export type Paired = Interval & { p: Maybe; worlds: number[] };
/**
 * a minus b over the worlds where both have a value (the two lists are aligned by world). Interval: bootstrap over those
 * worlds. p: the sign-flip test. `worlds` says which positions were used.
 */
export function paired(a: readonly Maybe[], b: readonly Maybe[], options?: Parameters<typeof bootstrap>[2]): Paired {
  const used: number[] = [], d: number[] = [];
  a.forEach((value, at) => { const other = b[at]; if (value !== null && value !== undefined && other !== null && other !== undefined && Number.isFinite(value) && Number.isFinite(other)) { used.push(at); d.push(value - other); } });
  const interval = bootstrap(d.length, index => mean(index.map(at => d[at])), options);
  return { ...interval, p: signFlip(d, options?.seed), worlds: used };
}

/** Holm's step-down correction: adjusted p-values in the order given. Each is the smallest of the family where it would reject. */
export function holm(p: readonly number[]): number[] {
  const order = p.map((value, at) => ({ value, at })).sort((a, b) => a.value - b.value), adjusted = new Array<number>(p.length);
  let running = 0;
  order.forEach(({ value, at }, rank) => { running = Math.max(running, Math.min(1, (p.length - rank) * value)); adjusted[at] = running; });
  return adjusted;
}

/** The 97.5% point of Student's t by degrees of freedom (1 to 30); the normal's beyond. */
const t975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
export const tCritical = (df: number) => df < 1 ? null : df <= 30 ? t975[df - 1] : 1.96;
/** Mean with a t interval, for the few cases with too few units to bootstrap (two villages). Null from fewer than two values. */
export function oneSample(values: readonly Maybe[], against: number): Interval & { p: Maybe; t: Maybe; against: number } {
  const kept = known(values), n = kept.length, m = mean(kept);
  if (n < 2) return { estimate: m, low: null, high: null, n, p: null, t: null, against };
  const variance = kept.reduce((sum, value) => sum + (value - m!) ** 2, 0) / (n - 1), error = Math.sqrt(variance / n), critical = tCritical(n - 1)!;
  return { estimate: m, low: m! - critical * error, high: m! + critical * error, n, p: null, t: error === 0 ? null : (m! - against) / error, against };
}

/**
 * Trend across models ordered by size (`worlds[w][k]` is model k's value in world w, null when missing). Within each world
 * with at least two values the least-squares slope of value on position is taken; the estimate is the mean slope over worlds,
 * the interval a bootstrap over worlds, and p a within-world permutation test (the values of a world are shuffled among its
 * models: if size does nothing, any order is as likely). Positions are the ranks of the models that are there, 0, 1, 2 ...
 * `positions` gives them explicitly (the sizes of the models).
 */
export function trend(worlds: readonly (readonly Maybe[])[], positions: readonly number[], options: { seed?: number; draws?: number } & Parameters<typeof bootstrap>[2] = {}): Interval & { p: Maybe; usable: number } {
  const slope = (values: readonly Maybe[], order: readonly number[]): Maybe => {
    const pairs = values.map((value, at) => [positions[order[at]], value] as const).filter((pair): pair is readonly [number, number] => pair[1] !== null);
    if (pairs.length < 2) return null;
    const mx = pairs.reduce((s, [x]) => s + x, 0) / pairs.length, my = pairs.reduce((s, [, y]) => s + y, 0) / pairs.length;
    const sxx = pairs.reduce((s, [x]) => s + (x - mx) ** 2, 0);
    return sxx === 0 ? null : pairs.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / sxx;
  };
  const identity = (size: number) => Array.from({ length: size }, (_, at) => at);
  const rows = worlds.filter(row => known(row).length >= 2), slopes = rows.map(row => slope(row, identity(row.length)));
  const interval = bootstrap(rows.length, index => mean(index.map(at => slopes[at])), options);
  let p: Maybe = null;
  if (rows.length) {
    const next = random((options.seed ?? bootstrapSeed) + 1), draws = options.draws ?? 10000, observed = Math.abs(interval.estimate ?? 0);
    let extreme = 0;
    for (let draw = 0; draw < draws; draw++) {
      const shuffled = rows.map(row => { const kept = row.map((value, at) => [value, at] as const).filter(pair => pair[0] !== null), values = kept.map(pair => pair[0]!);
        for (let at = values.length - 1; at > 0; at--) { const other = Math.floor(next() * (at + 1)); [values[at], values[other]] = [values[other], values[at]]; }
        const out = new Array<Maybe>(row.length).fill(null); kept.forEach(([, position], at) => { out[position] = values[at]; }); return out; });
      const value = mean(shuffled.map(row => slope(row, identity(row.length))));
      if (value !== null && Math.abs(value) >= observed - 1e-9 * (1 + observed)) extreme++;
    }
    p = (extreme + 1) / (draws + 1);
  }
  return { ...interval, p, usable: rows.length };
}

export type Decision = 'supported' | 'not supported' | 'undecided';
/**
 * Reads an interval against a threshold. `above`: the claim is that the quantity is over the threshold: supported when the whole
 * interval is over it, not supported when the whole interval is at or below it, undecided when it straddles. `below` mirrors.
 */
export function decide(low: Maybe, high: Maybe, threshold: number, claim: 'above' | 'below'): Decision | null {
  if (low === null || high === null) return null;
  if (claim === 'above') return low > threshold ? 'supported' : high <= threshold ? 'not supported' : 'undecided';
  return high < threshold ? 'supported' : low >= threshold ? 'not supported' : 'undecided';
}
