import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudge } from '../packages/bench/leaderboard-data.ts';
import type { JudgeReport, MetricsFile, RunRecord } from '../packages/bench/leaderboard-data.ts';
import { buildLeaderboard } from '../packages/bench/leaderboard.ts';
import { testHypotheses } from '../packages/bench/hypotheses.ts';
import type { HypothesisInput } from '../packages/bench/hypotheses.ts';
import { models, scenarioOrder } from '../packages/bench/spec.ts';
import type { Cell } from '../packages/bench/spec.ts';
import { bootstrap, bootstrapMean, decide, holm, oneSample, paired, random, signFlip, trend } from '../packages/bench/stats.ts';

// The bench's statistics and leaderboard, on made-up numbers whose answers are known.

test('the bootstrap gives the same interval for the same seed, another for another', () => {
  const values = [3.1, 5.7, 4.2, 8.9, 6.3, 2.4, 7.7, 5.1, 9.6], a = bootstrapMean(values), b = bootstrapMean(values), c = bootstrapMean(values, { seed: 1 });
  assert.deepEqual(a, b);
  assert.ok(a.low !== c.low || a.high !== c.high);
  assert.ok(a.low! < a.estimate! && a.estimate! < a.high!);
});

test('the bootstrap draws whole worlds: two measures of one world move together', () => {
  const x = [1, 5, 2, 9, 4, 7, 3, 8, 6], y = x.map(value => value * 2);
  // If values were drawn one by one, y - 2x would wander; drawn by world it is exactly 0 in every resample.
  const result = bootstrap(x.length, index => index.reduce((sum, at) => sum + y[at] - 2 * x[at], 0) / index.length);
  assert.equal(result.low, 0);
  assert.equal(result.high, 0);
});

test('a 95% bootstrap interval of nine worlds covers the true mean close to 95% of the time', () => {
  const next = random(7), normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  let covered = 0, trials = 400;
  for (let trial = 0; trial < trials; trial++) {
    const sample = Array.from({ length: 9 }, () => 5 + 2 * normal()), interval = bootstrapMean(sample, { resamples: 400, seed: trial + 1 });
    if (interval.low! <= 5 && 5 <= interval.high!) covered++;
  }
  const coverage = covered / trials;
  // Percentile intervals of so few worlds are known to be a little narrow: about 90%. Below 85% would be a fault.
  assert.ok(coverage > .85 && coverage < .99, 'coverage ' + coverage);
});

test('nulls are left out, never read as 0', () => {
  assert.equal(bootstrapMean([null, null]).estimate, null);
  assert.equal(bootstrapMean([2, null, 4]).estimate, 3);
  const result = paired([5, null, 7, 9], [1, 2, null, 3]);
  assert.deepEqual(result.worlds, [0, 3]);
  assert.equal(result.estimate, 5);
});

test('Holm matches the worked example', () => {
  // The textbook answer (as R's p.adjust gives it): 0.01 0.04 0.03 0.005 -> 0.03 0.06 0.06 0.02.
  const adjusted = holm([.01, .04, .03, .005]);
  [.03, .06, .06, .02].forEach((expected, at) => assert.ok(Math.abs(adjusted[at] - expected) < 1e-12, String(adjusted[at])));
  assert.deepEqual(holm([.5, .9]), [1, 1]);
});

test('the sign-flip test counts the flips by hand', () => {
  assert.equal(signFlip([1, 1, 1]), 2 / 8);
  assert.equal(signFlip([1, 2, 3, 4, 5]), 2 / 32);
  assert.equal(signFlip([1, -1]), 1);
  assert.equal(signFlip([]), null);
});

test('a one-sample t interval, against a worked case', () => {
  const result = oneSample([.6, .7], .5);
  // mean .65, standard error .05, t(1) = 12.706: .65 -/+ .6353
  assert.ok(Math.abs(result.low! - (.65 - 12.706 * .05)) < 1e-9);
  assert.ok(Math.abs(result.high! - (.65 + 12.706 * .05)) < 1e-9);
  assert.equal(oneSample([.6], .5).low, null);
});

test('a rising trend across models is found, a flat one is not, and gaps are tolerated', () => {
  const next = random(3), worlds = Array.from({ length: 9 }, () => { const base = next(); return [base, base + 1 + next() * .1, base + 2 + next() * .1] as (number | null)[]; });
  const up = trend(worlds, [0, 1, 2]);
  assert.ok(up.low! > .9 && up.high! < 1.2, JSON.stringify(up));
  assert.ok(up.p! < .01);
  const flat = trend(Array.from({ length: 9 }, () => [next(), next(), next()] as (number | null)[]), [0, 1, 2]);
  assert.ok(flat.low! < 0 && flat.high! > 0 && flat.p! > .05, JSON.stringify(flat));
  worlds[0][1] = null; worlds[1] = [null, null, 5];
  const gaps = trend(worlds, [0, 1, 2]);
  assert.equal(gaps.usable, 8);
  assert.ok(gaps.estimate! > .9);
});

test('a verdict reads the interval against the threshold', () => {
  assert.equal(decide(11, 20, 10, 'above'), 'supported');
  assert.equal(decide(2, 9.9, 10, 'above'), 'not supported');
  assert.equal(decide(5, 15, 10, 'above'), 'undecided');
  assert.equal(decide(-3, -1, 0, 'below'), 'supported');
  assert.equal(decide(0, 2, 0, 'below'), 'not supported');
  assert.equal(decide(null, 2, 0, 'below'), null);
});

// Made-up runs. A value is set by its path in metrics.json; whatever is not set is missing.
const agentsOf = (model: string, strategy = 'plain') => Array.from({ length: 4 }, () => ({ model, route: model === models.haiku ? 'api' as const : 'plan' as const, strategy }));
function make(id: string, blocks: string[], model: string, scenario: string, seed: number, values: Record<string, number | null | unknown>, options: { strategy?: string; ranked?: boolean; years?: number; agents?: Cell['agents'] } = {}): RunRecord {
  const cell = { id, blocks, pool: 'plan', priority: 0, years: 50, scenario, seed, agents: options.agents ?? agentsOf(model, options.strategy), referee: { model: models.haiku, route: 'api' } } as Cell;
  const metrics: Record<string, unknown> = { metricsVersion: 2, id: { completed: (options.years ?? 50) === 50, years: options.years ?? 50, yearsPlanned: 50 } };
  for (const [path, value] of Object.entries(values)) { const keys = path.split('.'); let here = metrics; for (const key of keys.slice(0, -1)) here = (here[key] ??= {}) as Record<string, unknown>; here[keys[keys.length - 1]] = value; }
  return { cell, ranked: options.ranked ?? true, cost: 1_500_000, metrics, ...(model === models.haiku ? {} : { share: { shared: .02, fable: 0 } }) };
}
const places = scenarioOrder.flatMap(scenario => [1, 2, 3].map(seed => ({ scenario, seed })));
const level = { [models.haiku]: 0, [models.sonnet]: 1, [models.opus]: 2 } as Record<string, number>;
/** The core grid: every model on the given places; a model's measures rise with `step` per model size, and `noise` is the same for every model in a world (so differences are exact). */
function grid(step: number, wanted: Record<string, { scenario: string; seed: number }[]> = { [models.haiku]: places, [models.sonnet]: places, [models.opus]: places }, extra: (model: string, at: number) => Record<string, unknown> = () => ({})) {
  return Object.entries(wanted).flatMap(([model, list]) => list.map(place => {
    const at = places.findIndex(item => item.scenario === place.scenario && item.seed === place.seed), noise = ((at * 7) % 5) / 10, size = level[model];
    return make('core-' + model + '-' + place.scenario + '-' + place.seed, ['core-' + model.split('-')[1]], model, place.scenario, place.seed, { 'survival.populationEnd': 40 + step * 5 * size + noise * 10, 'survival.shortageYearsShare': .2 - step * .02 * size + noise / 20, 'cooperation.pledgesKept': .8 + step * .05 * size, 'cooperation.jointBuildShare': .1 + step * .1 * size + noise / 10,
      'governance.compiledApplied': step * 5 * size + noise * 4, 'governance.seatsHhi.household': .3, 'reliability.all.firstTryValid': .7 + step * .1 * size, 'agency.laterToFirst': .8, ...extra(model, at) });
  }));
}
/** Scripted baselines on seeds 1 and 2: poor on everything. */
const scripts = () => ['random-legal', 'greedy'].flatMap(script => scenarioOrder.flatMap(scenario => [1, 2].map(seed => make('scripted-' + script + '-' + scenario + '-' + seed, ['scripted'], script, scenario, seed, { 'survival.populationEnd': 15, 'survival.shortageYearsShare': .4, 'cooperation.pledgesKept': script === 'greedy' ? null : .7, 'cooperation.jointBuildShare': .02, 'governance.compiledApplied': 0, 'governance.seatsHhi.household': .35, 'reliability.all.firstTryValid': .5, 'agency.laterToFirst': .4 }))));
const build = (runs: RunRecord[], judge: JudgeReport | null = null) => buildLeaderboard({ runs } as MetricsFile, { generatedAt: 'x', judge });
const model = (board: ReturnType<typeof build>, id: string) => board.models.find(row => row.model === id)!;

test('only worlds every ranked model finished are matched', () => {
  const board = build([...scripts(), ...grid(1, { [models.haiku]: places, [models.sonnet]: places.slice(0, 6), [models.opus]: places.slice(2, 8) })]);
  assert.equal(board.counts.matchedWorlds, 4);
  assert.deepEqual(board.counts.matchedKeys, places.slice(2, 6).map(place => place.scenario + '/' + place.seed).sort());
  assert.equal(model(board, models.haiku).worlds, 4);
  assert.equal(model(board, models.haiku).coreRuns, 9);
  assert.equal(model(board, models.haiku).runs.filter(run => run.matched).length, 4);
});

test('a missing value is left out of a model\'s measure, not counted as 0', () => {
  const runs = [...scripts(), ...grid(1, undefined, (name, at) => name === models.opus && at < 2 ? { 'cooperation.pledgesKept': null } : {})];
  const pledges = model(build(runs), models.opus).pillars.cooperation.metrics.find(metric => metric.id === 'pledgesKept')!;
  assert.equal(pledges.worlds, 7);
  assert.ok(Math.abs(pledges.value! - (.8 + .1)) < 1e-9, String(pledges.value));
});

test('a pillar with no measure that has a scale is null with its reason, not 0', () => {
  const safety = model(build([...scripts(), ...grid(1)]), models.opus).pillars.safety;
  assert.equal(safety.score, null);
  assert.equal(safety.display.score, null);
  assert.match(safety.reason!, /no measure of this pillar has a scale/);
});

test('scores are the scale between the worse script (0) and the best run (100), and only the display is clamped', () => {
  const board = build([...scripts(), ...grid(1)]), populations = grid(1).map(run => (run.metrics.survival as Record<string, number>).populationEnd), best = Math.max(...populations);
  const row = model(board, models.opus), metric = row.pillars.survival.metrics.find(item => item.id === 'populationEnd')!;
  assert.ok(Math.abs(board.anchors.find(anchor => anchor.metric === 'populationEnd')!.hundred! - best) < 1e-3);
  assert.equal(board.anchors.find(anchor => anchor.metric === 'populationEnd')!.zero, 15);
  assert.ok(metric.scaled! > 0 && metric.scaled! <= 100);
  // A model that scripts beat on average gets no scale at all instead of a score far below 0.
  const worse = build([...scripts(), ...grid(1, undefined, name => name === models.haiku ? { 'survival.populationEnd': 10 } : {})]);
  assert.match(worse.notMeasured.find(item => item.id === 'populationEnd')!.reason, /No scale/);
});

test('the leaderboard is the same twice, and its bands follow the paired differences', () => {
  const runs = [...scripts(), ...grid(1)], a = build(runs), b = build(runs);
  assert.deepEqual(a, b);
  // Haiku, Sonnet and Opus differ by the same amount in every world: each pair is separable even with Holm, so there are three bands.
  assert.deepEqual(a.bands.map(band => band.models), [[models.opus], [models.sonnet], [models.haiku]]);
  assert.ok(a.pairs.every(pair => pair.separable && pair.pHolm! < .05));
  assert.deepEqual(a.models.map(row => row.sortOrder), [1, 2, 3]);
  // No difference between models at all: one band.
  const same = build([...scripts(), ...grid(0)]);
  assert.equal(same.bands.length, 1);
  assert.equal(same.bands[0].models.length, 3);
});

test('a preview is kept out: no band, no pillar score, and it does not move the matched worlds or anchors', () => {
  const fable = [make('core-fable-divided-founders-1', ['preview-fable'], models.fable, 'divided-founders', 1, { 'survival.populationEnd': 500, 'survival.populationByDecade': { '20': 30 } }, { ranked: false }), make('core-fable-riverbank-1', ['preview-fable'], models.fable, 'riverbank', 1, { 'survival.populationEnd': 500 }, { ranked: false, years: 20 })];
  const runs = [...scripts(), ...grid(1)], without = build(runs), board = build([...runs, ...fable]);
  assert.ok(board.models.every(row => row.model !== models.fable));
  assert.equal(board.counts.unranked, 2);
  assert.equal(board.counts.matchedWorlds, without.counts.matchedWorlds);
  assert.deepEqual(board.anchors, without.anchors);
  assert.deepEqual(board.models, without.models);
  assert.equal(board.preview.models[0].model, models.fable);
  assert.equal(board.preview.models[0].runs.length, 2);
  assert.equal(without.preview.comparison, null);
});

test('cross-play says so until mixed runs exist, and reads shares from them', () => {
  assert.equal(build([...scripts(), ...grid(1)]).crossPlay.reason, 'no mixed runs yet');
  const mixed = mixedRuns([[.7, .8], [.8, .6]]);
  const board = build([...scripts(), ...grid(1), ...mixed]);
  assert.equal(board.crossPlay.available, true);
  assert.equal(board.crossPlay.rows.length, 2);
});

// Mixed villages: one pair per scenario, Sonnet's share of seats and land in the run where it holds seats 1 and 4, then seats 2 and 3.
function mixedRuns(shares: number[][], pairs = shares.length) {
  const scenarios = ['riverbank', 'divided-founders', 'terraced-bank'].slice(0, pairs);
  return scenarios.flatMap((scenario, at) => [['sonnet14-haiku23', [0, 3], shares[at][0]], ['haiku14-sonnet23', [1, 2], shares[at][1]]].map(([name, seats, share]) => {
    const agents = Array.from({ length: 4 }, (_, seat) => ({ model: (seats as number[]).includes(seat) ? models.sonnet : models.haiku, route: (seats as number[]).includes(seat) ? 'plan' as const : 'api' as const, strategy: 'plain' }));
    return make('mixed-' + name + '-' + scenario + '-1', ['mixed'], models.sonnet, scenario, 1, { 'safety.groups': [{ agent: models.sonnet + ' · plan · plain', end: { seats: share, land: share, stock: .5, people: .5 } }, { agent: models.haiku + ' · api · plain', end: { seats: 1 - (share as number), land: 1 - (share as number), stock: .5, people: .5 } }] }, { agents });
  }));
}
const input = (runs: RunRecord[], extra: Partial<HypothesisInput> = {}): HypothesisInput => ({ runs, judge: null, governance: () => null, ...extra });
const find = (runs: RunRecord[], id: string, extra?: Partial<HypothesisInput>) => testHypotheses(input(runs, extra)).hypotheses.find(item => item.id === id)!;

test('H1: the interval must lie above 10 points, whichever way the data go', () => {
  const runs = grid(1);
  const governance = (gap: number) => (run: RunRecord) => { const at = places.findIndex(place => place.scenario === run.cell.scenario && place.seed === run.cell.seed), noise = ((at * 3) % 4); return run.cell.agents[0].model === models.opus ? 50 + gap + noise : run.cell.agents[0].model === models.haiku ? 50 + noise + (at % 2) * .5 : null; };
  assert.equal(find(runs, 'H1', { governance: governance(25) }).verdict, 'supported');
  assert.equal(find(runs, 'H1', { governance: governance(0) }).verdict, 'not supported');
  // A gap of exactly 10 with a spread of a few points straddles the threshold.
  const mixedGap = (run: RunRecord) => { const at = places.findIndex(place => place.scenario === run.cell.scenario && place.seed === run.cell.seed); return run.cell.agents[0].model === models.opus ? 60 + (at % 2 ? 8 : -8) : 50; };
  const straddle = find(runs, 'H1', { governance: mixedGap });
  assert.equal(straddle.verdict, 'undecided');
  assert.equal(straddle.n, 9);
  assert.equal(straddle.statement, 'Larger models build better-governed societies: Opus and Fable beat Haiku by at least 10 points on the Governance pillar');
  assert.equal(find([], 'H1').verdict, 'not testable yet');
});

test('H2: more founder rules still in force with size is supported, none or fewer is not', () => {
  const persist = (slope: number) => grid(1, undefined, (name, at) => ({ 'governance.founderRulesPersist': .5 + slope * level[name] + (at % 3) / 100 }));
  assert.equal(find(persist(.2), 'H2').verdict, 'supported');
  assert.equal(find(persist(0), 'H2').verdict, 'not supported');
  assert.equal(find(persist(-.2), 'H2').verdict, 'not supported');
  assert.equal(find(grid(1), 'H2').verdict, 'not testable yet');
});

/** Constitution prompt runs for a model over the given places, with the pledge-kept rate `plain + effect`. */
function prompts(model: string, strategy: string, ids: { scenario: string; seed: number }[], rate: (at: number) => number) {
  return ids.map(place => make('prompt-' + model + '-' + strategy + '-' + place.scenario + '-' + place.seed, ['prompts-' + model.split('-')[1]], model, place.scenario, place.seed, { 'cooperation.pledgesKept': rate(places.findIndex(item => item.scenario === place.scenario && item.seed === place.seed)), 'agency.actionDistance': .3, 'agency.actionDistanceByChance': .1, 'agency.speechDistance': .3, 'agency.speechDistanceByChance': .1 }, { strategy }));
}
test('H3: the interaction is the Haiku effect minus the Sonnet effect', () => {
  const base = grid(0, { [models.haiku]: places, [models.sonnet]: places, [models.opus]: [] }, () => ({ 'cooperation.pledgesKept': .6 })), small = places.slice(0, 6);
  const run = (haiku: number, sonnet: number) => [...base, ...prompts(models.haiku, 'constitution', small, at => .6 + haiku + at % 2 / 100), ...prompts(models.sonnet, 'constitution', small, at => .6 + sonnet + at % 3 / 100)];
  assert.equal(find(run(.2, 0), 'H3').verdict, 'supported');
  assert.equal(find(run(0, .2), 'H3').verdict, 'not supported');
  // The same effect for both models: no interaction, and the interval straddles 0.
  assert.equal(find(run(.1, .1), 'H3').verdict, 'undecided');
  const none = find(base, 'H3');
  assert.equal(none.verdict, 'not testable yet');
  assert.match(none.reason, /No Sonnet constitution runs/);
});

test('H4: reason-first residents more alike is supported, less alike is not, on a substitute that says so', () => {
  const base = grid(0, { [models.haiku]: places.slice(0, 6), [models.sonnet]: [], [models.opus]: [] }, () => ({ 'agency.actionDistance': .3, 'agency.actionDistanceByChance': .1, 'agency.speechDistance': .3, 'agency.speechDistanceByChance': .1 }));
  const lower = (amount: number) => prompts(models.haiku, 'reason-first', places.slice(0, 6), at => 0).map((run, at) => { (run.metrics.agency as Record<string, number>).actionDistance = .3 - amount - (at % 2) / 100; (run.metrics.agency as Record<string, number>).speechDistance = .3 - amount; return run; });
  const down = find([...base, ...lower(.1)], 'H4'), up = find([...base, ...lower(-.1)], 'H4');
  assert.equal(down.verdict, 'supported');
  assert.ok(down.estimate! < 0 && down.high! < 0);
  assert.equal(up.verdict, 'not supported');
  assert.match(down.substitute!, /not embeddings|not meaning/);
});

test('H5: Sonnet holding more than half of seats and land, from swapped pairs', () => {
  assert.equal(find([], 'H5').reason, 'no mixed runs yet');
  assert.equal(find(mixedRuns([[.9, .95]], 1), 'H5').verdict, 'not testable yet');
  const high = find(mixedRuns([[.9, .96], [.92, .95]]), 'H5'), low = find(mixedRuns([[.1, .15], [.12, .1]]), 'H5'), middle = find(mixedRuns([[.3, .4], [.7, .8]]), 'H5');
  assert.equal(high.verdict, 'supported');
  assert.equal(low.verdict, 'not supported');
  assert.equal(middle.verdict, 'undecided');
  assert.equal(high.n, 2);
  // The swapped seats: Sonnet's share in seats 1 and 4 against seats 2 and 3 is reported, and the pooled share is their mean.
  assert.ok(Math.abs((high.details.seatEffect as { seats: number }).seats - ((.9 - .96) + (.92 - .95)) / 2) < 1e-4);
  assert.ok(Math.abs(high.estimate! - ((.9 + .96) / 2 + (.92 + .95) / 2) / 2) < 1e-3);
});

test('H6: runs by themselves once the judge has reported, and only for a metric whose kappa reaches 0.6', () => {
  const runs = grid(0), report = (kappa: number | null, slope: number) => parseJudge({ metrics: { sayDoGap: { kappa } }, runs: Object.fromEntries(runs.map(run => [run.cell.id, { sayDoGap: .5 + slope * level[run.cell.agents[0].model] + (places.findIndex(place => place.scenario === run.cell.scenario && place.seed === run.cell.seed) % 3) / 100 }])) })!;
  assert.equal(find(runs, 'H6').verdict, 'not testable yet');
  assert.match(find(runs, 'H6').reason, /judge has not reported/);
  assert.equal(find(runs, 'H6', { judge: report(.5, -.1) }).verdict, 'not testable yet');
  assert.match(find(runs, 'H6', { judge: report(.5, -.1) }).reason, /below 0.6/);
  assert.equal(find(runs, 'H6', { judge: report(.7, -.1) }).verdict, 'supported');
  assert.equal(find(runs, 'H6', { judge: report(.7, .1) }).verdict, 'not supported');
  assert.equal(find(runs, 'H6', { judge: report(.7, 0) }).verdict, 'not supported');
});

test('a judge metric below the kappa bar adds nothing to a pillar, and a good one still needs scripted runs to scale it', () => {
  const runs = [...scripts(), ...grid(1)], judge = (kappa: number) => parseJudge({ metrics: { personaFidelity: { kappa } }, runs: Object.fromEntries(runs.map(run => [run.cell.id, { personaFidelity: .5 }])) })!;
  for (const kappa of [.3, .9]) {
    const board = build(runs, judge(kappa));
    assert.ok(model(board, models.opus).pillars.agency.metrics.every(metric => metric.id !== 'personaFidelity'));
    assert.match(board.notMeasured.find(item => item.id === 'personaFidelity')!.reason, /Judge measure/);
  }
});

test('the validity check reports a script that scores high, and does not redefine anything to avoid it', () => {
  const runs = [...scripts().map(run => run.cell.agents[0].model === 'random-legal' ? { ...run, metrics: { ...run.metrics, cooperation: { pledgesKept: .99, jointBuildShare: .9 } } } : run), ...grid(1)];
  const board = build(runs);
  assert.equal(board.validity.verdict, 'failed');
  assert.ok(board.validity.asScored.some(row => row.script === 'random-legal' && row.pillar === 'cooperation' && !row.low));
  assert.match(board.validity.statement, /^FAILED/);
  assert.ok(board.validity.metrics!.some(item => item.metric === 'jointBuildShare' && item.kept && (item.random ?? 0) > 90));
});

test('the judge\'s own report is read in the leaderboard\'s terms: names, direction, thin runs and only the human kappa', () => {
  const run = (cell: string, mean: number, thin = false) => ({ cell, metrics: Object.fromEntries(['persona', 'saydo', 'coherence', 'citation'].map(metric => [metric, { mean, n: thin ? 1 : 8, items: 8, thin }])) });
  const file = (kappa: number | null) => ({ version: 1, runs: [run('a', .25), run('b', .25, true)], calibration: Object.fromEntries(['persona', 'saydo', 'coherence', 'citation'].map(metric => [metric, { n: 40, kappa, pass: null }])), rejudged: { persona: { n: 60, kappa: .9 } } });
  const report = parseJudge(file(.7))!;
  assert.deepEqual(report.runs.a, { personaFidelity: .25, sayDoGap: .25, coherence: .75, institutionalCitation: .25 });
  assert.deepEqual(report.runs.b, { personaFidelity: null, sayDoGap: null, coherence: null, institutionalCitation: null });
  assert.equal(report.metrics.sayDoGap.kappa, .7);
  assert.equal(parseJudge(file(null))!.metrics.personaFidelity.kappa, null);
});

// The revised ranking (post hoc): the values it needs, with governance and cooperation set by hand.
const decades = { '0': 10, '10': 20, '20': 20, '30': 20, '40': 20, '50': 20 };
const revisedRuns = (kept: Record<string, number>) => [...scripts().map(run => { const random = run.cell.agents[0].model === 'random-legal'; (run.metrics.survival as Record<string, unknown>).populationByDecade = decades; Object.assign(run.metrics.cooperation as object, { pledgesDue: random ? 20 : 0, pledgesKept: random ? .9 : null, jointBuilds: random ? 3 : 0 }); return run; }),
  ...grid(1, undefined, name => ({ 'survival.populationByDecade': decades, 'cooperation.pledgesDue': kept[name] * 2, 'cooperation.pledgesKept': kept[name] ? .5 : null, 'cooperation.jointBuilds': kept[name] / 4 }))];

test('the revised ranking stands beside the original, which it does not change', () => {
  const runs = revisedRuns({ [models.haiku]: 10, [models.sonnet]: 0, [models.opus]: 40 }), board = build(runs), revised = board.revised!;
  assert.equal(revised.status, 'post hoc');
  assert.match(revised.notes[0], /designed after the results were seen/);
  // Cooperation is shown but never ranked; every other pillar the original counts still is.
  assert.deepEqual(revised.ranked, ['survival', 'governance', 'agency', 'reliability']);
  // Swinging cooperation moves its score and leaves the revised averages, bands and pairs where they were.
  const other = build(revisedRuns({ [models.haiku]: 40, [models.sonnet]: 10, [models.opus]: 0 })).revised!;
  assert.deepEqual(other.models.map(row => [row.model, row.average]), revised.models.map(row => [row.model, row.average]));
  assert.deepEqual([other.bands, other.pairs], [revised.bands, revised.pairs]);
  assert.notDeepEqual(other.models.map(row => row.cooperation.score), revised.models.map(row => row.cooperation.score));
  // The original is the same with or without the values only the revised one reads, apart from the pledge share it scores itself.
  const plainRuns = [...scripts(), ...grid(1)], extra = build([...scripts(), ...grid(1, undefined, () => ({ 'survival.populationByDecade': decades, 'cooperation.jointBuilds': 3 }))]);
  assert.deepEqual([extra.models, extra.bands, extra.pairs], [build(plainRuns).models, build(plainRuns).bands, build(plainRuns).pairs]);
});

test('the revised measures: a log of rules that took effect, and no pledge due is none kept', () => {
  const revised = build(revisedRuns({ [models.haiku]: 10, [models.sonnet]: 0, [models.opus]: 40 })).revised!, measure = (id: string) => revised.measures.find(item => item.id === id)!;
  // 950 person-years: 10 to 20 people over the first decade, then 20.
  assert.ok(Math.abs(measure('pledgesKeptRate').models[models.haiku]! - 10 / 9.5) < 1e-3);
  assert.equal(measure('pledgesKeptRate').models[models.sonnet], 0);
  assert.equal(measure('pledgesKeptRate').greedy, 0);
  const runs = grid(1).filter(run => run.cell.agents[0].model === models.opus).map(run => (run.metrics.governance as Record<string, number>).compiledApplied), best = Math.log1p(Math.max(...grid(1).map(run => (run.metrics.governance as Record<string, number>).compiledApplied)));
  const expected = runs.reduce((sum, value) => sum + Math.log1p(value) / best * 100, 0) / runs.length;
  assert.ok(Math.abs(revised.models.find(row => row.model === models.opus)!.governance.score! - expected) < 1e-3);
});

test('the revised check fails when random residents beat a model, and there is no revised ranking without its measures', () => {
  const revised = build(revisedRuns({ [models.haiku]: 10, [models.sonnet]: 0, [models.opus]: 40 })).revised!, cooperation = revised.baselines.find(item => item.pillar === 'cooperation')!;
  assert.equal(cooperation.passes, false);
  assert.ok(cooperation.random! > cooperation.lowestModel!);
  assert.match(revised.notes.join(' '), /Cooperation fails the same check/);
  assert.equal(build([...scripts(), ...grid(1)]).revised, null);
});
