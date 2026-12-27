import type { Band, Maybe, PairRow } from './leaderboard-types.ts';
import { bootstrapMean, holm, paired, round } from './stats.ts';

// Ordering models by an average and saying which can be told apart. Both rankings (leaderboard.ts and revised.ts) use this, so they
// differ only in what goes into the average.

/** Paired differences over worlds with Holm over all pairs, the order by average, and the bands. `averages` holds one value per matched world. */
export function rankModels(present: string[], averages: Map<string, Maybe[]>, tieOrder: readonly string[]): { pairs: PairRow[]; order: string[]; bands: Band[] } {
  const rawPairs = present.flatMap((a, at) => present.slice(at + 1).map(b => ({ a, b, test: paired(averages.get(a)!, averages.get(b)!) })));
  const adjusted = holm(rawPairs.map(pair => pair.test.p ?? 1));
  const pairs: PairRow[] = rawPairs.map((pair, at) => ({ a: pair.a, b: pair.b, worlds: pair.test.worlds.length, difference: round(pair.test.estimate), low: round(pair.test.low), high: round(pair.test.high), p: round(pair.test.p, 5), pHolm: pair.test.p === null ? null : round(adjusted[at], 5), separable: pair.test.p !== null && adjusted[at] < .05 }));
  const separable = (a: string, b: string) => pairs.some(pair => pair.separable && ((pair.a === a && pair.b === b) || (pair.a === b && pair.b === a)));
  const score = new Map(present.map(model => [model, round(bootstrapMean(averages.get(model)!).estimate) ?? -Infinity]));
  const order = [...present].sort((a, b) => score.get(b)! - score.get(a)! || (tieOrder.indexOf(a) - tieOrder.indexOf(b)));
  // A band starts with its best model; the next models join it while they cannot be told apart from that one.
  const bands: Band[] = [];
  if ((averages.get(present[0])?.length ?? 0) >= 2 && order.some(model => Number.isFinite(score.get(model)!))) for (const model of order) {
    const last = bands[bands.length - 1];
    if (last && !separable(last.models[0], model)) last.models.push(model); else bands.push({ id: String.fromCharCode(65 + bands.length), label: 'Band ' + String.fromCharCode(65 + bands.length), models: [model] });
  }
  return { pairs, order, bands };
}
