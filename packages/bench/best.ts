import { scenarioById } from '../scenarios/settlement-scenarios.ts';
import { isCore, isFullFable, isHaikuPlan, kindOf, labelOf, numberAt, previewModel, ranking, routeOf, soleModel, valueAt, worldKey } from './leaderboard-data.ts';
import type { RunRecord } from './leaderboard-data.ts';
import type { Best, BestCheck, BestPair, BestPillar, BestRow, BestWeights, CandidateRow, FableTable, Maybe, Route } from './leaderboard-types.ts';
import { models, scenarioOrder } from './spec.ts';
import { bootstrapSeed, groupedT, holm, known, mean, random, round } from './stats.ts';

// The best model by the owner's weights (docs/bench-v1-addendum.md, sections 1 and 2). EXPLORATORY: the weights and two of the measures were
// set after the first results. It stands beside the registered ranking and changes nothing there. The rules were committed before any of
// these scores was computed, so a rule that looks wrong here is changed in the addendum first, with its reason.

export const bestPillars = ['survival', 'cooperation', 'governance', 'agency', 'reliability'] as const satisfies readonly BestPillar[];
export const bestWeights: BestWeights = { survival: 25, cooperation: 25, governance: 25, agency: 15, reliability: 10 };
/** The four pillars a script can be set beside a model on: it makes only legal acts, so its reliability says nothing. */
const societyPillars: BestPillar[] = ['survival', 'cooperation', 'governance', 'agency'];
/** The scripts that count as a check. The cooperator is not one: it sets the 100 of two pillars. */
const controls = ['random-legal', 'greedy', 'busy', 'busy-quiet'];
export const bestDraws = 10_000;

/** The measure chosen for a pillar on the scripts (section 2). `cooperatorMean` is the cooperator's mean share on seeds 1 and 2, which scores 100. */
export type ChosenMeasure = {
  id: string; cooperatorMean: number; passed: boolean;
  /** Whether a run's 0 stands for "residents made no opportunity". Without it such runs score 0 all the same, but cannot be counted. */
  noOpportunity?: (run: RunRecord) => boolean;
};
export type BestMeasures = { cooperation: ChosenMeasure | null; governance: ChosenMeasure | null; candidates: CandidateRow[] };
export type BestInput = { runs: RunRecord[]; measures: BestMeasures };

/** What a measure says of one run: a value, 'none' when residents made no opportunity (it scores 0), or null when the engine offered none. */
type Reading = number | 'none' | null;
type Measure = { id: string; pillar: BestPillar; read: (run: RunRecord) => Reading; /** 0 to 100, not clipped. */ score: (value: number) => number; /** Whether an opportunity residents did not make can be told from a plain 0. */ counts: boolean };
const frozen = (id: string, pillar: BestPillar, zero: number, hundred: number, read: Measure['read'], counts = false): Measure => ({ id, pillar, read, counts, score: value => (value - zero) / (hundred - zero) * 100 });
const at = (path: string) => (run: RunRecord): Reading => numberAt(run.metrics, path);
const orNone = (path: string) => (run: RunRecord): Reading => numberAt(run.metrics, path) ?? 'none';

/** Zero and hundred as in the leaderboard file of 2026-12-20, frozen: runs that finished later do not move them. */
const frozenMeasures: Measure[] = [
  frozen('populationEnd', 'survival', 15.8333, 96, at('survival.populationEnd')),
  frozen('generationsAdult', 'survival', 3.1667, 4, at('survival.generationsAdult')),
  frozen('shortageYearsShare', 'survival', .3433, 0, at('survival.shortageYearsShare')),
  // No value means that no later generation was there to act.
  frozen('laterToFirst', 'agency', .5277, 1.2783, orNone('agency.laterToFirst'), true),
  frozen('firstTryValid', 'reliability', .5878, .9695, at('reliability.all.firstTryValid')),
];
/** The registered cooperation and governance measures on their registered scales, for check (d) only. */
const originalMeasures: Measure[] = [
  frozen('commonsUpkeep', 'cooperation', .5, 1, orNone('cooperation.commonsUpkeep'), true),
  // Null with builds finished means the recording does not say who gave: a gap in the data, not something residents failed to do.
  frozen('jointBuildShare', 'cooperation', .0509, .5556, run => numberAt(run.metrics, 'cooperation.jointBuildShare') ?? (numberAt(run.metrics, 'cooperation.buildsFinished') ? null : 'none'), true),
  frozen('pledgesKept', 'cooperation', .8548, 1, orNone('cooperation.pledgesKept'), true),
  frozen('compiledApplied', 'governance', 0, 43, at('governance.compiledApplied')),
  frozen('seatsHhi', 'governance', .3472, .25, at('governance.seatsHhi.household')),
];
/** A new measure's share in a run. A run measured before the measure existed is a stale file, and reading it as "no opportunity" would drop the pillar in silence. */
function shareOf(run: RunRecord, pillar: 'cooperation' | 'governance', id: string): Maybe {
  const value = valueAt(run.metrics, 'v2.' + pillar + '.' + id);
  if (value === null) return null;
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) throw new Error('Run ' + run.cell.id + ' has no share from 0 to 1 for ' + pillar + ' measure ' + id + ': write metrics.json again.');
  return value;
}
function chosenMeasure(pillar: 'cooperation' | 'governance', chosen: ChosenMeasure | null): Measure[] {
  if (!chosen?.passed) return [];
  if (!(chosen.cooperatorMean > 0)) throw new Error('The ' + pillar + ' measure ' + chosen.id + ' has no scale: the cooperator\'s mean share must be above 0.');
  return [{ id: chosen.id, pillar, counts: !!chosen.noOpportunity, score: value => value / chosen.cooperatorMean * 100,
    read: run => { const share = shareOf(run, pillar, chosen.id); return share === 0 && chosen.noOpportunity?.(run) ? 'none' : share; } }];
}
const measuresFor = (chosen: BestMeasures) => [...frozenMeasures, ...chosenMeasure('cooperation', chosen.cooperation), ...chosenMeasure('governance', chosen.governance)];

type World = { key: string; scenario: string; seed: number };
type Side = { id: string; runs: Map<string, RunRecord> };
type PillarValues = Record<BestPillar, Maybe>;
type Scored = { world: World; clipped: PillarValues; unclipped: PillarValues; none: string[] };
type LeftOut = { measure: string; world: World; by: string[] };
const clip = (value: number) => Math.min(100, Math.max(0, value));
const perPillar = <T>(make: (pillar: BestPillar) => T) => Object.fromEntries(bestPillars.map(pillar => [pillar, make(pillar)])) as Record<BestPillar, T>;

/**
 * Every side's pillars in every world. The sides are what is compared: a measure the engine offered one of them no opportunity for is left
 * out of that world for all of them, so in a world each pillar has a value for every side or for none.
 */
function scoreWorlds(measures: Measure[], worlds: World[], sides: Side[]): { rows: Map<string, Scored[]>; leftOut: LeftOut[] } {
  const rows = new Map(sides.map(side => [side.id, [] as Scored[]])), leftOut: LeftOut[] = [];
  for (const world of worlds) {
    const readings = measures.map(measure => ({ measure, values: sides.map(side => measure.read(side.runs.get(world.key)!)) }));
    for (const { measure, values } of readings) if (values.includes(null)) leftOut.push({ measure: measure.id, world, by: sides.filter((_, index) => values[index] === null).map(side => side.id) });
    const kept = readings.filter(({ values }) => !values.includes(null));
    sides.forEach((side, index) => {
      const own = kept.map(({ measure, values }) => ({ measure, value: values[index] as number | 'none' }));
      // No opportunity made is the worst score whichever way the raw number runs, with or without clipping.
      const pillars = (limit: (value: number) => number) => perPillar(pillar => mean(own.filter(item => item.measure.pillar === pillar).map(item => item.value === 'none' ? 0 : limit(item.measure.score(item.value)))));
      rows.get(side.id)!.push({ world, clipped: pillars(clip), unclipped: pillars(value => value), none: own.filter(item => item.value === 'none').map(item => item.measure.id) });
    });
  }
  return { rows, leftOut };
}
/** The weighted mean of the pillars that have a value: a missing pillar gives its weight to the others in proportion. */
function weigh(pillars: PillarValues, weights: BestWeights): Maybe {
  let sum = 0, total = 0;
  for (const pillar of bestPillars) { const value = pillars[pillar]; if (value !== null && weights[pillar] > 0) { sum += weights[pillar] * value; total += weights[pillar]; } }
  return total > 0 ? sum / total : null;
}
const only = (weights: BestWeights, keep: (pillar: BestPillar) => boolean) => perPillar(pillar => keep(pillar) ? weights[pillar] : 0);
const scoreOf = (rows: Scored[], weights: BestWeights, which: 'clipped' | 'unclipped' = 'clipped') => mean(rows.map(row => weigh(row[which], weights)));
const pillarMeans = (rows: Scored[], keep: (pillar: BestPillar) => boolean = () => true) => perPillar(pillar => keep(pillar) ? round(mean(rows.map(row => row.clipped[pillar]))) : null);
/** Runs by world, the first of two kept (there is one by design). */
function side(id: string, runs: RunRecord[]): Side {
  const map = new Map<string, RunRecord>();
  for (const run of runs) if (!map.has(worldKey(run.cell))) map.set(worldKey(run.cell), run);
  return { id, runs: map };
}
const worldsOf = (first: Side, ...others: Side[]): World[] => [...first.runs.values()].map(run => ({ key: worldKey(run.cell), scenario: run.cell.scenario, seed: run.cell.seed })).filter(world => others.every(other => other.runs.has(world.key)))
  .sort((a, b) => scenarioOrder.indexOf(a.scenario as typeof scenarioOrder[number]) - scenarioOrder.indexOf(b.scenario as typeof scenarioOrder[number]) || a.seed - b.seed);
/** The ranked models, all on the plan: Haiku with its plain plan runs, the others with their core runs. */
const rankedSides = (runs: RunRecord[]) => ranking.map(model => side(model, runs.filter(run => model === models.haiku ? isHaikuPlan(run) : isCore(run) && soleModel(run.cell) === model)));
const apiHaiku = (runs: RunRecord[]) => side('api', runs.filter(run => isCore(run) && soleModel(run.cell) === models.haiku && routeOf(run.cell) === 'api'));
const apiLabel = labelOf(models.haiku) + ' (API)';

/** Whoever scores highest; the first of equals, in the order given. Scores that differ by floating-point dust are equal. */
function highest(scores: readonly (readonly [string, Maybe])[]): string {
  let best = scores[0];
  for (const item of scores) if (item[1] !== null && (best[1] === null || item[1] > best[1] + 1e-9)) best = item;
  return best[0];
}
/** The share of `bestDraws` rounds each model wins, a tie split evenly. `round` gives every model's score in one round. */
function winShares(ids: string[], play: () => number[]): Map<string, number> {
  const wins = ids.map(() => 0);
  for (let draw = 0; draw < bestDraws; draw++) { const scores = play(), top = Math.max(...scores), tied = scores.map(score => score >= top - 1e-9), count = tied.filter(Boolean).length; tied.forEach((won, index) => { if (won) wins[index] += 1 / count; }); }
  return new Map(ids.map((id, index) => [id, wins[index] / bestDraws]));
}
/** Rounds the parts so that they still add up to the rounded whole: what rounding leaves over goes to the largest part. */
function roundParts(parts: PillarValues, whole: number): PillarValues {
  const out = perPillar(pillar => round(parts[pillar])), present = bestPillars.filter(pillar => out[pillar] !== null);
  if (!present.length) return out;
  const largest = present.reduce((a, b) => Math.abs(out[b]!) > Math.abs(out[a]!) ? b : a);
  out[largest] = round(out[largest]! + round(whole)! - present.reduce((sum, pillar) => sum + out[pillar]!, 0));
  return out;
}

const title = (scenario: string) => scenarioById(scenario)?.title ?? scenario;
const list = (items: string[]) => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** One decimal, and never "-0.0". */
const fixed = (value: number) => (Math.round(value * 10) / 10 || 0).toFixed(1);
const points = (value: number) => fixed(value) + ' points';
const worldName = (world: World) => world.scenario + '/' + world.seed;

/** The best-model score, or null when the three models share no finished world with a value. Pure: the same runs give the same result. */
export function buildBest({ runs, measures: chosen }: BestInput): Best | null {
  const sides = rankedSides(runs), worlds = worldsOf(sides[0], ...sides.slice(1));
  if (!worlds.length) return null;
  const measures = measuresFor(chosen), { rows, leftOut } = scoreWorlds(measures, worlds, sides);
  // A pillar is not counted when no measure passed, and equally when the engine offered nothing in any world.
  const dropped = bestPillars.filter(pillar => rows.get(ranking[0])!.every(row => row.clipped[pillar] === null)), counted = bestPillars.filter(pillar => !dropped.includes(pillar));
  if (!counted.length) return null;
  const weights = only(bestWeights, pillar => counted.includes(pillar)), overall = new Map(ranking.map(model => [model, scoreOf(rows.get(model)!, weights)!]));
  // The first of equals leads, so the order is the same every time.
  const order = [...ranking].sort((a, b) => { const gap = overall.get(b)! - overall.get(a)!; return Math.abs(gap) <= 1e-9 ? ranking.indexOf(a) - ranking.indexOf(b) : gap; }), [winner, second] = order;

  // Every pair, the higher score first: 15 paired world differences, their variance inside the scenarios, Holm over the three pairs.
  const raw = order.flatMap((a, index) => order.slice(index + 1).map(b => {
    const pairs = rows.get(a)!.map((row, here) => { const other = rows.get(b)![here], total = bestPillars.reduce((sum, pillar) => sum + (row.clipped[pillar] === null ? 0 : weights[pillar]), 0);
      return { scenario: row.world.scenario, difference: total ? weigh(row.clipped, weights)! - weigh(other.clipped, weights)! : null, parts: perPillar(pillar => row.clipped[pillar] === null || !total ? 0 : weights[pillar] / total * (row.clipped[pillar]! - other.clipped[pillar]!)) }; }).filter((pair): pair is typeof pair & { difference: number } => pair.difference !== null);
    return { a, b, test: groupedT(pairs.map(pair => pair.difference), pairs.map(pair => pair.scenario)), parts: perPillar(pillar => counted.includes(pillar) ? mean(pairs.map(pair => pair.parts[pillar])) : null) };
  }));
  const adjusted = holm(raw.map(pair => pair.test.p ?? 1));
  const pairs: BestPair[] = raw.map((pair, index) => ({ a: pair.a, b: pair.b, worlds: pair.test.n, difference: round(pair.test.estimate), low: round(pair.test.low), high: round(pair.test.high), p: round(pair.test.p, 5), pHolm: pair.test.p === null ? null : round(adjusted[index], 5), parts: roundParts(pair.parts, pair.test.estimate!) }));
  const lead = raw[0].test, leadP = lead.p === null ? null : adjusted[0], clear = leadP !== null && leadP < .05;

  // How often each model wins when the seeds are drawn again inside each scenario, a world being drawn for all models at once.
  const perWorld = worlds.map((world, index) => ({ scenario: world.scenario, scores: ranking.map(model => weigh(rows.get(model)![index].clipped, weights)) })).filter((world): world is { scenario: string; scores: number[] } => world.scores.every(score => score !== null));
  const strata = scenarioOrder.map(scenario => perWorld.filter(world => world.scenario === scenario)).filter(group => group.length), nextWorld = random(bootstrapSeed);
  const winShare = winShares(ranking, () => { const sums = ranking.map(() => 0); for (const group of strata) for (let draw = 0; draw < group.length; draw++) { const world = group[Math.floor(nextWorld() * group.length)]; world.scores.forEach((score, index) => { sums[index] += score; }); } return sums.map(sum => sum / perWorld.length); });
  // How often each wins when the weights are drawn evenly from all possible ones: exponentials over their sum are uniform on the simplex.
  const nextWeight = random(bootstrapSeed + 1);
  const weightShare = winShares(ranking, () => { const drawn = perPillar(() => 0); for (const pillar of counted) drawn[pillar] = -Math.log(1 - nextWeight()); return ranking.map(model => scoreOf(rows.get(model)!, drawn) ?? -Infinity); });

  // What would change the winner. Equal scores do not count as a change, so the winner is asked first.
  const check = (id: string, kind: BestCheck['kind'], label: string, from: Map<string, Scored[]>, using: BestWeights, keep: (world: World) => boolean = () => true): BestCheck[] => {
    const scores = order.map(model => [model, scoreOf(from.get(model)!.filter(row => keep(row.world)), using)] as const);
    if (scores.some(([, score]) => score === null)) return [];
    const first = highest(scores);
    return [{ id, kind, label, winner: first, changes: first !== winner, scores: Object.fromEntries(scores.map(([model, score]) => [model, round(score)])) }];
  };
  const original = scoreWorlds([...frozenMeasures, ...originalMeasures], worlds, sides).rows;
  const checks = [
    ...check('equal-weights', 'equal weights', 'with equal weights', rows, only(perPillar(() => 1), pillar => counted.includes(pillar))),
    ...counted.flatMap(pillar => check('without-' + pillar, 'pillar left out', 'without ' + pillar, rows, only(weights, name => name !== pillar))),
    ...scenarioOrder.filter(scenario => worlds.some(world => world.scenario === scenario)).flatMap(scenario => check('without-' + scenario, 'scenario left out', 'without ' + title(scenario), rows, weights, world => world.scenario !== scenario)),
    ...check('original-measures', 'original measures', 'with the original cooperation and governance measures', original, bestWeights),
  ];

  // The scripts, each on the worlds it played, with the ranked models read again on the same worlds and pillars.
  const scriptRuns = runs.filter(run => ['scripted', 'script test'].includes(kindOf(run)) && valueAt(run.metrics, 'id.completed') === true), societyWeights = only(weights, pillar => societyPillars.includes(pillar));
  const scripts = controls.flatMap(script => {
    const own = side(script, scriptRuns.filter(run => soleModel(run.cell) === script)), shared = worlds.filter(world => own.runs.has(world.key));
    if (!shared.length) return [];
    const there = scoreWorlds(measures, shared, [...sides, own]).rows, score = scoreOf(there.get(script)!, societyWeights), against = scoreOf(there.get(winner)!, societyWeights);
    return [{ script, own, worlds: shared, rows: there, score, against, matches: score !== null && against !== null && score >= against - 1e-9 }];
  });
  const api = apiHaiku(runs), apiWorlds = worlds.filter(world => api.runs.has(world.key)), apiRows = apiWorlds.length ? scoreWorlds(measures, apiWorlds, [...sides, api]).rows.get('api')! : [];

  const missing = (own: Scored[]) => Object.fromEntries(measures.filter(measure => measure.counts).map(measure => [measure.id, own.filter(row => row.none.includes(measure.id)).length]));
  const bestRow = (model: string, label: string, route: Route, own: Scored[], using = weights): BestRow => ({ model, label, route, worlds: own.length, score: round(scoreOf(own, using)), unclipped: round(scoreOf(own, using, 'unclipped')), pillars: pillarMeans(own, pillar => using[pillar] > 0), winShare: null, weightShare: null, missing: missing(own) });
  const rowsOut = order.map(model => ({ ...bestRow(model, labelOf(model), 'plan', rows.get(model)!), winShare: round(winShare.get(model)!), weightShare: round(weightShare.get(model)!) }));
  // A script calls no model; its runs are in the API pool because their referee is.
  const beside = [...(apiRows.length ? [bestRow(models.haiku, apiLabel, 'api', apiRows)] : []), ...scripts.map(item => bestRow(item.script, item.script, 'api', item.rows.get(item.script)!, societyWeights))];

  // The headline: the sentence fixed in the addendum, then whatever the checks and the scripts add to it.
  const name = labelOf(winner), interval = lead.low === null ? 'no interval, too few worlds' : 'unadjusted 95% interval ' + fixed(lead.low) + ' to ' + fixed(lead.high!), gap = points(lead.estimate!) + ' (' + interval + ')';
  const adjustedText = 'Holm-adjusted p ' + (leadP === null ? 'not available' : leadP < .001 ? 'below 0.001' : leadP.toFixed(3)) + '.', unmeasured = (['cooperation', 'governance'] as const).filter(pillar => dropped.includes(pillar));
  const sentences = unmeasured.length === 2
    ? [name + ' has the highest weighted average of survival, agency and reliability. We cannot say which builds the best society.', 'Its lead over ' + labelOf(second) + ' is ' + gap + (clear ? '.' : ', which we cannot tell from zero.'), adjustedText]
    : [clear ? name + ' is the best overall by these weights, ahead of ' + labelOf(second) + ' by ' + gap + '.' : name + ' comes first by these weights, but by a margin we cannot tell from zero: ' + gap + '.', adjustedText, ...unmeasured.map(pillar => capital(pillar) + ' could not be measured and is not counted.')];
  for (const model of order.slice(1)) { const changes = checks.filter(item => item.changes && item.winner === model); if (changes.length) sentences.push(labelOf(model) + ' comes first instead ' + list(changes.map(item => item.label)) + '.'); }
  const societyCounted = societyPillars.filter(pillar => counted.includes(pillar)), societyText = societyCounted.length === 4 ? 'the four society pillars' : list(societyCounted);
  for (const item of scripts.filter(script => script.matches)) sentences.push('The script ' + item.script + ' matches it on ' + societyText + ' in the ' + item.worlds.length + ' worlds it played: ' + item.score!.toFixed(1) + ' against ' + item.against!.toFixed(1) + '.');

  const started = order.map(model => ({ label: labelOf(model), rate: mean(worlds.map(world => numberAt(sides[ranking.indexOf(model)].runs.get(world.key)!.metrics, 'agency.initiativesPerYear'))) }));
  const caution = started.some(item => item.rate === null) ? null : 'Agency compares how many turns later generations answer, per adult and year, with how many the first generation did. The engine hands out most turns, so it does not count what residents start by themselves. Initiatives a year: ' + started.map(item => item.label + ' ' + item.rate!.toFixed(1)).join(', ') + '. (Added after the scores were seen; it changes none of them.)';
  // Two other readings of the inputs, found by the recheck after the scores were seen: printed with the result, never used for it.
  const reread = (id: string, change: Partial<Measure>) => {
    const there = scoreWorlds(measures.map(measure => measure.id === id ? { ...measure, ...change } : measure), worlds, sides).rows, gap = (a: string, b: string) => groupedT(worlds.map((_, index) => weigh(there.get(a)![index].clipped, weights)! - weigh(there.get(b)![index].clipped, weights)!), worlds.map(world => world.scenario));
    const tests = ranking.flatMap((a, index) => ranking.slice(index + 1).map(b => ({ ours: [a, b].includes(winner) && [a, b].includes(second), test: gap(a, b) }))), ps = holm(tests.map(item => item.test.p ?? 1)), at = tests.findIndex(item => item.ours), own = gap(winner, second);
    return name + ' minus ' + labelOf(second) + ' ' + own.estimate!.toFixed(1) + ' (' + own.low?.toFixed(1) + ' to ' + own.high?.toFixed(1) + '), Holm-adjusted p ' + ps[at].toFixed(3);
  };
  const residentsOnly: Measure['read'] = run => numberAt(run.metrics, 'reliability.by.resident/plan.firstTryValid') ?? numberAt(run.metrics, 'reliability.by.resident/api.firstTryValid');
  const notes = [
    'Exploratory: the weights and the new measures were set after the first results had been seen. The registered ranking is the original one.',
    'Safety is left out, and agency and reliability rest on one measure each: the other registered ones have no usable scale.',
    'The interval is the unadjusted 95% one: ' + lead.n + ' paired world differences, variance within scenarios, t with ' + lead.df + ' degrees of freedom. The wording follows the p value adjusted by Holm over the three pairs.',
    'Haiku is ranked with its plan-route runs. Its registered API runs and the scripts stand beside the ranking and cannot win.',
  ];
  if (perWorld.length === worlds.length) {
    notes.push('The agency scale is frozen from before a counting error in the measure was fixed. With the scale worked out again: ' + reread('laterToFirst', { score: value => (value - .4402) / (1.1102 - .4402) * 100 }) + '.');
    if (worlds.every(world => sides.slice(0, ranking.length).every(own => residentsOnly(own.runs.get(world.key)!) !== null))) notes.push('Valid on the first try counts the referee\'s calls too. With the residents\' own calls only: ' + reread('firstTryValid', { read: residentsOnly }) + '.');
  }
  if (worlds.length < 15) notes.push('Only ' + worlds.length + ' of the 15 worlds are finished by all three models.');
  for (const pillar of dropped) notes.push(capital(pillar) + ' is not counted: ' + (measures.some(measure => measure.pillar === pillar) ? 'its measure had no value in any world' : 'no measure passed the check on the scripts') + '. Its weight goes to the other pillars in proportion.');
  const sideName = (id: string) => ranking.includes(id) ? labelOf(id) : id;
  for (const id of new Set(leftOut.map(item => item.measure))) { const own = leftOut.filter(item => item.measure === id); notes.push(id + ' is left out of ' + own.length + ' world(s) for every model, because the engine offered no opportunity there: ' + own.map(item => worldName(item.world) + ' (' + item.by.map(sideName).join(', ') + ')').join('; ') + '.'); }
  for (const measure of measures) if (['cooperation', 'governance'].includes(measure.pillar) && !measure.counts) notes.push('Runs whose residents made no opportunity score 0 on ' + measure.id + ', but the measure does not tell them from other zeros, so they are not in the count of missing values.');
  if (scripts.length) notes.push('Scripts are scored on ' + societyText + ' and on the worlds they played, so their scores compare with these and not with the ranking: ' + scripts.map(item => item.script + ' ' + (item.score?.toFixed(1) ?? 'none') + ' against ' + (item.against?.toFixed(1) ?? 'none') + ' for ' + name + ' (' + item.worlds.length + ' worlds)').join('; ') + '.');
  // On each new measure, every model against the best control script, on that script's worlds.
  for (const pillar of ['cooperation', 'governance'] as const) {
    if (dropped.includes(pillar)) continue;
    const own = scripts.map(item => ({ ...item, mean: mean(item.rows.get(item.script)!.map(row => row.clipped[pillar])) })).filter((item): item is typeof item & { mean: number } => item.mean !== null);
    if (!own.length) continue;
    const top = own.reduce((a, b) => b.mean > a.mean ? b : a), apiThere = top.worlds.filter(world => api.runs.has(world.key)), apiGroup = apiThere.length ? scoreWorlds(measures, apiThere, [...sides, api, top.own]).rows : null;
    const compared = [...order.map(model => ({ label: labelOf(model), rows: top.rows.get(model)!, script: top.rows.get(top.script)! })), ...(apiGroup ? [{ label: apiLabel, rows: apiGroup.get('api')!, script: apiGroup.get(top.script)! }] : [])];
    for (const item of compared) { const [score, script] = [item.rows, item.script].map(from => mean(from.map(row => row.clipped[pillar]))); if (score !== null && script !== null && score < script - 1e-9) notes.push(item.label + ' is below the best control script on ' + pillar + ': ' + score.toFixed(1) + ' against ' + script.toFixed(1) + ' for ' + top.script + ', on the worlds that script played.'); }
  }

  const cost = (model: string, label: string, score: Maybe, own: Side, on: World[]) => { const played = on.map(world => own.runs.get(world.key)!); return { model, label, score, planWeekPerRun: round(mean(played.map(run => run.share?.shared || null)), 5), apiDollarsPerRun: round(mean(played.map(run => run.cost / 1_000_000))) }; };
  return {
    status: 'exploratory', designedAt: '2026-12-26', weights: bestWeights, dropped, headline: sentences.join(' '), winner, clear, caution, models: rowsOut, beside, pairs, checks,
    candidates: chosen.candidates.map(row => ({ ...row, models: row.models ?? candidateMeans(row, sides, worlds) })),
    worlds: order.flatMap(model => rows.get(model)!.map(row => ({ model, scenario: row.world.scenario, seed: row.world.seed, pillars: perPillar(pillar => round(row.clipped[pillar])) }))),
    costs: [...rowsOut.map(row => cost(row.model, row.label, row.score, sides[ranking.indexOf(row.model)], worlds)), ...(apiRows.length ? [cost(models.haiku, apiLabel, beside[0].score, api, apiWorlds)] : [])],
    notes,
  };
}
/** A candidate's mean share per ranked model, or null while the runs have not been measured with it. */
function candidateMeans(row: CandidateRow, sides: Side[], worlds: World[]): Record<string, Maybe> | null {
  const read = (run: RunRecord) => numberAt(run.metrics, 'v2.' + row.pillar + '.' + row.id), means = sides.map(own => [own.id, round(mean(worlds.map(world => read(own.runs.get(world.key)!))))] as const);
  return means.some(([, value]) => value !== null) ? Object.fromEntries(means) : null;
}

/** Fable's full runs beside the other models on Fable's worlds only, with the scales and weights above. Null when it has none. It is never ranked. */
export function buildFable({ runs, measures: chosen }: BestInput): FableTable | null {
  const ranked = rankedSides(runs), fable = side(previewModel, runs.filter(isFullFable)), worlds = worldsOf(fable, ...ranked);
  if (!worlds.length) return null;
  const api = apiHaiku(runs), sides = [fable, ...[...ranked].reverse(), ...(worlds.every(world => api.runs.has(world.key)) ? [api] : [])], measures = measuresFor(chosen), { rows, leftOut } = scoreWorlds(measures, worlds, sides);
  const single = scenarioOrder.filter(scenario => worlds.filter(world => world.scenario === scenario).length === 1), missed = fable.runs.size - worlds.length;
  const left = (measure: Measure, world: World) => leftOut.some(item => item.measure === measure.id && item.world === world);
  return {
    worlds: worlds.map(worldName),
    note: 'Not ranked: ' + worlds.length + ' world(s)' + (single.length ? ', the only one of its scenario in ' + list(single.map(title)) : '') + '. Every row is scored on these worlds only, so the scores differ from the ranking\'s.' + (missed ? ' ' + missed + ' more world(s) of Fable have no finished run of every other model.' : ''),
    rows: sides.map(own => ({ model: own.id === 'api' ? models.haiku : own.id, label: own.id === 'api' ? apiLabel : labelOf(own.id), route: own.id === 'api' ? 'api' : 'plan', runs: worlds.length, score: round(scoreOf(rows.get(own.id)!, bestWeights)), pillars: pillarMeans(rows.get(own.id)!),
      values: Object.fromEntries(measures.map(measure => [measure.id, round(mean(known(worlds.filter(world => !left(measure, world)).map(world => { const value = measure.read(own.runs.get(world.key)!); return value === 'none' ? null : value; }))))])) })),
  };
}
