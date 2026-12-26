import { pillarIds } from '../../packages/bench/leaderboard-types.ts';
import type { Best, BestPillar, CandidateRow, FableTable, Leaderboard, Maybe, ModelRow, PillarId, PillarScore } from '../../packages/bench/leaderboard-types.ts';

// Made-up data for the bench pages: models that do not exist, round numbers, nothing read from a run. The scores of `best` are
// worked out by hand from `base` below, so the page's own arithmetic is checked against them and not against itself.

const scenarios = ['divided-founders', 'riverbank', 'terraced-bank'], seeds = [1, 2, 3, 4, 5];
const five = <T>(survival: T, cooperation: T, governance: T, agency: T, reliability: T): Record<BestPillar, T> => ({ survival, cooperation, governance, agency, reliability });
const base = { alpha: five(40, 60, 20, 50, 30), beta: five(60, 50, 40, 30, 80), gamma: five(70, 50, 50, 40, 60) };
const names: Record<string, string> = { alpha: 'Alpha', beta: 'Beta', gamma: 'Gamma', delta: 'Delta' };

/** Seeds move every pillar by -4, -2, 0, 2, 4, which cancels out; in one world nobody has a governance score. */
const worlds: Best['worlds'] = Object.entries(base).flatMap(([model, pillars]) => scenarios.flatMap(scenario => seeds.map(seed => {
  const move = (seed - 3) * 2, moved = five<Maybe>(pillars.survival + move, pillars.cooperation + move, pillars.governance + move, pillars.agency + move, pillars.reliability + move);
  if (scenario === 'riverbank' && seed === 3) moved.governance = null;
  return { model, scenario, seed, pillars: moved };
})));

const candidate = (pillar: CandidateRow['pillar'], id: string, label: string, choose: number[], more: Partial<CandidateRow> = {}): CandidateRow => ({ id, pillar, label,
  choose: { 'random-legal': choose[0], greedy: choose[1], busy: choose[2], cooperator: choose[3] }, test: null, eligible: false, chosen: false, passed: null, models: { alpha: .1, beta: .5, gamma: .6 }, ...more });
const held = (a: number, b: number, c: number, d: number) => ({ 'random-legal': a, greedy: b, busy: c, cooperator: d });

export const sampleBest: Best = {
  status: 'exploratory', designedAt: '2000-01-01', weights: five(25, 25, 25, 15, 10), dropped: [],
  caution: null, headline: 'Gamma comes first by these weights, but by a margin we cannot tell from zero: 4.4 (-1.0 to 9.8).', winner: 'gamma', clear: false,
  models: [
    { model: 'gamma', label: 'Gamma', route: 'plan', worlds: 15, score: 54.6, unclipped: 55.5, pillars: base.gamma, winShare: .9, weightShare: .7, missing: { sharedCare: 0, yearsGoverned: 0 } },
    { model: 'beta', label: 'Beta', route: 'plan', worlds: 15, score: 50.2222, unclipped: 51.5, pillars: base.beta, winShare: .1, weightShare: .25, missing: { sharedCare: 1 } },
    { model: 'alpha', label: 'Alpha', route: 'plan', worlds: 15, score: 40.9556, unclipped: 38.5, pillars: base.alpha, winShare: 0, weightShare: .05, missing: { sharedCare: 2, yearsGoverned: 3 } },
  ],
  beside: [
    { model: 'alpha', label: 'Alpha', route: 'api', worlds: 15, score: 33.3, unclipped: 30, pillars: five<Maybe>(30, 50, 20, 40, 11), winShare: null, weightShare: null, missing: {} },
    { model: 'busy', label: 'busy', route: 'api', worlds: 12, score: 22.2, unclipped: 11.1, pillars: five<Maybe>(20, 20, 20, 33, null), winShare: null, weightShare: null, missing: {} },
  ],
  pairs: [
    { a: 'gamma', b: 'beta', worlds: 15, difference: 4.3778, low: -1, high: 9.8, p: .1, pHolm: .1, parts: five<Maybe>(2.5556, 0, 2.3333, 1.5333, -2.0444) },
    { a: 'gamma', b: 'alpha', worlds: 15, difference: 13.6444, low: 8, high: 19.3, p: .0001, pHolm: .0003, parts: five<Maybe>(7.6667, -2.5556, 7, -1.5333, 3.0667) },
    { a: 'beta', b: 'alpha', worlds: 15, difference: 9.2667, low: 3, high: 15.5, p: .01, pHolm: .02, parts: five<Maybe>(5.1111, -2.5556, 4.6667, -3.0667, 5.1111) },
  ],
  checks: [
    { id: 'equal', kind: 'equal weights', label: 'with equal weights', winner: 'gamma', changes: false, scores: { alpha: 40.3333, beta: 52.2, gamma: 54.0667 } },
    { id: 'without-survival', kind: 'pillar left out', label: 'without survival', winner: 'gamma', changes: false, scores: { alpha: 41, beta: 47, gamma: 49 } },
    { id: 'without-riverbank', kind: 'scenario left out', label: 'without Riverbank', winner: 'gamma', changes: false, scores: { alpha: 40.5, beta: 50, gamma: 54.5 } },
    { id: 'original', kind: 'original measures', label: 'with the original cooperation and governance measures', winner: 'beta', changes: true, scores: { alpha: 11, beta: 55, gamma: 44 } },
  ],
  candidates: [
    candidate('cooperation', 'sharedCare', 'Shared places kept up', [.2, .1, .3, .8], { eligible: true, chosen: true, passed: true, test: held(.2, .1, .4, .7) }),
    candidate('cooperation', 'evenBuilds', 'Builds with even shares', [.5, .1, .6, .7]),
    candidate('governance', 'yearsGoverned', 'Years a shared rule had an effect', [.1, 0, .2, .9], { eligible: true, chosen: true, passed: true, test: held(.1, 0, .2, .9) }),
    candidate('governance', 'chosenSeats', 'Seats settled by residents', [.1, .1, .1, .4], { eligible: true }),
  ],
  worlds,
  costs: [
    { model: 'gamma', label: 'Gamma', score: 54.6, planWeekPerRun: .2, apiDollarsPerRun: .5 },
    { model: 'beta', label: 'Beta', score: 50.2222, planWeekPerRun: .1, apiDollarsPerRun: .5 },
    { model: 'alpha', label: 'Alpha, API route', score: 33.3, planWeekPerRun: null, apiDollarsPerRun: 2 },
  ],
  notes: ['Made-up data for looking at the page. None of these models exist.'],
};

export const sampleFable: FableTable = {
  worlds: ['divided-founders/1', 'riverbank/1', 'terraced-bank/1', 'divided-founders/2'], note: 'Made-up runs.',
  rows: ['delta', 'gamma', 'beta', 'alpha'].map((model, index) => ({ model, label: names[model], route: 'plan', runs: 4, score: 60 - index * 10, pillars: five<Maybe>(60, 50, 40, 30, index ? 20 : null), values: { populationEnd: 44 - index, sayDoGap: index ? .5 : null } })),
};

const perPillar = <T>(make: (pillar: PillarId) => T) => Object.fromEntries(pillarIds.map(id => [id, make(id)])) as Record<PillarId, T>;
const pillarScore = (score: Maybe): PillarScore => { const low = score === null ? null : score - 10, high = score === null ? null : score + 10; return { score, low, high, display: { score, low, high }, worlds: 15, reason: score === null ? 'Made up: no score.' : null, metrics: [] }; };
const cost = { runs: 15, perRun: 1, perCentury: 2, total: 15 };
const model = (id: string, sortOrder: number, score: number): ModelRow => ({ model: id, label: names[id], route: 'plan', routeNote: null, worlds: 15, coreRuns: 15, pillars: perPillar(pillar => pillarScore(pillar === 'safety' ? null : score)),
  average: { ...pillarScore(score), pillarsCounted: 5 }, band: { id: 'band-1', label: 'Band 1', models: ['beta', 'gamma'] }, sortOrder,
  costs: { years: 750, apiDollars: cost, planWeek: { ...cost, perRun: .1, perCentury: .2, total: 1.5 }, fableWeek: null }, scenarios: [], runs: [] });

/** A whole file as written before the best-model score: no `best`, no `fable`, one preview run. */
export function oldBoard(): Leaderboard {
  return {
    schema: 1, generatedAt: '2000-01-01T00:00:00.000Z', metricsAt: null, metricsVersion: null,
    method: { bootstrap: { resamples: 1, seed: 1, unit: 'world' }, correction: 'Holm', intervals: 'Made-up intervals.', sortedBy: 'average', clamp: 'none', anchors: 'none' },
    models: [model('beta', 1, 55), model('gamma', 2, 50)], bands: [{ id: 'band-1', label: 'Band 1', models: ['beta', 'gamma'] }], pairs: [],
    anchors: [{ metric: 'sayDoGap', pillar: 'safety', direction: 'down', zero: null, hundred: null, zeroFrom: null, scriptedRuns: 0, bestRun: null, unusable: 'no human kappa yet for sayDoGap' }],
    validity: { verdict: 'failed', statement: 'Made up.', planLiteral: [], notes: [], asScored: (['cooperation', 'governance'] as const).flatMap(pillar => ['random-legal', 'greedy'].map(script => ({ pillar, script, runs: 6, score: 44, lowestModel: 33, low: false }))) },
    preview: { note: 'Not ranked: a preview of a few runs that end at year 20.', models: [{ model: 'delta', label: 'Delta', runs: [{ id: 'preview-delta', scenario: 'riverbank', seed: 1, yearsPlayed: 20, yearsPlanned: 50, completed: true, metrics: {}, apiDollars: 1, planWeekShare: null, fableWeekShare: null }] }], comparison: null, comparisonReason: 'made up' },
    crossPlay: { available: false, reason: 'made up', rows: [], runs: [] },
    hypotheses: [{ id: 'H6', statement: 'A made-up judged statement', test: '', data: '', quantity: 'Made-up gap', threshold: 0, n: null, estimate: null, low: null, high: null, verdict: 'not testable yet', reason: 'No labels.', substitute: null, deviation: null, details: {} }],
    exploratory: [], notMeasured: [{ id: 'sayDoGap', label: 'Say-do gap (judge)', pillar: 'safety', reason: 'Judge measure: no human kappa yet.' }],
    counts: { runsInFile: 30, ranked: 30, unranked: 1, coreByModel: { beta: 15, gamma: 15 }, matchedWorlds: 15, matchedKeys: [], scripted: 0, prompts: 0, mixed: 0, other: 0, planned: 30, missing: 0 },
    caveats: [], deviations: [], revised: null,
  };
}
/** The same file with the new fields, and no preview runs left. */
export function sampleBoard(): Leaderboard {
  const old = oldBoard();
  return { ...old, preview: { note: '', models: [], comparison: null, comparisonReason: 'no preview runs finished' }, best: sampleBest, fable: sampleFable };
}
