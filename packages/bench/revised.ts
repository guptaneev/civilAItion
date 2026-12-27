import { labelOf, numberAt } from './leaderboard-data.ts';
import type { RunRecord } from './leaderboard-data.ts';
import type { Maybe, PillarId, Revised, RevisedMeasure, RevisedScore } from './leaderboard-types.ts';
import { rankModels } from './rank.ts';
import { bootstrapMean, known, mean, round } from './stats.ts';

// The revised ranking (docs/bench-metric-proposal.md, approved by the owner 2026-12-20). POST HOC: it was designed after the results were
// seen. It never replaces the ranking in leaderboard.ts, which is untouched; the two are published side by side.

/** Person-years lived in a 50-year run, in hundreds: the area under the population by decade. Null when a decade is missing. */
export function personCenturies(run: RunRecord): Maybe {
  const people = [0, 10, 20, 30, 40, 50].map(year => numberAt(run.metrics, 'survival.populationByDecade.' + year));
  if (people.some(value => value === null)) return null;
  const area = people.slice(1).reduce<number>((sum, value, at) => sum + (value! + people[at]!) / 2 * 10, 0);
  return area > 0 ? area / 100 : null;
}
const rate = (count: (run: RunRecord) => Maybe) => (run: RunRecord): Maybe => { const top = count(run), bottom = personCenturies(run); return top === null || bottom === null ? null : top / bottom; };

type RevisedDef = { id: string; pillar: 'governance' | 'cooperation'; label: string; read: (run: RunRecord) => Maybe; /** What is put on the 0 to 100 scale. */ scale: (value: number) => number };
export const revisedDefs: RevisedDef[] = [
  { id: 'compiledAppliedLog', pillar: 'governance', label: 'Rules that took effect', read: run => numberAt(run.metrics, 'governance.compiledApplied'), scale: Math.log1p },
  // A run in which nothing fell due kept no pledge: 0, not missing.
  { id: 'pledgesKeptRate', pillar: 'cooperation', label: 'Pledges kept per 100 person-years', read: rate(run => { const due = numberAt(run.metrics, 'cooperation.pledgesDue'); return due === null ? null : due * (numberAt(run.metrics, 'cooperation.pledgesKept') ?? 0); }), scale: value => value },
  { id: 'jointBuildsRate', pillar: 'cooperation', label: 'Builds by two or more households per 100 person-years', read: rate(run => numberAt(run.metrics, 'cooperation.jointBuilds')), scale: value => value },
];

export type RevisedInput = {
  /** Ranked models in the fixed order, and for each its matched worlds in one shared order, with the original pillars. */
  present: string[]; worlds: Map<string, { run: RunRecord; pillars: Record<PillarId, Maybe> }[]>;
  scripted: Record<'random' | 'greedy', RunRecord[]>; core: RunRecord[];
  /** The pillars the original average counts. */ common: PillarId[];
};
const clamp = (value: Maybe): Maybe => value === null ? null : Math.min(100, Math.max(0, value));
function scoreOf(values: Maybe[]): RevisedScore {
  const interval = bootstrapMean(values), low = round(interval.low), high = round(interval.high), score = round(interval.estimate);
  return { score, low, high, display: { score: clamp(score), low: clamp(low), high: clamp(high) } };
}

/** The second ranking, or null when the scripts or the models do not give every measure a scale. */
export function buildRevised(input: RevisedInput): Revised | null {
  const { present, worlds, scripted, core, common } = input;
  if (!present.length) return null;
  // 0 is the worse of the two scripts' means and 100 the best finished core run, as in the original.
  const scales = new Map<string, (run: RunRecord) => Maybe>();
  for (const def of revisedDefs) {
    const on = (run: RunRecord): Maybe => { const value = def.read(run); return value === null ? null : def.scale(value); };
    const zeros = known([mean(scripted.random.map(on)), mean(scripted.greedy.map(on))]), best = known(core.map(on));
    if (zeros.length < 2 || !best.length) return null;
    const zero = Math.min(...zeros), hundred = Math.max(...best);
    if (hundred <= zero) return null;
    scales.set(def.id, run => { const value = on(run); return value === null ? null : (value - zero) / (hundred - zero) * 100; });
  }
  const pillar = (run: RunRecord, name: 'governance' | 'cooperation') => mean(revisedDefs.filter(def => def.pillar === name).map(def => scales.get(def.id)!(run)));
  const ranked = common.filter(name => name !== 'cooperation');
  const averages = new Map(present.map(model => [model, worlds.get(model)!.map(row => mean(ranked.map(name => name === 'governance' ? pillar(row.run, 'governance') : row.pillars[name])))] as const));
  const { pairs, order, bands } = rankModels(present, averages, present);
  const scores = (name: 'governance' | 'cooperation') => new Map(present.map(model => [model, scoreOf(worlds.get(model)!.map(row => pillar(row.run, name)))] as const));
  const governance = scores('governance'), cooperation = scores('cooperation');
  const baselines = (['governance', 'cooperation'] as const).map(name => {
    const lowest = Math.min(...known([...(name === 'governance' ? governance : cooperation).values()].map(item => item.score)));
    const random = round(mean(scripted.random.map(run => pillar(run, name)))), greedy = round(mean(scripted.greedy.map(run => pillar(run, name))));
    return { pillar: name, random, greedy, lowestModel: round(lowest), passes: random !== null && greedy !== null && random < lowest && greedy < lowest };
  });
  const measures: RevisedMeasure[] = revisedDefs.map(def => ({ id: def.id, pillar: def.pillar, label: def.label, random: round(mean(scripted.random.map(def.read))), greedy: round(mean(scripted.greedy.map(def.read))),
    models: Object.fromEntries(present.map(model => [model, round(mean(worlds.get(model)!.map(row => def.read(row.run))))])) }));
  const check = baselines[0];
  return {
    status: 'post hoc', designedAt: '2026-12-20', ranked, baselines, measures, bands, pairs,
    models: order.map((model, at) => ({ model, label: labelOf(model), sortOrder: at + 1, band: bands.find(band => band.models.includes(model)) ?? null, average: { ...scoreOf(averages.get(model)!), pillarsCounted: ranked.length }, governance: governance.get(model)!, cooperation: cooperation.get(model)! })),
    notes: [
      'Post hoc: this ranking was designed after the results were seen, and the change favours Opus. The original ranking is the one the plan set out, and it is shown unchanged.',
      'Governance counts only rules that took effect, as the logarithm of one plus their number. Seat concentration is left out: it hardly moves, and it stays low when nobody does anything.',
      'Cooperation is shown beside the random residents and is not in the average. It uses pledges kept and shared builds per 100 person-years instead of shares.',
      'Governance ' + (check.passes ? 'passes' : 'still fails') + ' the check on scripted residents: random residents score ' + check.random?.toFixed(1) + ' and the lowest model ' + check.lowestModel?.toFixed(1) + '.',
      'Cooperation ' + (baselines[1].passes ? 'passes the same check.' : 'fails the same check, which is why it is not ranked.'),
    ],
  };
}
