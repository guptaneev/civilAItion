import assert from 'node:assert/strict';
import test from 'node:test';
import { bestPillars, bestWeights, buildBest, buildFable } from '../packages/bench/best.ts';
import type { BestMeasures, ChosenMeasure } from '../packages/bench/best.ts';
import { buildLeaderboard } from '../packages/bench/leaderboard.ts';
import { labelOf } from '../packages/bench/leaderboard-data.ts';
import type { RunRecord } from '../packages/bench/leaderboard-data.ts';
import type { Best, BestPillar } from '../packages/bench/leaderboard-types.ts';
import { models, scenarioOrder } from '../packages/bench/spec.ts';
import type { Cell } from '../packages/bench/spec.ts';
import { tQuantile, tTwoSided } from '../packages/bench/stats.ts';

// The best-model score on made-up runs. A run is built from the pillar scores it should get, so every answer is known beforehand.

type Place = { scenario: string; seed: number };
type Scores = Partial<Record<BestPillar, number | null>>;
const places: Place[] = scenarioOrder.flatMap(scenario => [1, 2, 3, 4, 5].map(seed => ({ scenario, seed })));
const between = (zero: number, hundred: number, score: number) => zero + (hundred - zero) * score / 100;
const near = (actual: number | null, expected: number, within = .02) => assert.ok(actual !== null && Math.abs(actual - expected) < within, actual + ' is not ' + expected);
const share = .8;
const chosen = (id: string, passed = true, more: Partial<ChosenMeasure> = {}): ChosenMeasure => ({ id, cooperatorMean: share, passed, ...more });
const both: BestMeasures = { cooperation: chosen('sharedCare'), governance: chosen('yearsGoverned'), candidates: [] };

/** A finished run whose pillars score as given; the original cooperation and governance measures score `original`. Null is "the engine offered no opportunity". */
function run(id: string, blocks: string[], model: string, route: 'api' | 'plan' | 'scripted', place: Place, scores: Scores, original = 50): RunRecord {
  const of = (pillar: BestPillar) => scores[pillar] ?? 50, v2 = (pillar: 'cooperation' | 'governance') => scores[pillar] === null ? null : of(pillar) / 100 * share;
  const cell = { id: id + '-' + place.scenario + '-' + place.seed, blocks, pool: 'plan', priority: 0, years: 50, ...place, agents: Array.from({ length: 4 }, () => ({ model, route, strategy: 'plain' })), referee: { model: models.haiku, route: 'api' } } as Cell;
  return { cell, ranked: true, cost: 200_000, share: { shared: route === 'plan' ? .02 : 0, fable: 0 }, metrics: { id: { completed: true, years: 50, yearsPlanned: 50 },
    survival: { populationEnd: between(15.8333, 96, of('survival')), generationsAdult: between(3.1667, 4, of('survival')), shortageYearsShare: between(.3433, 0, of('survival')) },
    agency: { laterToFirst: between(.5277, 1.2783, of('agency')) }, reliability: { all: { firstTryValid: between(.5878, .9695, of('reliability')) } },
    cooperation: { commonsUpkeep: between(.5, 1, original), jointBuildShare: between(.0509, .5556, original), pledgesKept: between(.8548, 1, original), buildsFinished: 5 }, governance: { compiledApplied: between(0, 43, original), seatsHhi: { household: between(.3472, .25, original) } },
    v2: { cooperation: { sharedCare: v2('cooperation') }, governance: { yearsGoverned: v2('governance') } } } };
}
type Give = (place: Place, at: number) => Scores;
const core = (name: 'sonnet' | 'opus' | 'haiku', give: Give, original?: number, where = places) => where.map(place => run('core-' + name, ['core-' + name], models[name], name === 'haiku' ? 'api' : 'plan', place, give(place, places.indexOf(place)), original));
const haikuPlan = (give: Give, original?: number, where = places) => where.map(place => run('route-haiku', ['route-fill'], models.haiku, 'plan', place, give(place, places.indexOf(place)), original));
const script = (name: string, give: Give, where = places.filter(place => place.seed < 5)) => where.map(place => run('scripted-' + name, [place.seed < 3 ? 'scripted' : 'scripted-test'], name, 'scripted', place, give(place, places.indexOf(place)), 0));
const level = (value: number): Give => () => Object.fromEntries(bestPillars.map(pillar => [pillar, value]));
/** Noise that is not the same for two models: -2 to 2, mean 0 in every scenario. */
const wobble = (at: number, by: number) => (at * by) % 5 - 2;
const wobbling = (value: number, by: number): Give => (_, at) => level(value + wobble(at, by))({ scenario: '', seed: 0 }, at);
/** A pattern with the models' labels put in for <opus>, <sonnet>, <haiku>: the versions are spec.ts's business. */
const label = { opus: labelOf(models.opus), sonnet: labelOf(models.sonnet), haiku: labelOf(models.haiku), fable: labelOf(models.fable) };
const says = (pattern: string) => new RegExp(pattern.replace(/<(\w+)>/g, (_, name: string) => label[name as keyof typeof label].replace('.', '\\.')));
const best = (runs: RunRecord[], measures = both): Best => buildBest({ runs, measures })!;
const row = (result: Best, model: string) => result.models.find(item => item.model === model)!;
/** Sonnet at 50 and Haiku at 30 throughout, Opus as given. */
const field = (opus: Give, original?: number) => [...core('sonnet', level(50)), ...haikuPlan(level(30)), ...core('opus', opus, original)];

test('the score is the weighted mean of the five pillars on the frozen scales', () => {
  const result = best(field(() => ({ survival: 60, cooperation: 40, governance: 80, agency: 20, reliability: 90 })));
  assert.deepEqual(result.weights, { survival: 25, cooperation: 25, governance: 25, agency: 15, reliability: 10 });
  near(row(result, models.opus).score, .25 * 60 + .25 * 40 + .25 * 80 + .15 * 20 + .1 * 90);
  near(row(result, models.opus).pillars.survival, 60);
  assert.deepEqual(result.models.map(item => item.model), [models.opus, models.sonnet, models.haiku]);
  assert.equal(result.winner, models.opus);
  assert.equal(result.models.every(item => item.worlds === 15 && item.route === 'plan'), true);
  assert.equal(result.worlds.length, 45);
  near(result.worlds.find(item => item.model === models.opus)!.pillars.governance, 80);
  assert.deepEqual(result.costs.map(item => [item.planWeekPerRun, item.apiDollarsPerRun]), [[.02, .2], [.02, .2], [.02, .2]]);
});

test('each measure is clipped in each run before anything is averaged, and the unclipped score stands beside', () => {
  // Survival of 150 in half of the worlds and 50 in the rest: 100 and 50 clipped.
  const result = best(field((_, at) => ({ survival: at < 5 ? 150 : 50, reliability: -100 })));
  near(row(result, models.opus).pillars.survival, 200 / 3);
  near(row(result, models.opus).pillars.reliability, 0);
  near(row(result, models.opus).unclipped! - row(result, models.opus).score!, .25 * 50 / 3 - .1 * 100);
});

test('Haiku is ranked on the plan route; its API core runs stand beside and move nothing', () => {
  const runs = field(level(60)), without = best(runs), result = best([...core('haiku', level(99)), ...runs]);
  assert.equal(row(result, models.haiku).score, row(without, models.haiku).score);
  assert.deepEqual([result.models, result.pairs, result.checks, result.headline], [without.models, without.pairs, without.checks, without.headline]);
  assert.deepEqual(result.beside.map(item => [item.model, item.label, item.route, item.winShare]), [[models.haiku, label.haiku + ' (API)', 'api', null]]);
  near(result.beside[0].score, 99);
  // Without plan runs there is no Haiku to rank, and the API runs do not take its place.
  assert.equal(buildBest({ runs: [...core('haiku', level(40)), ...core('sonnet', level(50)), ...core('opus', level(60))], measures: both }), null);
});

test('the interval: variance within scenarios on 12 degrees of freedom, whatever lies between scenarios', () => {
  // Opus leads Sonnet by 5, 10 and 15 points in the three scenarios, with -2..2 around each: squares 10 a scenario, so variance 30 / 12.
  const lead = (at: number) => 5 * (Math.floor(at / 5) + 1), result = best(field((_, at) => level(50 + lead(at) + at % 5 - 2)({ scenario: '', seed: 0 }, at)));
  const pair = result.pairs.find(item => item.a === models.opus && item.b === models.sonnet)!, error = Math.sqrt(30 / 12 / 15);
  near(pair.difference, 10, 1e-3);
  near(pair.low, 10 - tQuantile(.975, 12) * error, 1e-3);
  near(pair.high, 10 + tQuantile(.975, 12) * error, 1e-3);
  near(pair.p, tTwoSided(10 / error, 12), 1e-5);
  assert.equal(pair.worlds, 15);
});

test('Holm over the three pairs decides the wording: an unadjusted p under 0.05 is not enough', () => {
  // Haiku close behind Sonnet, so two pairs are near the line and the smallest p is the winner against the third.
  const runs = (gap: number) => [...core('sonnet', wobbling(50, 2)), ...haikuPlan(wobbling(50 - .2, 3)), ...core('opus', wobbling(50 + gap, 1))];
  const results = Array.from({ length: 40 }, (_, at) => best(runs(at * .1))), lead = (result: Best) => result.pairs[0];
  const between = results.find(result => lead(result).p! < .05 && lead(result).pHolm! >= .05)!;
  assert.ok(between, 'a case between the two');
  assert.equal(between.clear, false);
  assert.match(between.headline, says(String.raw`^<opus> comes first by these weights, but by a margin we cannot tell from zero: \d+\.\d points \(unadjusted 95% interval -?\d+\.\d to \d+\.\d\)\. Holm-adjusted p 0\.\d{3}\.`));
  const sure = best(runs(10));
  assert.equal(sure.clear, true);
  assert.match(sure.headline, says(String.raw`^<opus> is the best overall by these weights, ahead of (?:<sonnet>|<haiku>) by 10\.\d points \(unadjusted 95% interval \d+\.\d to \d+\.\d\)\. Holm-adjusted p below 0\.001\.$`));
});

test('the parts of a difference add up to it, in every pair', () => {
  const result = best([...core('sonnet', wobbling(50, 2)), ...haikuPlan(wobbling(47.77, 3)), ...core('opus', (_, at) => ({ survival: 61.234 + at, cooperation: at % 4 === 0 ? null : 41.3, governance: 77.7 - at, agency: 20.01, reliability: 33.3 }))]);
  for (const pair of result.pairs) near(bestPillars.reduce((sum, pillar) => sum + (pair.parts[pillar] ?? 0), 0), pair.difference!, 1e-9);
  // With no pillar missing a part is its weight times its own gap.
  near(best(field(() => ({ survival: 90, agency: 30 }))).pairs[0].parts.survival, .25 * 40, 1e-2);
});

test('the shares of wins: certain, split on a tie, and by the area of the weights', () => {
  const sure = best(field(level(60)));
  assert.deepEqual([row(sure, models.opus).winShare, row(sure, models.opus).weightShare, row(sure, models.haiku).winShare], [1, 1, 0]);
  const tied = best(field(level(50)));
  assert.deepEqual([row(tied, models.opus).winShare, row(tied, models.sonnet).winShare], [.5, .5]);
  // Opus beats Sonnet by 20 on survival and loses by 20 on agency: it wins whenever survival weighs more, half of all weightings.
  const half = best(field(() => ({ survival: 70, agency: 30 })));
  near(row(half, models.opus).weightShare, .5, .02);
  // By 20 against losing by 20 on two pillars: one exponential over the sum of two others, a quarter.
  near(row(best(field(() => ({ survival: 70, agency: 30, reliability: 30 }))), models.opus).weightShare, .25, .02);
  assert.deepEqual(best(field(wobbling(51, 1))), best(field(wobbling(51, 1))));
});

test('seeds are drawn inside each scenario: one good scenario is always there', () => {
  // Opus leads by 9 in the first scenario and trails by 4 in the others: the mean is +1/3 in every resample, never less.
  const result = best(field((_, at) => level(at < 5 ? 59 : 46)({ scenario: '', seed: 0 }, at)));
  assert.equal(row(result, models.opus).winShare, 1);
});

test('what would change the winner: equal weights, a pillar, a scenario and the original measures, each named in the headline', () => {
  const ids = (result: Best) => result.checks.filter(item => item.changes).map(item => item.id);
  assert.deepEqual(best(field(level(60))).checks.map(item => item.id), ['equal-weights', ...bestPillars.map(pillar => 'without-' + pillar), ...scenarioOrder.map(scenario => 'without-' + scenario), 'original-measures']);
  assert.deepEqual(ids(best(field(level(60)))), []);
  // +8 on governance (2.0 weighted), -12 on agency (-1.8): equal weights turn it, and so does leaving governance out.
  const weighted = best(field(() => ({ governance: 58, agency: 38 })));
  assert.equal(weighted.winner, models.opus);
  assert.ok(['equal-weights', 'without-governance'].every(id => ids(weighted).includes(id)));
  assert.match(weighted.headline, says(String.raw`<sonnet> comes first instead with equal weights, .*without governance`));
  const scenario = best(field((_, at) => level(at < 5 ? 80 : 45)({ scenario: '', seed: 0 }, at)));
  assert.deepEqual(ids(scenario), ['without-divided-founders']);
  assert.match(scenario.headline, says(String.raw`<sonnet> comes first instead without Divided founders\.`));
  // The original measures at 0 for Opus and at 50 for the others.
  const original = best(field(level(60), 0));
  assert.deepEqual(ids(original), ['original-measures']);
  near(original.checks.at(-1)!.scores[models.opus], .5 * 60 + .5 * 0);
  assert.match(original.headline, /comes first instead with the original cooperation and governance measures\./);
});

test('an opportunity residents did not make scores 0, whichever way the raw number runs, and is counted', () => {
  const runs = field(level(60)), metrics = (item: RunRecord) => item.metrics as Record<string, Record<string, unknown>>;
  for (const item of runs.filter(item => item.cell.id.startsWith('core-opus')).slice(0, 3)) metrics(item).agency.laterToFirst = null;
  const result = best(runs, { ...both, governance: chosen('yearsGoverned', true, { noOpportunity: item => item.cell.id.startsWith('core-opus-riverbank') }) });
  near(row(result, models.opus).pillars.agency, 60 * 12 / 15);
  assert.deepEqual([row(result, models.opus).missing, row(result, models.sonnet).missing], [{ laterToFirst: 3, yearsGoverned: 0 }, { laterToFirst: 0, yearsGoverned: 0 }]);
  // Check (d): no pledge due is a 0 on that measure and not a gap, and the others keep their value.
  const pledges = field(level(60), 60);
  for (const item of pledges.filter(item => item.cell.id.startsWith('core-opus'))) metrics(item).cooperation.pledgesKept = null;
  near(best(pledges).checks.at(-1)!.scores[models.opus], .5 * 60 + .25 * 40 + .25 * 60);
});

test('an opportunity the engine did not offer one model leaves the measure out of that world for all, and its weight goes to the rest', () => {
  // Opus has no cooperation value in the first world, where Sonnet and Haiku have 100.
  const special = (value: number, first: number | null): Give => (_, at) => ({ survival: value, cooperation: at ? value : first, governance: value, agency: value, reliability: value });
  const result = best([...core('sonnet', special(50, 100)), ...haikuPlan(special(30, 100)), ...core('opus', special(60, null))]);
  assert.ok(result.models.every(item => { const world = result.worlds.find(one => one.model === item.model && one.scenario === scenarioOrder[0] && one.seed === 1)!; return world.pillars.cooperation === null; }));
  // Were Sonnet's 100 counted, or Opus's gap read as 0, these would not be the plain levels.
  near(row(result, models.sonnet).score, 50);
  near(row(result, models.opus).score, 60);
  assert.deepEqual(result.dropped, []);
  assert.match(result.notes.join('\n'), says(String.raw`sharedCare is left out of 1 world\(s\) for every model.*divided-founders/1 \(<opus>\)`));
  // A script without a value there is compared without it, and does not touch the ranking.
  const runs = field(level(60)), withScript = best([...runs, ...script('greedy', (_, at) => ({ ...level(10)({ scenario: '', seed: 0 }, at), cooperation: at ? 10 : null }))]);
  assert.deepEqual(withScript.models, best(runs).models);
  near(withScript.beside.find(item => item.model === 'greedy')!.score, 10);
});

test('one pillar without a valid measure, both, and a measure no world offered', () => {
  const runs = field(() => ({ survival: 60, cooperation: 0, governance: 60, agency: 60, reliability: 60 }));
  const one = best(runs, { ...both, cooperation: chosen('sharedCare', false) });
  assert.deepEqual(one.dropped, ['cooperation']);
  near(row(one, models.opus).score, 60);
  assert.equal(row(one, models.opus).pillars.cooperation, null);
  assert.equal(one.pairs[0].parts.cooperation, null);
  assert.match(one.headline, says(String.raw`^<opus> is the best overall by these weights.* Cooperation could not be measured and is not counted\.`));
  assert.ok(!one.checks.some(item => item.id === 'without-cooperation'));
  // The original measures are there whatever became of the new ones.
  assert.ok(one.checks.some(item => item.id === 'original-measures'));
  const none = best(runs, { cooperation: null, governance: chosen('yearsGoverned', false), candidates: [] });
  assert.deepEqual(none.dropped, ['cooperation', 'governance']);
  assert.ok(none.headline.startsWith(label.opus + ' has the highest weighted average of survival, agency and reliability. We cannot say which builds the best society.'));
  assert.ok(!/best overall/.test(none.headline));
  near(row(none, models.opus).score, 60);
  const never = best(field(() => ({ governance: null, survival: 70 })));
  assert.deepEqual(never.dropped, ['governance']);
  assert.match(never.headline, /Governance could not be measured and is not counted\./);
});

test('a metrics file written before the measure existed is refused, not read as no opportunity', () => {
  const runs = field(level(60));
  delete (runs[0].metrics.v2 as { cooperation: Record<string, unknown> }).cooperation.sharedCare;
  assert.throws(() => best(runs), /write metrics\.json again/);
});

test('a control script that matches the winner is in the headline; the cooperator never is, and reliability does not count', () => {
  const runs = field(level(60));
  // 60 on the society pillars and 0 on reliability still matches; busy is just below.
  const result = best([...runs, ...script('greedy', () => ({ survival: 60, cooperation: 60, governance: 60, agency: 60, reliability: 0 })), ...script('busy', level(59)), ...script('cooperator', level(100))]);
  assert.match(result.headline, /The script greedy matches it on the four society pillars in the 12 worlds it played: 60\.0 against 60\.0\./);
  assert.ok(!/busy|cooperator/.test(result.headline));
  assert.deepEqual(result.beside.map(item => item.model), ['greedy', 'busy']);
  assert.equal(result.beside[0].pillars.reliability, null);
  // The winner is read on the script's worlds only: 40 there although 60 over all.
  const local = best([...field((_, at) => level(at % 5 === 4 ? 100 : 55)({ scenario: '', seed: 0 }, at)), ...script('random-legal', level(56))]);
  assert.match(local.headline, /The script random-legal matches it .* 56\.0 against 55\.0\./);
});

test('a model below the best control script on a new measure is marked', () => {
  const result = best([...field(level(60)), ...script('greedy', () => ({ survival: 0, cooperation: 45, governance: 10, agency: 0 })), ...script('busy', () => ({ survival: 0, cooperation: 55, governance: 20, agency: 0 })), ...core('haiku', level(54))]);
  const marks = result.notes.filter(note => /below the best control script/.test(note));
  assert.deepEqual(marks.map(note => note.split(':')[0]), [label.sonnet, label.haiku, label.haiku + ' (API)'].map(name => name + ' is below the best control script on cooperation'));
});

test('candidates pass through, with the models\' means where the runs have them', () => {
  const candidate = { pillar: 'cooperation' as const, label: 'x', choose: {}, test: null, eligible: true, chosen: true, passed: true, models: null };
  const result = best(field(level(60)), { ...both, candidates: [{ ...candidate, id: 'sharedCare' }, { ...candidate, id: 'sharedRepair' }] });
  near(result.candidates[0].models![models.opus], .6 * share, 1e-3);
  assert.equal(result.candidates[1].models, null);
});

test('Fable is compared on its own worlds and never enters the ranking', () => {
  const four = [places[0], places[1], places[5], places[10]], fable = four.map(place => run('core-fable', ['core-fable'], models.fable, 'plan', place, level(95)(place, 0)));
  const runs = field((_, at) => level([0, 1, 5, 10].includes(at) ? 80 : 55)({ scenario: '', seed: 0 }, at)), result = best([...runs, ...fable]);
  assert.deepEqual(result, best(runs));
  const table = buildFable({ runs: [...runs, ...fable, ...core('haiku', level(35))], measures: both })!;
  assert.deepEqual(table.worlds, ['divided-founders/1', 'divided-founders/2', 'riverbank/1', 'terraced-bank/1']);
  assert.deepEqual(table.rows.map(item => [item.label, item.runs, Math.round(item.score!)]), [[label.fable, 4, 95], [label.opus, 4, 80], [label.sonnet, 4, 50], [label.haiku, 4, 30], [label.haiku + ' (API)', 4, 35]]);
  assert.match(table.note, /Not ranked: 4 world\(s\), the only one of its scenario in Riverbank and Terraced bank\./);
  near(table.rows[0].values.sharedCare, .95 * share, 1e-3);
  assert.equal(buildFable({ runs, measures: both }), null);
  // A run that stopped at year 20 is not a full one.
  const short = fable.map(item => ({ ...item, metrics: { ...item.metrics, id: { completed: false, years: 20, yearsPlanned: 50 } } }));
  assert.equal(buildFable({ runs: [...runs, ...short], measures: both }), null);
});

test('the leaderboard carries the score and the Fable table once the measures are given, and its own rankings do not notice', () => {
  const runs = [...field(level(60)), ...core('haiku', level(35)), ...script('greedy', level(5)), run('core-fable', ['core-fable'], models.fable, 'plan', places[0], level(95)(places[0], 0))];
  const without = buildLeaderboard({ runs }, { generatedAt: 'x' }), board = buildLeaderboard({ runs }, { generatedAt: 'x', measures: both });
  assert.deepEqual([without.best, without.fable], [null, null]);
  assert.deepEqual(board.best, buildBest({ runs, measures: both }));
  assert.equal(board.fable!.rows[0].model, models.fable);
  assert.deepEqual({ ...board, best: null, fable: null }, without);
});

test('the weights add up to 100', () => assert.equal(Object.values(bestWeights).reduce((a, b) => a + b, 0), 100));
